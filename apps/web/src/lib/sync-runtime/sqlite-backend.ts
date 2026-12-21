import type {
  ExternalBlobStorage,
  LocalOutboxStore,
  LocalReplicaStore,
  SqliteExecutor,
  SyncSearchDocInput,
  SyncSearchIndex,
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
import {
  runInSqliteTransaction,
  SqliteOutboxStore,
  SqliteReplicaStore,
} from "@inkade/sync-engine/sqlite-adapter";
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

export interface TemporaryNamespaceHandle {
  readonly namespace: string;
  readonly outboxStore: LocalOutboxStore;
  readonly replicaStore: LocalReplicaStore;
  readonly executor: SqliteExecutor | null;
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
          const warm = options.consumePrewarmedWorker?.() ?? null;
          if (warm) {
            port = warm.port;
            terminateWorker = warm.terminate;
          } else {
            const spawned = spawnSyncSqliteWorkerPort(namespace);
            port = spawned.port;
            terminateWorker = spawned.terminate;
          }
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
      return runInSqliteTransaction(target, fn);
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

export async function openTemporaryWebSqliteNamespace(
  namespace: string,
  options?: Pick<
    CreateWebSyncRuntimeOptions,
    | "storeFactory"
    | "outboxFactory"
    | "sqliteExecutor"
    | "workerPortFactory"
    | "sqliteOpenOptions"
    | "externalBlobStorage"
  >,
): Promise<TemporaryNamespaceHandle | null> {
  if (options?.storeFactory) {
    const custom = options.storeFactory(namespace);
    return {
      namespace,
      outboxStore: custom.outboxStore,
      replicaStore: custom.replicaStore,
      executor: null,
      close: async () => {
        await Promise.all([custom.outboxStore.close(), custom.replicaStore.close()]);
      },
    };
  }
  if (options?.sqliteExecutor) {
    const outbox = new SqliteOutboxStore(options.sqliteExecutor, namespace, {
      externalBlobStorage: options.externalBlobStorage,
    });
    const replica = new SqliteReplicaStore(options.sqliteExecutor, namespace);
    return {
      namespace,
      outboxStore: outbox,
      replicaStore: replica,
      executor: options.sqliteExecutor,
      close: async () => {
        await Promise.all([outbox.close(), replica.close()]);
      },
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
    const replica = new SqliteReplicaStore(exec, namespace);
    return {
      namespace,
      outboxStore: outbox,
      replicaStore: replica,
      executor: exec,
      close: async () => {
        try {
          await Promise.all([outbox.close(), replica.close()]);
          await exec.close();
        } catch (err) {
          console.warn("[sync-runtime] failed closing temporary SQLite namespace", err);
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
  const handle = await openTemporaryWebSqliteNamespace(namespace, options);
  if (!handle) return null;
  return {
    outboxStore: handle.outboxStore,
    close: () => handle.close(),
  };
}

/**
 * Lightweight in-memory `SyncSearchIndex` used only when running inside `?embed=1` or headless
 * non-SQLite unit tests without Worker support; full persistent search uses `SqliteFtsSearchIndex`.
 */
export function createInMemoryFallbackSearchIndex(): SyncSearchIndex {
  const docs = new Map<string, SyncSearchDocInput>();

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
