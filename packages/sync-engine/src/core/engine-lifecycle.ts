import {
  isPlainRecord,
  SYNC_MAX_PUSH_BATCH_SIZE,
  syncMutationOpSchema,
  type SyncMutationOp,
} from "@inkade/core";
import type {
  LeaderElectionEvent,
  OutboxMutationRecord,
  SyncDiagnosticLevel,
  SyncDiagnosticPhase,
  SyncEngineState,
} from "../types/index.ts";
import { AttachmentSyncManager } from "./attachment-gc.ts";
import { replayConflictDuplicateProjectionsSafely } from "./conflict-duplicate-projection.ts";
import {
  callWithEngineTimeout,
  createDefaultClientId,
  createDiagnosticId,
  DEFAULT_CHECKSUM_COOLDOWN_MS,
  DEFAULT_FALLBACK_PULL_INTERVAL_MS,
  DEFAULT_LOCAL_DEBOUNCE_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  extractErrorMessage,
  resolveInitialOnline,
} from "./engine-helpers.ts";
import {
  clearPendingRetryBackoffInOutbox,
  recoverOrphanedInFlightMutations,
  recoverOrphanedPendingBlobs,
  type EngineTimerController,
} from "./engine-timers.ts";
import type {
  EngineMutableState,
  EngineRuntimeContext,
  SyncEngineOptions,
} from "./engine-types.ts";
import { SingleTabLeaderElector } from "./memory-outbox-store.ts";
import { blockTransitiveDependentsInTx } from "./rebase-outbox.ts";

export interface EngineContextCallbacks {
  readonly serializeOutboxOp: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly refreshState: () => Promise<void>;
  readonly flushLocalDraftsNow: () => Promise<void>;
  readonly enqueueMutation: (
    op: SyncMutationOp,
    options?: { readonly groupId?: string | undefined },
  ) => Promise<OutboxMutationRecord>;
  readonly syncNow: () => Promise<void>;
}

export function createEngineContext(
  options: SyncEngineOptions,
  timers: EngineTimerController,
  callbacks: EngineContextCallbacks,
): EngineRuntimeContext {
  const online = resolveInitialOnline(options.initialOnline);
  const leaderElector = options.leaderElector ?? new SingleTabLeaderElector();
  const onlineController = new AbortController();
  if (!online) {
    onlineController.abort(new Error("SyncEngine started offline"));
  }

  const state: EngineMutableState = {
    started: false,
    online,
    phase: online ? "idle" : "offline",
    isLeader: leaderElector.isLeader,
    currentPushBatchSize: SYNC_MAX_PUSH_BATCH_SIZE,
    lastSyncAt: null,
    lastError: null,
    quotaDegradedLevel: 0,
    droppedLegacyMutationsCount: 0,
    cachedMeta: null,
    cachedStateSnapshot: null,
    cachedCounts: {
      pendingCount: 0,
      inFlightCount: 0,
      conflictCount: 0,
      deadLetterCount: 0,
      pendingBlobCount: 0,
      mergeReviewCount: 0,
    },
    stopController: new AbortController(),
    onlineController,
  };

  const now = options.now ?? (() => Date.now());
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const attachmentManager = new AttachmentSyncManager({
    outboxStore: options.outboxStore,
    replicaStore: options.replicaStore,
    transport: options.transport,
  });

  const ctx: EngineRuntimeContext = {
    clientId: options.clientId ?? createDefaultClientId(),
    namespace: options.namespace,
    replicaStore: options.replicaStore,
    outboxStore: options.outboxStore,
    transport: options.transport,
    leaderElector,
    searchIndex: options.searchIndex,
    editorRebaseBridge: options.editorRebaseBridge,
    onAuthAction: options.onAuthAction,
    onRevokedCleanup: options.onRevokedCleanup,
    onQuotaDegraded: options.onQuotaDegraded,
    onAttachmentMetaReady: options.onAttachmentMetaReady,
    now,
    localDebounceMs: options.localDebounceMs ?? DEFAULT_LOCAL_DEBOUNCE_MS,
    requestTimeoutMs,
    fallbackPullIntervalMs:
      options.fallbackPullIntervalMs ?? DEFAULT_FALLBACK_PULL_INTERVAL_MS,
    checksumCooldownMs: options.checksumCooldownMs ?? DEFAULT_CHECKSUM_COOLDOWN_MS,
    isAttachmentInUndoStack: options.isAttachmentInUndoStack,
    attachmentManager,
    state,
    canHitNetwork: () =>
      state.phase !== "paused_session_expired" && state.phase !== "revoked",
    nowIso: () => new Date(now()).toISOString(),
    serializeOutboxOp: callbacks.serializeOutboxOp,
    recordDiagnostic: (
      level: SyncDiagnosticLevel,
      phase: SyncDiagnosticPhase,
      message: string,
      detail?: Readonly<Record<string, unknown>>,
    ) =>
      options.outboxStore.appendDiagnostic({
        id: createDiagnosticId(),
        timestamp: new Date(now()).toISOString(),
        level,
        phase,
        message,
        ...(detail !== undefined ? { detail } : {}),
      }),
    refreshState: callbacks.refreshState,
    clearTimers: () => timers.clearAllTimers(),
    stopFallbackPullTimer: () => timers.stopFallbackPullTimer(),
    schedulePushOrPoke: () => timers.schedulePushOrPoke(ctx, callbacks.syncNow),
    flushLocalDraftsNow: callbacks.flushLocalDraftsNow,
    enqueueMutation: callbacks.enqueueMutation,
    callWithTimeout: <T>(fn: (signal: AbortSignal) => Promise<T>) =>
      callWithEngineTimeout(
        state.stopController.signal,
        state.onlineController.signal,
        requestTimeoutMs,
        fn,
      ),
  };

  return ctx;
}

