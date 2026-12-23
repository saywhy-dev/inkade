import { createSyncRuntimeCoordinator } from "@inkade/client-runtime/controllers";
import {
  SingleTabLeaderElector,
  type SyncEngine,
} from "@inkade/sync-engine";
import {
  BrowserTabRpcClient,
  BrowserTabRpcHost,
  extractTabRpcReplicaDelta,
  SyncNamespaceRegistry,
  WebLocksLeaderElector,
} from "@inkade/sync-engine/browser";
import { runSqliteAtomicWriteTx } from "@inkade/sync-engine/sqlite-adapter";
import {
  createWebTabRpcForwarder,
  executeDefaultWebTabRpcMutationInTx,
} from "./sync-runtime/tab-rpc.ts";
import {
  attachWindowLifecycle,
  createRuntimeStorageBundle,
  createWebNamespaceStorage,
  detectSafariItpRisk,
  registerRuntimeDiagnosticsProvider,
  resolveRuntimeNamespace,
  resolveServerOrigin,
} from "./sync-runtime/env-and-namespace.ts";
import { needsWebStorageMigration } from "./sync-runtime/web-storage-migration.ts";
import {
  buildWebSyncRuntimeApi,
  createRuntimePurgeHandle,
  createSnapshotStore,
  createWebSyncEngine,
  HEALTHY_DEGRADED_STATE,
  type RuntimeMutableState,
} from "./sync-runtime/runtime-methods.ts";
import {
  assertWebRuntimeWriteAllowed,
  ensureWebSessionController,
  trackActiveWebSyncRuntime,
  untrackActiveWebSyncRuntime,
} from "./sync-runtime/web-session-lifecycle.ts";
import type {
  CreateWebSyncRuntimeOptions,
  DomainMigrationCandidate,
  ExportEscapeOptions,
  SafariItpDetectEnv,
  WebSyncRuntime,
  WebSyncRuntimeDiagnostics,
  WebSyncRuntimeSnapshot,
} from "./sync-runtime/types.ts";

export {
  detectSafariItpRisk,
  type CreateWebSyncRuntimeOptions,
  type DomainMigrationCandidate,
  type ExportEscapeOptions,
  type SafariItpDetectEnv,
  type WebSyncRuntime,
  type WebSyncRuntimeDiagnostics,
  type WebSyncRuntimeSnapshot,
};

