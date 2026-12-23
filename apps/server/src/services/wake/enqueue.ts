import {
  asThreadBindingId,
  AUDIT_PRINCIPAL_KINDS,
  createId,
  ID_PREFIXES,
  InkadeError,
  pickLeastTrustedWakeSender,
  shouldSkipWakeLoop,
  WAKE_REASONS,
  WAKE_SENDER_KINDS,
  type AdeThreadBinding,
  type ApiTokenId,
  type BridgeSessionRecord,
  type EntityRef,
  type ThreadBindingId,
  type WakeEnvelope,
  type WakeSenderKind,
  type WakeSourcePayload,
  type WorkspaceId,
  ADE_THREAD_STATUSES,
} from "@inkade/core";
import type { SlidingWindowRateLimiter } from "../../lib/rate-limiter.ts";
import { formatWakePromptText } from "../../lib/wake-prompt.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import {
  assertBridgeSessionNotForeign,
  findRegisteredSessionOp,
  ownerTokenIdOfSession,
} from "./sessions.ts";
import { authorizeTargetEntity, type LoadedEntityTarget } from "../entity-target-auth.ts";
import {
  buildWakeSenderRateLimitKey,
  buildWakeTargetRateLimitKey,
  extractWakeFeedbackBody,
  resolvePrincipalSenderId,
  WAKE_COALESCE_WINDOW_MS,
  WAKE_RATE_LIMIT_MAX_PER_MIN,
  WAKE_RATE_LIMIT_WINDOW_MS,
  WAKE_ROOT_HOPS_WINDOW_MS,
  type EnqueueWakeInput,
  type WakeServiceKernel,
} from "./types.ts";

/**
 * Publishes one `wake.enqueued` frame and wakes long-polling agents.
 *
 * Inside a `CommandPipeline` (`ctx.postCommit` present) both effects are queued: the long-poll
 * notification through `enqueueWake` and the SSE frame through `enqueueSse`. A rolled-back write
 * therefore notifies zero waiters and emits zero frames. Direct calls outside the pipeline keep
 * the original synchronous behaviour.
 */
export function publishWakeEnqueuedEvent(
  sseHub: SseHub,
  notifyWaiters: (workspaceId: WorkspaceId) => void,
  loaded: Pick<LoadedEntityTarget, "target" | "spaceId" | "entitySubtype" | "tags" | "document">,
  principal: Pick<Principal, "workspaceId" | "actorType">,
  wake: WakeEnvelope,
  ctx?: ExecutionContext,
): void {
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueWake(() => notifyWaiters(principal.workspaceId));
    postCommit.enqueueSse(() => publishWakeEnqueuedEventNow(sseHub, loaded, principal, wake));
    return;
  }
  notifyWaiters(principal.workspaceId);
  publishWakeEnqueuedEventNow(sseHub, loaded, principal, wake);
}

function publishWakeEnqueuedEventNow(
  sseHub: SseHub,
  loaded: Pick<LoadedEntityTarget, "target" | "spaceId" | "entitySubtype" | "tags" | "document">,
  principal: Pick<Principal, "workspaceId" | "actorType">,
  wake: WakeEnvelope,
): void {
  sseHub.publish({
    type: "wake.enqueued",
    workspaceId: principal.workspaceId,
    spaceId: loaded.spaceId,
    entityType: loaded.target.entityType,
    entityId: loaded.target.entityId,
    ...(loaded.document
      ? {
          documentId: loaded.document.id,
          documentKind: loaded.document.kind,
        }
      : {}),
    tags: loaded.tags,
    actorType: principal.actorType,
    payload: { wake },
  });
}

function throwWakeRateLimitError(): never {
  throw new InkadeError(
    "RATE_LIMITED",
    `Wake rate limit exceeded (max ${WAKE_RATE_LIMIT_MAX_PER_MIN} per minute). Please wait before sending again.`,
    { limit: WAKE_RATE_LIMIT_MAX_PER_MIN, windowMs: WAKE_RATE_LIMIT_WINDOW_MS },
  );
}

