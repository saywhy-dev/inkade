import { and, asc, eq, isNull, lte } from "drizzle-orm";
import {
  asSpaceId,
  asTaskReminderId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type CreateTaskReminderInput,
  type TaskId,
  type TaskReminderId,
  type TaskReminderRecord,
  type WorkspaceId,
} from "@inkade/core";
import { taskReminders, tasks } from "../../schema/sqlite.ts";
import type { TaskReminderRepo } from "../ports/task.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapTaskReminderRow } from "./mappers/work-items.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export class SqliteTaskReminderRepo implements TaskReminderRepo {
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
            entityType: "task_reminder",
            entityId: id,
            op: "put",
            scopeRootType: "task",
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
            entityType: "task_reminder",
            entityId: reminderId,
            op: "put",
            scopeRootType: "task",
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
            entityType: "task_reminder",
            entityId: reminderId,
            op: "del",
            scopeRootType: "task",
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

export function createSqliteTaskReminderRepo(ctx: SqliteRepoContext): TaskReminderRepo {
  return new SqliteTaskReminderRepo(ctx);
}
