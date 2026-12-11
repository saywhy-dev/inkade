import {
  cancelTaskDelegationInputSchema,
  createId,
  DEFAULT_HOST_KIND,
  delegateTaskInputSchema,
  ID_PREFIXES,
  InkadeError,
  TASK_ASSIGNMENT_RELEASE_REASONS,
  type AdeThreadBinding,
  type CancelTaskDelegationInput,
  type DelegateTaskInput,
  type TaskAssignmentRecord,
  type TaskAssignmentReleaseReason,
  type TaskId,
  type TaskRecord,
  type ThreadBindingId,
  type UserId,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { assertNonEmptyWritePrincipal, loadAuthorizedTask } from "../scope-guard.ts";
import {
  buildTaskRestoreUndoPayload,
  pickApplicableWorkflowState,
  publishTaskEvent,
  recordTaskAudit,
  type TaskCancelDelegateResult,
  type TaskDelegationResult,
  type TaskReleaseDelegateResult,
  type TaskServiceDeps,
} from "./types.ts";

function normalizeReleaseReason(raw?: string): TaskAssignmentReleaseReason {
  if (raw && (TASK_ASSIGNMENT_RELEASE_REASONS as readonly string[]).includes(raw)) {
    return raw as TaskAssignmentReleaseReason;
  }
  return "user_revoked";
}

function addSecondsIso(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function shouldMoveToStartedState(category: string | undefined): boolean {
  return category === "triage" || category === "backlog" || category === "unstarted";
}

async function resolveBindingForDelegation(
  deps: TaskServiceDeps,
  principal: Principal,
  task: TaskRecord,
  parsed: ReturnType<typeof delegateTaskInputSchema.parse>,
): Promise<AdeThreadBinding> {
  if (parsed.bindingId) {
    const existing = await deps.threadBindingRepo.getThreadBindingById(
      principal.workspaceId,
      parsed.bindingId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${parsed.bindingId}" not found`);
    }
    if (existing.releasedAt !== null || existing.status === "canceled") {
      throw new InkadeError(
        "CONFLICT",
        `Thread binding "${existing.id}" is already released or canceled`,
      );
    }
    if (existing.target.entityType !== "task" || existing.target.entityId !== task.id) {
      throw new InkadeError(
        "CONFLICT",
        `Thread binding "${existing.id}" targets another entity`,
      );
    }
    return existing;
  }

  return deps.threadBindingRepo.upsertThreadBinding(principal.workspaceId, {
    adeKind: parsed.adeKind ?? DEFAULT_HOST_KIND,
    externalWorkspaceId: parsed.externalWorkspaceId ?? null,
    externalThreadId:
      parsed.externalThreadId ?? `task-thread-${task.id}-${createId(ID_PREFIXES.threadBinding)}`,
    target: { entityType: "task", entityId: task.id },
    spaceId: task.spaceId,
    title: parsed.title ?? task.title,
    status: "queued",
    leaseExpiresAt: addSecondsIso(parsed.leaseDurationSec ?? 1800),
  });
}

export async function delegateToAgentOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  rawInput: DelegateTaskInput,
  ctx?: ExecutionContext,
): Promise<TaskDelegationResult> {
  assertNonEmptyWritePrincipal(principal, "delegate task");
  const parsed = delegateTaskInputSchema.parse(rawInput);
  const { task } = await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "write",
  );

  const outcome = await deps.tx.runInTx(async () => {
    const binding = await resolveBindingForDelegation(deps, principal, task, parsed);
    const currentState = await deps.workflowStateRepo.getWorkflowStateById(
      principal.workspaceId,
      task.statusId,
    );
    let nextStatusId: TaskRecord["statusId"] | undefined;
    let cancelRevertStatusId: TaskRecord["statusId"] | null | undefined;
    if (shouldMoveToStartedState(currentState?.category)) {
      const startedState = await pickApplicableWorkflowState(
        deps.workflowStateRepo,
        principal.workspaceId,
        task.spaceId,
        task.projectId,
        ["started"],
      );
      if (startedState && startedState.id !== task.statusId) {
        nextStatusId = startedState.id;
        cancelRevertStatusId = task.statusId;
      }
    }

    const updatedTask = await deps.taskRepo.setTaskDelegation(principal.workspaceId, task.id, {
      bindingId: binding.id,
      ...(nextStatusId ? { nextStatusId } : {}),
      ...(cancelRevertStatusId !== undefined ? { cancelRevertStatusId } : {}),
      ...(parsed.expectedVersion !== undefined ? { expectedVersion: parsed.expectedVersion } : {}),
    });
    const assignment = await deps.taskAssignmentRepo.recordAssignment(principal.workspaceId, {
      taskId: task.id,
      bindingId: binding.id,
    });
    return { task: updatedTask, binding, assignment };
  });

  if (deps.onWakeEvent) {
    await deps.onWakeEvent({
      eventType: "task_delegated",
      workspaceId: principal.workspaceId,
      spaceId: outcome.task.spaceId,
      target: { entityType: "task", entityId: outcome.task.id },
      bindingId: outcome.binding.id,
      triggerActorType: principal.actorType,
      triggerActorId: principal.kind === "user" ? principal.userId : principal.tokenId,
      prompt: parsed.prompt,
      payload: {
        taskId: outcome.task.id,
        taskKey: outcome.task.taskKey,
        title: outcome.task.title,
        statusId: outcome.task.statusId,
        assignmentId: outcome.assignment.id,
        ...(parsed.prompt ? { prompt: parsed.prompt } : {}),
      },
    });
  }

  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.delegate",
      spaceId: outcome.task.spaceId,
      summary: `Delegate task ${outcome.task.taskKey ?? outcome.task.id} to ${outcome.binding.id}`,
      entityId: outcome.task.id,
      entityVersionBefore: task.version,
      entityVersionAfter: outcome.task.version,
      reversible: true,
      undoPayload: buildTaskRestoreUndoPayload(task),
    },
    ctx,
  );
  if (!ctx?.suppressSse) {
    publishTaskEvent(deps, principal, "updated", outcome.task, {
      delegatedBindingId: outcome.binding.id,
    });
  }
  return outcome;
}

