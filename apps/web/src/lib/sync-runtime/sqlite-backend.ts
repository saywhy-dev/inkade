import { asDocumentId, asSpaceId, isPlainRecord } from "@inkade/core";
import type {
  ExternalBlobStorage,
  LocalOutboxStore,
  SqliteExecutor,
  SyncSearchDocInput,
  SyncSearchHit,
  SyncSearchIndex,
  SyncSearchQueryOptions,
} from "@inkade/sync-engine";
import {
  BrowserSqliteExecutor,
  collectSqliteDiagnostics,
  createBrowserExternalBlobStorage,
  destroyBrowserNamespaceStorage,
  type BrowserSqliteDiagnosticsSnapshot,
  type BrowserSqliteDriverInfo,
  type BrowserSqliteOpenOptions,
  type BrowserVfsKind,
  type WorkerRpcPortLike,
} from "@inkade/sync-engine/browser";
import { SqliteOutboxStore } from "@inkade/sync-engine/sqlite-adapter";
import type {
  CreateWebSyncRuntimeOptions,
  WebSyncRuntimeDiagnostics,
} from "./types.ts";

export interface WebSqliteBackendHandle {
  readonly executor: SqliteExecutor;
  readonly externalBlobStorage: ExternalBlobStorage;
  readonly isWorkerBacked: boolean;
  open(): Promise<BrowserSqliteDriverInfo | null>;
  reopen(): Promise<BrowserSqliteDriverInfo | null>;
  suspendForPageHide(): Promise<void>;
  inspectDiagnostics(sessionGeneration: number): Promise<WebSyncRuntimeDiagnostics>;
  destroyPhysically(sessionGeneration: number): Promise<void>;
  closeAndDispose(): Promise<void>;
}

export interface TemporaryOutboxHandle {
  readonly outboxStore: LocalOutboxStore;
  close(): Promise<void>;
}

export function canUseWebSqliteBackend(options?: CreateWebSyncRuntimeOptions): boolean {
  if (options?.sqliteExecutor || options?.workerPortFactory) {
    return true;
  }
  return typeof window !== "undefined" && typeof window.Worker === "function";
}

export function spawnSyncSqliteWorkerPort(
  namespace: string,
  workerNamePrefix = "inkade-sqlite",
): {
  readonly port: WorkerRpcPortLike;
  readonly terminate: () => void;
} {
  const worker = new Worker(new URL("../sync-sqlite.worker.ts", import.meta.url), {
    type: "module",
    name: `${workerNamePrefix}-${namespace}`,
  });
  const port: WorkerRpcPortLike = {
    onmessage: null,
    postMessage: (message) => worker.postMessage(message),
    close: () => worker.terminate(),
  };
  worker.onmessage = (event) => {
    port.onmessage?.({ data: event.data });
  };
  return {
    port,
    terminate: () => worker.terminate(),
  };
}

function createDynamicExternalBlobStorage(
  getVfsKind: () => BrowserVfsKind,
  explicitStorage?: ExternalBlobStorage,
): ExternalBlobStorage {
  if (explicitStorage) {
    return explicitStorage;
  }
  let opfsDelegate: ExternalBlobStorage | null = null;
  let idbDelegate: ExternalBlobStorage | null = null;

  const getWriteDelegate = (): ExternalBlobStorage => {
    const mode = getVfsKind() === "idb" ? "idb" : "opfs";
    if (mode === "idb") {
      idbDelegate ??= createBrowserExternalBlobStorage({ mode: "idb" });
      return idbDelegate;
    }
    opfsDelegate ??= createBrowserExternalBlobStorage({ mode: "opfs" });
    return opfsDelegate;
  };

  return {
    put: (namespace, attachmentId, bytes) => getWriteDelegate().put(namespace, attachmentId, bytes),
    get: (ref) => getWriteDelegate().get(ref),
    delete: (ref) => getWriteDelegate().delete(ref),
    clearNamespace: (namespace) => getWriteDelegate().clearNamespace(namespace),
  };
}

