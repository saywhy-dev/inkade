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
} from "../scope-guard.ts";
import {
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

  let allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  const authorizedTasks: TaskRecord[] = [];
  for (const taskId of parsed.taskIds) {
    const loaded = await loadAuthorizedTask(
      { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
      principal,
      taskId,
      "write",
    );
    authorizedTasks.push(loaded.task);
    allSpaces = loaded.allSpaces;
  }

  if (parsed.projectId) {
    await loadAuthorizedProject(
      {
        projectRepo: deps.projectRepo,
        spaceRepo: deps.spaceRepo,
        entityTagRepo: deps.entityTagRepo,
      },
      principal,
      parsed.projectId,
      "write",
    );
  }
  if (parsed.statusId) {
    const state = await deps.workflowStateRepo.getWorkflowStateById(
      principal.workspaceId,
      parsed.statusId,
    );
    if (!state) {
      throw new InkadeError("NOT_FOUND", `Workflow state "${parsed.statusId}" not found`);
    }
  }

  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task");
  const updated = await deps.tx.runInTx(() =>
    deps.taskRepo.batchUpdateTasks(principal.workspaceId, parsed, pushdown.filter),
  );

  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.batch_update",
      spaceId: authorizedTasks[0]?.spaceId ?? null,
      summary: `Batch update ${updated.length} task(s)`,
      reversible: true,
    },
    ctx,
  );

  if (!ctx?.suppressSse) {
    for (const task of updated) {
      publishTaskEvent(deps, principal, "batch_mutated", task);
    }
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
  await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    parsed.taskId,
    "write",
  );
  const updated = await deps.tx.runInTx(() =>
    deps.taskRepo.rescheduleTask(principal.workspaceId, parsed),
  );
  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.reschedule",
      spaceId: updated.spaceId,
      summary: `Reschedule task ${updated.taskKey ?? updated.id}`,
      reversible: true,
    },
    ctx,
  );
  if (!ctx?.suppressSse) {
    publishTaskEvent(deps, principal, "updated", updated);
  }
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
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    hard ? "hard_delete" : "soft_delete",
    { allowTrashed: hard },
  );

  await deps.tx.runInTx(async () => {
    if (hard) {
      await deps.taskRepo.hardDeleteTaskTree(principal.workspaceId, taskId);
      return;
    }
    await deps.taskRepo.trashTaskTree(principal.workspaceId, taskId);
  });

  await recordTaskAudit(
    deps,
    principal,
    {
      action: hard ? "task.hard_delete" : "task.trash",
      spaceId: task.spaceId,
      summary: `${hard ? "Hard delete" : "Trash"} task ${task.taskKey ?? task.id}`,
      reversible: !hard,
    },
    ctx,
  );

  if (!ctx?.suppressSse) {
    publishTaskEvent(deps, principal, hard ? "deleted" : "trashed", task);
  }
  return { deleted: true, hard, id: taskId };
}

export async function restoreTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  ctx?: ExecutionContext,
): Promise<TaskRecord> {
  assertNonEmptyWritePrincipal(principal, "restore task");
  await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "write",
    { allowTrashed: true },
  );
  const restored = await deps.tx.runInTx(() =>
    deps.taskRepo.restoreTask(principal.workspaceId, taskId),
  );
  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.restore",
      spaceId: restored.spaceId,
      summary: `Restore task ${restored.taskKey ?? restored.id}`,
      reversible: true,
    },
    ctx,
  );
  if (!ctx?.suppressSse) {
    publishTaskEvent(deps, principal, "restored", restored);
  }
  return restored;
}
