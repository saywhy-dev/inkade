import {
  normalizeHostKind,
  type AckWakeEventInput,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type HeartbeatBridgeSessionInput,
  type ListBridgeSessionsInput,
  type PollWakeEventsInput,
  type Space,
  type ThreadBindingId,
  type WakeEnvelope,
  type WakeEventId,
  type WorkspaceId,
} from "@inkade/core";
import type {
  BridgeRequestContext,
  ExecutionContext,
} from "../application/execution-context.ts";
import { BoundedLruCache } from "../lib/bounded-cache.ts";
import { SlidingWindowRateLimiter } from "../lib/rate-limiter.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  claimUnownedForBindingOp,
  claimUnownedForDocumentWriteOp,
  claimUnownedForTargetOp,
} from "./wake/claim.ts";
import {
  ackWakeEventOp,
  pollWakeEventsOp,
  waitForWakeCandidatesOp,
  waitWakeEventsOp,
} from "./wake/delivery.ts";
import {
  assertWakeRateLimitAvailableOp,
  enqueueWakeOp,
  publishWakeEnqueuedEvent,
} from "./wake/enqueue.ts";
import {
  heartbeatBridgeSessionOp,
  listVisibleBridgeSessionsOp,
  touchBridgeSessionOp,
} from "./wake/sessions.ts";
import { runWakeMaintenanceSweepOp } from "./wake/sweep.ts";
import {
  readHeaderValue,
  WAKE_RATE_LIMIT_MAX_PER_MIN,
  WAKE_RATE_LIMIT_WINDOW_MS,
  WAKE_SPACE_CACHE_MAX_ENTRIES,
  WAKE_SPACE_CACHE_TTL_MS,
  WAKE_SWEEP_INTERVAL_MS,
  type EnqueueWakeInput,
  type WakeMaintenanceSweepResult,
  type WakeServiceOptions,
  type WakeServiceKernel,
} from "./wake/types.ts";

export {
  type EnqueueWakeInput,
  type WakeMaintenanceSweepResult,
  type WakeServiceOptions,
  type WakeServiceKernel,
};

export class WakeService {
  private readonly rateLimiter = new SlidingWindowRateLimiter({
    maxRequests: WAKE_RATE_LIMIT_MAX_PER_MIN,
    windowMs: WAKE_RATE_LIMIT_WINDOW_MS,
    message: `Wake rate limit exceeded (max ${WAKE_RATE_LIMIT_MAX_PER_MIN} per minute). Please wait before sending again.`,
  });
  private readonly spaceCache = new BoundedLruCache<WorkspaceId, readonly Space[]>({
    maxEntries: WAKE_SPACE_CACHE_MAX_ENTRIES,
    ttlMs: WAKE_SPACE_CACHE_TTL_MS,
  });
  private readonly workspaceWaiters = new Map<string, Set<() => void>>();
  private readonly knownWorkspaceIds = new Set<WorkspaceId>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private sweepInFlight: Promise<WakeMaintenanceSweepResult> | null = null;
  private sweepExitListener: (() => void) | null = null;
  private sweepAbortController: AbortController | null = null;
  private sweepExternalSignalCleanup: (() => void) | null = null;
  private sweepWorkspaceIdsProvider:
    | (() => readonly WorkspaceId[] | Promise<readonly WorkspaceId[]>)
    | null = null;
  private disposed = false;

  constructor(
    private readonly kernel: WakeServiceKernel,
    private readonly sseHub: SseHub,
    private readonly options: WakeServiceOptions = {},
  ) {}

  private trackWorkspace(workspaceId: WorkspaceId): void {
    this.knownWorkspaceIds.add(workspaceId);
  }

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

  invalidateSpaceCache(workspaceId?: WorkspaceId): void {
    if (workspaceId) {
      this.spaceCache.delete(workspaceId);
      return;
    }
    this.spaceCache.clear();
  }

  assertRateLimitAvailable(
    workspaceId: WorkspaceId,
    target: {
      readonly bindingId?: ThreadBindingId | string | null | undefined;
      readonly target: EntityRef;
      readonly senderPrincipalId?: string | null | undefined;
    },
    nowMs: number = Date.now(),
  ): Promise<void> {
    this.trackWorkspace(workspaceId);
    return assertWakeRateLimitAvailableOp(
      this.kernel,
      this.rateLimiter,
      workspaceId,
      target,
      nowMs,
    );
  }

