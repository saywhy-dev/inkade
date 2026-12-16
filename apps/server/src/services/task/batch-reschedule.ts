import {
  batchUpdateTasksInputSchema,
  InkadeError,
  rescheduleTaskInputSchema,
  type BatchUpdateTasksInput,
  type RescheduleTaskInput,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  assertNonEmptyWritePrincipal,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  loadAuthorizedProject,
  loadAuthorizedTask,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  prepareRestoreBlobRefs,
  reconcileInlineBlobRefsInTx,
} from "../inline-blob-refs.ts";
import {
  buildTaskRestoreUndoPayload,
  publishTaskEvent,
  recordTaskAudit,
  type TaskBatchUpdateResult,
  type TaskDeleteResult,
  type TaskServiceDeps,
} from "./types.ts";

export async function batchUpdateTasksOp(
  deps: TaskServiceDeps,
  principal: Principal,
  rawInput: BatchUpdateTasksInput,
  ctx?: ExecutionContext,
): Promise<TaskBatchUpdateResult> {
  assertNonEmptyWritePrincipal(principal, "batch update tasks");
  const parsed = batchUpdateTasksInputSchema.parse(rawInput);

  let allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const authorizedTasks: TaskRecord[] = [];
  for (const taskId of parsed.taskIds) {
    const loaded = await loadAuthorizedTask(
      deps.kernel,
      principal,
      taskId,
      "write",
    );
    authorizedTasks.push(loaded.task);
    allSpaces = loaded.allSpaces;
  }

  if (parsed.projectId) {
    await loadAuthorizedProject(
      deps.kernel,
      principal,
      parsed.projectId,
      "write",
    );
  }
  if (parsed.statusId) {
    const state = await deps.kernel.work.getWorkflowStateById(
      principal.workspaceId,
      parsed.statusId,
    );
    if (!state) {
      throw new InkadeError("NOT_FOUND", `Workflow state "${parsed.statusId}" not found`);
    }
  }

  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task");
  const beforeById = new Map(authorizedTasks.map((t) => [t.id, t]));
  const updated = await deps.kernel.withTx(() =>
    deps.kernel.work.batchUpdateTasks(principal.workspaceId, parsed, pushdown.filter),
  );

  if (updated.length === 0) {
    await recordTaskAudit(
      deps,
      principal,
      {
        action: "task.batch_update",
        spaceId: authorizedTasks[0]?.spaceId ?? null,
        summary: "Batch update 0 task(s)",
        reversible: false,
      },
      ctx,
    );
  } else {
    const recordImmediately = updated.length > 1;
    for (const after of updated) {
      const before = beforeById.get(after.id);
      await recordTaskAudit(
        deps,
        principal,
        {
          action: "task.batch_update",
          spaceId: after.spaceId,
          summary: `Batch update task ${after.taskKey ?? after.id}`,
          entityId: after.id,
          entityVersionBefore: before?.version ?? null,
          entityVersionAfter: after.version,
          reversible: before !== undefined,
          ...(before ? { undoPayload: buildTaskRestoreUndoPayload(before) } : {}),
          ...(recordImmediately ? { recordImmediately: true } : {}),
        },
        ctx,
      );
    }
  }

  for (const task of updated) {
    publishTaskEvent(deps, principal, "batch_mutated", task, ctx);
  }
  return { updated, updatedCount: updated.length };
}

export async function rescheduleTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  rawInput: RescheduleTaskInput,
  ctx?: ExecutionContext,
): Promise<TaskRecord> {
  assertNonEmptyWritePrincipal(principal, "reschedule task");
  const parsed = rescheduleTaskInputSchema.parse(rawInput);
  const { task: before } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    parsed.taskId,
    "write",
  );
  const updated = await deps.kernel.withTx(() =>
    deps.kernel.work.rescheduleTask(principal.workspaceId, parsed),
  );
  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.reschedule",
      spaceId: updated.spaceId,
      summary: `Reschedule task ${updated.taskKey ?? updated.id}`,
      entityId: updated.id,
      entityVersionBefore: before.version,
      entityVersionAfter: updated.version,
      reversible: true,
      undoPayload: buildTaskRestoreUndoPayload(before),
    },
    ctx,
  );
  publishTaskEvent(deps, principal, "updated", updated, ctx);
  return updated;
}

export async function deleteTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  options?: { readonly hard?: boolean | undefined },
  ctx?: ExecutionContext,
): Promise<TaskDeleteResult> {
  const hard = options?.hard === true;
  assertNonEmptyWritePrincipal(principal, hard ? "hard delete task" : "delete task");
  const { task } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    taskId,
    hard ? "hard_delete" : "soft_delete",
    { allowTrashed: hard },
  );

  const trashedTasks = await deps.kernel.withTx(async () => {
    if (hard) {
      await deps.kernel.work.hardDeleteTaskTree(principal.workspaceId, taskId);
      return [] as const;
    }
    return deps.kernel.work.trashTaskTree(principal.workspaceId, taskId);
  });
  const afterTask = trashedTasks.find((t) => t.id === taskId) ?? null;

  await recordTaskAudit(
    deps,
    principal,
    {
      action: hard ? "task.hard_delete" : "task.trash",
      spaceId: task.spaceId,
      summary: `${hard ? "Hard delete" : "Trash"} task ${task.taskKey ?? task.id}`,
      entityId: task.id,
      entityVersionBefore: task.version,
      entityVersionAfter: hard ? null : (afterTask?.version ?? task.version),
      reversible: !hard,
      ...(!hard ? { undoPayload: buildTaskRestoreUndoPayload(task) } : {}),
    },
    ctx,
  );

  publishTaskEvent(deps, principal, hard ? "deleted" : "trashed", task, ctx);
  return { deleted: true, hard, id: taskId };
}

export async function restoreTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  ctx?: ExecutionContext,
): Promise<TaskRecord> {
  assertNonEmptyWritePrincipal(principal, "restore task");
  const { task: before } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    taskId,
    "write",
    { allowTrashed: true },
  );
  const blobRefs = await prepareRestoreBlobRefs(
    deps.kernel,
    principal,
    taskId,
    [before.descriptionMarkdown ?? ""],
  );
  const restored = await deps.kernel.withTx(async () => {
    const next = await deps.kernel.work.restoreTask(principal.workspaceId, taskId);
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: "task",
      objectId: next.id,
      prepared: blobRefs.prepared,
      spaceId: next.spaceId,
      callerActorKey: resolvePrincipalActorKey(principal),
    });
    return next;
  });
  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.restore",
      spaceId: restored.spaceId,
      summary: `Restore task ${restored.taskKey ?? restored.id}`,
      entityId: restored.id,
      entityVersionBefore: before.version,
      entityVersionAfter: restored.version,
      reversible: true,
      undoPayload: buildTaskRestoreUndoPayload(before),
    },
    ctx,
  );
  publishTaskEvent(deps, principal, "restored", restored, ctx);
  return restored;
}
