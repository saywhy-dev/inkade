import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { SyncEngineOperationError } from "../core/engine-helpers.ts";
import { extractTabRpcReplicaDelta } from "./browser-tab-rpc.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  computeSyncNamespaceId,
  LOCAL_SYNC_STORAGE_VERSION,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
} from "@inkade/core";
import * as SQLite from "@journeyapps/wa-sqlite";
import SQLiteESMFactorySync from "@journeyapps/wa-sqlite/dist/wa-sqlite.mjs";
import { MemoryVFS } from "@journeyapps/wa-sqlite/src/examples/MemoryVFS.js";
import {
  attachWaSqliteWorkerHost,
  BrowserSqliteExecutor,
  BrowserTabRpcClient,
  BrowserTabRpcHost,
  collectSqliteDiagnostics,
  createBrowserExternalBlobStorage,
  createIdbExternalBlobStorage,
  createInMemoryWorkerPortPair,
  createOpfsExternalBlobStorage,
  defaultProbeOpfsSync,
  destroyBrowserNamespaceStorage,
  finalizeBrowserSqliteBackend,
  getNamespaceAttachmentCacheName,
  getNamespaceIdbVfsDbName,
  getNamespaceSqliteFilename,
  LEADER_LOCK_PREFIX,
  migrateOutboxBetweenNamespaces,
  openBrowserSqliteBackend,
  requestPersistentStorage,
  SyncNamespaceRegistry,
  validateExternalBlobSegment,
  WebLocksLeaderElector,
  type BrowserSqliteOpenOptions,
  type BroadcastChannelLike,
  type CacheStorageLike,
  type LifecycleTargetLike,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type PageLifecycleEventLike,
  type TabMutationRpcRequest,
  type WebLockManagerLike,
} from "../browser.ts";
import { summarizeOutboxDiagnosticRow, type WorkerRpcPortLike } from "./worker-protocol.ts";
import {
  createWaSqliteExecutor,
  describeUnsupportedOpfsOwnershipError,
  resolveWasmLocateFile,
} from "./wa-sqlite-backend.ts";
import {
  applySqlitePragmas,
  checkSqliteIntegrity,
  initializeSqliteSyncSchema,
  resetReplicaZoneSchema,
  runInSqliteTransaction,
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
  SqliteRpcError,
} from "../sqlite-adapter.ts";
import type { LeaderElectionEvent, SqliteExecutor, StoredSyncEntity } from "../types/index.ts";

async function expectRejectedError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    // intentional-fallback: returning rejected error for test assertions.
    return err;
  }
  throw new Error("Expected promise to reject, but it resolved");
}

function createBunFileExecutor(db: Database): SqliteExecutor {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return {
        changes: res.changes,
        lastInsertRowid: res.lastInsertRowid,
      };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

class MockOpfsDirectory implements OpfsDirectoryHandleLike {
  readonly subdirs = new Map<string, MockOpfsDirectory>();
  readonly files = new Map<string, Uint8Array>();
  failRemoveForName: string | null = null;
  readonly kind = "directory" as const;

  constructor(
    readonly name = "",
    private readonly enableSyncHandle = false,
    private readonly onSyncClose?: (fileName: string) => void,
  ) {}

  resolve(target: { readonly name?: string }): Promise<string[] | null> {
    if (!target.name) return Promise.resolve(null);
    if (this.files.has(target.name) || this.subdirs.has(target.name)) {
      return Promise.resolve([target.name]);
    }
    for (const [dirName, sub] of this.subdirs) {
      if (sub.files.has(target.name)) {
        return Promise.resolve([dirName, target.name]);
      }
    }
    return Promise.resolve(null);
  }

  async *keys(): AsyncIterableIterator<string> {
    await Promise.resolve();
    for (const [subName] of this.subdirs) {
      yield subName;
    }
    for (const [fileName] of this.files) {
      yield fileName;
    }
  }

  async *values(): AsyncIterableIterator<
    { readonly kind: "directory" | "file"; readonly name: string }
  > {
    await Promise.resolve();
    for (const [subName] of this.subdirs) {
      yield { kind: "directory", name: subName };
    }
    for (const [fileName] of this.files) {
      yield { kind: "file", name: fileName };
    }
  }

  async getDirectoryHandle(name: string, options?: { readonly create?: boolean }): Promise<OpfsDirectoryHandleLike> {
    const existing = this.subdirs.get(name);
    if (existing) return existing;
    if (!options?.create) {
      const err = new Error(`Directory not found: ${name}`);
      err.name = "NotFoundError";
      throw err;
    }
    const created = new MockOpfsDirectory(name, this.enableSyncHandle, this.onSyncClose);
    this.subdirs.set(name, created);
    return Promise.resolve(created);
  }

  async getFileHandle(name: string, options?: { readonly create?: boolean }): Promise<OpfsFileHandleLike> {
    if (!this.files.has(name) && !options?.create) {
      const err = new Error(`File not found: ${name}`);
      err.name = "NotFoundError";
      throw err;
    }
    if (!this.files.has(name) && options?.create) {
      this.files.set(name, new Uint8Array(0));
    }
    const filesMap = this.files;
    const enableSync = this.enableSyncHandle;
    const onSyncClose = this.onSyncClose;
    return Promise.resolve({
      name,
      async getFile() {
        const data = filesMap.get(name);
        if (!data) {
          const err = new Error(`File missing: ${name}`);
          err.name = "NotFoundError";
          throw err;
        }
        return Promise.resolve({
          arrayBuffer: () => {
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            return Promise.resolve(copy.buffer);
          },
        });
      },
      async createWritable() {
        let pending = new Uint8Array(0);
        return Promise.resolve({
          async write(chunk) {
            pending = new Uint8Array(chunk instanceof ArrayBuffer ? chunk : chunk);
            return Promise.resolve();
          },
          async close() {
            filesMap.set(name, pending);
            return Promise.resolve();
          },
        });
      },
      ...(enableSync
        ? {
            createSyncAccessHandle: () => {
              let closed = false;
              const checkOpen = () => {
                if (closed) {
                  const err = new Error("Access handle closed");
                  err.name = "InvalidStateError";
                  throw err;
                }
              };
              return Promise.resolve({
                getSize: () => {
                  checkOpen();
                  return filesMap.get(name)?.byteLength ?? 0;
                },
                read: (buffer: ArrayBufferView, opts?: { readonly at?: number }) => {
                  checkOpen();
                  const data = filesMap.get(name) ?? new Uint8Array(0);
                  const at = opts?.at ?? 0;
                  const dst = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
                  const available = Math.max(0, Math.min(dst.byteLength, data.byteLength - at));
                  if (available > 0) {
                    dst.set(data.subarray(at, at + available), 0);
                  }
                  return available;
                },
                write: (buffer: ArrayBufferView, opts?: { readonly at?: number }) => {
                  checkOpen();
                  const src = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
                  const at = opts?.at ?? 0;
                  const existing = filesMap.get(name) ?? new Uint8Array(0);
                  const nextLen = Math.max(existing.byteLength, at + src.byteLength);
                  const next = new Uint8Array(nextLen);
                  next.set(existing, 0);
                  next.set(src, at);
                  filesMap.set(name, next);
                  return src.byteLength;
                },
                truncate: (newSize: number) => {
                  checkOpen();
                  const existing = filesMap.get(name) ?? new Uint8Array(0);
                  if (newSize <= existing.byteLength) {
                    filesMap.set(name, existing.slice(0, newSize));
                  } else {
                    const grown = new Uint8Array(newSize);
                    grown.set(existing, 0);
                    filesMap.set(name, grown);
                  }
                },
                flush: () => {
                  checkOpen();
                },
                close: () => {
                  closed = true;
                  onSyncClose?.(name);
                },
              });
            },
          }
        : {}),
    });
  }

  async removeEntry(name: string, options?: { readonly recursive?: boolean }): Promise<void> {
    if (this.failRemoveForName === name) {
      const err = new Error(`Permission denied removing ${name}`);
      err.name = "NoModificationAllowedError";
      throw err;
    }
    if (this.files.delete(name)) {
      return Promise.resolve();
    }
    if (this.subdirs.has(name)) {
      if (!options?.recursive) {
        const err = new Error(`Cannot remove dir without recursive: ${name}`);
        err.name = "InvalidModificationError";
        throw err;
      }
      this.subdirs.delete(name);
      return Promise.resolve();
    }
    const err = new Error(`Entry not found: ${name}`);
    err.name = "NotFoundError";
    throw err;
  }
}

function createInMemoryBroadcastBus(options?: { readonly dropNextReply?: () => boolean }) {
  const listenersByName = new Map<string, Set<BroadcastChannelLike>>();
  const sentMessages: Array<{ readonly channel: string; readonly data: unknown }> = [];

  const factory = (name: string): BroadcastChannelLike => {
    let group = listenersByName.get(name);
    if (!group) {
      group = new Set();
      listenersByName.set(name, group);
    }
    const channel: BroadcastChannelLike = {
      onmessage: null,
      postMessage(message: unknown) {
        sentMessages.push({ channel: name, data: message });
        const isReply =
          typeof message === "object" &&
          message !== null &&
          "kind" in message &&
          message.kind === "rpc_mutation_response";
        if (isReply && options?.dropNextReply?.()) {
          return;
        }
        const targets = listenersByName.get(name);
        if (!targets) return;
        for (const peer of targets) {
          if (peer === channel || !peer.onmessage) continue;
          const handler = peer.onmessage;
          queueMicrotask(() => {
            handler({ data: message });
          });
        }
      },
      close() {
        channel.onmessage = null;
        listenersByName.get(name)?.delete(channel);
      },
    };
    group.add(channel);
    return channel;
  };

  return { factory, sentMessages };
}

function createMockLifecycleTarget(): LifecycleTargetLike & {
  emit(type: "pagehide" | "pageshow", event?: PageLifecycleEventLike): void;
} {
  const listeners = new Map<string, Set<(event: PageLifecycleEventLike) => void>>();
  return {
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    emit(type, event = {}) {
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    },
  };
}

function createMockWebLocks() {
  const held = new Map<string, Promise<void>>();
  return {
    async request<T>(
      name: string,
      optionsOrCallback: { readonly signal?: AbortSignal; readonly ifAvailable?: boolean } | ((lock: unknown) => Promise<T>),
      maybeCallback?: (lock: unknown) => Promise<T>,
    ): Promise<T> {
      const options = typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
      const callback = typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback!;
      if (options.ifAvailable && held.has(name)) {
        return await callback(null);
      }
      while (held.has(name)) {
        if (options.signal?.aborted) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        await held.get(name);
      }
      let releaseCurrent!: () => void;
      const holdPromise = new Promise<void>((resolve) => {
        releaseCurrent = resolve;
      });
      held.set(name, holdPromise);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
        releaseCurrent();
      }
    },
  };
}

function createInMemoryIdbFactory(options?: {
  readonly failDeleteFor?: ReadonlySet<string>;
  readonly blockDeleteFor?: ReadonlySet<string>;
  readonly failOpenFor?: ReadonlySet<string>;
  readonly txAbortAfterSuccess?: () => DOMException | null;
  readonly txErrorAfterSuccess?: () => DOMException | null;
  readonly putRequestError?: () => DOMException | null;
  readonly onDbClose?: () => void;
  readonly onTxComplete?: () => void;
}): {
  readonly idbFactory: IDBFactory;
  readonly hasDatabase: (name: string) => boolean;
} {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();

  function createRequest<T>(run: (req: IDBRequest<T>) => void): IDBRequest<T> {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => unknown) | null,
      onerror: null as ((ev: Event) => unknown) | null,
    } as unknown as IDBRequest<T>;
    queueMicrotask(() => run(req));
    return req;
  }

  function createOpenRequest(
    run: (req: IDBOpenDBRequest) => void,
  ): IDBOpenDBRequest {
    const req = {
      result: undefined as unknown as IDBDatabase,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => unknown) | null,
      onerror: null as ((ev: Event) => unknown) | null,
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => unknown) | null,
      onblocked: null as ((ev: IDBVersionChangeEvent) => unknown) | null,
    } as unknown as IDBOpenDBRequest;
    queueMicrotask(() => run(req));
    return req;
  }

  function buildDbHandle(stores: Map<string, Map<string, unknown>>): IDBDatabase {
    return {
      objectStoreNames: {
        contains: (storeName: string) => stores.has(storeName),
      } as DOMStringList,
      createObjectStore: (storeName: string) => {
        if (!stores.has(storeName)) {
          stores.set(storeName, new Map<string, unknown>());
        }
        return {} as IDBObjectStore;
      },
      transaction: (storeName: string | string[]) => {
        const resolvedName = Array.isArray(storeName) ? (storeName[0] ?? "") : storeName;
        const tx = {
          error: null as DOMException | null,
          oncomplete: null as ((ev: Event) => unknown) | null,
          onerror: null as ((ev: Event) => unknown) | null,
          onabort: null as ((ev: Event) => unknown) | null,
          objectStore: (requestedName: string) => {
            const store = stores.get(requestedName || resolvedName);
            if (!store) {
              throw new Error(`Object store "${requestedName || resolvedName}" does not exist`);
            }
            const keyText = (k: IDBValidKey): string =>
              typeof k === "string" || typeof k === "number" ? String(k) : JSON.stringify(k);
            const finalizeTxAfterSuccess = (): void => {
              queueMicrotask(() => {
                const abortErr = options?.txAbortAfterSuccess?.() ?? null;
                if (abortErr) {
                  tx.error = abortErr;
                  tx.onabort?.(new Event("abort"));
                  return;
                }
                const txErr = options?.txErrorAfterSuccess?.() ?? null;
                if (txErr) {
                  tx.error = txErr;
                  tx.onerror?.(new Event("error"));
                  return;
                }
                options?.onTxComplete?.();
                tx.oncomplete?.(new Event("complete"));
              });
            };
            return {
              put: (value: unknown, key?: IDBValidKey) =>
                createRequest<IDBValidKey>((req) => {
                  const reqErr = options?.putRequestError?.() ?? null;
                  if (reqErr) {
                    (req as unknown as { error: DOMException | null }).error = reqErr;
                    req.onerror?.(new Event("error"));
                    // Simulate synchronous DOM error bubbling while tx.error is still null.
                    tx.onerror?.(new Event("error"));
                    return;
                  }
                  const strKey = key === undefined ? "undefined" : keyText(key);
                  const storedVal =
                    value instanceof Uint8Array ? new Uint8Array(value) : value;
                  store.set(strKey, storedVal);
                  (req as unknown as { result: IDBValidKey }).result = strKey;
                  req.onsuccess?.(new Event("success"));
                  finalizeTxAfterSuccess();
                }),
              get: (key: IDBValidKey) =>
                createRequest<unknown>((req) => {
                  const val = store.get(keyText(key));
                  (req as unknown as { result: unknown }).result =
                    val instanceof Uint8Array ? new Uint8Array(val) : val;
                  req.onsuccess?.(new Event("success"));
                  finalizeTxAfterSuccess();
                }),
              getAllKeys: () =>
                createRequest<IDBValidKey[]>((req) => {
                  (req as unknown as { result: IDBValidKey[] }).result = Array.from(store.keys());
                  req.onsuccess?.(new Event("success"));
                  finalizeTxAfterSuccess();
                }),
              delete: (key: IDBValidKey) =>
                createRequest<undefined>((req) => {
                  store.delete(keyText(key));
                  (req as unknown as { result: undefined }).result = undefined;
                  req.onsuccess?.(new Event("success"));
                  finalizeTxAfterSuccess();
                }),
              clear: () =>
                createRequest<undefined>((req) => {
                  store.clear();
                  (req as unknown as { result: undefined }).result = undefined;
                  req.onsuccess?.(new Event("success"));
                  finalizeTxAfterSuccess();
                }),
            } as unknown as IDBObjectStore;
          },
        };
        return tx as unknown as IDBTransaction;
      },
      close: () => {
        options?.onDbClose?.();
      },
    } as unknown as IDBDatabase;
  }

  const idbFactory: IDBFactory = {
    cmp: (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0),
    databases: () =>
      Promise.resolve(
        Array.from(databases.keys()).map((name) => ({ name, version: 1 })),
      ),
    open: (name: string) =>
      createOpenRequest((req) => {
        if (options?.failOpenFor?.has(name)) {
          (req as unknown as { error: DOMException }).error = new DOMException(
            `Simulated open failure for ${name}`,
            "UnknownError",
          );
          req.onerror?.(new Event("error"));
          return;
        }
        let stores = databases.get(name);
        const isNew = !stores;
        if (!stores) {
          stores = new Map<string, Map<string, unknown>>();
          databases.set(name, stores);
        }
        const db = buildDbHandle(stores);
        (req as unknown as { result: IDBDatabase }).result = db;
        if (isNew) {
          req.onupgradeneeded?.(new Event("upgradeneeded") as IDBVersionChangeEvent);
        }
        req.onsuccess?.(new Event("success"));
      }),
    deleteDatabase: (name: string) =>
      createOpenRequest((req) => {
        if (options?.blockDeleteFor?.has(name)) {
          req.onblocked?.(new Event("blocked") as IDBVersionChangeEvent);
          return;
        }
        if (options?.failDeleteFor?.has(name)) {
          (req as unknown as { error: DOMException }).error = new DOMException(
            `Simulated delete failure for ${name}`,
            "UnknownError",
          );
          req.onerror?.(new Event("error"));
          return;
        }
        databases.delete(name);
        req.onsuccess?.(new Event("success"));
      }),
  };

  return {
    idbFactory,
    hasDatabase: (name: string) => databases.has(name),
  };
}

