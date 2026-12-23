import {
  ADE_THREAD_STATUSES,
  AGENT_APPROVAL_DECISIONS,
  AGENT_PENDING_REQUEST_KINDS,
  asOutlineNodeId,
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  createId,
  ID_PREFIXES,
  InkadeError,
  TOKEN_PERMISSIONS,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentPendingApproval,
  type AgentSteeringNote,
  type ApproveThreadBindingInput,
  type EntityRef,
  type InkadeEntityChangeAction,
  type OutlineNodeId,
  type ScopeAction,
  type Space,
  type SteerThreadBindingInput,
  type ThreadBindingId,
  type UpdateThreadBindingInput,
  WAKE_REASONS,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { SlidingWindowRateLimiter } from "../../lib/rate-limiter.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import { resolvePrincipalActorKey, rethrowAsResourceNotFound } from "../scope-guard.ts";
import type { WakeService } from "../wake-service.ts";
import {
  authorizeTargetEntity,
  publishTargetEntityChanged,
  type LoadedEntityTarget,
} from "../entity-target-auth.ts";
import { promoteDelegatedTaskOnRunningBindingInTx } from "../task/delegation.ts";
import { resolvePrincipalSenderId, type ThreadBindingServiceKernel } from "./types.ts";
export type { ThreadBindingServiceKernel } from "./types.ts";

export interface RequestCancelBindingInput {
  readonly reason?: string | undefined;
  readonly force?: boolean | undefined;
}

export interface AckCancelBindingInput {
  readonly status?:
    | Extract<AdeThreadStatus, "canceled">
    | Extract<AdeThreadStatus, "completed">
    | Extract<AdeThreadStatus, "failed">
    | Extract<AdeThreadStatus, "queued">
    | undefined;
  readonly lastSummary?: string | null | undefined;
}

export interface BindingOpsDeps {
  readonly kernel: ThreadBindingServiceKernel;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
  readonly wakeService?: WakeService | undefined;
  readonly steerRateLimiter: SlidingWindowRateLimiter;
}

function nodeIdForTarget(target: EntityRef): OutlineNodeId | null {
  return target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? asOutlineNodeId(target.entityId) : null;
}

async function withBindingNotFound<T>(bindingId: ThreadBindingId, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
  }
}

export async function requireAuthorizedBindingOp(
  kernel: ThreadBindingServiceKernel,
  principal: Principal,
  bindingId: ThreadBindingId,
  action: ScopeAction,
  options: { readonly allowTrashed?: boolean | undefined; readonly allSpaces?: readonly Space[] | undefined } = {},
): Promise<{ readonly binding: AdeThreadBinding; readonly loaded: LoadedEntityTarget; readonly allSpaces: readonly Space[] }> {
  const binding = await kernel.object.getThreadBindingById(principal.workspaceId, bindingId);
  if (!binding) {
    throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
  }
  const { loaded, allSpaces } = await withBindingNotFound(bindingId, () =>
    authorizeTargetEntity(kernel, principal, binding.target, action, {
      allowTrashed: options.allowTrashed,
      allSpaces: options.allSpaces,
    }),
  );
  return { binding: { ...binding, targetTitle: loaded.title }, loaded, allSpaces };
}

export function emitBindingSseOp(
  sseHub: SseHub,
  principal: Principal,
  loaded: LoadedEntityTarget,
  action: InkadeEntityChangeAction,
  bindingId: ThreadBindingId,
  meta?: Readonly<Record<string, unknown>>,
  ctx?: ExecutionContext,
): void {
  if (ctx?.suppressSse) return;
  const publish = () =>
    publishTargetEntityChanged(sseHub, principal, loaded, {
      entity: "thread_binding",
      action,
      entityId: bindingId,
      ...(meta ? { meta } : {}),
    });
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
    return;
  }
  publish();
}

