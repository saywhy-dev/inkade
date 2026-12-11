import { and, desc, eq } from "drizzle-orm";
import {
  asFocusSessionId,
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type CompleteFocusSessionInput,
  type CreateFocusSessionInput,
  type FocusSessionId,
  type FocusSessionRecord,
  type TaskId,
  type UserId,
  type WorkspaceId,
} from "@inkade/core";
import { focusSessions, tasks } from "../../schema/sqlite.ts";
import type { FocusSessionRepo } from "../ports/task.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapFocusSessionRow } from "./mappers/work-items.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export class SqliteFocusSessionRepo implements FocusSessionRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listFocusSessionsByTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
  ): Promise<readonly FocusSessionRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(focusSessions)
        .where(and(eq(focusSessions.workspaceId, workspaceId), eq(focusSessions.taskId, taskId)))
        .orderBy(desc(focusSessions.startedAt))
        .all()
        .map(mapFocusSessionRow),
    );
  }

  listFocusSessionsByUser(
    workspaceId: WorkspaceId,
    userId: UserId,
    options?: { readonly limit?: number | undefined },
  ): Promise<readonly FocusSessionRecord[]> {
    const safeLimit = Math.max(1, Math.min(500, options?.limit ?? 100));
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(focusSessions)
        .where(and(eq(focusSessions.workspaceId, workspaceId), eq(focusSessions.userId, userId)))
        .orderBy(desc(focusSessions.startedAt))
        .limit(safeLimit)
        .all()
        .map(mapFocusSessionRow),
    );
  }

  getFocusSessionById(
    workspaceId: WorkspaceId,
    sessionId: FocusSessionId,
  ): Promise<FocusSessionRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(focusSessions)
        .where(and(eq(focusSessions.workspaceId, workspaceId), eq(focusSessions.id, sessionId)))
        .get();
      return row ? mapFocusSessionRow(row) : null;
    });
  }

  startFocusSession(
    workspaceId: WorkspaceId,
    userId: UserId,
    input: CreateFocusSessionInput,
    options?: { readonly id?: FocusSessionId | undefined },
  ): Promise<FocusSessionRecord> {
    return this.ctx.tx.runAtomic(() => {
      const taskRow = this.ctx.db
        .select({ id: tasks.id, spaceId: tasks.spaceId })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, input.taskId)))
        .get();
      if (!taskRow) throw new InkadeError("NOT_FOUND", `Task "${input.taskId}" not found`);

      const id = options?.id ?? asFocusSessionId(createId(ID_PREFIXES.focusSession));
      const ts = nowIso();
      this.ctx.db
        .insert(focusSessions)
        .values({
          id,
          workspaceId,
          taskId: input.taskId,
          userId,
          mode: input.mode ?? "pomodoro",
          plannedMinutes: input.plannedMinutes ?? null,
          actualSeconds: 0,
          startedAt: ts,
          endedAt: null,
          completed: false,
          note: input.note ?? null,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();

      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [
          {
            entityType: "focus_session",
            entityId: id,
            op: "put",
            scopeRootType: "task",
            scopeRootId: input.taskId,
            spaceId: asSpaceId(taskRow.spaceId),
            occurredAt: ts,
          },
        ],
        ts,
      );
      const created = this.ctx.db
        .select()
        .from(focusSessions)
        .where(and(eq(focusSessions.workspaceId, workspaceId), eq(focusSessions.id, id)))
        .get();
      if (!created) throw new InkadeError("NOT_FOUND", `Focus session "${id}" not found`);
      return mapFocusSessionRow(created);
    });
  }

  completeFocusSession(
    workspaceId: WorkspaceId,
    sessionId: FocusSessionId,
    input: CompleteFocusSessionInput,
  ): Promise<FocusSessionRecord> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(focusSessions)
        .where(and(eq(focusSessions.workspaceId, workspaceId), eq(focusSessions.id, sessionId)))
        .get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Focus session "${sessionId}" not found`);

      const ts = nowIso();
      this.ctx.db
        .update(focusSessions)
        .set({
          actualSeconds: input.actualSeconds,
          completed: input.completed ?? true,
          endedAt: ts,
          note: input.note !== undefined ? input.note : existing.note,
          updatedAt: ts,
        })
        .where(and(eq(focusSessions.workspaceId, workspaceId), eq(focusSessions.id, sessionId)))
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
            entityType: "focus_session",
            entityId: sessionId,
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
        .from(focusSessions)
        .where(and(eq(focusSessions.workspaceId, workspaceId), eq(focusSessions.id, sessionId)))
        .get();
      if (!updated) throw new InkadeError("NOT_FOUND", `Focus session "${sessionId}" not found`);
      return mapFocusSessionRow(updated);
    });
  }
}

export function createSqliteFocusSessionRepo(ctx: SqliteRepoContext): FocusSessionRepo {
  return new SqliteFocusSessionRepo(ctx);
}
