import { applyUnownedWakeTransferNotice, formatWakePromptText } from "../lib/wake-prompt.ts";
import {
  asDocumentId,
  createId,
  DEFAULT_HOST_KIND,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  normalizeHostKind,
  pickLeastTrustedWakeSender,
  resolveAllowedSpaceIds,
  type AckWakeEventInput,
  type AdeKind,
  type AdeThreadBinding,
  type ApiTokenId,
  type BridgeSessionRecord,
  type DocumentId,
  type DocumentRecord,
  type HeartbeatBridgeSessionInput,
  type HighlightId,
  type ListBridgeSessionsInput,
  type OutlineNodeId,
  type PollWakeEventsInput,
  type ThreadBindingId,
  type WakeEnvelope,
  type WakeEventId,
  type WakeReason,
  type WakeSenderKind,
  type WakeSourcePayload,
  type WorkspaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  SpaceRepo,
  ThreadBindingRepo,
  TransactionRunner,
  WakeRepo,
} from "@inkade/db";
import type { BridgeRequestContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  resolveTransactionRunner,
  type LoadAuthorizedDocumentDeps,
} from "./scope-guard.ts";

export const WAKE_COALESCE_WINDOW_MS = 1_500;
export const WAKE_RATE_LIMIT_MAX_PER_MIN = 20;
export const WAKE_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_WAIT_TIMEOUT_MS = 25_000;
const MAX_WAIT_TIMEOUT_MS = 30_000;
const WAKE_PENDING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Per-poll sweep budget for dead queue entries, so cleanup never spikes one poll. */
const WAKE_TRASHED_SWEEP_LIMIT = 200;
/** Bridge sessions keep their owning token in `capabilities` so wakes can be addressed to it. */
const BRIDGE_TOKEN_CAPABILITY_KEY = "inkadeTokenId";

export interface WakeServiceRepos {
  readonly tx?: TransactionRunner | undefined;
  readonly threadBindingRepo: ThreadBindingRepo;
  readonly wakeRepo: WakeRepo;
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
}

export interface EnqueueWakeInput {
  readonly documentId: DocumentId;
  readonly bindingId?: ThreadBindingId | null | undefined;
  readonly bridgeSessionId?: string | null | undefined;
  readonly targetAdeKind?: AdeKind | null | undefined;
  readonly targetExternalThreadId?: string | null | undefined;
  readonly targetWorkspacePath?: string | null | undefined;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly highlightId?: HighlightId | null | undefined;
  readonly reason: WakeReason;
  readonly senderKind?: WakeSenderKind | undefined;
  readonly senderName?: string | undefined;
  readonly summary: string;
  readonly messageText: string;
}

const FEEDBACK_START_TAG = "<inkade_wake_feedback>\n";
const FEEDBACK_END_TAG = "\n</inkade_wake_feedback>";

function extractWakeFeedbackBody(formattedPromptText: string): string {
  const startIdx = formattedPromptText.indexOf(FEEDBACK_START_TAG);
  const endIdx = formattedPromptText.lastIndexOf(FEEDBACK_END_TAG);
  if (startIdx >= 0 && endIdx > startIdx) {
    return formattedPromptText
      .slice(startIdx + FEEDBACK_START_TAG.length, endIdx)
      .replace(/&lt;(\/?inkade_wake_feedback)(?=[\s>/])/gi, "<$1");
  }
  return formattedPromptText;
}

function readHeaderValue(
  headers: Headers | Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  const record = headers as Readonly<Record<string, string | undefined>>;
  return record[name] ?? record[name.toLowerCase()];
}

export class WakeService {
  private readonly recentDispatchMsByTarget = new Map<string, number[]>();
  private readonly workspaceWaiters = new Map<string, Set<() => void>>();

  constructor(
    private readonly repos: WakeServiceRepos,
    private readonly sseHub: SseHub,
  ) {}

  private get authDeps(): LoadAuthorizedDocumentDeps {
    return { documentRepo: this.repos.documentRepo, spaceRepo: this.repos.spaceRepo };
  }

