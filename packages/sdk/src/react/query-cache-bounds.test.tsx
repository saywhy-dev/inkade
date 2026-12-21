import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  LOCAL_SYNC_STORAGE_VERSION,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  SingleTabLeaderElector,
  SyncEngine,
  type ReplicaSyncMeta,
  type StoredSyncEntity,
} from "@inkade/sync-engine";
import {
  initializeSqliteSyncSchema,
  SqliteReplicaStore,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createInkadeClient } from "../client.ts";
import { inkadeQueryKeys } from "../query-keys.ts";
import { FIXED_TEST_ISO, makeTestDocument } from "../test-helpers.ts";
import { InkadeSdkProvider } from "./provider.tsx";
import { useInkadeDocument } from "./queries/documents.ts";
import {
  createBoundedDocumentDetailCacheController,
  DEFAULT_MAX_INACTIVE_DOCUMENT_DETAILS,
  DEFAULT_QUERY_GC_TIME_MS,
  DOCUMENT_DETAIL_GC_TIME_MS,
  installBoundedDocumentDetailCache,
} from "./query-cache-bounds.ts";
import { buildReplicaEntityRecord } from "./replica/replica-readers.ts";
import {
  SyncEngineProvider,
  useOptionalSyncEngine,
  type SyncEngineContextValue,
} from "./sync-provider.tsx";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomElementLike {
  remove(): void;
}
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): JsdomElementLike;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const activeClients: QueryClient[] = [];
const activeDbs: Database[] = [];
let activeDom: JsdomInstance | null = null;

function installDom(): JsdomInstance {
  if (activeDom) return activeDom;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
  for (const key of DOM_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" ? dom.window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  activeDom = dom;
  return dom;
}

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => void db.exec(sql),
    run: (sql, params) => {
      const compiled = db.query(sql);
      const res =
        params && params.length > 0 ? compiled.run(...(params as never[])) : compiled.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const compiled = db.query<T, never[]>(sql);
      return (
        (params && params.length > 0 ? compiled.get(...(params as never[])) : compiled.get()) ??
        null
      );
    },
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const compiled = db.query<T, never[]>(sql);
      return params && params.length > 0 ? compiled.all(...(params as never[])) : compiled.all();
    },
  };
}

function readyMeta(lastSeq: number): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "ep_bounds",
    lastSeq,
    scopeHash: null,
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: "srv_bounds",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: 1,
  };
}

function countInactiveDocumentDetails(queryClient: QueryClient): number {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentPrefix() })
    .filter(
      (q) =>
        q.queryKey.length === 3 &&
        typeof q.queryKey[2] === "string" &&
        q.queryKey[2].length > 0 &&
        q.getObserversCount() === 0 &&
        q.state.fetchStatus !== "fetching",
    ).length;
}

afterEach(async () => {
  while (activeClients.length > 0) activeClients.pop()?.clear();
  while (activeDbs.length > 0) activeDbs.pop()?.close();
  if (activeDom) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const prev = savedDescriptors.get(key);
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    }
    savedDescriptors.clear();
  }
});

