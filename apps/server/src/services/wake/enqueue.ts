import {
  createId,
  ID_PREFIXES,
  InkadeError,
  pickLeastTrustedWakeSender,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type DocumentId,
  type DocumentRecord,
  type ThreadBindingId,
  type WakeEnvelope,
  type WakeSenderKind,
  type WakeSourcePayload,
  type WorkspaceId,
} from "@inkade/core";
import type { SlidingWindowRateLimiter } from "../../lib/rate-limiter.ts";
import { formatWakePromptText } from "../../lib/wake-prompt.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { loadAuthorizedActiveDocument } from "../scope-guard.ts";
import { assertBridgeSessionNotForeign, findRegisteredSessionOp, ownerTokenIdOfSession } from "./sessions.ts";
import {
  buildWakeRateLimitKey,
  extractWakeFeedbackBody,
  WAKE_COALESCE_WINDOW_MS,
  WAKE_RATE_LIMIT_MAX_PER_MIN,
  WAKE_RATE_LIMIT_WINDOW_MS,
  type EnqueueWakeInput,
  type WakeServiceRepos,
} from "./types.ts";

export function publishWakeEnqueuedEvent(
  sseHub: SseHub,
  notifyWaiters: (workspaceId: WorkspaceId) => void,
  doc: Pick<DocumentRecord, "id" | "spaceId" | "kind" | "tags">,
  principal: Pick<Principal, "workspaceId" | "actorType">,
  wake: WakeEnvelope,
): void {
  notifyWaiters(principal.workspaceId);
  sseHub.publish({
    type: "wake.enqueued",
    workspaceId: principal.workspaceId,
    spaceId: doc.spaceId,
    documentId: doc.id,
    documentKind: doc.kind,
    tags: doc.tags,
    actorType: principal.actorType,
    payload: { wake },
  });
}

export async function assertWakeRateLimitAvailableOp(
  repos: Pick<WakeServiceRepos, "wakeRepo">,
  rateLimiter: SlidingWindowRateLimiter,
  workspaceId: WorkspaceId,
  target: {
    readonly bindingId?: ThreadBindingId | string | null | undefined;
    readonly documentId: DocumentId;
  },
  nowMs: number = Date.now(),
): Promise<void> {
  const key = buildWakeRateLimitKey(workspaceId, target.bindingId, target.documentId);
  const memoryCount = rateLimiter.count(key, nowMs);
  if (memoryCount >= WAKE_RATE_LIMIT_MAX_PER_MIN) {
    throw new InkadeError(
      "RATE_LIMITED",
      `Wake rate limit exceeded (max ${WAKE_RATE_LIMIT_MAX_PER_MIN} per minute). Please wait before sending again.`,
      { limit: WAKE_RATE_LIMIT_MAX_PER_MIN, windowMs: WAKE_RATE_LIMIT_WINDOW_MS },
    );
  }

  const sinceIso = new Date(nowMs - WAKE_RATE_LIMIT_WINDOW_MS).toISOString();
  const dbCount = await repos.wakeRepo.countRecentWakeEvents(workspaceId, {
    bindingId: target.bindingId ?? null,
    documentId: target.documentId,
    sinceIso,
  });
  if (Math.max(memoryCount, dbCount) >= WAKE_RATE_LIMIT_MAX_PER_MIN) {
    throw new InkadeError(
      "RATE_LIMITED",
      `Wake rate limit exceeded (max ${WAKE_RATE_LIMIT_MAX_PER_MIN} per minute). Please wait before sending again.`,
      { limit: WAKE_RATE_LIMIT_MAX_PER_MIN, windowMs: WAKE_RATE_LIMIT_WINDOW_MS },
    );
  }
}