describe("Browser ExternalBlobStorage, VFS fallback, crash integrity, and destroyNamespace", () => {
  test("OPFS + IDB external blob storages support roundtrip, delete, clearNamespace, and fail-closed missing/error paths", async () => {
    const opfsRoot = new MockOpfsDirectory();
    const opfs = createOpfsExternalBlobStorage({ getRoot: async () => Promise.resolve(opfsRoot) });
    const { idbFactory } = createInMemoryIdbFactory();
    const idb = createIdbExternalBlobStorage({ idbFactory });

    const bytes = new Uint8Array([10, 20, 30, 40]);
    const opfsRef = await opfs.put("ns_b1", asAttachmentId("att_b1"), bytes);
    expect(opfsRef).toBe("opfs:inkade-blobs/ns_b1/att_b1");
    expect(Array.from(await opfs.get(opfsRef))).toEqual([10, 20, 30, 40]);

    await opfs.delete(opfsRef);
    const missingOpfsErr = await expectRejectedError(opfs.get(opfsRef));
    expect(missingOpfsErr).toBeInstanceOf(Error);
    expect((missingOpfsErr as Error).message).toMatch(/NotFoundError|File not found/i);

    const idbRef = await idb.put("ns_b1", asAttachmentId("att_idb1"), bytes);
    expect(idbRef).toBe("idb:ns_b1/att_idb1");
    expect(Array.from(await idb.get(idbRef))).toEqual([10, 20, 30, 40]);

    await idb.clearNamespace("ns_b1");
    const missingIdbErr = await expectRejectedError(idb.get(idbRef));
    expect(missingIdbErr).toBeInstanceOf(Error);
    expect((missingIdbErr as Error).message).toMatch(/Missing or invalid external blob/i);

    const browserStorage = createBrowserExternalBlobStorage({
      mode: "opfs",
      opfs: { getRoot: async () => Promise.resolve(opfsRoot) },
      idb: { idbFactory },
    });
    const bRef = await browserStorage.put("ns_b2", asAttachmentId("att_b2"), bytes);
    expect(Array.from(await browserStorage.get(bRef))).toEqual([10, 20, 30, 40]);
    await browserStorage.clearNamespace("ns_b2");
    const missingBrowserErr = await expectRejectedError(browserStorage.get(bRef));
    expect(missingBrowserErr).toBeInstanceOf(Error);
    expect((missingBrowserErr as Error).message).toMatch(/NotFoundError|Directory not found/i);

    // IDB open failures reject loudly (never swallowed)
    const { idbFactory: failingFactory } = createInMemoryIdbFactory({
      failOpenFor: new Set(["inkade-blobs-ns_fail"]),
    });
    const failingIdb = createIdbExternalBlobStorage({ idbFactory: failingFactory });
    const openErr = await expectRejectedError(
      failingIdb.put("ns_fail", asAttachmentId("att_fail"), bytes),
    );
    expect(openErr).toBeInstanceOf(Error);
    expect((openErr as Error).message).toMatch(/Simulated open failure/i);
  });

  test("listNamespaceRefs enumerates OPFS/IDB without creating missing IDB DBs and merges dual-mode results", async () => {
    const opfsRoot = new MockOpfsDirectory();
    const opfs = createOpfsExternalBlobStorage({ getRoot: async () => Promise.resolve(opfsRoot) });
    const { idbFactory, hasDatabase } = createInMemoryIdbFactory();
    const idb = createIdbExternalBlobStorage({ idbFactory });
    const browserStorage = createBrowserExternalBlobStorage({
      mode: "opfs",
      opfs: { getRoot: async () => Promise.resolve(opfsRoot) },
      idb: { idbFactory },
    });

    // Missing namespaces return [] without creating an empty IDB database.
    expect(await opfs.listNamespaceRefs?.("ns_missing")).toEqual([]);
    expect(await idb.listNamespaceRefs?.("ns_missing")).toEqual([]);
    expect(hasDatabase("inkade-blobs-ns_missing")).toBe(false);

    // IDB factory without databases() returns [] instead of calling open().
    let openCalled = false;
    const noDatabasesIdb = createIdbExternalBlobStorage({
      idbFactory: {
        ...idbFactory,
        databases: undefined,
        open: () => {
          openCalled = true;
          throw new Error("should not open");
        },
      } as unknown as IDBFactory,
    });
    expect(await noDatabasesIdb.listNamespaceRefs?.("ns_no_list")).toEqual([]);
    expect(openCalled).toBe(false);

    // OPFS directory handle without keys() returns [] gracefully.
    const noKeysOpfs = createOpfsExternalBlobStorage({
      getRoot: () =>
        Promise.resolve({
          getDirectoryHandle: () =>
            Promise.resolve({
              getDirectoryHandle: () =>
                Promise.resolve({
                  getDirectoryHandle: () => Promise.reject(new Error("unused")),
                  getFileHandle: () => Promise.reject(new Error("unused")),
                  removeEntry: () => Promise.resolve(),
                }),
              getFileHandle: () => Promise.reject(new Error("unused")),
              removeEntry: () => Promise.resolve(),
            }),
          getFileHandle: () => Promise.reject(new Error("unused")),
          removeEntry: () => Promise.resolve(),
        }),
    });
    expect(await noKeysOpfs.listNamespaceRefs?.("ns_no_keys")).toEqual([]);

    // Dual-mode merges OPFS and IDB refs for the same namespace.
    const opfsRef = await opfs.put("ns_dual", asAttachmentId("att_opfs_1"), new Uint8Array([1, 2]));
    const idbRef = await idb.put("ns_dual", asAttachmentId("att_idb_1"), new Uint8Array([3, 4]));
    expect(await opfs.listNamespaceRefs?.("ns_dual")).toEqual([opfsRef]);
    expect(await idb.listNamespaceRefs?.("ns_dual")).toEqual([idbRef]);
    expect([...(await browserStorage.listNamespaceRefs?.("ns_dual") ?? [])].sort()).toEqual(
      [idbRef, opfsRef].sort(),
    );

    // Invalid OPFS/IDB refs fail closed on wrong rootDir and missing namespace/id segments.
    await expectRejectedError(opfs.get("opfs:wrong-root/ns_dual/att_opfs_1"));
    await expectRejectedError(idb.get("idb:/att_idb_1"));
    await expectRejectedError(idb.get("idb:ns_dual/"));

    // Dual-mode IDB-only listing works even when navigator.storage.getDirectory is missing.
    const savedNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    try {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { storage: {} },
      });
      const idbOnlyBrowser = createBrowserExternalBlobStorage({
        mode: "idb",
        idb: { idbFactory },
      });
      expect(await idbOnlyBrowser.listNamespaceRefs?.("ns_dual")).toEqual([idbRef]);
      await expectRejectedError(
        createOpfsExternalBlobStorage().put("ns_x", asAttachmentId("att_x"), new Uint8Array([1])),
      );
    } finally {
      if (savedNav) Object.defineProperty(globalThis, "navigator", savedNav);
    }
  });

  test("OPFS sync path stays on sync WASM while simulated SecurityError falls back to IDBBatchAtomicVFS + async WASM", async () => {
    let asyncLoaded = false;
    const syncMemDb = new Database(":memory:");
    const opfsBackend = await openBrowserSqliteBackend(
      { namespace: "ns_opfs_ok", sessionGeneration: 1 },
      {
        probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "sync available" }),
        openSyncOpfsBackend: (opts) =>
          finalizeBrowserSqliteBackend(
            createBunFileExecutor(syncMemDb),
            {
              namespace: opts.namespace,
              sessionGeneration: opts.sessionGeneration ?? 1,
              vfsKind: "opfs",
              wasmKind: "sync",
              fallbackReason: null,
              sqliteVersion: "3.53.0",
              sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
              closeHandle: async () => Promise.resolve(syncMemDb.close()),
            },
            opts,
          ),
        openAsyncIdbBackend: (opts, reason) => {
          asyncLoaded = true;
          const db = new Database(":memory:");
          return finalizeBrowserSqliteBackend(
            createBunFileExecutor(db),
            {
              namespace: opts.namespace,
              sessionGeneration: opts.sessionGeneration ?? 1,
              vfsKind: "idb",
              wasmKind: "async",
              fallbackReason: reason,
              sqliteVersion: "3.53.0",
              sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
              closeHandle: async () => Promise.resolve(db.close()),
            },
            opts,
          );
        },
      },
    );
    expect(opfsBackend.info.vfsKind).toBe("opfs");
    expect(opfsBackend.info.wasmKind).toBe("sync");
    expect(asyncLoaded).toBe(false);
    await opfsBackend.close();

    // Now simulate OPFS throwing SecurityError during OPFSCoopSyncVFS open
    const idbMemDb = new Database(":memory:");
    const secBackend = await openBrowserSqliteBackend(
      { namespace: "ns_priv_sec", sessionGeneration: 2 },
      {
        probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "probe ok" }),
        openSyncOpfsBackend: () => {
          const err = new Error("OPFS access denied in private browsing");
          err.name = "SecurityError";
          return Promise.reject(err);
        },
        openAsyncIdbBackend: (opts, reason) =>
          finalizeBrowserSqliteBackend(
            createBunFileExecutor(idbMemDb),
            {
              namespace: opts.namespace,
              sessionGeneration: opts.sessionGeneration ?? 1,
              vfsKind: "idb",
              wasmKind: "async",
              fallbackReason: reason,
              sqliteVersion: "3.53.0",
              sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
              closeHandle: async () => Promise.resolve(idbMemDb.close()),
            },
            opts,
          ),
      },
    );
    expect(secBackend.info.vfsKind).toBe("idb");
    expect(secBackend.info.wasmKind).toBe("async");
    expect(secBackend.info.fallbackReason).toContain("SecurityError");
    await secBackend.close();
  });

  test("abrupt worker kill preserves integrity_check, inspectDiagnostics returns counts/meta, and destroyNamespace deletes all files fail-loudly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "inkade-worker-crash-"));
    try {
      const dbPath = join(dir, "worker.sqlite");
      const { clientPort, workerPort } = createInMemoryWorkerPortPair();
      const openBackendAtPath = async (opts: BrowserSqliteOpenOptions) => {
        const db = new Database(dbPath);
        const exec = createBunFileExecutor(db);
        return finalizeBrowserSqliteBackend(
          exec,
          {
            namespace: opts.namespace,
            sessionGeneration: opts.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "3.53.0",
            sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
            closeHandle: async () => Promise.resolve(db.close()),
          },
          opts,
        );
      };

      const opfsRoot = new MockOpfsDirectory();
      const dbFile = getNamespaceSqliteFilename("ns_crash");
      await (await opfsRoot.getFileHandle(dbFile, { create: true })).getFile();
      await (await opfsRoot.getFileHandle(`${dbFile}-wal`, { create: true })).getFile();
      await (await opfsRoot.getFileHandle(`${dbFile}-shm`, { create: true })).getFile();
      const blobsBase = await opfsRoot.getDirectoryHandle("inkade-blobs", { create: true });
      const nsBlobs = await blobsBase.getDirectoryHandle("ns_crash", { create: true });
      await nsBlobs.getFileHandle("att_1", { create: true });

      const deletedCaches: string[] = [];
      const cacheStorage: CacheStorageLike = {
        delete(name) {
          deletedCaches.push(name);
          return Promise.resolve(true);
        },
      };
      const { idbFactory, hasDatabase } = createInMemoryIdbFactory();
      await createIdbExternalBlobStorage({ idbFactory }).put(
        "ns_crash",
        asAttachmentId("att_idb_seed"),
        new Uint8Array([1, 2]),
      );
      expect(hasDatabase("inkade-blobs-ns_crash")).toBe(true);

      const detach1 = attachWaSqliteWorkerHost(workerPort, {
        probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "test" }),
        openSyncOpfsBackend: openBackendAtPath,
        getOpfsRoot: async () => Promise.resolve(opfsRoot),
        idbFactory,
        cacheStorage,
      });

      const executor1 = new BrowserSqliteExecutor({
        port: clientPort,
        openOptions: { namespace: "ns_crash", sessionGeneration: 5 },
      });
      await executor1.open();

      const replica = new SqliteReplicaStore(executor1, "ns_crash");
      const docId = asDocumentId("doc_crash_1");
      await replica.applyEntriesMonotonic([
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 7,
          version: 1,
          updatedAt: "2026-06-01T00:00:00.000Z",
          data: { id: docId, title: "Survives abrupt worker kill" },
        },
      ]);
      await replica.putMeta({
        key: "primary",
        syncEpoch: "ep_crash",
        lastSeq: 7,
        scopeHash: "sc_1",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: null,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_1",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        workspaceSchemaVersion: 1,
      });

      const diag = await executor1.inspectDiagnostics();
      expect(diag.counts.entities).toBe(1);
      expect(diag.pragmas.autoVacuum).toBe(2);
      expect(diag.syncMeta?.syncEpoch).toBe("ep_crash");
      expect(diag.syncMeta?.lastSeq).toBe(7);
      expect(diag.syncMeta?.bootstrapComplete).toBe(true);

      // Simulate abrupt worker termination before clean shutdown
      detach1();
      executor1.dispose();

      // Reattach fresh worker host + check PRAGMA integrity_check
      const pair2 = createInMemoryWorkerPortPair();
      attachWaSqliteWorkerHost(pair2.workerPort, {
        probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "test" }),
        openSyncOpfsBackend: openBackendAtPath,
        getOpfsRoot: async () => Promise.resolve(opfsRoot),
        idbFactory,
        cacheStorage,
      });
      const executor2 = new BrowserSqliteExecutor({
        port: pair2.clientPort,
        openOptions: { namespace: "ns_crash", sessionGeneration: 5 },
      });
      await executor2.open();

      const integrity = await executor2.integrityCheck();
      expect(integrity.ok).toBe(true);
      expect(integrity.messages).toEqual(["ok"]);
      const recovered = await new SqliteReplicaStore(executor2, "ns_crash").getEntity("document", docId);
      expect(recovered?.entityId).toBe(docId);

      // Stale generation destroy MUST reject cleanly
      const staleDestroy = await executor2.destroyNamespace(4);
      expect(staleDestroy.ok).toBe(false);
      expect(staleDestroy.errors[0]).toContain("RPC_STALE_GENERATION");

      // Active generation destroy removes .sqlite, -wal, -shm, inkade-blobs/ns_crash, IDBs & CacheStorage
      const destroyed = await executor2.destroyNamespace(5);
      expect(destroyed.ok).toBe(true);
      expect(destroyed.deletedOpfsFiles).toEqual([dbFile, `${dbFile}-wal`, `${dbFile}-shm`]);
      expect(destroyed.deletedExternalBlobDir).toBe(true);
      expect(destroyed.deletedIdbDatabases).toEqual([
        getNamespaceIdbVfsDbName("ns_crash"),
        "inkade-blobs-ns_crash",
      ]);
      expect(deletedCaches).toEqual([getNamespaceAttachmentCacheName("ns_crash")]);
      expect(opfsRoot.files.size).toBe(0);
      const missingNsDirErr = await expectRejectedError(
        blobsBase.getDirectoryHandle("ns_crash", { create: false }),
      );
      expect(missingNsDirErr).toBeInstanceOf(Error);
      expect((missingNsDirErr as Error).message).toMatch(/NotFoundError|Directory not found/i);

      executor2.dispose();

      // Verify destroyBrowserNamespaceStorage reports explicit errors (never swallows!)
      const lockedOpfs = new MockOpfsDirectory();
      await (await lockedOpfs.getFileHandle(dbFile, { create: true })).getFile();
      lockedOpfs.failRemoveForName = dbFile;
      const errDestroy = await destroyBrowserNamespaceStorage("ns_crash", 5, {
        getOpfsRoot: async () => Promise.resolve(lockedOpfs),
        idbFactory: null,
        cacheStorage: {
          delete: () => Promise.reject(new Error("Cache quota locked")),
        },
      });
      expect(errDestroy.ok).toBe(false);
      expect(errDestroy.errors.length).toBe(2);

      // Verify IDB delete failure / blocked delete also surfaces explicitly (never swallowed)
      const { idbFactory: failIdbDeleteFactory } = createInMemoryIdbFactory({
        failDeleteFor: new Set([getNamespaceIdbVfsDbName("ns_crash")]),
        blockDeleteFor: new Set(["inkade-blobs-ns_crash"]),
      });
      const idbErrDestroy = await destroyBrowserNamespaceStorage("ns_crash", 5, {
        getOpfsRoot: async () => Promise.resolve(new MockOpfsDirectory()),
        idbFactory: failIdbDeleteFactory,
        cacheStorage: null,
      });
      expect(idbErrDestroy.ok).toBe(false);
      expect(idbErrDestroy.errors.length).toBe(2);
      expect(idbErrDestroy.errors.some((msg) => msg.includes("Simulated delete failure"))).toBe(true);
      expect(idbErrDestroy.errors.some((msg) => msg.includes("blocked by an open handle"))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Browser multi-tab RPC, ID-only pagination, bfcache release, and namespace registry", () => {
  test("only well-formed projection results notify the leader about changed outline rows", () => {
    const node = { entityType: "outline_node", entityId: "nod_projected" } as const;
    const applied = { appliedEntities: [node], deletedEntities: [] };
    const group = "sync.enqueue_group_with_projection";
    expect(extractTabRpcReplicaDelta(group, applied)).toEqual({
      upserts: [node], deletes: [], source: "apply", reset: false,
    });
    expect(extractTabRpcReplicaDelta("sync.enqueue_with_projection", { deletedEntities: [node] }))
      .toEqual({ upserts: [], deletes: [node], source: "apply", reset: false });
    expect(extractTabRpcReplicaDelta("sync.enqueue_mutation_group", applied)).toBeNull();
    for (const value of [null, 1, {}, { appliedEntities: [null] }, { appliedEntities: [{ entityId: "nod" }] },
      { deletedEntities: [{ entityType: "task", entityId: 42 }] }]) {
      expect(extractTabRpcReplicaDelta(group, value)).toBeNull();
    }
  });

  test("leader crash + requestId retry performs 0 duplicate writes, survives Replica reset, and rejects expired/stale RPCs", async () => {
    const db = new Database(":memory:");
    const executor = createBunFileExecutor(db);
    await applySqlitePragmas(executor, { journalMode: "DELETE" });
    await initializeSqliteSyncSchema(executor);
    const outbox = new SqliteOutboxStore(executor, "ns_rpc");
    const replica = new SqliteReplicaStore(executor, "ns_rpc");

    let currentNowMs = 10_000;
    let shouldDropNextReply = true;
    const bus = createInMemoryBroadcastBus({
      dropNextReply: () => {
        if (!shouldDropNextReply) return false;
        shouldDropNextReply = false;
        return true;
      },
    });

    let committedCounter = 0;
    let oversizedAttempts = 0;
    const handleMutation = async (tx: SqliteExecutor, req: TabMutationRpcRequest) => {
      if (req.op === "sync.enqueue_group_with_projection") {
        oversizedAttempts += 1;
        throw new SyncEngineOperationError("PAYLOAD_TOO_LARGE", "Oversized outline");
      }
      committedCounter += 1;
      await tx.run(
        `INSERT INTO local_outbox_mutations (
           mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json, op_json,
           status, retry_count, next_retry_at, created_at, updated_at
         ) VALUES (?, 'c1', ?, 'doc:1', NULL, '[]', ?, 'pending', 0, 0, '2026-01-01', '2026-01-01')`,
        [`mut_${req.requestId}_${committedCounter}`, committedCounter, JSON.stringify({ op: req.op })],
      );
      return { seq: committedCounter };
    };

    const host1 = new BrowserTabRpcHost({
      namespace: "ns_rpc",
      executor,
      replicaStore: replica,
      sessionGeneration: 2,
      dedupRetentionMs: 60_000,
      now: () => currentNowMs,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: null,
      handleMutation,
    });
    host1.start();

    const client = new BrowserTabRpcClient({
      namespace: "ns_rpc",
      sessionGeneration: 2,
      requestTimeoutMs: 25,
      maxRetries: 2,
      now: () => currentNowMs,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: null,
    });
    client.start();

    // First reply is dropped (simulating leader crash after SQLite commit); client retries same requestId!
    const firstCall = await client.mutate("doc.save", { title: "Hello" }, { requestId: "req_crash_1" });
    expect(firstCall.replayed).toBe(true);
    expect(firstCall.result).toEqual({ seq: 1 });
    expect(committedCounter).toBe(1);
    expect((await outbox.listMutations()).length).toBe(1);

    // Simulate Replica Zone self-heal reset + new leader host2: retry STILL hits Outbox local_rpc_dedup!
    await host1.stop();
    await resetReplicaZoneSchema(executor);
    const host2 = new BrowserTabRpcHost({
      namespace: "ns_rpc",
      executor,
      replicaStore: replica,
      sessionGeneration: 2,
      dedupRetentionMs: 60_000,
      now: () => currentNowMs,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: null,
      handleMutation,
    });
    host2.start();

    const replayAfterReset = await client.mutate("doc.save", { title: "Hello" }, {
      requestId: "req_crash_1",
      sentAtMs: 10_000,
    });
    expect(replayAfterReset.replayed).toBe(true);
    expect(replayAfterReset.result).toEqual({ seq: 1 });
    expect(committedCounter).toBe(1);

    const rejection = await expectRejectedError(client.mutate("sync.enqueue_group_with_projection", {}));
    expect(rejection).toBeInstanceOf(SyncEngineOperationError);
    expect(rejection).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(oversizedAttempts).toBe(1);
    expect(await outbox.listMutations()).toHaveLength(1);

    // Late retry beyond dedup window MUST fail closed with RPC_REQUEST_EXPIRED
    currentNowMs = 95_000;
    const expiredRpcErr = await expectRejectedError(
      client.mutate("doc.save", { title: "Late" }, {
        requestId: "req_crash_1",
        sentAtMs: 10_000,
      }),
    );
    expect(expiredRpcErr).toBeInstanceOf(SqliteRpcError);
    expect((expiredRpcErr as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
    expect(committedCounter).toBe(1);

    // Stale sessionGeneration rejected cleanly
    client.setSessionGeneration(1);
    const staleRpcErr = await expectRejectedError(client.mutate("doc.save", { title: "Old" }));
    expect(staleRpcErr).toBeInstanceOf(SqliteRpcError);
    expect((staleRpcErr as SqliteRpcError).code).toBe("RPC_STALE_GENERATION");

    await client.close();
    await host2.stop();
    db.close();
  });

  test("ID-only paginated queryEntitiesByAst omits full bodies across RPC and pagehide/pageshow releases & recovers handles", async () => {
    const db = new Database(":memory:");
    const executor = createBunFileExecutor(db);
    await applySqlitePragmas(executor, { journalMode: "DELETE" });
    const replica = new SqliteReplicaStore(executor, "ns_query");

    const spaceId = asSpaceId("spc_rpc_q");
    const entities: StoredSyncEntity[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const id = asDocumentId(`doc_q_${i}`);
      entities.push({
        key: `document:${id}`,
        entityType: "document",
        entityId: id,
        spaceId,
        scopeRootType: "document",
        scopeRootId: id,
        syncSeq: i,
        version: 1,
        updatedAt: `2026-06-0${i}T00:00:00.000Z`,
        data: {
          id,
          spaceId,
          kind: "article",
          visibility: "user",
          title: `Doc ${i}`,
          contentMarkdown: "SUPER_LARGE_BODY_SENTINEL",
          createdAt: `2026-06-0${i}T00:00:00.000Z`,
          updatedAt: `2026-06-0${i}T00:00:00.000Z`,
        },
      });
    }
    await replica.applyEntriesMonotonic(entities);

    const bus = createInMemoryBroadcastBus();
    const lifecycle = createMockLifecycleTarget();
    let handlesReleased = 0;
    let handlesResumed = 0;

    const host = new BrowserTabRpcHost({
      namespace: "ns_query",
      executor,
      replicaStore: replica,
      sessionGeneration: 1,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: lifecycle,
      handleMutation: () => null,
      onSuspendHandles: () => {
        handlesReleased += 1;
      },
      onResumeHandles: () => {
        handlesResumed += 1;
      },
    });
    host.start();

    const client = new BrowserTabRpcClient({
      namespace: "ns_query",
      sessionGeneration: 1,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: lifecycle,
    });
    client.start();

    const ast: ObjectQueryAST = {
      entityTypes: ["document"],
      sort: [{ field: "updated_at", dir: "desc" }],
      limit: 2,
    };
    const scopeFilter: ObjectQueryScopeFilter = { spaceIds: [spaceId] };
    const page1 = await client.queryEntityIdsByAst(ast, scopeFilter);
    expect(page1.entityKeys).toEqual(["document:doc_q_4", "document:doc_q_3"]);
    expect(page1.totalCount).toBe(4);
    expect(page1.hasMore).toBe(true);

    // Assert NO BroadcastChannel response for queryIds carried full body text
    const queryReplies = bus.sentMessages.filter(
      (m) =>
        typeof m.data === "object" &&
        m.data !== null &&
        "kind" in m.data &&
        m.data.kind === "rpc_query_ids_response",
    );
    expect(queryReplies.length).toBe(1);
    expect(JSON.stringify(queryReplies[0])).not.toContain("SUPER_LARGE_BODY_SENTINEL");

    const hydrated = await client.hydrateEntitiesByKeys(page1.entityKeys);
    expect(hydrated.length).toBe(2);

    // Test bfcache pagehide -> release & pageshow (persisted) -> resume
    lifecycle.emit("pagehide", { persisted: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handlesReleased).toBe(1);
    expect(host.isSuspended).toBe(true);

    lifecycle.emit("pageshow", { persisted: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handlesResumed).toBe(1);
    expect(host.isSuspended).toBe(false);

    const pageAfterResume = await client.queryEntityIdsByAst(
      { ...ast, cursor: page1.nextCursor ?? undefined },
      scopeFilter,
    );
    expect(pageAfterResume.entityKeys).toEqual(["document:doc_q_2", "document:doc_q_1"]);

    // Verify relocated WebLocksLeaderElector + SyncNamespaceRegistry from ./browser
    const elector = new WebLocksLeaderElector({
      namespace: "ns_query",
      locks: createMockWebLocks(),
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: lifecycle,
    });
    let leaderFlag = false;
    await elector.start((flag) => {
      leaderFlag = flag;
    });
    expect(leaderFlag).toBe(true);
    await elector.release();

    const registryStorage = new Map<string, string>();
    const registry = new SyncNamespaceRegistry({
      storage: {
        getItem: (k) => registryStorage.get(k) ?? null,
        setItem: (k, v) => {
          registryStorage.set(k, v);
        },
        removeItem: (k) => {
          registryStorage.delete(k);
        },
      },
    });
    registry.setActiveNamespace({
      namespace: "ns_query",
      serverInstanceId: "srv_1",
      serverOrigin: "https://inkade.app",
      workspaceId: asWorkspaceId("ws_1"),
      principalId: "usr_1",
      updatedAt: "2026-06-01T00:00:00.000Z",
    });
    expect(registry.getLastActiveNamespace()?.namespace).toBe("ns_query");

    // Verify worker-safe resolveSyncNamespace matches @inkade/core computeSyncNamespaceId identically
    const resolvedByInstance = (await import("../browser.ts")).resolveSyncNamespace({
      serverInstanceId: "SRV_1",
      serverOrigin: "https://inkade.app/",
      workspaceId: asWorkspaceId("ws_1"),
      principalId: "usr_1",
    });
    expect(resolvedByInstance).toBe(computeSyncNamespaceId("SRV_1", "ws_1", "usr_1"));
    const resolvedByOrigin = (await import("../browser.ts")).resolveSyncNamespace({
      serverInstanceId: "   ",
      serverOrigin: "https://Inkade.App/",
      workspaceId: asWorkspaceId("ws_1"),
      principalId: "usr_1",
    });
    expect(resolvedByOrigin).toBe(computeSyncNamespaceId("https://Inkade.App/", "ws_1", "usr_1"));

    await client.close();
    await host.stop();
    db.close();
  });
});

describe("Task 1.3 @journeyapps/wa-sqlite@2.0.11 WASM budget & SQLite FTS5 integration", () => {
  test("verifies sync wa-sqlite.wasm <= 2 MiB budget and runs FTS5 + PRAGMAs + queryEntityIdsByAst inside real SQLite 3.53.0 WASM", async () => {
    const syncWasmUrl = new URL(
      import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite.wasm"),
    );
    const asyncWasmUrl = new URL(
      import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"),
    );
    const syncWasmFile = Bun.file(fileURLToPath(syncWasmUrl));
    const asyncWasmFile = Bun.file(fileURLToPath(asyncWasmUrl));

    expect(syncWasmFile.size).toBeGreaterThan(500_000);
    expect(syncWasmFile.size).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(asyncWasmFile.size).toBeGreaterThan(syncWasmFile.size);

    const wasmBinary = await syncWasmFile.arrayBuffer();
    const wasmModule: unknown = await SQLiteESMFactorySync({ wasmBinary });
    if (typeof wasmModule !== "object" || wasmModule === null) {
      throw new Error("Failed to load wa-sqlite WASM module");
    }
    const sqlite3 = SQLite.Factory(wasmModule);
    const vfs = new MemoryVFS("inkade-test-mem", wasmModule);
    sqlite3.vfs_register(vfs, true);
    const db = await sqlite3.open_v2(
      "task13.sqlite",
      SQLite.SQLITE_OPEN_CREATE | SQLite.SQLITE_OPEN_READWRITE,
    );

    const wasmExecutor: SqliteExecutor = {
      async exec(sql: string) {
        await sqlite3.exec(db, sql);
      },
      async run(sql: string, params: readonly unknown[] = []) {
        const bound = params.map((p) => (p === undefined ? null : p)) as SQLiteCompatibleType[];
        for await (const stmt of sqlite3.statements(db, sql)) {
          if (bound.length > 0) sqlite3.bind_collection(stmt, bound);
          await sqlite3.step(stmt);
        }
        return { changes: sqlite3.changes(db), lastInsertRowid: sqlite3.last_insert_id(db) };
      },
      async get<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
        const bound = params.map((p) => (p === undefined ? null : p)) as SQLiteCompatibleType[];
        let found: T | null = null;
        for await (const stmt of sqlite3.statements(db, sql)) {
          if (bound.length > 0) sqlite3.bind_collection(stmt, bound);
          if ((await sqlite3.step(stmt)) === SQLite.SQLITE_ROW) {
            const names = sqlite3.column_names(stmt);
            const vals = sqlite3.row(stmt);
            const rec: Record<string, unknown> = {};
            for (let i = 0; i < names.length; i += 1) {
              const col = names[i];
              if (col !== undefined) rec[col] = vals[i];
            }
            found = rec as T;
          }
          break;
        }
        return found;
      },
      async all<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
        const bound = params.map((p) => (p === undefined ? null : p)) as SQLiteCompatibleType[];
        const rows: T[] = [];
        for await (const stmt of sqlite3.statements(db, sql)) {
          if (bound.length > 0) sqlite3.bind_collection(stmt, bound);
          while ((await sqlite3.step(stmt)) === SQLite.SQLITE_ROW) {
            const names = sqlite3.column_names(stmt);
            const vals = sqlite3.row(stmt);
            const rec: Record<string, unknown> = {};
            for (let i = 0; i < names.length; i += 1) {
              const col = names[i];
              if (col !== undefined) rec[col] = vals[i];
            }
            rows.push(rec as T);
          }
        }
        return rows;
      },
    };

    try {
      expect(sqlite3.libversion().startsWith("3.53.")).toBe(true);
      const pragmas = await applySqlitePragmas(wasmExecutor, { journalMode: "DELETE" });
      expect(pragmas.autoVacuum).toBe(2);
      expect(pragmas.foreignKeys).toBe(1);

      const replica = new SqliteReplicaStore(wasmExecutor, "ns_wasm");
      const spaceId = asSpaceId("spc_wasm");
      const docCn = asDocumentId("doc_wasm_cn");
      const docEn = asDocumentId("doc_wasm_en");
      await replica.applyEntriesMonotonic([
        {
          key: `document:${docCn}`,
          entityType: "document",
          entityId: docCn,
          spaceId,
          scopeRootType: "document",
          scopeRootId: docCn,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-06-01T00:00:00.000Z",
          data: {
            id: docCn,
            spaceId,
            kind: "article",
            visibility: "user",
            title: "离线增量同步架构",
            contentMarkdown: "支持中文全文检索与多标签页协同",
            createdAt: "2026-06-01T00:00:00.000Z",
            updatedAt: "2026-06-01T00:00:00.000Z",
          },
        },
        {
          key: `document:${docEn}`,
          entityType: "document",
          entityId: docEn,
          spaceId,
          scopeRootType: "document",
          scopeRootId: docEn,
          syncSeq: 2,
          version: 1,
          updatedAt: "2026-06-02T00:00:00.000Z",
          data: {
            id: docEn,
            spaceId,
            kind: "article",
            visibility: "user",
            title: "Offline SQLite Engine",
            contentMarkdown: "Uses OPFSCoopSyncVFS and IDBBatchAtomicVFS fallback",
            createdAt: "2026-06-02T00:00:00.000Z",
            updatedAt: "2026-06-02T00:00:00.000Z",
          },
        },
      ]);

      const fts = new SqliteFtsSearchIndex(wasmExecutor);
      const cnHits = await fts.searchEnriched("增量同步", { spaceIds: [spaceId] });
      expect(cnHits.map((h) => h.id)).toEqual([docCn]);

      const enHits = await fts.searchEnriched("OPFSCoopSyncVFS", { spaceIds: [spaceId] });
      expect(enHits.map((h) => h.id)).toEqual([docEn]);

      const astIds = await replica.queryEntityIdsByAst(
        { entityTypes: ["document"], q: "增量同步", limit: 10 },
        { spaceIds: [spaceId] },
      );
      expect(astIds.entityKeys).toEqual([`document:${docCn}`]);

      const integrity = await checkSqliteIntegrity(wasmExecutor);
      expect(integrity.ok).toBe(true);
    } finally {
      await sqlite3.close(db);
    }
  });
});

function withPatchedGlobal(
  key: string,
  descriptor: PropertyDescriptor | undefined,
  run: () => Promise<void> | void,
): Promise<void> {
  const prev = Object.getOwnPropertyDescriptor(globalThis, key);
  if (descriptor) {
    Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
  } else {
    Reflect.deleteProperty(globalThis, key);
  }
  return Promise.resolve(run()).finally(() => {
    if (prev) {
      Object.defineProperty(globalThis, key, prev);
    } else {
      Reflect.deleteProperty(globalThis, key);
    }
  });
}

describe("Browser module boundary and resilience coverage", () => {
  test("worker-protocol port close suppresses sends in both directions", async () => {
    const pair1 = createInMemoryWorkerPortPair();
    const received1: unknown[] = [];
    pair1.workerPort.onmessage = (ev) => received1.push(ev.data);
    pair1.clientPort.close?.();
    pair1.clientPort.postMessage({ ping: 1 });
    pair1.workerPort.postMessage({ pong: 1 });
    await Promise.resolve();
    expect(received1).toEqual([]);

    const pair2 = createInMemoryWorkerPortPair();
    const received2: unknown[] = [];
    pair2.clientPort.onmessage = (ev) => received2.push(ev.data);
    pair2.workerPort.close?.();
    pair2.clientPort.postMessage({ ping: 2 });
    pair2.workerPort.postMessage({ pong: 2 });
    await Promise.resolve();
    expect(received2).toEqual([]);
  });

  test("browser quota requestPersistentStorage handles missing navigator, persist fallback, and estimate failures", async () => {
    await withPatchedGlobal("navigator", { value: undefined }, async () => {
      expect(await requestPersistentStorage()).toEqual({ persisted: false });
    });

    await withPatchedGlobal(
      "navigator",
      {
        value: {
          storage: {
            persist: () => Promise.resolve(true),
            estimate: () => Promise.resolve({ usage: 120, quota: 2048 }),
          },
        },
      },
      async () => {
        expect(await requestPersistentStorage()).toEqual({
          persisted: true,
          usageBytes: 120,
          quotaBytes: 2048,
        });
      },
    );

    await withPatchedGlobal(
      "navigator",
      {
        value: {
          storage: {
            persist: () => Promise.reject(new Error("blocked")),
            persisted: () => Promise.resolve(true),
            estimate: () => Promise.reject(new Error("estimate denied")),
          },
        },
      },
      async () => {
        expect(await requestPersistentStorage()).toEqual({ persisted: true });
      },
    );

    await withPatchedGlobal(
      "navigator",
      {
        value: {
          storage: {
            persist: () => Promise.resolve(false),
            persisted: () => Promise.reject(new Error("persisted denied")),
          },
        },
      },
      async () => {
        expect(await requestPersistentStorage()).toEqual({ persisted: false });
      },
    );
  });

  test("opfs-blob-storage validates segments/refs, handles sync access handles, abort on writable failure, and aggregates errors", async () => {
    for (const bad of ["", " padded", ".", "..", "a/b", "a\\b", "a\0b"]) {
      expect(() => validateExternalBlobSegment("namespace", bad)).toThrow(RangeError);
    }

    const { idbFactory } = createInMemoryIdbFactory();
    const idb = createIdbExternalBlobStorage({ idbFactory });
    for (const badRef of ["opfs:a", "idb:/a", "idb:ns/", "idb:onlyns"]) {
      await expectRejectedError(idb.get(badRef));
    }

    // OPFS file handle supporting only createSyncAccessHandle + writable abort on error
    const syncStorageMap = new Map<string, Uint8Array>();
    let abortedReason: unknown = null;
    const customRoot: OpfsDirectoryHandleLike = {
      async getDirectoryHandle() {
        return Promise.resolve(customRoot);
      },
      async getFileHandle(name) {
        if (name === "att_abort") {
          return Promise.resolve({
            name,
            getFile: async () => Promise.resolve({ arrayBuffer: async () => Promise.resolve(new ArrayBuffer(0)) }),
            createWritable: async () =>
              Promise.resolve({
                write: async () => Promise.reject(new Error("disk write failed")),
                close: async () => Promise.resolve(),
                abort: async (reason) => {
                  abortedReason = reason;
                  return Promise.resolve();
                },
              }),
          });
        }
        if (name === "att_none") {
          return Promise.resolve({
            name,
            getFile: async () => Promise.resolve({ arrayBuffer: async () => Promise.resolve(new ArrayBuffer(0)) }),
          });
        }
        return Promise.resolve({
          name,
          getFile: async () => {
            const bytes = syncStorageMap.get(name) ?? new Uint8Array(0);
            return Promise.resolve({ arrayBuffer: async () => Promise.resolve(bytes.slice().buffer) });
          },
          createSyncAccessHandle: async () =>
            Promise.resolve({
              truncate: () => undefined,
              write: (buf) => {
                const view = buf instanceof Uint8Array ? buf : new Uint8Array(buf as ArrayBuffer);
                syncStorageMap.set(name, new Uint8Array(view));
                return view.byteLength;
              },
              flush: () => undefined,
              close: () => undefined,
            }),
        });
      },
      async removeEntry(name) {
        if (name === "att_missing") {
          const err = new Error("missing");
          err.name = "NotFoundError";
          throw err;
        }
        if (name === "att_perm") {
          const err = new Error("perm");
          err.name = "NoModificationAllowedError";
          throw err;
        }
        return Promise.resolve();
      },
    };

    const opfsSync = createOpfsExternalBlobStorage({ getRoot: async () => Promise.resolve(customRoot) });
    const syncRef = await opfsSync.put("ns_s", asAttachmentId("att_sync"), new Uint8Array([5, 6, 7]));
    expect(Array.from(await opfsSync.get(syncRef))).toEqual([5, 6, 7]);
    await expectRejectedError(opfsSync.put("ns_s", asAttachmentId("att_abort"), new Uint8Array([1])));
    expect(abortedReason).toBeInstanceOf(Error);
    await expectRejectedError(opfsSync.put("ns_s", asAttachmentId("att_none"), new Uint8Array([1])));

    // delete & clearNamespace ignore NotFoundError and rethrow non-NotFoundError
    await opfsSync.delete("opfs:inkade-blobs/ns_s/att_missing");
    await expectRejectedError(opfsSync.delete("opfs:inkade-blobs/ns_s/att_perm"));
    await opfsSync.clearNamespace("att_missing");
    await expectRejectedError(opfsSync.clearNamespace("att_perm"));

    // createBrowserExternalBlobStorage mode="idb" + clearNamespace AggregateError when both fail
    const failingIdbFactory = createInMemoryIdbFactory({
      failOpenFor: new Set(["inkade-blobs-att_perm"]),
    }).idbFactory;
    const browserIdbMode = createBrowserExternalBlobStorage({
      mode: "idb",
      opfs: { getRoot: async () => Promise.resolve(customRoot) },
      idb: { idbFactory },
    });
    const idbModeRef = await browserIdbMode.put("ns_idbm", asAttachmentId("att_im"), new Uint8Array([9]));
    expect(idbModeRef.startsWith("idb:")).toBe(true);
    await browserIdbMode.clearNamespace("ns_idbm");

    const failingBrowserStorage = createBrowserExternalBlobStorage({
      mode: "idb",
      opfs: { getRoot: async () => Promise.resolve(customRoot) },
      idb: { idbFactory: failingIdbFactory },
    });
    const aggErr = await expectRejectedError(failingBrowserStorage.clearNamespace("att_perm"));
    expect(aggErr).toBeInstanceOf(AggregateError);

    // Unsupported ref prefix throws synchronously
    expect(() => browserIdbMode.get("s3:bad/ref")).toThrow(
      /Unsupported external blob storage ref prefix/,
    );
    await withPatchedGlobal("navigator", { value: undefined }, async () => {
      await expectRejectedError(createOpfsExternalBlobStorage().put("ns", asAttachmentId("att_x"), new Uint8Array([1])));
    });
  });

  test("BrowserSqliteExecutor transactions, invalid worker messages, Worker host error/tx edge cases, and wa-sqlite-backend fallbacks", async () => {
    const { clientPort, workerPort } = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(workerPort, {
      probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
      openSyncOpfsBackend: (opts) => {
        const currentDb = new Database(":memory:");
        return finalizeBrowserSqliteBackend(
          createBunFileExecutor(currentDb),
          {
            namespace: opts.namespace,
            sessionGeneration: opts.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "3.53.0",
            sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
            closeHandle: async () => Promise.resolve(currentDb.close()),
          },
          opts,
        );
      },
    });

    const executor = new BrowserSqliteExecutor({
      port: clientPort,
      openOptions: { namespace: "ns_exec", sessionGeneration: 3 },
    });
    try {
      // Malformed responses are ignored without crashing
      clientPort.onmessage?.({ data: null });
      clientPort.onmessage?.({ data: { id: "x", ok: true } });
      clientPort.onmessage?.({ data: { id: 999, ok: true, result: null } });

      // Worker ignores malformed requests & rejects reopen before initial open
      workerPort.onmessage?.({ data: null });
      workerPort.onmessage?.({ data: { id: 1, kind: 123 } });

      const unopenedPair = createInMemoryWorkerPortPair();
      const detachUnopened = attachWaSqliteWorkerHost(unopenedPair.workerPort, {
        probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
      });
      const reopenBeforeOpenMsg = await new Promise<unknown>((resolve) => {
        unopenedPair.clientPort.onmessage = (event) => {
          resolve(event.data);
        };
        unopenedPair.clientPort.postMessage({ id: 77, kind: "reopen" });
      });
      expect(reopenBeforeOpenMsg).toMatchObject({ ok: false });
      detachUnopened();

      const info = await executor.open();
      expect(info.sessionGeneration).toBe(3);
      expect(executor.getDriverInfo()?.namespace).toBe("ns_exec");

      // Stale generation open & reopen reject
      await expectRejectedError(executor.open({ sessionGeneration: 2 }));
      await expectRejectedError(executor.reopen({ sessionGeneration: 2 }));
      await executor.reopen({ sessionGeneration: 3 });

      // Non-transactional exec/run/get/all + transactional exec/run/get/all + rollback
      await executor.exec("CREATE TABLE IF NOT EXISTS t_exec (id TEXT PRIMARY KEY, val INTEGER)");
      await executor.run("INSERT INTO t_exec (id, val) VALUES (?, ?)", ["row1", 10]);
      expect(await executor.get<{ val: number }>("SELECT val FROM t_exec WHERE id = ?", ["row1"])).toEqual({
        val: 10,
      });
      expect(await executor.all<{ id: string }>("SELECT id FROM t_exec")).toEqual([{ id: "row1" }]);

      await executor.transaction(async (tx) => {
        await tx.exec("INSERT INTO t_exec (id, val) VALUES ('row2', 20)");
        await tx.run("UPDATE t_exec SET val = ? WHERE id = ?", [25, "row2"]);
        expect(await tx.get<{ val: number }>("SELECT val FROM t_exec WHERE id = ?", ["row2"])).toEqual({
          val: 25,
        });
        expect(await tx.all<{ id: string }>("SELECT id FROM t_exec ORDER BY id")).toHaveLength(2);
      });

      // Rollback preserves prior committed rows
      await expectRejectedError(
        executor.transaction(async (tx) => {
          await tx.run("INSERT INTO t_exec (id, val) VALUES ('row3', 30)");
          throw new Error("tx abort");
        }),
      );
      expect(await executor.get("SELECT id FROM t_exec WHERE id = 'row3'")).toBeNull();

      // Hydrated RPC error variants
      const rawClientPort = clientPort;
      const customErrPromise = executor.exec("SELECT 1");
      // Direct worker tx_commit/tx_rollback/unknown txId edge checks via a fresh port
      const pairExtra = createInMemoryWorkerPortPair();
      const detachExtra = attachWaSqliteWorkerHost(pairExtra.workerPort, {
        probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
        openSyncOpfsBackend: (opts) => {
          if (opts.namespace === "ns_str_throw") {
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
            return Promise.reject("string error from open");
          }
          const d = new Database(":memory:");
          return finalizeBrowserSqliteBackend(
            createBunFileExecutor(d),
            {
              namespace: opts.namespace,
              sessionGeneration: opts.sessionGeneration ?? 1,
              vfsKind: "opfs",
              wasmKind: "sync",
              fallbackReason: null,
              sqliteVersion: "3.53.0",
              sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
              closeHandle: async () => Promise.resolve(d.close()),
            },
            opts,
          );
        },
      });
      const extraReplies = new Map<
        number,
        { id: number; ok: boolean; result?: unknown; error?: { name: string; code?: string } }
      >();
      const extraWaiters = new Map<number, () => void>();
      pairExtra.clientPort.onmessage = (ev) => {
        const msg = ev.data as {
          id: number;
          ok: boolean;
          result?: unknown;
          error?: { name: string; code?: string };
        };
        extraReplies.set(msg.id, msg);
        const resolve = extraWaiters.get(msg.id);
        if (resolve) {
          extraWaiters.delete(msg.id);
          resolve();
        }
      };
      const sendRaw = async (id: number, payload: Record<string, unknown>) => {
        await new Promise<void>((resolve) => {
          extraWaiters.set(id, resolve);
          pairExtra.clientPort.postMessage({ id, ...payload });
        });
        return extraReplies.get(id);
      };
      const r1 = await sendRaw(1, { kind: "open", options: { namespace: "ns_str_throw", preferredVfs: "opfs" } });
      expect(r1?.error?.name).toBe("Error");
      const r2 = await sendRaw(2, { kind: "open", options: { namespace: "ns_extra" } });
      expect(r2?.ok).toBe(true);
      const r3 = await sendRaw(3, { kind: "tx_begin" });
      expect(r3?.ok).toBe(true);
      const activeTxId = (r3?.result as { txId?: string } | undefined)?.txId ?? "tx_1";
      expect((await sendRaw(4, { kind: "tx_begin" }))?.ok).toBe(false);
      expect((await sendRaw(5, { kind: "run", sql: "SELECT 1", txId: "tx_missing" }))?.ok).toBe(false);
      expect((await sendRaw(6, { kind: "tx_commit", txId: "tx_missing" }))?.ok).toBe(false);
      expect((await sendRaw(7, { kind: "tx_rollback", txId: "tx_missing" }))?.ok).toBe(true);
      expect((await sendRaw(8, { kind: "tx_rollback", txId: activeTxId }))?.ok).toBe(true);
      expect((await sendRaw(9, { kind: "incremental_vacuum", pages: 10 }))?.ok).toBe(true);
      expect((await sendRaw(10, { kind: "close" }))?.ok).toBe(true);
      detachExtra();

      await customErrPromise;
      await executor.incrementalVacuum(10);
      await executor.close();
      expect(rawClientPort).toBe(clientPort);
    } finally {
      executor.dispose();
      detach();
    }

    // Dispose rejects pending requests and subsequent calls
    const deadPair = createInMemoryWorkerPortPair();
    const deadExec = new BrowserSqliteExecutor({
      port: deadPair.clientPort,
      openOptions: { namespace: "ns_dead" },
    });
    const pendingCall = deadExec.exec("SELECT 1");
    deadExec.dispose();
    await expectRejectedError(pendingCall);
    await expectRejectedError(deadExec.exec("SELECT 1"));

    // wa-sqlite-backend probing & fallback paths
    await withPatchedGlobal("navigator", { value: undefined }, async () => {
      const probeMissing = await defaultProbeOpfsSync();
      expect(probeMissing.ok).toBe(false);
    });
    const probeNoSync = await defaultProbeOpfsSync(async () =>
      Promise.resolve({
        getDirectoryHandle: async () => Promise.reject(new Error("unused")),
        getFileHandle: async (name) =>
          Promise.resolve({
            name,
            getFile: async () => Promise.resolve({ arrayBuffer: async () => Promise.resolve(new ArrayBuffer(0)) }),
          }),
        removeEntry: async () => Promise.resolve(),
      }),
    );
    expect(probeNoSync.ok).toBe(false);

    const probeOk = await defaultProbeOpfsSync(async () =>
      Promise.resolve({
        getDirectoryHandle: async () => Promise.reject(new Error("unused")),
        getFileHandle: async (name) =>
          Promise.resolve({
            name,
            getFile: async () => Promise.resolve({ arrayBuffer: async () => Promise.resolve(new ArrayBuffer(0)) }),
            createSyncAccessHandle: async () =>
              Promise.resolve({
                truncate: () => undefined,
                write: () => 0,
                flush: () => undefined,
                close: () => undefined,
              }),
          }),
        removeEntry: async () => Promise.resolve(),
      }),
    );
    expect(probeOk.ok).toBe(true);

    // preferredVfs: "idb", "opfs" unavailable, "opfs" non-security error, "auto" probe fail
    const makeAsyncBackend = (opts: BrowserSqliteOpenOptions, reason: string) => {
      const idbDb = new Database(":memory:");
      return finalizeBrowserSqliteBackend(
        createBunFileExecutor(idbDb),
        {
          namespace: opts.namespace,
          sessionGeneration: opts.sessionGeneration ?? 1,
          vfsKind: "idb",
          wasmKind: "async",
          fallbackReason: reason,
          sqliteVersion: "3.53.0",
          sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
          closeHandle: async () => Promise.resolve(idbDb.close()),
        },
        opts,
      );
    };
    const prefIdb = await openBrowserSqliteBackend(
      {
        namespace: "ns_pref_idb",
        preferredVfs: "idb",
        fallbackReason: "Main-thread OPFS unavailable (SecurityError): restricted",
      },
      { openAsyncIdbBackend: makeAsyncBackend },
    );
    expect(prefIdb.info.vfsKind).toBe("idb");
    const diagEmpty = await prefIdb.inspectDiagnostics();
    expect(diagEmpty.syncMeta).toBeNull();
    expect(diagEmpty.fallbackReason).toBe("Main-thread OPFS unavailable (SecurityError): restricted");
    expect(diagEmpty.outboxMutations).toEqual([]);
    expect(diagEmpty.pendingBlobs).toEqual([]);
    expect(diagEmpty.rpcDedup).toEqual([]);
    await prefIdb.close();

    await expectRejectedError(
      openBrowserSqliteBackend(
        { namespace: "ns_opfs_unavail", preferredVfs: "opfs" },
        { probeOpfsSync: async () => Promise.resolve({ ok: false, reason: "no opfs" }) },
      ),
    );
    await expectRejectedError(
      openBrowserSqliteBackend(
        { namespace: "ns_opfs_nonsec", preferredVfs: "opfs" },
        {
          probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
          openSyncOpfsBackend: () => Promise.reject(new Error("boom")),
        },
      ),
    );
    const autoFallback = await openBrowserSqliteBackend(
      { namespace: "ns_auto_fb", preferredVfs: "auto" },
      {
        probeOpfsSync: async () => Promise.resolve({ ok: false, reason: "probe false" }),
        openAsyncIdbBackend: makeAsyncBackend,
      },
    );
    expect(autoFallback.info.fallbackReason).toBe("probe false");
    await autoFallback.close();

    // collectSqliteDiagnostics with protocolVersion/workspaceSchemaVersion and destroy getOpfsRoot throw
    const diagDb = new Database(":memory:");
    const diagExec = createBunFileExecutor(diagDb);
    await initializeSqliteSyncSchema(diagExec);
    await diagExec.run(
      `INSERT INTO local_replica_meta (key, meta_json) VALUES ('primary', ?)`,
      [JSON.stringify({ syncEpoch: "ep", lastSeq: 3, bootstrapComplete: false, bootstrapPhase: "hot", protocolVersion: LOCAL_SYNC_STORAGE_VERSION, workspaceSchemaVersion: 2 })],
    );
    const largeMarkdown = "x".repeat(33_500);
    await diagExec.run(
      `INSERT INTO local_outbox_mutations (mutation_id, client_id, client_seq, partition_key, depends_on_json, op_json, status, retry_count, next_retry_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "mut_d1",
        "cli_d",
        1,
        "document:doc_d1",
        "[]",
        JSON.stringify({ op: "prose.patch", documentId: "doc_d1", contentMarkdown: largeMarkdown }),
        "pending",
        0,
        0,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
        "mut_d2",
        "cli_d",
        2,
        "task:tsk_d2",
        "[]",
        "{malformed",
        "conflict",
        1,
        0,
        "2026-01-01T00:00:01.000Z",
        "2026-01-01T00:00:01.000Z",
      ],
    );
    await diagExec.run(
      `INSERT INTO local_pending_blobs (attachment_id, document_id, filename, mime_type, byte_size, sha256, bytes_blob, blob_storage_ref, status, created_at, orphaned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "att_d1",
        "doc_d1",
        "big.png",
        "image/png",
        2_000_000,
        "a".repeat(64),
        new Uint8Array(0),
        "opfs:inkade-blobs/ns_d/att_d1",
        "pending_upload",
        "2026-01-01T00:00:00.000Z",
        null,
      ],
    );
    await diagExec.run(
      `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at) VALUES (?, ?, ?, ?)`,
      ["req_d1", 1, '{"ok":true}', 12345],
    );
    const fullDiag = await collectSqliteDiagnostics(diagExec, {
      namespace: "ns_d",
      sessionGeneration: 1,
      vfsKind: "opfs",
      wasmKind: "sync",
      journalMode: "DELETE",
      pragmas: { foreignKeys: 1, autoVacuum: 2, cacheSize: -8000, tempStore: 2, journalMode: "delete", synchronous: 1 },
      fallbackReason: null,
      sqliteVersion: "3.53.0",
      sqliteFilename: "inkade-sync-ns_d.sqlite",
    });
    expect(fullDiag.fallbackReason).toBeNull();
    expect(fullDiag.pageStats.pageSize).toBeGreaterThan(0);
    expect(fullDiag.pageStats.pageCount).toBeGreaterThan(0);
    expect(fullDiag.pageStats.freelistCount).toBeGreaterThanOrEqual(0);
    expect(fullDiag.syncMeta?.protocolVersion).toBe(LOCAL_SYNC_STORAGE_VERSION);
    expect(fullDiag.syncMeta?.workspaceSchemaVersion).toBe(2);
    expect(fullDiag.outboxMutations).toHaveLength(2);
    expect(fullDiag.outboxMutations[0]?.opKind).toBe("prose.patch");
    expect(fullDiag.outboxMutations[0]?.entityId).toBe("doc_d1");
    expect(fullDiag.outboxMutations[0]?.byteSize).toBeGreaterThan(33_500);
    expect("opSummary" in (fullDiag.outboxMutations[0] ?? {})).toBe(false);
    expect("kind" in (fullDiag.outboxMutations[0] ?? {})).toBe(false);
    expect(fullDiag.outboxMutations[1]?.opKind).toBe("unknown");
    expect(fullDiag.outboxMutations[1]?.entityId).toBe("tsk_d2");
    expect(fullDiag.pendingBlobs).toEqual([
      {
        attachmentId: "att_d1",
        documentId: "doc_d1",
        status: "pending_upload",
        byteSize: 2_000_000,
        blobStorageRef: "opfs:inkade-blobs/ns_d/att_d1",
        orphanedAt: null,
      },
    ]);
    expect(fullDiag.rpcDedup).toEqual([
      { requestId: "req_d1", sessionGeneration: 1, createdAt: 12345 },
    ]);
    diagDb.close();

    const destroyRootErr = await destroyBrowserNamespaceStorage("ns_d", 1, {
      getOpfsRoot: () => Promise.reject(new Error("root unavailable")),
      idbFactory: null,
      cacheStorage: null,
    });
    expect(destroyRootErr.ok).toBe(false);
    expect(destroyRootErr.errors[0]).toContain("OPFS getOpfsRoot failed");

    // Transient NoModificationAllowedError recovers on retry; persistent lock fails loudly
    let transientCalls = 0;
    const heldTransientRoot: OpfsDirectoryHandleLike = {
      getDirectoryHandle: async () => Promise.reject(Object.assign(new Error("missing"), { name: "NotFoundError" })),
      getFileHandle: async () => Promise.reject(Object.assign(new Error("missing"), { name: "NotFoundError" })),
      removeEntry: async () => {
        transientCalls += 1;
        if (transientCalls === 1) {
          return Promise.reject(Object.assign(new Error("briefly held"), { name: "NoModificationAllowedError" }));
        }
        return Promise.resolve();
      },
    };
    const heldRecovered = await destroyBrowserNamespaceStorage("ns_held_ok", 1, {
      getOpfsRoot: async () => Promise.resolve(heldTransientRoot),
      idbFactory: null,
      cacheStorage: null,
    });
    expect(heldRecovered.ok).toBe(true);
    expect(transientCalls).toBe(5);

    const heldForeverRoot: OpfsDirectoryHandleLike = {
      getDirectoryHandle: async () => Promise.reject(Object.assign(new Error("missing"), { name: "NotFoundError" })),
      getFileHandle: async () => Promise.reject(Object.assign(new Error("missing"), { name: "NotFoundError" })),
      removeEntry: async () => Promise.reject(Object.assign(new Error("still locked"), { name: "InvalidStateError" })),
    };
    const heldFailed = await destroyBrowserNamespaceStorage("ns_held_fail", 1, {
      getOpfsRoot: async () => Promise.resolve(heldForeverRoot),
      idbFactory: null,
      cacheStorage: null,
    });
    expect(heldFailed.ok).toBe(false);
    expect(heldFailed.errors[0]).toContain("InvalidStateError");
  });

  test("WebLocksLeaderElector, SyncNamespaceRegistry, migrateOutboxBetweenNamespaces, and BrowserTabRpc edge cases", async () => {
    const bus = createInMemoryBroadcastBus();
    const locks = createMockWebLocks();
    const life1 = createMockLifecycleTarget();
    const life2 = createMockLifecycleTarget();
    const tab1Msgs: LeaderElectionEvent[] = [];
    const tab2Msgs: LeaderElectionEvent[] = [];
    const tab2Leaders: boolean[] = [];

    const tab1 = new WebLocksLeaderElector({
      namespace: "ns_el",
      locks,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: life1,
    });
    let tab2Hidden = 0;
    let tab2Shown = 0;
    const tab2 = new WebLocksLeaderElector({
      namespace: "ns_el",
      locks,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: life2,
      onPageHide: () => {
        tab2Hidden += 1;
      },
      onPageShowPersisted: () => {
        tab2Shown += 1;
      },
    });

    // broadcast before start is a safe no-op
    tab1.broadcast({ type: "sync_poke", sourceClientId: "c0" });
    await tab1.start(() => undefined, (evt) => tab1Msgs.push(evt));
    await tab2.start((isLeader) => tab2Leaders.push(isLeader), (evt) => tab2Msgs.push(evt));
    expect(tab1.isLeader).toBe(true);
    expect(tab2.isLeader).toBe(false);

    tab1.broadcast({ type: "sync_poke", sourceClientId: "c1" });
    await new Promise((r) => setTimeout(r, 10));
    expect(tab2Msgs).toEqual([{ type: "sync_poke", sourceClientId: "c1" }]);
    expect(tab1Msgs).toEqual([]);

    // Release hands leadership to tab2; bfcache pagehide/pageshow cycles cleanly
    await tab1.release();
    await new Promise((r) => setTimeout(r, 10));
    expect(tab2.isLeader).toBe(true);
    expect(tab2Leaders).toEqual([true]);

    life2.emit("pageshow", { persisted: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(tab2Shown).toBe(0);

    life2.emit("pagehide", { persisted: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(tab2Hidden).toBe(1);
    expect(tab2.isLeader).toBe(false);

    life2.emit("pageshow", { persisted: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(tab2Shown).toBe(1);
    expect(tab2.isLeader).toBe(true);

    // Double start re-acquires cleanly; fallback locks=null works
    await tab2.start(() => undefined);
    await tab2.release();

    const errors: unknown[] = [];
    const errElector = new WebLocksLeaderElector({
      namespace: "ns_el_err",
      locks: {
        request: () => Promise.reject(new Error("WebLock broken")),
      },
      broadcastChannelFactory: () => ({
        onmessage: null,
        postMessage: () => {
          throw new Error("BC closed");
        },
        close: () => undefined,
      }),
      lifecycleTarget: null,
      onError: (err) => errors.push(err),
    });
    await errElector.start(() => undefined);
    errElector.broadcast({ type: "sync_poke", sourceClientId: "c" });
    await errElector.release();
    expect(errors.length).toBe(2);

    // Default environment resolution paths
    await withPatchedGlobal(
      "localStorage",
      {
        get() {
          throw new Error("SecurityError sandboxed iframe");
        },
      },
      () => {
        const sandboxedReg = new SyncNamespaceRegistry();
        expect(sandboxedReg.getLastActiveNamespace()).toBeNull();
        sandboxedReg.removeNamespace("x");
      },
    );

    const backingMap = new Map<string, string>();
    const reg = new SyncNamespaceRegistry({
      storage: {
        getItem: (k) => backingMap.get(k) ?? null,
        setItem: (k, v) => {
          backingMap.set(k, v);
        },
        removeItem: (k) => {
          backingMap.delete(k);
        },
      },
    });
    backingMap.set("inkade:sync:last_active_namespace", "{corrupt");
    backingMap.set("inkade:sync:known_namespaces", JSON.stringify([{ bad: true }, { namespace: "" }]));
    expect(reg.getLastActiveNamespace()).toBeNull();
    expect(reg.findNamespacesByServerInstanceId("")).toEqual([]);
    reg.removeNamespace("missing");

    // Migrate outbox between SQLite namespaces + same-namespace no-op
    const dbSrc = new Database(":memory:");
    const dbDst = new Database(":memory:");
    const execSrc = createBunFileExecutor(dbSrc);
    const execDst = createBunFileExecutor(dbDst);
    await initializeSqliteSyncSchema(execSrc);
    await initializeSqliteSyncSchema(execDst);
    const srcOutbox = new SqliteOutboxStore(execSrc, "ns_mig_src");
    const dstOutbox = new SqliteOutboxStore(execDst, "ns_mig_dst");
    expect(await migrateOutboxBetweenNamespaces(srcOutbox, srcOutbox)).toEqual({
      movedMutations: 0,
      movedDeadLetters: 0,
      movedBlobs: 0,
    });
    await srcOutbox.enqueue({
      mutationId: "mut_mig_1",
      clientId: "c1",
      clientSeq: await srcOutbox.nextClientSeq(),
      partitionKey: "doc:1",
      dependsOn: [],
      op: { op: "object.lifecycle", entityType: "document", entityId: asDocumentId("doc_1"), transition: "archive" },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await srcOutbox.putPendingBlob({
      attachmentId: asAttachmentId("att_mig_1"),
      documentId: null,
      filename: "a.bin",
      mimeType: "application/octet-stream",
      byteSize: 2,
      sha256: "a".repeat(64),
      bytes: new Uint8Array([1, 2]),
      status: "pending_upload",
      createdAt: "2026-01-01T00:00:00.000Z",
      orphanedAt: null,
    });
    await srcOutbox.appendDiagnostic({
      id: "d1",
      timestamp: "2026-01-01T00:00:00.000Z",
      level: "info",
      phase: "storage",
      message: "mig",
    });
    const migRes = await migrateOutboxBetweenNamespaces(srcOutbox, dstOutbox);
    expect(migRes).toEqual({ movedMutations: 1, movedDeadLetters: 0, movedBlobs: 1 });
    expect(await srcOutbox.getPendingCount()).toBe(0);
    dbSrc.close();
    dbDst.close();

    // BrowserTabRpc error responses & suspended/non-leader guards
    const rpcDb = new Database(":memory:");
    const rpcExec = createBunFileExecutor(rpcDb);
    await initializeSqliteSyncSchema(rpcExec);
    const rpcReplica = new SqliteReplicaStore(rpcExec, "ns_tab_edge");
    const rpcBus = createInMemoryBroadcastBus();
    const rpcLife = createMockLifecycleTarget();
    let isLeaderFlag = true;
    const rpcHost = new BrowserTabRpcHost({
      namespace: "ns_tab_edge",
      executor: rpcExec,
      replicaStore: {
        queryEntityIdsByAst: () => Promise.reject(new Error("query boom")),
        getEntitiesByKeys: () => Promise.reject(new Error("hydrate boom")),
      },
      sessionGeneration: 2,
      isLeader: () => isLeaderFlag,
      broadcastChannelFactory: rpcBus.factory,
      lifecycleTarget: rpcLife,
      handleMutation: () => ({ ok: true }),
    });
    const rpcClient = new BrowserTabRpcClient({
      namespace: "ns_tab_edge",
      sessionGeneration: 2,
      requestTimeoutMs: 40,
      maxRetries: 0,
      broadcastChannelFactory: rpcBus.factory,
      lifecycleTarget: rpcLife,
    });
    rpcHost.start();
    rpcClient.start();
    await expectRejectedError(rpcClient.queryEntityIdsByAst({ entityTypes: ["document"], limit: 50 }, {}));
    await expectRejectedError(rpcClient.hydrateEntitiesByKeys(["document:d1"]));
    isLeaderFlag = false;
    await expectRejectedError(rpcClient.mutate("doc.save", {}));
    isLeaderFlag = true;
    rpcHost.setSessionGeneration(2);
    expect(rpcHost.getSessionGeneration()).toBe(2);
    rpcHost.replaceBackend(rpcExec, rpcReplica);
    await rpcClient.close();
    await rpcHost.stop();
    rpcDb.close();
  });

  test("Wave 2B browser resilience: OPFS sync WASM backend, IDB/RPC error hydration, leader epochs, and registry matrix", async () => {
    // 1. opfs-blob-storage: parseIdbRef boundaries & global navigator/indexedDB resolution
    const { idbFactory } = createInMemoryIdbFactory();
    const idbStore = createIdbExternalBlobStorage({ idbFactory });
    await expectRejectedError(idbStore.get("idb:noslash"));
    await expectRejectedError(idbStore.get("idb:/leadingslash"));
    await expectRejectedError(idbStore.get("idb:trailingslash/"));

    const globalOpfsRoot = new MockOpfsDirectory("root");
    await withPatchedGlobal("navigator", { value: { storage: {} } }, async () => {
      await expectRejectedError(createOpfsExternalBlobStorage().put("ns_g", asAttachmentId("att_g1"), new Uint8Array([1])));
    });
    await withPatchedGlobal(
      "navigator",
      { value: { storage: { getDirectory: () => Promise.resolve(globalOpfsRoot) } } },
      async () => {
        const ref = await createOpfsExternalBlobStorage().put("ns_g", asAttachmentId("att_g2"), new Uint8Array([3, 4]));
        expect(await createOpfsExternalBlobStorage().get(ref)).toEqual(new Uint8Array([3, 4]));
      },
    );
    await withPatchedGlobal("indexedDB", { value: undefined }, async () => {
      await expectRejectedError(createIdbExternalBlobStorage().put("ns_g", asAttachmentId("att_g3"), new Uint8Array([1])));
    });
    await withPatchedGlobal("indexedDB", { value: idbFactory }, async () => {
      const ref = await createIdbExternalBlobStorage().put("ns_g", asAttachmentId("att_g4"), new Uint8Array([7]));
      expect(await createIdbExternalBlobStorage().get(ref)).toEqual(new Uint8Array([7]));
      await createBrowserExternalBlobStorage({
        mode: "opfs",
        opfs: { getRoot: () => Promise.resolve(globalOpfsRoot) },
      }).clearNamespace("ns_g");
    });

    // 2. wa-sqlite-worker error code serialization & non-Abort rollback teardown + browser-sqlite-executor txId/hydrateRpcError
    const errPair = createInMemoryWorkerPortPair();
    const errDb = new Database(":memory:");
    const baseErrExec = createBunFileExecutor(errDb);
    const wrappedErrExec: SqliteExecutor = {
      exec: (s) => baseErrExec.exec(s),
      run: (s, p) => baseErrExec.run(s, p),
      get: (s, p) => baseErrExec.get(s, p),
      all: (s, p) => baseErrExec.all(s, p),
      transaction: async (fn) => {
        try {
          return baseErrExec.transaction ? await baseErrExec.transaction(fn) : fn(baseErrExec);
        } catch {
          throw new Error("Non-abort rollback failure");
        }
      },
    };
    const detachErrHost = attachWaSqliteWorkerHost(errPair.workerPort, {
      probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
      openSyncOpfsBackend: (opts) =>
        finalizeBrowserSqliteBackend(
          wrappedErrExec,
          {
            namespace: opts.namespace,
            sessionGeneration: opts.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "3.53.0",
            sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
            closeHandle: async () => Promise.resolve(),
          },
          opts,
        ),
    });
    const sentMessages: Record<string, unknown>[] = [];
    const trackedPort: typeof errPair.clientPort = {
      postMessage: (msg) => {
        if (typeof msg === "object" && msg !== null) {
          sentMessages.push(msg as Record<string, unknown>);
        }
        errPair.clientPort.postMessage(msg);
      },
      set onmessage(handler) {
        errPair.clientPort.onmessage = handler;
      },
      get onmessage() {
        return errPair.clientPort.onmessage;
      },
      start: () => errPair.clientPort.start?.(),
    };
    const trackedExec = new BrowserSqliteExecutor({ port: trackedPort, openOptions: { namespace: "ns_tr" } });
    await trackedExec.open();
    await trackedExec.exec("CREATE TABLE IF NOT EXISTS m_t (k TEXT, v INT)");
    await trackedExec.run("INSERT INTO m_t VALUES (?, ?)", ["k1", 1]);
    await trackedExec.get("SELECT v FROM m_t WHERE k = ?", ["k1"]);
    await trackedExec.all("SELECT k FROM m_t WHERE k = ?", ["k1"]);
    expect(sentMessages.some((m) => m.kind === "run" && "txId" in m)).toBe(false);
    await trackedExec.transaction(async (tx) => {
      await tx.exec("SELECT 1");
      await tx.run("INSERT INTO m_t VALUES (?, ?)", ["k2", 2]);
      await tx.get("SELECT v FROM m_t WHERE k = ?", ["k2"]);
      await tx.all("SELECT k FROM m_t");
    });
    expect(sentMessages.some((m) => m.kind === "run" && typeof m.txId === "string")).toBe(true);
    expect(sentMessages.some((m) => m.kind === "get" && typeof m.txId === "string")).toBe(true);
    expect(sentMessages.some((m) => m.kind === "all" && typeof m.txId === "string")).toBe(true);

    // Non-abort rollback throws through tx_rollback; hydrateRpcError handles numeric/expired/stale/empty-name errors
    await expectRejectedError(
      trackedExec.transaction(() => {
        throw new Error("trigger rollback");
      }),
    );

    // Inject synthetic error responses on a hostless port so hydrateRpcError handles all code/name variants race-free
    const synthPair = createInMemoryWorkerPortPair();
    let onSynthPosted: ((id: number) => void) | null = null;
    const synthExec = new BrowserSqliteExecutor({
      port: {
        postMessage: (m) => {
          synthPair.clientPort.postMessage(m);
          if (typeof m === "object" && m !== null && "id" in m && typeof m.id === "number") {
            const notify = onSynthPosted;
            onSynthPosted = null;
            notify?.(m.id);
          }
        },
        set onmessage(h) {
          synthPair.clientPort.onmessage = h;
        },
        get onmessage() {
          return synthPair.clientPort.onmessage;
        },
      },
      openOptions: { namespace: "ns_synth" },
    });
    const injectRpcError = async (error: { name: string; message: string; code?: string }) => {
      const idPromise = new Promise<number>((resolve) => {
        onSynthPosted = resolve;
      });
      const p = synthExec.exec("SELECT 1");
      const lastId = await idPromise;
      synthPair.clientPort.onmessage?.({ data: { id: lastId, ok: false, error } });
      return expectRejectedError(p);
    };
    const expiredErr = await injectRpcError({ name: "", message: "expired", code: "RPC_REQUEST_EXPIRED" });
    expect(expiredErr).toBeInstanceOf(SqliteRpcError);
    const staleErr = await injectRpcError({ name: "", message: "stale", code: "RPC_STALE_GENERATION" });
    expect(staleErr).toBeInstanceOf(SqliteRpcError);
    const plainEmptyName = await injectRpcError({ name: "", message: "plain boom" });
    expect((plainEmptyName as Error).name).toBe("Error");
    synthExec.dispose();

    trackedExec.dispose();
    detachErrHost();
    errDb.close();

    // 3. worker serializeWorkerError code variants over real host dispatch
    const codePair = createInMemoryWorkerPortPair();
    const detachCodeHost = attachWaSqliteWorkerHost(codePair.workerPort, {
      probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
      openSyncOpfsBackend: (opts) => {
        if (opts.namespace === "ns_c404") return Promise.reject(Object.assign(new Error("nf"), { code: 404 }));
        if (opts.namespace === "ns_c0") return Promise.reject(Object.assign(new Error("z"), { code: 0 }));
        return Promise.reject(Object.assign(new Error("bc"), { code: true }));
      },
    });
    const codeReplies = new Map<number, { id: number; ok: boolean; error?: { code?: string; name: string } }>();
    codePair.clientPort.onmessage = (ev) => {
      const d = ev.data as { id: number; ok: boolean; error?: { code?: string; name: string } };
      codeReplies.set(d.id, d);
    };
    codePair.clientPort.postMessage({ id: 1, kind: "open", options: { namespace: "ns_c404", preferredVfs: "opfs" } });
    codePair.clientPort.postMessage({ id: 2, kind: "open", options: { namespace: "ns_c0", preferredVfs: "opfs" } });
    codePair.clientPort.postMessage({ id: 3, kind: "open", options: { namespace: "ns_ctrue", preferredVfs: "opfs" } });
    await new Promise((r) => setTimeout(r, 15));
    expect(codeReplies.get(1)?.error?.code).toBe("404");
    expect(codeReplies.get(2)?.error?.code).toBe("0");
    expect("code" in (codeReplies.get(3)?.error ?? {})).toBe(false);
    detachCodeHost();

    // 4. REAL OPFSCoopSyncVFS + wa-sqlite.wasm through openBrowserSqliteBackend (covers createWaSqliteExecutor, normalizeBindParam, buildRowObject, releaseOpfsVfsHandles)
    const nativeBus = createInMemoryBroadcastBus();
    const baseNativeLocks = createMockWebLocks();
    const nativeLockNames = new Set<string>();
    const nativeLocks = {
      request: <T>(
        name: string,
        optionsOrCallback:
          | { readonly signal?: AbortSignal; readonly ifAvailable?: boolean }
          | ((lock: unknown) => Promise<T>),
        maybeCallback?: (lock: unknown) => Promise<T>,
      ): Promise<T> => {
        nativeLockNames.add(name);
        return baseNativeLocks.request(name, optionsOrCallback, maybeCallback);
      },
    };
    const nativeOpfsRoot = new MockOpfsDirectory("native_root", true);
    const nativeCaches = new Map<string, boolean>();
    const syncWasmFilePath = fileURLToPath(new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite.wasm")));
    const asyncWasmFilePath = fileURLToPath(new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm")));
    const syncWasmBytes = await Bun.file(syncWasmFilePath).arrayBuffer();
    const asyncWasmBytes = await Bun.file(asyncWasmFilePath).arrayBuffer();
    const origFetch = globalThis.fetch;
    await withPatchedGlobal(
      "fetch",
      {
        value: (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url === syncWasmFilePath || url.endsWith("/wa-sqlite.wasm")) {
            return Promise.resolve(
              new Response(syncWasmBytes, { status: 200, headers: { "content-type": "application/wasm" } }),
            );
          }
          if (url === asyncWasmFilePath || url.endsWith("/wa-sqlite-async.wasm")) {
            return Promise.resolve(
              new Response(asyncWasmBytes, { status: 200, headers: { "content-type": "application/wasm" } }),
            );
          }
          return origFetch(input, init);
        },
      },
      async () => {
        await withPatchedGlobal(
          "BroadcastChannel",
      {
        value: class MockBroadcastChannel {
          private readonly inner: BroadcastChannelLike;
          onmessage: ((event: { readonly data: unknown }) => void) | null = null;
          constructor(name: string) {
            this.inner = nativeBus.factory(name);
            this.inner.onmessage = (ev) => this.onmessage?.(ev);
          }
          postMessage(msg: unknown) {
            this.inner.postMessage(msg);
          }
          close() {
            this.inner.close();
          }
        },
      },
      async () => {
        await withPatchedGlobal(
          "navigator",
          {
            value: {
              locks: nativeLocks,
              storage: { getDirectory: () => Promise.resolve(nativeOpfsRoot) },
            },
          },
          async () => {
            const backend = await openBrowserSqliteBackend({
              namespace: "ns_native_wasm",
              locateSyncWasm: (file) => (file.endsWith(".wasm") ? syncWasmFilePath : file),
            });
            expect(backend.info.vfsKind).toBe("opfs");
            expect(backend.info.wasmKind).toBe("sync");
            await backend.executor.exec("CREATE TABLE IF NOT EXISTS bind_test (id INTEGER PRIMARY KEY, a ANY, b INT, c ANY, d BLOB NOT NULL, e TEXT)");
            await backend.executor.run(
              "INSERT INTO bind_test (id, a, b, c, d, e) VALUES (?, ?, ?, ?, ?, ?)",
              [1, null, true, 99n, new Uint8Array([5, 6]), { k: "v" }],
            );
            await backend.executor.run(
              "INSERT INTO bind_test (id, a, b, c, d, e) VALUES (?, ?, ?, ?, ?, ?)",
              [2, undefined, false, [7, "x"], new Uint8Array([1]), "plain"],
            );
            const row1 = await backend.executor.get<{ id: number; a: unknown; b: number; c: unknown; d: Uint8Array; e: string }>(
              "SELECT id, a, b, c, d, e FROM bind_test WHERE id = ?",
              [1],
            );
            expect(row1?.a).toBeNull();
            expect(row1?.b).toBe(1);
            expect(row1?.c).toBe(99);
            expect(Array.from(row1?.d ?? [])).toEqual([5, 6]);
            expect(row1?.e).toBe('{"k":"v"}');
            const row2 = await backend.executor.get<{ c: Uint8Array }>(
              "SELECT c FROM bind_test WHERE id = ?",
              [2],
            );
            expect(row2?.c).toBeInstanceOf(Uint8Array);
            expect(Array.from(row2?.c ?? [])).toEqual([7, 0]);
            const zeroParamCount = await backend.executor.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM bind_test");
            expect(zeroParamCount?.cnt).toBe(2);
            const singleAll = await backend.executor.all<{ id: number }>("SELECT id FROM bind_test WHERE id = ?", [2]);
            expect(singleAll).toEqual([{ id: 2 }]);
            const allRows = await backend.executor.all<{ id: number; a: unknown; b: number; e: string }>(
              "SELECT id, a, b, e FROM bind_test ORDER BY id",
            );
            expect(allRows).toHaveLength(2);
            expect(allRows[1]?.a).toBeNull();
            expect(allRows[1]?.b).toBe(0);
            expect(allRows[1]?.e).toBe("plain");
            await backend.executor.exec("CREATE TEMP TABLE tmp_check (v INT)");
            await backend.executor.run("INSERT INTO tmp_check (v) VALUES (?)", [7]);
            await backend.executor.transaction?.(async (tx) => {
              await tx.run("INSERT INTO bind_test (id, a, b, c, d, e) VALUES (?, ?, ?, ?, ?, ?)", [3, "tx", true, 0, new Uint8Array(0), "ok"]);
            });
            const row3 = await backend.executor.get<{ d: Uint8Array }>(
              "SELECT d FROM bind_test WHERE id = ?",
              [3],
            );
            expect(row3?.d).toBeInstanceOf(Uint8Array);
            expect(row3?.d.byteLength).toBe(0);
            // Regression: SqliteOutboxStore spillover inserts new Uint8Array(0) into local_pending_blobs.bytes_blob NOT NULL
            const nativeOutbox = new SqliteOutboxStore(backend.executor, "ns_native_wasm", {
              externalBlobStorage: createOpfsExternalBlobStorage({ getRoot: async () => Promise.resolve(nativeOpfsRoot) }),
              externalBlobSpilloverBytes: 4,
            });
            await nativeOutbox.putPendingBlob({
              attachmentId: asAttachmentId("att_native_spill_1"),
              documentId: asDocumentId("doc_native_spill_1"),
              filename: "spill.bin",
              mimeType: "application/octet-stream",
              byteSize: 6,
              sha256: "deadbeef",
              bytes: new Uint8Array([1, 2, 3, 4, 5, 6]),
              status: "pending_upload",
              createdAt: "2026-04-01T00:00:00.000Z",
              orphanedAt: null,
            });
            const hydratedSpill = await nativeOutbox.getPendingBlob(asAttachmentId("att_native_spill_1"));
            expect(Array.from(hydratedSpill?.bytes ?? [])).toEqual([1, 2, 3, 4, 5, 6]);
            await expectRejectedError(
              backend.executor.transaction?.(async (tx) => {
                await tx.run("DELETE FROM bind_test WHERE id = 3");
                throw new Error("rollback native tx");
              }) ?? Promise.resolve(),
            );
            expect((await backend.integrityCheck()).ok).toBe(true);
            await backend.incrementalVacuum(10);
            await backend.executor.run(
              `INSERT INTO local_outbox_mutations (mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json, op_json, status, retry_count, next_retry_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                "mut_diag_1",
                "cli_1",
                1,
                ":leading-ent",
                null,
                "[]",
                "not-json",
                "pending",
                0,
                0,
                "2026-04-01T00:00:00.000Z",
                "2026-04-01T00:00:00.000Z",
              ],
            );
            await backend.executor.run(
              `INSERT INTO local_outbox_mutations (mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json, op_json, status, retry_count, next_retry_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                "mut_diag_2",
                "cli_1",
                2,
                "doc:part-2",
                null,
                "[]",
                JSON.stringify({ op: "object.upsert", documentId: "doc-from-json" }),
                "pending",
                0,
                0,
                "2026-04-01T00:01:00.000Z",
                "2026-04-01T00:01:00.000Z",
              ],
            );
            await backend.executor.run(
              `INSERT INTO local_outbox_mutations (mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json, op_json, status, retry_count, next_retry_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                "mut_diag_3",
                "cli_1",
                3,
                "doc:part-3",
                null,
                "[]",
                JSON.stringify({ op: "object.patch", entityId: "ent-from-json" }),
                "failed",
                1,
                0,
                "2026-04-01T00:02:00.000Z",
                "2026-04-01T00:02:00.000Z",
              ],
            );
            await backend.executor.run(
              `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at)
               VALUES (?, ?, ?, ?)`,
              ["rpc_diag_1", 1, "{}", 1000],
            );
            const nativeDiag = await backend.inspectDiagnostics();
            expect(nativeDiag.sqliteFilename).toBe("inkade-sync-ns_native_wasm.sqlite");
            expect(nativeDiag.counts.outboxMutations).toBe(3);
            expect(
              nativeDiag.outboxMutations.map((m) => [m.mutationId, m.entityId, m.opKind, m.status]),
            ).toEqual([
              ["mut_diag_1", "leading-ent", "unknown", "pending"],
              ["mut_diag_2", "doc-from-json", "object.upsert", "pending"],
              ["mut_diag_3", "ent-from-json", "object.patch", "failed"],
            ]);
            expect(nativeDiag.counts.pendingBlobs).toBe(1);
            expect(nativeDiag.counts.rpcDedup).toBe(1);
            await backend.close();
            expect(nativeLockNames.size).toBeGreaterThan(0);
            for (const lockName of nativeLockNames) {
              const freed = await baseNativeLocks.request(
                lockName,
                { ifAvailable: true },
                async (lock) => Promise.resolve(lock !== null),
              );
              expect(freed).toBe(true);
            }

            // Single VFS close failure unwraps direct Error (not AggregateError)
            let singleFailArmed = false;
            const singleCloseRoot = new MockOpfsDirectory("single_err_root", true, (fileName) => {
              if (singleFailArmed && fileName === "inkade-sync-ns_close_s.sqlite") {
                throw new Error("single accessHandle close boom");
              }
            });
            const singleCloseBackend = await openBrowserSqliteBackend(
              {
                namespace: "ns_close_s",
                preferredVfs: "opfs",
                locateSyncWasm: (file) => (file.endsWith(".wasm") ? syncWasmFilePath : file),
              },
              {
                probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
                getOpfsRoot: async () => Promise.resolve(singleCloseRoot),
              },
            );
            singleFailArmed = true;
            const singleCloseErr = await expectRejectedError(singleCloseBackend.close());
            expect(singleCloseErr).toBeInstanceOf(Error);
            expect(singleCloseErr).not.toBeInstanceOf(AggregateError);
            expect((singleCloseErr as Error).message).toBe("single accessHandle close boom");

            // Querying a closed backend must reject (proves sqlite3.close(db) executed)
            await expectRejectedError(Promise.resolve(backend.executor.get("SELECT 1")));

            // NotAllowedError falls back to IDB; non-security/null rethrows under preferredVfs="opfs"
            let idbReason = "";
            const notAllowedFb = await openBrowserSqliteBackend(
              { namespace: "ns_na_fb", preferredVfs: "opfs" },
              {
                probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
                openSyncOpfsBackend: () =>
                  Promise.reject(Object.assign(new Error("blocked"), { name: "NotAllowedError" })),
                openAsyncIdbBackend: (opts, reason) => {
                  idbReason = reason;
                  const memDb = new Database(":memory:");
                  return finalizeBrowserSqliteBackend(
                    createBunFileExecutor(memDb),
                    {
                      namespace: opts.namespace,
                      sessionGeneration: 1,
                      vfsKind: "idb",
                      wasmKind: "async",
                      fallbackReason: reason,
                      sqliteVersion: "3.53.0",
                      sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
                      closeHandle: async () => Promise.resolve(memDb.close()),
                    },
                    opts,
                  );
                },
              },
            );
            expect(idbReason).toContain("NotAllowedError");
            await notAllowedFb.close();
            await expectRejectedError(
              openBrowserSqliteBackend(
                { namespace: "ns_null_err", preferredVfs: "opfs" },
                {
                  probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
                  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
                  openSyncOpfsBackend: () => Promise.reject(null),
                },
              ),
            );
          },
        );

        // defaultProbeOpfsSync missing storage / getDirectory / removeEntry warning
        await withPatchedGlobal("navigator", { value: { storage: {} } }, async () => {
          const probeRes = await defaultProbeOpfsSync();
          expect(probeRes.ok).toBe(false);
          expect(probeRes.reason).toBe("OPFS navigator.storage.getDirectory missing");
        });
        expect(
          (
            await defaultProbeOpfsSync(async () =>
              Promise.resolve({
                getDirectoryHandle: async () => Promise.reject(new Error("no")),
                getFileHandle: async (n) =>
                  Promise.resolve({ name: n, getFile: async () => Promise.reject(new Error("no")) }),
                removeEntry: async () => Promise.reject(new Error("permission error cleaning probe")),
              }),
            )
          ).ok,
        ).toBe(false);

        // finalizeBrowserSqliteBackend journalMode empty fallback
        const emptyJmDb = new Database(":memory:");
        const realJmExec = createBunFileExecutor(emptyJmDb);
        const jmExec: SqliteExecutor = {
          exec: (s) => realJmExec.exec(s),
          run: (s, p) => realJmExec.run(s, p),
          all: (s, p) => realJmExec.all(s, p),
          get: async (s, p) => {
            if (s.toUpperCase().includes("JOURNAL_MODE")) {
              return Promise.resolve({ journal_mode: "" } as never);
            }
            return realJmExec.get(s, p);
          },
        };
        const jmBackend = await finalizeBrowserSqliteBackend(
          jmExec,
          {
            namespace: "ns_jm",
            sessionGeneration: 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "3.53.0",
            sqliteFilename: "jm.sqlite",
            closeHandle: async () => Promise.resolve(emptyJmDb.close()),
          },
          { namespace: "ns_jm" },
        );
        expect(jmBackend.info.journalMode).toBe("DELETE");
        await jmBackend.close();

        // destroyBrowserNamespaceStorage global navigator.storage SecurityError vs generic Error + global indexedDB/caches
        await withPatchedGlobal("indexedDB", { value: idbFactory }, async () => {
          await withPatchedGlobal(
            "caches",
            {
              value: {
                delete: (k: string) => {
                  nativeCaches.set(k, true);
                  return Promise.resolve(true);
                },
              },
            },
            async () => {
              await withPatchedGlobal(
                "navigator",
                {
                  value: {
                    storage: {
                      getDirectory: () => Promise.reject(Object.assign(new Error("sec"), { name: "SecurityError" })),
                    },
                  },
                },
                async () => {
                  const resSec = await destroyBrowserNamespaceStorage("ns_g_sec", 1);
                  expect(resSec.ok).toBe(true);
                  expect(resSec.deletedAttachmentCache).toBe(true);
                },
              );
              await withPatchedGlobal(
                "navigator",
                {
                  value: {
                    storage: {
                      getDirectory: () => Promise.reject(new Error("disk failed")),
                    },
                  },
                },
                async () => {
                  const resErr = await destroyBrowserNamespaceStorage("ns_g_err", 1);
                  expect(resErr.ok).toBe(false);
                  expect(resErr.errors.some((e) => e.includes("navigator.storage.getDirectory failed"))).toBe(true);
                },
              );
            },
          );
        });

        // Native async IDB fails cleanly when indexedDB missing (touches openNativeAsyncIdbBackend import)
        await withPatchedGlobal("indexedDB", { value: undefined }, async () => {
          await expectRejectedError(
            openBrowserSqliteBackend({
              namespace: "ns_idb_unavail",
              preferredVfs: "idb",
              locateAsyncWasm: (f) => (f.endsWith(".wasm") ? asyncWasmFilePath : f),
            }),
          );
        });

        // 5. WebLocksLeaderElector default globals + malformed events + stale/AbortError epochs + idempotent release
        const globalLife = createMockLifecycleTarget();
        await withPatchedGlobal("window", { value: globalLife }, async () => {
          await withPatchedGlobal("navigator", { value: { locks: nativeLocks } }, async () => {
            const defEl = new WebLocksLeaderElector({ namespace: "ns_def_gl" });
            let peerCalls = 0;
            await defEl.start(() => undefined, () => {
              peerCalls += 1;
            });
            expect(defEl.isLeader).toBe(true);
            const spyCh = new globalThis.BroadcastChannel("inkade-sync-leader:ns_def_gl");
            for (const bogus of [null, "str", {}, { type: "unknown_type" }, { type: 123 }]) {
              spyCh.postMessage(bogus);
            }
            await new Promise((r) => setTimeout(r, 10));
            expect(peerCalls).toBe(0);
            spyCh.close();
            await defEl.release();
            await defEl.release(); // second release is idempotent

            // AbortError even when controller not aborted suppresses onError; stale epoch resolution ignored
            let resolveStaleLock!: () => void;
            let lockReqCount = 0;
            const customLocks: WebLockManagerLike = {
              request: <T>(
                _n: string,
                _opts: { readonly signal?: AbortSignal },
                cb: (lock: unknown) => Promise<T>,
              ): Promise<T> => {
                lockReqCount += 1;
                if (lockReqCount === 1) {
                  return Promise.reject(Object.assign(new Error("aborted externally"), { name: "AbortError" }));
                }
                return new Promise<T>((res) => {
                  resolveStaleLock = () => {
                    void cb({ name: _n }).then(res);
                  };
                });
              },
            };
            const elErrs: unknown[] = [];
            const abortEl = new WebLocksLeaderElector({
              namespace: "ns_ab_el",
              locks: customLocks,
              broadcastChannelFactory: nativeBus.factory,
              lifecycleTarget: null,
              onError: (e) => elErrs.push(e),
            });
            await abortEl.start(() => undefined);
            await new Promise((r) => setTimeout(r, 5));
            expect(elErrs).toEqual([]);
            const staleStart = abortEl.start(() => undefined);
            await new Promise((r) => setTimeout(r, 0));
            const relPromise = abortEl.release();
            resolveStaleLock();
            await Promise.all([staleStart, relPromise]);
            expect(abortEl.isLeader).toBe(false);
          });

          // 6. BrowserTabRpc default BroadcastChannel / window / crypto fallback + idempotent suspend/resume + expired errors
          const rpcEdgeDb = new Database(":memory:");
          const rpcEdgeExec = createBunFileExecutor(rpcEdgeDb);
          await initializeSqliteSyncSchema(rpcEdgeExec);
          const rpcEdgeReplica = new SqliteReplicaStore(rpcEdgeExec, "ns_rpc_gl");
          let hostSuspends = 0;
          let hostResumes = 0;
          const glHost = new BrowserTabRpcHost({
            namespace: "ns_rpc_gl",
            executor: rpcEdgeExec,
            replicaStore: rpcEdgeReplica,
            sessionGeneration: 5,
            isLeader: () => true,
            handleMutation: () => ({ done: true }),
            onSuspendHandles: () => {
              hostSuspends += 1;
            },
            onResumeHandles: () => {
              hostResumes += 1;
            },
          });
          const glClient = new BrowserTabRpcClient({
            namespace: "ns_rpc_gl",
            sessionGeneration: 5,
            requestTimeoutMs: 50,
            maxRetries: 0,
          });
          glHost.start();
          glClient.start();
          glClient.start(); // idempotent

          // Malformed messages and pageshow before pagehide are ignored; duplicate pagehide suspends once
          const probeCh = new globalThis.BroadcastChannel(glHost.channelName);
          probeCh.postMessage(null);
          probeCh.postMessage({ kind: 999 });
          probeCh.postMessage({ kind: "rpc_host_suspended", sessionGeneration: 5 });
          probeCh.postMessage({ kind: "rpc_host_resumed", sessionGeneration: 5 });
          globalLife.emit("pageshow", { persisted: true });
          await new Promise((r) => setTimeout(r, 10));
          expect(hostResumes).toBe(0);

          globalLife.emit("pagehide", { persisted: false });
          globalLife.emit("pagehide", { persisted: false });
          await new Promise((r) => setTimeout(r, 10));
          expect(hostSuspends).toBe(1);
          globalLife.emit("pageshow", { persisted: false });
          globalLife.emit("pageshow", { persisted: true });
          await new Promise((r) => setTimeout(r, 10));
          expect(hostResumes).toBe(1);

          await withPatchedGlobal("crypto", { value: {} }, async () => {
            const mRes = await glClient.mutate("doc.ping", { x: 1 });
            expect(mRes.result).toEqual({ done: true });
          });

          const staleClient = new BrowserTabRpcClient({
            namespace: "ns_rpc_gl",
            sessionGeneration: 1,
            requestTimeoutMs: 50,
            maxRetries: 0,
          });
          staleClient.start();
          const staleQErr = await expectRejectedError(
            staleClient.queryEntityIdsByAst({ entityTypes: ["document"], limit: 50 }, {}),
          );
          expect(staleQErr).toBeInstanceOf(SqliteRpcError);
          const staleHErr = await expectRejectedError(staleClient.hydrateEntitiesByKeys(["document:d1"]));
          expect(staleHErr).toBeInstanceOf(SqliteRpcError);

          probeCh.close();
          await staleClient.close();
          await glClient.close();
          await glHost.stop();
          rpcEdgeDb.close();
        });
          },
        );
      },
    );

    // 7. SyncNamespaceRegistry global localStorage & field-level schema matrix + migrate dedup
    for (const lsVal of [undefined, null, "invalid", { getItem: () => null }]) {
      await withPatchedGlobal("localStorage", { value: lsVal }, () => {
        const regNoop = new SyncNamespaceRegistry();
        regNoop.setActiveNamespace({
          namespace: "ns_noop",
          serverInstanceId: null,
          serverOrigin: "https://inkade.app",
          workspaceId: asWorkspaceId("ws_1"),
          principalId: "u1",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
        expect(regNoop.getLastActiveNamespace()).toBeNull();
      });
    }
    const throwLs = {
      getItem: () => {
        throw new Error("SecurityError get");
      },
      setItem: () => {
        throw new Error("SecurityError set");
      },
      removeItem: () => {
        throw new Error("SecurityError rm");
      },
    };
    await withPatchedGlobal("localStorage", { value: throwLs }, () => {
      const regThrow = new SyncNamespaceRegistry();
      expect(regThrow.getLastActiveNamespace()).toBeNull();
      regThrow.setActiveNamespace({
        namespace: "ns_t",
        serverInstanceId: null,
        serverOrigin: "https://inkade.app",
        workspaceId: asWorkspaceId("ws_1"),
        principalId: "u1",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      regThrow.removeNamespace("ns_t");
    });

    const matrixBacking = new Map<string, string>();
    const regMatrix = new SyncNamespaceRegistry({
      storage: {
        getItem: (k) => matrixBacking.get(k) ?? null,
        setItem: (k, v) => {
          matrixBacking.set(k, v);
        },
        removeItem: (k) => {
          matrixBacking.delete(k);
        },
      },
    });
    matrixBacking.set(
      "inkade:sync:known_namespaces",
      JSON.stringify([
        null,
        { namespace: 1, serverInstanceId: null, serverOrigin: "o", workspaceId: "w", principalId: "p", updatedAt: "u" },
        { namespace: "ns_bad_srv", serverInstanceId: 123, serverOrigin: "o", workspaceId: "w", principalId: "p", updatedAt: "u" },
        { namespace: "ns_bad_ori", serverInstanceId: null, serverOrigin: 123, workspaceId: "w", principalId: "p", updatedAt: "u" },
        { namespace: "ns_bad_ws", serverInstanceId: null, serverOrigin: "o", workspaceId: 123, principalId: "p", updatedAt: "u" },
        { namespace: "ns_bad_pr", serverInstanceId: null, serverOrigin: "o", workspaceId: "w", principalId: 123, updatedAt: "u" },
        { namespace: "ns_bad_up", serverInstanceId: null, serverOrigin: "o", workspaceId: "w", principalId: "p", updatedAt: 123 },
        { namespace: "ns_valid_1", serverInstanceId: "srv_m1", serverOrigin: "https://a.test", workspaceId: "ws_1", principalId: "u1", updatedAt: "2026-01-01T00:00:00.000Z", protocolVersion: LOCAL_SYNC_STORAGE_VERSION },
      ]),
    );
    expect(regMatrix.listKnownNamespaces()).toHaveLength(1);
    expect(regMatrix.findNamespacesByServerInstanceId("srv_m1")).toHaveLength(1);
    matrixBacking.set("inkade:sync:known_namespaces", JSON.stringify({ notArray: true }));
    expect(regMatrix.listKnownNamespaces()).toEqual([]);

    regMatrix.setActiveNamespace({
      namespace: "ns_m1",
      serverInstanceId: "srv_1",
      serverOrigin: "https://a.test",
      workspaceId: asWorkspaceId("ws_1"),
      principalId: "u1",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    regMatrix.setActiveNamespace({
      namespace: "ns_m2",
      serverInstanceId: "srv_2",
      serverOrigin: "https://b.test",
      workspaceId: asWorkspaceId("ws_1"),
      principalId: "u1",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    regMatrix.removeNamespace("ns_m1");
    expect(regMatrix.getLastActiveNamespace()?.namespace).toBe("ns_m2");
    regMatrix.removeNamespace("ns_m2");
    expect(regMatrix.getLastActiveNamespace()).toBeNull();
    matrixBacking.set("inkade:sync:last_active_namespace", "{bad json");
    regMatrix.removeNamespace("any");
    expect(matrixBacking.has("inkade:sync:last_active_namespace")).toBe(false);

    // migrateOutboxBetweenNamespaces skips duplicate target mutations & moves dead letters cleanly
    const dbSrc2 = new Database(":memory:");
    const dbDst2 = new Database(":memory:");
    const execSrc2 = createBunFileExecutor(dbSrc2);
    const execDst2 = createBunFileExecutor(dbDst2);
    await initializeSqliteSyncSchema(execSrc2);
    await initializeSqliteSyncSchema(execDst2);
    const sOut = new SqliteOutboxStore(execSrc2, "ns_s2");
    const dOut = new SqliteOutboxStore(execDst2, "ns_d2");
    const dupMut = {
      mutationId: "mut_dup",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "doc:1",
      dependsOn: [] as const,
      op: { op: "object.lifecycle" as const, entityType: "document" as const, entityId: asDocumentId("doc_1"), transition: "archive" as const },
      status: "pending" as const,
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await sOut.enqueue(dupMut);
    await sOut.enqueue({ ...dupMut, mutationId: "mut_mig_extra", clientSeq: 2 });
    await dOut.enqueue(dupMut);
    const migDupRes = await migrateOutboxBetweenNamespaces(sOut, dOut);
    expect(migDupRes.movedMutations).toBe(1);
    expect(await dOut.nextClientSeq()).toBe(3);
    dbSrc2.close();
    dbDst2.close();
  });

  test("Wave 2B browser surgical mutant kills (tab-rpc, elector, registry, wa-sqlite-backend)", async () => {
    // 1. BrowserTabRpc: BroadcastChannel undefined throws; UUID check, primitive message safety, rpc_host_suspended/resumed, client onResume=0, RPC_REQUEST_EXPIRED
    await withPatchedGlobal("BroadcastChannel", { value: undefined }, () => {
      const tmpDb = new Database(":memory:");
      const tmpExec = createBunFileExecutor(tmpDb);
      expect(
        () =>
          new BrowserTabRpcHost({
            namespace: "ns_no_bc",
            sessionGeneration: 1,
            executor: tmpExec,
            replicaStore: new SqliteReplicaStore(tmpExec, "ns_no_bc"),
            handleMutation: () => ({}),
          }),
      ).toThrow(/BroadcastChannel is unavailable/);
      tmpDb.close();
    });

    const rpcDb = new Database(":memory:");
    const rpcExec = createBunFileExecutor(rpcDb);
    await initializeSqliteSyncSchema(rpcExec);
    const rpcReplica = new SqliteReplicaStore(rpcExec, "ns_rpc_kill");
    const rpcBus = createInMemoryBroadcastBus();
    const rpcLife = createMockLifecycleTarget();
    let addListenerCalls = 0;
    const origAdd = rpcLife.addEventListener.bind(rpcLife);
    rpcLife.addEventListener = (t, l) => {
      addListenerCalls += 1;
      origAdd(t, l);
    };
    const hostErrors: unknown[] = [];
    const rpcHost = new BrowserTabRpcHost({
      namespace: "ns_rpc_kill",
      executor: rpcExec,
      replicaStore: rpcReplica,
      sessionGeneration: 3,
      isLeader: () => true,
      broadcastChannelFactory: rpcBus.factory,
      lifecycleTarget: null,
      handleMutation: () => ({ ok: true }),
      onError: (e) => hostErrors.push(e),
    });
    let clientResumes = 0;
    const rpcClient = new BrowserTabRpcClient({
      namespace: "ns_rpc_kill",
      sessionGeneration: 3,
      requestTimeoutMs: 40,
      maxRetries: 0,
      broadcastChannelFactory: rpcBus.factory,
      lifecycleTarget: rpcLife,
      onResume: () => {
        clientResumes += 1;
      },
    });
    rpcHost.start();
    rpcClient.start();
    rpcClient.start();
    expect(addListenerCalls).toBe(2);

    const mutateRes = await rpcClient.mutate("doc.ok", {});
    expect(mutateRes.result).toEqual({ ok: true });
    expect(
      rpcBus.sentMessages.some(
        (m) =>
          typeof m.data === "object" &&
          m.data !== null &&
          "requestId" in m.data &&
          /^[a-z]+_[0-9a-f]{8}-[0-9a-f]{4}-/i.test(
            String((m.data as { requestId?: unknown }).requestId),
          ),
      ),
    ).toBe(true);

    // Primitive/non-object messages are safely ignored without onError; direct rpc_host_suspended/resumed toggles suspension
    const ch = rpcBus.factory(rpcHost.channelName);
    ch.postMessage("primitive_string");
    await new Promise((r) => setTimeout(r, 10));
    expect(hostErrors).toEqual([]);

    ch.postMessage({ kind: "rpc_host_suspended", sessionGeneration: 3 });
    await new Promise((r) => setTimeout(r, 5));
    expect(rpcClient.isHostSuspended).toBe(true);
    ch.postMessage({ kind: "rpc_host_resumed", sessionGeneration: 3 });
    await new Promise((r) => setTimeout(r, 5));
    expect(rpcClient.isHostSuspended).toBe(false);
    expect((await rpcClient.mutate("doc.after_resume", {})).result).toEqual({ ok: true });

    // Client pageshow persisted:false does not resume
    rpcLife.emit("pageshow", { persisted: false });
    await new Promise((r) => setTimeout(r, 5));
    expect(clientResumes).toBe(0);

    // Inject RPC_REQUEST_EXPIRED replies for queryEntityIdsByAst and hydrateEntitiesByKeys
    const errBus = createInMemoryBroadcastBus();
    const errClient = new BrowserTabRpcClient({
      namespace: "ns_rpc_exp",
      sessionGeneration: 3,
      requestTimeoutMs: 50,
      maxRetries: 0,
      broadcastChannelFactory: errBus.factory,
      lifecycleTarget: null,
    });
    const fakeResponder = errBus.factory(errClient.channelName);
    fakeResponder.onmessage = (ev) => {
      const req = ev.data as { requestId?: string; kind?: string };
      if (req.requestId) {
        fakeResponder.postMessage({
          kind: "rpc_error_response",
          requestId: req.requestId,
          ok: false,
          errorCode: "RPC_REQUEST_EXPIRED",
          errorMessage: "expired rpc",
        });
      }
    };
    errClient.start();
    const qExpErr = await expectRejectedError(
      errClient.queryEntityIdsByAst({ entityTypes: ["document"], limit: 50 }, {}),
    );
    expect(qExpErr).toBeInstanceOf(SqliteRpcError);
    expect((qExpErr as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
    const hExpErr = await expectRejectedError(errClient.hydrateEntitiesByKeys(["document:1"]));
    expect(hExpErr).toBeInstanceOf(SqliteRpcError);
    expect((hExpErr as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");

    // notifySelfPromoted rejects in-flight mutate immediately without sleeping through timeout/retries
    const promoBus = createInMemoryBroadcastBus();
    const promoClient = new BrowserTabRpcClient({
      namespace: "ns_rpc_promo",
      sessionGeneration: 3,
      requestTimeoutMs: 5_000,
      maxRetries: 2,
      broadcastChannelFactory: promoBus.factory,
      lifecycleTarget: null,
    });
    promoClient.start();
    const t0 = Date.now();
    const pendingMutate = promoClient.mutate("sync.enqueue_mutation", {});
    await Promise.resolve();
    promoClient.notifySelfPromoted();
    const promoErr = await expectRejectedError(pendingMutate);
    expect(promoErr).toBeInstanceOf(Error);
    expect(promoErr instanceof Error ? promoErr.message : "").toContain("promoted to sync leader");
    expect(Date.now() - t0).toBeLessThan(1_000);
    await promoClient.close();

    fakeResponder.close();
    ch.close();
    await errClient.close();
    await rpcClient.close();
    await rpcHost.stop();
    rpcDb.close();

    // 2. SyncNamespaceRegistry: working global localStorage, partial missing methods, empty computeSyncNamespaceId args, known-only fallback & dedup/remove retention
    const lsStore = new Map<string, string>();
    await withPatchedGlobal(
      "localStorage",
      {
        value: {
          getItem: (k: string) => lsStore.get(k) ?? null,
          setItem: (k: string, v: string) => lsStore.set(k, v),
          removeItem: (k: string) => lsStore.delete(k),
        },
      },
      () => {
        const reg = new SyncNamespaceRegistry();
        reg.setActiveNamespace({
          namespace: "ns_ls_ok",
          serverInstanceId: null,
          serverOrigin: "https://inkade.app",
          workspaceId: asWorkspaceId("ws_1"),
          principalId: "u1",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
        expect(reg.getLastActiveNamespace()?.namespace).toBe("ns_ls_ok");
        reg.setActiveNamespace({
          namespace: "ns_ls_ok",
          serverInstanceId: null,
          serverOrigin: "https://inkade.app",
          workspaceId: asWorkspaceId("ws_1"),
          principalId: "u1",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });
        expect(reg.listKnownNamespaces()).toHaveLength(1);
        reg.removeNamespace("ns_ls_ok");
        expect(reg.getLastActiveNamespace()).toBeNull();
      },
    );
    for (const partialLs of [
      { getItem: () => null, setItem: () => undefined },
      { getItem: () => null, removeItem: () => undefined },
      { setItem: () => undefined, removeItem: () => undefined },
    ]) {
      await withPatchedGlobal("localStorage", { value: partialLs }, () => {
        const reg = new SyncNamespaceRegistry();
        reg.setActiveNamespace({
          namespace: "ns_part",
          serverInstanceId: null,
          serverOrigin: "o",
          workspaceId: asWorkspaceId("ws"),
          principalId: "u",
          updatedAt: "t",
        });
        expect(reg.getLastActiveNamespace()).toBeNull();
      });
    }
    const { resolveSyncNamespace } = await import("../browser.ts");
    expect(() =>
      resolveSyncNamespace({ serverInstanceId: " ", serverOrigin: " ", workspaceId: asWorkspaceId("ws"), principalId: "u" }),
    ).toThrow();
    expect(() =>
      resolveSyncNamespace({ serverInstanceId: "s", serverOrigin: "o", workspaceId: asWorkspaceId("  "), principalId: "u" }),
    ).toThrow();
    expect(() =>
      resolveSyncNamespace({ serverInstanceId: "s", serverOrigin: "o", workspaceId: asWorkspaceId("ws"), principalId: "  " }),
    ).toThrow();

    const mBack = new Map<string, string>();
    const regOnlyKnown = new SyncNamespaceRegistry({
      storage: {
        getItem: (k) => mBack.get(k) ?? null,
        setItem: (k, v) => mBack.set(k, v),
        removeItem: (k) => mBack.delete(k),
      },
    });
    const metaA = {
      namespace: "ns_a",
      serverInstanceId: "s1",
      serverOrigin: "https://a",
      workspaceId: asWorkspaceId("ws"),
      principalId: "u",
      updatedAt: "t1",
    };
    const metaB = { ...metaA, namespace: "ns_b", updatedAt: "t2" };
    mBack.set("inkade:sync:known_namespaces", JSON.stringify([metaA, metaB]));
    expect(regOnlyKnown.getLastActiveNamespace()?.namespace).toBe("ns_a");
    mBack.set("inkade:sync:last_active_namespace", JSON.stringify(metaB));
    regOnlyKnown.removeNamespace("ns_a");
    expect(mBack.has("inkade:sync:last_active_namespace")).toBe(true);
    expect(regOnlyKnown.listKnownNamespaces().map((x) => x.namespace)).toEqual(["ns_b"]);

    // 3. WebLocksLeaderElector: no-globals fallback, synchronous malformed channel events, start/release spies, overlapping epochs
    await withPatchedGlobal("BroadcastChannel", { value: undefined }, async () => {
      await withPatchedGlobal("navigator", { value: {} }, async () => {
        await withPatchedGlobal("window", { value: undefined }, async () => {
          const noGlEl = new WebLocksLeaderElector({ namespace: "ns_no_gl" });
          await noGlEl.start(() => undefined);
          expect(noGlEl.isLeader).toBe(true);
          await noGlEl.release();
        });
      });
    });

    const peerEvts: LeaderElectionEvent[] = [];
    let chFactoryCalls = 0;
    let chCloseCalls = 0;
    const capturedCh: BroadcastChannelLike = {
      onmessage: null,
      postMessage: () => undefined,
      close: () => {
        chCloseCalls += 1;
      },
    };
    let removeCalls = 0;
    const spyLife = createMockLifecycleTarget();
    const origRm = spyLife.removeEventListener.bind(spyLife);
    spyLife.removeEventListener = (t, l) => {
      removeCalls += 1;
      origRm(t, l);
    };
    const lockSteps: Array<(grant: boolean) => void> = [];
    let deferPendingResolve: (() => void) | null = null;
    const spyLocks: WebLockManagerLike = {
      request: <T>(
        _n: string,
        _opts: { readonly signal?: AbortSignal },
        cb: (lock: unknown) => Promise<T>,
      ): Promise<T> =>
        new Promise<T>((res) => {
          lockSteps.push((grant) => {
            if (!grant) {
              return;
            }
            void cb({ name: _n }).then((val) => {
              if (deferPendingResolve) {
                const done = deferPendingResolve;
                deferPendingResolve = () => {
                  done();
                  res(val);
                };
              } else {
                res(val);
              }
            });
          });
        }),
    };
    const spyEl = new WebLocksLeaderElector({
      namespace: "ns_spy_el",
      locks: spyLocks,
      broadcastChannelFactory: () => {
        chFactoryCalls += 1;
        return capturedCh;
      },
      lifecycleTarget: spyLife,
    });
    await spyEl.start(() => undefined, (e) => peerEvts.push(e));
    expect(chFactoryCalls).toBe(1);

    for (const badEvt of [null, "str", [], {}, { type: 123 }, { type: "invalid_type" }]) {
      capturedCh.onmessage?.({ data: badEvt });
    }
    expect(peerEvts).toEqual([]);

    lockSteps[0]?.(true);
    await new Promise((r) => setTimeout(r, 5));
    expect(spyEl.isLeader).toBe(true);

    // Calling start() while already started cleans up prior lock and reuses broadcast channel once lock exits
    let releasePromiseDone = false;
    deferPendingResolve = () => {
      releasePromiseDone = true;
    };
    const relP = spyEl.release().then(() => {
      expect(releasePromiseDone).toBe(true);
    });
    await new Promise((r) => setTimeout(r, 5));
    deferPendingResolve?.();
    await relP;
    expect(releasePromiseDone).toBe(true);
    expect(chCloseCalls).toBe(1);
    expect(removeCalls).toBe(2);
    await spyEl.release();
    expect(chCloseCalls).toBe(1);
    expect(removeCalls).toBe(2);

    // 4. wa-sqlite-backend: navigator={} for probe/destroy, zero console.warn on NotFoundError cleanup, error-name guards & deleted global indexedDB
    await withPatchedGlobal("navigator", { value: {} }, async () => {
      const noStorageProbe = await defaultProbeOpfsSync();
      expect(noStorageProbe.ok).toBe(false);
      expect(noStorageProbe.reason).toBe("OPFS navigator.storage.getDirectory missing");
      const resNoNav = await destroyBrowserNamespaceStorage("ns_nonav", 1, { idbFactory: null, cacheStorage: null });
      expect(resNoNav.ok).toBe(true);
    });
    for (const badErr of [null, "str-err", { name: 123 }]) {
      const badRoot = new MockOpfsDirectory("bad_err_root");
      badRoot.files.set("inkade-sync-ns_bad_err.sqlite", new Uint8Array([1]));
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      badRoot.removeEntry = () => Promise.reject(badErr);
      const badRes = await destroyBrowserNamespaceStorage("ns_bad_err", 1, {
        getOpfsRoot: () => Promise.resolve(badRoot),
        idbFactory: null,
        cacheStorage: null,
      });
      expect(badRes.ok).toBe(false);
    }
    let sqliteRemoveAttempts = 0;
    const heldRetryRoot = new MockOpfsDirectory("held_retry_root");
    heldRetryRoot.files.set("inkade-sync-ns_held_retry.sqlite", new Uint8Array([1]));
    const origHeldRemove = heldRetryRoot.removeEntry.bind(heldRetryRoot);
    heldRetryRoot.removeEntry = async (name, opts) => {
      if (name === "inkade-sync-ns_held_retry.sqlite") {
        sqliteRemoveAttempts += 1;
        if (sqliteRemoveAttempts === 1) {
          throw Object.assign(new Error("held once"), { name: "InvalidStateError" });
        }
      }
      return origHeldRemove(name, opts);
    };
    const heldRetryRes = await destroyBrowserNamespaceStorage("ns_held_retry", 1, {
      getOpfsRoot: () => Promise.resolve(heldRetryRoot),
      idbFactory: null,
      cacheStorage: null,
    });
    expect(heldRetryRes.ok).toBe(true);
    expect(sqliteRemoveAttempts).toBe(2);
    expect(heldRetryRoot.files.size).toBe(0);
    const origWarn = console.warn;
    let warnCount = 0;
    console.warn = () => {
      warnCount += 1;
    };
    try {
      await defaultProbeOpfsSync(async () =>
        Promise.resolve({
          getDirectoryHandle: async () => Promise.reject(new Error("unused")),
          getFileHandle: async (n) => Promise.resolve({ name: n, getFile: async () => Promise.reject(new Error("no")) }),
          removeEntry: async () => Promise.reject(Object.assign(new Error("gone"), { name: "NotFoundError" })),
        }),
      );
      expect(warnCount).toBe(0);
    } finally {
      console.warn = origWarn;
    }
    const prevIdbDesc = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Reflect.deleteProperty(globalThis, "indexedDB");
    try {
      const noIdbDestroy = await destroyBrowserNamespaceStorage("ns_del_idb", 1, {
        getOpfsRoot: () => Promise.resolve(new MockOpfsDirectory("empty_root")),
        cacheStorage: null,
      });
      expect(noIdbDestroy.deletedIdbDatabases).toEqual([]);
    } finally {
      if (prevIdbDesc) {
        Object.defineProperty(globalThis, "indexedDB", prevIdbDesc);
      }
    }
  });

  test("[P0-1] applySqlitePragmas rejects non-positive cacheSizeKiB and applies cacheSizeKiB: 8000", async () => {
    const db = new Database(":memory:");
    const exec = createBunFileExecutor(db);
    await initializeSqliteSyncSchema(exec);

    for (const invalid of [0, -1, -8000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      let caught: unknown = null;
      try {
        await applySqlitePragmas(exec, { cacheSizeKiB: invalid });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(RangeError);
    }

    const defaultSnap = await applySqlitePragmas(exec);
    expect(defaultSnap.cacheSize).toBe(-8000);

    const explicitSnap = await applySqlitePragmas(exec, { cacheSizeKiB: 8000 });
    expect(explicitSnap.cacheSize).toBe(-8000);
    db.close();
  });

  test("[P0-2] summarizeOutboxDiagnosticRow strips raw op_json/plaintext and exposes sanitized metadata only", async () => {
    const secretBody = "SECRET_BODY_PII_DO_NOT_LEAK 999-00-1111";
    const secretTitle = "Confidential Title With Spaces";
    const upsertSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_upsert",
      partition_key: "doc:doc_p02_1",
      client_seq: 1,
      status: "pending",
      updated_at: "2026-04-01T00:00:00.000Z",
      op_json: JSON.stringify({
        op: "object.upsert",
        entityType: "article",
        documentId: "doc_p02_1",
        coverBlobId: "att_safe_01",
        referencedAttachmentIds: ["att_safe_02", "not a valid id with spaces!"],
        title: secretTitle,
        contentMarkdown: secretBody,
        payload: { bodyMarkdown: secretBody, parentId: "doc_parent_01" },
      }),
    });

    expect(upsertSummary).toEqual({
      mutationId: "mut_p02_upsert",
      entityId: "doc_p02_1",
      entityType: "article",
      opKind: "object.upsert",
      partitionKey: "doc:doc_p02_1",
      clientSeq: 1,
      status: "pending",
      updatedAt: "2026-04-01T00:00:00.000Z",
      byteSize: upsertSummary.byteSize,
      attachmentIds: ["att_safe_01", "att_safe_02"],
      referencedIds: ["att_safe_01", "att_safe_02", "doc_parent_01"],
    });
    expect(upsertSummary.byteSize).toBeGreaterThan(200);
    expect("opSummary" in upsertSummary).toBe(false);
    expect("kind" in upsertSummary).toBe(false);
    const serializedUpsert = JSON.stringify(upsertSummary);
    expect(serializedUpsert.includes("SECRET_BODY")).toBe(false);
    expect(serializedUpsert.includes("Confidential")).toBe(false);
    expect(serializedUpsert.includes("not a valid id")).toBe(false);

    const outlineSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_outline",
      partition_key: "outline:doc_p02_2",
      client_seq: 2,
      status: "pending",
      updated_at: "2026-04-01T00:00:01.000Z",
      op_json: JSON.stringify({
        op: "outline.batch",
        documentId: "doc_p02_2",
        operations: [
          {
            op: "upsert",
            id: "node_01",
            parentId: "node_root",
            text: secretBody,
            embeddedEntity: { entityId: "tsk_embed_01" },
          },
        ],
      }),
    });
    expect(outlineSummary.opKind).toBe("outline.batch");
    expect(outlineSummary.entityType).toBe("document");
    expect(outlineSummary.referencedIds).toEqual(["node_01", "node_root", "tsk_embed_01"]);
    expect(JSON.stringify(outlineSummary).includes("SECRET_BODY")).toBe(false);

    const leadingColonSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_colon",
      partition_key: ":leading_only",
      client_seq: 3,
      status: "pending",
      updated_at: "2026-04-01T00:00:02.000Z",
      op_json: "{invalid",
    });
    expect(leadingColonSummary.entityType).toBe("unknown");
    expect(leadingColonSummary.entityId).toBe("leading_only");
    expect(leadingColonSummary.opKind).toBe("unknown");

    const docFallbackSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_doc_bad",
      partition_key: "doc:doc_bad_json",
      client_seq: 4,
      status: "pending",
      updated_at: "2026-04-01T00:00:03.000Z",
      op_json: "{invalid",
    });
    expect(docFallbackSummary.entityType).toBe("document");
    expect(docFallbackSummary.entityId).toBe("doc_bad_json");

    const taskFallbackSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_tsk_bad",
      partition_key: "task:tsk_bad_json",
      client_seq: 5,
      status: "pending",
      updated_at: "2026-04-01T00:00:04.000Z",
      op_json: "{invalid",
    });
    expect(taskFallbackSummary.entityType).toBe("task");
    expect(taskFallbackSummary.entityId).toBe("tsk_bad_json");

    const proseFallbackSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_prose_misc",
      partition_key: "misc:m_1",
      client_seq: 6,
      status: "pending",
      updated_at: "2026-04-01T00:00:05.000Z",
      op_json: JSON.stringify({ op: "prose.patch", documentId: "doc_p_1" }),
    });
    expect(proseFallbackSummary.entityType).toBe("document");

    const dailyFallbackSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_daily_misc",
      partition_key: "misc:m_2",
      client_seq: 7,
      status: "pending",
      updated_at: "2026-04-01T00:00:06.000Z",
      op_json: JSON.stringify({ op: "daily.append", entityId: "day_1" }),
    });
    expect(dailyFallbackSummary.entityType).toBe("document");

    const relationTypedSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_rel_typed",
      partition_key: "misc:m_3",
      client_seq: 8,
      status: "pending",
      updated_at: "2026-04-01T00:00:07.000Z",
      op_json: JSON.stringify({ op: "relation.mutate", relation: "entity_link", entityId: "rel_1" }),
    });
    expect(relationTypedSummary.entityType).toBe("entity_link");

    const relationNonStringSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_rel_non_str",
      partition_key: "misc:m_4",
      client_seq: 9,
      status: "pending",
      updated_at: "2026-04-01T00:00:08.000Z",
      op_json: JSON.stringify({ op: "relation.mutate", relation: 123, entityId: "rel_2" }),
    });
    expect(relationNonStringSummary.entityType).toBe("misc");

    const customWithRelationSummary = summarizeOutboxDiagnosticRow({
      mutation_id: "mut_p02_custom_rel",
      partition_key: "misc:m_5",
      client_seq: 10,
      status: "pending",
      updated_at: "2026-04-01T00:00:09.000Z",
      op_json: JSON.stringify({ op: "custom.op", relation: "ignored_rel", entityId: "cust_1" }),
    });
    expect(customWithRelationSummary.entityType).toBe("misc");

    const db = new Database(":memory:");
    const exec = createBunFileExecutor(db);
    await initializeSqliteSyncSchema(exec);
    const outbox = new SqliteOutboxStore(exec, "ns_p02_db");
    await outbox.enqueue({
      mutationId: "mut_p02_db",
      clientId: "cli_p02",
      clientSeq: await outbox.nextClientSeq(),
      partitionKey: "document:doc_p02_db",
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: asDocumentId("doc_p02_db"),
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: secretBody,
        referencedAttachmentIds: [asAttachmentId("att_daily_99")],
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-04-01T00:00:00.000Z",
      updatedAt: "2026-04-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    const dbDiag = await collectSqliteDiagnostics(exec, {
      namespace: "ns_p02_db",
      sessionGeneration: 1,
      vfsKind: "opfs",
      wasmKind: "sync",
      journalMode: "DELETE",
      pragmas: {
        foreignKeys: 1,
        autoVacuum: 2,
        cacheSize: -8000,
        tempStore: 2,
        journalMode: "delete",
        synchronous: 1,
      },
      fallbackReason: null,
      sqliteVersion: "3.46.0",
      sqliteFilename: "p02.sqlite3",
    });
    const dbDiagJson = JSON.stringify(dbDiag);
    expect(dbDiagJson.includes("SECRET_BODY")).toBe(false);
    expect(dbDiag.outboxMutations[0]?.attachmentIds).toEqual(["att_daily_99"]);
    expect(dbDiag.outboxMutations[0]?.opKind).toBe("prose.patch");
    db.close();
  });

  test("[P1-1] worker destroy and detach await active tx rollback before closeHandle and serialize Promise.all inside tx", async () => {
    // Part A: destroy during active tx waits for ROLLBACK before closing backend/VFS and destroying storage
    const events: string[] = [];
    let markTxInside!: () => void;
    const txInsidePromise = new Promise<void>((resolve) => {
      markTxInside = resolve;
    });
    let releaseTxOp!: () => void;
    const txOpGate = new Promise<void>((resolve) => {
      releaseTxOp = resolve;
    });
    let rollbackCompleted = false;
    let vfsReleasedAfterCloseError = false;

    const createTxLifecycleHost = (opts?: { throwOnDbClose?: boolean }) => {
      const pair = createInMemoryWorkerPortPair();
      const baseDb = new Database(":memory:");
      const baseExec = createBunFileExecutor(baseDb);
      const customExec: SqliteExecutor = {
        exec: (sql) => baseExec.exec(sql),
        run: (sql, params) => baseExec.run(sql, params),
        get: (sql, params) => baseExec.get(sql, params),
        all: (sql, params) => baseExec.all(sql, params),
        async transaction(fn) {
          await baseExec.exec("BEGIN IMMEDIATE");
          try {
            const res = await fn(customExec);
            await baseExec.exec("COMMIT");
            return res;
          } catch (err) {
            events.push("rollback_start");
            await new Promise((r) => setTimeout(r, 15));
            await baseExec.exec("ROLLBACK");
            rollbackCompleted = true;
            events.push("rollback_done");
            throw err;
          }
        },
      };
      const detach = attachWaSqliteWorkerHost(pair.workerPort, {
        probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
        openSyncOpfsBackend: async (openOpts) => {
          await initializeSqliteSyncSchema(customExec);
          await customExec.exec("CREATE TABLE IF NOT EXISTS ser_t (id INT PRIMARY KEY, val TEXT)");
          return finalizeBrowserSqliteBackend(
            customExec,
            {
              namespace: openOpts.namespace,
              sessionGeneration: openOpts.sessionGeneration ?? 1,
              vfsKind: "opfs",
              wasmKind: "sync",
              fallbackReason: null,
              sqliteVersion: "3.46.0",
              sqliteFilename: "ser.sqlite3",
              closeHandle: () => {
                events.push(`closeHandle_enter:rollbackCompleted=${rollbackCompleted}`);
                try {
                  if (opts?.throwOnDbClose) {
                    return Promise.reject(new Error("simulated sqlite3.close SQLITE_BUSY"));
                  }
                  return Promise.resolve();
                } finally {
                  vfsReleasedAfterCloseError = true;
                  events.push("vfs_released_finally");
                  baseDb.close();
                }
              },
            },
            openOpts,
          );
        },
        getOpfsRoot: () => Promise.resolve(new MockOpfsDirectory("empty_p11")),
        idbFactory: null,
        cacheStorage: {
          delete: (name: string) => {
            events.push(`destroyStorage:${name}:rollbackCompleted=${rollbackCompleted}:vfsReleased=${vfsReleasedAfterCloseError}`);
            return Promise.resolve(true);
          },
        },
      });
      return { pair, detach };
    };

    // (a1) Destroy mid-tx waits for ROLLBACK before backend.close() (even if dbClose throws, finally releases VFS) & destroyStorage
    {
      const { pair, detach } = createTxLifecycleHost({ throwOnDbClose: true });
      const clientExec = new BrowserSqliteExecutor({
        port: pair.clientPort,
        openOptions: { namespace: "ns_p11_destroy", sessionGeneration: 1 },
      });
      await clientExec.open();
      let reqId = 100;
      const sendRaw = (msg: Record<string, unknown>) =>
        new Promise<{ ok: boolean; error?: { message: string } }>((resolve) => {
          const prevHandler = pair.clientPort.onmessage;
          const myId = ++reqId;
          pair.clientPort.onmessage = (ev) => {
            const d = ev.data as { id?: number; ok: boolean; error?: { message: string } };
            if (d.id === myId) {
              pair.clientPort.onmessage = prevHandler;
              resolve(d);
            } else {
              prevHandler?.(ev);
            }
          };
          pair.clientPort.postMessage({ id: myId, ...msg });
        });

      const txBeginRes = await new Promise<{ id: number; ok: boolean; result?: { txId: string } }>((resolve) => {
        const myId = ++reqId;
        pair.clientPort.onmessage = (ev) => {
          const d = ev.data as { id: number; ok: boolean; result?: { txId: string } };
          if (d.id === myId) resolve(d);
        };
        pair.clientPort.postMessage({ id: myId, kind: "tx_begin" });
      });
      expect(txBeginRes.ok).toBe(true);
      markTxInside();
      await txInsidePromise;

      const destroyPromise = sendRaw({ kind: "destroy_namespace", namespace: "ns_p11_destroy", sessionGeneration: 1 });
      releaseTxOp();
      await txOpGate;
      const destroyRes = await destroyPromise;
      expect(destroyRes.ok).toBe(true);
      expect(rollbackCompleted).toBe(true);
      expect(vfsReleasedAfterCloseError).toBe(true);
      const rbDoneIdx = events.indexOf("rollback_done");
      const closeEnterIdx = events.findIndex((e) => e.startsWith("closeHandle_enter"));
      const vfsIdx = events.indexOf("vfs_released_finally");
      const destroyIdx = events.findIndex((e) => e.startsWith("destroyStorage:"));
      expect(rbDoneIdx).toBeGreaterThanOrEqual(0);
      expect(closeEnterIdx).toBeGreaterThan(rbDoneIdx);
      expect(vfsIdx).toBeGreaterThan(closeEnterIdx);
      expect(destroyIdx).toBeGreaterThan(vfsIdx);
      expect(events[closeEnterIdx]).toBe("closeHandle_enter:rollbackCompleted=true");

      detach();
      clientExec.dispose();
    }

    // (a2) Host detach mid-tx also rejects active tx and awaits ROLLBACK before closeHandle
    {
      events.length = 0;
      rollbackCompleted = false;
      vfsReleasedAfterCloseError = false;
      const { pair, detach } = createTxLifecycleHost({ throwOnDbClose: false });
      const exec = new BrowserSqliteExecutor({
        port: pair.clientPort,
        openOptions: { namespace: "ns_p11_detach", sessionGeneration: 1 },
      });
      await exec.open();
      pair.clientPort.postMessage({ id: 501, kind: "tx_begin" });
      await new Promise((r) => setTimeout(r, 5));
      detach();
      await new Promise((r) => setTimeout(r, 35));
      const rbDoneIdx = events.indexOf("rollback_done");
      const closeEnterIdx = events.findIndex((e) => e.startsWith("closeHandle_enter"));
      expect(rbDoneIdx).toBeGreaterThanOrEqual(0);
      expect(closeEnterIdx).toBeGreaterThan(rbDoneIdx);
      expect(events[closeEnterIdx]).toBe("closeHandle_enter:rollbackCompleted=true");
      exec.dispose();
    }

    // Part B: Promise.all concurrent statements inside transaction execute strictly serially (client & worker)
    {
      const pair = createInMemoryWorkerPortPair();
      const baseDb = new Database(":memory:");
      const baseExec = createBunFileExecutor(baseDb);
      let inFlightStmt = 0;
      let maxInFlightStmt = 0;
      const opOrder: string[] = [];

      const enterSerialized = async (label: string) => {
        inFlightStmt += 1;
        maxInFlightStmt = Math.max(maxInFlightStmt, inFlightStmt);
        opOrder.push(`start:${label}`);
        await new Promise((r) => setTimeout(r, 5));
        opOrder.push(`end:${label}`);
        inFlightStmt -= 1;
      };

      const formatParamTag = (sql: string, params?: readonly unknown[]): string => {
        const first = params?.[0];
        if (typeof first === "string" || typeof first === "number") return String(first);
        return sql;
      };

      const countingExec: SqliteExecutor = {
        exec: (sql) => baseExec.exec(sql),
        run: async (sql, params) => {
          await enterSerialized(`run:${formatParamTag(sql, params)}`);
          return baseExec.run(sql, params);
        },
        get: async (sql, params) => {
          await enterSerialized(`get:${formatParamTag(sql, params)}`);
          return baseExec.get(sql, params);
        },
        all: async (sql) => {
          await enterSerialized(`all:${sql}`);
          return baseExec.all(sql);
        },
        transaction: (fn) => baseExec.transaction!(fn),
      };

      const detach = attachWaSqliteWorkerHost(pair.workerPort, {
        probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
        openSyncOpfsBackend: async (openOpts) => {
          await initializeSqliteSyncSchema(baseExec);
          await baseExec.exec("CREATE TABLE IF NOT EXISTS pq_t (id INTEGER PRIMARY KEY, label TEXT)");
          return finalizeBrowserSqliteBackend(
            countingExec,
            {
              namespace: openOpts.namespace,
              sessionGeneration: 1,
              vfsKind: "opfs",
              wasmKind: "sync",
              fallbackReason: null,
              sqliteVersion: "3.46.0",
              sqliteFilename: "pq.sqlite3",
              closeHandle: () => {
                baseDb.close();
                return Promise.resolve();
              },
            },
            openOpts,
          );
        },
      });

      const clientExec = new BrowserSqliteExecutor({
        port: pair.clientPort,
        openOptions: { namespace: "ns_p11_serial" },
      });
      await clientExec.open();

      await clientExec.transaction(async (tx) => {
        await tx.run("INSERT INTO pq_t VALUES (?, ?)", [1, "seed"]);
        const [rows1, runRes, rowOne, rows2] = await Promise.all([
          tx.all<{ id: number; label: string }>("SELECT id, label FROM pq_t ORDER BY id"),
          tx.run("INSERT INTO pq_t VALUES (?, ?)", [2, "concurrent_second"]),
          tx.get<{ id: number; label: string }>("SELECT id, label FROM pq_t WHERE id = ?", [2]),
          tx.all<{ id: number; label: string }>("SELECT id, label FROM pq_t ORDER BY id"),
        ]);
        expect(rows1).toEqual([{ id: 1, label: "seed" }]);
        expect(runRes.changes).toBe(1);
        expect(rowOne).toEqual({ id: 2, label: "concurrent_second" });
        expect(rows2).toEqual([
          { id: 1, label: "seed" },
          { id: 2, label: "concurrent_second" },
        ]);
      });
      expect(maxInFlightStmt).toBe(1);
      // Verify every start:* was closed by its matching end:* before the next start:*
      for (let i = 0; i < opOrder.length; i += 2) {
        expect(opOrder[i]?.startsWith("start:")).toBe(true);
        expect(opOrder[i + 1]).toBe(opOrder[i]?.replace("start:", "end:"));
      }

      // Raw worker messages sharing one txId posted back-to-back without awaiting still serialize inside worker
      opOrder.length = 0;
      const beginReply = await new Promise<{ ok: boolean; result: { txId: string } }>((resolve) => {
        pair.clientPort.onmessage = (ev) => resolve(ev.data as { ok: boolean; result: { txId: string } });
        pair.clientPort.postMessage({ id: 800, kind: "tx_begin" });
      });
      const rawTxId = beginReply.result.txId;
      const rawReplies = new Map<number, unknown>();
      await new Promise<void>((resolve) => {
        pair.clientPort.onmessage = (ev) => {
          const msg = ev.data as { id: number };
          rawReplies.set(msg.id, msg);
          if (rawReplies.size === 3) resolve();
        };
        pair.clientPort.postMessage({ id: 801, kind: "run", txId: rawTxId, sql: "INSERT INTO pq_t VALUES (?, ?)", params: [3, "raw_a"] });
        pair.clientPort.postMessage({ id: 802, kind: "get", txId: rawTxId, sql: "SELECT id, label FROM pq_t WHERE id = ?", params: [3] });
        pair.clientPort.postMessage({ id: 803, kind: "all", txId: rawTxId, sql: "SELECT id FROM pq_t WHERE id = 3" });
      });
      expect(maxInFlightStmt).toBe(1);
      expect((rawReplies.get(802) as { result: { label: string } }).result?.label).toBe("raw_a");
      expect((rawReplies.get(803) as { result: { id: number }[] }).result).toEqual([{ id: 3 }]);
      pair.clientPort.postMessage({ id: 804, kind: "tx_rollback", txId: rawTxId });
      await new Promise((r) => setTimeout(r, 15));

      clientExec.dispose();
      detach();
    }
  });

  test("[P1-2] WebLocksLeaderElector suspendForPageHide awaits onPageHide strictly before releaseLockOnly and resumes cleanly", async () => {
    const order: string[] = [];
    const bus = createInMemoryBroadcastBus();
    const webLocks = createMockWebLocks();
    const targetListeners = new Map<string, Set<(ev: PageLifecycleEventLike) => void>>();
    const lifecycleTarget: LifecycleTargetLike = {
      addEventListener(type, listener) {
        const set = targetListeners.get(type) ?? new Set();
        set.add(listener);
        targetListeners.set(type, set);
      },
      removeEventListener(type, listener) {
        targetListeners.get(type)?.delete(listener);
      },
    };
    const leaderChanges: boolean[] = [];

    const elector = new WebLocksLeaderElector({
      namespace: "ns_p12_elector",
      locks: webLocks,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget,
      onPageHide: async () => {
        order.push("onPageHide_start");
        await new Promise((r) => setTimeout(r, 15));
        order.push("onPageHide_done");
      },
      onPageShowPersisted: async () => {
        order.push("onPageShowPersisted_start");
        await new Promise((r) => setTimeout(r, 10));
        order.push("onPageShowPersisted_done");
      },
    });

    await elector.start((isLeader) => leaderChanges.push(isLeader));
    expect(elector.isLeader).toBe(true);

    const origRequest = webLocks.request.bind(webLocks);
    const releaseState = { tracked: false };
    // Wrap elector suspension check via pagehide listener
    const pageHideHandlers = [...(targetListeners.get("pagehide") ?? [])];
    expect(pageHideHandlers.length).toBeGreaterThan(0);

    // Spy on navigator lock re-acquirability from a rival probe during onPageHide (handlePageHide kicks off async task)
    pageHideHandlers[0]!({ persisted: true });
    await new Promise((r) => setTimeout(r, 5));
    // While onPageHide is still awaiting flush, a competing ifAvailable lock request MUST NOT acquire yet!
    const acquiredMidFlush = await origRequest(
      `${LEADER_LOCK_PREFIX}ns_p12_elector`,
      { ifAvailable: true },
      (lock) => Promise.resolve(Boolean(lock)),
    );
    expect(acquiredMidFlush).toBe(false);
    await new Promise((r) => setTimeout(r, 35));

    // Now that onPageHide finished and releaseLockOnly ran, a competing lock probe CAN acquire!
    const acquiredAfterHide = await origRequest(
      `${LEADER_LOCK_PREFIX}ns_p12_elector`,
      { ifAvailable: true },
      (lock) => {
        releaseState.tracked = Boolean(lock);
        return Promise.resolve(releaseState.tracked);
      },
    );
    expect(acquiredAfterHide).toBe(true);
    expect(order).toEqual(["onPageHide_start", "onPageHide_done"]);

    const pageShowHandlers = [...(targetListeners.get("pageshow") ?? [])];
    expect(pageShowHandlers.length).toBeGreaterThan(0);
    pageShowHandlers[0]!({ persisted: true });
    await new Promise((r) => setTimeout(r, 35));
    expect(order).toEqual([
      "onPageHide_start",
      "onPageHide_done",
      "onPageShowPersisted_start",
      "onPageShowPersisted_done",
    ]);
    expect(elector.isLeader).toBe(true);
    expect(leaderChanges).toEqual([true, false, true]);

    await elector.release();
    expect(acquiredAfterHide && releaseState.tracked).toBe(true);
  });

  test("BrowserSqliteOpenOptions supports structured-cloneable syncWasmUrl/asyncWasmUrl and BrowserSqliteExecutor strips non-cloneable callbacks", async () => {
    const syncWasmFilePath = fileURLToPath(new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite.wasm")));
    const asyncWasmFilePath = fileURLToPath(new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm")));
    const openOpts: BrowserSqliteOpenOptions = {
      namespace: "ns_cloneable_wasm",
      syncWasmUrl: syncWasmFilePath,
      asyncWasmUrl: asyncWasmFilePath,
    };
    const cloned = structuredClone(openOpts);
    expect(cloned.syncWasmUrl).toBe(syncWasmFilePath);
    expect(cloned.asyncWasmUrl).toBe(asyncWasmFilePath);

    const postedMessages: unknown[] = [];
    const { clientPort, workerPort } = createInMemoryWorkerPortPair();
    const cloningClientPort: WorkerRpcPortLike = {
      get onmessage() {
        return clientPort.onmessage;
      },
      set onmessage(handler) {
        clientPort.onmessage = handler;
      },
      postMessage(msg: unknown) {
        const clonedMsg = structuredClone(msg);
        postedMessages.push(clonedMsg);
        clientPort.postMessage(clonedMsg);
      },
      close() {
        clientPort.close?.();
      },
    };
    const detach = attachWaSqliteWorkerHost(workerPort, {
      probeOpfsSync: () => Promise.resolve({ ok: true, reason: "mocked opfs ready" }),
      openSyncOpfsBackend: (opts) =>
        Promise.resolve({
          executor: {
            exec: () => Promise.resolve(),
            run: () => Promise.resolve({ changes: 0 }),
            get: () => Promise.resolve(null),
            all: () => Promise.resolve([]),
          },
          info: {
            namespace: opts.namespace,
            sessionGeneration: opts.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            journalMode: "DELETE",
            pragmas: {
              journalMode: "DELETE",
              cacheSize: -8000,
              tempStore: 2,
              foreignKeys: 1,
              synchronous: 1,
              autoVacuum: 2,
            },
            fallbackReason: null,
            sqliteVersion: "3.53.0",
            sqliteFilename: "test.sqlite",
          },
          inspectDiagnostics: () => Promise.reject(new Error("unused")),
          incrementalVacuum: () => Promise.resolve(),
          integrityCheck: () => Promise.resolve({ ok: true, messages: ["ok"] }),
          close: () => Promise.resolve(),
        }),
    });

    const executor = new BrowserSqliteExecutor({
      port: cloningClientPort,
      openOptions: {
        ...openOpts,
        locateSyncWasm: (f) => f,
        locateAsyncWasm: (f) => f,
      },
    });
    try {
      const info = await executor.open();
      expect(info.namespace).toBe("ns_cloneable_wasm");
      expect(postedMessages.length).toBe(1);
      const firstOpen = postedMessages[0] as { readonly options?: BrowserSqliteOpenOptions };
      expect(firstOpen.options?.syncWasmUrl).toBe(syncWasmFilePath);
      expect(firstOpen.options?.asyncWasmUrl).toBe(asyncWasmFilePath);
      expect(firstOpen.options?.locateSyncWasm).toBeUndefined();
      expect(firstOpen.options?.locateAsyncWasm).toBeUndefined();
    } finally {
      executor.dispose();
      detach();
    }
  });
});

describe("Task 2.1 Web Worker double-layer batch, rollback, 100-doc RPC budget & WASM searchEnriched", () => {
  test("tx.batch runs inside active worker tx without nested deadlock, top-level batch rolls back atomically & keeps queue unblocked", async () => {
    const syncWasmFile = Bun.file(
      fileURLToPath(new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite.wasm"))),
    );
    const wasmModule: unknown = await SQLiteESMFactorySync({
      wasmBinary: await syncWasmFile.arrayBuffer(),
    });
    if (typeof wasmModule !== "object" || wasmModule === null) {
      throw new Error("Failed to load wa-sqlite WASM module");
    }
    const sqlite3 = SQLite.Factory(wasmModule);
    const vfs = new MemoryVFS("inkade-task21-batch", wasmModule);
    sqlite3.vfs_register(vfs, true);
    const db = await sqlite3.open_v2(
      "task21-batch.sqlite",
      SQLite.SQLITE_OPEN_CREATE | SQLite.SQLITE_OPEN_READWRITE,
    );

    const { clientPort, workerPort } = createInMemoryWorkerPortPair();
    const sentMessages: Array<{
      readonly kind?: string | undefined;
      readonly txId?: string | undefined;
    }> = [];
    const spyingPort: WorkerRpcPortLike = {
      get onmessage() {
        return clientPort.onmessage;
      },
      set onmessage(handler) {
        clientPort.onmessage = handler;
      },
      postMessage(msg: unknown) {
        if (typeof msg === "object" && msg !== null) {
          const rec = msg as Record<string, unknown>;
          sentMessages.push({
            kind: typeof rec["kind"] === "string" ? rec["kind"] : undefined,
            txId: typeof rec["txId"] === "string" ? rec["txId"] : undefined,
          });
        }
        clientPort.postMessage(msg);
      },
      close() {
        clientPort.close?.();
      },
    };

    const rawBackendExecutor = createWaSqliteExecutor(sqlite3, db);
    const detach = attachWaSqliteWorkerHost(workerPort, {
      probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
      openSyncOpfsBackend: (opts) =>
        finalizeBrowserSqliteBackend(
          rawBackendExecutor,
          {
            namespace: opts.namespace,
            sessionGeneration: opts.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: sqlite3.libversion(),
            sqliteFilename: getNamespaceSqliteFilename(opts.namespace),
            closeHandle: async () => {
              await sqlite3.close(db);
            },
          },
          opts,
        ),
    });

    const executor = new BrowserSqliteExecutor({
      port: spyingPort,
      openOptions: { namespace: "ns_task21_wasm_batch", sessionGeneration: 1 },
    });

    try {
      await executor.open();

      // 1) Top-level empty batch + multi-kind batch
      expect(await executor.batch([])).toEqual([]);
      const setupResults = await executor.batch([
        { kind: "exec", sql: "CREATE TABLE items (id TEXT PRIMARY KEY, val INTEGER NOT NULL)" },
        { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["k1", 10] },
        { kind: "get", sql: "SELECT id, val FROM items WHERE id = ?", params: ["k1"] },
        { kind: "all", sql: "SELECT id, val FROM items ORDER BY id" },
      ]);
      expect(setupResults.length).toBe(4);
      expect(setupResults[1]?.changes).toBe(1);
      expect(setupResults[2]?.row).toEqual({ id: "k1", val: 10 });
      expect(setupResults[3]?.rows).toEqual([{ id: "k1", val: 10 }]);

      // 2) Top-level executor.batch mid-batch error atomically rolls back AND leaves queue unblocked
      await expectRejectedError(
        executor.batch([
          { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["k2", 20] },
          { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["k1", 99] }, // PK constraint fail
          { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["k3", 30] },
        ]),
      );
      expect(
        await executor.all<{ readonly id: string }>("SELECT id FROM items ORDER BY id"),
      ).toEqual([{ id: "k1" }]);

      // Queue remains completely unblocked after rollback
      await executor.batch([
        { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["k_after", 40] },
      ]);

      // 3) tx.batch inside runInSqliteTransaction routes via txId in ONE RPC, zero nested tx deadlock
      sentMessages.length = 0;
      const txResults = await runInSqliteTransaction(executor, async (tx) => {
        expect(typeof tx.batch).toBe("function");
        const emptyTxRes = await tx.batch?.([]);
        expect(emptyTxRes).toEqual([]);
        return tx.batch?.([
          { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["tx_1", 100] },
          { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["tx_2", 200] },
          { kind: "all", sql: "SELECT id, val FROM items WHERE val >= ? ORDER BY val", params: [40] },
        ]);
      });
      expect(txResults?.[2]?.rows).toEqual([
        { id: "k_after", val: 40 },
        { id: "tx_1", val: 100 },
        { id: "tx_2", val: 200 },
      ]);
      expect(sentMessages.map((m) => m.kind)).toEqual(["tx_begin", "batch", "tx_commit"]);
      expect(typeof sentMessages[1]?.txId).toBe("string");

      // Direct rawBackendExecutor.batch & serializedTx.batch on real wa-sqlite WASM (including rollback)
      expect(await rawBackendExecutor.batch?.([])).toEqual([]);
      await expectRejectedError(
        rawBackendExecutor.batch?.([
          { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["raw_fail_1", 1] },
          { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["k1", 2] },
        ]) ?? Promise.resolve(),
      );
      expect(
        await rawBackendExecutor.get("SELECT val FROM items WHERE id = ?", ["raw_fail_1"]),
      ).toBeNull();
      await rawBackendExecutor.batch?.([
        { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["raw_ok_1", 250] },
      ]);

      await rawBackendExecutor.transaction?.(async (rawTx) => {
        expect(await rawTx.batch?.([])).toEqual([]);
        const directRes = await rawTx.batch?.([
          { kind: "run", sql: "INSERT INTO items (id, val) VALUES (?, ?)", params: ["raw_tx_1", 300] },
          { kind: "get", sql: "SELECT val FROM items WHERE id = ?", params: ["raw_tx_1"] },
        ]);
        expect(directRes?.[1]?.row).toEqual({ val: 300 });
      });

      // 4) 100-doc applyEntriesMonotonic (with tags, properties, FTS5, metaUpdate) <= 4 Worker RPCs
      const replica = new SqliteReplicaStore(executor);
      const search = new SqliteFtsSearchIndex(executor);
      const spcId = asSpaceId("spc_wasm_100");
      await replica.applyEntriesMonotonic([
        {
          key: "entity_property_schema:eps_doc_wasm",
          entityType: "entity_property_schema",
          entityId: "eps_doc_wasm",
          spaceId: spcId,
          scopeRootType: "space",
          scopeRootId: spcId,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-10T00:00:00.000Z",
          data: {
            id: "eps_doc_wasm",
            entityType: "document",
            scopeType: "space",
            scopeId: spcId,
            schemaVersion: 1,
            fields: [{ key: "priority_rank", label: "Rank", type: "number", options: [] }],
          },
        },
      ]);
      await replica.hasAnyEntities();

      const batch100: StoredSyncEntity[] = [];
      for (let i = 0; i < 100; i += 1) {
        const docId = asDocumentId(`doc_wasm_${String(i).padStart(3, "0")}`);
        batch100.push({
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: spcId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: i + 10,
          version: 1,
          updatedAt: "2026-12-10T01:00:00.000Z",
          data: {
            id: docId,
            spaceId: spcId,
            kind: i % 2 === 0 ? "article" : "outline",
            visibility: "user",
            title: `camelCaseWasmDoc_${i} Canonical`,
            slug: `camel-case-wasm-doc-${i}`,
            excerpt: `Clean excerpt #${i}`,
            contentText: `Body text for batchMarker_${i}`,
            tags: ["perf/batch", `bucket_${i % 5}`],
            properties: { priority_rank: i + 1 },
            updatedAt: "2026-12-10T01:00:00.000Z",
          },
        });
      }

      sentMessages.length = 0;
      const batchRes = await replica.applyEntriesMonotonic(batch100, undefined, {
        lastSeq: 200,
        bootstrapComplete: true,
        bootstrapPhase: "ready",
      });
      expect(sentMessages.length).toBeLessThanOrEqual(4);
      expect(sentMessages.map((m) => m.kind)).toEqual(["tx_begin", "batch", "batch", "tx_commit"]);
      expect(batchRes.appliedCount).toBe(100);
      expect(batchRes.appliedEntities.length).toBe(100);
      expect(batchRes.deletedEntities).toEqual([]);

      // Verify WASM FTS rowid map & single-SQL searchEnriched canonical projection
      const rowidCount = await executor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map",
      );
      expect(rowidCount?.cnt).toBe(100);

      const enriched = await search.searchEnriched("batchMarker_042", { spaceIds: [spcId] });
      expect(enriched.length).toBe(0); // contentText uses batchMarker_42
      const enrichedHit = await search.searchEnriched("batchMarker_42", {
        spaceIds: [spcId],
        tag: "#perf",
      });
      expect(enrichedHit.length).toBe(1);
      expect(enrichedHit[0]).toMatchObject({
        id: asDocumentId("doc_wasm_042"),
        spaceId: spcId,
        title: "camelCaseWasmDoc_42 Canonical",
        slug: "camel-case-wasm-doc-42",
        kind: "article",
        excerpt: "Clean excerpt #42",
        tags: ["perf/batch", "bucket_2"],
      });

      // Updating doc_wasm_042 purges old tokens and preserves rowid map count via last_insert_rowid()
      await search.upsertDocuments([
        {
          id: asDocumentId("doc_wasm_042"),
          spaceId: spcId,
          title: "camelCaseWasmDoc_42 Updated",
          contentText: "replacedTokenAlpha",
          tags: ["perf/batch"],
          updatedAt: "2026-12-10T02:00:00.000Z",
        },
      ]);
      expect(await search.searchEnriched("batchMarker_42")).toEqual([]);
      expect((await search.searchEnriched("replacedTokenAlpha")).map((h) => h.id)).toEqual([
        asDocumentId("doc_wasm_042"),
      ]);
      const rowidCountAfter = await executor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map",
      );
      expect(rowidCountAfter?.cnt).toBe(100);
    } finally {
      await executor.close().catch(() => undefined);
      executor.dispose();
      detach();
    }
  });

  test("wa-sqlite-worker batch falls back cleanly when backend lacks .batch (top-level & txId)", async () => {
    const { clientPort, workerPort } = createInMemoryWorkerPortPair();
    const rawDb = new Database(":memory:");
    const baseExec = createBunFileExecutor(rawDb);
    const noBatchExecutor: SqliteExecutor = {
      exec: (sql) => baseExec.exec(sql),
      run: (sql, params) => baseExec.run(sql, params),
      get: (sql, params) => baseExec.get(sql, params),
      all: (sql, params) => baseExec.all(sql, params),
      async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
        await baseExec.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(noBatchExecutor);
          await baseExec.exec("COMMIT");
          return result;
        } catch (err) {
          await baseExec.exec("ROLLBACK");
          throw err;
        }
      },
    };
    const detach = attachWaSqliteWorkerHost(workerPort, {
      probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
      openSyncOpfsBackend: (opts) =>
        Promise.resolve({
          executor: noBatchExecutor,
          info: {
            namespace: opts.namespace,
            sessionGeneration: opts.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            journalMode: "DELETE",
            pragmas: {
              journalMode: "DELETE",
              cacheSize: -8000,
              tempStore: 2,
              foreignKeys: 1,
              synchronous: 1,
              autoVacuum: 2,
            },
            fallbackReason: null,
            sqliteVersion: "3.53.0",
            sqliteFilename: "nobatch.sqlite",
          },
          inspectDiagnostics: () => Promise.reject(new Error("unused")),
          incrementalVacuum: () => Promise.resolve(),
          integrityCheck: () => Promise.resolve({ ok: true, messages: ["ok"] }),
          close: () => {
            rawDb.close();
            return Promise.resolve();
          },
        }),
    });

    const executor = new BrowserSqliteExecutor({
      port: clientPort,
      openOptions: { namespace: "ns_worker_fallback_batch", sessionGeneration: 1 },
    });
    try {
      await executor.open();
      await executor.batch([
        { kind: "exec", sql: "CREATE TABLE fb (id TEXT PRIMARY KEY)" },
        { kind: "run", sql: "INSERT INTO fb (id) VALUES (?)", params: ["r1"] },
      ]);
      await expectRejectedError(
        executor.batch([
          { kind: "run", sql: "INSERT INTO fb (id) VALUES (?)", params: ["r2"] },
          { kind: "run", sql: "INSERT INTO fb (id) VALUES (?)", params: ["r1"] },
        ]),
      );
      expect(await executor.all<{ readonly id: string }>("SELECT id FROM fb")).toEqual([{ id: "r1" }]);

      await executor.transaction(async (tx) => {
        const res = await tx.batch?.([
          { kind: "run", sql: "INSERT INTO fb (id) VALUES (?)", params: ["r3"] },
          { kind: "get", sql: "SELECT id FROM fb WHERE id = ?", params: ["r3"] },
        ]);
        expect(res?.[1]?.row).toEqual({ id: "r3" });
      });
      expect(await executor.all<{ readonly id: string }>("SELECT id FROM fb ORDER BY id")).toEqual([
        { id: "r1" },
        { id: "r3" },
      ]);

      // Helper boundary coverage for wa-sqlite-backend
      const explicitLocate = (f: string) => `/custom/${f}`;
      expect(resolveWasmLocateFile(explicitLocate, "/ignored.wasm")).toBe(explicitLocate);
      const urlResolver = resolveWasmLocateFile(undefined, "/assets/wa-sqlite.wasm");
      expect(urlResolver?.("wa-sqlite.wasm")).toBe("/assets/wa-sqlite.wasm");
      expect(urlResolver?.("other.js")).toBe("other.js");
      expect(resolveWasmLocateFile(undefined, undefined)).toBeUndefined();

      const lockErrString = describeUnsupportedOpfsOwnershipError("ns_x", "plain fail");
      expect(lockErrString.name).toBe("OpfsNamespaceLockedError");
      expect(lockErrString.message).toContain("Error: plain fail");
      const lockErrTyped = describeUnsupportedOpfsOwnershipError(
        "ns_y",
        Object.assign(new Error("locked"), { name: "NoModificationAllowedError" }),
      );
      expect(lockErrTyped.message).toContain("NoModificationAllowedError");
    } finally {
      await executor.close().catch(() => undefined);
      executor.dispose();
      detach();
    }
  });

  test("createIdbExternalBlobStorage waits for tx.oncomplete before closing db and rejects on post-success tx abort/error", async () => {
    const events: string[] = [];
    let abortErr: DOMException | null = null;
    let txErr: DOMException | null = null;
    let putReqErr: DOMException | null = null;
    const { idbFactory } = createInMemoryIdbFactory({
      txAbortAfterSuccess: () => abortErr,
      txErrorAfterSuccess: () => txErr,
      putRequestError: () => putReqErr,
      onTxComplete: () => events.push("tx:complete"),
      onDbClose: () => events.push("db:close"),
    });
    const idb = createIdbExternalBlobStorage({ idbFactory });
    const ref = await idb.put("ns_tx_dur", asAttachmentId("att_tx_1"), new Uint8Array([1, 2, 3]));
    expect(events).toEqual(["tx:complete", "db:close"]);

    putReqErr = new DOMException("Storage quota exceeded on request", "QuotaExceededError");
    const putReqFailure = await expectRejectedError(
      idb.put("ns_tx_dur", asAttachmentId("att_tx_req_err"), new Uint8Array([9, 9])),
    );
    expect(putReqFailure).toBeInstanceOf(DOMException);
    expect((putReqFailure as DOMException).name).toBe("QuotaExceededError");
    putReqErr = null;

    abortErr = new DOMException("Disk full on commit", "QuotaExceededError");
    const putAbort = await expectRejectedError(
      idb.put("ns_tx_dur", asAttachmentId("att_tx_2"), new Uint8Array([4, 5])),
    );
    expect((putAbort as DOMException).name).toBe("QuotaExceededError");
    const deleteAbort = await expectRejectedError(idb.delete(ref));
    expect((deleteAbort as DOMException).name).toBe("QuotaExceededError");
    const clearAbort = await expectRejectedError(idb.clearNamespace("ns_tx_dur"));
    expect((clearAbort as DOMException).name).toBe("QuotaExceededError");

    abortErr = null;
    txErr = new DOMException("Commit I/O error", "UnknownError");
    const putTxErr = await expectRejectedError(
      idb.put("ns_tx_dur", asAttachmentId("att_tx_3"), new Uint8Array([6])),
    );
    expect((putTxErr as DOMException).message).toContain("Commit I/O error");
    const deleteTxErr = await expectRejectedError(idb.delete(ref));
    expect((deleteTxErr as DOMException).message).toContain("Commit I/O error");
    const clearTxErr = await expectRejectedError(idb.clearNamespace("ns_tx_dur"));
    expect((clearTxErr as DOMException).message).toContain("Commit I/O error");
  });
});
