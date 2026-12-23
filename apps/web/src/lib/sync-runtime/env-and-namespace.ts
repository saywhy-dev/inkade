import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  isPlainRecord,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  markdownToPlainText,
} from "@inkade/core";
import { DOCUMENT_VISIBILITIES } from "@inkade/core/pure";
import type { InkadeClient } from "@inkade/sdk";
import {
  computeSyncNamespace,
  detectDomainMigration,
  MemoryOutboxStore,
  MemoryReplicaStore,
  type LiveNamespaceIdentity,
  type LocalOutboxStore,
  type LocalReplicaStore,
  type SyncEngine,
  type SyncNamespaceMeta,
  type SyncSearchDocInput,
  type SyncSearchIndex,
} from "@inkade/sync-engine";
import {
  resolveSyncNamespace,
  SyncNamespaceRegistry,
  type BrowserTabRpcHostOptions,
  type KeyValueStorageLike,
  type PersistentStorageStatus,
} from "@inkade/sync-engine/browser";
import {
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
} from "@inkade/sync-engine/sqlite-adapter";
import { readStorageRaw, removeStorageKey, writeStorageString } from "../storage.ts";
import {
  canUseWebSqliteBackend,
  createInMemoryFallbackSearchIndex,
  createWebSqliteBackendHandle,
  type WebSqliteBackendHandle,
} from "./sqlite-backend.ts";
import type {
  CreateWebSyncRuntimeOptions,
  DomainMigrationCandidate,
  SafariItpDetectEnv,
  WebSyncRuntimeDiagnostics,
} from "./types.ts";
import { resolveMigratedTargetNamespaceIfActive } from "./web-storage-migration-guard.ts";
import { deriveWebSyncNamespaceCandidates } from "./web-storage-migration-ops.ts";

export function createWebNamespaceStorage(): KeyValueStorageLike & {
  readonly length?: number;
  key?(index: number): string | null;
} {
  const getBacking = (): Storage | undefined =>
    typeof window !== "undefined" ? window.localStorage : undefined;
  return {
    get length() {
      return getBacking()?.length ?? 0;
    },
    key: (index) => getBacking()?.key(index) ?? null,
    getItem: (key) => readStorageRaw(getBacking(), key),
    setItem: (key, value) => {
      writeStorageString(getBacking(), key, value);
    },
    removeItem: (key) => {
      removeStorageKey(getBacking(), key);
    },
  };
}

export function resolveServerOrigin(
  explicitOrigin: string | undefined,
  client: InkadeClient,
): string {
  const candidate = explicitOrigin?.trim() || client.getConnectionConfig().baseUrl;
  if (candidate && /^https?:\/\//i.test(candidate)) {
    try {
      return new URL(candidate).origin;
    } catch {
      // intentional-fallback: best-effort operation failed; use safe fallback value
      return candidate;
    }
  }
  return typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : "http://localhost";
}

function detectTauriHost(): boolean {
  const host = globalThis as {
    readonly __TAURI__?: unknown;
    readonly __TAURI_INTERNALS__?: unknown;
  };
  return Boolean(host.__TAURI__ || host.__TAURI_INTERNALS__);
}

