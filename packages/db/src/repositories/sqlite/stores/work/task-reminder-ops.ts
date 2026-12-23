import { and, asc, eq, isNull, lte } from "drizzle-orm";
import {
  asSpaceId,
  asTaskId,
  asTaskReminderId,
  asWorkspaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type CreateTaskReminderInput,
  type TaskId,
  type TaskReminderId,
  type TaskReminderRecord,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { taskReminders, tasks } from "../../../../schema/sqlite.ts";
import type { ClaimedDueReminderRecord } from "../work.store.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapTaskReminderRow } from "../../mappers/work-items.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

const DEFAULT_REMINDER_CATCHUP_MS = 24 * 60 * 60 * 1000;

interface ClaimedReminderRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly task_id: string;
  readonly fire_at: string;
  readonly fired_at: string;
  readonly channel: TaskReminderRecord["channel"];
  readonly created_at: string;
  readonly updated_at: string;
}

export class TaskReminderOps {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listRemindersByTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
  ): Promise<readonly TaskReminderRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(taskReminders)
        .where(and(eq(taskReminders.workspaceId, workspaceId), eq(taskReminders.taskId, taskId)))
        .orderBy(asc(taskReminders.fireAt))
        .all()
        .map(mapTaskReminderRow),
    );
  }

  listDuePendingReminders(
    workspaceId: WorkspaceId,
    asOfIso: string,
    limit = 100,
  ): Promise<readonly TaskReminderRecord[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(taskReminders)
        .where(
          and(
            eq(taskReminders.workspaceId, workspaceId),
            isNull(taskReminders.firedAt),
            lte(taskReminders.fireAt, asOfIso),
          ),
        )
        .orderBy(asc(taskReminders.fireAt))
        .limit(safeLimit)
        .all()
        .map(mapTaskReminderRow),
    );
  }

  claimDuePendingReminders(
    workspaceId: WorkspaceId,
    asOfIso: string,
    catchupSinceIso?: string,
  ): Promise<{
    readonly claimed: readonly ClaimedDueReminderRecord[];
    readonly expiredCount: number;
  }> {
    const asOfMs = Date.parse(asOfIso);
    if (!Number.isFinite(asOfMs)) throw new Error(`Invalid asOfIso: ${asOfIso}`);
    const sinceIso =
      catchupSinceIso ?? new Date(Math.max(0, asOfMs - DEFAULT_REMINDER_CATCHUP_MS)).toISOString();
    if (!Number.isFinite(Date.parse(sinceIso))) throw new Error(`Invalid catchupSinceIso: ${sinceIso}`);

    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const expired = this.ctx.sqlite
        .query<{ readonly id: string; readonly task_id: string }, [string, string, string, string]>(
          `UPDATE task_reminders
           SET fired_at = ?, updated_at = ?
           WHERE workspace_id = ? AND fired_at IS NULL AND fire_at < ?
           RETURNING id, task_id`,
        )
        .all(sinceIso, ts, workspaceId, sinceIso);

      const claimed = this.ctx.sqlite
        .query<
          ClaimedReminderRow,
          [string, string, string, string, string]
        >(
          `UPDATE task_reminders
           SET fired_at = ?, updated_at = ?
           WHERE workspace_id = ?
             AND fired_at IS NULL
             AND fire_at <= ?
             AND fire_at >= ?
           RETURNING id, workspace_id, task_id, fire_at, fired_at, channel, created_at, updated_at`,
        )
        .all(ts, ts, workspaceId, asOfIso, sinceIso);

      const taskSpaces = new Map(
        this.ctx.sqlite
          .query<{ readonly id: string; readonly space_id: string }, [string]>(
            "SELECT id, space_id FROM tasks WHERE workspace_id = ?",
          )
          .all(workspaceId)
          .map((row) => [row.id, asSpaceId(row.space_id)] as const),
      );
      const changed = [...expired, ...claimed];
      if (changed.length > 0) {
        recordSyncChangeSync(
          this.ctx.sqlite,
          workspaceId,
          changed.map((row) => ({
            entityType: "task_reminder" as const,
            entityId: row.id,
            op: "put" as const,
            scopeRootType: "task" as const,
            scopeRootId: row.task_id,
            spaceId: taskSpaces.get(row.task_id) ?? null,
            occurredAt: ts,
          })),
          ts,
        );
      }

      return {
        claimed: claimed.map((row) => ({
          id: asTaskReminderId(row.id),
          workspaceId: asWorkspaceId(row.workspace_id),
          taskId: asTaskId(row.task_id),
          fireAt: row.fire_at,
          firedAt: row.fired_at,
          channel: row.channel,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        })),
        expiredCount: expired.length,
      };
    });
  }

  createReminder(
    workspaceId: WorkspaceId,
    taskId: TaskId,
    input: CreateTaskReminderInput,
    options?: { readonly id?: TaskReminderId | undefined },
  ): Promise<TaskReminderRecord> {
    return this.ctx.tx.runAtomic(() => {
      const taskRow = this.ctx.db
        .select({ id: tasks.id, spaceId: tasks.spaceId })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId)))
        .get();
      if (!taskRow) throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);

      const id = options?.id ?? asTaskReminderId(createId(ID_PREFIXES.taskReminder));
      const ts = nowIso();
      this.ctx.db
        .insert(taskReminders)
        .values({
          id,
          workspaceId,
          taskId,
          fireAt: input.fireAt,
          firedAt: null,
          channel: input.channel ?? "in_app",
          createdAt: ts,
          updatedAt: ts,
        })
        .run();

      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [
          {
            entityType: CORE_ENTITY_TYPES.byKey.TaskReminder,
            entityId: id,
            op: SYNC_CHANGELOG_OPS.byKey.Put,
            scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
            scopeRootId: taskId,
            spaceId: asSpaceId(taskRow.spaceId),
            occurredAt: ts,
          },
        ],
        ts,
      );
      const row = this.ctx.db
        .select()
        .from(taskReminders)
        .where(and(eq(taskReminders.workspaceId, workspaceId), eq(taskReminders.id, id)))
        .get();
      if (!row) throw new InkadeError("NOT_FOUND", `Reminder "${id}" not found`);
      return mapTaskReminderRow(row);
    });
  }

  markReminderFired(
    workspaceId: WorkspaceId,
    reminderId: TaskReminderId,
    firedAt: string,
  ): Promise<TaskReminderRecord | null> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(taskReminders)
        .where(and(eq(taskReminders.workspaceId, workspaceId), eq(taskReminders.id, reminderId)))
        .get();
      if (!existing) return null;

      const ts = nowIso();
      this.ctx.db
        .update(taskReminders)
        .set({ firedAt, updatedAt: ts })
        .where(and(eq(taskReminders.workspaceId, workspaceId), eq(taskReminders.id, reminderId)))
        .run();

      const taskRow = this.ctx.db
        .select({ spaceId: tasks.spaceId })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, existing.taskId)))
        .get();
      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [
          {
            entityType: CORE_ENTITY_TYPES.byKey.TaskReminder,
            entityId: reminderId,
            op: SYNC_CHANGELOG_OPS.byKey.Put,
            scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
            scopeRootId: existing.taskId,
            spaceId: taskRow ? asSpaceId(taskRow.spaceId) : null,
            occurredAt: ts,
          },
        ],
        ts,
      );
      const updated = this.ctx.db
        .select()
        .from(taskReminders)
        .where(and(eq(taskReminders.workspaceId, workspaceId), eq(taskReminders.id, reminderId)))
        .get();
      return updated ? mapTaskReminderRow(updated) : null;
    });
  }

  deleteReminder(workspaceId: WorkspaceId, reminderId: TaskReminderId): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(taskReminders)
        .where(and(eq(taskReminders.workspaceId, workspaceId), eq(taskReminders.id, reminderId)))
        .get();
      if (!existing) return;

      const taskRow = this.ctx.db
        .select({ spaceId: tasks.spaceId })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, existing.taskId)))
        .get();

      this.ctx.db
        .delete(taskReminders)
        .where(and(eq(taskReminders.workspaceId, workspaceId), eq(taskReminders.id, reminderId)))
        .run();

      const ts = nowIso();
      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [
          {
            entityType: CORE_ENTITY_TYPES.byKey.TaskReminder,
            entityId: reminderId,
            op: SYNC_CHANGELOG_OPS.byKey.Del,
            scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
            scopeRootId: existing.taskId,
            spaceId: taskRow ? asSpaceId(taskRow.spaceId) : null,
            occurredAt: ts,
          },
        ],
        ts,
      );
    });
  }
}

