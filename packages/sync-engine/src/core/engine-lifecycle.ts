import type {
  AppliedMutationObservation,
  OpenEntityType,
  SyncMutationOp,
} from "@inkade/core";
import {
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
} from "@inkade/core/pure";
import type {
  ApplyEntriesMonotonicOptions,
  EntityDeleteRef,
  LeaderElectionEvent,
  LocalReplicaStore,
  OutboxMutationRecord,
  ReplicaSyncMeta,
  StoredSyncEntity,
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
  SyncEngineOperationError,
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
  SyncReplicaDeltaEvent,
} from "./engine-types.ts";
import { SingleTabLeaderElector } from "./memory-outbox-store.ts";
import {
  discardIncompatibleWorkInNamespaceAfterConfirmation,
  closePersistedNamespaceSources,
  isNamespaceStorageDowngrade,
  scanPersistedNamespacesForProtocolMismatch,
  type PersistedNamespaceSnapshotSource,
  type ProtocolMismatchNamespaceReport,
  type ProtocolMismatchReport,
  type UncommittedDraftCompatibilityInfo,
} from "./protocol-mismatch-guard.ts";

export interface EngineContextCallbacks {
  readonly serializeOutboxOp: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly refreshState: () => Promise<void>;
  readonly flushLocalDraftsNow: () => Promise<void>;
  readonly enqueueMutation: (
    op: SyncMutationOp,
    options?: { readonly groupId?: string | undefined },
  ) => Promise<OutboxMutationRecord>;
  readonly syncNow: () => Promise<void>;
  readonly getLocalDraftCompatibilityInfos: () => readonly UncommittedDraftCompatibilityInfo[];
  readonly discardLocalDrafts?: () => void;
  readonly onReplicaDelta?: ((delta: SyncReplicaDeltaEvent) => void) | undefined;
  readonly onAppliedMutationObservation?:
    | ((observation: AppliedMutationObservation) => void)
    | undefined;
}

function createObservedReplicaStore(
  raw: LocalReplicaStore,
  onReplicaDelta: ((delta: SyncReplicaDeltaEvent) => void) | undefined,
): LocalReplicaStore {
  if (!onReplicaDelta) {
    return raw;
  }

  const hasAnyFn =
    typeof raw.hasAnyEntities === "function" ? raw.hasAnyEntities.bind(raw) : undefined;
  const clearSearchIndexFn =
    typeof raw.clearSearchIndex === "function" ? raw.clearSearchIndex.bind(raw) : undefined;
  const queryEntitiesFn =
    typeof raw.queryEntitiesByAst === "function" ? raw.queryEntitiesByAst.bind(raw) : undefined;
  const queryEntityIdsFn =
    typeof raw.queryEntityIdsByAst === "function"
      ? raw.queryEntityIdsByAst.bind(raw)
      : undefined;
  const getByKeysFn =
    typeof raw.getEntitiesByKeys === "function" ? raw.getEntitiesByKeys.bind(raw) : undefined;

  return {
    namespace: raw.namespace,
    getMeta: () => raw.getMeta(),
    putMeta: (meta) => raw.putMeta(meta),
    getEntity: (entityType, entityId) => raw.getEntity(entityType, entityId),
    listEntities: (entityType, filter) => raw.listEntities(entityType, filter),
    listAllEntities: () => raw.listAllEntities(),
    async applyEntriesMonotonic(
      entries: readonly StoredSyncEntity[],
      deletes?: readonly EntityDeleteRef[],
      metaUpdate?: Partial<ReplicaSyncMeta>,
      options?: ApplyEntriesMonotonicOptions,
    ) {
      const res = await raw.applyEntriesMonotonic(entries, deletes, metaUpdate, options);
      if (res.appliedEntities.length > 0 || res.deletedEntities.length > 0) {
        onReplicaDelta({
          upserts: res.appliedEntities,
          deletes: res.deletedEntities,
          reset: false,
          source: "apply",
        });
      }
      return res;
    },
    ...(hasAnyFn ? { hasAnyEntities: hasAnyFn } : {}),
    async deleteByRoot(entityType: OpenEntityType, entityId: string) {
      const deletedCount = await raw.deleteByRoot(entityType, entityId);
      if (deletedCount > 0) {
        onReplicaDelta({
          upserts: [],
          deletes: [{ entityType, entityId }],
          reset: false,
          source: "delete_root",
        });
      }
      return deletedCount;
    },
    async deleteEntity(entityType: OpenEntityType, entityId: string) {
      const existing = await raw.getEntity(entityType, entityId);
      await raw.deleteEntity(entityType, entityId);
      if (existing !== null) {
        onReplicaDelta({
          upserts: [],
          deletes: [{ entityType, entityId }],
          reset: false,
          source: "delete",
        });
      }
    },
    computeLocalBucketChecksums: (entityTypes) => raw.computeLocalBucketChecksums(entityTypes),
    ...(clearSearchIndexFn ? { clearSearchIndex: clearSearchIndexFn } : {}),
    async clearAll() {
      await raw.clearAll();
      onReplicaDelta({
        upserts: [],
        deletes: [],
        reset: true,
        source: "clear",
      });
    },
    ...(queryEntitiesFn ? { queryEntitiesByAst: queryEntitiesFn } : {}),
    ...(queryEntityIdsFn ? { queryEntityIdsByAst: queryEntityIdsFn } : {}),
    ...(getByKeysFn ? { getEntitiesByKeys: getByKeysFn } : {}),
    async selfHealReset() {
      await raw.selfHealReset();
      onReplicaDelta({
        upserts: [],
        deletes: [],
        reset: true,
        source: "self_heal_reset",
      });
    },
    close: () => raw.close(),
  };
}