export async function assertWakeRateLimitAvailableOp(
  kernel: Pick<WakeServiceKernel, "object">,
  rateLimiter: SlidingWindowRateLimiter,
  workspaceId: WorkspaceId,
  target: {
    readonly bindingId?: ThreadBindingId | string | null | undefined;
    readonly target: EntityRef;
    readonly senderPrincipalId?: string | null | undefined;
  },
  nowMs: number = Date.now(),
): Promise<void> {
  const sinceIso = new Date(nowMs - WAKE_RATE_LIMIT_WINDOW_MS).toISOString();
  const targetKey = buildWakeTargetRateLimitKey(workspaceId, target.bindingId, target.target);
  if (rateLimiter.count(targetKey, nowMs) >= WAKE_RATE_LIMIT_MAX_PER_MIN) {
    throwWakeRateLimitError();
  }

  const targetDbCount = await kernel.object.countRecentWakeEvents(workspaceId, {
    bindingId: target.bindingId ? asThreadBindingId(target.bindingId) : null,
    targetType: target.target.entityType,
    targetId: target.target.entityId,
    sinceIso,
  });
  if (targetDbCount >= WAKE_RATE_LIMIT_MAX_PER_MIN) {
    throwWakeRateLimitError();
  }

  if (target.senderPrincipalId) {
    const senderKey = buildWakeSenderRateLimitKey(workspaceId, target.senderPrincipalId);
    if (rateLimiter.count(senderKey, nowMs) >= WAKE_RATE_LIMIT_MAX_PER_MIN) {
      throwWakeRateLimitError();
    }
    const senderDbCount = await kernel.object.countRecentWakeEvents(workspaceId, {
      senderPrincipalId: target.senderPrincipalId,
      sinceIso,
    });
    if (senderDbCount >= WAKE_RATE_LIMIT_MAX_PER_MIN) {
      throwWakeRateLimitError();
    }
  }
}

function isSelfTriggeredWake(params: {
  readonly senderPrincipalId: string;
  readonly senderBindingId?: ThreadBindingId | null | undefined;
  readonly senderExternalThreadId?: string | null | undefined;
  readonly effectiveBindingId: ThreadBindingId | null;
  readonly targetExternalThreadId: string | null;
  readonly targetTokenId: ApiTokenId | null;
}): boolean {
  if (
    params.senderBindingId &&
    params.effectiveBindingId &&
    params.senderBindingId === params.effectiveBindingId
  ) {
    return true;
  }
  if (
    params.senderExternalThreadId &&
    params.targetExternalThreadId &&
    params.senderExternalThreadId === params.targetExternalThreadId
  ) {
    return true;
  }
  if (
    params.targetTokenId !== null &&
    (params.senderPrincipalId === params.targetTokenId ||
      params.senderPrincipalId === `token:${params.targetTokenId}`)
  ) {
    return true;
  }
  return false;
}

