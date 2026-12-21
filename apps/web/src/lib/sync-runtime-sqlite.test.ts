import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
} from "@inkade/core";
import {
  attachWaSqliteWorkerHost,
  createInMemoryWorkerPortPair,
  finalizeBrowserSqliteBackend,
  getNamespaceAttachmentCacheName,
  getNamespaceSqliteFilename,
  SyncNamespaceRegistry,
  type BroadcastChannelLike,
  type BrowserSqliteOpenOptions,
  type OpfsDirectoryHandleLike,
  type WaSqliteBackendDependencies,
  type WebLockManagerLike,
  type WorkerRpcPortLike,
} from "@inkade/sync-engine/browser";
import {
  SqliteFtsSearchIndex,
} from "@inkade/sync-engine/sqlite-adapter";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import {
  createInMemoryCacheStorage,
  createInMemoryOpfsRoot,
  createInMemorySqliteDatabaseHarness,
  createInMemoryWorkerBackendDependencies,
} from "../test-utils/sqlite-test-harness.ts";
import { sessionConnectivityStore } from "./session-connectivity-store.ts";
import { createWebSyncRuntime } from "./sync-runtime.ts";
import { performForcedSessionWipe } from "./sync-runtime/session-exit-guard.ts";
import { readPersistedGenerationFenceSync } from "./sync-runtime/web-session-fence.ts";
import {
  purgeWebSessionsFenced,
  reconcileWebPersistedFenceOnBoot,
  resetWebSessionLifecycleForTests,
  syncWebSessionIdentity,
} from "./sync-runtime/web-session-lifecycle.ts";