export async function resolveMainThreadVfsFallback(
  preferredVfs: BrowserSqliteOpenOptions["preferredVfs"] | undefined,
): Promise<{
  readonly preferredVfs: BrowserSqliteOpenOptions["preferredVfs"];
  readonly fallbackReason?: string | undefined;
}> {
  if (preferredVfs && preferredVfs !== "auto") {
    return { preferredVfs };
  }
  if (
    typeof navigator === "undefined" ||
    typeof navigator.storage?.getDirectory !== "function"
  ) {
    return { preferredVfs: preferredVfs ?? "auto" };
  }
  try {
    await navigator.storage.getDirectory();
    return { preferredVfs: preferredVfs ?? "auto" };
  } catch (error) {
    // intentional-fallback: private-mode or iframe OPFS SecurityError/NotAllowedError on main thread forces worker IDB VFS.
    const errName =
      error && typeof error === "object" && "name" in error && typeof error.name === "string"
        ? error.name
        : "";
    if (errName === "SecurityError" || errName === "NotAllowedError") {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        preferredVfs: "idb",
        fallbackReason: `Main-thread OPFS unavailable (${errName}): ${msg}`,
      };
    }
    return { preferredVfs: preferredVfs ?? "auto" };
  }
}

export function createWebSqliteBackendHandle(args: {
  readonly namespace: string;
  readonly writerGeneration: number;
  readonly options: CreateWebSyncRuntimeOptions;
}): WebSqliteBackendHandle {
  const { namespace, writerGeneration, options } = args;
  const openConfig: BrowserSqliteOpenOptions = {
    namespace,
    sessionGeneration: writerGeneration,
    journalMode: "DELETE",
    cacheSizeKiB: 8000,
    ...(options.sqliteOpenOptions ?? {}),
  };

  let activeVfsKind: BrowserVfsKind = openConfig.preferredVfs === "idb" ? "idb" : "opfs";
  let workerExecutor: BrowserSqliteExecutor | null = null;
  let directExecutor: SqliteExecutor | null = options.sqliteExecutor ?? null;
  let driverInfo: BrowserSqliteDriverInfo | null = directExecutor
    ? {
        namespace,
        sessionGeneration: writerGeneration,
        vfsKind: "opfs",
        wasmKind: "sync",
        journalMode: "MEMORY",
        pragmas: {
          journalMode: "MEMORY",
          cacheSize: -8000,
          tempStore: 2,
          foreignKeys: 1,
          synchronous: 1,
          autoVacuum: 2,
        },
        fallbackReason: null,
        sqliteVersion: "sqlite-injected",
        sqliteFilename: ":memory:",
      }
    : null;
  let inFlightOpen: Promise<BrowserSqliteDriverInfo | null> | null = null;
  let suspended = false;
  let disposed = false;
  let destroying = false;

  const resetBrokenWorker = (): void => {
    const broken = workerExecutor;
    workerExecutor = null;
    driverInfo = null;
    suspended = false;
    if (broken) {
      try {
        broken.dispose();
      } catch (disposeErr) {
        console.warn("[sync-runtime] failed disposing timed-out SQLite worker", disposeErr);
      }
    }
  };

  const ensureOpen = async (): Promise<BrowserSqliteDriverInfo | null> => {
    if (disposed) {
      throw new Error("SQLite backend handle has been disposed");
    }
    if (directExecutor) {
      return driverInfo;
    }
    if (workerExecutor && !suspended && driverInfo) {
      return driverInfo;
    }
    if (inFlightOpen) {
      return inFlightOpen;
    }
    inFlightOpen = (async () => {
      if (workerExecutor && !suspended && !driverInfo) {
        resetBrokenWorker();
      }
      if (!workerExecutor) {
        const resolvedVfs = await resolveMainThreadVfsFallback(openConfig.preferredVfs);
        const effectiveOpenConfig: BrowserSqliteOpenOptions = {
          ...openConfig,
          ...resolvedVfs,
        };
        if (effectiveOpenConfig.preferredVfs === "idb") {
          activeVfsKind = "idb";
        }
        let terminateWorker: (() => void) | undefined;
        let port: WorkerRpcPortLike;
        if (options.workerPortFactory) {
          port = options.workerPortFactory();
        } else {
          const spawned = spawnSyncSqliteWorkerPort(namespace);
          port = spawned.port;
          terminateWorker = spawned.terminate;
        }
        workerExecutor = new BrowserSqliteExecutor({
          port,
          openOptions: effectiveOpenConfig,
          onDispose: terminateWorker,
        });
        try {
          const info = await workerExecutor.open();
          driverInfo = info;
          activeVfsKind = info.vfsKind;
          suspended = false;
          return info;
        } catch (openErr) {
          // A timed-out or failed worker open must never poison ensureOpen: terminate the worker
          // and clear all cached open state so the next query/retry spawns a fresh worker.
          resetBrokenWorker();
          throw openErr;
        }
      }
      if (suspended) {
        const target = workerExecutor;
        try {
          const info = await target.reopen();
          driverInfo = info;
          activeVfsKind = info.vfsKind;
          suspended = false;
          return info;
        } catch (reopenErr) {
          resetBrokenWorker();
          throw reopenErr;
        }
      }
      return driverInfo;
    })();
    try {
      return await inFlightOpen;
    } finally {
      inFlightOpen = null;
    }
  };

  const getExecutorForQuery = async (): Promise<SqliteExecutor> => {
    await ensureOpen();
    if (directExecutor) return directExecutor;
    if (!workerExecutor) {
      throw new Error("SQLite worker executor failed to initialize");
    }
    return workerExecutor;
  };

  const lazyExecutor: SqliteExecutor = {
    exec: async (sql) => {
      const target = await getExecutorForQuery();
      await target.exec(sql);
    },
    run: async (sql, params) => {
      const target = await getExecutorForQuery();
      return target.run(sql, params);
    },
    get: async <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const target = await getExecutorForQuery();
      return target.get<T>(sql, params);
    },
    all: async <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const target = await getExecutorForQuery();
      return target.all<T>(sql, params);
    },
    transaction: async <T>(fn: (tx: SqliteExecutor) => Promise<T> | T) => {
      const target = await getExecutorForQuery();
      if (!target.transaction) {
        return fn(target);
      }
      return target.transaction(fn);
    },
  };

  return {
    executor: lazyExecutor,
    externalBlobStorage: createDynamicExternalBlobStorage(
      () => activeVfsKind,
      options.externalBlobStorage,
    ),
    isWorkerBacked: !options.sqliteExecutor,
    open: () => ensureOpen(),
    reopen: async () => {
      if (disposed) return null;
      if (directExecutor) return driverInfo;
      if (!workerExecutor) return ensureOpen();
      const info = await workerExecutor.reopen();
      driverInfo = info;
      activeVfsKind = info.vfsKind;
      suspended = false;
      return info;
    },
    suspendForPageHide: async () => {
      if (!workerExecutor || suspended || disposed) return;
      await workerExecutor.close();
      suspended = true;
    },
    inspectDiagnostics: async (sessionGeneration: number): Promise<WebSyncRuntimeDiagnostics> => {
      if (disposed || destroying) {
        return {
          namespace,
          sessionGeneration,
          storageBackend: directExecutor ? "sqlite-in-memory" : "sqlite-worker",
          sqlite: null,
        };
      }
      await ensureOpen();
      if (disposed || destroying) {
        return {
          namespace,
          sessionGeneration,
          storageBackend: directExecutor ? "sqlite-in-memory" : "sqlite-worker",
          sqlite: null,
        };
      }
      if (workerExecutor) {
        try {
          const snapshot = await workerExecutor.inspectDiagnostics();
          return {
            namespace,
            sessionGeneration,
            storageBackend: "sqlite-worker",
            sqlite: snapshot,
          };
        } catch (err) {
          if (disposed || destroying) {
            return {
              namespace,
              sessionGeneration,
              storageBackend: "sqlite-worker",
              sqlite: null,
            };
          }
          throw err;
        }
      }
      if (directExecutor && driverInfo) {
        const snapshot: BrowserSqliteDiagnosticsSnapshot = await collectSqliteDiagnostics(
          directExecutor,
          { ...driverInfo, sessionGeneration },
        );
        return {
          namespace,
          sessionGeneration,
          storageBackend: "sqlite-in-memory",
          sqlite: snapshot,
        };
      }
      return {
        namespace,
        sessionGeneration,
        storageBackend: "memory",
        sqlite: null,
      };
    },
    destroyPhysically: async (sessionGeneration: number): Promise<void> => {
      if (workerExecutor) {
        destroying = true;
        try {
          const result = await workerExecutor.destroyNamespace(sessionGeneration);
          if (!result.ok) {
            throw new Error(
              result.errors.length > 0
                ? result.errors.join("; ")
                : `Failed destroying SQLite namespace "${namespace}"`,
            );
          }
        } finally {
          destroying = false;
          workerExecutor.dispose();
          workerExecutor = null;
          disposed = true;
        }
        return;
      }
      directExecutor = null;
      disposed = true;
      const result = await destroyBrowserNamespaceStorage(namespace, sessionGeneration);
      if (!result.ok) {
        throw new Error(
          result.errors.length > 0
            ? result.errors.join("; ")
            : `Failed destroying browser storage for namespace "${namespace}"`,
        );
      }
    },
    closeAndDispose: async (): Promise<void> => {
      if (disposed) return;
      disposed = true;
      if (workerExecutor) {
        try {
          if (!suspended) {
            await workerExecutor.close();
          }
        } catch (err) {
          console.warn("[sync-runtime] failed closing SQLite worker cleanly during dispose", err);
        } finally {
          workerExecutor.dispose();
          workerExecutor = null;
        }
      }
      directExecutor = null;
    },
  };
}