export async function enqueueWakeOp(params: {
  readonly repos: WakeServiceRepos;
  readonly sseHub: SseHub;
  readonly rateLimiter: SlidingWindowRateLimiter;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly input: EnqueueWakeInput;
}): Promise<WakeEnvelope> {
  const { repos, sseHub, rateLimiter, notifyWaiters, principal, input } = params;
  const authDeps = { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo };

  const { doc, wake, rateKey, nowMs } = await repos.tx.runInTx(async () => {
    const { doc } = await loadAuthorizedActiveDocument(
      authDeps,
      principal,
      input.documentId,
      "append",
    );

    let resolvedBinding: AdeThreadBinding | null = null;
    if (input.bindingId) {
      resolvedBinding = await repos.threadBindingRepo.getThreadBindingById(
        principal.workspaceId,
        input.bindingId,
      );
      if (!resolvedBinding) {
        throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
      }
      if (resolvedBinding.documentId !== doc.id) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Thread binding "${input.bindingId}" does not belong to document "${doc.id}"`,
        );
      }
    }

    let resolvedBridgeSession: BridgeSessionRecord | null = null;
    if (input.bridgeSessionId && !resolvedBinding) {
      resolvedBridgeSession = await repos.wakeRepo.getBridgeSessionById(
        principal.workspaceId,
        input.bridgeSessionId,
      );
      if (!resolvedBridgeSession) {
        throw new InkadeError("NOT_FOUND", `Bridge session "${input.bridgeSessionId}" not found`);
      }
      // Same ownership rule as the poll path: another token's session may never be re-parented to
      // the caller's document (that would steal its binding and blackhole its wake queue).
      assertBridgeSessionNotForeign(principal, resolvedBridgeSession);
      resolvedBinding = await repos.threadBindingRepo.upsertThreadBinding(principal.workspaceId, {
        documentId: doc.id,
        nodeId: input.nodeId ?? null,
        adeKind: resolvedBridgeSession.adeKind,
        externalWorkspaceId: resolvedBridgeSession.workspacePath,
        externalThreadId: resolvedBridgeSession.externalThreadId,
        title: doc.title,
        status: "running",
        lastSummary: input.summary.slice(0, 120),
        unreadResult: false,
      });
    }

    const effectiveBindingId = resolvedBinding?.id ?? null;
    const nowMs = Date.now();
    await assertWakeRateLimitAvailableOp(
      repos,
      rateLimiter,
      principal.workspaceId,
      { bindingId: effectiveBindingId, documentId: doc.id },
      nowMs,
    );

    const targetAdeKind =
      input.targetAdeKind ?? resolvedBinding?.adeKind ?? resolvedBridgeSession?.adeKind ?? null;
    const targetExternalThreadId =
      input.targetExternalThreadId ??
      resolvedBinding?.externalThreadId ??
      resolvedBridgeSession?.externalThreadId ??
      null;
    const targetWorkspacePath =
      input.targetWorkspacePath ??
      resolvedBridgeSession?.workspacePath ??
      resolvedBinding?.externalWorkspaceId ??
      null;

    // Wakes are addressed to the token that registered the target thread, so no other
    // token can read or claim them later.
    const targetTokenId =
      ownerTokenIdOfSession(resolvedBridgeSession) ??
      ownerTokenIdOfSession(
        await findRegisteredSessionOp(repos, principal.workspaceId, targetExternalThreadId),
      );

    // Never allow an API token principal to forge "owner" sender trust.
    let senderKind: WakeSenderKind =
      input.senderKind ?? (principal.kind === "user" ? "owner" : "system");
    if (principal.kind === "token" && senderKind === "owner") {
      senderKind = "system";
    }
    const senderName =
      input.senderName?.trim() ||
      (principal.kind === "user" ? "Owner" : principal.tokenName || "Agent");

    const wakeId = createId(ID_PREFIXES.wakeEvent);
    const createdAt = new Date(nowMs).toISOString();
    const summary = input.summary.trim().slice(0, 120) || `Wake (${input.reason})`;

    const formattedPromptText = formatWakePromptText({
      wakeId,
      reason: input.reason,
      senderKind,
      senderName,
      documentId: doc.id,
      documentTitle: doc.title,
      summary,
      messageText: input.messageText,
      createdAt,
    });

    const sourcePayload: WakeSourcePayload = {
      kind: "inkade.wake.v1",
      wakeId,
      reason: input.reason,
      senderKind,
      senderName,
      documentId: doc.id,
      documentTitle: doc.title,
      ...(input.nodeId !== undefined ? { nodeId: input.nodeId } : {}),
      ...(input.highlightId !== undefined ? { highlightId: input.highlightId } : {}),
      ...(effectiveBindingId !== null ? { bindingId: effectiveBindingId } : {}),
      summary,
      createdAt,
    };

    const canCoalesce = input.reason === "comment_sent" || input.reason === "steering";
    const dedupeKey = canCoalesce
      ? `${effectiveBindingId ?? `doc:${doc.id}`}:${targetExternalThreadId ?? "unowned"}`
      : null;
    const coalesceSinceIso = canCoalesce
      ? new Date(nowMs - WAKE_COALESCE_WINDOW_MS).toISOString()
      : null;

    const { wake } = await repos.wakeRepo.enqueueOrCoalesceWakeEvent(principal.workspaceId, {
      id: wakeId,
      bindingId: effectiveBindingId,
      documentId: doc.id,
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
      onCoalesce: (existing) => {
        const mergedSenderKind = pickLeastTrustedWakeSender(existing.senderKind, senderKind);
        const mergedSenderName =
          mergedSenderKind === senderKind && senderKind !== existing.senderKind
            ? senderName
            : existing.senderName === senderName
              ? senderName
              : `${existing.senderName}, ${senderName}`.slice(0, 80);
        const previousBody = extractWakeFeedbackBody(existing.formattedPromptText);
        const combinedMessageText = `${previousBody}\n\n${input.messageText.trim()}`.trim();
        const mergedSummary = summary;
        const mergedPromptText = formatWakePromptText({
          wakeId: existing.id,
          reason: input.reason,
          senderKind: mergedSenderKind,
          senderName: mergedSenderName,
          documentId: doc.id,
          documentTitle: doc.title,
          summary: mergedSummary,
          messageText: combinedMessageText,
          createdAt: existing.createdAt,
        });
        const mergedSourcePayload: WakeSourcePayload = {
          ...existing.sourcePayload,
          reason: input.reason,
          senderKind: mergedSenderKind,
          senderName: mergedSenderName,
          summary: mergedSummary,
        };
        return {
          senderKind: mergedSenderKind,
          senderName: mergedSenderName,
          summary: mergedSummary,
          formattedPromptText: mergedPromptText,
          sourcePayload: mergedSourcePayload,
        };
      },
    });

    return {
      doc,
      wake,
      rateKey: buildWakeRateLimitKey(principal.workspaceId, effectiveBindingId, doc.id),
      nowMs,
    };
  });

  rateLimiter.record(rateKey, nowMs);
  publishWakeEnqueuedEvent(sseHub, notifyWaiters, doc, principal, wake);
  return wake;
}
