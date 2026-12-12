import {
  createSdkSyncTransport,
  SyncEngine,
  type LeaderElector,
  type LocalOutboxStore,
  type LocalReplicaStore,
  type SyncAuthAction,
  type SyncSearchIndex,
} from "@inkade/sync-engine";
import { notifyAttachmentMetaReady } from "../attachment-resolver.ts";
import {
  DexieOutboxStore,
  DexieReplicaStore,
  migrateOutboxBetweenNamespaces,
  requestPersistentStorage as requestEnginePersistentStorage,
  type OutboxMigrationResult,
  type PersistentStorageStatus,
  type SyncNamespaceRegistry,
} from "@inkade/sync-engine/idb";
import {
  buildEscapeMarkdownText,
  buildEscapeZipBytes,
  triggerBrowserDownload,
} from "../escape-export.ts";
import { postSwNamespace, purgeSwAttachmentCache } from "../pwa-update.ts";
import {
  detectSafariItpRisk,
  getPersistentStorageStatus,
  hydrateInitialSearchIndex,
} from "./env-and-namespace.ts";
import type {
  ActiveWebSyncRuntimeHandle,
  CreateWebSyncRuntimeOptions,
  DomainMigrationCandidate,
  ExportEscapeOptions,
  WebSyncRuntime,
  WebSyncRuntimeSnapshot,
} from "./types.ts";

export interface RuntimeMutableState {
  authAction: SyncAuthAction | null;
  domainMigration: DomainMigrationCandidate | null;
  quotaDegradedLevel: 0 | 1 | 2 | 3;
  persistentStorage: PersistentStorageStatus | null;
  started: boolean;
  disposed: boolean;
}

export function createSnapshotStore(
  getEngine: () => SyncEngine,
  state: RuntimeMutableState,
  safariItpRisk: boolean,
): {
  readonly getSnapshot: () => WebSyncRuntimeSnapshot;
  readonly emitSnapshot: () => void;
  readonly subscribe: (listener: (snapshot: WebSyncRuntimeSnapshot) => void) => () => void;
  readonly clearListeners: () => void;
} {
  const listeners = new Set<(snapshot: WebSyncRuntimeSnapshot) => void>();
  let cachedSnapshot: WebSyncRuntimeSnapshot | null = null;

  const getSnapshot = (): WebSyncRuntimeSnapshot => {
    const syncState = getEngine().getState();
    if (
      cachedSnapshot !== null &&
      cachedSnapshot.syncState === syncState &&
      cachedSnapshot.authAction === state.authAction &&
      cachedSnapshot.domainMigration === state.domainMigration &&
      cachedSnapshot.quotaDegradedLevel === state.quotaDegradedLevel &&
      cachedSnapshot.safariItpRisk === safariItpRisk &&
      cachedSnapshot.persistentStorage === state.persistentStorage
    ) {
      return cachedSnapshot;
    }
    cachedSnapshot = {
      syncState,
      authAction: state.authAction,
      domainMigration: state.domainMigration,
      quotaDegradedLevel: state.quotaDegradedLevel,
      safariItpRisk,
      persistentStorage: state.persistentStorage,
    };
    return cachedSnapshot;
  };

  return {
    getSnapshot,
    emitSnapshot: () => {
      const prev = cachedSnapshot;
      const snap = getSnapshot();
      if (snap === prev) return;
      for (const listener of listeners) listener(snap);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clearListeners: () => listeners.clear(),
  };
}

export async function reopenDexieStores(
  replicaStore: LocalReplicaStore,
  outboxStore: LocalOutboxStore,
): Promise<void> {
  if (replicaStore instanceof DexieReplicaStore) await replicaStore.open();
  if (outboxStore instanceof DexieOutboxStore) await outboxStore.open();
}

async function runNamespaceOutboxMigration(args: {
  readonly state: RuntimeMutableState;
  readonly registry: SyncNamespaceRegistry | null;
  readonly options: CreateWebSyncRuntimeOptions;
  readonly outboxStore: LocalOutboxStore;
  readonly emitSnapshot: () => void;
}): Promise<OutboxMigrationResult> {
  const { state, registry, options, outboxStore, emitSnapshot } = args;
  const candidate = state.domainMigration;
  if (!candidate) return { movedMutations: 0, movedDeadLetters: 0, movedBlobs: 0 };
  if (!candidate.needsOutboxTransfer || !registry) {
    state.domainMigration = null;
    emitSnapshot();
    return { movedMutations: 0, movedDeadLetters: 0, movedBlobs: 0 };
  }
  const sourceOutbox = options.outboxFactory
    ? options.outboxFactory(candidate.previousNamespace)
    : new DexieOutboxStore(candidate.previousNamespace, options.dexieOptions);
  if (sourceOutbox instanceof DexieOutboxStore) await sourceOutbox.open();
  try {
    const result = await migrateOutboxBetweenNamespaces(sourceOutbox, outboxStore);
    registry.removeNamespace(candidate.previousNamespace);
    state.domainMigration = null;
    emitSnapshot();
    return result;
  } finally {
    await sourceOutbox.close();
  }
}

async function exportEscapeZipArchive(
  engine: SyncEngine,
  exportOpts?: ExportEscapeOptions,
): Promise<Uint8Array> {
  const bytes = buildEscapeZipBytes(await engine.exportEscapeBundle());
  if (exportOpts?.download !== false) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    triggerBrowserDownload(
      bytes,
      exportOpts?.filename ?? `inkade-offline-escape-${stamp}.zip`,
      "application/zip",
    );
  }
  return bytes;
}