export async function auditBindingMutationOp(
  auditService: AuditService | undefined,
  principal: Principal,
  loaded: LoadedEntityTarget,
  bindingId: ThreadBindingId,
  opts: {
    readonly action: string;
    readonly summary: string;
    readonly reason: string;
    readonly direct?: boolean | undefined;
  },
  ctx?: ExecutionContext,
): Promise<void> {
  const base = {
    spaceId: loaded.spaceId,
    documentId: loaded.document?.id ?? null,
    entityType: loaded.target.entityType,
    entityId: loaded.target.entityId,
    reversible: false,
    irreversibleReason: opts.reason,
    summary: opts.summary,
  };
  if (opts.direct) {
    await auditService?.recordCapturedEvent(
      principal,
      { action: opts.action, resource: `thread-binding:${bindingId}`, ...base },
      ctx,
    );
    return;
  }
  await auditService?.captureOrRecord(
    principal,
    { fallbackAction: opts.action, fallbackResource: `thread-binding:${bindingId}`, ...base },
    ctx,
  );
}

export async function requestCancelBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  input: RequestCancelBindingInput = {},
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  if (principal.scope.permission === TOKEN_PERMISSIONS.byKey.Read) {
    throw new InkadeError("FORBIDDEN", 'token permission "read" cannot request cancellation');
  }
  const { binding, loaded } = await requireAuthorizedBindingOp(deps.kernel, principal, bindingId, "append");
  if (binding.releasedAt !== null) {
    throw new InkadeError("CONFLICT", `Thread binding "${bindingId}" has already been released`);
  }
  const now = new Date().toISOString();
  const force = input.force === true;
  const cancelRequestedAt = binding.cancelRequestedAt ?? now;
  const updated = await deps.kernel.tx.runInTx(async () => {
    const next = await deps.kernel.object.updateThreadBinding(principal.workspaceId, bindingId, {
      cancelRequestedAt,
      lastSyncedAt: now,
      ...(force ? { status: ADE_THREAD_STATUSES.byKey.Canceled, leaseExpiresAt: null } : {}),
    });
    return force ? deps.kernel.object.releaseThreadBinding(principal.workspaceId, bindingId, now) : next;
  });
  await auditBindingMutationOp(deps.auditService, principal, loaded, bindingId, {
    action: "thread.binding.cancel_request",
    summary: `Cancel requested for "${binding.title}"`,
    reason: "Cancel signal dispatched to agent thread",
    direct: true,
  }, ctx);
  emitBindingSseOp(
    deps.sseHub,
    principal,
    loaded,
    "updated",
    updated.id,
    { cancelRequestedAt, forced: force },
    ctx,
  );
  if (!force) {
    const reasonText = input.reason?.trim() || "Cancellation requested by Inkade";
    await deps.wakeService?.enqueueWake(
      principal,
      {
        target: loaded.target,
        bindingId: updated.id,
        reason: WAKE_REASONS.byKey.CancelRequested,
        senderKind: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "owner" : "system",
        senderName: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "Owner" : principal.tokenName,
        senderPrincipalId: resolvePrincipalSenderId(principal),
        nodeId: nodeIdForTarget(loaded.target),
        summary: `Cancel: ${reasonText}`.slice(0, 120),
        messageText: reasonText,
      },
      ctx,
    );
  }
  return { ...updated, targetTitle: loaded.title };
}

export async function ackCancelBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  input: AckCancelBindingInput = {},
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  const { binding, loaded } = await requireAuthorizedBindingOp(deps.kernel, principal, bindingId, "append", {
    allowTrashed: true,
  });
  const now = new Date().toISOString();
  const released = await deps.kernel.tx.runInTx(async () => {
    await deps.kernel.object.updateThreadBinding(principal.workspaceId, bindingId, {
      status: input.status ?? "canceled",
      lastAckAt: now,
      cancelRequestedAt: binding.cancelRequestedAt ?? now,
      leaseExpiresAt: null,
      lastSyncedAt: now,
      ...(input.lastSummary !== undefined ? { lastSummary: input.lastSummary } : {}),
    });
    return deps.kernel.object.releaseThreadBinding(principal.workspaceId, bindingId, now);
  });
  await auditBindingMutationOp(deps.auditService, principal, loaded, bindingId, {
    action: "thread.binding.cancel_ack",
    summary: `Cancel acknowledged by "${binding.title}"`,
    reason: "Agent acknowledged thread cancellation",
    direct: true,
  }, ctx);
  emitBindingSseOp(deps.sseHub, principal, loaded, "updated", released.id, { lastAckAt: now }, ctx);
  return { ...released, targetTitle: loaded.title };
}

