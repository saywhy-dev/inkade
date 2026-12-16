import { expect, type Page } from "@playwright/test";

export interface OutboxMutationDiagnosticSummary {
  readonly mutationId: string;
  readonly entityId: string;
  readonly entityType: string;
  readonly opKind: string;
  readonly partitionKey: string;
  readonly clientSeq: number;
  readonly status: string;
  readonly updatedAt: string;
  readonly byteSize: number;
  readonly attachmentIds: readonly string[];
  readonly referencedIds: readonly string[];
}

export interface PendingBlobDiagnosticSummary {
  readonly attachmentId: string;
  readonly documentId: string | null;
  readonly status: string;
  readonly byteSize: number;
  readonly blobStorageRef: string | null;
  readonly orphanedAt: string | null;
}

export interface RpcDedupDiagnosticSummary {
  readonly requestId: string;
  readonly sessionGeneration: number;
  readonly createdAt: number;
}

export interface BrowserSqliteDiagnosticsSnapshot {
  readonly namespace: string;
  readonly vfsKind: "opfs" | "idb" | "memory";
  readonly wasmKind: "sync" | "async" | "custom";
  readonly journalMode: string;
  readonly fallbackReason: string | null;
  readonly pragmas: {
    readonly foreignKeys: number;
    readonly autoVacuum: number;
    readonly cacheSize: number;
    readonly tempStore: number;
    readonly journalMode: string;
    readonly synchronous: number;
  };
  readonly pageStats: {
    readonly pageSize: number;
    readonly pageCount: number;
    readonly freelistCount: number;
  };
  readonly counts: {
    readonly outboxMutations: number;
    readonly deadLetters: number;
    readonly pendingBlobs: number;
    readonly externalBlobs: number;
    readonly entities: number;
    readonly rpcDedup: number;
  };
  readonly outboxMutations: readonly OutboxMutationDiagnosticSummary[];
  readonly pendingBlobs: readonly PendingBlobDiagnosticSummary[];
  readonly rpcDedup: readonly RpcDedupDiagnosticSummary[];
  readonly syncMeta: {
    readonly syncEpoch: string | null;
    readonly lastSeq: number;
    readonly bootstrapComplete: boolean;
    readonly bootstrapPhase: string;
    readonly protocolVersion: number | null;
    readonly workspaceSchemaVersion: number | null;
  } | null;
  readonly sqliteFilename: string;
}

export interface RuntimeDiagEntry {
  readonly namespace: string;
  readonly sessionGeneration: number;
  readonly storageBackend: "sqlite-worker" | "sqlite-in-memory" | "custom" | "memory";
  readonly sqlite: BrowserSqliteDiagnosticsSnapshot | null;
}

export interface InspectedSyncSqliteState {
  readonly activeNamespaces: readonly string[];
  readonly entries: readonly RuntimeDiagEntry[];
  readonly replicaEntityCount: number;
  readonly outboxMutationCount: number;
  readonly deadLetterCount: number;
  readonly pendingBlobCount: number;
  readonly externalBlobCount: number;
  readonly rpcDedupCount: number;
  readonly outboxMutations: readonly OutboxMutationDiagnosticSummary[];
  readonly pendingBlobs: readonly PendingBlobDiagnosticSummary[];
  readonly rpcDedup: readonly RpcDedupDiagnosticSummary[];
  readonly replicaMeta: readonly NonNullable<BrowserSqliteDiagnosticsSnapshot["syncMeta"]>[];
}

export interface PhysicalBrowserStorageState {
  readonly opfsAvailable: boolean;
  readonly opfsError: string | null;
  readonly opfsRootEntries: readonly string[];
  readonly opfsBlobFiles: readonly { readonly path: string; readonly size: number }[];
  readonly idbNames: readonly string[];
  readonly cacheNames: readonly string[];
}

export const EMPTY_SYNC_SQLITE_STATE: InspectedSyncSqliteState = {
  activeNamespaces: [],
  entries: [],
  replicaEntityCount: 0,
  outboxMutationCount: 0,
  deadLetterCount: 0,
  pendingBlobCount: 0,
  externalBlobCount: 0,
  rpcDedupCount: 0,
  outboxMutations: [],
  pendingBlobs: [],
  rpcDedup: [],
  replicaMeta: [],
};

/**
 * Ensures the Service Worker controls the page so offline navigation/downloads work reliably.
 */
export async function waitForSwControl(page: Page): Promise<void> {
  const hasController = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return false;
    await navigator.serviceWorker.ready;
    return Boolean(navigator.serviceWorker.controller);
  });
  if (hasController) return;
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    if ("serviceWorker" in navigator) {
      await navigator.serviceWorker.ready;
    }
  });
}

/**
 * Reads the frozen read-only `window.__INKADE_SYNC_DIAGNOSTICS__` snapshot from the page.
 * Returns `EMPTY_SYNC_SQLITE_STATE` when no runtime is mounted (for example after logout/wipe).
 */
