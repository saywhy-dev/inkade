import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  isPlainRecord,
  markdownToPlainText,
  type AttachmentId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import {
  computeSyncNamespace,
  createSdkSyncTransport,
  detectDomainMigration,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type ActiveEditorRebaseBridge,
  type LiveNamespaceIdentity,
  type LocalOutboxStore,
  type LocalReplicaStore,
  type OutboxEscapeBundle,
  type StoredSyncEntity,
  type SyncAuthAction,
  type SyncEngineState,
  type SyncNamespaceMeta,
  type SyncSearchDocInput,
  type SyncSearchIndex,
} from "@inkade/sync-engine";
import {
  DexieOutboxStore,
  DexieReplicaStore,
  migrateOutboxBetweenNamespaces,
  requestPersistentStorage as requestEnginePersistentStorage,
  resolveSyncNamespace,
  SyncNamespaceRegistry,
  WebLocksLeaderElector,
  type DexieStoreOptions,
  type KeyValueStorageLike,
  type OutboxMigrationResult,
  type PersistentStorageStatus,
  type WebLockManagerLike,
} from "@inkade/sync-engine/idb";
import {
  createInProcessSearchIndex,
  SearchWorkerClient,
} from "@inkade/sync-engine/worker";
import { notifyAttachmentMetaReady } from "./attachment-resolver.ts";
import { buildEscapeMarkdownText, buildEscapeZipBytes, triggerBrowserDownload } from "./escape-export.ts";
import { getMobileNativeBridge, getMobileShellServerOrigin } from "./mobile-shell.ts";
import { postSwNamespace, purgeSwAttachmentCache } from "./pwa-update.ts";
import { readStorageRaw, removeStorageKey, writeStorageString } from "./storage.ts";
import { registerWebSyncSessionPurger } from "./sync-session-purge.ts";

const activeWebSyncRuntimes = new Set<{
  readonly namespace: string;
  readonly embed: boolean;
  readonly purgeAndDispose: () => Promise<void>;
}>();

/**
 * Stops and wipes every active web sync runtime (IndexedDB replica, outbox, search index,
 * SW attachment cache, and namespace registry) on explicit sign-out so a subsequent account
 * on the same browser never inherits prior data or pending mutations.
 */
