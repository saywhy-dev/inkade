import { and, desc, eq, isNull } from "drizzle-orm";
import {
  asTaskAssignmentId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type TaskAssignmentRecord,
  type TaskAssignmentReleaseReason,
  type TaskId,
  type WorkspaceId,
} from "@inkade/core";
import { adeThreadBindings, taskAssignments, tasks } from "../../schema/sqlite.ts";
import type { RecordTaskAssignmentInput, TaskAssignmentRepo } from "../ports/task.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapTaskAssignmentRow } from "./mappers/work-items.ts";

export class SqliteTaskAssignmentRepo implements TaskAssignmentRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listAssignmentsByTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
  ): Promise<readonly TaskAssignmentRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(taskAssignments)
        .where(and(eq(taskAssignments.workspaceId, workspaceId), eq(taskAssignments.taskId, taskId)))
        .orderBy(desc(taskAssignments.assignedAt))
        .all()
        .map(mapTaskAssignmentRow),
    );
  }

  getActiveAssignmentByTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
  ): Promise<TaskAssignmentRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(taskAssignments)
        .where(
          and(
            eq(taskAssignments.workspaceId, workspaceId),
            eq(taskAssignments.taskId, taskId),
            isNull(taskAssignments.releasedAt),
          ),
        )
        .orderBy(desc(taskAssignments.assignedAt))
        .limit(1)
        .get();
      return row ? mapTaskAssignmentRow(row) : null;
    });
  }

  recordAssignment(
    workspaceId: WorkspaceId,
    input: RecordTaskAssignmentInput,
  ): Promise<TaskAssignmentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const taskRow = this.ctx.db
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, input.taskId)))
        .get();
      if (!taskRow) throw new InkadeError("NOT_FOUND", `Task "${input.taskId}" not found`);

      if (input.bindingId !== null) {
        const binding = this.ctx.db
          .select({ id: adeThreadBindings.id })
          .from(adeThreadBindings)
          .where(
            and(
              eq(adeThreadBindings.workspaceId, workspaceId),
              eq(adeThreadBindings.id, input.bindingId),
            ),
          )
          .get();
        if (!binding) {
          throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
        }
      }

      const ts = input.assignedAt ?? nowIso();
      this.ctx.db
        .update(taskAssignments)
        .set({ releasedAt: ts, releaseReason: "reassigned" })
        .where(
          and(
            eq(taskAssignments.workspaceId, workspaceId),
            eq(taskAssignments.taskId, input.taskId),
            isNull(taskAssignments.releasedAt),
          ),
        )
        .run();

      const id = input.id ?? asTaskAssignmentId(createId(ID_PREFIXES.taskAssignment));
      this.ctx.db
        .insert(taskAssignments)
        .values({
          id,
          workspaceId,
          taskId: input.taskId,
          bindingId: input.bindingId,
          assignedAt: ts,
          releasedAt: null,
          releaseReason: null,
        })
        .run();

      const row = this.ctx.db
        .select()
        .from(taskAssignments)
        .where(and(eq(taskAssignments.workspaceId, workspaceId), eq(taskAssignments.id, id)))
        .get();
      if (!row) throw new InkadeError("NOT_FOUND", `Task assignment "${id}" not found`);
      return mapTaskAssignmentRow(row);
    });
  }

  releaseActiveAssignment(
    workspaceId: WorkspaceId,
    taskId: TaskId,
    reason: TaskAssignmentReleaseReason,
    releasedAt?: string,
  ): Promise<TaskAssignmentRecord | null> {
    return this.ctx.tx.runAtomic(() => {
      const active = this.ctx.db
        .select()
        .from(taskAssignments)
        .where(
          and(
            eq(taskAssignments.workspaceId, workspaceId),
            eq(taskAssignments.taskId, taskId),
            isNull(taskAssignments.releasedAt),
          ),
        )
        .orderBy(desc(taskAssignments.assignedAt))
        .limit(1)
        .get();
      if (!active) return null;

      const ts = releasedAt ?? nowIso();
      this.ctx.db
        .update(taskAssignments)
        .set({ releasedAt: ts, releaseReason: reason })
        .where(and(eq(taskAssignments.workspaceId, workspaceId), eq(taskAssignments.id, active.id)))
        .run();

      const updated = this.ctx.db
        .select()
        .from(taskAssignments)
        .where(and(eq(taskAssignments.workspaceId, workspaceId), eq(taskAssignments.id, active.id)))
        .get();
      return updated ? mapTaskAssignmentRow(updated) : null;
    });
  }
}

export function createSqliteTaskAssignmentRepo(ctx: SqliteRepoContext): TaskAssignmentRepo {
  return new SqliteTaskAssignmentRepo(ctx);
}
