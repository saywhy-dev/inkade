import {
  asOutlineNodeId,
  createId,
  ID_PREFIXES,
  InkadeError,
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
} from "@inkade/core";
import type { ThreadBindingRepo, TransactionRunner } from "@inkade/db";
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
  type PolymorphicTargetRepos,
} from "./target-auth.ts";
import { resolvePrincipalSenderId } from "./types.ts";

export interface ThreadBindingServiceRepos extends PolymorphicTargetRepos {
  readonly tx: TransactionRunner;
  readonly threadBindingRepo: ThreadBindingRepo;
}

export interface RequestCancelBindingInput {
  readonly reason?: string | undefined;
  readonly force?: boolean | undefined;
}

export interface AckCancelBindingInput {
  readonly status?: "canceled" | "completed" | "failed" | "queued" | undefined;
  readonly lastSummary?: string | null | undefined;
}

export interface BindingOpsDeps {
  readonly repos: ThreadBindingServiceRepos;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
  readonly wakeService?: WakeService | undefined;
  readonly steerRateLimiter: SlidingWindowRateLimiter;
}

export function nodeIdForTarget(target: EntityRef): OutlineNodeId | null {
  return target.entityType === "outline_node" ? asOutlineNodeId(target.entityId) : null;
}

export async function withBindingNotFound<T>(bindingId: ThreadBindingId, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
  }
}

