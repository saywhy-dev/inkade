import {
  normalizeHostKind,
  type AckWakeEventInput,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type DocumentId,
  type DocumentRecord,
  type HeartbeatBridgeSessionInput,
  type ListBridgeSessionsInput,
  type PollWakeEventsInput,
  type ThreadBindingId,
  type WakeEnvelope,
  type WakeEventId,
  type WorkspaceId,
} from "@inkade/core";
import type { BridgeRequestContext } from "../application/execution-context.ts";
import { SlidingWindowRateLimiter } from "../lib/rate-limiter.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import { claimUnownedForBindingOp, claimUnownedForDocumentWriteOp } from "./wake/claim.ts";
import { ackWakeEventOp, pollWakeEventsOp, waitWakeEventsOp } from "./wake/delivery.ts";
import {
  assertWakeRateLimitAvailableOp,
  enqueueWakeOp,
  publishWakeEnqueuedEvent,
} from "./wake/enqueue.ts";
import { heartbeatBridgeSessionOp } from "./wake/sessions.ts";
import {
  readHeaderValue,
  WAKE_COALESCE_WINDOW_MS,
  WAKE_RATE_LIMIT_MAX_PER_MIN,
  WAKE_RATE_LIMIT_WINDOW_MS,
  type EnqueueWakeInput,
  type WakeServiceRepos,
} from "./wake/types.ts";

export {
  WAKE_COALESCE_WINDOW_MS,
  WAKE_RATE_LIMIT_MAX_PER_MIN,
  WAKE_RATE_LIMIT_WINDOW_MS,
  type EnqueueWakeInput,
  type WakeServiceRepos,
};

export class WakeService {
  private readonly rateLimiter = new SlidingWindowRateLimiter({
    maxRequests: WAKE_RATE_LIMIT_MAX_PER_MIN,
    windowMs: WAKE_RATE_LIMIT_WINDOW_MS,
    message: `Wake rate limit exceeded (max ${WAKE_RATE_LIMIT_MAX_PER_MIN} per minute). Please wait before sending again.`,
  });
  private readonly workspaceWaiters = new Map<string, Set<() => void>>();
  private disposed = false;

  constructor(
    private readonly repos: WakeServiceRepos,
    private readonly sseHub: SseHub,
  ) {}

  private readonly notifyWorkspaceWaiters = (workspaceId: WorkspaceId): void => {
    const waiters = this.workspaceWaiters.get(workspaceId);
    if (!waiters || waiters.size === 0) return;
    for (const notify of [...waiters]) {
      notify();
    }
  };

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

  assertRateLimitAvailable(
    workspaceId: WorkspaceId,
    target: {
      readonly bindingId?: ThreadBindingId | string | null | undefined;
      readonly documentId: DocumentId;
    },
    nowMs: number = Date.now(),
  ): Promise<void> {
    return assertWakeRateLimitAvailableOp(
      this.repos,
      this.rateLimiter,
      workspaceId,
      target,
      nowMs,
    );
  }

  publishTransferredWakes(
    doc: Pick<DocumentRecord, "id" | "spaceId" | "kind" | "tags">,
    principal: Pick<Principal, "workspaceId" | "actorType">,
    wakes: readonly WakeEnvelope[],
  ): void {
    for (const wake of wakes) {
      publishWakeEnqueuedEvent(this.sseHub, this.notifyWorkspaceWaiters, doc, principal, wake);
    }
  }

  enqueueWake(principal: Principal, input: EnqueueWakeInput): Promise<WakeEnvelope> {
    return enqueueWakeOp({
      repos: this.repos,
      sseHub: this.sseHub,
      rateLimiter: this.rateLimiter,
      notifyWaiters: this.notifyWorkspaceWaiters,
      principal,
      input,
    });
  }

  heartbeatBridgeSession(
    principal: Principal,
    input: HeartbeatBridgeSessionInput,
  ): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }> {
    return heartbeatBridgeSessionOp(this.repos, this.sseHub, principal, input);
  }

  listBridgeSessions(
    principal: Principal,
    options?: ListBridgeSessionsInput,
  ): Promise<readonly BridgeSessionRecord[]> {
    return this.repos.wakeRepo.listBridgeSessions(principal.workspaceId, options);
  }

  pollWakeEvents(
    principal: Principal,
    input: PollWakeEventsInput = {},
    bridgeContext?: BridgeRequestContext,
  ): Promise<readonly WakeEnvelope[]> {
    return pollWakeEventsOp(this.repos, principal, input, bridgeContext);
  }

  waitWakeEvents(
    principal: Principal,
    input: PollWakeEventsInput = {},
    signal?: AbortSignal,
    bridgeContext?: BridgeRequestContext,
  ): Promise<readonly WakeEnvelope[]> {
    return waitWakeEventsOp({
      repos: this.repos,
      workspaceWaiters: this.workspaceWaiters,
      principal,
      input,
      signal,
      bridgeContext,
      isDisposed: () => this.disposed,
    });
  }

  ackWakeEvent(
    principal: Principal,
    wakeId: WakeEventId,
    input: AckWakeEventInput,
  ): Promise<WakeEnvelope> {
    return ackWakeEventOp(this.repos, this.sseHub, principal, wakeId, input);
  }

  claimUnownedForBinding(
    principal: Principal,
    binding: AdeThreadBinding,
    options?: { readonly deferPublish?: boolean | undefined },
  ): Promise<readonly WakeEnvelope[]> {
    return claimUnownedForBindingOp({
      repos: this.repos,
      sseHub: this.sseHub,
      notifyWaiters: this.notifyWorkspaceWaiters,
      principal,
      binding,
      options,
    });
  }

  claimUnownedForDocumentWrite(
    principal: Principal,
    documentId: DocumentId,
    bridgeContext?: BridgeRequestContext,
  ): Promise<readonly WakeEnvelope[]> {
    return claimUnownedForDocumentWriteOp({
      repos: this.repos,
      sseHub: this.sseHub,
      notifyWaiters: this.notifyWorkspaceWaiters,
      principal,
      documentId,
      bridgeContext,
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const waiters of this.workspaceWaiters.values()) {
      for (const notify of [...waiters]) {
        notify();
      }
    }
    this.workspaceWaiters.clear();
    this.rateLimiter.clear();
  }
}
