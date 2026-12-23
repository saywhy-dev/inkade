import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient, type FetchLike, type InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { SyncEngineProvider } from "@inkade/client-runtime";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
} from "@inkade/sync-engine";
import {
  SqliteFtsSearchIndex,
  SqliteReplicaStore,
} from "@inkade/sync-engine/sqlite-adapter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act, useLayoutEffect } from "react";
import { createMobileSeedState } from "../../test-utils/rn-mock-client.ts";
import {
  createRoot,
  flushMicrotasks,
  installMobileJsdomSession,
} from "../../test-utils/rn-dom-queries.ts";
import {
  ensureRnModuleMocks,
  resetMockSqliteDbs,
  resetRnMocks,
} from "../../test-utils/rn-module-mocks.ts";
import type {
  UseMobileUnifiedSearchInput,
  UseMobileUnifiedSearchResult,
} from "./useMobileUnifiedSearch.ts";

let getActiveMobileSyncStores: typeof import("../../api/client.ts").getActiveMobileSyncStores;
let disposeMobileSyncSession: typeof import("../../api/mobile-sync-runtime.ts").disposeMobileSyncSession;
let useAppStore: typeof import("../../store/app-store.ts").useAppStore;
let useMobileUnifiedSearch: typeof import("./useMobileUnifiedSearch.ts").useMobileUnifiedSearch;

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class MobileHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function waitForCondition<T>(
  predicate: () => T | Promise<T>,
  timeoutMs = 2_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`waitForCondition timed out after ${timeoutMs}ms`);
}

function MobileSearchProbe({
  input,
  onSnapshot,
}: {
  readonly input: UseMobileUnifiedSearchInput;
  readonly onSnapshot: (result: UseMobileUnifiedSearchResult) => void;
}): React.ReactElement | null {
  const result = useMobileUnifiedSearch(input);
  useLayoutEffect(() => {
    onSnapshot(result);
  });
  return null;
}

