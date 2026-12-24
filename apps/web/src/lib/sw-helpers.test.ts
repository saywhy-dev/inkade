import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
} from "@inkade/core";
import { createInkadeClient } from "@inkade/sdk";
import { getNamespaceAttachmentCacheName } from "@inkade/sync-engine/browser";
import {
  evictSwAttachmentCacheEntry,
  resolveCanonicalAttachmentCacheUrl,
  stageOfflineImageAttachment,
} from "./attachment-resolver.ts";
import { purgeSwAttachmentCache } from "./pwa-update.ts";
import {
  createSwNamespaceController,
  handleSwAttachmentDownload,
  isNavigationExcludedPath,
  LAZY_ASSET_PATH_RE,
  type SwGlobalScope,
  type SwMessageEvent,
} from "./sw-helpers.ts";
import { createWebSyncRuntime } from "./sync-runtime.ts";
import { resetWebSessionLifecycleForTests } from "./sync-runtime/web-session-lifecycle.ts";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import {
  createInMemoryCacheStorage,
  createInMemorySqliteDatabaseHarness,
  createInMemorySqliteWorkerPortFactory,
} from "../test-utils/sqlite-test-harness.ts";

function makeSwScope(caches: CacheStorage): {
  readonly swSelf: SwGlobalScope;
  readonly dispatchMessage: (data: unknown) => Promise<void>;
} {
  const messageHandlers: Array<(event: SwMessageEvent) => void> = [];
  const swSelf: SwGlobalScope = {
    location: new URL("https://app.inkade.test/") as unknown as Location,
    registration: { scope: "https://app.inkade.test/" } as ServiceWorkerRegistration,
    caches,
    skipWaiting: () => Promise.resolve(),
    addEventListener(type, listener) {
      if (type === "message") messageHandlers.push(listener);
    },
  };
  return {
    swSelf,
    dispatchMessage: async (data: unknown) => {
      const promises: Promise<unknown>[] = [];
      for (const h of messageHandlers) {
        h({
          data,
          ports: [],
          waitUntil: (p) => {
            promises.push(p);
          },
        });
      }
      await Promise.all(promises);
    },
  };
}