async function exportEscapeMarkdownFile(
  engine: SyncEngine,
  exportOpts?: ExportEscapeOptions,
): Promise<string> {
  const markdown = buildEscapeMarkdownText(await engine.exportEscapeBundle());
  if (exportOpts?.download !== false) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    triggerBrowserDownload(
      markdown,
      exportOpts?.filename ?? `inkade-offline-escape-${stamp}.md`,
      "text/markdown;charset=utf-8",
    );
  }
  return markdown;
}

export function buildWebSyncRuntimeApi(args: {
  readonly namespace: string;
  readonly options: CreateWebSyncRuntimeOptions;
  readonly registry: SyncNamespaceRegistry | null;
  readonly engine: SyncEngine;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly searchIndex: SyncSearchIndex;
  readonly state: RuntimeMutableState;
  readonly snapshots: ReturnType<typeof createSnapshotStore>;
  readonly flushAndCloseForUpdate: () => Promise<void>;
  readonly disposeInternal: () => Promise<void>;
}): WebSyncRuntime {
  const {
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
  } = args;

  return {
    namespace,
    embed: options.embed,
    engine,
    replicaStore,
    outboxStore,
    searchIndex,
    get domainMigrationCandidate() {
      return state.domainMigration;
    },
    async start(): Promise<void> {
      if (state.disposed || state.started) return;
      state.started = true;
      if (!options.embed) {
        postSwNamespace(namespace);
        await reopenDexieStores(replicaStore, outboxStore);
      }
      await engine.start();
      if (!options.embed) {
        await hydrateInitialSearchIndex(replicaStore, searchIndex);
        state.persistentStorage = await getPersistentStorageStatus();
      }
      snapshots.emitSnapshot();
    },
    dispose: disposeInternal,
    getSnapshot: snapshots.getSnapshot,
    subscribe: snapshots.subscribe,
    clearAuthAction(): void {
      if (state.authAction === null) return;
      state.authAction = null;
      snapshots.emitSnapshot();
    },
    async resumeAfterRelogin(): Promise<void> {
      if (engine.getState().phase !== "revoked") state.authAction = null;
      await engine.resumeAfterRelogin();
      snapshots.emitSnapshot();
    },
    migrateFromPreviousNamespace: () =>
      runNamespaceOutboxMigration({
        state,
        registry,
        options,
        outboxStore,
        emitSnapshot: snapshots.emitSnapshot,
      }),
    flushAndCloseForUpdate,
    exportEscapeBundle: () => engine.exportEscapeBundle(),
    exportEscapeZip: (exportOpts) => exportEscapeZipArchive(engine, exportOpts),
    exportEscapeMarkdown: (exportOpts) => exportEscapeMarkdownFile(engine, exportOpts),
    detectSafariItpRisk: () => detectSafariItpRisk(),
    getPersistentStorageStatus,
    async requestPersistentStorage(): Promise<PersistentStorageStatus> {
      const status = await requestEnginePersistentStorage();
      state.persistentStorage = status;
      snapshots.emitSnapshot();
      return status;
    },
  };
}