export async function purgeActiveWebSyncSessions(): Promise<void> {
  const runtimes = [...activeWebSyncRuntimes];
  activeWebSyncRuntimes.clear();
  const purgedNamespaces = new Set<string>();

  for (const handle of runtimes) {
    purgedNamespaces.add(handle.namespace);
    try {
      await handle.purgeAndDispose();
    } catch {
      // Best-effort local store wipe during sign-out.
    }
  }

  try {
    const storage = createWebNamespaceStorage();
    const registry = new SyncNamespaceRegistry({ storage });
    for (const meta of registry.listKnownNamespaces()) {
      purgedNamespaces.add(meta.namespace);
      registry.removeNamespace(meta.namespace);
    }
    const lastActive = registry.getLastActiveNamespace();
    if (lastActive) {
      purgedNamespaces.add(lastActive.namespace);
      registry.removeNamespace(lastActive.namespace);
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }

  for (const ns of purgedNamespaces) {
    try {
      await purgeSwAttachmentCache(ns);
    } catch {
      // Best-effort SW attachment cache purge.
    }
    if (typeof globalThis.indexedDB !== "undefined") {
      try {
        const replica = new DexieReplicaStore(ns);
        await replica.clearAll();
        await replica.close();
      } catch {
        // Best-effort replica IDB wipe.
      }
      try {
        const outbox = new DexieOutboxStore(ns);
        await outbox.clearAll();
        await outbox.close();
      } catch {
        // Best-effort outbox IDB wipe.
      }
    }
  }
}

registerWebSyncSessionPurger(purgeActiveWebSyncSessions);

export interface DomainMigrationCandidate {
  readonly previousNamespace: string;
  readonly previousOrigin: string;
  readonly nextOrigin: string;
  readonly serverInstanceId: string;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly needsOutboxTransfer: boolean;
}

export interface WebSyncRuntimeSnapshot {
  readonly syncState: SyncEngineState;
  readonly authAction: SyncAuthAction | null;
  readonly domainMigration: DomainMigrationCandidate | null;
  readonly quotaDegradedLevel: 0 | 1 | 2 | 3;
  readonly safariItpRisk: boolean;
  readonly persistentStorage: PersistentStorageStatus | null;
}

export interface SafariItpDetectEnv {
  readonly userAgent?: string | undefined;
  readonly navigatorStandalone?: boolean | undefined;
  readonly displayModeStandalone?: boolean | undefined;
  readonly isTauri?: boolean | undefined;
}

export interface CreateWebSyncRuntimeOptions {
  readonly client: InkadeClient;
  readonly embed: boolean;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly principalId?: string | undefined;
  readonly serverInstanceId?: string | null | undefined;
  readonly serverOrigin?: string | undefined;
  readonly rebaseBridge?: ActiveEditorRebaseBridge | undefined;
  readonly onAuthAction?: ((action: SyncAuthAction) => void | Promise<void>) | undefined;
  readonly onQuotaDegraded?: ((level: 0 | 1 | 2 | 3, error: unknown) => void | Promise<void>) | undefined;
  readonly initialOnline?: boolean | undefined;
  readonly localDebounceMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly fallbackPullIntervalMs?: number | undefined;
  readonly dexieOptions?: DexieStoreOptions | undefined;
  readonly webLocks?: WebLockManagerLike | null | undefined;
  readonly searchIndex?: SyncSearchIndex | undefined;
  readonly storeFactory?:
    | ((ns: string) => { readonly replicaStore: LocalReplicaStore; readonly outboxStore: LocalOutboxStore })
    | undefined;
  readonly outboxFactory?: ((ns: string) => LocalOutboxStore) | undefined;
  readonly storage?: KeyValueStorageLike | undefined;
  readonly isAttachmentInUndoStack?: ((id: AttachmentId) => boolean) | undefined;
}

export interface ExportEscapeOptions {
  readonly download?: boolean | undefined;
  readonly filename?: string | undefined;
}

export interface WebSyncRuntime {
  readonly namespace: string;
  readonly embed: boolean;
  readonly engine: SyncEngine;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly searchIndex: SyncSearchIndex;
  readonly domainMigrationCandidate: DomainMigrationCandidate | null;
  start(): Promise<void>;
  dispose(): Promise<void>;
  mirrorFromNativeBridge(): Promise<number>;
  getSnapshot(): WebSyncRuntimeSnapshot;
  subscribe(listener: (snapshot: WebSyncRuntimeSnapshot) => void): () => void;
  clearAuthAction(): void;
  resumeAfterRelogin(): Promise<void>;
  migrateFromPreviousNamespace(): Promise<OutboxMigrationResult>;
  flushAndCloseForUpdate(): Promise<void>;
  exportEscapeBundle(): Promise<OutboxEscapeBundle>;
  exportEscapeZip(options?: ExportEscapeOptions): Promise<Uint8Array>;
  exportEscapeMarkdown(options?: ExportEscapeOptions): Promise<string>;
  detectSafariItpRisk(): boolean;
  getPersistentStorageStatus(): Promise<PersistentStorageStatus>;
  requestPersistentStorage(): Promise<PersistentStorageStatus>;
}

function createWebNamespaceStorage(): KeyValueStorageLike {
  const getBacking = (): Storage | undefined =>
    typeof window !== "undefined" ? window.localStorage : undefined;
  return {
    getItem: (key) => readStorageRaw(getBacking(), key),
    setItem: (key, value) => {
      writeStorageString(getBacking(), key, value);
    },
    removeItem: (key) => {
      removeStorageKey(getBacking(), key);
    },
  };
}

function resolveServerOrigin(explicitOrigin: string | undefined, client: InkadeClient): string {
  const candidate =
    explicitOrigin?.trim() ||
    getMobileShellServerOrigin() ||
    client.getConnectionConfig().baseUrl;
  if (candidate && /^https?:\/\//i.test(candidate)) {
    try {
      return new URL(candidate).origin;
    } catch {
      return candidate;
    }
  }
  return typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : "http://localhost";
}

function detectTauriHost(): boolean {
  const host = globalThis as { readonly __TAURI__?: unknown; readonly __TAURI_INTERNALS__?: unknown };
  return Boolean(host.__TAURI__ || host.__TAURI_INTERNALS__);
}

function isStandaloneDisplayMode(env?: SafariItpDetectEnv): boolean {
  if (env?.navigatorStandalone === true || env?.displayModeStandalone === true) return true;
  if (typeof navigator !== "undefined" && (navigator as { readonly standalone?: boolean }).standalone === true) {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      window.matchMedia("(display-mode: minimal-ui)").matches
    );
  }
  return false;
}