describe("Web V3.4b Service Worker CacheStorage attachment & WASM lazy-asset boundaries", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let prevCachesDesc: PropertyDescriptor | undefined;

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
    if (prevCachesDesc) {
      Object.defineProperty(globalThis, "caches", prevCachesDesc);
      prevCachesDesc = undefined;
    } else {
      Reflect.deleteProperty(globalThis, "caches");
    }
    resetWebSessionLifecycleForTests();
  });

  it("stages attachment to CacheStorage, serves offline with sandbox + nosniff, enforces namespace isolation, and evicts explicitly", async () => {
    const harness: WebDomHarness = installWebDomHarness({ url: "https://app.inkade.test/" });
    cleanups.push(() => harness.cleanup());

    const memoryCaches = createInMemoryCacheStorage();
    prevCachesDesc = Object.getOwnPropertyDescriptor(globalThis, "caches");
    Reflect.set(globalThis, "caches", memoryCaches);

    const workerFactory = createInMemorySqliteWorkerPortFactory();
    cleanups.push(() => workerFactory.disposeAll());

    const attBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const file = new File([attBytes], "diagram.png", { type: "image/png" });
    const docId = asDocumentId("doc_sw_att_1");
    const wsId = asWorkspaceId("ws_sw");

    let fetchCount = 0;
    const client = createInkadeClient({
      baseUrl: "https://app.inkade.test",
      fetch: () => {
        fetchCount += 1;
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });

    const runtimeA = createWebSyncRuntime({
      client,
      embed: false,
      workspaceId: wsId,
      principalId: "usr_sw_a",
      serverInstanceId: "srv_sw",
      initialOnline: false,
      webLocks: null,
      workerPortFactory: workerFactory.createPort,
    });
    cleanups.push(() => runtimeA.dispose());
    await runtimeA.start();

    const staged = await stageOfflineImageAttachment(runtimeA.engine, {
      documentId: docId,
      file,
    });

    // 1. SW serves staged attachment directly from CacheStorage("inkade-att-${ns}") with sandbox headers
    const { swSelf, dispatchMessage } = makeSwScope(memoryCaches);
    const nsCtrl = createSwNamespaceController(swSelf);
    await nsCtrl.persistActiveNamespace(runtimeA.namespace);
    await dispatchMessage({ type: "INKADE_SW_SET_NAMESPACE", namespace: runtimeA.namespace });

    const reqUrl = resolveCanonicalAttachmentCacheUrl(staged.url, "https://app.inkade.test");
    const hitResp = await handleSwAttachmentDownload(
      swSelf,
      nsCtrl.readPersistedNamespace,
      new Request(reqUrl),
    );
    expect(hitResp.status).toBe(200);
    expect(hitResp.headers.get("Content-Type")).toBe("image/png");
    expect(hitResp.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(hitResp.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(new Uint8Array(await hitResp.arrayBuffer())).toEqual(attBytes);
    expect(fetchCount).toBe(0);

    // 2. Cross-namespace isolation: switching SW active namespace to ns_b MUST NOT read ns_a attachment
    await nsCtrl.persistActiveNamespace("ns_isolated_b");
    const prevFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      () => Promise.resolve(new Response("server-miss", { status: 404 })),
      { preconnect: () => undefined },
    );
    try {
      const crossResp = await handleSwAttachmentDownload(
        swSelf,
        nsCtrl.readPersistedNamespace,
        new Request(reqUrl),
      );
      expect(crossResp.status).toBe(404);
    } finally {
      globalThis.fetch = prevFetch;
    }

    // 3. Explicit eviction cleanly deletes the canonical CacheStorage entry
    await evictSwAttachmentCacheEntry(runtimeA.namespace, staged.attachmentId, "https://app.inkade.test");
    const nsBucket = await memoryCaches.open(getNamespaceAttachmentCacheName(runtimeA.namespace));
    expect(await nsBucket.match(reqUrl)).toBeUndefined();
  });

  it("SyncEngine upload and orphan GC invoke onAttachmentEvicted and clear CacheStorage entries for <=1MiB and >1MiB attachments", async () => {
    const harness = installWebDomHarness({ url: "https://app.inkade.test/" });
    cleanups.push(() => harness.cleanup());

    const memoryCaches = createInMemoryCacheStorage();
    prevCachesDesc = Object.getOwnPropertyDescriptor(globalThis, "caches");
    Reflect.set(globalThis, "caches", memoryCaches);

    const largeBytes = new Uint8Array(1024 * 1024 + 64);
    largeBytes.fill(7);
    const smallBytes = new Uint8Array([1, 2, 3, 4]);
    const spilledRefs = new Map<string, Uint8Array>();

    const dbHarness = createInMemorySqliteDatabaseHarness();
    cleanups.push(() => dbHarness.close());

    const client = createInkadeClient({
      baseUrl: "https://app.inkade.test",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/auth/whoami")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                workspaceId: "ws_gc",
                serverInstanceId: "srv_gc",
                principalKind: "user",
                userId: "usr_gc",
                tokenId: null,
                tokenName: "gc-user",
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/v1/attachments")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                attachment: {
                  id: "att_uploaded_srv_1",
                  documentId: "doc_gc_1",
                  filename: "small.png",
                  mimeType: "image/png",
                  byteSize: smallBytes.byteLength,
                  sha256: sha256Hex(smallBytes),
                  createdAt: "2026-12-15T00:00:00.000Z",
                },
                downloadUrl: "/api/v1/attachments/att_uploaded_srv_1/download",
              }),
              { status: 201, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/v1/sync/push")) {
          const parsedBody =
            typeof init?.body === "string"
              ? (JSON.parse(init.body) as {
                  readonly mutations?: Array<{
                    readonly mutationId: string;
                    readonly op?: { readonly entityType?: string; readonly entityId?: string };
                  }>;
                })
              : {};
          const results = (parsedBody.mutations ?? []).map((m) => ({
            mutationId: m.mutationId,
            status: "applied",
            entityType: m.op?.entityType ?? "document",
            canonicalEntityId: m.op?.entityId ?? "doc_gc_1",
            newVersion: 2,
            syncSeq: 2,
          }));
          return Promise.resolve(
            new Response(
              JSON.stringify({
                protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                workspaceSchemaVersion: 1,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                serverCurrentSeq: 2,
                syncEpoch: "ep_sw",
                results,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/v1/sync/pull")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                workspaceSchemaVersion: 1,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                serverInstanceId: "srv_gc",
                serverCurrentSeq: 1,
                bootstrapStartSeq: null,
                syncEpoch: "ep_sw",
                scopeHash: "sc_sw",
                hasMore: false,
                nextCursor: null,
                appliedSeq: 1,
                rebootstrapRequired: false,
                rebootstrapReason: null,
                entries: [],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/v1/sync/checksums")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                syncEpoch: "ep_sw",
                serverCurrentSeq: 1,
                stale: false,
                buckets: [],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, serverSeq: 1, serverCurrentSeq: 1, syncEpoch: "ep_sw" }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      },
    });

    const runtime = createWebSyncRuntime({
      client,
      embed: false,
      workspaceId: asWorkspaceId("ws_gc"),
      principalId: "usr_gc",
      serverInstanceId: "srv_gc",
      initialOnline: false,
      webLocks: null,
      sqliteExecutor: dbHarness.executor,
      externalBlobStorage: {
        put(ns, attId, bytes) {
          const ref = `opfs:inkade-blobs/${ns}/${attId}`;
          spilledRefs.set(ref, bytes.slice());
          return Promise.resolve(ref);
        },
        get(ref) {
          const bytes = spilledRefs.get(ref);
          if (!bytes) return Promise.reject(new Error(`Missing spilled blob ${ref}`));
          return Promise.resolve(bytes);
        },
        delete(ref) {
          spilledRefs.delete(ref);
          return Promise.resolve();
        },
        clearNamespace() {
          spilledRefs.clear();
          return Promise.resolve();
        },
      },
    });
    cleanups.push(() => runtime.dispose());
    await runtime.start();

    await runtime.replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_sw",
      lastSeq: 1,
      scopeHash: "sc_sw",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: Date.now(),
      lastPullAt: Date.now(),
      lastPushAt: Date.now(),
      serverInstanceId: "srv_gc",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });

    const docId = asDocumentId("doc_gc_1");
    const smallStaged = await stageOfflineImageAttachment(runtime.engine, {
      documentId: docId,
      file: new File([smallBytes], "small.png", { type: "image/png" }),
    });
    const largeStaged = await stageOfflineImageAttachment(runtime.engine, {
      documentId: docId,
      file: new File([largeBytes], "large.png", { type: "image/png" }),
    });

    // Reference only `smallStaged` in `doc_gc_1` so `smallStaged` uploads via runAttachmentUploadPhase
    await runtime.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: null,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-15T00:00:00.000Z",
        data: {
          id: docId,
          title: "Doc with small attachment",
          kind: "article",
          contentMarkdown: `![small](${smallStaged.url})`,
        },
      },
    ]);

    expect(spilledRefs.size).toBe(1);
    const cacheBucket = await memoryCaches.open(getNamespaceAttachmentCacheName(runtime.namespace));
    const smallUrl = resolveCanonicalAttachmentCacheUrl(smallStaged.url, "https://app.inkade.test");
    const largeUrl = resolveCanonicalAttachmentCacheUrl(largeStaged.url, "https://app.inkade.test");
    expect(await cacheBucket.match(smallUrl)).toBeDefined();
    expect(await cacheBucket.match(largeUrl)).toBeDefined();

    // Mark >1MiB blob already uploaded + expired past retention; keep <=1MiB pending upload
    expect((await runtime.inspectDiagnostics()).storageBackend).toBe("sqlite-in-memory");
    await runtime.outboxStore.updatePendingBlob(asAttachmentId(largeStaged.attachmentId), {
      status: "uploaded",
      orphanedAt: "2020-01-01T00:00:00.000Z",
    });

    runtime.engine.setOnline(true);
    await runtime.engine.syncNow();

    expect(runtime.engine.getState().lastError).toBeNull();
    expect(spilledRefs.size).toBe(0);
    expect(await cacheBucket.match(smallUrl)).toBeUndefined();
    expect(await cacheBucket.match(largeUrl)).toBeUndefined();
  });

  it("LAZY_ASSET_PATH_RE matches lazy .wasm and .mjs modules (wa-sqlite-async.wasm, pdf.worker.min.mjs) alongside JS/CSS/woff2", () => {
    expect(LAZY_ASSET_PATH_RE.test("/assets/wa-sqlite-async-abc123.wasm")).toBe(true);
    expect(LAZY_ASSET_PATH_RE.test("/assets/pdf.worker.min-xyz789.mjs")).toBe(true);
    expect(LAZY_ASSET_PATH_RE.test("/assets/vendor-mermaid-123.js")).toBe(true);
    expect(LAZY_ASSET_PATH_RE.test("/api/v1/attachments/att_1/download")).toBe(false);
  });

  it("isNavigationExcludedPath excludes /share/* and /site/* SSR routes including basePath prefixes (F-P3-07)", () => {
    expect(isNavigationExcludedPath("/share", "")).toBe(true);
    expect(isNavigationExcludedPath("/share/tok_abc", "")).toBe(true);
    expect(isNavigationExcludedPath("/site", "")).toBe(true);
    expect(isNavigationExcludedPath("/site/garden", "")).toBe(true);
    expect(isNavigationExcludedPath("/site/garden/launch-notes", "")).toBe(true);
    expect(isNavigationExcludedPath("/site/demo/feed.xml", "")).toBe(true);
    expect(isNavigationExcludedPath("/notes/share/tok_abc", "/notes")).toBe(true);
    expect(isNavigationExcludedPath("/notes/site/demo/doc", "/notes")).toBe(true);
    expect(isNavigationExcludedPath("/api/v1/documents", "")).toBe(true);
    expect(isNavigationExcludedPath("/mcp", "")).toBe(true);
    expect(isNavigationExcludedPath("/sandbox/art_1", "")).toBe(true);
    expect(isNavigationExcludedPath("/docs/doc_123", "")).toBe(false);
    expect(isNavigationExcludedPath("/", "")).toBe(false);
  });

  it("[P1-4] purgeNamespaceBucket rejects on caches.delete errors and purgeSwAttachmentCache fails-loud in strict mode", async () => {
    const ns = "ns_p14_sw_purge";
    const failingCaches = {
      delete: () => Promise.reject(new Error("CacheStorage delete I/O failure")),
      open: () => Promise.reject(new Error("CacheStorage open unavailable")),
      keys: () => Promise.resolve([]),
      has: () => Promise.resolve(false),
      match: () => Promise.resolve(undefined),
    } as unknown as CacheStorage;

    const expectRejectMsg = async (promise: Promise<unknown>, substr: string): Promise<void> => {
      let caught: unknown = null;
      try {
        await promise;
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain(substr);
    };

    const { swSelf } = makeSwScope(failingCaches);
    const nsCtrl = createSwNamespaceController(swSelf);
    await expectRejectMsg(nsCtrl.purgeNamespaceBucket(ns), "CacheStorage delete I/O failure");

    const noSw = {
      controller: null,
      ready: Promise.resolve({ active: null }),
      register: () => Promise.reject(new Error("unused")),
      getRegistration: () => Promise.resolve(undefined),
      addEventListener() {},
      removeEventListener() {},
    };
    const prevCachesDesc = Object.getOwnPropertyDescriptor(globalThis, "caches");
    try {
      Object.defineProperty(globalThis, "caches", {
        configurable: true,
        writable: true,
        value: failingCaches,
      });

      // Page-side CacheStorage rejection fails loudly under default strict mode
      await expectRejectMsg(
        purgeSwAttachmentCache(ns, { serviceWorker: noSw }),
        "CacheStorage delete I/O failure",
      );

      // strict: false logs warning without throwing
      await purgeSwAttachmentCache(ns, { serviceWorker: noSw, strict: false });

      // Missing page-side caches relies on SW MessageChannel ack; SW failure rejects loudly
      Reflect.deleteProperty(globalThis, "caches");
      const failSwContainer = {
        controller: {
          postMessage(_msg: unknown, transfer?: Transferable[]) {
            const port = transfer?.[0] as MessagePort | undefined;
            port?.postMessage({ ok: false, error: "SW cache bucket locked" });
          },
        },
        ready: Promise.resolve({
          active: {
            postMessage(_msg: unknown, transfer?: Transferable[]) {
              const port = transfer?.[0] as MessagePort | undefined;
              port?.postMessage({ ok: false, error: "SW cache bucket locked" });
            },
          },
        }),
        register: () => Promise.reject(new Error("unused")),
        addEventListener() {},
        removeEventListener() {},
        getRegistration: () => Promise.resolve(undefined),
      };
      await expectRejectMsg(
        purgeSwAttachmentCache(ns, { serviceWorker: failSwContainer, ackTimeoutMs: 500 }),
        "SW cache bucket locked",
      );

      // SW MessageChannel ok: true resolves cleanly
      const okSwContainer = {
        controller: {
          postMessage(_msg: unknown, transfer?: Transferable[]) {
            const port = transfer?.[0] as MessagePort | undefined;
            port?.postMessage({ ok: true });
          },
        },
        ready: Promise.resolve({
          active: {
            postMessage(_msg: unknown, transfer?: Transferable[]) {
              const port = transfer?.[0] as MessagePort | undefined;
              port?.postMessage({ ok: true });
            },
          },
        }),
        register: () => Promise.reject(new Error("unused")),
        addEventListener() {},
        removeEventListener() {},
        getRegistration: () => Promise.resolve(undefined),
      };
      await purgeSwAttachmentCache(ns, { serviceWorker: okSwContainer, ackTimeoutMs: 500 });
    } finally {
      if (prevCachesDesc) Object.defineProperty(globalThis, "caches", prevCachesDesc);
      else Reflect.deleteProperty(globalThis, "caches");
    }
  });

  it("[P2-3] handleSwAttachmentDownload enforces nosniff and sandbox headers when writing first online fetch to CacheStorage", async () => {
    const ns = "ns_p23_online_cache";
    const memoryCaches = createInMemoryCacheStorage();
    const { swSelf } = makeSwScope(memoryCaches);
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      )) as unknown as typeof fetch;
    try {
      const req = new Request("https://app.inkade.test/api/v1/attachments/att_p23_online/download");
      const resp = await handleSwAttachmentDownload(swSelf, () => Promise.resolve(ns), req);
      expect(resp.status).toBe(200);

      const cache = await memoryCaches.open(getNamespaceAttachmentCacheName(ns));
      const cachedResp = await cache.match(req.url);
      expect(cachedResp).toBeDefined();
      expect(cachedResp?.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(cachedResp?.headers.get("Content-Security-Policy")).toBe("sandbox");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("skips CacheStorage put when namespace is purged or switched while attachment fetch is in flight", async () => {
    const memoryCaches = createInMemoryCacheStorage();
    const { swSelf } = makeSwScope(memoryCaches);
    const nsCtrl = createSwNamespaceController(swSelf);
    const prevFetch = globalThis.fetch;

    const runRace = async (
      duringFetch: () => Promise<void>,
      url: string,
    ): Promise<Response> => {
      let releaseFetch!: () => void;
      let fetchStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        fetchStarted = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        releaseFetch = resolve;
      });
      globalThis.fetch = (() => {
        fetchStarted();
        return gate.then(
          () =>
            new Response(new Uint8Array([1, 2, 3, 4]), {
              status: 200,
              headers: { "content-type": "image/png" },
            }),
        );
      }) as unknown as typeof fetch;
      const downloadPromise = handleSwAttachmentDownload(
        swSelf,
        nsCtrl.readPersistedNamespace,
        new Request(url),
      );
      await started;
      await duringFetch();
      releaseFetch();
      return downloadPromise;
    };

    try {
      // 1. Purge during in-flight fetch must not repopulate the purged namespace bucket.
      const urlPurge = "https://app.inkade.test/api/v1/attachments/att_race_purge/download";
      await nsCtrl.persistActiveNamespace("ns_epoch_a");
      const purgeResp = await runRace(() => nsCtrl.purgeNamespaceBucket("ns_epoch_a"), urlPurge);
      expect(purgeResp.status).toBe(200);
      expect(await (await memoryCaches.open(getNamespaceAttachmentCacheName("ns_epoch_a"))).match(urlPurge)).toBeUndefined();

      // 2. Switch A -> B during in-flight fetch must not write to either A or B.
      const urlSwitch = "https://app.inkade.test/api/v1/attachments/att_race_switch/download";
      await nsCtrl.persistActiveNamespace("ns_epoch_a");
      const switchResp = await runRace(() => nsCtrl.persistActiveNamespace("ns_epoch_b"), urlSwitch);
      expect(switchResp.status).toBe(200);
      expect(await (await memoryCaches.open(getNamespaceAttachmentCacheName("ns_epoch_a"))).match(urlSwitch)).toBeUndefined();
      expect(await (await memoryCaches.open(getNamespaceAttachmentCacheName("ns_epoch_b"))).match(urlSwitch)).toBeUndefined();

      // 3. Switch A -> B -> A (ABA) during in-flight fetch must still be rejected by namespaceEpoch.
      const urlAba = "https://app.inkade.test/api/v1/attachments/att_race_aba/download";
      await nsCtrl.persistActiveNamespace("ns_epoch_a");
      const abaResp = await runRace(async () => {
        await nsCtrl.persistActiveNamespace("ns_epoch_b");
        await nsCtrl.persistActiveNamespace("ns_epoch_a");
      }, urlAba);
      expect(abaResp.status).toBe(200);
      expect(await (await memoryCaches.open(getNamespaceAttachmentCacheName("ns_epoch_a"))).match(urlAba)).toBeUndefined();

      // 4. Cold-start concurrent readPersistedNamespace must not overwrite a newer persistActiveNamespace.
      const metaCache = await memoryCaches.open("inkade-sw-meta");
      await metaCache.put(
        "https://app.inkade.test/__inkade_sw_meta/active-namespace",
        new Response(JSON.stringify({ namespace: "ns_cold_a" }), {
          headers: { "content-type": "application/json" },
        }),
      );
      let releaseColdMatch!: () => void;
      let coldMatchPaused!: () => void;
      const coldPausedPromise = new Promise<void>((resolve) => {
        coldMatchPaused = resolve;
      });
      const coldGate = new Promise<void>((resolve) => {
        releaseColdMatch = resolve;
      });
      let interceptFirstMetaRead = true;
      const gatedCaches: SwGlobalScope["caches"] = {
        ...memoryCaches,
        open: async (name: string) => {
          const inner = await memoryCaches.open(name);
          if (name !== "inkade-sw-meta" || !interceptFirstMetaRead) return inner;
          interceptFirstMetaRead = false;
          return {
            ...inner,
            match: async (req, options) => {
              coldMatchPaused();
              await coldGate;
              return inner.match(req, options);
            },
          };
        },
        delete: (name: string) => memoryCaches.delete(name),
        keys: () => memoryCaches.keys(),
      };
      const coldScope = makeSwScope(gatedCaches).swSelf;
      const coldCtrl = createSwNamespaceController(coldScope);
      const pendingRead = coldCtrl.readPersistedNamespace();
      await coldPausedPromise;
      await coldCtrl.persistActiveNamespace("ns_cold_b");
      releaseColdMatch();
      expect(await pendingRead).toBe("ns_cold_b");
      expect(await coldCtrl.readPersistedNamespace()).toBe("ns_cold_b");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
