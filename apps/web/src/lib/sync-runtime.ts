import { ObjectReplicaController } from "@inkade/sdk";
import {
  SingleTabLeaderElector,
  type SyncEngine,
  type SyncEngineState,
} from "@inkade/sync-engine";
import {
  BrowserTabRpcClient,
  BrowserTabRpcHost,
  SyncNamespaceRegistry,
  WebLocksLeaderElector,
} from "@inkade/sync-engine/browser";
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
import {
  buildWebSyncRuntimeApi,
  createRuntimePurgeHandle,
  createSnapshotStore,
  createWebSyncEngine,
  HEALTHY_DEGRADED_STATE,
  type RuntimeMutableState,
} from "./sync-runtime/runtime-methods.ts";
import {
  createFencedOutboxStoreWrapper,
  createFencedReplicaStoreWrapper,
} from "./sync-runtime/store-fence-wrappers.ts";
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
  const replicaHolder: { controller: ObjectReplicaController | null } = { controller: null };
  let engineRef: SyncEngine | null = null;
  const hasPendingOutbox = (): boolean => {
    if (!engineRef) return false;
    const st = engineRef.getState();
    return st.pendingCount > 0 || st.inFlightCount > 0;
  };
  const isBootstrapping = (): boolean => {
    if (!engineRef) return false;
    return engineRef.getState().phase === "bootstrapping";
  };
  const replicaStore = createFencedReplicaStoreWrapper(storageBundle.replicaStore, {
    assertAllowed: assertWriteAllowed,
    onReplicaChange: (delta) => {
      if (!delta.reset && (hasPendingOutbox() || isBootstrapping())) {
        return;
      }
      replicaHolder.controller?.handleReplicaChange({
        ...(delta.upserts ? { upserts: delta.upserts } : {}),
        ...(delta.deletes ? { deletes: delta.deletes } : {}),
        ...(delta.reset ? { reset: true } : {}),
        reason: delta.reset ? "replica_reset" : "replica_delta",
      });
    },
  });
  const outboxStore = createFencedOutboxStoreWrapper(storageBundle.outboxStore, {
    assertAllowed: assertWriteAllowed,
    onOutboxMutated: () => {
      if (!replicaHolder.controller) return;
      void replicaHolder.controller.refreshFromStores().catch((error: unknown) => {
        console.warn("[sync-runtime] objectReplica outbox refresh failed", error);
      });
    },
  });
  const objectReplica = new ObjectReplicaController({
    replicaStore,
    outboxStore,
    suppressSyncEngineStateInvalidation: true,
  });
  replicaHolder.controller = objectReplica;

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
            if (options.onTabRpcMutation) {
              return options.onTabRpcMutation(tx, request);
            }
            return executeDefaultWebTabRpcMutationInTx(tx, request);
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
          isSelfLeader: () => engineRef?.getState().isLeader ?? false,
          onCommitted: () => {
            if (!replicaHolder.controller) return;
            void replicaHolder.controller.refreshFromStores().catch((error: unknown) => {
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
          if (tabRpcHost) await tabRpcHost.stop();
          if (tabRpcClient) await tabRpcClient.close();
          await Promise.all([outboxStore.close(), replicaStore.close()]);
          if (sqliteHandle) await sqliteHandle.suspendForPageHide();
        },
        onPageShowPersisted: async () => {
          if (sqliteHandle) await sqliteHandle.reopen();
          tabRpcHost?.start();
          tabRpcClient?.start();
        },
      });

  const snapshots = createSnapshotStore(() => engine, state, detectSafariItpRisk());
  const engine = createWebSyncEngine({
    namespace,
    registry,
    options,
    replicaStore,
    outboxStore,
    leaderElector,
    searchIndex,
    state,
    emitSnapshot: snapshots.emitSnapshot,
    ...(tabRpcForwarder !== undefined ? { tabRpcForwarder } : {}),
    onLeaderChange: (isLeader) => {
      if (isLeader) tabRpcClient?.notifySelfPromoted();
    },
    onLocalProjection: (event) => objectReplica.handleLocalProjection(event).then(() => undefined),
  });
  engineRef = engine;

  let prevSyncState: SyncEngineState | null = engine.getState();
  const unsubscribeEngine = engine.subscribe(() => {
    snapshots.emitSnapshot();
    const nextState = engine.getState();
    objectReplica.handleSyncEngineState(nextState, prevSyncState);
    if (
      prevSyncState === null ||
      nextState.lastSeq !== prevSyncState.lastSeq ||
      nextState.pendingCount !== prevSyncState.pendingCount ||
      nextState.inFlightCount !== prevSyncState.inFlightCount ||
      nextState.conflictCount !== prevSyncState.conflictCount
    ) {
      void objectReplica.refreshFromStores().catch((error: unknown) => {
        console.warn("[sync-runtime] failed refreshing objectReplica from outbox", error);
      });
    }
    prevSyncState = nextState;
  });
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
    unsubscribeEngine,
    clearListeners: snapshots.clearListeners,
    closeStores,
    disposeSearch,
  });
  if (!options.embed && !options.deferGlobalRegistrationUntilStart) {
    trackActiveWebSyncRuntime(runtimeRegistration, writerGeneration);
  }
  let registrationsActivated = !options.deferGlobalRegistrationUntilStart;
  const activateRuntimeRegistrations = (): void => {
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
    disposeInternal,
  });
}