type EngineMutableStateWithInactiveDiagnostics = EngineMutableState & {
  inactiveNamespaceDiagnostics: readonly ProtocolMismatchNamespaceReport[];
};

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

  const state: EngineMutableStateWithInactiveDiagnostics = {
    started: false,
    online,
    phase: online ? "idle" : "offline",
    isLeader: leaderElector.isLeader,
    currentPushBatchSize: SYNC_MAX_PUSH_BATCH_SIZE,
    lastSyncAt: null,
    lastError: null,
    quotaDegradedLevel: 0,
    droppedLegacyMutationsCount: 0,
    protocolMismatchBlocked: false,
    blockedReason: null,
    protocolMismatchReport: null,
    inactiveNamespaceDiagnostics: [],
    cachedMeta: null,
    cachedStateSnapshot: null,
    cachedCounts: {
      pendingCount: 0,
      inFlightCount: 0,
      conflictCount: 0,
      blockedCount: 0,
      deadLetterCount: 0,
      pendingBlobCount: 0,
      mergeReviewCount: 0,
    },
    stopController: new AbortController(),
    onlineController,
  };

  const now = options.now ?? (() => Date.now());
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const observedReplicaStore = createObservedReplicaStore(
    options.replicaStore,
    callbacks.onReplicaDelta,
  );
  const attachmentManager = new AttachmentSyncManager({
    outboxStore: options.outboxStore,
    replicaStore: observedReplicaStore,
    transport: options.transport,
    onAttachmentEvicted: options.onAttachmentEvicted,
  });

  const ctx: EngineRuntimeContext = {
    clientId: options.clientId ?? createDefaultClientId(),
    namespace: options.namespace,
    replicaStore: observedReplicaStore,
    rawReplicaStore: options.replicaStore,
    outboxStore: options.outboxStore,
    runAtomicWriteTx: options.runAtomicWriteTx,
    transport: options.transport,
    leaderElector,
    searchIndex: options.searchIndex,
    editorRebaseBridge: options.editorRebaseBridge,
    onAuthAction: options.onAuthAction,
    onRevokedCleanup: options.onRevokedCleanup,
    onQuotaDegraded: options.onQuotaDegraded,
    onAttachmentMetaReady: options.onAttachmentMetaReady,
    onAttachmentEvicted: options.onAttachmentEvicted,
    now,
    localDebounceMs: options.localDebounceMs ?? DEFAULT_LOCAL_DEBOUNCE_MS,
    requestTimeoutMs,
    fallbackPullIntervalMs:
      options.fallbackPullIntervalMs ?? DEFAULT_FALLBACK_PULL_INTERVAL_MS,
    checksumCooldownMs: options.checksumCooldownMs ?? DEFAULT_CHECKSUM_COOLDOWN_MS,
    isAttachmentInUndoStack: options.isAttachmentInUndoStack,
    attachmentManager,
    namespaceProtocolVersion: options.namespaceProtocolVersion,
    uncommittedDrafts: options.uncommittedDrafts,
    persistedNamespaces: options.persistedNamespaces,
    tabRpcForwarder: options.tabRpcForwarder,
    onLeaderChange: options.onLeaderChange,
    onLocalProjection: options.onLocalProjection,
    state,
    getLocalDraftCompatibilityInfos: callbacks.getLocalDraftCompatibilityInfos,
    discardLocalDrafts: callbacks.discardLocalDrafts,
    canHitNetwork: () =>
      !state.protocolMismatchBlocked &&
      state.phase !== "paused_session_expired" &&
      state.phase !== "revoked",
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
    notifyReplicaDelta: callbacks.onReplicaDelta,
    onAppliedMutationObservation: callbacks.onAppliedMutationObservation,
    emitLocalProjection: async (event) => {
      if (options.onLocalProjection) {
        await options.onLocalProjection(event);
      }
    },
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
  // or a quota failure interrupted after the atomic outbox commit. Skip touching outbox/replica
  // state completely while protocol mismatch fails closed.
  if (!ctx.state.protocolMismatchBlocked) {
    await replayConflictDuplicateProjectionsSafely(ctx, mutations);
  }

  const { state } = ctx;
  state.cachedMeta = meta;
  let pendingCount = 0;
  let inFlightCount = 0;
  let conflictCount = 0;
  let blockedCount = 0;
  for (const m of mutations) {
    if (m.status === "pending") pendingCount += 1;
    else if (m.status === "in_flight") inFlightCount += 1;
    else if (m.status === "conflict") conflictCount += 1;
    else if (m.status === "blocked_by_dependency") blockedCount += 1;
  }

  state.cachedCounts = {
    pendingCount,
    inFlightCount,
    conflictCount,
    blockedCount,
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

async function resolveInactiveNamespaceSources(
  ctx: EngineRuntimeContext,
): Promise<readonly PersistedNamespaceSnapshotSource[]> {
  const configured = ctx.persistedNamespaces;
  if (!configured) {
    return [];
  }
  const list = typeof configured === "function" ? await configured() : configured;
  return list.filter((entry) => entry.namespace !== ctx.namespace);
}

function buildActiveNamespaceSource(ctx: EngineRuntimeContext): PersistedNamespaceSnapshotSource {
  const combinedDrafts: UncommittedDraftCompatibilityInfo[] = [
    ...(ctx.uncommittedDrafts ?? []),
    ...ctx.getLocalDraftCompatibilityInfos(),
  ];
  return {
    namespace: ctx.namespace,
    protocolVersion: ctx.namespaceProtocolVersion,
    outboxStore: ctx.outboxStore,
    replicaStore: ctx.replicaStore,
    uncommittedDrafts: combinedDrafts,
  };
}

async function resetDisposableReplicaZone(ctx: EngineRuntimeContext): Promise<void> {
  await ctx.replicaStore.selfHealReset();
  if (ctx.searchIndex) {
    await ctx.searchIndex.clear();
  }
}

async function runProtocolMismatchPreflight(
  ctx: EngineRuntimeContext,
): Promise<ProtocolMismatchReport> {
  const inactiveNamespaces = await resolveInactiveNamespaceSources(ctx);
  const report = await scanPersistedNamespacesForProtocolMismatch({
    activeNamespace: buildActiveNamespaceSource(ctx),
    inactiveNamespaces,
    expectedProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
  });
  (ctx.state as EngineMutableStateWithInactiveDiagnostics).inactiveNamespaceDiagnostics =
    report.namespaces.filter(
      (namespace) => !namespace.active && namespace.blockedReasons.length > 0,
    );

  if (report.blocked) {
    ctx.state.protocolMismatchBlocked = true;
    ctx.state.blockedReason = report.primaryReason;
    ctx.state.protocolMismatchReport = report;
    ctx.state.lastError =
      `Sync V4 blocked (${report.primaryReason}): incompatible pending local work must be synced on the prior version, exported as an escape bundle, or explicitly discarded before activating V4.`;
    await ctx.recordDiagnostic(
      "warn",
      "storage",
      ctx.state.lastError,
      {
        primaryReason: report.primaryReason,
        totalIncompatibleMutations: report.totalIncompatibleMutations,
        totalIncompatibleConflicts: report.totalIncompatibleConflicts,
        totalUncommittedDrafts: report.totalUncommittedDrafts,
        totalPendingBlobs: report.totalPendingBlobs,
      },
    );
    return report;
  }

  ctx.state.protocolMismatchBlocked = false;
  ctx.state.blockedReason = null;
  ctx.state.protocolMismatchReport = null;

  if (report.needsDisposableReplicaReset) {
    await resetDisposableReplicaZone(ctx);
    await ctx.recordDiagnostic(
      "info",
      "storage",
      "Protocol upgraded cleanly with drained outbox; reset disposable replica zone only",
      { expectedProtocolVersion: LOCAL_SYNC_STORAGE_VERSION },
    );
  }
  return report;
}

export async function recheckEngineProtocolCompatibility(
  ctx: EngineRuntimeContext,
  timers: EngineTimerController,
  syncNow: () => Promise<void>,
): Promise<ProtocolMismatchReport> {
  const wasBlocked = ctx.state.protocolMismatchBlocked;
  const report = await runProtocolMismatchPreflight(ctx);
  if (!report.blocked) {
    if (wasBlocked) {
      ctx.state.lastError = null;
      await recoverOrphanedInFlightMutations(ctx);
      await recoverOrphanedPendingBlobs(ctx);
    }
    ctx.state.cachedMeta = await ctx.replicaStore.getMeta();
    if (ctx.state.started && ctx.state.isLeader && ctx.canHitNetwork()) {
      timers.startFallbackPullTimer(ctx, syncNow);
    }
  }
  await ctx.refreshState();
  if (
    !report.blocked &&
    wasBlocked &&
    ctx.state.started &&
    ctx.state.online &&
    ctx.state.isLeader &&
    ctx.canHitNetwork()
  ) {
    await syncNow();
  }
  return report;
}

export async function confirmDiscardProtocolMismatchAndReset(
  ctx: EngineRuntimeContext,
  timers: EngineTimerController,
  syncNow: () => Promise<void>,
  options: {
    readonly confirmDiscard: true;
    readonly includeInactiveNamespaces?: boolean | undefined;
  },
): Promise<ProtocolMismatchReport> {
  if (options.confirmDiscard !== true) {
    throw new SyncEngineOperationError(
      "PROTOCOL_MISMATCH_BLOCKED",
      "Explicit user confirmation (confirmDiscard: true) is required to discard incompatible pending work",
    );
  }
  const activeSource = buildActiveNamespaceSource(ctx);
  if (await isNamespaceStorageDowngrade(activeSource, LOCAL_SYNC_STORAGE_VERSION)) {
    throw new SyncEngineOperationError(
      "PROTOCOL_MISMATCH_BLOCKED",
      "Cannot discard pending local work from a newer storage version; export an escape bundle or upgrade the client instead.",
    );
  }
  const inactiveSources =
    options.includeInactiveNamespaces === true ? await resolveInactiveNamespaceSources(ctx) : [];
  try {
    for (const ns of inactiveSources) {
      if (await isNamespaceStorageDowngrade(ns, LOCAL_SYNC_STORAGE_VERSION)) {
        throw new SyncEngineOperationError(
          "PROTOCOL_MISMATCH_BLOCKED",
          `Cannot discard pending local work from a newer storage version in namespace "${ns.namespace}".`,
        );
      }
    }
    await discardIncompatibleWorkInNamespaceAfterConfirmation({
      source: activeSource,
      active: true,
      expectedProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });
    ctx.discardLocalDrafts?.();
    ctx.uncommittedDrafts = undefined;

    for (const ns of inactiveSources) {
      await discardIncompatibleWorkInNamespaceAfterConfirmation({
        source: ns,
        active: false,
        expectedProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      });
    }
  } finally {
    if (inactiveSources.length > 0) {
      await closePersistedNamespaceSources(inactiveSources);
    }
  }

  const remaining = await runProtocolMismatchPreflight(ctx);
  if (!remaining.blocked) {
    await resetDisposableReplicaZone(ctx);
    ctx.state.lastError = null;
    await recoverOrphanedInFlightMutations(ctx);
    await recoverOrphanedPendingBlobs(ctx);
    ctx.state.cachedMeta = await ctx.replicaStore.getMeta();
    if (ctx.state.started && ctx.state.isLeader && ctx.canHitNetwork()) {
      timers.startFallbackPullTimer(ctx, syncNow);
    }
  }
  await ctx.refreshState();
  return remaining;
}

export async function startEngineLifecycle(
  ctx: EngineRuntimeContext,
  timers: EngineTimerController,
  syncNow: () => Promise<void>,
  triggerPoke: () => void,
  notifyListeners?: () => void,
): Promise<void> {
  const { state } = ctx;
  if (state.started) return;
  state.started = true;
  state.lastError = null;
  if (state.stopController.signal.aborted) {
    state.stopController = new AbortController();
  }
  if (state.online && state.onlineController.signal.aborted) {
    state.onlineController = new AbortController();
  } else if (!state.online && !state.onlineController.signal.aborted) {
    state.onlineController.abort(new Error("SyncEngine started offline"));
  }

  try {
    const mismatchReport = await runProtocolMismatchPreflight(ctx);
    if (!mismatchReport.blocked) {
      await recoverOrphanedInFlightMutations(ctx);
      await recoverOrphanedPendingBlobs(ctx);
    }
    state.cachedMeta = await ctx.replicaStore.getMeta();

    await ctx.leaderElector.start(
      (nextLeader) => {
        const changed = state.isLeader !== nextLeader;
        state.isLeader = nextLeader;
        if (changed) {
          ctx.onLeaderChange?.(nextLeader);
        }
        if (nextLeader && ctx.canHitNetwork()) {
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
          void ctx.refreshState();
          triggerPoke();
        } else if (event.type === "state_request" && state.isLeader && state.started) {
          void ctx.refreshState();
        } else if (event.type === "state_updated" && !state.isLeader) {
          // Merge leader's read-only sync timestamp without clobbering follower-local flags.
          state.lastSyncAt = event.state.lastSyncAt;
          void ctx.refreshState();
        }
      },
    );

    state.isLeader = ctx.leaderElector.isLeader;
    if (state.isLeader && ctx.canHitNetwork()) {
      timers.startFallbackPullTimer(ctx, syncNow);
    }
    await ctx.refreshState();
    if (!state.isLeader && state.lastSyncAt === null && (state.cachedMeta?.lastSeq ?? 0) > 0) {
      ctx.leaderElector.broadcast({ type: "state_request", sourceClientId: ctx.clientId });
    }
  } catch (err) {
    state.started = false;
    timers.clearAllTimers();
    state.lastError = extractErrorMessage(err);
    await ctx.leaderElector.release().catch(() => undefined);
    state.isLeader = ctx.leaderElector.isLeader;
    notifyListeners?.();
    throw err;
  }
}

export function applyOnlineTransition(
  ctx: EngineRuntimeContext,
  timers: EngineTimerController,
  online: boolean,
  syncNow: () => Promise<void>,
  notifyListeners?: () => void,
): void {
  const { state } = ctx;
  const wasOnline = state.online;
  state.online = online;
  const syncOnlineStateSnapshot = (): void => {
    if (!state.started) {
      notifyListeners?.();
      return;
    }
    void ctx.refreshState().catch(() => {
      // Background online/offline transitions must not emit unhandled rejections if storage is degraded.
      notifyListeners?.();
    });
  };
  if (!online) {
    timers.clearPushAndRetryTimers();
    if (!state.onlineController.signal.aborted) {
      state.onlineController.abort(new Error("SyncEngine went offline"));
    }
    if (state.phase !== "paused_session_expired" && state.phase !== "revoked") {
      state.phase = "offline";
    }
    syncOnlineStateSnapshot();
    return;
  }

  if (state.onlineController.signal.aborted) {
    state.onlineController = new AbortController();
  }
  if (state.phase === "offline") {
    state.phase = "idle";
  }
  syncOnlineStateSnapshot();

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
