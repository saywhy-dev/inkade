import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type SemanticSearchResult,
} from "@inkade/core";
import {
  initializeSqliteSyncSchema,
  SqliteFtsSearchIndex,
  SqliteReplicaStore,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type React from "react";
import { act, useLayoutEffect } from "react";
import { createInkadeClient, type FetchLike } from "../../client.ts";
import {
  FIXED_TEST_ISO,
  makeTestDocument,
  waitForCondition,
} from "../../test-helpers.ts";
import { InkadeSdkProvider } from "../provider.tsx";
import {
  useInstantHybridSearch,
  type UseInstantHybridSearchOptions,
  type UseInstantHybridSearchParams,
  type UseInstantHybridSearchResult,
} from "./unified-search.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): unknown;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../../ui/package.json"));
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
const cleanups: Array<() => Promise<void>> = [];
const activeClients: QueryClient[] = [];
const activeDbs: Database[] = [];
let activeDom: JsdomInstance | null = null;

function installHeadlessDom(): JsdomInstance {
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

function makeQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
  activeClients.push(qc);
  return qc;
}

function createBunSqliteExecutor(db: Database): SqliteExecutor {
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

async function setupSqliteStores(): Promise<{
  readonly replicaStore: SqliteReplicaStore;
  readonly searchIndex: SqliteFtsSearchIndex;
}> {
  const db = new Database(":memory:");
  activeDbs.push(db);
  const executor = createBunSqliteExecutor(db);
  await initializeSqliteSyncSchema(executor);
  return {
    replicaStore: new SqliteReplicaStore(executor, "ns_sdk_instant_search"),
    searchIndex: new SqliteFtsSearchIndex(executor),
  };
}

function makeDocEntry(docId: string, title: string, contentText: string, syncSeq: number, extra?: { readonly spaceId?: string; readonly tags?: readonly string[]; readonly kind?: "article" | "outline" | "clip" }) {
  const spaceId = asSpaceId(extra?.spaceId ?? "spc_research");
  const typedDocId = asDocumentId(docId);
  const doc = makeTestDocument({
    id: typedDocId,
    workspaceId: asWorkspaceId("ws_default"),
    spaceId,
    title,
    slug: docId,
    kind: extra?.kind ?? "article",
    tags: extra?.tags ? [...extra.tags] : ["perf"],
    excerpt: contentText.slice(0, 140),
    contentText,
    updatedAt: FIXED_TEST_ISO,
  });
  return {
    key: `document:${typedDocId}`,
    entityType: "document" as const,
    entityId: typedDocId,
    spaceId,
    scopeRootType: "document" as const,
    scopeRootId: typedDocId,
    syncSeq,
    version: 1,
    updatedAt: FIXED_TEST_ISO,
    data: doc,
  };
}

async function flushTick(ms = 10): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function InstantSearchHarness(props: {
  readonly params: UseInstantHybridSearchParams;
  readonly options?: UseInstantHybridSearchOptions;
  readonly onSnapshot: (result: UseInstantHybridSearchResult) => void;
}): React.ReactElement | null {
  const result = useInstantHybridSearch(props.params, props.options);
  useLayoutEffect(() => {
    props.onSnapshot(result);
  });
  return null;
}

async function renderInstantSearch(args: {
  readonly client: ReturnType<typeof createInkadeClient>;
  readonly queryClient: QueryClient;
  readonly params: UseInstantHybridSearchParams;
  readonly options?: UseInstantHybridSearchOptions;
  readonly onSnapshot: (result: UseInstantHybridSearchResult) => void;
}): Promise<{
  rerender: (params: UseInstantHybridSearchParams, options?: UseInstantHybridSearchOptions) => Promise<void>;
}> {
  const dom = installHeadlessDom();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);

  const renderElement = (
    params: UseInstantHybridSearchParams,
    options?: UseInstantHybridSearchOptions,
  ): React.ReactElement => (
    <QueryClientProvider client={args.queryClient}>
      <InkadeSdkProvider client={args.client} queryClient={args.queryClient}>
        <InstantSearchHarness
          params={params}
          {...(options !== undefined ? { options } : {})}
          onSnapshot={args.onSnapshot}
        />
      </InkadeSdkProvider>
    </QueryClientProvider>
  );

  act(() => {
    root.render(renderElement(args.params, args.options));
  });
  await flushTick();

  cleanups.push(async () => {
    act(() => {
      root.unmount();
    });
    await flushTick(0);
  });

  return {
    rerender: async (params, options) => {
      act(() => {
        root.render(renderElement(params, options));
      });
      await flushTick(0);
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  while (activeClients.length > 0) {
    activeClients.pop()?.clear();
  }
  while (activeDbs.length > 0) {
    activeDbs.pop()?.close();
  }
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const prev = savedDescriptors.get(key);
      if (prev) {
        Object.defineProperty(globalThis, key, prev);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    }
    savedDescriptors.clear();
  }
});