  publishTransferredWakes(
    targetContext:
      | Pick<DocumentRecord, "id" | "spaceId" | "kind" | "tags">
      | {
          readonly target: EntityRef;
          readonly spaceId: Space["id"];
          readonly entitySubtype?: string | undefined;
          readonly tags: readonly string[];
          readonly document?: DocumentRecord | undefined;
        },
    principal: Pick<Principal, "workspaceId" | "actorType">,
    wakes: readonly WakeEnvelope[],
    ctx?: ExecutionContext,
  ): void {
    this.trackWorkspace(principal.workspaceId);
    const loaded =
      "target" in targetContext
        ? targetContext
        : {
            target: { entityType: "document" as const, entityId: targetContext.id },
            spaceId: targetContext.spaceId,
            entitySubtype: targetContext.kind,
            tags: targetContext.tags,
          };
    for (const wake of wakes) {
      publishWakeEnqueuedEvent(
        this.sseHub,
        this.notifyWorkspaceWaiters,
        loaded,
        principal,
        wake,
        ctx,
      );
    }
  }

  enqueueWake(
    principal: Principal,
    input: EnqueueWakeInput,
    ctx?: ExecutionContext,
  ): Promise<WakeEnvelope | null> {
    this.trackWorkspace(principal.workspaceId);
    return enqueueWakeOp({
      kernel: this.kernel,
      sseHub: this.sseHub,
      rateLimiter: this.rateLimiter,
      notifyWaiters: this.notifyWorkspaceWaiters,
      principal,
      input,
      ...(ctx !== undefined ? { ctx } : {}),
    });
  }

  heartbeatBridgeSession(
    principal: Principal,
    input: HeartbeatBridgeSessionInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }> {
    this.trackWorkspace(principal.workspaceId);
    return heartbeatBridgeSessionOp(this.kernel, this.sseHub, principal, input, ctx);
  }

  listBridgeSessions(
    principal: Principal,
    options?: ListBridgeSessionsInput,
    nowMs?: number,
  ): Promise<readonly BridgeSessionRecord[]> {
    this.trackWorkspace(principal.workspaceId);
    return listVisibleBridgeSessionsOp(this.kernel, principal, options, nowMs);
  }

  touchBridgeSession(
    principal: Principal,
    bridgeContext: BridgeRequestContext | undefined,
  ): Promise<boolean> {
    this.trackWorkspace(principal.workspaceId);
    return touchBridgeSessionOp(this.kernel, principal, bridgeContext);
  }

  pollWakeEvents(
    principal: Principal,
    input: PollWakeEventsInput = {},
    bridgeContext?: BridgeRequestContext,
  ): Promise<readonly WakeEnvelope[]> {
    this.trackWorkspace(principal.workspaceId);
    return pollWakeEventsOp(this.kernel, this.spaceCache, principal, input, bridgeContext);
  }

  waitForWakeCandidates(
    principal: Principal,
    input: PollWakeEventsInput = {},
    signal?: AbortSignal,
    bridgeContext?: BridgeRequestContext,
  ): Promise<boolean> {
    this.trackWorkspace(principal.workspaceId);
    return waitForWakeCandidatesOp({
      kernel: this.kernel,
      spaceCache: this.spaceCache,
      workspaceWaiters: this.workspaceWaiters,
      principal,
      input,
      signal,
      bridgeContext,
      isDisposed: () => this.disposed,
    });
  }

