import type { ObjectReplicaController } from "@inkade/client-runtime/controllers";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  ignoreExpectedError,
  LOCAL_SYNC_STORAGE_VERSION,
} from "@inkade/core";
import {
  createSdkSyncTransport,
  SyncEngine,
  type LeaderElector,
  type LocalOutboxStore,
  type LocalReplicaStore,
  type PersistedNamespaceSnapshotSource,
  type SyncAuthAction,
  type SyncEngineOptions,
  type SyncSearchIndex,
  type SyncTabRpcForwarder,
} from "@inkade/sync-engine";
import {
  migrateOutboxBetweenNamespaces,
  requestPersistentStorage as requestEnginePersistentStorage,
  type BrowserTabRpcClient,
  type BrowserTabRpcHost,
  type OutboxMigrationResult,
  type PersistentStorageStatus,
  type SyncNamespaceRegistry,
} from "@inkade/sync-engine/browser";
import {
  evictSwAttachmentCacheEntry,
  notifyAttachmentMetaReady,
} from "../attachment-resolver.ts";
import {
  buildEscapeMarkdownText,
  buildEscapeZipBytes,
  triggerBrowserDownload,
} from "../escape-export.ts";
import { exportSupplementalEscapeDrafts } from "./web-session-lifecycle.ts";
import { postSwNamespace, purgeSwAttachmentCache } from "../pwa-update.ts";
import {
  detectSafariItpRisk,
  getPersistentStorageStatus,
  hydrateInitialSearchIndex,
} from "./env-and-namespace.ts";
import {
  openTemporaryWebSqliteNamespace,
  openTemporaryWebSqliteOutbox,
  type TemporaryOutboxHandle,
  type WebSqliteBackendHandle,
} from "./sqlite-backend.ts";
import type {
  ActiveWebSyncRuntimeHandle,
  CreateWebSyncRuntimeOptions,
  DomainMigrationCandidate,
  ExportEscapeOptions,
  WebSyncDegradedState,
  WebSyncRuntime,
  WebSyncRuntimeDiagnostics,
  WebSyncRuntimeSnapshot,
} from "./types.ts";
import { readStorageRaw, writeStorageString } from "../storage.ts";
import {
  deleteNamespaceStoragePhysicallyWeb,
  formatSyncLifecycleError,
} from "./web-session-fence.ts";
import {
  assertNamespaceNotSupersededByStorageMigration,
  deriveWebSyncNamespaceCandidates,
  ensureWebStorageMigratedBeforeStart,
  needsWebStorageMigration,
  SYNC_CLIENT_ID_KEY_PREFIX,
  type WebStorageMigrationNamespaceHandle,
  type WebStorageMigrationNamespaceIdentity,
} from "./web-storage-migration.ts";
import { LEGACY_LOCAL_SYNC_STORAGE_VERSION } from "@inkade/core/worker-safe";
import type { OpfsDirectoryHandleLike } from "@inkade/sync-engine/browser";

/**
 * Persists a stable per-namespace device `clientId` across reloads so an already-applied
 * mutation replayed right after a mid-ack refresh hits the server idempotency record
 * instead of colliding under a newly generated `clientId`.
 */