export async function refreshEngineState(
  ctx: EngineRuntimeContext,
  listeners: ReadonlySet<(state: SyncEngineState) => void>,
  getState: () => SyncEngineState,
): Promise<void> {
  // Heartbeat reads must stay payload-free: `listPendingBlobs`/`listMergeReviews` carry staged blob
  // bytes and two full document bodies per review, and `refreshState` runs after every draft flush,
  // push batch and pull page (measured 27 ms + 42 MiB of allocation per tick with 21 MiB staged).
  const [meta, mutations, deadLetters, blobs, reviews] = await Promise.all([
    ctx.replicaStore.getMeta(),
    ctx.outboxStore.listMutations(),
    ctx.outboxStore.listDeadLetters(),
    ctx.outboxStore.listPendingBlobSummaries(),
    ctx.outboxStore.listMergeReviewSummaries(),
  ]);

  // Startup, resume-after-relogin, and every refresh heal duplicate-draft projections that a crash
  // or a quota failure interrupted after the atomic outbox commit.
  await replayConflictDuplicateProjectionsSafely(ctx, mutations);

  const { state } = ctx;
  state.cachedMeta = meta;
  let pendingCount = 0;
  let inFlightCount = 0;
  let conflictCount = 0;
  for (const m of mutations) {
    if (m.status === "pending") pendingCount += 1;
    else if (m.status === "in_flight") inFlightCount += 1;
    else if (m.status === "conflict") conflictCount += 1;
  }

  state.cachedCounts = {
    pendingCount,
    inFlightCount,
    conflictCount,
    deadLetterCount: deadLetters.length,
    pendingBlobCount: blobs.filter(
      (b) => b.status === "pending_upload" || b.status === "uploading",
    ).length,
    mergeReviewCount: reviews.filter((r) => !r.dismissed).length,
  };

  const snapshot = getState();
  for (const listener of listeners) {
    listener(snapshot);
  }
  if (state.isLeader) {
    ctx.leaderElector.broadcast({
      type: "state_updated",
      state: snapshot,
    });
  }
}

async function deadLetterLegacyOutboxMutations(ctx: EngineRuntimeContext): Promise<void> {
  const dropped = await ctx.serializeOutboxOp(async () =>
    ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const legacyRecords = all.filter(
        (m) => !isPlainRecord(m.op) || !syncMutationOpSchema.safeParse(m.op).success,
      );
      if (legacyRecords.length === 0) return 0;
      const nowIso = ctx.nowIso();
      for (const m of legacyRecords) {
        await tx.deleteMutation(m.mutationId);
        const kindLabel =
          isPlainRecord(m.op) && typeof m.op.kind === "string" ? m.op.kind : "unknown";
        await tx.putDeadLetter({
          mutationId: m.mutationId,
          clientId: m.clientId,
          clientSeq: m.clientSeq,
          partitionKey: m.partitionKey,
          ...(m.groupId !== undefined ? { groupId: m.groupId } : {}),
          dependsOn: m.dependsOn,
          ...(m.derivedFromMutationId !== undefined
            ? { derivedFromMutationId: m.derivedFromMutationId }
            : {}),
          op: m.op,
          errorCode: "LEGACY_OP_DROPPED",
          errorMessage: `Dropped unsupported legacy outbox mutation: ${kindLabel}`,
          failedAt: nowIso,
          retryable: false,
        });
      }
      const legacyIds = new Set(legacyRecords.map((m) => m.mutationId));
      const remainingAll = all.filter((m) => !legacyIds.has(m.mutationId));
      await blockTransitiveDependentsInTx(tx, remainingAll, {
        seeds: legacyRecords,
        nowIso,
        errorCode: "DEPENDENCY_DEAD_LETTERED",
        errorMessage: "Blocked by legacy outbox mutation moved to dead letters",
        includeInFlight: true,
      });
      return legacyRecords.length;
    }),
  );
  if (dropped > 0) {
    ctx.state.droppedLegacyMutationsCount += dropped;
    await ctx.recordDiagnostic(
      "warn",
      "storage",
      `Moved ${dropped} unsupported legacy outbox mutation(s) to dead letters on startup`,
      { droppedLegacyMutationsCount: ctx.state.droppedLegacyMutationsCount },
    );
  }
}