export async function inspectSyncSqlite(page: Page): Promise<InspectedSyncSqliteState> {
  return page.evaluate(async (): Promise<InspectedSyncSqliteState> => {
    const win = window as unknown as {
      __INKADE_SYNC_DIAGNOSTICS__?: {
        inspectAll(): Promise<readonly RuntimeDiagEntry[]>;
        getActiveNamespaces(): readonly string[];
      };
    };
    const handle = win.__INKADE_SYNC_DIAGNOSTICS__;
    if (!handle) {
      return {
        activeNamespaces: [],
        entries: [],
        replicaEntityCount: 0,
        outboxMutationCount: 0,
        deadLetterCount: 0,
        pendingBlobCount: 0,
        externalBlobCount: 0,
        rpcDedupCount: 0,
        outboxMutations: [],
        pendingBlobs: [],
        rpcDedup: [],
        replicaMeta: [],
      };
    }

    const activeNamespaces = handle.getActiveNamespaces();
    const entries = await handle.inspectAll();
    const outboxMutations: OutboxMutationDiagnosticSummary[] = [];
    const pendingBlobs: PendingBlobDiagnosticSummary[] = [];
    const rpcDedup: RpcDedupDiagnosticSummary[] = [];
    const replicaMeta: NonNullable<BrowserSqliteDiagnosticsSnapshot["syncMeta"]>[] = [];
    let replicaEntityCount = 0;
    let outboxMutationCount = 0;
    let deadLetterCount = 0;
    let pendingBlobCount = 0;
    let externalBlobCount = 0;
    let rpcDedupCount = 0;

    for (const entry of entries) {
      if (!entry.sqlite) continue;
      replicaEntityCount += entry.sqlite.counts.entities;
      outboxMutationCount += entry.sqlite.counts.outboxMutations;
      deadLetterCount += entry.sqlite.counts.deadLetters;
      pendingBlobCount += entry.sqlite.counts.pendingBlobs;
      externalBlobCount += entry.sqlite.counts.externalBlobs;
      rpcDedupCount += entry.sqlite.counts.rpcDedup;
      outboxMutations.push(...entry.sqlite.outboxMutations);
      pendingBlobs.push(...entry.sqlite.pendingBlobs);
      rpcDedup.push(...entry.sqlite.rpcDedup);
      if (entry.sqlite.syncMeta) {
        replicaMeta.push(entry.sqlite.syncMeta);
      }
    }

    return {
      activeNamespaces,
      entries,
      replicaEntityCount,
      outboxMutationCount,
      deadLetterCount,
      pendingBlobCount,
      externalBlobCount,
      rpcDedupCount,
      outboxMutations,
      pendingBlobs,
      rpcDedup,
      replicaMeta,
    };
  });
}

/**
 * Inspects real Chromium OPFS files, IndexedDB databases, and CacheStorage buckets.
 */
export async function inspectPhysicalBrowserStorage(
  page: Page,
): Promise<PhysicalBrowserStorageState> {
  return page.evaluate(async (): Promise<PhysicalBrowserStorageState> => {
    let opfsAvailable = false;
    let opfsError: string | null = null;
    const opfsRootEntries: string[] = [];
    const opfsBlobFiles: Array<{ path: string; size: number }> = [];

    if (typeof navigator.storage?.getDirectory === "function") {
      try {
        const root = await navigator.storage.getDirectory();
        opfsAvailable = true;
        const dirWithValues = root as FileSystemDirectoryHandle & {
          values(): AsyncIterable<FileSystemHandle>;
        };
        for await (const entry of dirWithValues.values()) {
          opfsRootEntries.push(entry.name);
          if (entry.kind === "directory" && entry.name === "inkade-blobs") {
            const blobsRoot = entry as FileSystemDirectoryHandle & {
              values(): AsyncIterable<FileSystemHandle>;
            };
            for await (const nsDir of blobsRoot.values()) {
              if (nsDir.kind !== "directory") continue;
              const nsHandle = nsDir as FileSystemDirectoryHandle & {
                values(): AsyncIterable<FileSystemHandle>;
              };
              for await (const fileHandle of nsHandle.values()) {
                if (fileHandle.kind !== "file") continue;
                const file = await (fileHandle as FileSystemFileHandle).getFile();
                opfsBlobFiles.push({
                  path: `inkade-blobs/${nsDir.name}/${fileHandle.name}`,
                  size: file.size,
                });
              }
            }
          }
        }
      } catch (err) {
        opfsError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      }
    }

    const idbDatabases =
      typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
    const idbNames = idbDatabases
      .map((item) => item.name)
      .filter((name): name is string => typeof name === "string" && name.length > 0)
      .sort();

    const cacheNames =
      typeof caches !== "undefined" && typeof caches.keys === "function"
        ? [...(await caches.keys())].sort()
        : [];

    return {
      opfsAvailable,
      opfsError,
      opfsRootEntries: [...opfsRootEntries].sort(),
      opfsBlobFiles: opfsBlobFiles.sort((a, b) => a.path.localeCompare(b.path)),
      idbNames,
      cacheNames,
    };
  });
}

/**
 * Waits for `sync-status-pill` AND SQLite worker bootstrap completion via read-only diagnostics.
 */
export async function waitForReplicaReady(page: Page): Promise<void> {
  await expect(page.getByTestId("sync-status-pill").first()).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      async () => {
        const snap = await inspectSyncSqlite(page);
        return snap.replicaMeta.some((meta) => meta.bootstrapComplete);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
}