export function createWebSyncRuntime(options: CreateWebSyncRuntimeOptions): WebSyncRuntime {
  const serverOrigin = resolveServerOrigin(options.serverOrigin, options.client);
  const registry = options.embed
    ? null
    : new SyncNamespaceRegistry({ storage: options.storage ?? createWebNamespaceStorage() });
  const { namespace, initialMigration } = resolveRuntimeNamespace(options, serverOrigin, registry);
  const writerGeneration = ensureWebSessionController().getGeneration();
  const assertWriteAllowed = (): void => {
    assertWebRuntimeWriteAllowed({
      writerGeneration,
      namespace,
      embed: options.embed,
      storage: options.storage,
    });
  };
  const storageBundle = createRuntimeStorageBundle({ options, namespace, writerGeneration });
  const { sqliteHandle, storageBackend, searchIndex, disposeSearch } = storageBundle;
  let engineRef: SyncEngine | null = null;
  const coordinator = createSyncRuntimeCoordinator({
    replicaStore: storageBundle.replicaStore,
    outboxStore: storageBundle.outboxStore,
    assertWriteAllowed,
    isWriteAllowed: () => {
      try {
        assertWriteAllowed();
        return true;
      } catch {
        return false;
      }
    },
    onBackgroundError: (context, error) => {
      console.warn(`[sync-runtime] objectReplica ${context} failed`, error);
    },
  });
  const replicaStore = coordinator.observedReplicaStore;
  const outboxStore = coordinator.observedOutboxStore;
  const objectReplica = coordinator.replicaController;

  const canAttachTabRpc =
    !options.embed &&
    sqliteHandle !== null &&
    storageBundle.tabRpcReplicaStore !== null &&
    (options.tabRpcChannelFactory !== undefined || typeof globalThis.BroadcastChannel === "function");

  const tabRpcHost =
    canAttachTabRpc && sqliteHandle && storageBundle.tabRpcReplicaStore
      ? new BrowserTabRpcHost({
          namespace,
          executor: sqliteHandle.executor,
          replicaStore: storageBundle.tabRpcReplicaStore,
          sessionGeneration: writerGeneration,
          isLeader: () => engineRef?.getState().isLeader ?? true,
          ...(options.tabRpcChannelFactory
            ? { broadcastChannelFactory: options.tabRpcChannelFactory }
            : {}),
          lifecycleTarget: null,
          handleMutation: (tx, request) => {
            assertWriteAllowed();
            if (options.onTabRpcMutation) {
              return options.onTabRpcMutation(tx, request);
            }
            return executeDefaultWebTabRpcMutationInTx(tx, request, {
              getSettledMutationVersionForEntity: (entityType, entityId, mutationId) =>
                engineRef?.getSettledMutationVersionForEntity(entityType, entityId, mutationId),
            });
          },
          onMutationCommitted: ({ request, result, replayed }) => {
            if (replayed) return;
            const delta = extractTabRpcReplicaDelta(request.op, result);
            if (delta) {
              engineRef?.notifyReplicaDelta(delta);
            }
          },
        })
      : null;

  const tabRpcClient =
    canAttachTabRpc && sqliteHandle
      ? new BrowserTabRpcClient({
          namespace,
          sessionGeneration: writerGeneration,
          ...(options.tabRpcChannelFactory
            ? { broadcastChannelFactory: options.tabRpcChannelFactory }
            : {}),
          lifecycleTarget: null,
        })
      : null;

  const tabRpcForwarder =
    tabRpcClient && sqliteHandle
      ? createWebTabRpcForwarder({
          tabRpcClient,
          executor: sqliteHandle.executor,
          writerGeneration,
          getActiveSessionGeneration: () => ensureWebSessionController().getGeneration(),
          assertWriteAllowed,
          isSelfLeader: () => engineRef?.getState().isLeader ?? false,
          getSettledMutationVersionForEntity: (entityType, entityId, mutationId) =>
            engineRef?.getSettledMutationVersionForEntity(entityType, entityId, mutationId),
          onCommitted: () => {
            void coordinator.refreshFromStores().catch((error: unknown) => {
              console.warn("[sync-runtime] objectReplica rpc fallback refresh failed", error);
            });
          },
        })
      : undefined;

  const state: RuntimeMutableState = {
    authAction: null,
    domainMigration: initialMigration,
    quotaDegradedLevel: 0,
    persistentStorage: null,
    degradedState: HEALTHY_DEGRADED_STATE,
    started: false,
    disposed: false,
  };
  const closeStores = async (): Promise<void> => {
    await Promise.all([outboxStore.close(), replicaStore.close()]);
    if (sqliteHandle) {
      await sqliteHandle.closeAndDispose();
    }
  };

  const leaderElector = options.embed
    ? new SingleTabLeaderElector()
    : new WebLocksLeaderElector({
        namespace,
        ...(options.webLocks !== undefined ? { locks: options.webLocks } : {}),
        onPageHide: async () => {
          await engineRef?.flushLocalDraftsNow();
          await engineRef?.abortInFlightSync(500);
          if (tabRpcHost) await tabRpcHost.stop();
          if (tabRpcClient) await tabRpcClient.close();
          await Promise.all([outboxStore.close(), replicaStore.close()]);
          if (sqliteHandle) await sqliteHandle.suspendForPageHide();
        },
        onPageShowPersisted: async () => {
          if (sqliteHandle) await sqliteHandle.reopen();
          engineRef?.resumeAfterPageShow();
          tabRpcHost?.start();
          tabRpcClient?.start();
        },
      });

  const snapshots = createSnapshotStore(() => engine, state, detectSafariItpRisk());
  const runAtomicWriteTx = sqliteHandle
    ? <T>(fn: Parameters<typeof runSqliteAtomicWriteTx<T>>[1]): Promise<T> =>
        runSqliteAtomicWriteTx(sqliteHandle.executor, fn, { assertWriteAllowed })
    : undefined;

  const engine = createWebSyncEngine({
    namespace,
    serverOrigin,
    registry,
    options,
    replicaStore,
    outboxStore,
    ...(runAtomicWriteTx !== undefined ? { runAtomicWriteTx } : {}),
    leaderElector,
    searchIndex,
    state,
    emitSnapshot: snapshots.emitSnapshot,
    ...(tabRpcForwarder !== undefined ? { tabRpcForwarder } : {}),
    onLeaderChange: (isLeader) => {
      if (isLeader) {
        tabRpcClient?.notifySelfPromoted();
        tabRpcHost?.notifyLeaderPromoted();
      }
    },
    onLocalProjection: (event) => coordinator.handleLocalProjection(event),
  });
  engineRef = engine;

  const pendingStorageMigration =
    !options.embed &&
    options.workspaceId !== undefined &&
    options.principalId !== undefined &&
    needsWebStorageMigration({
      identity: {
        serverInstanceId: options.serverInstanceId ?? null,
        serverOrigin: serverOrigin ?? options.serverOrigin ?? options.client.getConnectionConfig().baseUrl,
        workspaceId: options.workspaceId,
        principalId: options.principalId,
      },
      storage: options.storage,
      registry,
      hasNamespaceData: options.storageMigration?.hasNamespaceData,
      fromStorageVersion: options.storageMigration?.fromStorageVersion,
      toStorageVersion: options.storageMigration?.toStorageVersion,
    });
  let unsubscribeEngine: () => void = pendingStorageMigration
    ? () => {}
    : coordinator.attachEngine(engine, () => {
        snapshots.emitSnapshot();
      });
  let engineAttached = !pendingStorageMigration;
  const ensureEngineAttached = (): void => {
    if (engineAttached || state.disposed) return;
    engineAttached = true;
    unsubscribeEngine = coordinator.attachEngine(engine, () => {
      snapshots.emitSnapshot();
    });
  };
  let removeListenersCleanup: () => void = options.deferGlobalRegistrationUntilStart
    ? () => {}
    : attachWindowLifecycle(engine);
  const removeListeners = (): void => {
    removeListenersCleanup();
    removeListenersCleanup = () => {};
  };

  const inspectDiagnostics = async (): Promise<WebSyncRuntimeDiagnostics> => {
    if (sqliteHandle) {
      return sqliteHandle.inspectDiagnostics(writerGeneration);
    }
    return {
      namespace,
      sessionGeneration: writerGeneration,
      storageBackend,
      sqlite: null,
    };
  };

  let unregisterDiagnosticsCleanup: () => void =
    !options.deferGlobalRegistrationUntilStart && !options.embed
      ? registerRuntimeDiagnosticsProvider(namespace, inspectDiagnostics)
      : () => {};
  const unregisterDiagnostics = (): void => {
    unregisterDiagnosticsCleanup();
    unregisterDiagnosticsCleanup = () => {};
  };

  const flushAndCloseForUpdate = async (): Promise<void> => {
    // Drain and stop the engine BEFORE tearing down Tab RPC so the leader can still accept any
    // in-flight follower forwards while its buffered drafts flush to durable storage.
    if (state.started) await engine.stop();
    else {
      await engine.flushLocalDraftsNow();
      await leaderElector.release();
    }
    if (tabRpcHost) await tabRpcHost.stop();
    if (tabRpcClient) await tabRpcClient.close();
    await closeStores();
    disposeSearch();
  };

  const runtimeRegistration = createRuntimePurgeHandle({
    namespace,
    embed: options.embed,
    writerGeneration,
    state,
    engine,
    leaderElector,
    replicaStore,
    outboxStore,
    searchIndex,
    sqliteHandle,
    tabRpcHost,
    tabRpcClient,
    unregisterDiagnostics,
    removeListeners,
    unsubscribeEngine: () => {
      coordinator.dispose();
    },
    clearListeners: snapshots.clearListeners,
    closeStores,
    disposeSearch,
  });
  if (!options.embed && !options.deferGlobalRegistrationUntilStart) {
    trackActiveWebSyncRuntime(runtimeRegistration, writerGeneration);
  }
  let registrationsActivated = !options.deferGlobalRegistrationUntilStart;
  const activateRuntimeRegistrations = (): void => {
    ensureEngineAttached();
    if (registrationsActivated || state.disposed) return;
    registrationsActivated = true;
    removeListenersCleanup = attachWindowLifecycle(engine);
    if (!options.embed) {
      unregisterDiagnosticsCleanup = registerRuntimeDiagnosticsProvider(namespace, inspectDiagnostics);
      trackActiveWebSyncRuntime(runtimeRegistration, writerGeneration);
    }
  };

  const disposeInternal = async (): Promise<void> => {
    if (state.disposed) return;
    state.disposed = true;
    unregisterDiagnostics();
    untrackActiveWebSyncRuntime(runtimeRegistration);
    removeListeners();
    unsubscribeEngine();
    coordinator.dispose();
    await flushAndCloseForUpdate();
    snapshots.clearListeners();
  };

  return buildWebSyncRuntimeApi({
    namespace,
    writerGeneration,
    options,
    registry,
    engine,
    objectReplica,
    replicaStore,
    outboxStore,
    searchIndex,
    sqliteHandle,
    tabRpcHost,
    tabRpcClient,
    inspectDiagnostics,
    state,
    snapshots,
    assertWriteAllowed,
    flushAndCloseForUpdate,
    onBeforeStart: activateRuntimeRegistrations,
    serverOrigin,
    disposeInternal,
  });
}