function isStandaloneDisplayMode(env?: SafariItpDetectEnv): boolean {
  if (env?.navigatorStandalone === true || env?.displayModeStandalone === true) return true;
  if (
    typeof navigator !== "undefined" &&
    (navigator as { readonly standalone?: boolean }).standalone === true
  ) {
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

export function createRuntimeStorageBundle(args: {
  readonly options: CreateWebSyncRuntimeOptions;
  readonly namespace: string;
  readonly writerGeneration: number;
}): {
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly searchIndex: SyncSearchIndex;
  readonly sqliteHandle: WebSqliteBackendHandle | null;
  readonly tabRpcReplicaStore: BrowserTabRpcHostOptions["replicaStore"] | null;
  readonly storageBackend: "sqlite-worker" | "sqlite-in-memory" | "custom" | "memory";
  readonly disposeSearch: () => void;
} {
  const { options, namespace, writerGeneration } = args;
  if (options.embed) {
    const searchIndex = options.searchIndex ?? createInMemoryFallbackSearchIndex();
    return {
      replicaStore: new MemoryReplicaStore(namespace),
      outboxStore: new MemoryOutboxStore(namespace),
      searchIndex,
      sqliteHandle: null,
      tabRpcReplicaStore: null,
      storageBackend: "memory",
      disposeSearch: () => {
        if (!options.searchIndex) void searchIndex.clear();
      },
    };
  }
  if (options.storeFactory) {
    const custom = options.storeFactory(namespace);
    const searchIndex = options.searchIndex ?? createInMemoryFallbackSearchIndex();
    return {
      replicaStore: custom.replicaStore,
      outboxStore: custom.outboxStore,
      searchIndex,
      sqliteHandle: null,
      tabRpcReplicaStore: null,
      storageBackend: "custom",
      disposeSearch: () => {
        if (!options.searchIndex) void searchIndex.clear();
      },
    };
  }
  if (canUseWebSqliteBackend(options)) {
    const sqliteHandle = createWebSqliteBackendHandle({ namespace, writerGeneration, options });
    const searchIndex = options.searchIndex ?? new SqliteFtsSearchIndex(sqliteHandle.executor);
    const sqlReplicaStore = new SqliteReplicaStore(sqliteHandle.executor, namespace);
    return {
      replicaStore: sqlReplicaStore,
      outboxStore: new SqliteOutboxStore(sqliteHandle.executor, namespace, {
        externalBlobStorage: sqliteHandle.externalBlobStorage,
      }),
      searchIndex,
      sqliteHandle,
      tabRpcReplicaStore: sqlReplicaStore,
      storageBackend: sqliteHandle.isWorkerBacked ? "sqlite-worker" : "sqlite-in-memory",
      disposeSearch: () => {
        if (!options.searchIndex && !(searchIndex instanceof SqliteFtsSearchIndex)) {
          void searchIndex.clear();
        }
      },
    };
  }
  const searchIndex = options.searchIndex ?? createInMemoryFallbackSearchIndex();
  return {
    replicaStore: new MemoryReplicaStore(namespace),
    outboxStore: new MemoryOutboxStore(namespace),
    searchIndex,
    sqliteHandle: null,
    tabRpcReplicaStore: null,
    storageBackend: "memory",
    disposeSearch: () => {
      if (!options.searchIndex) void searchIndex.clear();
    },
  };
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

export function resolveRuntimeNamespace(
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
    const targetStorageVersion =
      options.storageMigration?.toStorageVersion ?? LOCAL_SYNC_STORAGE_VERSION;
    const defaultNamespace = resolveSyncNamespace({
      serverInstanceId: options.serverInstanceId ?? null,
      serverOrigin,
      workspaceId: options.workspaceId,
      principalId: options.principalId,
      storageVersion: targetStorageVersion,
    });
    const legacyCandidates = deriveWebSyncNamespaceCandidates(
      {
        serverInstanceId: options.serverInstanceId ?? null,
        serverOrigin,
        workspaceId: options.workspaceId,
        principalId: options.principalId,
      },
      options.storageMigration?.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION,
    );
    const migratedTarget = resolveMigratedTargetNamespaceIfActive(
      legacyCandidates,
      options.storage,
    );
    const namespace = migratedTarget ?? defaultNamespace;
    const migration = findDomainMigrationCandidate(registry, {
      serverOrigin,
      serverInstanceId: options.serverInstanceId ?? null,
      workspaceId: options.workspaceId,
      principalId: options.principalId,
    });
    if (migratedTarget === null) {
      const meta: SyncNamespaceMeta = {
        namespace,
        serverInstanceId: options.serverInstanceId ?? null,
        serverOrigin,
        workspaceId: options.workspaceId,
        principalId: options.principalId,
        updatedAt: new Date().toISOString(),
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      };
      try {
        registry.setActiveNamespace(meta);
      } catch (error) {
        // Blocked/unavailable shared storage must still allow construction so store writes reject fail-closed.
        console.warn("[env-and-namespace] failed persisting active namespace", error);
      }
    }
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

export async function hydrateInitialSearchIndex(
  replicaStore: LocalReplicaStore,
  searchIndex: SyncSearchIndex,
): Promise<void> {
  try {
    if ((await searchIndex.getStats()).docCount > 0) return;
    const docs = replicaStore.queryEntitiesByAst
      ? (
          await replicaStore.queryEntitiesByAst(
            { entityTypes: ["document"], includeSystem: false, includeTrashed: false, limit: 500 },
            {},
          )
        ).items
      : await replicaStore.listEntities<Record<string, unknown>>("document");
    const inputs: SyncSearchDocInput[] = [];
    for (const row of docs) {
      if (!isPlainRecord(row.data)) continue;
      const d = row.data;
      if (typeof d.id !== "string" || typeof d.spaceId !== "string") continue;
      if (
        DOCUMENT_VISIBILITIES.is(d.visibility) &&
        d.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden
      ) {
        continue;
      }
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
  } catch (err) {
    console.warn("[env-and-namespace] search index warm-up skipped", err);
  }
}

export function attachWindowLifecycle(engine: SyncEngine): () => void {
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
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  return () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("pagehide", onPageHide);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };
}

const activeDiagnosticProviders = new Map<
  string,
  () => Promise<WebSyncRuntimeDiagnostics>
>();

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) {
    return value;
  }
  if (!Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

function syncWindowDiagnosticsRegistry(): void {
  if (typeof window === "undefined") return;
  if (activeDiagnosticProviders.size === 0) {
    if (window.__INKADE_SYNC_DIAGNOSTICS__) {
      delete window.__INKADE_SYNC_DIAGNOSTICS__;
    }
    return;
  }
  window.__INKADE_SYNC_DIAGNOSTICS__ = Object.freeze({
    inspect: async (namespace?: string) => {
      const provider = namespace
        ? activeDiagnosticProviders.get(namespace)
        : [...activeDiagnosticProviders.values()][0];
      return provider ? deepFreeze(await provider()) : null;
    },
    inspectAll: async () =>
      deepFreeze(
        await Promise.all([...activeDiagnosticProviders.values()].map((provider) => provider())),
      ),
    getActiveNamespaces: () => Object.freeze([...activeDiagnosticProviders.keys()]),
  });
}

export function registerRuntimeDiagnosticsProvider(
  namespace: string,
  inspect: () => Promise<WebSyncRuntimeDiagnostics>,
): () => void {
  activeDiagnosticProviders.set(namespace, inspect);
  syncWindowDiagnosticsRegistry();
  return () => {
    if (activeDiagnosticProviders.get(namespace) === inspect) {
      activeDiagnosticProviders.delete(namespace);
      syncWindowDiagnosticsRegistry();
    }
  };
}

export function resetRuntimeDiagnosticsProviders(): void {
  activeDiagnosticProviders.clear();
  syncWindowDiagnosticsRegistry();
}