  private get tx(): TransactionRunner | undefined {
    return resolveTransactionRunner(
      this.repos.tx,
      this.repos.wakeRepo,
      this.repos.threadBindingRepo,
      this.repos.documentRepo,
    );
  }

  private runInTx<T>(fn: () => Promise<T>): Promise<T> {
    const runner = this.tx;
    return runner ? runner.runInTx(fn) : fn();
  }

  parseBridgeHeaders(
    headers: Headers | Readonly<Record<string, string | undefined>>,
  ): BridgeRequestContext | undefined {
    const rawHost = readHeaderValue(headers, "x-inkade-host")?.trim();
    const rawSessionId = readHeaderValue(headers, "x-inkade-session-id")?.trim();
    const rawWorkspacePath = readHeaderValue(headers, "x-inkade-workspace")?.trim();
    if (!rawHost && !rawSessionId && !rawWorkspacePath) {
      return undefined;
    }
    return {
      ...(rawHost ? { host: normalizeHostKind(rawHost) } : {}),
      ...(rawSessionId ? { sessionId: rawSessionId } : {}),
      ...(rawWorkspacePath ? { workspacePath: rawWorkspacePath } : {}),
    };
  }

  private rateLimitKey(
    workspaceId: WorkspaceId,
    bindingId: ThreadBindingId | string | null | undefined,
    documentId: DocumentId,
  ): string {
    return bindingId
      ? `${workspaceId}:bnd:${bindingId}`
      : `${workspaceId}:doc:${documentId}`;
  }

  /** The token that registered a bridge session owns every wake addressed to that thread. */
  private ownerTokenIdOfSession(
    session: BridgeSessionRecord | null | undefined,
  ): ApiTokenId | null {
    const raw = session?.capabilities[BRIDGE_TOKEN_CAPABILITY_KEY];
    return typeof raw === "string" && raw.startsWith(`${ID_PREFIXES.apiToken}_`)
      ? (raw as ApiTokenId)
      : null;
  }

  private async findRegisteredSession(
    workspaceId: WorkspaceId,
    externalThreadId: string | null | undefined,
  ): Promise<BridgeSessionRecord | null> {
    if (!externalThreadId) return null;
    const sessions = await this.repos.wakeRepo.listBridgeSessions(workspaceId, {
      includeOffline: true,
    });
    return sessions.find((s) => s.externalThreadId === externalThreadId) ?? null;
  }

  /**
   * True when the session was registered by a different token, so a forged
   * `x-inkade-session-id` header can never open somebody else's queue.
   */
  private async isForeignSession(
    principal: Principal,
    externalThreadId: string | null | undefined,
  ): Promise<boolean> {
    if (principal.kind !== "token") return false;
    const ownerTokenId = this.ownerTokenIdOfSession(
      await this.findRegisteredSession(principal.workspaceId, externalThreadId),
    );
    return ownerTokenId !== null && ownerTokenId !== principal.tokenId;
  }

  private pruneAndCountMemoryDispatches(key: string, nowMs: number): number {
    const cutoff = nowMs - WAKE_RATE_LIMIT_WINDOW_MS;
    const entries = this.recentDispatchMsByTarget.get(key);
    if (!entries || entries.length === 0) return 0;
    const recent = entries.filter((ts) => ts >= cutoff);
    if (recent.length === 0) {
      this.recentDispatchMsByTarget.delete(key);
      return 0;
    }
    if (recent.length !== entries.length) {
      this.recentDispatchMsByTarget.set(key, recent);
    }
    return recent.length;
  }

  private recordMemoryDispatch(key: string, nowMs: number): void {
    const cutoff = nowMs - WAKE_RATE_LIMIT_WINDOW_MS;
    const existing = this.recentDispatchMsByTarget.get(key) ?? [];
    const recent = existing.filter((ts) => ts >= cutoff);
    recent.push(nowMs);
    this.recentDispatchMsByTarget.set(key, recent);
  }