async function resolveWakeBindingAndSession(
  kernel: WakeServiceKernel,
  principal: Principal,
  loaded: LoadedEntityTarget,
  input: EnqueueWakeInput,
): Promise<{
  readonly resolvedBinding: AdeThreadBinding | null;
  readonly resolvedBridgeSession: BridgeSessionRecord | null;
}> {
  if (input.bindingId) {
    const resolvedBinding = await kernel.object.getThreadBindingById(
      principal.workspaceId,
      input.bindingId,
    );
    if (!resolvedBinding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
    }
    if (
      resolvedBinding.target.entityType !== loaded.target.entityType ||
      resolvedBinding.target.entityId !== loaded.target.entityId
    ) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Thread binding "${input.bindingId}" does not belong to ${loaded.target.entityType} "${loaded.target.entityId}"`,
      );
    }
    return { resolvedBinding, resolvedBridgeSession: null };
  }

  if (!input.bridgeSessionId) {
    return { resolvedBinding: null, resolvedBridgeSession: null };
  }

  const resolvedBridgeSession = await kernel.object.getBridgeSessionById(
    principal.workspaceId,
    input.bridgeSessionId,
  );
  if (!resolvedBridgeSession) {
    throw new InkadeError("NOT_FOUND", `Bridge session "${input.bridgeSessionId}" not found`);
  }
  assertBridgeSessionNotForeign(principal, resolvedBridgeSession);
  const resolvedBinding = await kernel.object.upsertThreadBinding(
    principal.workspaceId,
    {
      target: loaded.target,
      spaceId: loaded.spaceId,
      adeKind: resolvedBridgeSession.adeKind,
      externalWorkspaceId: resolvedBridgeSession.workspacePath,
      externalThreadId: resolvedBridgeSession.externalThreadId,
      title: loaded.title,
      status: ADE_THREAD_STATUSES.byKey.Running,
      lastSummary: input.summary.slice(0, 120),
      unreadResult: false,
    },
    { createdByTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null },
  );
  return { resolvedBinding, resolvedBridgeSession };
}

function resolveWakeTargetCoordinates(
  input: EnqueueWakeInput,
  resolvedBinding: AdeThreadBinding | null,
  resolvedBridgeSession: BridgeSessionRecord | null,
): {
  readonly effectiveBindingId: ThreadBindingId | null;
  readonly targetAdeKind: string | null;
  readonly targetExternalThreadId: string | null;
  readonly targetWorkspacePath: string | null;
} {
  return {
    effectiveBindingId: resolvedBinding?.id ?? null,
    targetAdeKind:
      input.targetAdeKind ?? resolvedBinding?.adeKind ?? resolvedBridgeSession?.adeKind ?? null,
    targetExternalThreadId:
      input.targetExternalThreadId ??
      resolvedBinding?.externalThreadId ??
      resolvedBridgeSession?.externalThreadId ??
      null,
    targetWorkspacePath:
      input.targetWorkspacePath ??
      resolvedBridgeSession?.workspacePath ??
      resolvedBinding?.externalWorkspaceId ??
      null,
  };
}

function resolveWakeSenderIdentity(
  principal: Principal,
  input: EnqueueWakeInput,
): { readonly senderKind: WakeSenderKind; readonly senderName: string } {
  // Never allow an API token principal to forge "owner" sender trust.
  let senderKind: WakeSenderKind =
    input.senderKind ?? (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "owner" : "system");
  if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token && senderKind === WAKE_SENDER_KINDS.byKey.Owner) {
    senderKind = WAKE_SENDER_KINDS.byKey.System;
  }
  const senderName =
    input.senderName?.trim() ||
    (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? "Owner" : principal.tokenName || "Agent");
  return { senderKind, senderName };
}

function buildCoalescedWakePatch(params: {
  readonly existing: WakeEnvelope;
  readonly senderKind: WakeSenderKind;
  readonly senderName: string;
  readonly reason: EnqueueWakeInput["reason"];
  readonly target: EntityRef;
  readonly targetTitle: string;
  readonly summary: string;
  readonly messageText: string;
}) {
  const { existing, senderKind, senderName, reason, target, targetTitle, summary, messageText } = params;
  const mergedSenderKind = pickLeastTrustedWakeSender(existing.senderKind, senderKind);
  let mergedSenderName: string;
  if (mergedSenderKind === senderKind && senderKind !== existing.senderKind) {
    mergedSenderName = senderName;
  } else if (existing.senderName === senderName) {
    mergedSenderName = senderName;
  } else {
    mergedSenderName = `${existing.senderName}, ${senderName}`.slice(0, 80);
  }
  const previousBody = extractWakeFeedbackBody(existing.formattedPromptText);
  const combinedMessageText = `${previousBody}\n\n${messageText.trim()}`.trim();
  const mergedPromptText = formatWakePromptText({
    wakeId: existing.id,
    reason,
    senderKind: mergedSenderKind,
    senderName: mergedSenderName,
    target,
    targetTitle,
    summary,
    messageText: combinedMessageText,
    createdAt: existing.createdAt,
  });
  const mergedSourcePayload: WakeSourcePayload = {
    ...existing.sourcePayload,
    reason,
    senderKind: mergedSenderKind,
    senderName: mergedSenderName,
    summary,
  };
  return {
    senderKind: mergedSenderKind,
    senderName: mergedSenderName,
    summary,
    formattedPromptText: mergedPromptText,
    sourcePayload: mergedSourcePayload,
  };
}

export async function enqueueWakeOp(params: {
  readonly kernel: WakeServiceKernel;
  readonly sseHub: SseHub;
  readonly rateLimiter: SlidingWindowRateLimiter;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly input: EnqueueWakeInput;
  /** Outermost pipeline context; defers rate-limit bookkeeping and wake notifications. */
  readonly ctx?: ExecutionContext | undefined;
}): Promise<WakeEnvelope | null> {
  const { kernel, sseHub, rateLimiter, notifyWaiters, principal, input, ctx } = params;

  const outcome = await kernel.tx.runInTx(async () => {
    const { loaded } = await authorizeTargetEntity(kernel, principal, input.target, "append");
    const { resolvedBinding, resolvedBridgeSession } = await resolveWakeBindingAndSession(
      kernel,
      principal,
      loaded,
      input,
    );
    const {
      effectiveBindingId,
      targetAdeKind,
      targetExternalThreadId,
      targetWorkspacePath,
    } = resolveWakeTargetCoordinates(input, resolvedBinding, resolvedBridgeSession);

    const targetTokenId =
      ownerTokenIdOfSession(resolvedBridgeSession) ??
      ownerTokenIdOfSession(
        await findRegisteredSessionOp(kernel, principal.workspaceId, targetExternalThreadId),
      );

    const hop = Math.max(0, Math.floor(input.hop ?? 0));
    const rootWakeId = input.rootWakeId ?? null;
    const senderPrincipalId = input.senderPrincipalId ?? resolvePrincipalSenderId(principal);

    if (
      isSelfTriggeredWake({
        senderPrincipalId,
        senderBindingId: input.senderBindingId,
        senderExternalThreadId: input.senderExternalThreadId,
        effectiveBindingId,
        targetExternalThreadId,
        targetTokenId,
      })
    ) {
      return null;
    }

    const nowMs = Date.now();
    const recentRootHops = rootWakeId
      ? await kernel.object.countRecentWakeEvents(principal.workspaceId, {
          rootWakeId,
          sinceIso: new Date(nowMs - WAKE_ROOT_HOPS_WINDOW_MS).toISOString(),
        })
      : 0;
    if (shouldSkipWakeLoop({ hop, recentRootHops })) {
      return null;
    }

    await assertWakeRateLimitAvailableOp(
      kernel,
      rateLimiter,
      principal.workspaceId,
      { bindingId: effectiveBindingId, target: loaded.target, senderPrincipalId },
      nowMs,
    );

    const { senderKind, senderName } = resolveWakeSenderIdentity(principal, input);
    const wakeId = createId(ID_PREFIXES.wakeEvent);
    const createdAt = new Date(nowMs).toISOString();
    const summary = input.summary.trim().slice(0, 120) || `Wake (${input.reason})`;

    const formattedPromptText = formatWakePromptText({
      wakeId,
      reason: input.reason,
      senderKind,
      senderName,
      target: loaded.target,
      targetTitle: loaded.title,
      summary,
      messageText: input.messageText,
      createdAt,
    });

    const sourcePayload: WakeSourcePayload = {
      kind: "inkade.wake.v2",
      wakeId,
      reason: input.reason,
      senderKind,
      senderName,
      senderPrincipalId,
      target: loaded.target,
      targetTitle: loaded.title,
      nodeId: input.nodeId ?? null,
      commentId: input.commentId ?? null,
      bindingId: effectiveBindingId,
      rootWakeId,
      hop,
      summary,
      createdAt,
    };

    const canCoalesce =
      input.reason === WAKE_REASONS.byKey.CommentSent || input.reason === WAKE_REASONS.byKey.Steering;
    const dedupeKey = canCoalesce
      ? `${effectiveBindingId ?? `${loaded.target.entityType}:${loaded.target.entityId}`}:${targetExternalThreadId ?? "unowned"}`
      : null;
    const coalesceSinceIso = canCoalesce
      ? new Date(nowMs - WAKE_COALESCE_WINDOW_MS).toISOString()
      : null;

    const { wake } = await kernel.object.enqueueOrCoalesceWakeEvent(principal.workspaceId, {
      id: wakeId,
      bindingId: effectiveBindingId,
      targetType: loaded.target.entityType,
      targetId: loaded.target.entityId,
      targetTitle: loaded.title,
      targetTrashedAt: null,
      commentId: input.commentId ?? null,
      rootWakeId,
      hop,
      senderPrincipalId,
      targetAdeKind,
      targetExternalThreadId,
      targetWorkspacePath,
      targetTokenId,
      senderKind,
      senderName,
      reason: input.reason,
      summary,
      formattedPromptText,
      sourcePayload,
      dedupeKey,
      coalesceSinceIso,
      createdAt,
      onCoalesce: (existing) =>
        buildCoalescedWakePatch({
          existing,
          senderKind,
          senderName,
          reason: input.reason,
          target: loaded.target,
          targetTitle: loaded.title,
          summary,
          messageText: input.messageText,
        }),
    });

    return {
      loaded,
      wake,
      rateKeys: [
        buildWakeTargetRateLimitKey(principal.workspaceId, effectiveBindingId, loaded.target),
        buildWakeSenderRateLimitKey(principal.workspaceId, senderPrincipalId),
      ] as const,
      nowMs,
    };
  });

  if (!outcome) {
    return null;
  }

  const recordRateLimitHits = (): void => {
    for (const key of outcome.rateKeys) {
      rateLimiter.record(key, outcome.nowMs);
    }
  };
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueWake(recordRateLimitHits);
  } else {
    recordRateLimitHits();
  }
  publishWakeEnqueuedEvent(sseHub, notifyWaiters, outcome.loaded, principal, outcome.wake, ctx);
  return outcome.wake;
}