function resolvePersistedWebClientId(
  namespace: string,
  storageOverride?: CreateWebSyncRuntimeOptions["storage"],
  legacyMigrationContext?: {
    readonly identity: WebStorageMigrationNamespaceIdentity;
    readonly fromStorageVersion: number;
  },
): string | undefined {
  if (!storageOverride && typeof window === "undefined") return undefined;
  let storage: Storage | undefined;
  try {
    storage = storageOverride
      ? undefined
      : window.localStorage;
  } catch (err) {
    ignoreExpectedError(err, "storage_unavailable");
    return undefined;
  }
  const key = `${SYNC_CLIENT_ID_KEY_PREFIX}${namespace}`;
  const existing = (storageOverride ? storageOverride.getItem(key) : readStorageRaw(storage, key))?.trim();
  if (existing) return existing;
  assertNamespaceNotSupersededByStorageMigration(namespace, storageOverride ?? storage);
  if (legacyMigrationContext) {
    const legacyCandidates = deriveWebSyncNamespaceCandidates(
      legacyMigrationContext.identity,
      legacyMigrationContext.fromStorageVersion,
    );
    for (const candidateNs of legacyCandidates) {
      if (candidateNs === namespace) continue;
      const legacyKey = `${SYNC_CLIENT_ID_KEY_PREFIX}${candidateNs}`;
      const legacyClientId = (
        storageOverride ? storageOverride.getItem(legacyKey) : readStorageRaw(storage, legacyKey)
      )?.trim();
      if (legacyClientId) {
        return legacyClientId;
      }
    }
  }
  const generated = `cli_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
  if (storageOverride) {
    try {
      storageOverride.setItem(key, generated);
    } catch (err) {
      ignoreExpectedError(err, "storage_unavailable");
    }
  } else {
    writeStorageString(storage, key, generated);
  }
  return generated;
}

async function resolveDefaultBrowserOpfsRoot(): Promise<OpfsDirectoryHandleLike | null> {
  if (typeof navigator === "undefined" || typeof navigator.storage?.getDirectory !== "function") {
    return null;
  }
  try {
    return await navigator.storage.getDirectory();
  } catch (err) {
    ignoreExpectedError(err, "storage_unavailable");
    return null;
  }
}

function resolveDefaultBrowserIdbFactory(): IDBFactory | null {
  return typeof globalThis.indexedDB !== "undefined" ? globalThis.indexedDB : null;
}

export const HEALTHY_DEGRADED_STATE: WebSyncDegradedState = {
  degraded: false,
  kind: null,
  errorName: null,
  errorMessage: null,
  directOnlineFallback: false,
};

const OPFS_LOCKED_RE = /OpfsNamespaceLockedError|OPFS storage for namespace .* is held by another tab/i;

function classifyStartupFailure(error: unknown): WebSyncDegradedState {
  const errorName =
    error && typeof error === "object" && "name" in error && typeof error.name === "string"
      ? error.name
      : error instanceof Error
        ? error.name
        : "Error";
  const errorMessage = formatSyncLifecycleError(error);
  const isOpfsLocked = errorName === "OpfsNamespaceLockedError" || OPFS_LOCKED_RE.test(errorMessage);
  return {
    degraded: true,
    kind: isOpfsLocked ? "opfs_locked" : "storage_init_failed",
    errorName,
    errorMessage,
    directOnlineFallback: true,
  };
}

export interface RuntimeMutableState {
  authAction: SyncAuthAction | null;
  domainMigration: DomainMigrationCandidate | null;
  quotaDegradedLevel: 0 | 1 | 2 | 3;
  persistentStorage: PersistentStorageStatus | null;
  degradedState: WebSyncDegradedState;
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
      cachedSnapshot.persistentStorage === state.persistentStorage &&
      cachedSnapshot.degradedState === state.degradedState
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
      degradedState: state.degradedState,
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
  const temp: TemporaryOutboxHandle | null = await openTemporaryWebSqliteOutbox(
    candidate.previousNamespace,
    options,
  );
  if (!temp) {
    return { movedMutations: 0, movedDeadLetters: 0, movedBlobs: 0 };
  }
  try {
    const result = await migrateOutboxBetweenNamespaces(temp.outboxStore, outboxStore);
    registry.removeNamespace(candidate.previousNamespace);
    state.domainMigration = null;
    emitSnapshot();
    return result;
  } finally {
    await temp.close();
  }
}

async function exportEscapeZipArchive(
  engine: SyncEngine,
  exportOpts?: ExportEscapeOptions,
): Promise<Uint8Array> {
  const bytes = buildEscapeZipBytes(
    await engine.exportEscapeBundle(),
    exportSupplementalEscapeDrafts(),
  );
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
  const markdown = buildEscapeMarkdownText(
    await engine.exportEscapeBundle(),
    exportSupplementalEscapeDrafts(),
  );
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
  readonly writerGeneration: number;
  readonly options: CreateWebSyncRuntimeOptions;
  readonly registry: SyncNamespaceRegistry | null;
  readonly engine: SyncEngine;
  readonly objectReplica: ObjectReplicaController;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly searchIndex: SyncSearchIndex;
  readonly sqliteHandle: WebSqliteBackendHandle | null;
  readonly tabRpcHost: BrowserTabRpcHost | null;
  readonly tabRpcClient?: BrowserTabRpcClient | null | undefined;
  readonly inspectDiagnostics: () => Promise<WebSyncRuntimeDiagnostics>;
  readonly state: RuntimeMutableState;
  readonly snapshots: ReturnType<typeof createSnapshotStore>;
  readonly assertWriteAllowed: () => void;
  readonly flushAndCloseForUpdate: () => Promise<void>;
  readonly onBeforeStart?: (() => void) | undefined;
  readonly serverOrigin?: string | undefined;
  readonly disposeInternal: () => Promise<void>;
}): WebSyncRuntime {
  const {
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
    onBeforeStart,
    serverOrigin,
    disposeInternal,
  } = args;

  const openMigrationNamespace = async (
    targetNs: string,
  ): Promise<WebStorageMigrationNamespaceHandle | null> => {
    const temp = await openTemporaryWebSqliteNamespace(targetNs, options);
    if (!temp) return null;
    return {
      namespace: temp.namespace,
      outboxStore: temp.outboxStore,
      replicaStore: temp.replicaStore,
      executor: temp.executor,
      close: () => temp.close(),
    };
  };

  let startInFlight: Promise<void> | null = null;

  return {
    namespace,
    embed: options.embed,
    writerGeneration,
    engine,
    objectReplica,
    replicaStore,
    outboxStore,
    searchIndex,
    get domainMigrationCandidate() {
      return state.domainMigration;
    },
    assertWriteAllowed,
    start(): Promise<void> {
      if (state.disposed || state.started) return Promise.resolve();
      if (startInFlight) return startInFlight;
      let runStart: Promise<void> | null = null;
      runStart = (async () => {
        let engineStartPromise: Promise<void> | null = null;
        try {
          assertWriteAllowed();
          if (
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
            })
          ) {
            const resolvedOpfsRoot =
              options.storageMigration?.opfsRoot !== undefined
                ? options.storageMigration.opfsRoot
                : await resolveDefaultBrowserOpfsRoot();
            const resolvedIdbFactory =
              options.storageMigration?.idbFactory !== undefined
                ? options.storageMigration.idbFactory
                : resolveDefaultBrowserIdbFactory();
            await ensureWebStorageMigratedBeforeStart({
              identity: {
                serverInstanceId: options.serverInstanceId ?? null,
                serverOrigin: serverOrigin ?? options.serverOrigin ?? options.client.getConnectionConfig().baseUrl,
                workspaceId: options.workspaceId,
                principalId: options.principalId,
              },
              storage: options.storage,
              registry,
              webLocks: options.webLocks,
              openNamespace: openMigrationNamespace,
              sessionGeneration: writerGeneration,
              opfsRoot: resolvedOpfsRoot,
              idbFactory: resolvedIdbFactory,
              ...options.storageMigration,
            });
            assertWriteAllowed();
          }
          onBeforeStart?.();
          state.degradedState = HEALTHY_DEGRADED_STATE;
          if (!options.embed) {
            postSwNamespace(namespace);
            tabRpcHost?.start();
            tabRpcClient?.start();
          }
          // Start the sync engine concurrently with sqliteHandle.open() so engine.activeStartPromise
          // is registered synchronously before any caller awaits enqueueMutation/enqueueMutationGroup.
          engineStartPromise = engine.start();
          await Promise.all([
            !options.embed && sqliteHandle ? sqliteHandle.open() : Promise.resolve(),
            engineStartPromise,
          ]);
          await objectReplica.refreshFromStores();
          if (!options.embed) {
            await hydrateInitialSearchIndex(replicaStore, searchIndex);
            state.persistentStorage = await getPersistentStorageStatus();
          }
          state.started = true;
          snapshots.emitSnapshot();
        } catch (error) {
          state.started = false;
          state.degradedState = classifyStartupFailure(error);
          if (tabRpcHost) {
            await tabRpcHost.stop().catch((cleanupErr: unknown) => {
              ignoreExpectedError(cleanupErr, "cleanup_best_effort");
            });
          }
          if (tabRpcClient) {
            await tabRpcClient.close().catch((cleanupErr: unknown) => {
              ignoreExpectedError(cleanupErr, "cleanup_best_effort");
            });
          }
          if (engineStartPromise) {
            await engineStartPromise
              .then(() => engine.stop())
              .catch((cleanupErr: unknown) => {
                ignoreExpectedError(cleanupErr, "cleanup_best_effort");
              });
          }
          engine.recordStartupFailure(error);
          snapshots.emitSnapshot();
          throw error;
        } finally {
          if (startInFlight === runStart) {
            startInFlight = null;
          }
        }
      })();
      startInFlight = runStart;
      return runStart;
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
      assertWriteAllowed();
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
    exportSupplementalEscapeDrafts: () => exportSupplementalEscapeDrafts(),
    exportEscapeZip: (exportOpts) => exportEscapeZipArchive(engine, exportOpts),
    exportEscapeMarkdown: (exportOpts) => exportEscapeMarkdownFile(engine, exportOpts),
    inspectDiagnostics,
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

async function listWebPersistedNamespaces(args: {
  readonly activeNamespace: string;
  readonly registry: SyncNamespaceRegistry;
  readonly options: CreateWebSyncRuntimeOptions;
}): Promise<readonly PersistedNamespaceSnapshotSource[]> {
  const known = args.registry.listKnownNamespaces();
  const out: PersistedNamespaceSnapshotSource[] = [];
  for (const meta of known) {
    if (meta.namespace === args.activeNamespace) continue;
    const temp = await openTemporaryWebSqliteOutbox(meta.namespace, args.options);
    if (!temp) continue;
    out.push({
      namespace: meta.namespace,
      protocolVersion: meta.protocolVersion,
      outboxStore: temp.outboxStore,
      close: () => temp.close(),
    });
  }
  return out;
}

export function createWebSyncEngine(args: {
  readonly namespace: string;
  readonly serverOrigin?: string | undefined;
  readonly registry: SyncNamespaceRegistry | null;
  readonly options: CreateWebSyncRuntimeOptions;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly runAtomicWriteTx?: SyncEngineOptions["runAtomicWriteTx"];
  readonly leaderElector: LeaderElector;
  readonly searchIndex: SyncSearchIndex;
  readonly state: RuntimeMutableState;
  readonly emitSnapshot: () => void;
  readonly tabRpcForwarder?: SyncTabRpcForwarder | undefined;
  readonly onLeaderChange?: ((isLeader: boolean) => void) | undefined;
  readonly onLocalProjection?: SyncEngineOptions["onLocalProjection"];
}): SyncEngine {
  const {
    namespace,
    serverOrigin,
    registry,
    options,
    replicaStore,
    outboxStore,
    runAtomicWriteTx,
    leaderElector,
    searchIndex,
    state,
    emitSnapshot,
    tabRpcForwarder,
    onLeaderChange,
    onLocalProjection,
  } = args;
  const legacyMigrationContext =
    !options.embed &&
    options.workspaceId !== undefined &&
    options.principalId !== undefined
      ? {
          identity: {
            serverInstanceId: options.serverInstanceId ?? null,
            serverOrigin:
              serverOrigin ?? options.serverOrigin ?? options.client.getConnectionConfig().baseUrl,
            workspaceId: options.workspaceId,
            principalId: options.principalId,
          },
          fromStorageVersion:
            options.storageMigration?.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION,
        }
      : undefined;
  const clientId = options.embed
    ? undefined
    : resolvePersistedWebClientId(namespace, options.storage, legacyMigrationContext);
  return new SyncEngine({
    ...(clientId ? { clientId } : {}),
    namespace,
    replicaStore,
    outboxStore,
    ...(runAtomicWriteTx !== undefined ? { runAtomicWriteTx } : {}),
    transport: createSdkSyncTransport(options.client),
    leaderElector,
    searchIndex,
    namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    ...(!options.embed && registry
      ? {
          persistedNamespaces: () =>
            listWebPersistedNamespaces({
              activeNamespace: namespace,
              registry,
              options,
            }),
        }
      : {}),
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
    ...(tabRpcForwarder !== undefined ? { tabRpcForwarder } : {}),
    ...(onLeaderChange !== undefined ? { onLeaderChange } : {}),
    ...(onLocalProjection !== undefined ? { onLocalProjection } : {}),
    onRevokedCleanup: async () => {
      if (!options.embed) await purgeSwAttachmentCache(namespace, { strict: false });
    },
    onAttachmentEvicted: async (attachmentId) => {
      if (!options.embed) await evictSwAttachmentCacheEntry(namespace, attachmentId);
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
  readonly writerGeneration: number;
  readonly state: RuntimeMutableState;
  readonly engine: SyncEngine;
  readonly leaderElector: { release(): Promise<void> };
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly searchIndex: SyncSearchIndex;
  readonly sqliteHandle: WebSqliteBackendHandle | null;
  readonly tabRpcHost: BrowserTabRpcHost | null;
  readonly tabRpcClient?: BrowserTabRpcClient | null | undefined;
  readonly unregisterDiagnostics: () => void;
  readonly removeListeners: () => void;
  readonly unsubscribeEngine: () => void;
  readonly clearListeners: () => void;
  readonly closeStores: () => Promise<void>;
  readonly disposeSearch: () => void;
}): ActiveWebSyncRuntimeHandle {
  let frozenForSessionExit = false;
  let resumeEngineAfterGuard = false;
  let listenersDetached = false;
  let engineStopSucceeded = false;
  let discardDraftsOnStop = false;
  let replicaCleared = false;
  let outboxCleared = false;
  let searchCleared = false;
  let physicallyDestroyed = false;
  let storesClosed = false;
  let searchDisposed = false;
  let swCachePurged = false;
  const stopTabRpc = async (
    recordStepError: (label: string, error: unknown) => void,
  ): Promise<void> => {
    if (args.tabRpcHost) {
      await args.tabRpcHost
        .stop()
        .catch((err: unknown) => recordStepError("tabRpcHost.stop", err));
    }
    if (args.tabRpcClient) {
      await args.tabRpcClient
        .close()
        .catch((err: unknown) => recordStepError("tabRpcClient.close", err));
    }
  };
  const stopEngineOrReleaseLeader = async (
    recordStepError: (label: string, error: unknown) => void,
    discardDraftsOnFailure: boolean,
  ): Promise<boolean> => {
    if (engineStopSucceeded) return true;
    try {
      if (args.state.started) {
        await args.engine.stop(
          discardDraftsOnStop
            ? { discardLocalDrafts: true, skipStateRefresh: storesClosed }
            : undefined,
        );
      } else {
        await args.leaderElector.release();
      }
      engineStopSucceeded = true;
      return true;
    } catch (err: unknown) {
      if (args.state.started) {
        recordStepError("engine.stop", err);
        if (discardDraftsOnFailure) {
          // Once irreversible purge has started and normal draft flushing failed (e.g. follower
          // lost its leader/RPC channel), drop buffered drafts so a retry does not loop forever
          // against a closed BrowserTabRpcClient.
          discardDraftsOnStop = true;
          if (typeof args.engine.discardLocalDrafts === "function") {
            args.engine.discardLocalDrafts();
          }
        }
        await args.leaderElector
          .release()
          .catch((relErr: unknown) => recordStepError("leaderElector.release", relErr));
      } else {
        recordStepError("leaderElector.release", err);
      }
      return false;
    }
  };
  const teardownSurface = async (
    recordStepError: (label: string, error: unknown) => void,
    discardDraftsOnFailure: boolean,
  ): Promise<void> => {
    if (args.state.disposed) return;
    if (!listenersDetached) {
      listenersDetached = true;
      args.unregisterDiagnostics();
      args.removeListeners();
      args.unsubscribeEngine();
    }
    let stoppedCleanly = false;
    try {
      // Stop the engine BEFORE tearing down Tab RPC so Follower pendingLocalDrafts flush cleanly.
      stoppedCleanly = await stopEngineOrReleaseLeader(recordStepError, discardDraftsOnFailure);
    } finally {
      await stopTabRpc(recordStepError);
    }
    if (stoppedCleanly) {
      args.state.disposed = true;
      args.clearListeners();
    }
  };
  return {
    namespace: args.namespace,
    embed: args.embed,
    outboxStore: args.outboxStore,
    freezeForSessionExit: async (): Promise<void> => {
      if (frozenForSessionExit) return;
      frozenForSessionExit = true;
      resumeEngineAfterGuard = args.state.started;
      await args.engine.stop();
    },
    resumeAfterSessionExitGuard: async (): Promise<void> => {
      if (!frozenForSessionExit) return;
      frozenForSessionExit = false;
      if (resumeEngineAfterGuard && !args.state.disposed) await args.engine.start();
    },
    flushLocalDraftsNow: (): Promise<void> => args.engine.flushLocalDraftsNow(),
    syncNow: (): Promise<void> => args.engine.syncNow(),
    rebuildReplicaOnly: async (): Promise<void> => {
      const wasStarted = args.state.started && !args.state.disposed;
      if (wasStarted) {
        await args.engine.stop();
      }
      try {
        await args.engine.rebuildReplicaOnly();
      } finally {
        if (wasStarted && !args.state.disposed) {
          await args.engine.start();
        }
      }
    },
    exportEscapeBundle: () => args.engine.exportEscapeBundle(),
    closeForStaleGeneration: async (): Promise<void> => {
      const cleanupErrors: string[] = [];
      const recordStepError = (label: string, error: unknown): void => {
        cleanupErrors.push(`${label}: ${formatSyncLifecycleError(error)}`);
      };
      await teardownSurface(recordStepError, false);
      await args.closeStores().catch((err: unknown) => recordStepError("closeStores", err));
      args.disposeSearch();
      if (cleanupErrors.length > 0) {
        console.warn(
          `[sync-runtime] stale generation close warnings for ${args.namespace}: ${cleanupErrors.join("; ")}`,
        );
      }
    },
    purgeAndDispose: async (): Promise<void> => {
      const cleanupErrors: string[] = [];
      const logicalClearErrors: string[] = [];
      const recordStepError = (label: string, error: unknown): void => {
        cleanupErrors.push(`${label}: ${formatSyncLifecycleError(error)}`);
      };
      const recordLogicalClearError = (label: string, error: unknown): void => {
        logicalClearErrors.push(`${label}: ${formatSyncLifecycleError(error)}`);
      };
      await teardownSurface(recordStepError, true);
      if (!storesClosed && !physicallyDestroyed) {
        await Promise.all([
          replicaCleared
            ? Promise.resolve()
            : args.replicaStore
                .clearAll()
                .then(() => {
                  replicaCleared = true;
                })
                .catch((err: unknown) => recordLogicalClearError("replica.clearAll", err)),
          outboxCleared
            ? Promise.resolve()
            : args.outboxStore
                .clearAll()
                .then(() => {
                  outboxCleared = true;
                })
                .catch((err: unknown) => recordLogicalClearError("outbox.clearAll", err)),
          searchCleared
            ? Promise.resolve()
            : args.searchIndex
                .clear()
                .then(() => {
                  searchCleared = true;
                })
                .catch((err: unknown) => recordLogicalClearError("searchIndex.clear", err)),
        ]);
      }
      if (!args.embed && args.sqliteHandle && !physicallyDestroyed) {
        // Destroy via the live Worker BEFORE closeStores() terminates it so OPFSCoopSyncVFS closes
        // SyncAccessHandles and removes files in-worker without racing worker.terminate().
        await args.sqliteHandle
          .destroyPhysically(args.writerGeneration)
          .then(() => {
            physicallyDestroyed = true;
          })
          .catch((err: unknown) => recordStepError("sqlite.destroyPhysically", err));
      }
      if (!storesClosed) {
        await args
          .closeStores()
          .then(() => {
            storesClosed = true;
          })
          .catch((err: unknown) => recordStepError("closeStores", err));
      }
      if (!searchDisposed) {
        searchDisposed = true;
        args.disposeSearch();
      }
      if (!args.embed) {
        if (!args.sqliteHandle && !physicallyDestroyed) {
          await deleteNamespaceStoragePhysicallyWeb({
            namespace: args.namespace,
            sessionGeneration: args.writerGeneration,
          })
            .then(() => {
              physicallyDestroyed = true;
            })
            .catch((err: unknown) => recordStepError("destroyBrowserNamespaceStorage", err));
        }
        if (!swCachePurged) {
          await purgeSwAttachmentCache(args.namespace)
            .then(() => {
              swCachePurged = true;
            })
            .catch((err: unknown) => recordStepError("purgeSwAttachmentCache", err));
        }
      }
      if (!physicallyDestroyed && logicalClearErrors.length > 0) {
        cleanupErrors.push(...logicalClearErrors);
      }
      if (cleanupErrors.length > 0) {
        throw new Error(cleanupErrors.join("; "));
      }
    },
  };
}
