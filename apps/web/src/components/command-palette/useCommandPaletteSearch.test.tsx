import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type SemanticSearchResult,
} from "@inkade/core";
import {
  initializeSqliteSyncSchema,
  SqliteFtsSearchIndex,
  SqliteReplicaStore,
} from "@inkade/sync-engine/sqlite-adapter";
import React, { useLayoutEffect } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { WebSyncActionsContext, type WebSyncActionsValue } from "../../features/sync/web-sync-context.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import {
  createInMemorySqliteDatabaseHarness,
  type InMemorySqliteDatabaseHarness,
} from "../../test-utils/sqlite-test-harness.ts";
import type { CommandSearchMode } from "./command-palette-types.tsx";
import {
  useCommandPaletteSearch,
  type UseCommandPaletteSearchParams,
} from "./useCommandPaletteSearch.ts";

class StubHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type SearchHookResult = ReturnType<typeof useCommandPaletteSearch>;

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStubWebSync(
  searchIndex: SqliteFtsSearchIndex,
  replicaStore: SqliteReplicaStore,
): WebSyncActionsValue {
  const partial: {
    readonly isLocalStorageDegraded: boolean;
    readonly runtime: {
      readonly searchIndex: SqliteFtsSearchIndex;
      readonly replicaStore: SqliteReplicaStore;
    };
  } = {
    isLocalStorageDegraded: false,
    runtime: {
      searchIndex,
      replicaStore,
    },
  };
  return partial as unknown as WebSyncActionsValue;
}

function PaletteSearchProbe({
  searchParams,
  onSnapshot,
}: {
  readonly searchParams: UseCommandPaletteSearchParams;
  readonly onSnapshot: (result: SearchHookResult) => void;
}): React.ReactElement | null {
  const result = useCommandPaletteSearch(searchParams);
  useLayoutEffect(() => {
    onSnapshot(result);
  });
  return null;
}