export function detectSafariItpRisk(env?: SafariItpDetectEnv): boolean {
  if ((env?.isTauri ?? detectTauriHost()) || isStandaloneDisplayMode(env)) return false;
  const ua = env?.userAgent ?? (typeof navigator !== "undefined" ? (navigator.userAgent ?? "") : "");
  if (!ua) return false;
  if (/iP(?:hone|od|ad)/i.test(ua)) return true;
  return (
    /Safari\//i.test(ua) &&
    /AppleWebKit\//i.test(ua) &&
    !/(?:Chrome|Chromium|Edg|OPR|Firefox|Android)/i.test(ua)
  );
}

export async function getPersistentStorageStatus(): Promise<PersistentStorageStatus> {
  const storage =
    typeof navigator !== "undefined" && "storage" in navigator ? navigator.storage : undefined;
  if (!storage) return { persisted: false };
  let persisted = false;
  if (typeof storage.persisted === "function") {
    try {
      persisted = await storage.persisted();
    } catch {
      // Storage persistence query may reject in restricted contexts.
      persisted = false;
    }
  }
  if (typeof storage.estimate === "function") {
    try {
      const estimate = await storage.estimate();
      return {
        persisted,
        ...(typeof estimate.usage === "number" ? { usageBytes: estimate.usage } : {}),
        ...(typeof estimate.quota === "number" ? { quotaBytes: estimate.quota } : {}),
      };
    } catch {
      // Estimate unavailable in restricted contexts.
    }
  }
  return { persisted };
}

function createSearchIndexAdapter(explicitIndex?: SyncSearchIndex): {
  readonly searchIndex: SyncSearchIndex;
  readonly disposeSearch: () => void;
} {
  if (explicitIndex) return { searchIndex: explicitIndex, disposeSearch: () => {} };
  if (typeof window !== "undefined" && typeof window.Worker === "function") {
    try {
      const worker = new Worker(new URL("./sync-search.worker.ts", import.meta.url), {
        type: "module",
      });
      const rpcClient = new SearchWorkerClient(worker);
      return { searchIndex: rpcClient, disposeSearch: () => rpcClient.dispose() };
    } catch {
      // Fall back to in-process MiniSearch index when Web Workers are blocked or unsupported.
    }
  }
  const fallbackIndex = createInProcessSearchIndex();
  return { searchIndex: fallbackIndex, disposeSearch: () => void fallbackIndex.clear() };
}

function findDomainMigrationCandidate(
  registry: SyncNamespaceRegistry,
  live: LiveNamespaceIdentity,
): DomainMigrationCandidate | null {
  const instanceId = live.serverInstanceId;
  if (!instanceId) return null;
  const targetNamespace = resolveSyncNamespace({
    serverInstanceId: instanceId,
    serverOrigin: live.serverOrigin,
    workspaceId: live.workspaceId,
    principalId: live.principalId,
  });
  let sameNsCandidate: DomainMigrationCandidate | null = null;
  for (const stored of registry.findNamespacesByServerInstanceId(instanceId)) {
    const check = detectDomainMigration(stored, live);
    if (!check.migrated) continue;
    const candidate: DomainMigrationCandidate = {
      previousNamespace: stored.namespace,
      previousOrigin: check.previousOrigin,
      nextOrigin: check.nextOrigin,
      serverInstanceId: instanceId,
      workspaceId: live.workspaceId,
      principalId: live.principalId,
      needsOutboxTransfer: stored.namespace !== targetNamespace,
    };
    if (candidate.needsOutboxTransfer) return candidate;
    sameNsCandidate ??= candidate;
  }
  return sameNsCandidate;
}