describe("@inkade/sdk/react bounded document detail cache", () => {
  test("exports expected GC and LRU constants", () => {
    expect(DEFAULT_QUERY_GC_TIME_MS).toBe(5 * 60_000);
    expect(DOCUMENT_DETAIL_GC_TIME_MS).toBe(2 * 60_000);
    expect(DEFAULT_MAX_INACTIVE_DOCUMENT_DETAILS).toBe(20);
  });

  test("caps inactive document details at 20 while switching 60 x 256 KiB docs, spares active/fetching & non-detail keys, and leaks 0 LRU entries on clear", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: DEFAULT_QUERY_GC_TIME_MS } },
    });
    activeClients.push(queryClient);

    const controller = createBoundedDocumentDetailCacheController(queryClient, {
      maxInactiveDocuments: 20,
    });

    // Seed non-detail queries that must NEVER be evicted.
    const listKey = inkadeQueryKeys.documents({ limit: 50 });
    const spacesKey = inkadeQueryKeys.spaces(false);
    const revisionsKey = inkadeQueryKeys.revisions(asDocumentId("doc_0001"));
    queryClient.setQueryData(listKey, []);
    queryClient.setQueryData(spacesKey, []);
    queryClient.setQueryData(revisionsKey, []);

    // Keep doc_active observed and doc_fetching in-flight.
    const activeDocId = asDocumentId("doc_active");
    const activeKey = inkadeQueryKeys.document(activeDocId);
    queryClient.setQueryData(activeKey, { id: activeDocId, body: "active" });
    const activeObserver = new QueryObserver(queryClient, {
      queryKey: activeKey,
      queryFn: () => new Promise(() => undefined),
      staleTime: Infinity,
    });
    const unsubActive = activeObserver.subscribe(() => undefined);

    const fetchingDocId = asDocumentId("doc_fetching");
    const fetchingKey = inkadeQueryKeys.document(fetchingDocId);
    const fetchingObserver = new QueryObserver(queryClient, {
      queryKey: fetchingKey,
      queryFn: () => new Promise(() => undefined),
    });
    const unsubFetching = fetchingObserver.subscribe(() => undefined);
    unsubFetching(); // no observers, still fetchStatus === "fetching"

    expect(queryClient.getQueryCache().find({ queryKey: fetchingKey })?.state.fetchStatus).toBe(
      "fetching",
    );

    const payload256k = "x".repeat(256 * 1024);
    for (let i = 1; i <= 60; i += 1) {
      const id = asDocumentId(`doc_lru_${String(i).padStart(4, "0")}`);
      const key = inkadeQueryKeys.document(id);
      queryClient.setQueryData(key, { id, contentMarkdown: payload256k });
    }

    expect(countInactiveDocumentDetails(queryClient)).toBeLessThanOrEqual(20);
    expect(queryClient.getQueryData(activeKey)).toBeDefined();
    expect(queryClient.getQueryCache().find({ queryKey: fetchingKey })).toBeDefined();
    expect(queryClient.getQueryData(listKey)).toEqual([]);
    expect(queryClient.getQueryData(spacesKey)).toEqual([]);
    expect(queryClient.getQueryData(revisionsKey)).toEqual([]);

    // Oldest docs evicted, newest 20 kept.
    expect(queryClient.getQueryData(inkadeQueryKeys.document(asDocumentId("doc_lru_0001")))).toBeUndefined();
    expect(queryClient.getQueryData(inkadeQueryKeys.document(asDocumentId("doc_lru_0040")))).toBeUndefined();
    expect(queryClient.getQueryData(inkadeQueryKeys.document(asDocumentId("doc_lru_0041")))).toBeDefined();
    expect(queryClient.getQueryData(inkadeQueryKeys.document(asDocumentId("doc_lru_0060")))).toBeDefined();

    // Clearing queryClient removes all entries and empties internal LRU Map completely.
    unsubActive();
    queryClient.clear();
    expect(controller.getTrackedCount()).toBe(0);
    controller.unsubscribe();
  });

  test("switching 60 x 256 KiB docs via useInkadeDocument evicts oldest inactive details and re-opens evicted doc with 0 HTTP via SQLite Replica-First", async () => {
    const db = new Database(":memory:");
    activeDbs.push(db);
    const exec = createBunSqliteExecutor(db);
    await initializeSqliteSyncSchema(exec);
    const store = new SqliteReplicaStore(exec, "ns_bounded_docs");
    const wsId = asWorkspaceId("ws_bounds");
    const spcId = asSpaceId("spc_bounds");
    const largeBody = "b".repeat(256 * 1024);

    const seed: StoredSyncEntity[] = [];
    for (let i = 1; i <= 60; i += 1) {
      const id = asDocumentId(`doc_sw_${String(i).padStart(4, "0")}`);
      const doc = makeTestDocument({
        id,
        workspaceId: wsId,
        spaceId: spcId,
        title: `Large Doc ${i}`,
        slug: `large-doc-${i}`,
        contentMarkdown: largeBody,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      });
      seed.push({
        ...buildReplicaEntityRecord("document", id, doc, {
          spaceId: spcId,
          scopeRootType: "document",
          scopeRootId: id,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
        }),
        syncSeq: i,
      });
    }
    await store.applyEntriesMonotonic(seed, [], readyMeta(60));

    let httpCalls = 0;
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:19999",
      fetch: () => {
        httpCalls += 1;
        return Promise.reject(new Error("Unexpected HTTP call during Replica-First doc open"));
      },
    });
    const outbox = new MemoryOutboxStore("ns_bounded_docs");
    const engine = new SyncEngine({
      namespace: "ns_bounded_docs",
      transport: {
        whoami: () =>
          Promise.resolve({
            workspaceId: wsId,
            actorKey: "human:usr_1",
            serverInstanceId: "srv_bounds",
          }),
        pull: () => Promise.reject(new Error("unused")),
        push: () => Promise.reject(new Error("unused")),
        checksums: () => Promise.reject(new Error("unused")),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
      replicaStore: store,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
    });
    await engine.start();

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: DEFAULT_QUERY_GC_TIME_MS } },
    });
    activeClients.push(queryClient);
    const unsubBounds = installBoundedDocumentDetailCache(queryClient);

    const dom = installDom();
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    const root = createRoot(container);

    const docRef: { current: DocumentRecord | undefined } = { current: undefined };
    const readCurrentDoc = (ref: { readonly current: DocumentRecord | undefined }): DocumentRecord | undefined =>
      ref.current;
    let syncCtx: SyncEngineContextValue | null = null;
    function SyncRegistrar(): null {
      syncCtx = useOptionalSyncEngine();
      return null;
    }
    function DocViewer({ id }: { readonly id: DocumentId }) {
      const q = useInkadeDocument(id);
      docRef.current = q.data;
      return null;
    }

    const renderDoc = (id: DocumentId | null) => {
      act(() => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={client} queryClient={queryClient}>
              <SyncEngineProvider
                engine={engine}
                replicaStore={store}
                outboxStore={outbox}
                queryClient={queryClient}
              >
                <SyncRegistrar />
                {id ? <DocViewer id={id} /> : null}
              </SyncEngineProvider>
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
      });
    };

    try {
      renderDoc(null);
      act(() => {
        syncCtx?.realtimeFreshness?.setRealtimeConnected(true);
      });
      for (let i = 1; i <= 60; i += 1) {
        const id = asDocumentId(`doc_sw_${String(i).padStart(4, "0")}`);
        renderDoc(id);
        await act(async () => {
          await new Promise((r) => setTimeout(r, 0));
        });
      }

      const firstDocKey = inkadeQueryKeys.document(asDocumentId("doc_sw_0001"));
      const lastDocKey = inkadeQueryKeys.document(asDocumentId("doc_sw_0060"));
      const lastQuery = queryClient.getQueryCache().find({ queryKey: lastDocKey });

      expect(lastQuery?.options.gcTime).toBe(DOCUMENT_DETAIL_GC_TIME_MS);
      expect(countInactiveDocumentDetails(queryClient)).toBeLessThanOrEqual(20);
      expect(queryClient.getQueryData(firstDocKey)).toBeUndefined();
      expect(queryClient.getQueryData(lastDocKey)).toBeDefined();
      expect(httpCalls).toBe(0);

      // Re-open evicted doc_sw_0001: recovers instantaneously from SQLite replica with 0 HTTP.
      docRef.current = undefined;
      renderDoc(asDocumentId("doc_sw_0001"));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 5));
      });
      const reopenedDoc = readCurrentDoc(docRef);
      expect(reopenedDoc?.id).toBe(asDocumentId("doc_sw_0001"));
      expect(reopenedDoc?.title).toBe("Large Doc 1");
      expect(httpCalls).toBe(0);
    } finally {
      await engine.stop();
      act(() => {
        root.unmount();
      });
      container.remove();
      unsubBounds();
    }
  });
});