  async assertRateLimitAvailable(
    workspaceId: WorkspaceId,
    target: {
      readonly bindingId?: ThreadBindingId | string | null | undefined;
      readonly documentId: DocumentId;
    },
    nowMs: number = Date.now(),
  ): Promise<void> {
    const key = this.rateLimitKey(workspaceId, target.bindingId, target.documentId);
    const memoryCount = this.pruneAndCountMemoryDispatches(key, nowMs);
    if (memoryCount >= WAKE_RATE_LIMIT_MAX_PER_MIN) {
      throw new InkadeError(
        "RATE_LIMITED",
        `Wake rate limit exceeded (max ${WAKE_RATE_LIMIT_MAX_PER_MIN} per minute). Please wait before sending again.`,
        { limit: WAKE_RATE_LIMIT_MAX_PER_MIN, windowMs: WAKE_RATE_LIMIT_WINDOW_MS },
      );
    }

    const sinceIso = new Date(nowMs - WAKE_RATE_LIMIT_WINDOW_MS).toISOString();
    const dbCount = await this.repos.wakeRepo.countRecentWakeEvents(workspaceId, {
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

  private notifyWorkspaceWaiters(workspaceId: WorkspaceId): void {
    const waiters = this.workspaceWaiters.get(workspaceId);
    if (!waiters || waiters.size === 0) return;
    for (const notify of [...waiters]) {
      notify();
    }
  }

  private publishWakeEnqueued(
    doc: Pick<DocumentRecord, "id" | "spaceId" | "kind" | "tags">,
    principal: Pick<Principal, "workspaceId" | "actorType">,
    wake: WakeEnvelope,
  ): void {
    this.notifyWorkspaceWaiters(principal.workspaceId);
    this.sseHub.publish({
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

  publishTransferredWakes(
    doc: Pick<DocumentRecord, "id" | "spaceId" | "kind" | "tags">,
    principal: Pick<Principal, "workspaceId" | "actorType">,
    wakes: readonly WakeEnvelope[],
  ): void {
    for (const wake of wakes) {
      this.publishWakeEnqueued(doc, principal, wake);
    }
  }

  async enqueueWake(principal: Principal, input: EnqueueWakeInput): Promise<WakeEnvelope> {
    const { doc, wake, rateKey, nowMs } = await this.runInTx(async () => {
      const { doc } = await loadAuthorizedActiveDocument(
        this.authDeps,
        principal,
        input.documentId,
        "append",
      );

      let resolvedBinding: AdeThreadBinding | null = null;
      if (input.bindingId) {
        resolvedBinding = await this.repos.threadBindingRepo.getThreadBindingById(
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
        resolvedBridgeSession = await this.repos.wakeRepo.getBridgeSessionById(
          principal.workspaceId,
          input.bridgeSessionId,
        );
        if (!resolvedBridgeSession) {
          throw new InkadeError("NOT_FOUND", `Bridge session "${input.bridgeSessionId}" not found`);
        }
        resolvedBinding = await this.repos.threadBindingRepo.upsertThreadBinding(
          principal.workspaceId,
          {
            documentId: doc.id,
            nodeId: input.nodeId ?? null,
            adeKind: resolvedBridgeSession.adeKind,
            externalWorkspaceId: resolvedBridgeSession.workspacePath,
            externalThreadId: resolvedBridgeSession.externalThreadId,
            title: doc.title,
            status: "running",
            lastSummary: input.summary.slice(0, 120),
            unreadResult: false,
          },
        );
      }

      const effectiveBindingId = resolvedBinding?.id ?? null;
      const nowMs = Date.now();
      await this.assertRateLimitAvailable(
        principal.workspaceId,
        { bindingId: effectiveBindingId, documentId: doc.id },
        nowMs,
      );

      const targetAdeKind =
        input.targetAdeKind ??
        resolvedBinding?.adeKind ??
        resolvedBridgeSession?.adeKind ??
        null;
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
        this.ownerTokenIdOfSession(resolvedBridgeSession) ??
        this.ownerTokenIdOfSession(
          await this.findRegisteredSession(principal.workspaceId, targetExternalThreadId),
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

      const { wake } = await this.repos.wakeRepo.enqueueOrCoalesceWakeEvent(
        principal.workspaceId,
        {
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
        },
      );

      return {
        doc,
        wake,
        rateKey: this.rateLimitKey(principal.workspaceId, effectiveBindingId, doc.id),
        nowMs,
      };
    });

    this.recordMemoryDispatch(rateKey, nowMs);
    this.publishWakeEnqueued(doc, principal, wake);
    return wake;
  }

  async heartbeatBridgeSession(
    principal: Principal,
    input: HeartbeatBridgeSessionInput,
  ): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }> {
    const existingOwnerTokenId = this.ownerTokenIdOfSession(
      await this.findRegisteredSession(principal.workspaceId, input.externalThreadId),
    );
    if (
      existingOwnerTokenId !== null &&
      principal.kind === "token" &&
      existingOwnerTokenId !== principal.tokenId
    ) {
      throw new InkadeError(
        "FORBIDDEN",
        `Bridge session "${input.externalThreadId}" is bound to another API token`,
      );
    }

    // The registering token owns the thread; a human heartbeat keeps an existing binding.
    const ownerTokenId = principal.kind === "token" ? principal.tokenId : existingOwnerTokenId;
    const capabilities =
      ownerTokenId === null
        ? input.capabilities
        : { ...input.capabilities, [BRIDGE_TOKEN_CAPABILITY_KEY]: ownerTokenId };

    const result = await this.repos.wakeRepo.upsertBridgeSession(principal.workspaceId, {
      ...input,
      ...(capabilities !== undefined ? { capabilities } : {}),
    });
    this.sseHub.publish({
      type: "bridge.session.updated",
      workspaceId: principal.workspaceId,
      spaceId: null,
      actorType: principal.actorType,
      payload: {
        action: result.session.status === "offline" ? "offline" : "heartbeat",
        session: result.session,
      },
    });
    return result;
  }

  async listBridgeSessions(
    principal: Principal,
    options?: ListBridgeSessionsInput,
  ): Promise<readonly BridgeSessionRecord[]> {
    return this.repos.wakeRepo.listBridgeSessions(principal.workspaceId, options);
  }

  private async evictDeadPendingWakeEvents(workspaceId: WorkspaceId): Promise<void> {
    await this.repos.wakeRepo.skipPendingWakeEventsOnTrashedDocuments(
      workspaceId,
      WAKE_TRASHED_SWEEP_LIMIT,
    );
    await this.repos.wakeRepo.expireStalePendingWakeEvents(
      workspaceId,
      new Date(Date.now() - WAKE_PENDING_MAX_AGE_MS).toISOString(),
    );
  }

  async pollWakeEvents(
    principal: Principal,
    input: PollWakeEventsInput = {},
    bridgeContext?: BridgeRequestContext,
  ): Promise<readonly WakeEnvelope[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );

    if (input.documentId) {
      await loadAuthorizedActiveDocument(this.authDeps, principal, input.documentId, "read", {
        allSpaces,
      });
    }

    if (input.bindingId) {
      const binding = await this.repos.threadBindingRepo.getThreadBindingById(
        principal.workspaceId,
        input.bindingId,
      );
      if (!binding) {
        throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
      }
      await loadAuthorizedActiveDocument(this.authDeps, principal, binding.documentId, "read", {
        allSpaces,
      });
    }

    const ctx = bridgeContext;
    const resolvedExternalThreadId = input.externalThreadId ?? ctx?.sessionId;

    // A session registered by another token is off limits, whatever header claims it.
    if (await this.isForeignSession(principal, resolvedExternalThreadId)) {
      return [];
    }

    const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
    const pageOptions = {
      adeKind: input.adeKind ?? ctx?.host,
      externalThreadId: resolvedExternalThreadId,
      workspacePath: input.workspacePath ?? ctx?.workspacePath,
      bindingId: input.bindingId,
      documentId: input.documentId,
      excludeTrashedDocuments: true,
      ...(allowedSpaces === "*"
        ? {}
        : { allowedSpaceIds: [...allowedSpaces] }),
      limit: input.limit ?? 50,
    };

    return this.runInTx(async () => {
      await this.evictDeadPendingWakeEvents(principal.workspaceId);

      // An event carrying a `targetTokenId` belongs to exactly that token; only events
      // nobody owns yet stay claimable by any authenticated token.
      const pages = await Promise.all(
        principal.kind === "token"
          ? [
              this.repos.wakeRepo.listPendingWakeEvents(principal.workspaceId, {
                ...pageOptions,
                targetTokenId: principal.tokenId,
              }),
              this.repos.wakeRepo.listPendingWakeEvents(principal.workspaceId, {
                ...pageOptions,
                targetTokenId: null,
              }),
            ]
          : [this.repos.wakeRepo.listPendingWakeEvents(principal.workspaceId, pageOptions)],
      );

      const candidates = pages
        .flat()
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, pageOptions.limit);

      if (candidates.length === 0) {
        return [];
      }

      const docCache = new Map<DocumentId, DocumentRecord | null>();
      const uniqueDocIds = [...new Set(candidates.map((w) => w.documentId))];
      await Promise.all(
        uniqueDocIds.map(async (docId) => {
          const doc = await this.repos.documentRepo.getDocumentById(principal.workspaceId, docId);
          docCache.set(docId, doc);
        }),
      );

      const authorizedIds: WakeEventId[] = [];
      for (const wake of candidates) {
        const doc = docCache.get(wake.documentId);
        if (!doc || doc.trashedAt !== null) continue;
        const access = evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        );
        if (access.allowed) {
          authorizedIds.push(wake.id);
        }
      }

      if (authorizedIds.length === 0) {
        return [];
      }

      return this.repos.wakeRepo.claimPendingWakeEvents(
        principal.workspaceId,
        authorizedIds,
        { markDelivered: input.markDelivered },
      );
    });
  }

  async waitWakeEvents(
    principal: Principal,
    input: PollWakeEventsInput = {},
    signal?: AbortSignal,
    bridgeContext?: BridgeRequestContext,
  ): Promise<readonly WakeEnvelope[]> {
    const immediate = await this.pollWakeEvents(principal, input, bridgeContext);
    if (immediate.length > 0) {
      return immediate;
    }

    const timeoutMs = Math.min(
      Math.max(input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS, 0),
      MAX_WAIT_TIMEOUT_MS,
    );
    if (timeoutMs <= 0 || signal?.aborted) {
      return [];
    }

    const deadline = Date.now() + timeoutMs;
    while (!signal?.aborted) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        break;
      }

      await new Promise<void>((resolve) => {
        let settled = false;
        const existingWaiterSet = this.workspaceWaiters.get(principal.workspaceId);
        const waiterSet = existingWaiterSet ?? new Set<() => void>();
        if (!existingWaiterSet) {
          this.workspaceWaiters.set(principal.workspaceId, waiterSet);
        }

        const cleanup = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          waiterSet.delete(onSignal);
          if (waiterSet.size === 0) {
            this.workspaceWaiters.delete(principal.workspaceId);
          }
          signal?.removeEventListener("abort", onSignal);
          resolve();
        };

        const onSignal = () => {
          cleanup();
        };

        const timer = setTimeout(cleanup, remaining);
        waiterSet.add(onSignal);
        signal?.addEventListener("abort", onSignal, { once: true });
      });

      if (signal?.aborted) {
        return [];
      }

      const polled = await this.pollWakeEvents(principal, input, bridgeContext);
      if (polled.length > 0) {
        return polled;
      }
    }

    return [];
  }

  async ackWakeEvent(
    principal: Principal,
    wakeId: WakeEventId,
    input: AckWakeEventInput,
  ): Promise<WakeEnvelope> {
    const existing = await this.repos.wakeRepo.getWakeEventById(
      principal.workspaceId,
      wakeId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Wake event "${wakeId}" not found`);
    }

    const { doc } = await loadAuthorizedActiveDocument(
      this.authDeps,
      principal,
      existing.documentId,
      "read",
    );

    const acked = await this.repos.wakeRepo.ackWakeEvent(
      principal.workspaceId,
      wakeId,
      input,
    );

    this.sseHub.publish({
      type: "wake.acked",
      workspaceId: principal.workspaceId,
      spaceId: doc.spaceId,
      documentId: doc.id,
      documentKind: doc.kind,
      tags: doc.tags,
      actorType: principal.actorType,
      payload: {
        wakeId: acked.id,
        bindingId: acked.bindingId,
        documentId: acked.documentId,
        deliveryStatus: acked.deliveryStatus,
        ackedAt: acked.ackedAt,
      },
    });

    return acked;
  }

  async claimUnownedForBinding(
    principal: Principal,
    binding: AdeThreadBinding,
    options?: { readonly deferPublish?: boolean | undefined },
  ): Promise<readonly WakeEnvelope[]> {
    const { doc, transferred } = await this.runInTx(async () => {
      const hasUnowned = await this.repos.wakeRepo.hasPendingUnownedWakeEvents(
        principal.workspaceId,
        binding.documentId,
      );
      if (!hasUnowned) {
        return { doc: null, transferred: [] as readonly WakeEnvelope[] };
      }

      const doc = await this.repos.documentRepo.getDocumentById(
        principal.workspaceId,
        binding.documentId,
      );
      if (!doc || doc.trashedAt !== null) {
        return { doc: null, transferred: [] as readonly WakeEnvelope[] };
      }

      const now = new Date();
      const transferred = await this.repos.wakeRepo.claimUnownedWakeEvents(
        principal.workspaceId,
        {
          documentId: doc.id,
          bindingId: binding.id,
          adeKind: binding.adeKind,
          externalThreadId: binding.externalThreadId,
          workspacePath: binding.externalWorkspaceId,
          fallbackBindingTitle: doc.title,
          buildTransferPrompt: (wake) =>
            applyUnownedWakeTransferNotice(wake.formattedPromptText, wake.reason, wake.createdAt, now),
        },
      );

      return { doc, transferred };
    });

    if (!options?.deferPublish && doc && transferred.length > 0) {
      this.publishTransferredWakes(doc, principal, transferred);
    }
    return transferred;
  }

  async claimUnownedForDocumentWrite(
    principal: Principal,
    documentId: DocumentId,
    bridgeContext?: BridgeRequestContext,
  ): Promise<readonly WakeEnvelope[]> {
    const ctx = bridgeContext;
    if (principal.kind !== "token" && !ctx?.sessionId) {
      return [];
    }

    const adeKind = ctx?.host ?? DEFAULT_HOST_KIND;
    const externalThreadId =
      ctx?.sessionId ??
      (principal.kind === "token" ? `token:${principal.tokenId}` : `user:${principal.userId}`);

    const { doc, transferred } = await this.runInTx(async () => {
      const hasUnowned = await this.repos.wakeRepo.hasPendingUnownedWakeEvents(
        principal.workspaceId,
        documentId,
      );
      if (!hasUnowned) {
        return { doc: null, transferred: [] as readonly WakeEnvelope[] };
      }

      const doc = await this.repos.documentRepo.getDocumentById(
        principal.workspaceId,
        documentId,
      );
      if (!doc || doc.trashedAt !== null) {
        return { doc: null, transferred: [] as readonly WakeEnvelope[] };
      }

      const now = new Date();
      const transferred = await this.repos.wakeRepo.claimUnownedWakeEvents(
        principal.workspaceId,
        {
          documentId: asDocumentId(doc.id),
          bindingId: null,
          adeKind,
          externalThreadId,
          workspacePath: ctx?.workspacePath ?? null,
          fallbackBindingTitle: doc.title,
          buildTransferPrompt: (wake) =>
            applyUnownedWakeTransferNotice(wake.formattedPromptText, wake.reason, wake.createdAt, now),
        },
      );

      return { doc, transferred };
    });

    if (doc && transferred.length > 0) {
      this.publishTransferredWakes(doc, principal, transferred);
    }
    return transferred;
  }
}