function resolveRuntimeNamespace(
  options: CreateWebSyncRuntimeOptions,
  serverOrigin: string,
  registry: SyncNamespaceRegistry | null,
): { readonly namespace: string; readonly initialMigration: DomainMigrationCandidate | null } {
  if (options.embed || !registry) {
    return {
      namespace: computeSyncNamespace({
        serverInstanceId: options.serverInstanceId ?? null,
        serverOrigin,
        workspaceId: options.workspaceId ?? asWorkspaceId("ws_default"),
        principalId: options.principalId ?? "embed",
      }),
      initialMigration: null,
    };
  }
  if (options.workspaceId !== undefined && options.principalId !== undefined) {
    const namespace = resolveSyncNamespace({
      serverInstanceId: options.serverInstanceId ?? null,
      serverOrigin,
      workspaceId: options.workspaceId,
      principalId: options.principalId,
    });
    const migration = findDomainMigrationCandidate(registry, {
      serverOrigin,
      serverInstanceId: options.serverInstanceId ?? null,
      workspaceId: options.workspaceId,
      principalId: options.principalId,
    });
    const meta: SyncNamespaceMeta = {
      namespace,
      serverInstanceId: options.serverInstanceId ?? null,
      serverOrigin,
      workspaceId: options.workspaceId,
      principalId: options.principalId,
      updatedAt: new Date().toISOString(),
    };
    registry.setActiveNamespace(meta);
    return { namespace, initialMigration: migration };
  }
  // Never inherit `lastActive` when workspaceId/principalId are absent (account switch window,
  // expired session, or unauthenticated boot); stay isolated in the anonymous namespace until
  // whoami is verified.
  return {
    namespace: resolveSyncNamespace({
      serverInstanceId: options.serverInstanceId ?? null,
      serverOrigin,
      workspaceId: asWorkspaceId("ws_default"),
      principalId: "anonymous",
    }),
    initialMigration: null,
  };
}

function createRuntimeStores(
  options: CreateWebSyncRuntimeOptions,
  namespace: string,
): { readonly replicaStore: LocalReplicaStore; readonly outboxStore: LocalOutboxStore } {
  if (options.embed) {
    return { replicaStore: new MemoryReplicaStore(namespace), outboxStore: new MemoryOutboxStore(namespace) };
  }
  if (options.storeFactory) return options.storeFactory(namespace);
  const hasIdb =
    options.dexieOptions?.indexedDB !== undefined || typeof globalThis.indexedDB !== "undefined";
  if (!hasIdb) {
    return { replicaStore: new MemoryReplicaStore(namespace), outboxStore: new MemoryOutboxStore(namespace) };
  }
  return {
    replicaStore: new DexieReplicaStore(namespace, options.dexieOptions),
    outboxStore: new DexieOutboxStore(namespace, options.dexieOptions),
  };
}

function isMirrorableStoredEntity(raw: unknown): raw is StoredSyncEntity {
  if (!isPlainRecord(raw)) return false;
  return (
    typeof raw.key === "string" &&
    typeof raw.entityType === "string" &&
    typeof raw.entityId === "string" &&
    typeof raw.syncSeq === "number" &&
    typeof raw.updatedAt === "string" &&
    "data" in raw
  );
}

