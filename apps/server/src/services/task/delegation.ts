import {
  ADE_THREAD_STATUSES,
  asTaskId,
  AUDIT_PRINCIPAL_KINDS,
  cancelTaskDelegationInputSchema,
  CORE_ENTITY_TYPES,
  createId,
  DEFAULT_HOST_KIND,
  delegateTaskInputSchema,
  ID_PREFIXES,
  InkadeError,
  PENDING_THREAD_PREFIX,
  TASK_ASSIGNMENT_RELEASE_REASONS,
  WORKFLOW_STATE_CATEGORIES,
  type AdeThreadBinding,
  type CancelTaskDelegationInput,
  type DelegateTaskInput,
  type TaskAssignmentRecord,
  type TaskAssignmentReleaseReason,
  type TaskId,
  type TaskRecord,
  type ThreadBindingId,
  type UserId,
  type WorkflowStateCategory,
  type WorkspaceId,
  WAKE_REASONS,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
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
  if (raw && (TASK_ASSIGNMENT_RELEASE_REASONS.values as readonly string[]).includes(raw)) {
    return raw as TaskAssignmentReleaseReason;
  }
  return TASK_ASSIGNMENT_RELEASE_REASONS.byKey.UserRevoked;
}

function addSecondsIso(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function shouldMoveToStartedState(category: WorkflowStateCategory | undefined): boolean {
  return (
    category === WORKFLOW_STATE_CATEGORIES.byKey.Triage ||
    category === WORKFLOW_STATE_CATEGORIES.byKey.Backlog ||
    category === WORKFLOW_STATE_CATEGORIES.byKey.Unstarted
  );
}

export interface PromoteDelegatedTaskOptions {
  readonly task?: TaskRecord | undefined;
  readonly requireExistingDelegation?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
}

/**
 * Shared transactional helper that promotes a delegated task to its `started` workflow state and
 * records `cancelRevertStatusId` in the same transaction as the binding transition into `running`.
 * Callers must invoke this inside their existing database transaction.
 *
 * Idempotency: only tasks still in a pre-start category (`triage` / `backlog` / `unstarted`) move;
 * already started/completed/canceled, trashed, or foreign-delegated tasks are left untouched, and
 * an existing `cancelRevertStatusId` is preserved instead of being overwritten.
 */
export async function promoteDelegatedTaskToStartedInTx(
  kernel: Pick<InkadeDbKernel, "work">,
  workspaceId: WorkspaceId,
  binding: Pick<AdeThreadBinding, "id" | "target" | "status">,
  options: PromoteDelegatedTaskOptions = {},
): Promise<TaskRecord | null> {
  if (binding.status !== ADE_THREAD_STATUSES.byKey.Running || binding.target.entityType !== CORE_ENTITY_TYPES.byKey.Task) return null;
  const taskId = asTaskId(binding.target.entityId);
  const task = options.task ?? (await kernel.work.getTaskById(workspaceId, taskId));
  if (!task || task.trashedAt !== null || task.completedAt !== null || task.canceledAt !== null) {
    return null;
  }
  if (
    options.requireExistingDelegation !== false &&
    task.delegatedBindingId !== binding.id
  ) {
    return null;
  }
  const currentState = await kernel.work.getWorkflowStateById(workspaceId, task.statusId);
  if (!shouldMoveToStartedState(currentState?.category)) return null;
  const startedState = await pickApplicableWorkflowState(
    kernel,
    workspaceId,
    task.spaceId,
    task.projectId,
    ["started"],
  );
  if (!startedState || startedState.id === task.statusId) return null;
  return kernel.work.setTaskDelegation(workspaceId, task.id, {
    bindingId: binding.id,
    nextStatusId: startedState.id,
    cancelRevertStatusId: task.cancelRevertStatusId ?? task.statusId,
    ...(options.expectedVersion !== undefined
      ? { expectedVersion: options.expectedVersion }
      : {}),
  });
}

/**
 * Single eligibility gate shared by all thread-binding write paths that may move a binding into
 * `running` (`upsertBinding`, `updateBinding`, `renewLease`, `claimBinding`, `approveBindingOp`,
 * and Sync V3 `thread_binding.upsert`). Eligibility is decided solely by the persisted target
 * status, never by the previous status, so recovery from `waiting_input`/`failed` promotes exactly
 * like `queued -> running`. Callers must invoke this inside the same database transaction as the
 * binding write.
 */
export async function promoteDelegatedTaskOnRunningBindingInTx(
  kernel: Pick<InkadeDbKernel, "work">,
  workspaceId: WorkspaceId,
  binding: Pick<AdeThreadBinding, "id" | "target" | "status">,
): Promise<TaskRecord | null> {
  if (binding.status !== ADE_THREAD_STATUSES.byKey.Running) return null;
  return promoteDelegatedTaskToStartedInTx(kernel, workspaceId, binding);
}

async function resolveBindingForDelegation(
  deps: TaskServiceDeps,
  principal: Principal,
  task: TaskRecord,
  parsed: ReturnType<typeof delegateTaskInputSchema.parse>,
): Promise<AdeThreadBinding> {
  if (parsed.bindingId) {
    const existing = await deps.kernel.object.getThreadBindingById(
      principal.workspaceId,
      parsed.bindingId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${parsed.bindingId}" not found`);
    }
    if (existing.releasedAt !== null || existing.status === ADE_THREAD_STATUSES.byKey.Canceled) {
      throw new InkadeError(
        "CONFLICT",
        `Thread binding "${existing.id}" is already released or canceled`,
      );
    }
    if (existing.target.entityType !== CORE_ENTITY_TYPES.byKey.Task || existing.target.entityId !== task.id) {
      throw new InkadeError(
        "CONFLICT",
        `Thread binding "${existing.id}" targets another entity`,
      );
    }
    return existing;
  }

  return deps.kernel.object.upsertThreadBinding(
    principal.workspaceId,
    {
      adeKind: parsed.adeKind ?? DEFAULT_HOST_KIND,
      externalWorkspaceId: parsed.externalWorkspaceId ?? null,
      externalThreadId:
        parsed.externalThreadId ??
        `${PENDING_THREAD_PREFIX}${createId(ID_PREFIXES.threadBinding)}`,
      target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
      spaceId: task.spaceId,
      title: parsed.title ?? task.title,
      status: ADE_THREAD_STATUSES.byKey.Queued,
      leaseExpiresAt: addSecondsIso(parsed.leaseDurationSec ?? 1800),
    },
    { createdByTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null },
  );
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
    deps.kernel,
    principal,
    taskId,
    "write",
  );

  const outcome = await deps.kernel.withTx(async () => {
    const binding = await resolveBindingForDelegation(deps, principal, task, parsed);
    let updatedTask: TaskRecord;
    if (binding.status === ADE_THREAD_STATUSES.byKey.Running) {
      const promoted = await promoteDelegatedTaskToStartedInTx(
        deps.kernel,
        principal.workspaceId,
        binding,
        {
          task,
          requireExistingDelegation: false,
          ...(parsed.expectedVersion !== undefined
            ? { expectedVersion: parsed.expectedVersion }
            : {}),
        },
      );
      updatedTask =
        promoted ??
        (await deps.kernel.work.setTaskDelegation(principal.workspaceId, task.id, {
          bindingId: binding.id,
          ...(parsed.expectedVersion !== undefined
            ? { expectedVersion: parsed.expectedVersion }
            : {}),
        }));
    } else {
      updatedTask = await deps.kernel.work.setTaskDelegation(principal.workspaceId, task.id, {
        bindingId: binding.id,
        ...(parsed.expectedVersion !== undefined
          ? { expectedVersion: parsed.expectedVersion }
          : {}),
      });
    }
    const assignment = await deps.kernel.work.recordAssignment(principal.workspaceId, {
      taskId: task.id,
      bindingId: binding.id,
    });
    return {
      task: updatedTask,
      binding: { ...binding, targetTitle: updatedTask.title },
      assignment,
    };
  });

  if (deps.onWakeEvent) {
    await deps.onWakeEvent(
      {
        eventType: WAKE_REASONS.byKey.TaskDelegated,
        workspaceId: principal.workspaceId,
        spaceId: outcome.task.spaceId,
        target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: outcome.task.id },
        bindingId: outcome.binding.id,
        triggerActorType: principal.actorType,
        triggerActorId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : principal.tokenId,
        prompt: parsed.prompt,
        payload: {
          taskId: outcome.task.id,
          taskKey: outcome.task.taskKey,
          title: outcome.task.title,
          statusId: outcome.task.statusId,
          assignmentId: outcome.assignment.id,
          ...(parsed.prompt ? { prompt: parsed.prompt } : {}),
        },
      },
      ctx,
    );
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
  publishTaskEvent(deps, principal, "updated", outcome.task, ctx, {
    delegatedBindingId: outcome.binding.id,
  });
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
    deps.kernel,
    principal,
    taskId,
    "write",
  );
  const releaseReason = normalizeReleaseReason(input?.reason);
  const previousBindingId = task.delegatedBindingId;

  const outcome = await deps.kernel.withTx(async () => {
    const updatedTask = await deps.kernel.work.setTaskDelegation(principal.workspaceId, task.id, {
      bindingId: null,
      cancelRevertStatusId: null,
      ...(input?.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    });
    await deps.kernel.work.releaseActiveAssignment(
      principal.workspaceId,
      task.id,
      releaseReason,
    );
    let releasedBinding: AdeThreadBinding | null = null;
    if (previousBindingId) {
      const existing = await deps.kernel.object.getThreadBindingById(
        principal.workspaceId,
        previousBindingId,
      );
      if (existing) {
        releasedBinding =
          existing.releasedAt === null
            ? await deps.kernel.object.releaseThreadBinding(principal.workspaceId, existing.id)
            : existing;
      }
    }
    return {
      task: updatedTask,
      binding: releasedBinding ? { ...releasedBinding, targetTitle: updatedTask.title } : null,
    };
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
  publishTaskEvent(deps, principal, "revoked", outcome.task, ctx);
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
    deps.kernel,
    principal,
    taskId,
    "write",
  );
  const bindingId = task.delegatedBindingId;
  const now = new Date().toISOString();
  let cancelState: "canceled" | "cancel_requested" | "released" = "released";

  const outcome = await deps.kernel.withTx(async () => {
    let binding = bindingId
      ? await deps.kernel.object.getThreadBindingById(principal.workspaceId, bindingId)
      : null;
    const revertStatusId =
      parsed.revertToPriorStatus && task.cancelRevertStatusId ? task.cancelRevertStatusId : undefined;

    if (binding && !force && binding.releasedAt === null) {
      cancelState = "cancel_requested";
      binding = await deps.kernel.object.updateThreadBinding(principal.workspaceId, binding.id, {
        cancelRequestedAt: binding.cancelRequestedAt ?? now,
      });
      const updatedTask = await deps.kernel.work.setTaskDelegation(principal.workspaceId, task.id, {
        bindingId: binding.id,
        ...(revertStatusId ? { nextStatusId: revertStatusId } : {}),
        cancelRevertStatusId: null,
        ...(parsed.expectedVersion !== undefined ? { expectedVersion: parsed.expectedVersion } : {}),
      });
      return { task: updatedTask, binding };
    }

    if (binding && binding.releasedAt === null) {
      binding = await deps.kernel.object.updateThreadBinding(principal.workspaceId, binding.id, {
        status: ADE_THREAD_STATUSES.byKey.Canceled,
        cancelRequestedAt: binding.cancelRequestedAt ?? now,
      });
      binding = await deps.kernel.object.releaseThreadBinding(principal.workspaceId, binding.id);
    }
    await deps.kernel.work.releaseActiveAssignment(
      principal.workspaceId,
      task.id,
      "user_revoked",
      now,
    );
    cancelState = binding ? "canceled" : "released";
    const updatedTask = await deps.kernel.work.setTaskDelegation(principal.workspaceId, task.id, {
      bindingId: null,
      ...(revertStatusId ? { nextStatusId: revertStatusId } : {}),
      cancelRevertStatusId: null,
      ...(parsed.expectedVersion !== undefined ? { expectedVersion: parsed.expectedVersion } : {}),
    });
    return { task: updatedTask, binding };
  });

  if (bindingId && deps.onWakeEvent) {
    await deps.onWakeEvent(
      {
        eventType: WAKE_REASONS.byKey.CancelRequested,
        workspaceId: principal.workspaceId,
        spaceId: outcome.task.spaceId,
        target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: outcome.task.id },
        bindingId,
        triggerActorType: principal.actorType,
        triggerActorId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : principal.tokenId,
        reason: parsed.reason,
        payload: {
          taskId: outcome.task.id,
          taskKey: outcome.task.taskKey,
          bindingId,
          cancelState,
          ...(parsed.reason ? { reason: parsed.reason } : {}),
        },
      },
      ctx,
    );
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
  publishTaskEvent(deps, principal, "revoked", outcome.task, ctx, { cancelState });
  return {
    task: outcome.task,
    binding: outcome.binding ? { ...outcome.binding, targetTitle: outcome.task.title } : null,
    cancelState,
  };
}

export async function listAssignmentsOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
): Promise<readonly TaskAssignmentRecord[]> {
  await loadAuthorizedTask(
    deps.kernel,
    principal,
    taskId,
    "read",
  );
  return deps.kernel.work.listAssignmentsByTask(principal.workspaceId, taskId);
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
    deps.kernel,
    principal,
    taskId,
    "write",
  );

  const willDelegate = input.bindingId !== undefined;
  let currentTask: TaskRecord = task;
  if (input.assigneeId !== undefined) {
    currentTask = await deps.kernel.withTx(() =>
      deps.kernel.work.updateTask(principal.workspaceId, taskId, {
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
  if (input.assigneeId !== undefined) {
    publishTaskEvent(deps, principal, "updated", currentTask, ctx);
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
    deps.kernel,
    principal,
    taskId,
    "write",
  );
  let updated = await deps.kernel.withTx(() =>
    deps.kernel.work.updateTask(principal.workspaceId, taskId, {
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
  } else {
    publishTaskEvent(deps, principal, "updated", updated, ctx);
  }
  return updated;
}