export async function openTemporaryWebSqliteOutbox(
  namespace: string,
  options?: Pick<CreateWebSyncRuntimeOptions, "outboxFactory" | "sqliteExecutor" | "workerPortFactory" | "sqliteOpenOptions" | "externalBlobStorage">,
): Promise<TemporaryOutboxHandle | null> {
  if (options?.outboxFactory) {
    const outbox = options.outboxFactory(namespace);
    return {
      outboxStore: outbox,
      close: () => outbox.close(),
    };
  }
  if (options?.sqliteExecutor) {
    const outbox = new SqliteOutboxStore(options.sqliteExecutor, namespace, {
      externalBlobStorage: options.externalBlobStorage,
    });
    return {
      outboxStore: outbox,
      close: () => outbox.close(),
    };
  }
  const hasWorkerSupport =
    options?.workerPortFactory !== undefined ||
    (typeof window !== "undefined" && typeof window.Worker === "function");
  if (!hasWorkerSupport) {
    return null;
  }
  let terminateWorker: (() => void) | undefined;
  let port: WorkerRpcPortLike;
  if (options?.workerPortFactory) {
    port = options.workerPortFactory();
  } else {
    const spawned = spawnSyncSqliteWorkerPort(namespace);
    port = spawned.port;
    terminateWorker = spawned.terminate;
  }
  const resolvedVfs = await resolveMainThreadVfsFallback(options?.sqliteOpenOptions?.preferredVfs);
  const exec = new BrowserSqliteExecutor({
    port,
    openOptions: {
      namespace,
      ...(options?.sqliteOpenOptions ?? {}),
      ...resolvedVfs,
    },
    onDispose: terminateWorker,
  });
  try {
    const info = await exec.open();
    const externalBlobStorage =
      options?.externalBlobStorage ??
      createBrowserExternalBlobStorage({ mode: info.vfsKind === "idb" ? "idb" : "opfs" });
    const outbox = new SqliteOutboxStore(exec, namespace, { externalBlobStorage });
    return {
      outboxStore: outbox,
      close: async () => {
        try {
          await outbox.close();
          await exec.close();
        } catch (err) {
          console.warn("[sync-runtime] failed closing temporary SQLite outbox", err);
        } finally {
          exec.dispose();
        }
      },
    };
  } catch (err) {
    exec.dispose();
    throw err;
  }
}