export async function startEngineLifecycle(
  ctx: EngineRuntimeContext,
  timers: EngineTimerController,
  syncNow: () => Promise<void>,
  triggerPoke: () => void,
): Promise<void> {
  const { state } = ctx;
  if (state.started) return;
  state.started = true;
  if (state.stopController.signal.aborted) {
    state.stopController = new AbortController();
  }
  if (state.online && state.onlineController.signal.aborted) {
    state.onlineController = new AbortController();
  } else if (!state.online && !state.onlineController.signal.aborted) {
    state.onlineController.abort(new Error("SyncEngine started offline"));
  }

  await deadLetterLegacyOutboxMutations(ctx);
  await recoverOrphanedInFlightMutations(ctx);
  await recoverOrphanedPendingBlobs(ctx);
  state.cachedMeta = await ctx.replicaStore.getMeta();

  await ctx.leaderElector.start(
    (nextLeader) => {
      const changed = state.isLeader !== nextLeader;
      state.isLeader = nextLeader;
      if (nextLeader) {
        timers.startFallbackPullTimer(ctx, syncNow);
        if (changed && state.started && state.online && ctx.canHitNetwork()) {
          void syncNow().catch((err) => {
            void ctx.recordDiagnostic(
              "warn",
              "leader",
              `Leader promotion sync failed: ${extractErrorMessage(err)}`,
            );
          });
        }
      } else {
        timers.stopFallbackPullTimer();
      }
      if (changed) {
        void ctx.recordDiagnostic(
          "info",
          "leader",
          nextLeader ? "Acquired sync leader lock" : "Released sync leader lock",
        );
        void ctx.refreshState();
      }
    },
    (event: LeaderElectionEvent) => {
      if (event.type === "sync_poke" && state.isLeader && state.started) {
        triggerPoke();
      } else if (event.type === "state_updated" && !state.isLeader) {
        void ctx.refreshState();
      }
    },
  );

  state.isLeader = ctx.leaderElector.isLeader;
  if (state.isLeader && ctx.canHitNetwork()) {
    timers.startFallbackPullTimer(ctx, syncNow);
  }
  await ctx.refreshState();
}

export function applyOnlineTransition(
  ctx: EngineRuntimeContext,
  timers: EngineTimerController,
  online: boolean,
  syncNow: () => Promise<void>,
): void {
  const { state } = ctx;
  const wasOnline = state.online;
  state.online = online;
  if (!online) {
    timers.clearPushAndRetryTimers();
    if (!state.onlineController.signal.aborted) {
      state.onlineController.abort(new Error("SyncEngine went offline"));
    }
    if (state.phase !== "paused_session_expired" && state.phase !== "revoked") {
      state.phase = "offline";
    }
    void ctx.refreshState();
    return;
  }

  if (state.onlineController.signal.aborted) {
    state.onlineController = new AbortController();
  }
  if (state.phase === "offline") {
    state.phase = "idle";
  }
  void ctx.refreshState();

  if (!wasOnline && state.started) {
    void clearPendingRetryBackoffInOutbox(ctx, timers)
      .then(() => {
        if (!state.started || !state.online || !state.isLeader || !ctx.canHitNetwork()) {
          return;
        }
        return syncNow();
      })
      .catch((err) => {
        void ctx.recordDiagnostic(
          "warn",
          "push",
          `Reconnect sync failed: ${extractErrorMessage(err)}`,
        );
      });
  }
}

export async function resumeEngineAfterRelogin(
  ctx: EngineRuntimeContext,
  timers: EngineTimerController,
  syncNow: () => Promise<void>,
): Promise<void> {
  const { state } = ctx;
  if (state.phase === "revoked") return;
  if (state.phase === "paused_session_expired") {
    state.phase = state.online ? "idle" : "offline";
  }
  state.lastError = null;
  await clearPendingRetryBackoffInOutbox(ctx, timers);
  if (state.started && state.isLeader && ctx.canHitNetwork()) {
    timers.startFallbackPullTimer(ctx, syncNow);
  }
  await ctx.refreshState();
  if (state.online && state.isLeader && ctx.canHitNetwork()) {
    await syncNow();
  }
}