describe("useInstantHybridSearch", () => {
  test("renders Phase 1 single-SQL FTS5 hits immediately in hybrid and semantic modes while remote is pending (0 getEntity calls) and merges Phase 2 smoothly without flicker", async () => {
    const { replicaStore, searchIndex } = await setupSqliteStores();
    await replicaStore.applyEntriesMonotonic([
      makeDocEntry("doc_local_quantum", "Quantum Sync Engine", "Two-phase quantum offline indexing benchmark.", 1),
    ]);

    let getEntityCalls = 0;
    const origGetEntity = replicaStore.getEntity.bind(replicaStore);
    replicaStore.getEntity = async (...args) => {
      getEntityCalls += 1;
      return origGetEntity(...args);
    };

    const hybridDeferred = createDeferred<SemanticSearchResult>();
    const semanticDeferred = createDeferred<SemanticSearchResult>();

    const noopFetch: FetchLike = () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4100", token: "tok_test", fetch: noopFetch });
    client.search.semantic = (input) =>
      input.mode === "semantic" ? semanticDeferred.promise : hybridDeferred.promise;

    const snapshots: UseInstantHybridSearchResult[] = [];
    const queryClient = makeQueryClient();

    await renderInstantSearch({
      client,
      queryClient,
      params: { query: "quantum", limit: 20 },
      options: {
        remoteMode: "hybrid",
        debounceMs: 25,
        searchIndex,
        replicaStore,
      },
      onSnapshot: (res) => {
        snapshots.push(res);
      },
    });

    await waitForCondition(
      () => snapshots.at(-1)?.items.some((item) => item.entityId === "doc_local_quantum"),
    );

    const phase1Snapshot = snapshots.at(-1)!;
    expect(phase1Snapshot.items.map((item) => item.entityId)).toEqual(["doc_local_quantum"]);
    expect(phase1Snapshot.items[0]?.source).toBe("local");
    expect(phase1Snapshot.items[0]?.matchSource).toBe("keyword");
    expect(phase1Snapshot.isRemoteLoading).toBe(true);
    expect(getEntityCalls).toBe(0);

    const itemCountAfterPhase1 = snapshots.findIndex((s) => s.items.length > 0);
    hybridDeferred.resolve({
      hits: [
        {
          entityType: "document",
          entityId: "doc_local_quantum",
          documentId: asDocumentId("doc_local_quantum"),
          nodeId: null,
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "Quantum Sync Engine",
          snippet: "Remote semantic snippet",
          tags: ["perf"],
          score: 0.99,
          updatedAt: FIXED_TEST_ISO,
          matchSource: "hybrid",
        },
        {
          entityType: "document",
          entityId: "doc_remote_vector",
          documentId: asDocumentId("doc_remote_vector"),
          nodeId: null,
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "Semantic Vector Match",
          snippet: "Semantic match only",
          tags: ["ai"],
          score: 0.85,
          updatedAt: FIXED_TEST_ISO,
          matchSource: "semantic",
        },
      ],
      mode: "hybrid",
      provider: "test",
      model: "test-model",
    });

    await waitForCondition(
      () => snapshots.at(-1)?.items.some((item) => item.entityId === "doc_remote_vector"),
    );

    // Local hits must remain visible without any empty flash between Phase 1 and Phase 2 merge
    const postPhase1Snapshots = snapshots.slice(itemCountAfterPhase1);
    expect(postPhase1Snapshots.every((s) => s.items.length > 0)).toBe(true);

    const merged = snapshots.at(-1)!;
    expect(merged.items.map((item) => item.entityId)).toEqual(["doc_local_quantum", "doc_remote_vector"]);
    expect(merged.items[0]?.matchSource).toBe("hybrid");
    expect(merged.items[1]?.matchSource).toBe("semantic");
    expect(getEntityCalls).toBe(0);

    // Also verify pure `semantic` mode renders local FTS5 on frame 1 while pending, then merges remote semantic hits
    const semanticSnapshots: UseInstantHybridSearchResult[] = [];
    await renderInstantSearch({
      client,
      queryClient: makeQueryClient(),
      params: { query: "quantum", limit: 20 },
      options: {
        remoteMode: "semantic",
        debounceMs: 25,
        searchIndex,
        replicaStore,
      },
      onSnapshot: (res) => {
        semanticSnapshots.push(res);
      },
    });

    await waitForCondition(
      () => semanticSnapshots.at(-1)?.items.some((item) => item.entityId === "doc_local_quantum"),
    );
    expect(semanticSnapshots.at(-1)?.isRemoteLoading).toBe(true);

    semanticDeferred.resolve({
      hits: [
        {
          entityType: "document",
          entityId: "doc_pure_semantic",
          documentId: asDocumentId("doc_pure_semantic"),
          nodeId: null,
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "Pure Semantic Neighbor",
          snippet: "semantic neighbor",
          tags: [],
          score: 0.91,
          updatedAt: FIXED_TEST_ISO,
          matchSource: "semantic",
        },
      ],
      mode: "semantic",
      provider: "test",
      model: "test-model",
    });

    await waitForCondition(
      () => semanticSnapshots.at(-1)?.items.some((item) => item.entityId === "doc_pure_semantic"),
    );
    expect(semanticSnapshots.at(-1)?.items.map((i) => i.entityId)).toContain("doc_local_quantum");
    expect(semanticSnapshots.at(-1)?.items.map((i) => i.entityId)).toContain("doc_pure_semantic");
    expect(getEntityCalls).toBe(0);
  });

  test("enforces B5 AbortSignal cancellation, drops stale 403/timeout errors, and deduplicates onSemanticFallback per activeSearchIdentity", async () => {
    const { replicaStore, searchIndex } = await setupSqliteStores();
    await replicaStore.applyEntriesMonotonic([
      makeDocEntry("doc_alpha", "Alpha Protocol", "Alpha content", 1),
      makeDocEntry("doc_beta", "Beta Protocol", "Beta content", 2),
    ]);

    const alphaSemantic = createDeferred<SemanticSearchResult>();
    let alphaSignal: AbortSignal | undefined;
    let betaSemanticCalls = 0;

    const noopFetch: FetchLike = () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4100", token: "tok_test", fetch: noopFetch });
    client.search.semantic = (input, opts) => {
      if (input.q === "alpha") {
        alphaSignal = opts?.signal;
        return alphaSemantic.promise;
      }
      betaSemanticCalls += 1;
      return Promise.reject(Object.assign(new Error("Semantic forbidden"), { status: 403 }));
    };
    client.search.query = (input) => {
      if (input.q === "alpha") {
        return Promise.resolve({
          hits: [
            {
              entityType: "document",
              entityId: "doc_alpha_stale_remote",
              documentId: asDocumentId("doc_alpha_stale_remote"),
              nodeId: null,
              spaceId: asSpaceId("spc_research"),
              kind: "article",
              title: "Stale Alpha Remote",
              snippet: "must never overwrite beta",
              tags: [],
              score: 100,
              updatedAt: FIXED_TEST_ISO,
              trustTier: "owner_authored",
            },
          ],
          nextCursor: null,
          hasMore: false,
          trustTier: "owner_authored",
        });
      }
      return Promise.resolve({
        hits: [
          {
            entityType: "document",
            entityId: "doc_beta",
            documentId: asDocumentId("doc_beta"),
            nodeId: null,
            spaceId: asSpaceId("spc_research"),
            kind: "article",
            title: "Beta Protocol",
            snippet: "keyword fallback beta",
            tags: ["perf"],
            score: 10,
            updatedAt: FIXED_TEST_ISO,
            trustTier: "owner_authored",
          },
        ],
        nextCursor: null,
        hasMore: false,
        trustTier: "owner_authored",
      });
    };

    const fallbackCalls: Array<{ readonly err: unknown; readonly identity: string }> = [];
    const remoteErrors: Array<{ readonly err: unknown; readonly identity: string }> = [];
    const snapshots: UseInstantHybridSearchResult[] = [];
    const queryClient = makeQueryClient();

    const options: UseInstantHybridSearchOptions = {
      remoteMode: "hybrid",
      debounceMs: 15,
      searchIndex,
      replicaStore,
      onSemanticFallback: (err, identity) => fallbackCalls.push({ err, identity }),
      onRemoteError: (err, identity) => remoteErrors.push({ err, identity }),
    };

    const mounted = await renderInstantSearch({
      client,
      queryClient,
      params: { query: "alpha", limit: 10 },
      options,
      onSnapshot: (res) => {
        snapshots.push(res);
      },
    });

    await waitForCondition(() => alphaSignal !== undefined);
    expect(alphaSignal?.aborted).toBe(false);

    // Rapidly edit query to "beta" while "alpha" is still in flight
    await mounted.rerender({ query: "beta", limit: 10 }, options);
    expect(alphaSignal?.aborted).toBe(true);

    // Reject aborted "alpha" request with non-abort 403 error to test stale-response isolation
    alphaSemantic.reject(Object.assign(new Error("Stale 403 error"), { status: 403 }));
    await flushTick(35);

    await waitForCondition(
      () => fallbackCalls.length === 1 && snapshots.at(-1)?.semanticFallbackError !== null,
    );

    // Trigger additional re-render with padded whitespace on identical activeSearchIdentity (" beta ")
    await mounted.rerender({ query: " beta ", limit: 10 }, options);
    await flushTick(20);

    const latest = snapshots.at(-1)!;
    expect(betaSemanticCalls).toBe(1);
    expect(fallbackCalls).toHaveLength(1);
    expect(fallbackCalls[0]?.identity).toBe(latest.activeSearchIdentity);
    expect(remoteErrors).toHaveLength(0);
    expect(latest.items.map((i) => i.entityId)).toEqual(["doc_beta"]);
    expect(latest.items.some((i) => i.entityId === "doc_alpha_stale_remote")).toBe(false);
    expect(latest.semanticFallbackError).toBeInstanceOf(Error);
  });

  test("uses O(1) hasAnyEntities with zero listEntities calls on zero-hit local searches (empty & non-empty stores)", async () => {
    // Part A: Empty mock replica store implementing O(1) hasAnyEntities and throwing on listEntities
    let mockListCalls = 0;
    let mockHasAnyCalls = 0;
    let checkedEntityTypes: readonly string[] | undefined;

    const emptyReplicaStore: LocalReplicaStore = {
      namespace: "ns_empty_zero_hit",
      getMeta() {
        return Promise.resolve(null);
      },
      async putMeta() {},
      getEntity() {
        return Promise.resolve(null);
      },
      listEntities() {
        mockListCalls += 1;
        return Promise.reject(new Error("listEntities full scan is forbidden on zero-hit path"));
      },
      listAllEntities() {
        mockListCalls += 1;
        return Promise.reject(new Error("listAllEntities full scan is forbidden on zero-hit path"));
      },
      applyEntriesMonotonic() {
        return Promise.resolve({
          appliedCount: 0,
          skippedStaleCount: 0,
          appliedEntities: [],
          deletedEntities: [],
        });
      },
      hasAnyEntities(entityTypes) {
        mockHasAnyCalls += 1;
        checkedEntityTypes = entityTypes;
        return Promise.resolve(false);
      },
      deleteByRoot() {
        return Promise.resolve(0);
      },
      async deleteEntity() {},
      computeLocalBucketChecksums() {
        return Promise.resolve([]);
      },
      async clearAll() {},
      async selfHealReset() {},
      async close() {},
    };

    const noopFetch: FetchLike = () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4100", token: "tok_test", fetch: noopFetch });
    const emptySnapshots: UseInstantHybridSearchResult[] = [];
    const { searchIndex: emptySearchIndex } = await setupSqliteStores();

    await renderInstantSearch({
      client,
      queryClient: makeQueryClient(),
      params: { query: "nonexistent", limit: 20 },
      options: {
        remoteMode: "keyword",
        enableRemote: false,
        replicaStore: emptyReplicaStore,
        searchIndex: emptySearchIndex,
      },
      onSnapshot: (res) => {
        emptySnapshots.push(res);
      },
    });

    await waitForCondition(() => emptySnapshots.at(-1)?.isLocalLoading === false);
    expect(emptySnapshots.at(-1)?.items).toEqual([]);
    expect(emptySnapshots.at(-1)?.hasSyncedEntities).toBe(false);
    expect(mockHasAnyCalls).toBeGreaterThanOrEqual(1);
    expect(checkedEntityTypes).toEqual(["document", "task", "project"]);
    expect(mockListCalls).toBe(0);

    // Part B: Non-empty real SQLite store with unmatched query -> hasSyncedEntities=true, 0 listEntities
    const { replicaStore, searchIndex } = await setupSqliteStores();
    await replicaStore.applyEntriesMonotonic([
      makeDocEntry("doc_present", "Present Doc", "Some synced content", 1),
      {
        key: "task:tsk_1",
        entityType: "task",
        entityId: asTaskId("tsk_1"),
        spaceId: asSpaceId("spc_research"),
        scopeRootType: "task",
        scopeRootId: asTaskId("tsk_1"),
        syncSeq: 2,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
        data: {
          id: asTaskId("tsk_1"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          projectId: asProjectId("prj_1"),
          title: "Present Task",
          descriptionText: "Synced task",
          status: "todo",
          priority: "medium",
          tags: [],
          dueAt: null,
          completedAt: null,
          createdAt: FIXED_TEST_ISO,
          updatedAt: FIXED_TEST_ISO,
          version: 1,
          trashedAt: null,
          archivedAt: null,
        } satisfies StoredSyncEntity["data"],
      },
    ]);

    let sqliteListCalls = 0;
    const origListEntities = replicaStore.listEntities.bind(replicaStore);
    replicaStore.listEntities = async (...args) => {
      sqliteListCalls += 1;
      return origListEntities(...args);
    };

    const nonEmptySnapshots: UseInstantHybridSearchResult[] = [];
    await renderInstantSearch({
      client,
      queryClient: makeQueryClient(),
      params: { query: "totallyUnmatchedZzz999", limit: 20 },
      options: {
        remoteMode: "keyword",
        enableRemote: false,
        replicaStore,
        searchIndex,
      },
      onSnapshot: (res) => {
        nonEmptySnapshots.push(res);
      },
    });

    await waitForCondition(() => nonEmptySnapshots.at(-1)?.isLocalLoading === false);
    expect(nonEmptySnapshots.at(-1)?.items).toEqual([]);
    expect(nonEmptySnapshots.at(-1)?.hasSyncedEntities).toBe(true);
    expect(sqliteListCalls).toBe(0);
  });

  test("delivers low-latency Phase 1 results across 1,000 SQLite docs with zero N+1 getEntity or listEntities calls", async () => {
    const { replicaStore, searchIndex } = await setupSqliteStores();
    const entries = Array.from({ length: 1_000 }, (_, i) => {
      const idx = i + 1;
      const isNeedle = idx === 42 || idx === 777;
      return makeDocEntry(
        `doc_scale_${idx}`,
        isNeedle ? `Needle Architecture Spec ${idx}` : `Background Note ${idx}`,
        isNeedle
          ? `Deep benchmark needleTokenXyz note #${idx}`
          : `Routine workspace note body ${idx} with unrelated vocabulary`,
        idx,
      );
    });
    await replicaStore.applyEntriesMonotonic(entries);

    let getEntityCalls = 0;
    let listEntitiesCalls = 0;
    const origGet = replicaStore.getEntity.bind(replicaStore);
    const origList = replicaStore.listEntities.bind(replicaStore);
    replicaStore.getEntity = async (...args) => {
      getEntityCalls += 1;
      return origGet(...args);
    };
    replicaStore.listEntities = async (...args) => {
      listEntitiesCalls += 1;
      return origList(...args);
    };

    const neverResolveRemote = createDeferred<SemanticSearchResult>();
    const noopFetch: FetchLike = () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4100", token: "tok_test", fetch: noopFetch });
    client.search.semantic = () => neverResolveRemote.promise;

    const snapshots: UseInstantHybridSearchResult[] = [];
    const startedAt = performance.now();

    await renderInstantSearch({
      client,
      queryClient: makeQueryClient(),
      params: { query: "needleTokenXyz", limit: 20 },
      options: {
        remoteMode: "hybrid",
        debounceMs: 150,
        searchIndex,
        replicaStore,
      },
      onSnapshot: (res) => {
        snapshots.push(res);
      },
    });

    await waitForCondition(() => (snapshots.at(-1)?.items.length ?? 0) === 2);
    const elapsedMs = performance.now() - startedAt;

    const latest = snapshots.at(-1)!;
    expect(latest.items.map((item) => item.entityId).sort()).toEqual(["doc_scale_42", "doc_scale_777"]);
    expect(getEntityCalls).toBe(0);
    expect(listEntitiesCalls).toBe(0);
    expect(elapsedMs).toBeLessThan(250);
  });

  test("keeps exact-title local hit pinned ahead of higher-scored async semantic recommendations", async () => {
    const { replicaStore, searchIndex } = await setupSqliteStores();
    await replicaStore.applyEntriesMonotonic([
      makeDocEntry("doc_exact", "Roadmap", "Brief roadmap note", 1),
      makeDocEntry("doc_prefix", "Roadmap 2027", "Future roadmap plan", 2),
    ]);

    const semanticDeferred = createDeferred<SemanticSearchResult>();
    const noopFetch: FetchLike = () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4100", token: "tok_test", fetch: noopFetch });
    client.search.semantic = () => semanticDeferred.promise;

    const snapshots: UseInstantHybridSearchResult[] = [];
    await renderInstantSearch({
      client,
      queryClient: makeQueryClient(),
      params: { query: "  roadmap ", limit: 2 },
      options: {
        remoteMode: "hybrid",
        debounceMs: 10,
        searchIndex,
        replicaStore,
      },
      onSnapshot: (res) => {
        snapshots.push(res);
      },
    });

    await waitForCondition(() => snapshots.at(-1)?.items[0]?.entityId === "doc_exact");

    semanticDeferred.resolve({
      hits: [
        {
          entityType: "document",
          entityId: "doc_semantic_high",
          documentId: asDocumentId("doc_semantic_high"),
          nodeId: null,
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "AI Strategic Memo",
          snippet: "High vector score neighbor",
          tags: [],
          score: 999,
          updatedAt: FIXED_TEST_ISO,
          matchSource: "semantic",
        },
        {
          entityType: "document",
          entityId: "doc_exact",
          documentId: asDocumentId("doc_exact"),
          nodeId: null,
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "Roadmap",
          snippet: "Semantic duplicate of exact hit",
          tags: ["perf"],
          score: 0.1,
          updatedAt: FIXED_TEST_ISO,
          matchSource: "semantic",
        },
      ],
      mode: "hybrid",
      provider: "test",
      model: "test-model",
    });

    await waitForCondition(() => snapshots.at(-1)?.isRemoteLoading === false);
    const merged = snapshots.at(-1)!;
    expect(merged.items.map((item) => item.entityId)).toEqual(["doc_exact", "doc_prefix"]);
  });
});
