import {
  AUDIT_PRINCIPAL_KINDS,
  LOCAL_SYNC_STORAGE_VERSION,
  normalizeBaseUrl,
} from "@inkade/core";
import {
  createSyncRuntimeCoordinator,
  type ObjectReplicaController,
  type SyncRuntimeCoordinator,
} from "@inkade/client-runtime/controllers";
import type { InvalidationSink } from "@inkade/sdk";
import {
  SingleTabLeaderElector,
  SyncEngine,
  SyncEngineOperationError,
  type ActiveEditorRebaseBridge,
  type DeadLetterRecord,
  type LocalReplicaStore,
  type OutboxMutationRecord,
  type PersistedNamespaceSnapshotSource,
  type ProtocolMismatchBlockedReason,
  type SyncAuthAction,
  type SyncEngineState,
  type SyncTransport,
} from "@inkade/sync-engine";
import { runSqliteAtomicWriteTx } from "@inkade/sync-engine/sqlite-adapter";
import { reconcileSettledCrashDraftsForOwner } from "../storage/draft-safety-store.ts";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { setMobileProtocolMismatchBlocked } from "./mobile-client-factory.ts";
import {
  getMobileNativePathGeneration,
  listPersistedMobileNamespaceSnapshots,
  registerMobileSyncInterrupter,
  resolveMobileSyncDbName,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import {
  assertMobileDbNotStaleForMigration,
  isMobileDbWriteBlockedByMigration,
} from "../storage/mobile-storage-fence.ts";
import type { ConnectionState } from "../store/app-store.ts";

export interface ActiveMobileSyncSession {
  readonly connectionKey: string;
  readonly namespace: string;
  readonly engine: SyncEngine;
  readonly stores: MobileSharedSyncStores;
  readonly observedReplicaStore: LocalReplicaStore;
  readonly replicaController: ObjectReplicaController;
  readonly coordinator: SyncRuntimeCoordinator;
}

export interface OfflineSyncControllerDeps {
  readonly getStores: () => Promise<MobileSharedSyncStores> | MobileSharedSyncStores;
  readonly getConnection: () => ConnectionState;
  readonly getIsOnline?: (() => boolean) | undefined;
  readonly createTransport: (
    baseUrl: string,
    authMode: MobileAuthMode,
    token?: string | null,
  ) => SyncTransport;
  readonly editorRebaseBridge?: ActiveEditorRebaseBridge | undefined;
  readonly invalidationSink?: InvalidationSink | undefined;
  readonly ensureStorageMigration?: (() => Promise<void>) | undefined;
  readonly isWriteAllowed?: ((namespace: string) => boolean) | undefined;
  readonly setSyncState: (
    syncing: boolean,
    pendingCount: number,
    deadLetterCount: number,
  ) => void;
  readonly onApplied?: (
    state: SyncEngineState,
    options: {
      readonly silent: boolean;
      readonly appliedCount: number;
      readonly pullProgressed?: boolean | undefined;
    },
  ) => Promise<void> | void;
  readonly onConflicts?: (
    conflictCount: number,
    state: SyncEngineState,
  ) => Promise<void> | void;
  readonly onDeadLetters?: (
    newDeadCount: number,
    state: SyncEngineState,
  ) => Promise<void> | void;
  readonly onProtocolMismatchBlocked?: (
    reason: ProtocolMismatchBlockedReason | null,
    state: SyncEngineState,
  ) => Promise<void> | void;
  readonly onProtocolMismatchGuardChange?: (blocked: boolean) => void;
  readonly onAuthAction?: (action: SyncAuthAction) => Promise<void> | void;
  readonly onRetryableFailure?: (
    errorMessage: string,
    options: { readonly silent: boolean },
  ) => Promise<void> | void;
  readonly requestTimeoutMs?: number | undefined;
  readonly getPersistedNamespaces?: (
    activeNamespace: string,
  ) => Promise<readonly PersistedNamespaceSnapshotSource[]> | readonly PersistedNamespaceSnapshotSource[];
}

export interface OfflineSyncController {
  flushOfflineQueueNow(silent?: boolean): Promise<void>;
  resumeAfterRelogin(): Promise<void>;
  isFlushing(): boolean;
  getActiveSession(): ActiveMobileSyncSession | null;
  ensureActiveSession(): Promise<ActiveMobileSyncSession | null>;
  subscribeSession(listener: () => void): () => void;
  setOnline(online: boolean): void;
  interruptSync(): void;
  disposeSession(): Promise<void>;
}

/**
 * Computes a stable identity key for a connected mobile session so the single shared
 * `SyncEngine` is reused across flushes/hooks and cleanly replaced on server/account switch.
 */
export function getMobileConnectionSessionKey(connection: ConnectionState): string | null {
  if (connection.status !== "connected") {
    return null;
  }
  const { baseUrl, authMode, token, whoami } = connection;
  const principalId =
    whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${whoami.userId ?? ""}`
      : `token:${whoami.tokenId ?? ""}`;
  return [
    baseUrl,
    authMode,
    token ?? "",
    whoami.serverInstanceId ?? "",
    whoami.workspaceId,
    principalId,
  ].join("\0");
}

export function countOfflineMutationBuckets(
  mutations: readonly OutboxMutationRecord[],
  deadLetters: readonly DeadLetterRecord[],
): { readonly pendingCount: number; readonly deadLetterCount: number } {
  const actionablePending = mutations.filter((m) => m.status !== "blocked_by_dependency").length;
  return {
    pendingCount: actionablePending,
    deadLetterCount: deadLetters.length,
  };
}

function buildSessionEngine(
  deps: OfflineSyncControllerDeps,
  connection: Extract<ConnectionState, { readonly status: "connected" }>,
  stores: MobileSharedSyncStores,
  coordinator: SyncRuntimeCoordinator,
): SyncEngine {
  const online = deps.getIsOnline ? deps.getIsOnline() : true;
  const transport = deps.createTransport(
    connection.baseUrl,
    connection.authMode,
    connection.token,
  );
  const loadPersistedNamespaces =
    deps.getPersistedNamespaces ?? listPersistedMobileNamespaceSnapshots;
  return new SyncEngine({
    namespace: stores.namespace,
    replicaStore: coordinator.observedReplicaStore,
    outboxStore: coordinator.observedOutboxStore,
    runAtomicWriteTx: (fn) =>
      runSqliteAtomicWriteTx(stores.executor, fn, {
        assertWriteAllowed: () => coordinator.assertWriteAllowed(),
      }),
    searchIndex: stores.searchIndex,
    transport,
    leaderElector: new SingleTabLeaderElector(),
    initialOnline: online,
    fallbackPullIntervalMs: 0,
    namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    persistedNamespaces: () => loadPersistedNamespaces(stores.namespace),
    ...(deps.editorRebaseBridge ? { editorRebaseBridge: deps.editorRebaseBridge } : {}),
    ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
    ...(deps.onAuthAction
      ? {
          onAuthAction: async (action) => {
            await deps.onAuthAction?.(action);
          },
        }
      : {}),
    onLocalProjection: (event) => coordinator.handleLocalProjection(event),
  });
}

function resolveConnectionOwnerKey(
  connection: Extract<ConnectionState, { readonly status: "connected" }>,
): string | undefined {
  const endpoint = normalizeBaseUrl(connection.baseUrl);
  if (connection.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User) {
    return connection.whoami.userId ? `${endpoint}::user:${connection.whoami.userId}` : undefined;
  }
  return connection.whoami.tokenId ? `${endpoint}::token:${connection.whoami.tokenId}` : undefined;
}

function scheduleSettledDraftReconcile(
  session: ActiveMobileSyncSession,
  connection: ConnectionState,
  isSuperseded: () => boolean,
): void {
  if (connection.status !== "connected" || isSuperseded()) return;
  const ownerKey = resolveConnectionOwnerKey(connection);
  if (!ownerKey) return;
  void reconcileSettledCrashDraftsForOwner({
    ownerKey,
    replicaStore: session.stores.replicaStore,
    outboxStore: session.stores.outboxStore,
    isCancelled: isSuperseded,
  }).catch((error) => {
    console.warn("[mobile-sync] failed reconciling settled crash drafts", error);
  });
}

async function runPostFlushCountSync(params: {
  readonly deps: OfflineSyncControllerDeps;
  readonly expectedKey: string;
  readonly stores: MobileSharedSyncStores;
  readonly isInterrupted: () => boolean;
}): Promise<void> {
  if (
    params.isInterrupted() ||
    getMobileConnectionSessionKey(params.deps.getConnection()) !== params.expectedKey
  ) {
    return;
  }
  try {
    const [afterMutations, afterDead] = await Promise.all([
      params.stores.outboxStore.listMutations(),
      params.stores.outboxStore.listDeadLetters(),
    ]);
    const counts = countOfflineMutationBuckets(afterMutations, afterDead);
    params.deps.setSyncState(false, counts.pendingCount, counts.deadLetterCount);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("has been closed")) {
      console.warn("[mobile-sync] failed refreshing post-flush counts", error);
    }
    params.deps.setSyncState(false, 0, 0);
  }
}

function isProtocolMismatchBlockedError(error: unknown): boolean {
  if (error instanceof SyncEngineOperationError) {
    return error.code === "PROTOCOL_MISMATCH_BLOCKED";
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "PROTOCOL_MISMATCH_BLOCKED"
  );
}

async function runSingleFlightFlushPass(params: {
  readonly deps: OfflineSyncControllerDeps;
  readonly expectedKey: string;
  readonly silent: boolean;
  readonly getActiveSession: () => ActiveMobileSyncSession | null;
  readonly ensureSession: (
    preloadedStores?: MobileSharedSyncStores,
  ) => Promise<ActiveMobileSyncSession | null>;
  readonly disposeSession: () => Promise<void>;
  readonly isInterrupted: () => boolean;
}): Promise<void> {
  const { deps, expectedKey, silent } = params;
  if (deps.ensureStorageMigration) {
    await deps.ensureStorageMigration();
  }
  const existing = params.getActiveSession();
  const stores =
    existing && existing.connectionKey === expectedKey ? existing.stores : await deps.getStores();
  assertMobileDbNotStaleForMigration(resolveMobileSyncDbName(stores.namespace));
  if (deps.isWriteAllowed && !deps.isWriteAllowed(stores.namespace)) {
    return;
  }

  const [beforeMutations, beforeDeadLetters, beforeMeta] = await Promise.all([
    stores.outboxStore.listMutations(),
    stores.outboxStore.listDeadLetters(),
    stores.replicaStore.getMeta(),
  ]);
  const initialCounts = countOfflineMutationBuckets(beforeMutations, beforeDeadLetters);
  const beforeConflicts = beforeMutations.filter((m) => m.status === "conflict").length;
  const beforeLastSeq = beforeMeta?.lastSeq ?? 0;

  deps.setSyncState(false, initialCounts.pendingCount, initialCounts.deadLetterCount);

  const online = deps.getIsOnline ? deps.getIsOnline() : true;
  if (!online) {
    const active = params.getActiveSession();
    if (active && active.connectionKey === expectedKey) {
      active.engine.setOnline(false);
    }
    return;
  }

  deps.setSyncState(true, initialCounts.pendingCount, initialCounts.deadLetterCount);
  try {
    const session = await params.ensureSession(stores);
    if (!session || params.isInterrupted()) return;
    if (!session.engine.getState().online) {
      session.engine.setOnline(true);
    }
    try {
      await session.engine.syncNow();
    } catch (syncErr) {
      if (isProtocolMismatchBlockedError(syncErr)) {
        const blockedState = session.engine.getState();
        const remainingBlocked =
          blockedState.pendingCount + blockedState.inFlightCount + blockedState.conflictCount;
        deps.setSyncState(false, remainingBlocked, blockedState.deadLetterCount);
        return;
      }
      throw syncErr;
    }
    if (params.isInterrupted()) return;

    await session.coordinator.settleAliasesFromOutbox();
    scheduleSettledDraftReconcile(session, deps.getConnection(), params.isInterrupted);

    const state = session.engine.getState();
    const remainingActive = state.pendingCount + state.inFlightCount + state.conflictCount;
    deps.setSyncState(false, remainingActive, state.deadLetterCount);

    const newDeadCount = Math.max(0, state.deadLetterCount - initialCounts.deadLetterCount);
    const appliedCount = Math.max(0, initialCounts.pendingCount - remainingActive - newDeadCount);
    const pullProgressed = state.lastSeq > beforeLastSeq;
    const progressed = appliedCount > 0 || pullProgressed;
    if (progressed && state.lastError === null) {
      await deps.onApplied?.(state, { silent, appliedCount, pullProgressed });
    }
    if (state.conflictCount > beforeConflicts) {
      await deps.onConflicts?.(state.conflictCount, state);
    }
    if (newDeadCount > 0) {
      await deps.onDeadLetters?.(newDeadCount, state);
    }
    if (state.lastError !== null && !silent) {
      await deps.onRetryableFailure?.(state.lastError, { silent });
    }
  } finally {
    if (!params.isInterrupted() && getMobileConnectionSessionKey(deps.getConnection()) !== expectedKey) {
      await params.disposeSession();
    }
    await runPostFlushCountSync({
      deps,
      expectedKey,
      stores,
      isInterrupted: params.isInterrupted,
    });
  }
}

async function openValidatedSession(params: {
  readonly deps: OfflineSyncControllerDeps;
  readonly connection: Extract<ConnectionState, { readonly status: "connected" }>;
  readonly key: string;
  readonly gen: number;
  readonly getGeneration: () => number;
  readonly preloadedStores?: MobileSharedSyncStores | undefined;
}): Promise<ActiveMobileSyncSession | null> {
  const { deps, connection, key, gen, getGeneration, preloadedStores } = params;
  if (!preloadedStores && deps.ensureStorageMigration) {
    await deps.ensureStorageMigration();
  }
  const rawStores = preloadedStores ?? (await deps.getStores());
  const resolvedDbName = resolveMobileSyncDbName(rawStores.namespace);
  assertMobileDbNotStaleForMigration(resolvedDbName);
  const openNativePathGen = getMobileNativePathGeneration();
  if (gen !== getGeneration() || getMobileConnectionSessionKey(deps.getConnection()) !== key) {
    return null;
  }
  if (deps.isWriteAllowed && !deps.isWriteAllowed(rawStores.namespace)) {
    return null;
  }

  const coordinator = createSyncRuntimeCoordinator({
    replicaStore: rawStores.replicaStore,
    outboxStore: rawStores.outboxStore,
    isWriteAllowed: () => {
      if (gen !== getGeneration() || getMobileConnectionSessionKey(deps.getConnection()) !== key) {
        return false;
      }
      if (isMobileDbWriteBlockedByMigration(resolvedDbName, openNativePathGen)) {
        return false;
      }
      return deps.isWriteAllowed ? deps.isWriteAllowed(rawStores.namespace) : true;
    },
    ...(deps.invalidationSink ? { invalidationSink: deps.invalidationSink } : {}),
    onBackgroundError: (context, error) => {
      console.warn(`[mobile-sync] ${context} failed`, error);
    },
  });

  const engine = buildSessionEngine(deps, connection, rawStores, coordinator);
  const isSuperseded = (): boolean =>
    gen !== getGeneration() || getMobileConnectionSessionKey(deps.getConnection()) !== key;
  const disposeSuperseded = async (): Promise<null> => {
    coordinator.dispose();
    try {
      await engine.stop();
    } catch (stopErr) {
      console.warn("[mobile-sync] failed stopping superseded sync engine", stopErr);
    }
    return null;
  };
  try {
    await engine.start();
    if (isSuperseded()) {
      return await disposeSuperseded();
    }
    await coordinator.settleAliasesFromOutbox();
    if (!isSuperseded()) {
      scheduleSettledDraftReconcile(
        {
          connectionKey: key,
          namespace: rawStores.namespace,
          engine,
          stores: rawStores,
          observedReplicaStore: coordinator.observedReplicaStore,
          replicaController: coordinator.replicaController,
          coordinator,
        },
        connection,
        isSuperseded,
      );
    }
  } catch (startErr) {
    await disposeSuperseded();
    if (isSuperseded()) {
      return null;
    }
    throw startErr;
  }
  if (isSuperseded()) {
    return await disposeSuperseded();
  }
  return {
    connectionKey: key,
    namespace: rawStores.namespace,
    engine,
    stores: rawStores,
    observedReplicaStore: coordinator.observedReplicaStore,
    replicaController: coordinator.replicaController,
    coordinator,
  };
}

function subscribeToSessionEngine(
  nextSession: ActiveMobileSyncSession,
  deps: OfflineSyncControllerDeps,
  isFlushActiveOrSuperseded: () => boolean,
  wasProtocolMismatchBlocked: () => boolean,
  setProtocolMismatchBlocked: (blocked: boolean) => void,
): () => void {
  const syncMismatchFlag = (state: SyncEngineState): void => {
    const blocked = Boolean(state.protocolMismatchBlocked || state.protocolMismatch?.blocked);
    const wasBlocked = wasProtocolMismatchBlocked();
    if (blocked && !wasBlocked) {
      setProtocolMismatchBlocked(true);
      setMobileProtocolMismatchBlocked(true);
      deps.onProtocolMismatchGuardChange?.(true);
      void deps.onProtocolMismatchBlocked?.(state.blockedReason ?? null, state);
    } else if (!blocked && wasBlocked) {
      setProtocolMismatchBlocked(false);
      setMobileProtocolMismatchBlocked(false);
      deps.onProtocolMismatchGuardChange?.(false);
    }
  };

  let lastActiveCount =
    nextSession.engine.getState().pendingCount + nextSession.engine.getState().inFlightCount;
  let lastSeenSeq = nextSession.engine.getState().lastSeq;
  return nextSession.coordinator.attachEngine(nextSession.engine, (state) => {
    syncMismatchFlag(state);
    const activeCount = state.pendingCount + state.inFlightCount;
    const progressed = activeCount < lastActiveCount || state.lastSeq > lastSeenSeq;
    lastActiveCount = activeCount;
    lastSeenSeq = state.lastSeq;
    if (progressed && state.phase === "idle" && !isFlushActiveOrSuperseded()) {
      scheduleSettledDraftReconcile(nextSession, deps.getConnection(), isFlushActiveOrSuperseded);
    }
    if (isFlushActiveOrSuperseded()) return;
    const syncing = state.phase === "syncing" || state.phase === "bootstrapping";
    deps.setSyncState(
      syncing,
      state.pendingCount + state.inFlightCount + state.conflictCount,
      state.deadLetterCount,
    );
  });
}

/**
 * Creates a single-flight SyncEngine + `ObjectReplicaController` coordinator backed by Dual-Zone
 * SQLite stores and unified SDK transport.
 */
export function createOfflineSyncController(
  deps: OfflineSyncControllerDeps,
): OfflineSyncController {
  let activeFlushPromise: Promise<void> | null = null;
  let activeFlushKey: string | null = null;
  let activeSession: ActiveMobileSyncSession | null = null;
  let activeEngineUnsub: (() => void) | null = null;
  let activeInterrupterUnsub: (() => void) | null = null;
  let reportedProtocolMismatchBlocked = false;
  let interrupted = false;
  let pendingStopPromise: Promise<void> | null = null;
  let pendingSession: {
    readonly connectionKey: string;
    readonly promise: Promise<ActiveMobileSyncSession | null>;
  } | null = null;
  let sessionGeneration = 0;
  const sessionListeners = new Set<() => void>();

  const notifySessionListeners = (): void => {
    for (const listener of [...sessionListeners]) listener();
  };

  const stopSessionImmediate = (session: ActiveMobileSyncSession): Promise<void> => {
    const stopRun = Promise.resolve()
      .then(() => session.engine.stop())
      .catch((stopErr) => {
        console.warn("[mobile-sync] failed to stop sync engine cleanly", stopErr);
      })
      .finally(() => {
        if (pendingStopPromise === stopRun) {
          pendingStopPromise = null;
        }
      });
    pendingStopPromise = stopRun;
    return stopRun;
  };

  const detachActiveSession = (): ActiveMobileSyncSession | null => {
    sessionGeneration += 1;
    pendingSession = null;
    const wasMismatchBlocked = reportedProtocolMismatchBlocked;
    reportedProtocolMismatchBlocked = false;
    if (wasMismatchBlocked) {
      setMobileProtocolMismatchBlocked(false);
      deps.onProtocolMismatchGuardChange?.(false);
    }
    if (activeEngineUnsub) {
      activeEngineUnsub();
      activeEngineUnsub = null;
    }
    if (activeInterrupterUnsub) {
      activeInterrupterUnsub();
      activeInterrupterUnsub = null;
    }
    const prev = activeSession;
    activeSession = null;
    if (prev !== null) {
      prev.coordinator.dispose();
      notifySessionListeners();
    }
    return prev;
  };

  const interruptSync = (): void => {
    interrupted = true;
    const prev = detachActiveSession();
    if (prev !== null) {
      void stopSessionImmediate(prev);
    }
  };

  const waitForIdle = async (): Promise<void> => {
    if (pendingStopPromise) {
      await pendingStopPromise;
    }
    if (activeFlushPromise) {
      await activeFlushPromise;
    }
  };

  const detachAndStopSession = async (): Promise<void> => {
    const prev = detachActiveSession();
    if (prev !== null) {
      await stopSessionImmediate(prev);
    } else if (pendingStopPromise) {
      await pendingStopPromise;
    }
  };

  const disposeSession = async (): Promise<void> => {
    interrupted = true;
    await detachAndStopSession();
    if (activeFlushPromise) {
      await activeFlushPromise.catch(() => undefined);
    }
  };

  const ensureActiveSessionInternal = async (
    preloadedStores?: MobileSharedSyncStores,
  ): Promise<ActiveMobileSyncSession | null> => {
    interrupted = false;
    const connection = deps.getConnection();
    const key = getMobileConnectionSessionKey(connection);
    if (!key || connection.status !== "connected") {
      if (activeSession || pendingSession) await disposeSession();
      return null;
    }
    if (activeSession && activeSession.connectionKey === key) return activeSession;
    if (pendingSession && pendingSession.connectionKey === key) return pendingSession.promise;
    if (activeSession && activeSession.connectionKey !== key) await disposeSession();

    const gen = ++sessionGeneration;
    const creationPromise = openValidatedSession({
      deps,
      connection,
      key,
      gen,
      getGeneration: () => sessionGeneration,
      preloadedStores,
    }).then((nextSession) => {
      if (!nextSession) return null;
      activeSession = nextSession;
      activeInterrupterUnsub = registerMobileSyncInterrupter(nextSession.namespace, {
        interruptSync,
        waitForIdle,
      });
      activeEngineUnsub = subscribeToSessionEngine(
        nextSession,
        deps,
        () => activeFlushPromise !== null || activeSession !== nextSession,
        () => reportedProtocolMismatchBlocked,
        (blocked) => {
          reportedProtocolMismatchBlocked = blocked;
        },
      );
      notifySessionListeners();
      return nextSession;
    });

    const trackedPromise = creationPromise.finally(() => {
      if (pendingSession?.promise === trackedPromise) pendingSession = null;
    });
    pendingSession = { connectionKey: key, promise: trackedPromise };
    return trackedPromise;
  };

  const flushOfflineQueueNow = async (silent = false): Promise<void> => {
    while (true) {
      const connection = deps.getConnection();
      const expectedKey = getMobileConnectionSessionKey(connection);
      if (!expectedKey || connection.status !== "connected") return;
      if (activeFlushPromise) {
        if (activeFlushKey === expectedKey) {
          return activeFlushPromise;
        }
        await activeFlushPromise.catch(() => undefined);
        continue;
      }

      interrupted = false;
      activeFlushKey = expectedKey;
      const runPromise = runSingleFlightFlushPass({
        deps,
        expectedKey,
        silent,
        getActiveSession: () => activeSession,
        ensureSession: ensureActiveSessionInternal,
        disposeSession: detachAndStopSession,
        isInterrupted: () => interrupted,
      }).finally(() => {
        if (activeFlushPromise === runPromise) {
          activeFlushPromise = null;
          activeFlushKey = null;
        }
      });
      activeFlushPromise = runPromise;
      return runPromise;
    }
  };

  const resumeAfterRelogin = async (): Promise<void> => {
    interrupted = false;
    const session = await ensureActiveSessionInternal();
    if (!session) return;
    try {
      await session.engine.resumeAfterRelogin();
    } catch (err) {
      if (isProtocolMismatchBlockedError(err)) {
        return;
      }
      throw err;
    }
    await runPostFlushCountSync({
      deps,
      expectedKey: session.connectionKey,
      stores: session.stores,
      isInterrupted: () => interrupted,
    });
  };

  return {
    flushOfflineQueueNow,
    resumeAfterRelogin,
    isFlushing: () => activeFlushPromise !== null,
    getActiveSession: () => activeSession,
    ensureActiveSession: () => ensureActiveSessionInternal(),
    subscribeSession: (listener) => {
      sessionListeners.add(listener);
      return () => {
        sessionListeners.delete(listener);
      };
    },
    setOnline: (online) => {
      if (activeSession) activeSession.engine.setOnline(online);
    },
    interruptSync,
    disposeSession,
  };
}