async function mirrorNativeMobileBridgeReplica(
  replicaStore: LocalReplicaStore,
  searchIndex: SyncSearchIndex,
): Promise<number> {
  const bridge = getMobileNativeBridge();
  if (!bridge || typeof bridge.listReplicaEntities !== "function") {
    return 0;
  }
  const entityTypes = ["space", "document", "outline_node"] as const;
  const collected: StoredSyncEntity[] = [];
  for (const entityType of entityTypes) {
    try {
      const res = await bridge.listReplicaEntities(entityType);
      if (!res?.ok || !Array.isArray(res.entities)) continue;
      for (const entry of res.entities) {
        if (isMirrorableStoredEntity(entry)) {
          collected.push(entry);
        }
      }
    } catch {
      // Best-effort bridge mirroring; never block WebView offline startup.
    }
  }
  if (collected.length === 0) return 0;
  await replicaStore.applyEntriesMonotonic(collected);
  const searchDocs: SyncSearchDocInput[] = [];
  for (const entry of collected) {
    if (entry.entityType !== "document" || !isPlainRecord(entry.data)) continue;
    const d = entry.data;
    if (typeof d.id !== "string" || typeof d.spaceId !== "string") continue;
    if (d.visibility === "system_hidden" || d.visibility === "tasks_inbox") continue;
    if (typeof d.trashedAt === "string" && d.trashedAt.length > 0) continue;
    const md = typeof d.contentMarkdown === "string" ? d.contentMarkdown : "";
    searchDocs.push({
      id: asDocumentId(d.id),
      spaceId: asSpaceId(d.spaceId),
      title: typeof d.title === "string" ? d.title : "",
      contentText: typeof d.contentText === "string" ? d.contentText : markdownToPlainText(md),
      tags: Array.isArray(d.tags) ? d.tags.filter((t): t is string => typeof t === "string") : [],
      updatedAt: typeof d.updatedAt === "string" ? d.updatedAt : new Date().toISOString(),
    });
  }
  if (searchDocs.length > 0) {
    try {
      await searchIndex.upsertDocuments(searchDocs);
    } catch {
      // Best-effort search index update.
    }
  }
  return collected.length;
}

async function hydrateInitialSearchIndex(
  replicaStore: LocalReplicaStore,
  searchIndex: SyncSearchIndex,
): Promise<void> {
  try {
    if ((await searchIndex.getStats()).docCount > 0) return;
    const meta = await replicaStore.getMeta();
    const saved = await replicaStore.loadSearchIndexChunks();
    if (saved && meta && saved.seq === meta.lastSeq && saved.chunks.length > 0) {
      try {
        await searchIndex.importChunks(saved.chunks);
        return;
      } catch {
        // Fall back to rebuilding from replica entities when cached search chunks are corrupt.
      }
    }
    const docs = await replicaStore.listEntities<Record<string, unknown>>("document");
    const inputs: SyncSearchDocInput[] = [];
    for (const row of docs) {
      if (!isPlainRecord(row.data)) continue;
      const d = row.data;
      if (typeof d.id !== "string" || typeof d.spaceId !== "string") continue;
      if (d.visibility === "system_hidden" || d.visibility === "tasks_inbox") continue;
      if (typeof d.trashedAt === "string" && d.trashedAt.length > 0) continue;
      const md = typeof d.contentMarkdown === "string" ? d.contentMarkdown : "";
      inputs.push({
        id: asDocumentId(d.id),
        spaceId: asSpaceId(d.spaceId),
        title: typeof d.title === "string" ? d.title : "",
        contentText: typeof d.contentText === "string" ? d.contentText : markdownToPlainText(md),
        tags: Array.isArray(d.tags) ? d.tags.filter((t): t is string => typeof t === "string") : [],
        updatedAt: typeof d.updatedAt === "string" ? d.updatedAt : new Date().toISOString(),
      });
    }
    if (inputs.length > 0) await searchIndex.replaceAll(inputs);
  } catch {
    // Search warm-up failure must not block offline cold start.
  }
}