describe("useMobileUnifiedSearch (two-phase instant search)", () => {
  const cleanupFns: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    await ensureRnModuleMocks();
    ({ getActiveMobileSyncStores } = await import("../../api/client.ts"));
    ({ disposeMobileSyncSession } = await import("../../api/mobile-sync-runtime.ts"));
    ({ useAppStore } = await import("../../store/app-store.ts"));
    ({ useMobileUnifiedSearch } = await import("./useMobileUnifiedSearch.ts"));
  });

  afterEach(async () => {
    while (cleanupFns.length > 0) {
      const fn = cleanupFns.pop();
      if (fn) await fn();
    }
    await disposeMobileSyncSession();
    resetRnMocks();
    resetMockSqliteDbs();
  });

  function setupConnectedTestStore(isOnline: boolean): void {
    const store = useAppStore.getState();
    store.clearConnection();
    store.setIsOnline(isOnline);
    store.setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_mobile_test",
      whoami: createMobileSeedState().whoami,
    });
  }

  async function mountMobileSearch(args: {
    readonly client: ReturnType<typeof createInkadeClient>;
    readonly input: UseMobileUnifiedSearchInput;
    readonly onSnapshot: (result: UseMobileUnifiedSearchResult) => void;
  }) {
    const domSession = installMobileJsdomSession();
    initInkadeI18n("en-US");
    setupConnectedTestStore(args.input.isOnline);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    const replicaStore = new MemoryReplicaStore("ns_mobile_search_hook_test");
    const outboxStore = new MemoryOutboxStore("ns_mobile_search_hook_test");
    const engine = new SyncEngine({
      namespace: "ns_mobile_search_hook_test",
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(args.client),
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: args.input.isOnline,
      fallbackPullIntervalMs: 0,
    });

    const root = createRoot(domSession.container);
    const wrap = (input: UseMobileUnifiedSearchInput): React.ReactElement => (
      <InkadeI18nProvider>
        <QueryClientProvider client={queryClient}>
          <InkadeSdkProvider client={args.client} queryClient={queryClient}>
            <SyncEngineProvider
              engine={engine}
              outboxStore={outboxStore}
              replicaStore={replicaStore}
              queryClient={queryClient}
            >
              <MobileSearchProbe input={input} onSnapshot={args.onSnapshot} />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      </InkadeI18nProvider>
    );

    act(() => {
      root.render(wrap(args.input));
    });
    await flushMicrotasks();

    const cleanup = async () => {
      act(() => root.unmount());
      await flushMicrotasks();
      await engine.stop().catch(() => {});
      queryClient.clear();
      useAppStore.getState().clearConnection();
      initInkadeI18n("zh-CN");
      domSession.restore();
    };
    cleanupFns.push(cleanup);

    return {
      replicaStore,
      rerender: async (nextInput: UseMobileUnifiedSearchInput) => {
        act(() => {
          root.render(wrap(nextInput));
        });
        await flushMicrotasks();
      },
    };
  }

  test("Phase 1 uses single-SQL searchEnriched on frame 1 (0 getEntity), merges Phase 2 smoothly, and isolates stale 403 on B5 abort", async () => {
    setupConnectedTestStore(true);
    const stores = await getActiveMobileSyncStores();
    const nowIso = "2026-12-10T10:00:00.000Z";
    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: "document:doc_m_alpha",
        entityType: "document",
        entityId: asDocumentId("doc_m_alpha"),
        spaceId: asSpaceId("spc_research"),
        scopeRootType: "document",
        scopeRootId: asDocumentId("doc_m_alpha"),
        syncSeq: 1,
        version: 1,
        updatedAt: nowIso,
        data: {
          id: asDocumentId("doc_m_alpha"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          visibility: "user",
          title: "Mobile Alpha Sync",
          slug: "mobile-alpha-sync",
          contentMarkdown: "Alpha local first benchmark",
          contentText: "Alpha local first benchmark",
          excerpt: "Alpha local first benchmark",
          tags: ["mobile"],
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
      {
        key: "document:doc_m_beta",
        entityType: "document",
        entityId: asDocumentId("doc_m_beta"),
        spaceId: asSpaceId("spc_research"),
        scopeRootType: "document",
        scopeRootId: asDocumentId("doc_m_beta"),
        syncSeq: 2,
        version: 1,
        updatedAt: nowIso,
        data: {
          id: asDocumentId("doc_m_beta"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          visibility: "user",
          title: "Mobile Beta Engine",
          slug: "mobile-beta-engine",
          contentMarkdown: "Beta note body",
          contentText: "Beta note body",
          excerpt: "Beta note body",
          tags: [],
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
    ]);

    const getEntitySpy = spyOn(SqliteReplicaStore.prototype, "getEntity");
    const enrichedSpy = spyOn(SqliteFtsSearchIndex.prototype, "searchEnriched");

    type SearchPage = Awaited<ReturnType<InkadeClient["search"]["query"]>>;
    const alphaRemote = createDeferred<SearchPage>();
    const betaRemote = createDeferred<SearchPage>();
    let alphaSignal: AbortSignal | undefined;

    const noopFetch: FetchLike = () =>
      Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_mobile_test",
      fetch: noopFetch,
    });
    client.search.query = (input, opts) => {
      if (input.q === "Alpha") {
        alphaSignal = opts?.signal;
        return alphaRemote.promise;
      }
      return betaRemote.promise;
    };

    try {
      const snapshots: UseMobileUnifiedSearchResult[] = [];
      const mounted = await mountMobileSearch({
        client,
        input: {
          query: "Alpha",
          kindFilter: "all",
          isConnected: true,
          isOnline: true,
        },
        onSnapshot: (res) => {
          snapshots.push(res);
        },
      });

      await waitForCondition(() => snapshots.at(-1)?.results.some((r) => r.entityId === "doc_m_alpha"));
      const phase1 = snapshots.at(-1)!;
      expect(phase1.results.map((r) => r.entityId)).toEqual(["doc_m_alpha"]);
      expect(phase1.isSearching).toBe(false);
      expect(enrichedSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(getEntitySpy.mock.calls.length).toBe(0);

      await waitForCondition(() => alphaSignal !== undefined);
      expect(alphaSignal?.aborted).toBe(false);

      await mounted.rerender({
        query: "Beta",
        kindFilter: "all",
        isConnected: true,
        isOnline: true,
      });
      expect(alphaSignal?.aborted).toBe(true);

      alphaRemote.reject(new MobileHttpError(403, "Stale 403"));
      await waitForCondition(() => snapshots.at(-1)?.results.some((r) => r.entityId === "doc_m_beta"));

      const betaFirstLocalIdx = snapshots.findIndex((s) =>
        s.results.some((r) => r.entityId === "doc_m_beta"),
      );

      betaRemote.resolve({
        hits: [
          {
            entityType: "document",
            entityId: "doc_m_beta_remote",
            documentId: asDocumentId("doc_m_beta_remote"),
            nodeId: null,
            spaceId: asSpaceId("spc_research"),
            kind: "article",
            title: "Remote Beta Extra",
            snippet: "remote beta",
            tags: [],
            score: 0.7,
            updatedAt: nowIso,
            trustTier: "owner_authored",
          },
        ],
        nextCursor: null,
        hasMore: false,
        trustTier: "owner_authored",
      });

      await waitForCondition(() =>
        snapshots.at(-1)?.results.some((r) => r.entityId === "doc_m_beta_remote"),
      );
      expect(snapshots.slice(betaFirstLocalIdx).every((s) => s.results.length > 0)).toBe(true);
      const merged = snapshots.at(-1)!;
      expect(merged.errorMessage).toBeNull();
      expect(merged.results.map((r) => r.entityId).sort()).toEqual([
        "doc_m_beta",
        "doc_m_beta_remote",
      ]);
      expect(getEntitySpy.mock.calls.length).toBe(0);
    } finally {
      getEntitySpy.mockRestore();
      enrichedSpy.mockRestore();
    }
  });

  test("uses O(1) hasAnyEntities with zero listEntities calls on zero-hit search", async () => {
    setupConnectedTestStore(false);
    await getActiveMobileSyncStores();
    const listSpy = spyOn(SqliteReplicaStore.prototype, "listEntities");
    const memListSpy = spyOn(MemoryReplicaStore.prototype, "listEntities");
    const hasAnySpy = spyOn(SqliteReplicaStore.prototype, "hasAnyEntities");

    const noopFetch: FetchLike = () =>
      Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_mobile_test",
      fetch: noopFetch,
    });
    const snapshots: UseMobileUnifiedSearchResult[] = [];
    try {
      await mountMobileSearch({
        client,
        input: {
          query: "neverMatchesAnythingXyz",
          kindFilter: "all",
          isConnected: false,
          isOnline: false,
        },
        onSnapshot: (res) => {
          snapshots.push(res);
        },
      });

      await waitForCondition(() => snapshots.at(-1)?.isSearching === false && hasAnySpy.mock.calls.length > 0);
      expect(snapshots.at(-1)?.results).toEqual([]);
      expect(snapshots.at(-1)?.hasSyncedDocs).toBe(false);
      expect(hasAnySpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(listSpy.mock.calls.length).toBe(0);
      expect(memListSpy.mock.calls.length).toBe(0);
    } finally {
      listSpy.mockRestore();
      memListSpy.mockRestore();
      hasAnySpy.mockRestore();
    }
  });

  test("discards late out-of-order remote response and filters by pinnedOnly (M17)", async () => {
    setupConnectedTestStore(true);
    const nowIso = "2026-12-10T10:00:00.000Z";
    type SearchPage = Awaited<ReturnType<InkadeClient["search"]["query"]>>;
    const slowOldRemote = createDeferred<SearchPage>();
    const fastNewRemote = createDeferred<SearchPage>();

    const noopFetch: FetchLike = () =>
      Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    const client = createInkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_mobile_test",
      fetch: noopFetch,
    });
    client.search.query = (input) => {
      if (input.q === "OldSlow") return slowOldRemote.promise;
      return fastNewRemote.promise;
    };

    const snapshots: UseMobileUnifiedSearchResult[] = [];
    const mounted = await mountMobileSearch({
      client,
      input: {
        query: "OldSlow",
        kindFilter: "all",
        isConnected: true,
        isOnline: true,
      },
      onSnapshot: (res) => {
        snapshots.push(res);
      },
    });

    await mounted.rerender({
      query: "NewFast",
      kindFilter: "all",
      pinnedOnly: true,
      pinnedDocIds: new Set(["doc_new_pinned"]),
      isConnected: true,
      isOnline: true,
    });

    fastNewRemote.resolve({
      hits: [
        {
          entityType: "document",
          entityId: "doc_new_pinned",
          documentId: asDocumentId("doc_new_pinned"),
          nodeId: null,
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "NewFast",
          snippet: "pinned exact hit",
          tags: [],
          score: 10,
          updatedAt: nowIso,
          trustTier: "owner_authored",
        },
        {
          entityType: "document",
          entityId: "doc_new_unpinned",
          documentId: asDocumentId("doc_new_unpinned"),
          nodeId: null,
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "NewFast Unpinned",
          snippet: "unpinned hit",
          tags: [],
          score: 5,
          updatedAt: nowIso,
          trustTier: "owner_authored",
        },
      ],
      nextCursor: null,
      hasMore: false,
      trustTier: "owner_authored",
    });

    await waitForCondition(() =>
      snapshots.at(-1)?.results.some((r) => r.entityId === "doc_new_pinned"),
    );
    expect(snapshots.at(-1)?.results.map((r) => r.entityId)).toEqual(["doc_new_pinned"]);

    slowOldRemote.resolve({
      hits: [
        {
          entityType: "document",
          entityId: "doc_old_stale",
          documentId: asDocumentId("doc_old_stale"),
          nodeId: null,
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "OldSlow Stale",
          snippet: "must be discarded",
          tags: [],
          score: 99,
          updatedAt: nowIso,
          trustTier: "owner_authored",
        },
      ],
      nextCursor: null,
      hasMore: false,
      trustTier: "owner_authored",
    });
    await flushMicrotasks();
    await new Promise((r) => setTimeout(r, 20));
    expect(snapshots.at(-1)?.results.map((r) => r.entityId)).toEqual(["doc_new_pinned"]);
  });
});
