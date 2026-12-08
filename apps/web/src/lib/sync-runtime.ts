import { SingleTabLeaderElector, type SyncEngine } from "@inkade/sync-engine";
import { SyncNamespaceRegistry, WebLocksLeaderElector } from "@inkade/sync-engine/idb";
import {
  attachWindowLifecycle,
  createRuntimeStores,
  createSearchIndexAdapter,
  createWebNamespaceStorage,
  detectSafariItpRisk,
  getPersistentStorageStatus,
  resolveRuntimeNamespace,
  resolveServerOrigin,
} from "./sync-runtime/env-and-namespace.ts";
import {
  buildWebSyncRuntimeApi,
  createRuntimePurgeHandle,
  createSnapshotStore,
  createWebSyncEngine,
  reopenDexieStores,
  type RuntimeMutableState,
} from "./sync-runtime/runtime-methods.ts";
import {
  purgeActiveWebSyncSessions,
  trackActiveWebSyncRuntime,
  untrackActiveWebSyncRuntime,
} from "./sync-runtime/session-registry.ts";
import type {
  CreateWebSyncRuntimeOptions,
  DomainMigrationCandidate,
  ExportEscapeOptions,
  SafariItpDetectEnv,
  WebSyncRuntime,
  WebSyncRuntimeSnapshot,
} from "./sync-runtime/types.ts";

export {
  detectSafariItpRisk,
  getPersistentStorageStatus,
  purgeActiveWebSyncSessions,
  type CreateWebSyncRuntimeOptions,
  type DomainMigrationCandidate,
  type ExportEscapeOptions,
  type SafariItpDetectEnv,
  type WebSyncRuntime,
  type WebSyncRuntimeSnapshot,
};

export function createWebSyncRuntime(options: CreateWebSyncRuntimeOptions): WebSyncRuntime {
  const serverOrigin = resolveServerOrigin(options.serverOrigin, options.client);
  const registry = options.embed
    ? null
    : new SyncNamespaceRegistry({ storage: options.storage ?? createWebNamespaceStorage() });
  const { namespace, initialMigration } = resolveRuntimeNamespace(options, serverOrigin, registry);
  const { replicaStore, outboxStore } = createRuntimeStores(options, namespace);
  const { searchIndex, disposeSearch } = createSearchIndexAdapter(options.searchIndex);

  const state: RuntimeMutableState = {
    authAction: null,
    domainMigration: initialMigration,
    quotaDegradedLevel: 0,
    persistentStorage: null,
    started: false,
    disposed: false,
  };
  let engineRef: SyncEngine | null = null;
  const closeStores = async (): Promise<void> => {
    await Promise.all([outboxStore.close(), replicaStore.close()]);
  };

  const leaderElector = options.embed
    ? new SingleTabLeaderElector()
    : new WebLocksLeaderElector({
        namespace,
        ...(options.webLocks !== undefined ? { locks: options.webLocks } : {}),
        onPageHide: async () => {
          await engineRef?.flushLocalDraftsNow();
          await closeStores();
        },
        onPageShowPersisted: async () => {
          await reopenDexieStores(replicaStore, outboxStore);
          if (engineRef?.getState().online) await engineRef.syncNow();
        },
      });

  const snapshots = createSnapshotStore(() => engine, state, detectSafariItpRisk());
  const engine = createWebSyncEngine({
    namespace,
    options,
    replicaStore,
    outboxStore,
    leaderElector,
    searchIndex,
    state,
    emitSnapshot: snapshots.emitSnapshot,
  });
  engineRef = engine;

  const unsubscribeEngine = engine.subscribe(snapshots.emitSnapshot);
  const removeListeners = attachWindowLifecycle(engine);

  const flushAndCloseForUpdate = async (): Promise<void> => {
    if (state.started) await engine.stop();
    else {
      await engine.flushLocalDraftsNow();
      await leaderElector.release();
    }
    await closeStores();
    disposeSearch();
  };

  const runtimeRegistration = createRuntimePurgeHandle({
    namespace,
    embed: options.embed,
    state,
    engine,
    leaderElector,
    replicaStore,
    outboxStore,
    searchIndex,
    removeListeners,
    unsubscribeEngine,
    clearListeners: snapshots.clearListeners,
    closeStores,
    disposeSearch,
  });
  if (!options.embed) trackActiveWebSyncRuntime(runtimeRegistration);

  const disposeInternal = async (): Promise<void> => {
    if (state.disposed) return;
    state.disposed = true;
    untrackActiveWebSyncRuntime(runtimeRegistration);
    removeListeners();
    unsubscribeEngine();
    await flushAndCloseForUpdate();
    snapshots.clearListeners();
  };

  return buildWebSyncRuntimeApi({
    namespace,
    options,
    registry,
    engine,
    replicaStore,
    outboxStore,
    searchIndex,
    state,
    snapshots,
    flushAndCloseForUpdate,
    disposeInternal,
  });
}
