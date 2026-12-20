import { Database, type SQLQueryBindings } from "bun:sqlite";
import type { SqliteExecutor } from "@inkade/sync-engine";
import {
  attachWaSqliteWorkerHost,
  collectSqliteDiagnostics,
  createInMemoryWorkerPortPair,
  finalizeBrowserSqliteBackend,
  type BrowserSqliteOpenOptions,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type WaSqliteBackendDependencies,
  type WorkerRpcPortLike,
} from "@inkade/sync-engine/browser";
import { readSqlitePragmaSnapshot } from "@inkade/sync-engine/sqlite-adapter";

export interface InMemorySqliteDatabaseHarness {
  readonly db: Database;
  readonly executor: SqliteExecutor;
  close(): void;
}

function toSqlBindings(params: readonly unknown[]): SQLQueryBindings[] {
  return params.map((value) => {
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "bigint" ||
      typeof value === "boolean" ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    if (value === undefined || value === null) return null;
    if (typeof value === "symbol") return value.toString();
    return JSON.stringify(value);
  });
}

export function createInMemorySqliteDatabaseHarness(): InMemorySqliteDatabaseHarness {
  const db = new Database(":memory:");
  let closed = false;
  let queueTail: Promise<void> = Promise.resolve();
  const enqueue = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    const prev = queueTail;
    let release!: () => void;
    queueTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };
  const rawTxExecutor: SqliteExecutor = {
    exec: (sql) => {
      db.exec(sql);
    },
    run: (sql, params = []) => {
      const res = db.query(sql).run(...toSqlBindings(params));
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) => {
      const row = db.query<T, SQLQueryBindings[]>(sql).get(...toSqlBindings(params));
      return row ?? null;
    },
    all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      db.query<T, SQLQueryBindings[]>(sql).all(...toSqlBindings(params)),
  };
  const runSerializedTx = <T>(fn: () => Promise<T> | T): Promise<T> =>
    enqueue(async () => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch (rollbackErr) {
          // intentional-fallback: preserve original failure when rollback fails.
          void rollbackErr;
        }
        throw err;
      }
    });
  const executor: SqliteExecutor = {
    exec: (sql) => enqueue(() => rawTxExecutor.exec(sql)),
    run: (sql, params = []) => enqueue(() => rawTxExecutor.run(sql, params)),
    get: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      enqueue(() => rawTxExecutor.get<T>(sql, params)),
    all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      enqueue(() => rawTxExecutor.all<T>(sql, params)),
    transaction: <T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> =>
      runSerializedTx(() => fn(rawTxExecutor)),
  };
  return {
    db,
    executor,
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

export function createInMemoryWorkerBackendDependencies(
  harness: InMemorySqliteDatabaseHarness,
  extras?: Partial<WaSqliteBackendDependencies>,
): WaSqliteBackendDependencies {
  return {
    ...extras,
    probeOpfsSync: () => Promise.resolve({ ok: true, reason: "in-memory bun:sqlite harness" }),
    openSyncOpfsBackend: (options: BrowserSqliteOpenOptions) =>
      finalizeBrowserSqliteBackend(
        harness.executor,
        {
          namespace: options.namespace,
          sessionGeneration: options.sessionGeneration ?? 1,
          vfsKind: "opfs",
          wasmKind: "sync",
          fallbackReason: null,
          sqliteVersion: "bun:sqlite",
          sqliteFilename: `inkade-sync-${options.namespace}.sqlite`,
          closeHandle: () => Promise.resolve(),
        },
        options,
      ),
  };
}

export function createInMemorySqliteWorkerPortFactory(options?: {
  readonly harness?: InMemorySqliteDatabaseHarness | undefined;
  readonly backendDeps?: Partial<WaSqliteBackendDependencies> | undefined;
}): {
  readonly harness: InMemorySqliteDatabaseHarness;
  readonly createPort: () => WorkerRpcPortLike;
  readonly getDiagnostics: (namespace: string, generation?: number) => ReturnType<typeof collectSqliteDiagnostics>;
  readonly disposeAll: () => void;
} {
  const harness = options?.harness ?? createInMemorySqliteDatabaseHarness();
  const detachers: Array<() => void> = [];
  const createPort = (): WorkerRpcPortLike => {
    const pair = createInMemoryWorkerPortPair();
    const deps = createInMemoryWorkerBackendDependencies(harness, options?.backendDeps);
    const detach = attachWaSqliteWorkerHost(pair.workerPort, deps);
    detachers.push(() => {
      detach();
      pair.clientPort.close?.();
      pair.workerPort.close?.();
    });
    return pair.clientPort;
  };
  return {
    harness,
    createPort,
    getDiagnostics: async (namespace: string, generation = 1) => {
      const pragmas = await readSqlitePragmaSnapshot(harness.executor);
      return collectSqliteDiagnostics(harness.executor, {
        namespace,
        sessionGeneration: generation,
        vfsKind: "opfs",
        wasmKind: "sync",
        journalMode: pragmas.journalMode || "DELETE",
        pragmas,
        fallbackReason: null,
        sqliteVersion: "bun:sqlite",
        sqliteFilename: `inkade-sync-${namespace}.sqlite`,
      });
    },
    disposeAll: () => {
      for (const detach of detachers.splice(0)) detach();
      harness.close();
    },
  };
}

export interface InMemoryCacheStorage extends CacheStorage {
  listCacheNames(): string[];
}

export function createInMemoryCacheStorage(): InMemoryCacheStorage {
  const buckets = new Map<string, Map<string, Response>>();

  const makeBucket = (entries: Map<string, Response>): Cache => ({
    match(request: RequestInfo | URL): Promise<Response | undefined> {
      const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
      const hit = entries.get(key);
      return Promise.resolve(hit ? hit.clone() : undefined);
    },
    matchAll(): Promise<readonly Response[]> {
      return Promise.resolve([...entries.values()].map((r) => r.clone()));
    },
    add(): Promise<void> {
      return Promise.reject(new Error("add() not implemented in test CacheStorage"));
    },
    addAll(): Promise<void> {
      return Promise.reject(new Error("addAll() not implemented in test CacheStorage"));
    },
    put(request: RequestInfo | URL, response: Response): Promise<void> {
      const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
      entries.set(key, response.clone());
      return Promise.resolve();
    },
    delete(request: RequestInfo | URL): Promise<boolean> {
      const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
      return Promise.resolve(entries.delete(key));
    },
    keys(): Promise<readonly Request[]> {
      return Promise.resolve([...entries.keys()].map((url) => new Request(url)));
    },
  });

  return {
    open(cacheName: string): Promise<Cache> {
      let bucket = buckets.get(cacheName);
      if (!bucket) {
        bucket = new Map();
        buckets.set(cacheName, bucket);
      }
      return Promise.resolve(makeBucket(bucket));
    },
    has(cacheName: string): Promise<boolean> {
      return Promise.resolve(buckets.has(cacheName));
    },
    delete(cacheName: string): Promise<boolean> {
      return Promise.resolve(buckets.delete(cacheName));
    },
    keys(): Promise<string[]> {
      return Promise.resolve([...buckets.keys()]);
    },
    match(request: RequestInfo | URL): Promise<Response | undefined> {
      for (const bucket of buckets.values()) {
        const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
        const hit = bucket.get(key);
        if (hit) return Promise.resolve(hit.clone());
      }
      return Promise.resolve(undefined);
    },
    listCacheNames: () => [...buckets.keys()],
  };
}

export function createInMemoryOpfsRoot(): {
  readonly root: OpfsDirectoryHandleLike;
  readonly files: Map<string, Uint8Array>;
  readonly dirs: Set<string>;
} {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();

  const notFound = (msg: string): Error => {
    const err = new Error(msg);
    err.name = "NotFoundError";
    return err;
  };

  const makeFileHandle = (fullPath: string, name: string): OpfsFileHandleLike => ({
    name,
    getFile() {
      const data = files.get(fullPath) ?? new Uint8Array(0);
      return Promise.resolve({
        arrayBuffer: () => Promise.resolve(data.slice().buffer),
      });
    },
    createWritable() {
      const chunks: Uint8Array[] = [];
      return Promise.resolve({
        write(data: Uint8Array<ArrayBuffer> | ArrayBuffer) {
          const view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
          chunks.push(view.slice());
          return Promise.resolve();
        },
        close() {
          const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
          const joined = new Uint8Array(total);
          let off = 0;
          for (const chunk of chunks) {
            joined.set(chunk, off);
            off += chunk.byteLength;
          }
          files.set(fullPath, joined);
          return Promise.resolve();
        },
      });
    },
  });

  const makeDir = (prefix: string): OpfsDirectoryHandleLike => ({
    getDirectoryHandle(name: string, opts?: { readonly create?: boolean }) {
      const nextPrefix = prefix ? `${prefix}/${name}` : name;
      if (!dirs.has(nextPrefix)) {
        if (!opts?.create) return Promise.reject(notFound(`Missing OPFS directory "${nextPrefix}"`));
        dirs.add(nextPrefix);
      }
      return Promise.resolve(makeDir(nextPrefix));
    },
    getFileHandle(name: string, opts?: { readonly create?: boolean }) {
      const fullPath = prefix ? `${prefix}/${name}` : name;
      if (!files.has(fullPath)) {
        if (!opts?.create) return Promise.reject(notFound(`Missing OPFS file "${fullPath}"`));
        files.set(fullPath, new Uint8Array(0));
      }
      return Promise.resolve(makeFileHandle(fullPath, name));
    },
    removeEntry(name: string, opts?: { readonly recursive?: boolean }) {
      const target = prefix ? `${prefix}/${name}` : name;
      if (files.delete(target)) return Promise.resolve();
      if (dirs.has(target)) {
        const subPrefix = `${target}/`;
        const hasChildren =
          [...files.keys()].some((k) => k.startsWith(subPrefix)) ||
          [...dirs].some((d) => d.startsWith(subPrefix));
        if (hasChildren && !opts?.recursive) {
          return Promise.reject(new Error(`OPFS dir "${target}" is non-empty`));
        }
        for (const k of [...files.keys()]) {
          if (k.startsWith(subPrefix)) files.delete(k);
        }
        for (const d of [...dirs]) {
          if (d === target || d.startsWith(subPrefix)) dirs.delete(d);
        }
        return Promise.resolve();
      }
      return Promise.reject(notFound(`Missing OPFS entry "${target}"`));
    },
  });

  return { root: makeDir(""), files, dirs };
}