/**
 * Lightweight in-memory `SyncSearchIndex` used only when running inside `?embed=1` or headless
 * non-SQLite unit tests without Worker support; full persistent search uses `SqliteFtsSearchIndex`.
 */
export function createInMemoryFallbackSearchIndex(): SyncSearchIndex {
  const docs = new Map<string, SyncSearchDocInput>();
  const tokenize = (text: string): string[] =>
    text
      .toLowerCase()
      .split(/\s+/)
      .map((part) => part.trim())
      .filter(Boolean);

  return {
    upsertDocuments(items) {
      for (const item of items) docs.set(item.id, item);
      return Promise.resolve();
    },
    removeDocuments(docIds) {
      for (const docId of docIds) docs.delete(docId);
      return Promise.resolve();
    },
    replaceAll(items) {
      docs.clear();
      for (const item of items) docs.set(item.id, item);
      return Promise.resolve();
    },
    search(query: string, opts?: SyncSearchQueryOptions): Promise<SyncSearchHit[]> {
      if (opts?.signal?.aborted) {
        return Promise.reject(new DOMException("Search aborted", "AbortError"));
      }
      const terms = tokenize(query);
      if (terms.length === 0) return Promise.resolve([]);
      const allowedSpaces = opts?.spaceIds ? new Set(opts.spaceIds) : null;
      const limit = opts?.limit ?? 20;
      const hits: SyncSearchHit[] = [];
      for (const doc of docs.values()) {
        if (allowedSpaces && !allowedSpaces.has(doc.spaceId)) continue;
        const haystack = `${doc.title}\n${doc.tags.join(" ")}\n${doc.contentText}`.toLowerCase();
        if (terms.every((t) => haystack.includes(t))) {
          hits.push({
            id: asDocumentId(doc.id),
            spaceId: asSpaceId(doc.spaceId),
            updatedAt: doc.updatedAt,
            score: doc.title.toLowerCase().includes(terms[0] ?? "") ? 2 : 1,
            terms,
          });
        }
      }
      hits.sort((a, b) => b.score - a.score || (b.updatedAt > a.updatedAt ? 1 : -1));
      return Promise.resolve(hits.slice(0, Math.max(0, limit)));
    },
    exportChunks() {
      return Promise.resolve([JSON.stringify([...docs.values()])]);
    },
    importChunks(chunks) {
      docs.clear();
      for (const chunk of chunks) {
        const parsed: unknown = JSON.parse(chunk);
        if (!Array.isArray(parsed)) continue;
        for (const item of parsed) {
          if (
            isPlainRecord(item) &&
            typeof item["id"] === "string" &&
            typeof item["spaceId"] === "string"
          ) {
            docs.set(item["id"], {
              id: asDocumentId(item["id"]),
              spaceId: asSpaceId(item["spaceId"]),
              title: typeof item["title"] === "string" ? item["title"] : "",
              contentText: typeof item["contentText"] === "string" ? item["contentText"] : "",
              tags: Array.isArray(item["tags"])
                ? item["tags"].filter((t): t is string => typeof t === "string")
                : [],
              updatedAt:
                typeof item["updatedAt"] === "string" ? item["updatedAt"] : new Date().toISOString(),
            });
          }
        }
      }
      return Promise.resolve();
    },
    getStats() {
      let estimatedBytes = 0;
      for (const doc of docs.values()) {
        estimatedBytes += doc.title.length + doc.contentText.length;
      }
      return Promise.resolve({ docCount: docs.size, estimatedBytes });
    },
    clear() {
      docs.clear();
      return Promise.resolve();
    },
  };
}