export async function approveBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  input: ApproveThreadBindingInput,
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  const { binding, loaded } = await requireAuthorizedBindingOp(deps.kernel, principal, bindingId, "write");
  const now = new Date().toISOString();
  const pending = binding.pendingApproval;
  if (pending) {
    if (!input.approvalId || input.approvalId !== pending.id) {
      throw new InkadeError("CONFLICT", `Approval "${pending.id}" is no longer pending; reload the thread binding and answer the current prompt`);
    }
    if (pending.decision != null) throw new InkadeError("CONFLICT", `Approval "${pending.id}" was already answered`);
    if (pending.expiresAt && Date.parse(pending.expiresAt) <= Date.parse(now)) {
      throw new InkadeError("CONFLICT", `Approval "${pending.id}" expired at ${pending.expiresAt}`);
    }
  }
  const senderPrincipalId = resolvePrincipalSenderId(principal);
  await deps.wakeService?.assertRateLimitAvailable(principal.workspaceId, {
    bindingId,
    target: loaded.target,
    senderPrincipalId,
  });
  const nextPendingApproval: AgentPendingApproval = {
    ...(pending ?? { id: createId(ID_PREFIXES.approval), action: binding.title, risk: "medium" as const }),
    decision: input.decision,
    decisionNote: input.note ?? null,
    decidedAt: now,
  };
  const nextStatus: AdeThreadStatus = input.decision === AGENT_APPROVAL_DECISIONS.byKey.Denied ? "failed" : "running";
  const isBlockingQuestion = pending?.requestKind === AGENT_PENDING_REQUEST_KINDS.byKey.BlockingQuestion;
  const wakeMessage = input.note?.trim()
    ? isBlockingQuestion ? input.note.trim() : `${input.decision}: ${input.note.trim()}`
    : `Decision: ${input.decision}${input.alwaysAllow ? " (alwaysAllow)" : ""}`;

  const updated = await deps.kernel.tx.runInTx(async () => {
    const row = await deps.kernel.object.updateThreadBinding(principal.workspaceId, bindingId, {
      status: nextStatus,
      unreadResult: false,
      pendingApproval: nextPendingApproval,
      lastSyncedAt: now,
    });
    await promoteDelegatedTaskOnRunningBindingInTx(deps.kernel, principal.workspaceId, row);
    return row;
  });
  await auditBindingMutationOp(deps.auditService, principal, loaded, bindingId, {
    action: "thread.binding.approve",
    summary: `Approval ${input.decision} on "${binding.title}"${input.alwaysAllow ? " (alwaysAllow)" : ""}`,
    reason: "Approval decision dispatched to agent binding",
    direct: true,
  }, ctx);
  emitBindingSseOp(deps.sseHub, principal, loaded, "approved", updated.id, {
    decision: input.decision,
    alwaysAllow: input.alwaysAllow ?? false,
  }, ctx);
  await deps.wakeService?.enqueueWake(
    principal,
    {
      target: loaded.target,
      bindingId: updated.id,
      reason: isBlockingQuestion ? "blocking_reply" : "approval_decision",
      senderKind: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "owner" : "system",
      senderName: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "Owner" : principal.tokenName,
      senderPrincipalId,
      nodeId: nodeIdForTarget(loaded.target),
      summary: `${isBlockingQuestion ? "Reply" : "Approval"} (${input.decision}): ${binding.title}`.slice(0, 120),
      messageText: wakeMessage,
    },
    ctx,
  );
  return { ...updated, targetTitle: loaded.title };
}