describe("Web V3.4b SQLite Worker + OPFS/CacheStorage physical wipe & failure propagation", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let prevCachesDesc: PropertyDescriptor | undefined;
  let prevStorageDesc: PropertyDescriptor | undefined;

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
    if (prevCachesDesc) {
      Object.defineProperty(globalThis, "caches", prevCachesDesc);
      prevCachesDesc = undefined;
    } else {
      Reflect.deleteProperty(globalThis, "caches");
    }
    if (prevStorageDesc) {
      Object.defineProperty(navigator, "storage", prevStorageDesc);
      prevStorageDesc = undefined;
    }
    resetWebSessionLifecycleForTests();
    sessionConnectivityStore.resetForTests();
  });

  it("revocation triggers Worker destroyNamespace deleting OPFS sqlite/sidecar files + CacheStorage, and reports failure when physical erase fails", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    const memoryCaches = createInMemoryCacheStorage();
    prevCachesDesc = Object.getOwnPropertyDescriptor(globalThis, "caches");
    Reflect.set(globalThis, "caches", memoryCaches);

    const opfs = createInMemoryOpfsRoot();
    let failOpfsRemove = false;
    const controlledOpfsRoot: OpfsDirectoryHandleLike = {
      getDirectoryHandle: (name, opts) => opfs.root.getDirectoryHandle(name, opts),
      getFileHandle: (name, opts) => opfs.root.getFileHandle(name, opts),
      async removeEntry(name, opts) {
        if (failOpfsRemove && name.endsWith(".sqlite")) {
          throw new Error(`Locked OPFS file: ${name}`);
        }
        return opfs.root.removeEntry(name, opts);
      },
    };
    prevStorageDesc = Object.getOwnPropertyDescriptor(navigator, "storage");
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        getDirectory: () => Promise.resolve(controlledOpfsRoot),
        persisted: () => Promise.resolve(false),
        estimate: () => Promise.resolve({ usage: 1024, quota: 1024 * 1024 }),
      },
    });

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());

    const workerDeps: WaSqliteBackendDependencies = createInMemoryWorkerBackendDependencies(
      dbHarness,
      {
        getOpfsRoot: () => Promise.resolve(controlledOpfsRoot),
        cacheStorage: memoryCaches,
        idbFactory: null,
      },
    );
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const detach of workerDetachers.splice(0)) detach();
    });

    const client = createTestInkadeClient();
    const wsId = asWorkspaceId("ws_wipe_sql");
    const runtime = createWebSyncRuntime({
      client,
      embed: false,
      workspaceId: wsId,
      principalId: "usr_wipe_alice",
      serverInstanceId: "srv_wipe_sql",
      serverOrigin: "http://localhost:3456",
      initialOnline: false,
      webLocks: null,
      workerPortFactory: () => {
        const pair = createInMemoryWorkerPortPair();
        const detach = attachWaSqliteWorkerHost(pair.workerPort, workerDeps);
        workerDetachers.push(() => {
          detach();
          pair.clientPort.close?.();
          pair.workerPort.close?.();
        });
        return pair.clientPort;
      },
    });
    expect(Object.getPrototypeOf(runtime.replicaStore)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(runtime.outboxStore)).toBe(Object.prototype);
    expect(runtime.searchIndex).toBeInstanceOf(SqliteFtsSearchIndex);
    await runtime.start();

    const docId = asDocumentId("doc_sql_wipe_1");
    await runtime.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: asSpaceId("spc_wipe"),
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-15T00:00:00.000Z",
        data: { id: docId, title: "SQLite Resident Doc", spaceId: "spc_wipe", kind: "article" },
      },
    ]);
    const diag = await runtime.inspectDiagnostics();
    expect(diag.storageBackend).toBe("sqlite-worker");
    expect(diag.sqlite?.counts.entities).toBe(1);
    expect(diag.sqlite?.vfsKind).toBe("opfs");

    // Seed OPFS SQLite main/WAL/SHM sidecar files, external blob directory, and CacheStorage entry
    const sqliteFile = getNamespaceSqliteFilename(runtime.namespace);
    for (const fileName of [sqliteFile, `${sqliteFile}-wal`, `${sqliteFile}-shm`]) {
      const fh = await opfs.root.getFileHandle(fileName, { create: true });
      const w = await fh.createWritable?.();
      await w?.write(new Uint8Array([1, 2, 3]));
      await w?.close();
    }
    const blobNsDir = await (await opfs.root.getDirectoryHandle("inkade-blobs", { create: true }))
      .getDirectoryHandle(runtime.namespace, { create: true });
    const blobFile = await blobNsDir.getFileHandle("att_big_1", { create: true });
    const bw = await blobFile.createWritable?.();
    await bw?.write(new Uint8Array([9, 8, 7]));
    await bw?.close();

    const attCache = await memoryCaches.open(getNamespaceAttachmentCacheName(runtime.namespace));
    await attCache.put(
      "http://localhost:3456/api/v1/attachments/att_big_1/download",
      new Response(new Uint8Array([9, 8, 7]), { status: 200 }),
    );

    const identity = {
      endpoint: "http://localhost:3456",
      accountId: "usr_wipe_alice",
      sessionId: "usr_wipe_alice",
      workspaceId: wsId,
      ownerKey: "usr_wipe_alice",
    };
    syncWebSessionIdentity(identity);

    // 1. Simulate locked OPFS file error: destroyNamespace MUST report error, never swallow, and enter quarantine
    failOpfsRemove = true;
    const failedOutcome = await performForcedSessionWipe("token_revoked", { identity });
    expect(failedOutcome.localCleared).toBe(false);
    expect(failedOutcome.retryRequired).toBe(true);
    expect(failedOutcome.failedNamespaces).toContain(runtime.namespace);
    expect(sessionConnectivityStore.getState().syncPurgeError).toContain("Locked OPFS file");
    expect(readPersistedGenerationFenceSync()?.retryPending).toBe(true);

    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    expect(registry.listKnownNamespaces().map((item) => item.namespace)).toContain(runtime.namespace);

    // 2. Unlock OPFS & retry -> physically deletes SQLite + WAL + SHM + blobs + CacheStorage & clears quarantine
    failOpfsRemove = false;
    await reconcileWebPersistedFenceOnBoot();

    expect(opfs.files.has(sqliteFile)).toBe(false);
    expect(opfs.files.has(`${sqliteFile}-wal`)).toBe(false);
    expect(opfs.files.has(`${sqliteFile}-shm`)).toBe(false);
    expect(opfs.files.has(`inkade-blobs/${runtime.namespace}/att_big_1`)).toBe(false);
    expect(await memoryCaches.has(getNamespaceAttachmentCacheName(runtime.namespace))).toBe(false);
    expect(registry.listKnownNamespaces()).toEqual([]);
    expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
    expect(readPersistedGenerationFenceSync()?.retryPending).toBe(false);
  });

  it("main-thread navigator.storage.getDirectory() SecurityError triggers IDB VFS fallback with fallbackReason", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    prevStorageDesc = Object.getOwnPropertyDescriptor(navigator, "storage");
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        getDirectory: () =>
          Promise.reject(new DOMException("Private mode blocked OPFS", "SecurityError")),
        persisted: () => Promise.resolve(false),
        estimate: () => Promise.resolve({ usage: 0, quota: 0 }),
      },
    });

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());

    const workerDeps: WaSqliteBackendDependencies = createInMemoryWorkerBackendDependencies(
      dbHarness,
      {
        idbFactory: null,
        openAsyncIdbBackend: (options: BrowserSqliteOpenOptions, reason: string) =>
          finalizeBrowserSqliteBackend(
            dbHarness.executor,
            {
              namespace: options.namespace,
              sessionGeneration: options.sessionGeneration ?? 1,
              vfsKind: "idb",
              wasmKind: "async",
              fallbackReason: reason,
              sqliteVersion: "bun:sqlite",
              sqliteFilename: getNamespaceSqliteFilename(options.namespace),
              closeHandle: () => Promise.resolve(),
            },
            options,
          ),
      },
    );
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const d of workerDetachers.splice(0)) d();
    });

    const runtime = createWebSyncRuntime({
      client: createTestInkadeClient(),
      embed: false,
      workspaceId: asWorkspaceId("ws_sec_fb"),
      principalId: "usr_sec_fb",
      serverInstanceId: "srv_sec_fb",
      serverOrigin: "http://localhost:3456",
      initialOnline: false,
      webLocks: null,
      workerPortFactory: () => {
        const pair = createInMemoryWorkerPortPair();
        const detach = attachWaSqliteWorkerHost(pair.workerPort, workerDeps);
        workerDetachers.push(() => {
          detach();
          pair.clientPort.close?.();
          pair.workerPort.close?.();
        });
        return pair.clientPort;
      },
    });
    cleanups.push(() => runtime.dispose());

    await runtime.start();
    const diag = await runtime.inspectDiagnostics();
    expect(diag.storageBackend).toBe("sqlite-worker");
    expect(diag.sqlite?.vfsKind).toBe("idb");
    expect(diag.sqlite?.wasmKind).toBe("async");
    expect(diag.sqlite?.fallbackReason).toContain("SecurityError");
  });

  it("multi-tab Follower routes enqueueMutation through BrowserTabRpcHost + local_rpc_dedup and recovers from Leader close without duplicate outbox writes", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());
    const workerDeps = createInMemoryWorkerBackendDependencies(dbHarness, { idbFactory: null });
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const d of workerDetachers.splice(0)) d();
    });

    const makePort = () => {
      const pair = createInMemoryWorkerPortPair();
      const detach = attachWaSqliteWorkerHost(pair.workerPort, workerDeps);
      workerDetachers.push(() => {
        detach();
        pair.clientPort.close?.();
        pair.workerPort.close?.();
      });
      return pair.clientPort;
    };

    const channels = new Map<string, Set<{ onmessage: ((event: MessageEvent<unknown>) => void) | null }>>();
    let dropNextReplyHook: ((data: unknown) => boolean) | null = null;
    const channelFactory = (name: string): BroadcastChannelLike => {
      let listeners = channels.get(name);
      if (!listeners) {
        listeners = new Set();
        channels.set(name, listeners);
      }
      const ch: BroadcastChannelLike = {
        onmessage: null,
        postMessage: (data: unknown) => {
          if (dropNextReplyHook?.(data)) {
            return;
          }
          for (const target of [...(channels.get(name) ?? [])]) {
            if (target !== ch) {
              queueMicrotask(() => {
                target.onmessage?.({ data } as MessageEvent<unknown>);
              });
            }
          }
        },
        close: () => {
          channels.get(name)?.delete(ch);
        },
      };
      listeners.add(ch);
      return ch;
    };

    const held = new Map<string, Promise<void>>();
    const webLocks: WebLockManagerLike = {
      async request<T>(
        name: string,
        optionsOrCallback:
          | { readonly signal?: AbortSignal; readonly ifAvailable?: boolean }
          | ((lock: unknown) => Promise<T>),
        maybeCallback?: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        const options = typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
        const callback =
          typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback;
        if (!callback) throw new Error("Missing WebLocks callback");
        if (options.ifAvailable && held.has(name)) {
          return callback(null);
        }
        while (held.has(name)) {
          if (options.signal?.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            throw err;
          }
          const holder = held.get(name);
          if (!options.signal) {
            await holder;
            continue;
          }
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            };
            options.signal?.addEventListener("abort", onAbort, { once: true });
            void holder?.finally(() => {
              options.signal?.removeEventListener("abort", onAbort);
              resolve();
            });
          });
        }
        let releaseCurrent: () => void = () => undefined;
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

    const makeRuntime = () =>
      createWebSyncRuntime({
        client: createTestInkadeClient(),
        embed: false,
        workspaceId: asWorkspaceId("ws_rpc_tabs"),
        principalId: "usr_rpc_tabs",
        serverInstanceId: "srv_rpc_tabs",
        serverOrigin: "http://localhost:3456",
        initialOnline: false,
        webLocks,
        tabRpcChannelFactory: channelFactory,
        workerPortFactory: makePort,
      });

    const tab1 = makeRuntime();
    cleanups.push(() => tab1.dispose());
    await tab1.start();

    const tab2 = makeRuntime();
    cleanups.push(() => tab2.dispose());
    await tab2.start();

    expect(tab1.engine.getState().isLeader).toBe(true);
    expect(tab2.engine.getState().isLeader).toBe(false);

    // 1. Follower writes doc A -> executes on Leader via BrowserTabRpcHost + local_rpc_dedup
    const docAId = asDocumentId("doc_tab_rpc_a");
    await tab2.engine.enqueueMutation(
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docAId,
        payload: {
          spaceId: asSpaceId("spc_rpc"),
          kind: "article",
          title: "Follower Write A",
          contentMarkdown: "Body A",
        },
      },
      { requestId: "req_follower_a" },
    );

    const diagAfterA = await tab1.inspectDiagnostics();
    expect(diagAfterA.sqlite?.counts.outboxMutations).toBe(1);
    expect(diagAfterA.sqlite?.counts.rpcDedup).toBe(1);
    expect(diagAfterA.sqlite?.rpcDedup.map((r) => r.requestId)).toEqual(["req_follower_a"]);

    // 2. Follower sends doc B with stable requestId; Leader commits OPFS write then crashes before reply
    let simulatedCrashTriggered = false;
    dropNextReplyHook = (data) => {
      if (
        !simulatedCrashTriggered &&
        typeof data === "object" &&
        data !== null &&
        "kind" in data &&
        data.kind === "rpc_mutation_response" &&
        "requestId" in data &&
        data.requestId === "req_follower_crash_b"
      ) {
        simulatedCrashTriggered = true;
        void tab1.dispose();
        return true;
      }
      return false;
    };

    const docBId = asDocumentId("doc_tab_rpc_b");
    await tab2.engine.enqueueMutation(
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docBId,
        payload: {
          spaceId: asSpaceId("spc_rpc"),
          kind: "article",
          title: "Follower Write B",
          contentMarkdown: "Body B",
        },
      },
      { requestId: "req_follower_crash_b" },
    );

    expect(simulatedCrashTriggered).toBe(true);
    expect(tab2.engine.getState().isLeader).toBe(true);
    const diagAfterCrash = await tab2.inspectDiagnostics();
    expect(diagAfterCrash.sqlite?.counts.outboxMutations).toBe(2);
    expect(diagAfterCrash.sqlite?.counts.rpcDedup).toBe(2);
    expect(diagAfterCrash.sqlite?.outboxMutations.map((m) => m.entityId)).toEqual([
      docAId,
      docBId,
    ]);
  });

  it("purgeAndDispose executes destroy_namespace inside the live Worker before closing the worker port", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    const memoryCaches = createInMemoryCacheStorage();
    prevCachesDesc = Object.getOwnPropertyDescriptor(globalThis, "caches");
    Reflect.set(globalThis, "caches", memoryCaches);

    const opfs = createInMemoryOpfsRoot();
    prevStorageDesc = Object.getOwnPropertyDescriptor(navigator, "storage");
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        getDirectory: () => Promise.resolve(opfs.root),
        persisted: () => Promise.resolve(false),
        estimate: () => Promise.resolve({ usage: 1024, quota: 1024 * 1024 }),
      },
    });

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());
    const workerDeps = createInMemoryWorkerBackendDependencies(dbHarness, {
      getOpfsRoot: () => Promise.resolve(opfs.root),
      cacheStorage: memoryCaches,
      idbFactory: null,
    });
    const workerEvents: string[] = [];
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const d of workerDetachers.splice(0)) d();
    });

    const runtime = createWebSyncRuntime({
      client: createTestInkadeClient(),
      embed: false,
      workspaceId: asWorkspaceId("ws_purge_order"),
      principalId: "usr_purge_order",
      serverInstanceId: "srv_purge_order",
      serverOrigin: "http://localhost:3456",
      initialOnline: false,
      webLocks: null,
      workerPortFactory: () => {
        const pair = createInMemoryWorkerPortPair();
        const detach = attachWaSqliteWorkerHost(pair.workerPort, workerDeps);
        const origPost = pair.clientPort.postMessage.bind(pair.clientPort);
        const origClose = pair.clientPort.close?.bind(pair.clientPort);
        const spyPort: WorkerRpcPortLike = {
          get onmessage() {
            return pair.clientPort.onmessage;
          },
          set onmessage(fn: WorkerRpcPortLike["onmessage"]) {
            pair.clientPort.onmessage = fn;
          },
          start: () => pair.clientPort.start?.(),
          postMessage: (msg: unknown) => {
            if (typeof msg === "object" && msg !== null && "kind" in msg && typeof msg.kind === "string") {
              workerEvents.push(`msg:${msg.kind}`);
            }
            origPost(msg);
          },
          close: () => {
            workerEvents.push("port:close");
            origClose?.();
          },
        };
        workerDetachers.push(() => {
          detach();
          pair.clientPort.close?.();
          pair.workerPort.close?.();
        });
        return spyPort;
      },
    });
    cleanups.push(() => runtime.dispose());

    const identity = {
      endpoint: "http://localhost:3456",
      accountId: "usr_purge_order",
      sessionId: "usr_purge_order",
      workspaceId: asWorkspaceId("ws_purge_order"),
      ownerKey: "usr_purge_order",
    };
    syncWebSessionIdentity(identity);
    await runtime.start();
    workerEvents.length = 0;

    const outcome = await purgeWebSessionsFenced("token_revoked", identity);
    expect(outcome.localCleared).toBe(true);
    const destroyIdx = workerEvents.indexOf("msg:destroy_namespace");
    const closePortIdx = workerEvents.indexOf("port:close");
    expect(destroyIdx).toBeGreaterThanOrEqual(0);
    expect(closePortIdx).toBeGreaterThan(destroyIdx);
    expect(workerEvents).not.toContain("msg:close");
  });

  it("deferGlobalRegistrationUntilStart keeps uncommitted Suspense runtimes free of window listeners, workers, and diagnostics", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());
    const workerDeps = createInMemoryWorkerBackendDependencies(dbHarness, { idbFactory: null });
    let spawnedWorkers = 0;
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const d of workerDetachers.splice(0)) d();
    });

    const runtime = createWebSyncRuntime({
      client: createTestInkadeClient(),
      embed: false,
      deferGlobalRegistrationUntilStart: true,
      workspaceId: asWorkspaceId("ws_defer"),
      principalId: "usr_defer",
      serverInstanceId: "srv_defer",
      serverOrigin: "http://localhost:3456",
      initialOnline: true,
      webLocks: null,
      workerPortFactory: () => {
        spawnedWorkers += 1;
        const pair = createInMemoryWorkerPortPair();
        const detach = attachWaSqliteWorkerHost(pair.workerPort, workerDeps);
        workerDetachers.push(() => {
          detach();
          pair.clientPort.close?.();
          pair.workerPort.close?.();
        });
        return pair.clientPort;
      },
    });
    cleanups.push(() => runtime.dispose());

    // Discarded before start(): offline window event must NOT wake engine or spawn Workers, and diagnostics must stay empty
    harness.window.dispatchEvent(new harness.window.Event("offline"));
    expect(runtime.engine.getState().online).toBe(true);
    expect(spawnedWorkers).toBe(0);
    expect(harness.window.__INKADE_SYNC_DIAGNOSTICS__).toBeUndefined();

    await runtime.start();
    expect(spawnedWorkers).toBe(1);
    expect(harness.window.__INKADE_SYNC_DIAGNOSTICS__?.getActiveNamespaces()).toEqual([runtime.namespace]);
    harness.window.dispatchEvent(new harness.window.Event("offline"));
    expect(runtime.engine.getState().online).toBe(false);

    await runtime.dispose();
    expect(harness.window.__INKADE_SYNC_DIAGNOSTICS__).toBeUndefined();
  });

  it("[P0-2] window.__INKADE_SYNC_DIAGNOSTICS__ redacts plaintext markers/op_json and deeply freezes inspect()/inspectAll()", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());
    const workerDeps = createInMemoryWorkerBackendDependencies(dbHarness, { idbFactory: null });
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const detach of workerDetachers.splice(0)) detach();
    });

    const runtime = createWebSyncRuntime({
      client: createTestInkadeClient(),
      embed: false,
      workspaceId: asWorkspaceId("ws_p02_diag"),
      principalId: "usr_p02_diag",
      serverInstanceId: "srv_p02_diag",
      serverOrigin: "http://localhost:3456",
      initialOnline: false,
      webLocks: null,
      workerPortFactory: () => {
        const pair = createInMemoryWorkerPortPair();
        workerDetachers.push(attachWaSqliteWorkerHost(pair.workerPort, workerDeps));
        return pair.clientPort;
      },
    });
    cleanups.push(() => runtime.dispose());
    await runtime.start();

    const secretMarker = "OFFLINE_EDIT_MARKER_SUPER_SECRET_PII_123";
    const secretTitle = "Confidential Secret Doc Title";
    await runtime.engine.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: asDocumentId("doc_p02_redact"),
      payload: {
        spaceId: asSpaceId("spc_p02"),
        kind: "article",
        title: secretTitle,
        contentMarkdown: secretMarker,
      },
    });
    await runtime.engine.enqueueMutation({
      op: "prose.patch",
      documentId: asDocumentId("doc_p02_prose"),
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentMarkdown: secretMarker,
      referencedAttachmentIds: [asAttachmentId("att_p02_safe")],
    });

    const single = await harness.window.__INKADE_SYNC_DIAGNOSTICS__?.inspect(runtime.namespace);
    const all = await harness.window.__INKADE_SYNC_DIAGNOSTICS__?.inspectAll();
    const namespaces = harness.window.__INKADE_SYNC_DIAGNOSTICS__?.getActiveNamespaces();

    expect(single?.sqlite?.pragmas.cacheSize).toBe(-8000);
    expect(single?.sqlite?.outboxMutations.length).toBe(2);
    const firstMut = single?.sqlite?.outboxMutations.find((m) => m.entityId === "doc_p02_redact");
    const proseMut = single?.sqlite?.outboxMutations.find((m) => m.entityId === "doc_p02_prose");
    expect(firstMut?.opKind).toBe("object.upsert");
    expect(proseMut?.opKind).toBe("prose.patch");
    expect(proseMut?.attachmentIds).toEqual(["att_p02_safe"]);
    expect("opSummary" in (firstMut ?? {})).toBe(false);
    expect("kind" in (firstMut ?? {})).toBe(false);

    const jsonAll = JSON.stringify(all);
    expect(jsonAll.includes(secretMarker)).toBe(false);
    expect(jsonAll.includes(secretTitle)).toBe(false);

    const assertDeepFrozen = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      expect(Object.isFrozen(value)).toBe(true);
      for (const prop of Object.values(value as Record<string, unknown>)) {
        assertDeepFrozen(prop);
      }
    };
    assertDeepFrozen(single);
    assertDeepFrozen(all);
    assertDeepFrozen(namespaces);
  });

  it("[P1-2] follower starts tabRpcClient, closes channels on pagehide, avoids premature syncNow before leadership, and awaits stale close before fence_ack", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    // Patch BroadcastChannel globally so we observe both leader/tab-rpc & generation-fence channels
    const prevBcDesc = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");
    cleanups.push(() => {
      if (prevBcDesc) Object.defineProperty(globalThis, "BroadcastChannel", prevBcDesc);
      else Reflect.deleteProperty(globalThis, "BroadcastChannel");
    });

    const bcChannels = new Map<string, Set<MockBcInstance>>();
    const postedFenceMsgs: Array<{ readonly type?: string; readonly generation?: number }> = [];
    let activeTabRpcChannels = 0;

    interface MockBcInstance {
      readonly name: string;
      onmessage: ((ev: { readonly data: unknown }) => void) | null;
      postMessage(data: unknown): void;
      close(): void;
    }

    class TestBroadcastChannel implements MockBcInstance {
      readonly name: string;
      onmessage: ((ev: { readonly data: unknown }) => void) | null = null;
      private closed = false;
      constructor(name: string) {
        this.name = name;
        const set = bcChannels.get(name) ?? new Set();
        set.add(this);
        bcChannels.set(name, set);
        if (name.startsWith("inkade_tab_rpc_")) activeTabRpcChannels += 1;
      }
      postMessage(data: unknown) {
        if (this.closed) return;
        if (this.name === "inkade:sync:generation_fence:v1" && typeof data === "object" && data !== null) {
          const typeVal = "type" in data && typeof data.type === "string" ? data.type : undefined;
          const genVal = "generation" in data && typeof data.generation === "number" ? data.generation : undefined;
          postedFenceMsgs.push({
            ...(typeVal !== undefined ? { type: typeVal } : {}),
            ...(genVal !== undefined ? { generation: genVal } : {}),
          });
        }
        const peers = bcChannels.get(this.name);
        if (!peers) return;
        for (const peer of peers) {
          if (peer !== this) {
            queueMicrotask(() => peer.onmessage?.({ data }));
          }
        }
      }
      close() {
        if (this.closed) return;
        this.closed = true;
        this.onmessage = null;
        bcChannels.get(this.name)?.delete(this);
        if (this.name.startsWith("inkade_tab_rpc_")) activeTabRpcChannels -= 1;
      }
    }
    Object.defineProperty(globalThis, "BroadcastChannel", {
      configurable: true,
      writable: true,
      value: TestBroadcastChannel,
    });
    resetWebSessionLifecycleForTests();
    cleanups.push(() => resetWebSessionLifecycleForTests());

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());
    const workerDeps = createInMemoryWorkerBackendDependencies(dbHarness, { idbFactory: null });
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const d of workerDetachers.splice(0)) d();
    });

    const eventsOrder: string[] = [];
    let delayLockAcquireMs = 0;
    const heldLocks = new Map<string, Promise<void>>();
    const webLocks: WebLockManagerLike = {
      async request(name, optsOrCb, maybeCb) {
        const opts = typeof optsOrCb === "function" ? {} : optsOrCb;
        const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
        if (!cb) {
          throw new Error("Missing WebLock callback");
        }
        if (opts.signal?.aborted) {
          throw Object.assign(new Error("Lock request aborted"), { name: "AbortError" });
        }
        if ("ifAvailable" in opts && opts.ifAvailable && heldLocks.has(name)) {
          return cb(null);
        }
        while (heldLocks.has(name)) {
          const holder = heldLocks.get(name);
          await new Promise<void>((resolve, reject) => {
            if (opts.signal?.aborted) {
              reject(Object.assign(new Error("Lock request aborted"), { name: "AbortError" }));
              return;
            }
            const onAbort = () => {
              reject(Object.assign(new Error("Lock request aborted"), { name: "AbortError" }));
            };
            opts.signal?.addEventListener("abort", onAbort, { once: true });
            void holder?.finally(() => {
              opts.signal?.removeEventListener("abort", onAbort);
              resolve();
            });
          });
        }
        if (delayLockAcquireMs > 0) {
          await new Promise((r) => setTimeout(r, delayLockAcquireMs));
        }
        let release!: () => void;
        const gate = new Promise<void>((r) => {
          release = r;
        });
        heldLocks.set(name, gate);
        eventsOrder.push(`lock_acquired:${name}`);
        try {
          return await cb({ name });
        } finally {
          heldLocks.delete(name);
          release();
        }
      },
    };

    const makeRpcClient = () =>
      createTestInkadeClient((input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/api/v1/sync/pull")) {
          eventsOrder.push(`sync_http:${url}`);
          return Promise.resolve(
            new Response(
              JSON.stringify({
                protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                workspaceSchemaVersion: 1,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                serverInstanceId: "srv_p12_tabs",
                syncEpoch: "ep_p12",
                serverCurrentSeq: 1,
                bootstrapStartSeq: 1,
                scopeHash: "scope_p12",
                entries: [],
                hasMore: false,
                nextCursor: null,
                appliedSeq: 1,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.endsWith("/api/v1/sync/push")) {
          eventsOrder.push(`sync_http:${url}`);
          return Promise.resolve(
            new Response(
              JSON.stringify({
                protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                syncEpoch: "ep_p12",
                serverCurrentSeq: 1,
                results: [],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      });

    let closeWorkerDelayMs = 0;
    let workerCloseFinished = false;
    const createWrappedPort = (): WorkerRpcPortLike => {
      const pair = createInMemoryWorkerPortPair();
      workerDetachers.push(attachWaSqliteWorkerHost(pair.workerPort, workerDeps));
      const basePort = pair.clientPort;
      return {
        get onmessage() {
          return basePort.onmessage;
        },
        set onmessage(h) {
          basePort.onmessage = h;
        },
        postMessage(msg: unknown) {
          if (
            closeWorkerDelayMs > 0 &&
            typeof msg === "object" &&
            msg !== null &&
            "kind" in msg &&
            (msg as { kind?: string }).kind === "close"
          ) {
            const origOnMsg = basePort.onmessage;
            basePort.onmessage = (ev) => {
              setTimeout(() => {
                workerCloseFinished = true;
                eventsOrder.push("worker_close_finished");
                origOnMsg?.(ev);
              }, closeWorkerDelayMs);
            };
          }
          basePort.postMessage(msg);
        },
        close() {
          basePort.close?.();
        },
        start: () => basePort.start?.(),
      };
    };

    // Part 1: Leader + Follower start(), follower uses tabRpcClient, closes on pagehide, resumes on pageshow without premature syncNow
    const tabLeader = createWebSyncRuntime({
      client: makeRpcClient(),
      embed: false,
      workspaceId: asWorkspaceId("ws_p12_tabs"),
      principalId: "usr_p12_tabs",
      serverInstanceId: "srv_p12_tabs",
      serverOrigin: "http://localhost:3456",
      initialOnline: true,
      webLocks,
      tabRpcChannelFactory: (name) => new TestBroadcastChannel(name),
      workerPortFactory: createWrappedPort,
    });
    cleanups.push(() => tabLeader.dispose());
    await tabLeader.start();

    const tabFollower = createWebSyncRuntime({
      client: makeRpcClient(),
      embed: false,
      workspaceId: asWorkspaceId("ws_p12_tabs"),
      principalId: "usr_p12_tabs",
      serverInstanceId: "srv_p12_tabs",
      serverOrigin: "http://localhost:3456",
      initialOnline: false,
      webLocks,
      tabRpcChannelFactory: (name) => new TestBroadcastChannel(name),
      workerPortFactory: createWrappedPort,
    });
    cleanups.push(() => tabFollower.dispose());
    await tabFollower.start();

    expect(tabLeader.engine.getState().isLeader).toBe(true);
    expect(tabFollower.engine.getState().isLeader).toBe(false);
    // Follower RPC channel is active because tabRpcClient.start() ran
    expect(activeTabRpcChannels).toBeGreaterThanOrEqual(1);
    await tabFollower.engine.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: asDocumentId("doc_p12_follower"),
      payload: { spaceId: asSpaceId("spc_p12"), kind: "article", title: "Via TabRPC", contentMarkdown: "ok" },
    });
    expect((await tabLeader.inspectDiagnostics()).sqlite?.counts.outboxMutations).toBe(1);

    // Stop follower and let any pre-pagehide debounced sync finish cleanly before measuring bfcache resume order
    await tabFollower.dispose();
    await new Promise((r) => setTimeout(r, 150));
    harness.window.dispatchEvent(new harness.window.PageTransitionEvent("pagehide", { persisted: true }));
    await new Promise((r) => setTimeout(r, 35));
    expect(tabLeader.engine.getState().isLeader).toBe(false);
    expect(activeTabRpcChannels).toBe(0);

    eventsOrder.length = 0;
    delayLockAcquireMs = 25;
    harness.window.dispatchEvent(new harness.window.PageTransitionEvent("pageshow", { persisted: true }));
    await new Promise((r) => setTimeout(r, 85));
    const lockIdx = eventsOrder.findIndex((e) => e.startsWith("lock_acquired:"));
    const syncAfterResumeIdx = eventsOrder.findIndex((e) => e.startsWith("sync_http:"));
    expect(lockIdx).toBeGreaterThanOrEqual(0);
    if (syncAfterResumeIdx >= 0) {
      expect(syncAfterResumeIdx).toBeGreaterThan(lockIdx);
    }

    // Part 2: Cross-tab fence_advance awaits closeStaleRuntimesForGeneration worker close BEFORE fence_ack
    closeWorkerDelayMs = 25;
    workerCloseFinished = false;
    postedFenceMsgs.length = 0;
    syncWebSessionIdentity({
      endpoint: "http://localhost:3456",
      accountId: "usr_p12_tabs",
      sessionId: "usr_p12_tabs",
      workspaceId: asWorkspaceId("ws_p12_tabs"),
      ownerKey: "usr_p12_tabs",
    });

    const remoteTabFenceChannel = new TestBroadcastChannel("inkade:sync:generation_fence:v1");
    let ackObservedWorkerClosed = false;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for fence_ack")), 1000);
      remoteTabFenceChannel.onmessage = (ev) => {
        const data = ev.data as { readonly type?: string; readonly generation?: number };
        if (data?.type === "fence_ack" && data.generation === 77) {
          ackObservedWorkerClosed = workerCloseFinished;
          clearTimeout(timer);
          resolve();
        }
      };
      remoteTabFenceChannel.postMessage({ type: "fence_advance", generation: 77 });
    });
    remoteTabFenceChannel.close();
    expect(ackObservedWorkerClosed).toBe(true);

    // Delayed WebLock acquisition + immediate enqueueMutationGroup self-promotes via runWithRpcDedup without 2500ms timeout
    const slowDbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => slowDbHarness.close());
    const slowWorkerDeps = createInMemoryWorkerBackendDependencies(slowDbHarness, { idbFactory: null });
    delayLockAcquireMs = 40;
    const slowRuntime = createWebSyncRuntime({
      client: makeRpcClient(),
      embed: false,
      workspaceId: asWorkspaceId("ws_p12_slow_lock"),
      principalId: "usr_p12_tabs",
      serverInstanceId: "srv_p12_tabs",
      serverOrigin: "http://localhost:3456",
      initialOnline: false,
      webLocks,
      tabRpcChannelFactory: (name) => new TestBroadcastChannel(name),
      workerPortFactory: () => {
        const pair = createInMemoryWorkerPortPair();
        workerDetachers.push(attachWaSqliteWorkerHost(pair.workerPort, slowWorkerDeps));
        return pair.clientPort;
      },
    });
    cleanups.push(() => slowRuntime.dispose());
    const slowStartPromise = slowRuntime.start();
    const startMs = Date.now();
    const slowGroup = await slowRuntime.engine.enqueueMutationGroup([
      {
        op: "object.upsert",
        entityType: "task",
        entityId: asTaskId("tsk_p12_slow_lock"),
        payload: { spaceId: asSpaceId("spc_p12"), title: "Fast Self Promotion" },
      },
    ]);
    await slowStartPromise;
    expect(slowGroup).toHaveLength(1);
    expect(Date.now() - startMs).toBeLessThan(1_000);
    expect(slowRuntime.engine.getState().isLeader).toBe(true);
    expect((await slowRuntime.inspectDiagnostics()).sqlite?.counts.outboxMutations).toBe(1);
    delayLockAcquireMs = 0;
  });

  it("[P1-4] caches.delete failure during forced token_revoked cleanup enters cleanup_failed quarantine and clears on retry", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    prevCachesDesc = Object.getOwnPropertyDescriptor(globalThis, "caches");
    let failCacheDelete = true;
    const memCaches = createInMemoryCacheStorage();
    const gatedCaches: CacheStorage = {
      open: (name: string) => memCaches.open(name),
      keys: () => memCaches.keys(),
      has: (name: string) => memCaches.has(name),
      match: (req: RequestInfo | URL, opts?: CacheQueryOptions) => memCaches.match(req, opts),
      delete: async (name: string) => {
        if (failCacheDelete) {
          throw new Error("CacheStorage delete locked");
        }
        return memCaches.delete(name);
      },
    };
    Object.defineProperty(globalThis, "caches", { configurable: true, writable: true, value: gatedCaches });

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());
    const workerDeps = createInMemoryWorkerBackendDependencies(dbHarness, { idbFactory: null });
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const d of workerDetachers.splice(0)) d();
    });

    const runtime = createWebSyncRuntime({
      client: createTestInkadeClient(),
      embed: false,
      workspaceId: asWorkspaceId("ws_p14_cache_fail"),
      principalId: "usr_p14_cache",
      serverInstanceId: "srv_p14_cache",
      serverOrigin: "http://localhost:3456",
      initialOnline: false,
      webLocks: null,
      workerPortFactory: () => {
        const pair = createInMemoryWorkerPortPair();
        workerDetachers.push(attachWaSqliteWorkerHost(pair.workerPort, workerDeps));
        return pair.clientPort;
      },
    });
    cleanups.push(() => runtime.dispose());

    const identity = {
      endpoint: "http://localhost:3456",
      accountId: "usr_p14_cache",
      sessionId: "usr_p14_cache",
      workspaceId: asWorkspaceId("ws_p14_cache_fail"),
      ownerKey: "usr_p14_cache",
    };
    syncWebSessionIdentity(identity);
    await runtime.start();

    const firstAttempt = await performForcedSessionWipe("token_revoked", { identity });
    expect(firstAttempt.localCleared).toBe(false);
    expect(firstAttempt.retryRequired).toBe(true);
    expect(readPersistedGenerationFenceSync()?.retryPending).toBe(true);
    expect(sessionConnectivityStore.getState().syncPurgeError).toContain("CacheStorage delete locked");

    failCacheDelete = false;
    await reconcileWebPersistedFenceOnBoot();
    expect(readPersistedGenerationFenceSync()?.retryPending).toBe(false);
    expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
  });

  it("Follower with pendingLocalDrafts runs purgeAndDispose stopping engine BEFORE TabRpc and still wipes all stores when engine.stop throws", async () => {
    const { createRuntimePurgeHandle } = await import("./sync-runtime/runtime-methods.ts");
    const order: string[] = [];
    let stopCalls = 0;
    let releaseCalls = 0;
    let shouldFailStop = true;

    const replicaStore = {
      clearAll: () => {
        order.push("replica.clearAll");
        return Promise.resolve();
      },
    } as unknown as Parameters<typeof createRuntimePurgeHandle>[0]["replicaStore"];
    const outboxStore = {
      clearAll: () => {
        order.push("outbox.clearAll");
        return Promise.resolve();
      },
    } as unknown as Parameters<typeof createRuntimePurgeHandle>[0]["outboxStore"];
    const searchIndex = {
      clear: () => {
        order.push("searchIndex.clear");
        return Promise.resolve();
      },
    } as unknown as Parameters<typeof createRuntimePurgeHandle>[0]["searchIndex"];
    const sqliteHandle = {
      destroyPhysically: () => {
        order.push("sqlite.destroyPhysically");
        return Promise.resolve();
      },
    } as unknown as Parameters<typeof createRuntimePurgeHandle>[0]["sqliteHandle"];

    const state = {
      authAction: null,
      domainMigration: null,
      quotaDegradedLevel: 0 as const,
      persistentStorage: null,
      degradedState: {
        degraded: false,
        kind: null,
        errorName: null,
        errorMessage: null,
        directOnlineFallback: false,
      },
      started: true,
      disposed: false,
    };

    const handle = createRuntimePurgeHandle({
      namespace: "ns_follower_purge_tdd",
      embed: false,
      writerGeneration: 1,
      state,
      engine: {
        stop: () => {
          stopCalls += 1;
          order.push("engine.stop");
          if (shouldFailStop) {
            return Promise.reject(new Error("follower draft flush failed"));
          }
          return Promise.resolve();
        },
        flushLocalDraftsNow: () => Promise.resolve(),
        syncNow: () => Promise.resolve(),
        start: () => Promise.resolve(),
        rebuildReplicaOnly: () => Promise.resolve(),
        exportEscapeBundle: () => Promise.resolve({}),
      } as unknown as Parameters<typeof createRuntimePurgeHandle>[0]["engine"],
      leaderElector: {
        release: () => {
          releaseCalls += 1;
          order.push("leaderElector.release");
          return Promise.resolve();
        },
      },
      replicaStore,
      outboxStore,
      searchIndex,
      sqliteHandle,
      tabRpcHost: {
        stop: () => {
          order.push("tabRpcHost.stop");
          return Promise.resolve();
        },
      } as unknown as Parameters<typeof createRuntimePurgeHandle>[0]["tabRpcHost"],
      tabRpcClient: {
        close: () => {
          order.push("tabRpcClient.close");
          return Promise.resolve();
        },
      } as unknown as Parameters<typeof createRuntimePurgeHandle>[0]["tabRpcClient"],
      unregisterDiagnostics: () => undefined,
      removeListeners: () => undefined,
      unsubscribeEngine: () => undefined,
      clearListeners: () => undefined,
      closeStores: () => {
        order.push("closeStores");
        return Promise.resolve();
      },
      disposeSearch: () => {
        order.push("disposeSearch");
      },
    });

    // First attempt: engine.stop rejects -> TabRpc STILL stops after engine.stop, AND all local wipe steps still run
    let firstPurgeErr: unknown = null;
    try {
      await handle.purgeAndDispose();
    } catch (err) {
      firstPurgeErr = err;
    }
    expect(firstPurgeErr).toBeInstanceOf(Error);
    expect((firstPurgeErr as Error).message).toMatch(/follower draft flush failed/);
    expect(order.indexOf("engine.stop")).toBeLessThan(order.indexOf("tabRpcHost.stop"));
    expect(order.indexOf("engine.stop")).toBeLessThan(order.indexOf("tabRpcClient.close"));
    expect(order).toContain("replica.clearAll");
    expect(order).toContain("outbox.clearAll");
    expect(order).toContain("searchIndex.clear");
    expect(order).toContain("sqlite.destroyPhysically");
    expect(order).toContain("closeStores");
    expect(order).toContain("disposeSearch");
    expect(state.disposed).toBe(false);
    expect(releaseCalls).toBe(1);

    // Retry succeeds and re-runs engine.stop instead of skipping because of premature disposed=true
    shouldFailStop = false;
    order.length = 0;
    await handle.purgeAndDispose();
    expect(stopCalls).toBe(2);
    expect(order.indexOf("engine.stop")).toBeLessThan(order.indexOf("tabRpcClient.close"));
    expect(state.disposed).toBe(true);
  });

  it("prunes expired local_rpc_dedup rows once WebLocks promotes the tab after tabRpcHost.start()", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    cleanups.push(() => harness.cleanup());

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());
    const workerDeps = createInMemoryWorkerBackendDependencies(dbHarness, { idbFactory: null });
    const workerDetachers: Array<() => void> = [];
    cleanups.push(() => {
      for (const d of workerDetachers.splice(0)) d();
    });

    const makePort = () => {
      const pair = createInMemoryWorkerPortPair();
      const detach = attachWaSqliteWorkerHost(pair.workerPort, workerDeps);
      workerDetachers.push(() => {
        detach();
        pair.clientPort.close?.();
        pair.workerPort.close?.();
      });
      return pair.clientPort;
    };

    const channels = new Map<string, Set<{ onmessage: ((event: MessageEvent<unknown>) => void) | null }>>();
    const channelFactory = (name: string): BroadcastChannelLike => {
      let listeners = channels.get(name);
      if (!listeners) {
        listeners = new Set();
        channels.set(name, listeners);
      }
      const ch: BroadcastChannelLike = {
        onmessage: null,
        postMessage: (data: unknown) => {
          for (const target of [...(channels.get(name) ?? [])]) {
            if (target !== ch) {
              queueMicrotask(() => {
                target.onmessage?.({ data } as MessageEvent<unknown>);
              });
            }
          }
        },
        close: () => {
          channels.get(name)?.delete(ch);
        },
      };
      listeners.add(ch);
      return ch;
    };

    const webLocks: WebLockManagerLike = {
      request<T>(
        name: string,
        optionsOrCallback:
          | { readonly signal?: AbortSignal; readonly ifAvailable?: boolean }
          | ((lock: unknown) => Promise<T>),
        maybeCallback?: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        const callback =
          typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback;
        if (!callback) throw new Error("Missing WebLocks callback");
        return callback({ name });
      },
    };

    const makeRuntime = () =>
      createWebSyncRuntime({
        client: createTestInkadeClient(),
        embed: false,
        workspaceId: asWorkspaceId("ws_rpc_promote"),
        principalId: "usr_rpc_promote",
        serverInstanceId: "srv_rpc_promote",
        serverOrigin: "http://localhost:3456",
        initialOnline: false,
        webLocks,
        tabRpcChannelFactory: channelFactory,
        workerPortFactory: makePort,
      });

    // First session initializes SQLite schema and seeds an expired local_rpc_dedup row.
    const seedRuntime = makeRuntime();
    await seedRuntime.start();
    const expiredCreatedAt = Date.now() - 10 * 60_000;
    const seedDb = dbHarness.db;
    seedDb.run(
      `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at)
       VALUES (?, ?, ?, ?)`,
      ["req_runtime_expired", 1, JSON.stringify({ ok: true }), expiredCreatedAt],
    );
    seedDb.run("DELETE FROM local_outbox_meta WHERE key = 'rpc_dedup_pruned_before_ms'");
    await seedRuntime.dispose();

    // Fresh tab startup runs tabRpcHost.start() BEFORE engine.start() acquires leadership;
    // onLeaderChange(true) must notify tabRpcHost so the expired row is pruned.
    const nextRuntime = makeRuntime();
    cleanups.push(() => nextRuntime.dispose());
    await nextRuntime.start();
    expect(nextRuntime.engine.getState().isLeader).toBe(true);

    const deadline = Date.now() + 1_000;
    let remaining: unknown = { request_id: "req_runtime_expired" };
    while (Date.now() < deadline) {
      remaining = seedDb
        .query("SELECT request_id FROM local_rpc_dedup WHERE request_id = ?")
        .get("req_runtime_expired");
      if (remaining === null) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(remaining).toBeNull();
    const prunedMeta = seedDb
      .query<{ readonly value_text: string }, []>(
        "SELECT value_text FROM local_outbox_meta WHERE key = 'rpc_dedup_pruned_before_ms'",
      )
      .get();
    expect(Number(prunedMeta?.value_text)).toBeGreaterThan(expiredCreatedAt);
  });
});