  waitWakeEvents(
    principal: Principal,
    input: PollWakeEventsInput = {},
    signal?: AbortSignal,
    bridgeContext?: BridgeRequestContext,
  ): Promise<readonly WakeEnvelope[]> {
    this.trackWorkspace(principal.workspaceId);
    return waitWakeEventsOp({
      kernel: this.kernel,
      spaceCache: this.spaceCache,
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
    ctx?: ExecutionContext,
  ): Promise<WakeEnvelope> {
    this.trackWorkspace(principal.workspaceId);
    return ackWakeEventOp(this.kernel, this.sseHub, principal, wakeId, input, ctx);
  }

  claimUnownedForBinding(
    principal: Principal,
    binding: AdeThreadBinding,
    options?: { readonly deferPublish?: boolean | undefined },
    ctx?: ExecutionContext,
  ): Promise<readonly WakeEnvelope[]> {
    this.trackWorkspace(principal.workspaceId);
    return claimUnownedForBindingOp({
      kernel: this.kernel,
      sseHub: this.sseHub,
      notifyWaiters: this.notifyWorkspaceWaiters,
      principal,
      binding,
      options,
      ...(ctx !== undefined ? { ctx } : {}),
    });
  }

  claimUnownedForTarget(
    principal: Principal,
    target: EntityRef,
    bridgeContext?: BridgeRequestContext,
    ctx?: ExecutionContext,
  ): Promise<readonly WakeEnvelope[]> {
    this.trackWorkspace(principal.workspaceId);
    return claimUnownedForTargetOp({
      kernel: this.kernel,
      sseHub: this.sseHub,
      notifyWaiters: this.notifyWorkspaceWaiters,
      principal,
      target,
      bridgeContext,
      ...(ctx !== undefined ? { ctx } : {}),
    });
  }

  claimUnownedForDocumentWrite(
    principal: Principal,
    documentId: DocumentId,
    ctx: ExecutionContext | undefined,
  ): Promise<readonly WakeEnvelope[]> {
    this.trackWorkspace(principal.workspaceId);
    return claimUnownedForDocumentWriteOp({
      kernel: this.kernel,
      sseHub: this.sseHub,
      notifyWaiters: this.notifyWorkspaceWaiters,
      principal,
      documentId,
      bridgeContext: ctx?.bridgeContext,
      ...(ctx !== undefined ? { ctx } : {}),
    });
  }

  runMaintenanceSweep(
    workspaceIds?: WorkspaceId | readonly WorkspaceId[],
    nowMs: number = Date.now(),
  ): Promise<WakeMaintenanceSweepResult> {
    const emptyResult: WakeMaintenanceSweepResult = {
      sweptWorkspaces: 0,
      skippedTrashedCount: 0,
      expiredPendingCount: 0,
      forceReleasedBindings: 0,
      revertedTasks: 0,
    };
    if (this.disposed) {
      return Promise.resolve(emptyResult);
    }
    const explicit =
      workspaceIds === undefined
        ? []
        : typeof workspaceIds === "string"
          ? [workspaceIds]
          : workspaceIds;
    for (const id of explicit) {
      this.trackWorkspace(id);
    }

    // Check and register the single-flight promise synchronously before awaiting any dynamic provider.
    if (this.sweepInFlight) {
      return this.sweepInFlight;
    }

    const provider = this.sweepWorkspaceIdsProvider;
    const controller = new AbortController();
    this.sweepAbortController = controller;

    const promise = (async (): Promise<WakeMaintenanceSweepResult> => {
      const provided = provider ? await provider() : [];
      if (this.disposed || controller.signal.aborted) {
        return emptyResult;
      }
      const targetWorkspaceIds = [...new Set([...explicit, ...provided, ...this.knownWorkspaceIds])];
      if (targetWorkspaceIds.length === 0) {
        return emptyResult;
      }
      return runWakeMaintenanceSweepOp({
        kernel: this.kernel,
        sseHub: this.sseHub,
        workspaceIds: targetWorkspaceIds,
        cancelAckProfiles: this.options.cancelAckProfiles,
        nowMs,
      });
    })().finally(() => {
      if (this.sweepAbortController === controller) {
        this.sweepAbortController = null;
      }
      if (this.sweepInFlight === promise) {
        this.sweepInFlight = null;
      }
    });
    this.sweepInFlight = promise;
    return promise;
  }

  startBackgroundSweep(options?: {
    readonly intervalMs?: number | undefined;
    readonly workspaceIds?:
      | readonly WorkspaceId[]
      | (() => readonly WorkspaceId[] | Promise<readonly WorkspaceId[]>)
      | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly onError?: ((err: unknown) => void) | undefined;
  }): void {
    if (this.disposed || options?.signal?.aborted) return;
    if (typeof options?.workspaceIds === "function") {
      this.sweepWorkspaceIdsProvider = options.workspaceIds;
    } else if (options?.workspaceIds) {
      for (const id of options.workspaceIds) {
        this.trackWorkspace(id);
      }
    }
    if (this.sweepTimer) {
      return;
    }

    if (options?.signal) {
      const signal = options.signal;
      const onAbort = () => {
        this.stopBackgroundSweep();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.sweepExternalSignalCleanup = () => {
        signal.removeEventListener("abort", onAbort);
      };
    }

    const intervalMs = Math.max(
      1_000,
      options?.intervalMs ?? this.options.sweepIntervalMs ?? WAKE_SWEEP_INTERVAL_MS,
    );
    const timer = setInterval(() => {
      if (this.disposed || this.sweepInFlight) return;
      void this.runMaintenanceSweep().catch((err: unknown) => {
        if (options?.onError) {
          options.onError(err);
        } else {
          console.warn("Wake maintenance sweep failed:", err);
        }
      });
    }, intervalMs);
    if (typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref: () => void }).unref();
    }
    this.sweepTimer = timer;

    const exitListener = () => {
      this.stopBackgroundSweep();
    };
    this.sweepExitListener = exitListener;
    process.once("beforeExit", exitListener);
  }

  stopBackgroundSweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.sweepExitListener) {
      process.off("beforeExit", this.sweepExitListener);
      this.sweepExitListener = null;
    }
    if (this.sweepExternalSignalCleanup) {
      this.sweepExternalSignalCleanup();
      this.sweepExternalSignalCleanup = null;
    }
    this.sweepAbortController?.abort();
    this.sweepAbortController = null;
    this.sweepInFlight = null;
    this.sweepWorkspaceIdsProvider = null;
  }

  dispose(): void {
    this.disposed = true;
    this.stopBackgroundSweep();
    for (const waiters of this.workspaceWaiters.values()) {
      for (const notify of [...waiters]) {
        notify();
      }
    }
    this.workspaceWaiters.clear();
    this.spaceCache.clear();
    this.rateLimiter.clear();
  }
}