export async function requireAuthorizedBindingOp(
  repos: ThreadBindingServiceRepos,
  principal: Principal,
  bindingId: ThreadBindingId,
  action: ScopeAction,
  options: { readonly allowTrashed?: boolean | undefined; readonly allSpaces?: readonly Space[] | undefined } = {},
): Promise<{ readonly binding: AdeThreadBinding; readonly loaded: LoadedEntityTarget; readonly allSpaces: readonly Space[] }> {
  const binding = await repos.threadBindingRepo.getThreadBindingById(principal.workspaceId, bindingId);
  if (!binding) {
    throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
  }
  const { loaded, allSpaces } = await withBindingNotFound(bindingId, () =>
    authorizeTargetEntity(repos, principal, binding.target, action, {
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
): void {
  publishTargetEntityChanged(sseHub, principal, loaded, {
    entity: "thread_binding",
    action,
    entityId: bindingId,
    ...(meta ? { meta } : {}),
  });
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
  if (principal.scope.permission === "read") {
    throw new InkadeError("FORBIDDEN", 'token permission "read" cannot request cancellation');
  }
  const { binding, loaded } = await requireAuthorizedBindingOp(deps.repos, principal, bindingId, "append");
  if (binding.releasedAt !== null) {
    throw new InkadeError("CONFLICT", `Thread binding "${bindingId}" has already been released`);
  }
  const now = new Date().toISOString();
  const force = input.force === true;
  const cancelRequestedAt = binding.cancelRequestedAt ?? now;
  const updated = await deps.repos.tx.runInTx(async () => {
    const next = await deps.repos.threadBindingRepo.updateThreadBinding(principal.workspaceId, bindingId, {
      cancelRequestedAt,
      lastSyncedAt: now,
      ...(force ? { status: "canceled", leaseExpiresAt: null } : {}),
    });
    return force ? deps.repos.threadBindingRepo.releaseThreadBinding(principal.workspaceId, bindingId, now) : next;
  });
  await auditBindingMutationOp(deps.auditService, principal, loaded, bindingId, {
    action: "thread.binding.cancel_request",
    summary: `Cancel requested for "${binding.title}"`,
    reason: "Cancel signal dispatched to agent thread",
    direct: true,
  }, ctx);
  emitBindingSseOp(deps.sseHub, principal, loaded, "updated", updated.id, { cancelRequestedAt, forced: force });
  if (!force) {
    const reasonText = input.reason?.trim() || "Cancellation requested by Inkade";
    await deps.wakeService?.enqueueWake(principal, {
      target: loaded.target,
      bindingId: updated.id,
      reason: "cancel_requested",
      senderKind: principal.kind === "user" ? "owner" : "system",
      senderName: principal.kind === "user" ? "Owner" : principal.tokenName,
      senderPrincipalId: resolvePrincipalSenderId(principal),
      nodeId: nodeIdForTarget(loaded.target),
      summary: `Cancel: ${reasonText}`.slice(0, 120),
      messageText: reasonText,
    });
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
  const { binding, loaded } = await requireAuthorizedBindingOp(deps.repos, principal, bindingId, "append", {
    allowTrashed: true,
  });
  const now = new Date().toISOString();
  const released = await deps.repos.tx.runInTx(async () => {
    await deps.repos.threadBindingRepo.updateThreadBinding(principal.workspaceId, bindingId, {
      status: input.status ?? "canceled",
      lastAckAt: now,
      cancelRequestedAt: binding.cancelRequestedAt ?? now,
      leaseExpiresAt: null,
      lastSyncedAt: now,
      ...(input.lastSummary !== undefined ? { lastSummary: input.lastSummary } : {}),
    });
    return deps.repos.threadBindingRepo.releaseThreadBinding(principal.workspaceId, bindingId, now);
  });
  await auditBindingMutationOp(deps.auditService, principal, loaded, bindingId, {
    action: "thread.binding.cancel_ack",
    summary: `Cancel acknowledged by "${binding.title}"`,
    reason: "Agent acknowledged thread cancellation",
    direct: true,
  }, ctx);
  emitBindingSseOp(deps.sseHub, principal, loaded, "updated", released.id, { lastAckAt: now });
  return { ...released, targetTitle: loaded.title };
}

export async function approveBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  input: ApproveThreadBindingInput,
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  const { binding, loaded } = await requireAuthorizedBindingOp(deps.repos, principal, bindingId, "write");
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
  const nextStatus: AdeThreadStatus = input.decision === "denied" ? "failed" : "running";
  const isBlockingQuestion = pending?.requestKind === "blocking_question";
  const wakeMessage = input.note?.trim()
    ? isBlockingQuestion ? input.note.trim() : `${input.decision}: ${input.note.trim()}`
    : `Decision: ${input.decision}${input.alwaysAllow ? " (alwaysAllow)" : ""}`;

  const updated = await deps.repos.threadBindingRepo.updateThreadBinding(principal.workspaceId, bindingId, {
    status: nextStatus,
    unreadResult: false,
    pendingApproval: nextPendingApproval,
    lastSyncedAt: now,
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
  });
  await deps.wakeService?.enqueueWake(principal, {
    target: loaded.target,
    bindingId: updated.id,
    reason: isBlockingQuestion ? "blocking_reply" : "approval_decision",
    senderKind: principal.kind === "user" ? "owner" : "system",
    senderName: principal.kind === "user" ? "Owner" : principal.tokenName,
    senderPrincipalId,
    nodeId: nodeIdForTarget(loaded.target),
    summary: `${isBlockingQuestion ? "Reply" : "Approval"} (${input.decision}): ${binding.title}`.slice(0, 120),
    messageText: wakeMessage,
  });
  return { ...updated, targetTitle: loaded.title };
}

export async function steerBindingOp(
  deps: BindingOpsDeps,
  principal: Principal,
  bindingId: ThreadBindingId,
  input: SteerThreadBindingInput,
  ctx?: ExecutionContext,
): Promise<AdeThreadBinding> {
  if (principal.scope.permission === "read") {
    throw new InkadeError("FORBIDDEN", 'token permission "read" cannot steer thread bindings');
  }
  const action = principal.kind === "user" || principal.scope.allowGovernanceMutation === true ? "append" : "write";
  const { binding, loaded } = await requireAuthorizedBindingOp(deps.repos, principal, bindingId, action);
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
  const updated = await deps.repos.threadBindingRepo.updateThreadBinding(principal.workspaceId, bindingId, {
    steeringQueue: [...(binding.steeringQueue ?? []), note],
    lastSyncedAt: now,
  });
  await auditBindingMutationOp(deps.auditService, principal, loaded, bindingId, {
    action: "thread.binding.steer",
    summary: `Queued ${input.mode} steering note on "${binding.title}"`,
    reason: "Steering note queued for external thread",
    direct: true,
  }, ctx);
  emitBindingSseOp(deps.sseHub, principal, loaded, "steered", updated.id);
  await deps.wakeService?.enqueueWake(principal, {
    target: loaded.target,
    bindingId: updated.id,
    reason: "steering",
    senderKind: principal.kind === "user" ? "owner" : "system",
    senderName: principal.kind === "user" ? "Owner" : principal.tokenName,
    senderPrincipalId,
    nodeId: nodeIdForTarget(loaded.target),
    summary: input.text.trim().slice(0, 120),
    messageText: input.text,
  });
  return { ...updated, targetTitle: loaded.title };
}