export async function releaseDelegateOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  input?: { readonly reason?: string | undefined; readonly expectedVersion?: number | undefined },
  ctx?: ExecutionContext,
): Promise<TaskReleaseDelegateResult> {
  assertNonEmptyWritePrincipal(principal, "release task delegation");
  const { task } = await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "write",
  );
  const releaseReason = normalizeReleaseReason(input?.reason);
  const previousBindingId = task.delegatedBindingId;

  const outcome = await deps.tx.runInTx(async () => {
    const updatedTask = await deps.taskRepo.setTaskDelegation(principal.workspaceId, task.id, {
      bindingId: null,
      cancelRevertStatusId: null,
      ...(input?.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    });
    await deps.taskAssignmentRepo.releaseActiveAssignment(
      principal.workspaceId,
      task.id,
      releaseReason,
    );
    let releasedBinding: AdeThreadBinding | null = null;
    if (previousBindingId) {
      const existing = await deps.threadBindingRepo.getThreadBindingById(
        principal.workspaceId,
        previousBindingId,
      );
      if (existing) {
        releasedBinding =
          existing.releasedAt === null
            ? await deps.threadBindingRepo.releaseThreadBinding(principal.workspaceId, existing.id)
            : existing;
      }
    }
    return { task: updatedTask, binding: releasedBinding };
  });

  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.release_delegate",
      spaceId: outcome.task.spaceId,
      summary: `Release delegate from task ${outcome.task.taskKey ?? outcome.task.id}`,
      entityId: outcome.task.id,
      entityVersionBefore: task.version,
      entityVersionAfter: outcome.task.version,
      reversible: true,
      undoPayload: buildTaskRestoreUndoPayload(task),
    },
    ctx,
  );
  if (!ctx?.suppressSse) publishTaskEvent(deps, principal, "revoked", outcome.task);
  return outcome;
}

export async function cancelDelegateOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  rawInput?: CancelTaskDelegationInput & { readonly force?: boolean | undefined },
  ctx?: ExecutionContext,
): Promise<TaskCancelDelegateResult> {
  assertNonEmptyWritePrincipal(principal, "cancel task delegation");
  const parsed = cancelTaskDelegationInputSchema.parse(rawInput ?? {});
  const force = rawInput?.force === true;
  const { task } = await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "write",
  );
  const bindingId = task.delegatedBindingId;
  const now = new Date().toISOString();
  let cancelState: "canceled" | "cancel_requested" | "released" = "released";

  const outcome = await deps.tx.runInTx(async () => {
    let binding = bindingId
      ? await deps.threadBindingRepo.getThreadBindingById(principal.workspaceId, bindingId)
      : null;
    const revertStatusId =
      parsed.revertToPriorStatus && task.cancelRevertStatusId ? task.cancelRevertStatusId : undefined;

    if (binding && !force && binding.releasedAt === null) {
      cancelState = "cancel_requested";
      binding = await deps.threadBindingRepo.updateThreadBinding(principal.workspaceId, binding.id, {
        cancelRequestedAt: binding.cancelRequestedAt ?? now,
      });
      const updatedTask = await deps.taskRepo.setTaskDelegation(principal.workspaceId, task.id, {
        bindingId: binding.id,
        ...(revertStatusId ? { nextStatusId: revertStatusId } : {}),
        cancelRevertStatusId: null,
        ...(parsed.expectedVersion !== undefined ? { expectedVersion: parsed.expectedVersion } : {}),
      });
      return { task: updatedTask, binding };
    }

    if (binding && binding.releasedAt === null) {
      binding = await deps.threadBindingRepo.updateThreadBinding(principal.workspaceId, binding.id, {
        status: "canceled",
        cancelRequestedAt: binding.cancelRequestedAt ?? now,
      });
      binding = await deps.threadBindingRepo.releaseThreadBinding(principal.workspaceId, binding.id);
    }
    await deps.taskAssignmentRepo.releaseActiveAssignment(
      principal.workspaceId,
      task.id,
      "user_revoked",
      now,
    );
    cancelState = binding ? "canceled" : "released";
    const updatedTask = await deps.taskRepo.setTaskDelegation(principal.workspaceId, task.id, {
      bindingId: null,
      ...(revertStatusId ? { nextStatusId: revertStatusId } : {}),
      cancelRevertStatusId: null,
      ...(parsed.expectedVersion !== undefined ? { expectedVersion: parsed.expectedVersion } : {}),
    });
    return { task: updatedTask, binding };
  });

  if (bindingId && deps.onWakeEvent) {
    await deps.onWakeEvent({
      eventType: "cancel_requested",
      workspaceId: principal.workspaceId,
      spaceId: outcome.task.spaceId,
      target: { entityType: "task", entityId: outcome.task.id },
      bindingId,
      triggerActorType: principal.actorType,
      triggerActorId: principal.kind === "user" ? principal.userId : principal.tokenId,
      reason: parsed.reason,
      payload: {
        taskId: outcome.task.id,
        taskKey: outcome.task.taskKey,
        bindingId,
        cancelState,
        ...(parsed.reason ? { reason: parsed.reason } : {}),
      },
    });
  }

  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.cancel_delegate",
      spaceId: outcome.task.spaceId,
      summary: `Cancel delegate (${cancelState}) on task ${outcome.task.taskKey ?? outcome.task.id}`,
      entityId: outcome.task.id,
      entityVersionBefore: task.version,
      entityVersionAfter: outcome.task.version,
      reversible: true,
      undoPayload: buildTaskRestoreUndoPayload(task),
    },
    ctx,
  );
  if (!ctx?.suppressSse) publishTaskEvent(deps, principal, "revoked", outcome.task, { cancelState });
  return { task: outcome.task, binding: outcome.binding, cancelState };
}