function attachWindowLifecycle(engine: SyncEngine): () => void {
  const onOnline = (): void => engine.setOnline(true);
  const onOffline = (): void => engine.setOnline(false);
  const onPageHide = (): void => {
    void engine.flushLocalDraftsNow().catch(() => {
      /* Flush diagnostics are recorded by SyncEngine. */
    });
  };
  const onVisibilityChange = (): void => {
    if (typeof document === "undefined") return;
    if (document.visibilityState === "visible") engine.onVisibilityVisible();
    else if (document.visibilityState === "hidden") onPageHide();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("pagehide", onPageHide);
  }
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("pagehide", onPageHide);
    }
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

export function createWebSyncRuntime(options: CreateWebSyncRuntimeOptions): WebSyncRuntime {
  const serverOrigin = resolveServerOrigin(options.serverOrigin, options.client);
  const registry = options.embed
    ? null
    : new SyncNamespaceRegistry({ storage: options.storage ?? createWebNamespaceStorage() });
  const { namespace, initialMigration } = resolveRuntimeNamespace(options, serverOrigin, registry);
  const { replicaStore, outboxStore } = createRuntimeStores(options, namespace);
  const { searchIndex, disposeSearch } = createSearchIndexAdapter(options.searchIndex);

  let authAction: SyncAuthAction | null = null;
  let domainMigration: DomainMigrationCandidate | null = initialMigration;
  let quotaDegradedLevel: 0 | 1 | 2 | 3 = 0;
  let persistentStorage: PersistentStorageStatus | null = null;
  let started = false;
  let disposed = false;
  const safariItpRisk = detectSafariItpRisk();
  const runtimeListeners = new Set<(snapshot: WebSyncRuntimeSnapshot) => void>();
  let engineRef: SyncEngine | null = null;

  const reopenStores = async (): Promise<void> => {
    if (replicaStore instanceof DexieReplicaStore) await replicaStore.open();
    if (outboxStore instanceof DexieOutboxStore) await outboxStore.open();
  };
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
          await reopenStores();
          if (engineRef?.getState().online) await engineRef.syncNow();
        },
      });

  let cachedSnapshot: WebSyncRuntimeSnapshot | null = null;
  const getSnapshot = (): WebSyncRuntimeSnapshot => {
    const syncState = engine.getState();
    if (
      cachedSnapshot !== null &&
      cachedSnapshot.syncState === syncState &&
      cachedSnapshot.authAction === authAction &&
      cachedSnapshot.domainMigration === domainMigration &&
      cachedSnapshot.quotaDegradedLevel === quotaDegradedLevel &&
      cachedSnapshot.safariItpRisk === safariItpRisk &&
      cachedSnapshot.persistentStorage === persistentStorage
    ) {
      return cachedSnapshot;
    }
    cachedSnapshot = {
      syncState,
      authAction,
      domainMigration,
      quotaDegradedLevel,
      safariItpRisk,
      persistentStorage,
    };
    return cachedSnapshot;
  };
  const emitSnapshot = (): void => {
    const prev = cachedSnapshot;
    const snap = getSnapshot();
    if (snap === prev) return;
    for (const listener of runtimeListeners) listener(snap);
  };

  const engine = new SyncEngine({
    namespace,
    replicaStore,
    outboxStore,
    transport: createSdkSyncTransport(options.client),
    leaderElector,
    searchIndex,
    ...(options.rebaseBridge !== undefined ? { editorRebaseBridge: options.rebaseBridge } : {}),
    ...(options.initialOnline !== undefined ? { initialOnline: options.initialOnline } : {}),
    ...(options.localDebounceMs !== undefined ? { localDebounceMs: options.localDebounceMs } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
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
      authAction = action;
      emitSnapshot();
      await options.onAuthAction?.(action);
    },
    onQuotaDegraded: async (level, error) => {
      quotaDegradedLevel = level;
      emitSnapshot();
      await options.onQuotaDegraded?.(level, error);
    },
    onAttachmentMetaReady: (attachmentId) => {
      notifyAttachmentMetaReady(attachmentId);
    },
  });
  engineRef = engine;

  const unsubscribeEngine = engine.subscribe(emitSnapshot);
  const removeListeners = attachWindowLifecycle(engine);

  const flushAndCloseForUpdate = async (): Promise<void> => {
    if (started) {
      await engine.stop();
    } else {
      await engine.flushLocalDraftsNow();
      await leaderElector.release();
    }
    await closeStores();
    disposeSearch();
  };

  const disposeInternal = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    activeWebSyncRuntimes.delete(runtimeRegistration);
    removeListeners();
    unsubscribeEngine();
    await flushAndCloseForUpdate();
    runtimeListeners.clear();
  };

  const runtimeRegistration = {
    namespace,
    embed: options.embed,
    purgeAndDispose: async (): Promise<void> => {
      if (!disposed) {
        disposed = true;
        removeListeners();
        unsubscribeEngine();
        if (started) {
          await engine.stop();
        } else {
          await leaderElector.release();
        }
        runtimeListeners.clear();
      }
      await Promise.all([
        replicaStore.clearAll().catch(() => undefined),
        outboxStore.clearAll().catch(() => undefined),
        searchIndex.clear().catch(() => undefined),
      ]);
      await closeStores().catch(() => undefined);
      disposeSearch();
      if (!options.embed) {
        await purgeSwAttachmentCache(namespace);
      }
    },
  };
  if (!options.embed) {
    activeWebSyncRuntimes.add(runtimeRegistration);
  }

  return {
    namespace,
    embed: options.embed,
    engine,
    replicaStore,
    outboxStore,
    searchIndex,
    get domainMigrationCandidate() {
      return domainMigration;
    },
    async start(): Promise<void> {
      if (disposed || started) return;
      started = true;
      if (!options.embed) {
        postSwNamespace(namespace);
        await reopenStores();
        await mirrorNativeMobileBridgeReplica(replicaStore, searchIndex);
      }
      await engine.start();
      if (!options.embed) {
        await hydrateInitialSearchIndex(replicaStore, searchIndex);
        persistentStorage = await getPersistentStorageStatus();
      }
      emitSnapshot();
    },
    dispose: disposeInternal,
    mirrorFromNativeBridge: () =>
      options.embed
        ? Promise.resolve(0)
        : mirrorNativeMobileBridgeReplica(replicaStore, searchIndex),
    getSnapshot,
    subscribe(listener): () => void {
      runtimeListeners.add(listener);
      return () => runtimeListeners.delete(listener);
    },
    clearAuthAction(): void {
      if (authAction === null) return;
      authAction = null;
      emitSnapshot();
    },
    async resumeAfterRelogin(): Promise<void> {
      if (engine.getState().phase !== "revoked") authAction = null;
      await engine.resumeAfterRelogin();
      emitSnapshot();
    },
    async migrateFromPreviousNamespace(): Promise<OutboxMigrationResult> {
      const candidate = domainMigration;
      if (!candidate) return { movedMutations: 0, movedDeadLetters: 0, movedBlobs: 0 };
      if (!candidate.needsOutboxTransfer || !registry) {
        domainMigration = null;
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
        domainMigration = null;
        emitSnapshot();
        return result;
      } finally {
        await sourceOutbox.close();
      }
    },
    flushAndCloseForUpdate,
    exportEscapeBundle: () => engine.exportEscapeBundle(),
    async exportEscapeZip(exportOpts?: ExportEscapeOptions): Promise<Uint8Array> {
      const bytes = buildEscapeZipBytes(await engine.exportEscapeBundle());
      if (exportOpts?.download !== false) {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        triggerBrowserDownload(bytes, exportOpts?.filename ?? `inkade-offline-escape-${stamp}.zip`, "application/zip");
      }
      return bytes;
    },
    async exportEscapeMarkdown(exportOpts?: ExportEscapeOptions): Promise<string> {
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
    },
    detectSafariItpRisk: () => detectSafariItpRisk(),
    getPersistentStorageStatus,
    async requestPersistentStorage(): Promise<PersistentStorageStatus> {
      const status = await requestEnginePersistentStorage();
      persistentStorage = status;
      emitSnapshot();
      return status;
    },
  };
}