export function createWebSyncEngine(args: {
  readonly namespace: string;
  readonly options: CreateWebSyncRuntimeOptions;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly leaderElector: LeaderElector;
  readonly searchIndex: SyncSearchIndex;
  readonly state: RuntimeMutableState;
  readonly emitSnapshot: () => void;
}): SyncEngine {
  const { namespace, options, replicaStore, outboxStore, leaderElector, searchIndex, state, emitSnapshot } = args;
  return new SyncEngine({
    namespace,
    replicaStore,
    outboxStore,
    transport: createSdkSyncTransport(options.client),
    leaderElector,
    searchIndex,
    ...(options.rebaseBridge !== undefined ? { editorRebaseBridge: options.rebaseBridge } : {}),
    ...(options.initialOnline !== undefined ? { initialOnline: options.initialOnline } : {}),
    ...(options.localDebounceMs !== undefined ? { localDebounceMs: options.localDebounceMs } : {}),
    ...(options.requestTimeoutMs !== undefined
      ? { requestTimeoutMs: options.requestTimeoutMs }
      : {}),
    ...(options.fallbackPullIntervalMs !== undefined
      ? { fallbackPullIntervalMs: options.fallbackPullIntervalMs }
      : {}),
    ...(options.isAttachmentInUndoStack !== undefined
      ? { isAttachmentInUndoStack: options.isAttachmentInUndoStack }
      : {}),
    onRevokedCleanup: async () => {
      if (!options.embed) await purgeSwAttachmentCache(namespace);
    },
    onAuthAction: async (action) => {
      state.authAction = action;
      emitSnapshot();
      await options.onAuthAction?.(action);
    },
    onQuotaDegraded: async (level, error) => {
      state.quotaDegradedLevel = level;
      emitSnapshot();
      await options.onQuotaDegraded?.(level, error);
    },
    onAttachmentMetaReady: (attachmentId) => {
      notifyAttachmentMetaReady(attachmentId);
    },
  });
}

export function createRuntimePurgeHandle(args: {
  readonly namespace: string;
  readonly embed: boolean;
  readonly state: RuntimeMutableState;
  readonly engine: SyncEngine;
  readonly leaderElector: { release(): Promise<void> };
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly searchIndex: SyncSearchIndex;
  readonly removeListeners: () => void;
  readonly unsubscribeEngine: () => void;
  readonly clearListeners: () => void;
  readonly closeStores: () => Promise<void>;
  readonly disposeSearch: () => void;
}): ActiveWebSyncRuntimeHandle {
  let frozenForSessionExit = false;
  let resumeEngineAfterGuard = false;
  return {
    namespace: args.namespace,
    embed: args.embed,
    outboxStore: args.outboxStore,
    freezeForSessionExit: async (): Promise<void> => {
      if (frozenForSessionExit) return;
      frozenForSessionExit = true;
      resumeEngineAfterGuard = args.state.started;
      // stop() drains debounced drafts into the durable outbox, aborts in-flight requests and
      // releases leadership/timers, so no background writer can change the inspected risk set.
      await args.engine.stop();
    },
    resumeAfterSessionExitGuard: async (): Promise<void> => {
      if (!frozenForSessionExit) return;
      frozenForSessionExit = false;
      if (resumeEngineAfterGuard && !args.state.disposed) await args.engine.start();
    },
    flushLocalDraftsNow: (): Promise<void> => args.engine.flushLocalDraftsNow(),
    syncNow: (): Promise<void> => args.engine.syncNow(),
    exportEscapeBundle: () => args.engine.exportEscapeBundle(),
    purgeAndDispose: async (): Promise<void> => {
      if (!args.state.disposed) {
        args.state.disposed = true;
        args.removeListeners();
        args.unsubscribeEngine();
        if (args.state.started) await args.engine.stop();
        else await args.leaderElector.release();
        args.clearListeners();
      }
      await Promise.all([
        args.replicaStore.clearAll().catch(() => undefined),
        args.outboxStore.clearAll().catch(() => undefined),
        args.searchIndex.clear().catch(() => undefined),
      ]);
      await args.closeStores().catch(() => undefined);
      args.disposeSearch();
      if (!args.embed) await purgeSwAttachmentCache(args.namespace);
    },
  };
}