export async function steerBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  input: SteerThreadBindingInput,
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  if (principal.scope.permission === TOKEN_PERMISSIONS.byKey.Read) {
    throw new InkadeError("FORBIDDEN", 'token permission "read" cannot steer thread bindings');
  }
  const action = principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User || principal.scope.allowGovernanceMutation === true ? "append" : "write";
  const { binding, loaded } = await requireAuthorizedBindingOp(deps.kernel, principal, bindingId, action);
  deps.steerRateLimiter.consume(`${principal.workspaceId}::${resolvePrincipalActorKey(principal)}`);
  const senderPrincipalId = resolvePrincipalSenderId(principal);
  await deps.wakeService?.assertRateLimitAvailable(principal.workspaceId, {
    bindingId,
    target: loaded.target,
    senderPrincipalId,
  });
  const now = new Date().toISOString();
  const note: AgentSteeringNote = {
    id: createId(ID_PREFIXES.steeringNote),
    text: input.text,
    mode: input.mode,
    createdAt: now,
    deliveredAt: null,
  };
  const updated = await deps.kernel.object.updateThreadBinding(principal.workspaceId, bindingId, {
    steeringQueue: [...(binding.steeringQueue ?? []), note],
    lastSyncedAt: now,
  });
  await auditBindingMutationOp(deps.auditService, principal, loaded, bindingId, {
    action: "thread.binding.steer",
    summary: `Queued ${input.mode} steering note on "${binding.title}"`,
    reason: "Steering note queued for external thread",
    direct: true,
  }, ctx);
  emitBindingSseOp(deps.sseHub, principal, loaded, "steered", updated.id, undefined, ctx);
  await deps.wakeService?.enqueueWake(
    principal,
    {
      target: loaded.target,
      bindingId: updated.id,
      reason: WAKE_REASONS.byKey.Steering,
      senderKind: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "owner" : "system",
      senderName: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "Owner" : principal.tokenName,
      senderPrincipalId,
      nodeId: nodeIdForTarget(loaded.target),
      summary: input.text.trim().slice(0, 120),
      messageText: input.text,
    },
    ctx,
  );
  return { ...updated, targetTitle: loaded.title };
}

function assertWritePermissionForBindingTransition(principal: Principal, verb: string): void {
  if (principal.scope.permission === TOKEN_PERMISSIONS.byKey.Read || principal.scope.permission === TOKEN_PERMISSIONS.byKey.Append) {
    throw new InkadeError(
      "FORBIDDEN",
      `token permission "${principal.scope.permission}" cannot ${verb} thread bindings`,
    );
  }
}

async function transitionHumanBindingStateOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  opts: {
    readonly verb: string;
    readonly action: string;
    readonly summary: (title: string) => string;
    readonly reason: string;
    readonly validate?: ((binding: AdeThreadBinding, loaded: LoadedEntityTarget) => Promise<void> | void) | undefined;
    readonly patch: (binding: AdeThreadBinding, now: string) => UpdateThreadBindingInput;
    readonly sseMeta?: ((binding: AdeThreadBinding) => Readonly<Record<string, unknown>>) | undefined;
  },
  ctx?: ExecutionContext,
): Promise<{ readonly updated: AdeThreadBinding; readonly loaded: LoadedEntityTarget }> {
  const { binding, loaded } = await requireAuthorizedBindingOp(
    deps.kernel,
    principal,
    bindingId,
    "write",
  );
  assertWritePermissionForBindingTransition(principal, opts.verb);
  await opts.validate?.(binding, loaded);
  const now = new Date().toISOString();
  const updated = await deps.kernel.tx.runInTx(() =>
    deps.kernel.object.updateThreadBinding(principal.workspaceId, bindingId, opts.patch(binding, now)),
  );
  await auditBindingMutationOp(
    deps.auditService,
    principal,
    loaded,
    bindingId,
    {
      action: opts.action,
      summary: opts.summary(binding.title),
      reason: opts.reason,
      direct: true,
    },
    ctx,
  );
  emitBindingSseOp(
    deps.sseHub,
    principal,
    loaded,
    "updated",
    updated.id,
    opts.sseMeta?.(binding),
    ctx,
  );
  return { updated: { ...updated, targetTitle: loaded.title }, loaded };
}