export async function listAssignmentsOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
): Promise<readonly TaskAssignmentRecord[]> {
  await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "read",
  );
  return deps.taskAssignmentRepo.listAssignmentsByTask(principal.workspaceId, taskId);
}

export async function assignTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  input: {
    readonly assigneeId?: UserId | null | undefined;
    readonly bindingId?: ThreadBindingId | undefined;
    readonly expectedVersion?: number | undefined;
  },
  ctx?: ExecutionContext,
): Promise<{
  readonly task: TaskRecord;
  readonly binding?: AdeThreadBinding | undefined;
  readonly assignment?: TaskAssignmentRecord | undefined;
}> {
  assertNonEmptyWritePrincipal(principal, "assign task");
  const { task } = await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "write",
  );

  const willDelegate = input.bindingId !== undefined;
  let currentTask: TaskRecord = task;
  if (input.assigneeId !== undefined) {
    currentTask = await deps.tx.runInTx(() =>
      deps.taskRepo.updateTask(principal.workspaceId, taskId, {
        assigneeId: input.assigneeId,
        ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      }),
    );
    await recordTaskAudit(
      deps,
      principal,
      {
        action: "task.assign",
        spaceId: currentTask.spaceId,
        summary: `Assign task ${currentTask.taskKey ?? currentTask.id}`,
        entityId: currentTask.id,
        entityVersionBefore: task.version,
        entityVersionAfter: currentTask.version,
        reversible: true,
        undoPayload: buildTaskRestoreUndoPayload(task),
        ...(willDelegate ? { recordImmediately: true } : {}),
      },
      ctx,
    );
  }
  if (input.bindingId !== undefined) {
    return delegateToAgentOp(deps, principal, taskId, { bindingId: input.bindingId }, ctx);
  }
  if (!ctx?.suppressSse && input.assigneeId !== undefined) {
    publishTaskEvent(deps, principal, "updated", currentTask);
  }
  return { task: currentTask };
}

export async function unassignTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  input?: {
    readonly releaseDelegate?: boolean | undefined;
    readonly reason?: TaskAssignmentReleaseReason | undefined;
    readonly expectedVersion?: number | undefined;
  },
  ctx?: ExecutionContext,
): Promise<TaskRecord> {
  assertNonEmptyWritePrincipal(principal, "unassign task");
  const { task: before } = await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "write",
  );
  let updated = await deps.tx.runInTx(() =>
    deps.taskRepo.updateTask(principal.workspaceId, taskId, {
      assigneeId: null,
      ...(input?.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    }),
  );
  const willReleaseDelegate = Boolean(input?.releaseDelegate && updated.delegatedBindingId);
  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.unassign",
      spaceId: updated.spaceId,
      summary: `Unassign task ${updated.taskKey ?? updated.id}`,
      entityId: updated.id,
      entityVersionBefore: before.version,
      entityVersionAfter: updated.version,
      reversible: true,
      undoPayload: buildTaskRestoreUndoPayload(before),
      ...(willReleaseDelegate ? { recordImmediately: true } : {}),
    },
    ctx,
  );
  if (willReleaseDelegate) {
    const released = await releaseDelegateOp(deps, principal, taskId, { reason: input?.reason }, ctx);
    updated = released.task;
  } else if (!ctx?.suppressSse) {
    publishTaskEvent(deps, principal, "updated", updated);
  }
  return updated;
}