describe("useCommandPaletteSearch (two-phase instant hybrid search)", () => {
  let harness: WebDomHarness;
  let mounted: RenderedAppHandle | null = null;
  let dbHarness: InMemorySqliteDatabaseHarness | null = null;

  beforeAll(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterAll(() => {
    harness.cleanup();
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    if (dbHarness) {
      dbHarness.close();
      dbHarness = null;
    }
    harness.reset();
  });

  it("renders local single-SQL FTS5 hits immediately before pending remote in hybrid & semantic modes with zero getEntity calls, then merges smoothly", async () => {
    dbHarness = createInMemorySqliteDatabaseHarness();
    await initializeSqliteSyncSchema(dbHarness.executor);
    const replicaStore = new SqliteReplicaStore(dbHarness.executor, "ns_web_palette_test");
    const searchIndex = new SqliteFtsSearchIndex(dbHarness.executor);

    const doc = makeTestDoc({
      id: asDocumentId("doc_palette_local"),
      spaceId: asSpaceId("spc_research"),
      title: "Local Instant Architecture",
      contentText: "Phase1 local indexing vector benchmark",
      excerpt: "Phase1 local indexing excerpt",
      tags: ["arch"],
    });
    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${doc.id}`,
        entityType: "document",
        entityId: doc.id,
        spaceId: doc.spaceId,
        scopeRootType: "document",
        scopeRootId: doc.id,
        syncSeq: 1,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: doc,
      },
    ]);

    let getEntityCalls = 0;
    const origGetEntity = replicaStore.getEntity.bind(replicaStore);
    replicaStore.getEntity = async (...args) => {
      getEntityCalls += 1;
      return origGetEntity(...args);
    };

    const hybridRemote = createDeferred<SemanticSearchResult>();
    const semanticRemote = createDeferred<SemanticSearchResult>();
    const client = createTestInkadeClient();
    client.search.semantic = (input) =>
      input.mode === "semantic" ? semanticRemote.promise : hybridRemote.promise;

    const webSyncValue = makeStubWebSync(searchIndex, replicaStore);
    const snapshots: SearchHookResult[] = [];
    const renderProbe = (searchMode: CommandSearchMode) => (
      <WebSyncActionsContext.Provider value={webSyncValue}>
        <PaletteSearchProbe
          onSnapshot={(res) => snapshots.push(res)}
          searchParams={{
            open: true,
            isCommandMode: false,
            searchMode,
            query: "Phase1",
            spaceId: undefined,
            kind: undefined,
            tag: undefined,
          }}
        />
      </WebSyncActionsContext.Provider>
    );

    mounted = await renderWithApp(renderProbe("hybrid"), { client });

    // Local Phase 1 resolves well before the 150ms remote debounce completes
    await waitForCondition(
      () => snapshots.at(-1)?.searchQuery.data.some((h) => h.entityId === doc.id),
      { label: "Phase 1 hybrid local hits" },
    );

    const phase1 = snapshots.at(-1)!;
    expect(phase1.searchQuery.data.map((h) => h.entityId)).toEqual([doc.id]);
    expect(phase1.searchQuery.data[0]?.matchSource).toBe("keyword");
    expect(phase1.searchQuery.isRemoteLoading).toBe(true);
    expect(getEntityCalls).toBe(0);

    const firstLocalIdx = snapshots.findIndex((s) => s.searchQuery.data.length > 0);
    hybridRemote.resolve({
      hits: [
        {
          entityType: "document",
          entityId: doc.id,
          documentId: doc.id,
          nodeId: null,
          spaceId: doc.spaceId,
          kind: "article",
          title: doc.title,
          snippet: "Hybrid merged <mark>Phase1</mark>",
          tags: ["arch"],
          score: 0.98,
          updatedAt: WEB_TEST_ISO,
          matchSource: "hybrid",
        },
        {
          entityType: "document",
          entityId: "doc_palette_semantic",
          documentId: asDocumentId("doc_palette_semantic"),
          nodeId: null,
          spaceId: doc.spaceId,
          kind: "article",
          title: "Semantic Concept Note",
          snippet: "Vector match",
          tags: [],
          score: 0.88,
          updatedAt: WEB_TEST_ISO,
          matchSource: "semantic",
        },
      ],
      mode: "hybrid",
      provider: "test",
      model: "test-model",
    });

    await waitForCondition(
      () => snapshots.at(-1)?.searchQuery.data.some((h) => h.entityId === "doc_palette_semantic"),
      { label: "Phase 2 hybrid remote merge" },
    );

    expect(snapshots.slice(firstLocalIdx).every((s) => s.searchQuery.data.length > 0)).toBe(true);
    expect(snapshots.at(-1)?.searchQuery.data.map((h) => h.entityId)).toEqual([
      doc.id,
      "doc_palette_semantic",
    ]);
    expect(snapshots.at(-1)?.searchQuery.data[0]?.matchSource).toBe("hybrid");
    expect(snapshots.at(-1)?.searchQuery.data[1]?.matchSource).toBe("semantic");
    expect(getEntityCalls).toBe(0);

    // Switch to pure `semantic` mode and verify local FTS5 still renders first while pending
    const semanticStartIdx = snapshots.length;
    await mounted.rerender(renderProbe("semantic"));
    await waitForCondition(
      () => snapshots.slice(semanticStartIdx).at(-1)?.searchQuery.data.some((h) => h.entityId === doc.id),
      { label: "Phase 1 semantic-mode local hits" },
    );
    expect(snapshots.at(-1)?.searchQuery.isRemoteLoading).toBe(true);

    semanticRemote.resolve({
      hits: [
        {
          entityType: "document",
          entityId: "doc_pure_sem_only",
          documentId: asDocumentId("doc_pure_sem_only"),
          nodeId: null,
          spaceId: doc.spaceId,
          kind: "article",
          title: "Pure Semantic Neighbor",
          snippet: "Semantic neighbor",
          tags: [],
          score: 0.9,
          updatedAt: WEB_TEST_ISO,
          matchSource: "semantic",
        },
      ],
      mode: "semantic",
      provider: "test",
      model: "test-model",
    });

    await waitForCondition(
      () => snapshots.at(-1)?.searchQuery.data.some((h) => h.entityId === "doc_pure_sem_only"),
      { label: "Phase 2 semantic remote merge" },
    );
    expect(snapshots.at(-1)?.searchQuery.data.map((h) => h.entityId)).toContain(doc.id);
    expect(getEntityCalls).toBe(0);
  });

  it("aborts superseded queries on rapid typing, drops stale 403 errors, and deduplicates degraded toast to once per query", async () => {
    dbHarness = createInMemorySqliteDatabaseHarness();
    await initializeSqliteSyncSchema(dbHarness.executor);
    const replicaStore = new SqliteReplicaStore(dbHarness.executor, "ns_web_b5_test");
    const searchIndex = new SqliteFtsSearchIndex(dbHarness.executor);

    await replicaStore.applyEntriesMonotonic([
      {
        key: "document:doc_alpha",
        entityType: "document",
        entityId: asDocumentId("doc_alpha"),
        spaceId: asSpaceId("spc_research"),
        scopeRootType: "document",
        scopeRootId: asDocumentId("doc_alpha"),
        syncSeq: 1,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: makeTestDoc({
          id: asDocumentId("doc_alpha"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          title: "Alpha",
          contentText: "Alpha body",
        }),
      },
      {
        key: "document:doc_beta",
        entityType: "document",
        entityId: asDocumentId("doc_beta"),
        spaceId: asSpaceId("spc_research"),
        scopeRootType: "document",
        scopeRootId: asDocumentId("doc_beta"),
        syncSeq: 2,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: makeTestDoc({
          id: asDocumentId("doc_beta"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          title: "Beta",
          contentText: "Beta body",
        }),
      },
    ]);

    const alphaSemantic = createDeferred<SemanticSearchResult>();
    let alphaSignal: AbortSignal | undefined;

    const client = createTestInkadeClient();
    client.search.semantic = (input, opts) => {
      if (input.q === "Alpha") {
        alphaSignal = opts?.signal;
        return alphaSemantic.promise;
      }
      return Promise.reject(new StubHttpError(403, "Semantic quota forbidden"));
    };
    client.search.query = (input) => {
      if (input.q === "Alpha") {
        return Promise.resolve({
          hits: [
            {
              entityType: "document",
              entityId: "doc_alpha_stale",
              documentId: asDocumentId("doc_alpha_stale"),
              nodeId: null,
              spaceId: asSpaceId("spc_research"),
              kind: "article",
              title: "Stale Alpha Hit",
              snippet: "stale",
              tags: [],
              score: 100,
              updatedAt: WEB_TEST_ISO,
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
            title: "Beta",
            snippet: "keyword beta",
            tags: [],
            score: 10,
            updatedAt: WEB_TEST_ISO,
            trustTier: "owner_authored",
          },
        ],
        nextCursor: null,
        hasMore: false,
        trustTier: "owner_authored",
      });
    };

    const notifierErrorSpy = spyOn(inkadeNotifier, "error").mockImplementation(() => "toast_1");
    try {
      const webSyncValue = makeStubWebSync(searchIndex, replicaStore);
      const snapshots: SearchHookResult[] = [];
      const renderForQuery = (query: string) => (
        <WebSyncActionsContext.Provider value={webSyncValue}>
          <PaletteSearchProbe
            onSnapshot={(res) => snapshots.push(res)}
            searchParams={{
              open: true,
              isCommandMode: false,
              searchMode: "hybrid",
              query,
              spaceId: undefined,
              kind: undefined,
              tag: undefined,
            }}
          />
        </WebSyncActionsContext.Provider>
      );

      mounted = await renderWithApp(renderForQuery("Alpha"), { client });

      // Wait until the 150ms debounce for "Alpha" fires the semantic call
      await waitForCondition(() => alphaSignal !== undefined, { label: "Alpha in-flight semantic signal" });
      expect(alphaSignal?.aborted).toBe(false);

      // Quickly switch to "Beta" while "Alpha" is in flight
      await mounted.rerender(renderForQuery("Beta"));
      expect(alphaSignal?.aborted).toBe(true);

      // Late 403 error arrives on aborted "Alpha" request -> must be ignored completely
      alphaSemantic.reject(new StubHttpError(403, "Stale 403 error"));

      // Wait for "Beta" fallback to complete and verify single toast deduplication
      await waitForCondition(
        () => snapshots.at(-1)?.semanticFallbackError === "Semantic quota forbidden",
        { label: "Beta semantic fallback notice" },
      );

      // Trigger extra re-renders on identical "Beta" identity
      await mounted.rerender(renderForQuery("Beta"));
      await mounted.rerender(renderForQuery(" Beta "));

      const latest = snapshots.at(-1)!;
      expect(notifierErrorSpy).toHaveBeenCalledTimes(1);
      expect(latest.searchQuery.data.map((h) => h.entityId)).toEqual(["doc_beta"]);
      expect(latest.searchQuery.data.some((h) => h.entityId === "doc_alpha_stale")).toBe(false);
    } finally {
      notifierErrorSpy.mockRestore();
    }
  });

  it("C-P1-32: queries client.documents.listPage when structured-only filters have no free text", async () => {
    dbHarness = createInMemorySqliteDatabaseHarness();
    await initializeSqliteSyncSchema(dbHarness.executor);
    const replicaStore = new SqliteReplicaStore(dbHarness.executor, "ns_web_structured_only");
    const searchIndex = new SqliteFtsSearchIndex(dbHarness.executor);

    const oldDoc = makeTestDoc({
      id: asDocumentId("doc_old_301"),
      spaceId: asSpaceId("spc_research"),
      title: "Repro Old Tagged Doc",
      tags: ["repro-old-tag"],
    });
    let listPageCalls = 0;
    const client = createTestInkadeClient();
    client.documents.listPage = (params) => {
      listPageCalls += 1;
      expect(params?.tag).toBe("repro-old-tag");
      return Promise.resolve({
        documents: [oldDoc],
        total: 1,
        hasMore: false,
        nextCursor: null,
      });
    };

    const webSyncValue = makeStubWebSync(searchIndex, replicaStore);
    const snapshots: SearchHookResult[] = [];
    mounted = await renderWithApp(
      <WebSyncActionsContext.Provider value={webSyncValue}>
        <PaletteSearchProbe
          onSnapshot={(res) => snapshots.push(res)}
          searchParams={{
            open: true,
            isCommandMode: false,
            searchMode: "hybrid",
            query: "",
            spaceId: undefined,
            kind: undefined,
            tag: "repro-old-tag",
            hasStructuredFilter: true,
          }}
        />
      </WebSyncActionsContext.Provider>,
      { client },
    );
    await waitForCondition(
      () => snapshots.at(-1)?.searchQuery.data.some((h) => h.entityId === oldDoc.id),
      { label: "structured-only remote listPage hit" },
    );
    expect(listPageCalls).toBe(1);
    expect(snapshots.at(-1)?.searchQuery.data[0]?.title).toBe("Repro Old Tagged Doc");
  });
});