export async function retryBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  const { updated, loaded } = await transitionHumanBindingStateOp(
    deps,
    principal,
    bindingId,
    {
      verb: "retry",
      action: "thread.binding.retry",
      summary: (title) => `Retried thread binding "${title}"`,
      reason: "Thread binding manually retried",
      validate: async (binding, loaded) => {
        if (binding.status === ADE_THREAD_STATUSES.byKey.Running) {
          throw new InkadeError("CONFLICT", `Thread binding "${binding.id}" is already running`);
        }
        if (binding.pendingApproval && binding.pendingApproval.decision == null) {
          throw new InkadeError(
            "CONFLICT",
            `Thread binding "${binding.id}" is waiting on an unresolved approval`,
          );
        }
        await deps.wakeService?.assertRateLimitAvailable(principal.workspaceId, {
          bindingId: binding.id,
          target: loaded.target,
          senderPrincipalId: resolvePrincipalSenderId(principal),
        });
      },
      patch: (_binding, now) => ({
        status: ADE_THREAD_STATUSES.byKey.Queued,
        runningSince: null,
        cancelRequestedAt: null,
        leaseExpiresAt: null,
        releasedAt: null,
        unreadResult: false,
        lastSyncedAt: now,
      }),
      sseMeta: () => ({ retried: true }),
    },
    ctx,
  );
  await deps.wakeService?.enqueueWake(
    principal,
    {
      target: loaded.target,
      bindingId: updated.id,
      reason: loaded.target.entityType === CORE_ENTITY_TYPES.byKey.Task ? "task_delegated" : "steering",
      senderKind: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "owner" : "system",
      senderName: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "Owner" : principal.tokenName,
      senderPrincipalId: resolvePrincipalSenderId(principal),
      nodeId: nodeIdForTarget(loaded.target),
      summary: `Retry: ${updated.title}`.slice(0, 120),
      messageText: `Retry requested for thread binding "${updated.title}".`,
    },
    ctx,
  );
  return updated;
}

export async function undoApprovalOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  const { updated } = await transitionHumanBindingStateOp(
    deps,
    principal,
    bindingId,
    {
      verb: "undo approval on",
      action: "thread.binding.undo_approval",
      summary: (title) => `Undid approval decision on "${title}"`,
      reason: "Approval decision undone by authorized writer",
      validate: (binding) => {
        if (!binding.pendingApproval || binding.pendingApproval.decision == null) {
          throw new InkadeError(
            "CONFLICT",
            `Thread binding "${binding.id}" has no decided approval to undo`,
          );
        }
      },
      patch: (binding, now) => ({
        status: ADE_THREAD_STATUSES.byKey.WaitingInput,
        runningSince: null,
        lastSyncedAt: now,
        pendingApproval: {
          ...binding.pendingApproval!,
          decision: null,
          decisionNote: null,
          decidedAt: null,
        },
      }),
      sseMeta: (binding) => ({
        undoneDecision: binding.pendingApproval?.decision ?? null,
      }),
    },
    ctx,
  );
  return updated;
}

export async function completeBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  const { updated } = await transitionHumanBindingStateOp(
    deps,
    principal,
    bindingId,
    {
      verb: "complete",
      action: "thread.binding.complete",
      summary: (title) => `Marked thread binding "${title}" completed`,
      reason: "Thread binding marked completed",
      patch: (_binding, now) => ({
        status: ADE_THREAD_STATUSES.byKey.Completed,
        unreadResult: false,
        runningSince: null,
        lastSyncedAt: now,
      }),
    },
    ctx,
  );
  return updated;
}

export async function archiveBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  const { updated } = await transitionHumanBindingStateOp(
    deps,
    principal,
    bindingId,
    {
      verb: "archive",
      action: "thread.binding.archive",
      summary: (title) => `Archived thread binding "${title}"`,
      reason: "Thread binding archived",
      patch: (_binding, now) => ({
        status: ADE_THREAD_STATUSES.byKey.Archived,
        runningSince: null,
        lastSyncedAt: now,
      }),
    },
    ctx,
  );
  return updated;
}
