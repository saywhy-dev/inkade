import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSavedViewId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type SavedView,
} from "@inkade/core";
import { SyncEngineProvider } from "@inkade/client-runtime";
import { inkadeQueryKeys } from "@inkade/sdk";
import { MemoryReplicaStore, type SyncEngine } from "@inkade/sync-engine";
import { act, useRef } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { DocumentListView } from "./DocumentListView.tsx";
import type { LibraryViewUrlState } from "./types.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";
import {
  normalizeOpenObjectPropertyFilters,
  useOpenObjectSavedViewQuery,
} from "./useOpenObjectSavedViewQuery.ts";

function makeDocSummary(id: string, title: string): DocumentSummary {
  return {
    ...makeTestDoc({
      id: asDocumentId(id),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "clip",
      title,
      slug: id,
      excerpt: title,
      tags: ["focus"],
      pinned: true,
      unreadAgentUpdate: true,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    }),
    properties: null,
  };
}

describe("Library server filter pushdown & URL filter reset", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("pushes filters (q, kind, tag, pinnedOnly, unreadOnly) to server and writes cleared filters back to URL", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = makeDocSummary("doc_lib_1", "Server Matched Clip");
    const space = makeTestSpace({
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Notes",
      slug: "notes",
      color: "slate",
      defaultKind: "article",
    });

    const requestedUrls: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          new Response(JSON.stringify({ documents: [doc1], total: 1, hasMore: false }), {
            status: 200,
          }),
        );
      }
      if (url.includes("/workspace/summary")) {
        return Promise.resolve(new Response(JSON.stringify({ tags: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), {
      spaces: [],
      inboxCount: 0,
      attentionThreadsCount: 0,
      runningThreadsCount: 0,
      failedThreadsCount: 0,
      waitingThreadsCount: 0,
      unreadDigestDocsCount: 0,
      failedBriefingsCount: 0,
      tags: [],
      dailyActivity: [],
    });

    const urlPatches: Array<Partial<LibraryViewUrlState>> = [];
    let latestWorkspace!: ReturnType<typeof useLibraryWorkspace>;

    function Harness({ urlState }: { urlState: LibraryViewUrlState }) {
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      latestWorkspace = useLibraryWorkspace({
        initialKind: "clip",
        initialTag: "focus",
        initialPinnedOnly: true,
        initialUnreadOnly: true,
        urlState,
        onUrlStateChange: (patch) => {
          urlPatches.push(patch);
        },
        scrollToDocIdRef,
      });
      return <div />;
    }

    const handle = await renderWithApp(<Harness urlState={{ kind: "clip", q: "needle" }} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const initialDocReq = await waitForCondition(
        () => requestedUrls.find((u) => u.includes("/api/v1/documents")),
        { label: "library filter pushdown request" },
      );

      expect(initialDocReq).toContain("kind=clip");
      expect(initialDocReq).toContain("tag=focus");
      expect(initialDocReq).toContain("pinnedOnly=true");
      expect(initialDocReq).toContain("unreadOnly=true");
      expect(initialDocReq).toContain("q=needle");
      // Default sortBy=updatedAt / sortDir=desc omitted from wire query
      expect(initialDocReq).not.toContain("sortBy=");
      expect(initialDocReq).not.toContain("sortDir=");

      // F-P2-10: non-default sortBy/sortDir are pushed down to /api/v1/documents
      requestedUrls.length = 0;
      act(() => {
        latestWorkspace.setSortBy("title");
        latestWorkspace.setSortDir("asc");
      });
      const sortedDocReq = await waitForCondition(
        () => requestedUrls.find((u) => u.includes("/api/v1/documents") && u.includes("sortBy=title")),
        { label: "library sort pushdown request" },
      );
      expect(sortedDocReq).toContain("sortDir=asc");

      // Clearing filters resets local state AND writes cleared params back via onUrlStateChange
      urlPatches.length = 0;
      act(() => {
        latestWorkspace.handleResetFilters();
      });

      expect(latestWorkspace.tagFilter).toBeNull();
      expect(latestWorkspace.pinnedOnly).toBe(false);
      expect(latestWorkspace.unreadOnly).toBe(false);
      expect(urlPatches.length).toBeGreaterThan(0);
      const resetPatch = urlPatches[urlPatches.length - 1]!;
      expect(resetPatch).toMatchObject({
        kind: undefined,
        q: undefined,
        tag: undefined,
        pinnedOnly: undefined,
        unreadOnly: undefined,
        viewId: undefined,
        spaceId: undefined,
      });
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("queries custom:* SavedView via entities/query with normalized propertyFilter and never renders ordinary docs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({
      id: asSpaceId("spc_exp"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Lab",
      slug: "lab",
      color: "slate",
      defaultKind: "article",
    });
    const ordinaryDoc = makeDocSummary("doc_hidden_1", "Ordinary Document Should Stay Hidden");
    const customView: SavedView = {
      id: asSavedViewId("view_exp_running"),
      workspaceId: asWorkspaceId("ws_1"),
      targetEntityType: "custom:experiment",
      name: "Experiment Board",
      filter: {
        propertyFilter: {
          status: "running",
          "bad key!": "drop",
          emptyStr: "   ",
          nestedBad: { foo: 1 },
          neqCond: { op: "neq", value: "done" },
          eqCond: { op: "eq", value: 3 },
        },
      },
      displayMode: "board",
      groupByField: "status",
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    };

    expect(normalizeOpenObjectPropertyFilters(customView.filter.propertyFilter).record).toEqual({
      status: "running",
      eqCond: 3,
    });

    const entityBodies: unknown[] = [];
    const client = createTestInkadeClient((input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/entities/query")) {
        entityBodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  entityType: "custom:experiment",
                  id: "obj_exp_1",
                  title: "Alpha Experiment",
                  summary: "Live telemetry run",
                  data: { status: "running", owner: "Ada" },
                  tags: ["lab"],
                  updatedAt: "2026-12-04T00:00:00.000Z",
                },
              ],
              hasMore: false,
              nextCursor: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          new Response(JSON.stringify({ documents: [ordinaryDoc], total: 1, hasMore: false }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/v1/saved-views")) {
        return Promise.resolve(
          new Response(JSON.stringify({ savedViews: [customView] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), [customView]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);

    const patches: Array<Partial<LibraryViewUrlState>> = [];
    const handle = await renderWithApp(
      <DocumentListView
        activeViewId={customView.id}
        onUrlStateChange={(patch) => patches.push(patch)}
        urlState={{ viewId: customView.id }}
      />,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="library-open-object-item-obj_exp_1"]'),
        { label: "custom:* open-object item rendered" },
      );
      expect(entityBodies).toEqual([
        {
          entityTypes: ["custom:experiment"],
          propertyFilters: { status: "running", eqCond: 3 },
          sortBy: "updatedAt",
          sortDir: "desc",
          limit: 50,
        },
      ]);
      expect(harness.container.textContent).toContain("Experiment Board");
      expect(harness.container.textContent).toContain("Alpha Experiment");
      expect(harness.container.textContent).toContain("status: running");
      expect(harness.container.textContent).not.toContain("Ordinary Document Should Stay Hidden");

      const backBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="library-open-object-back-btn"]',
      );
      act(() => {
        backBtn?.click();
      });
      expect(patches[patches.length - 1]).toMatchObject({ viewId: undefined });
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("falls back to complete local replica AST query for custom:* SavedView while offline", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_off"), workspaceId: asWorkspaceId("ws_1") });
    const customView: SavedView = {
      id: asSavedViewId("view_exp_offline"),
      workspaceId: asWorkspaceId("ws_1"),
      targetEntityType: "custom:experiment",
      name: "Offline Experiments",
      filter: { propertyFilter: { status: "running" }, query: "alpha" },
      displayMode: "board",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    };

    const replicaStore = new MemoryReplicaStore("ns_open_object_offline");
    await replicaStore.applyEntriesMonotonic([
      {
        key: "custom:experiment:exp_match",
        entityType: "custom:experiment",
        entityId: "exp_match",
        spaceId: space.id,
        scopeRootType: "custom:experiment",
        scopeRootId: "exp_match",
        version: 1,
        updatedAt: "2026-12-04T00:00:00.000Z",
        syncSeq: 1,
        data: {
          id: "exp_match",
          typeId: "custom:experiment",
          workspaceId: "ws_1",
          spaceId: space.id,
          title: "Alpha Running Experiment",
          summary: "Matches status and q",
          data: { status: "running" },
          trashedAt: null,
          deletedAt: null,
          visibility: "user",
          trustTier: "owner_authored",
          version: 1,
          syncSeq: 1,
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z",
        },
      },
      {
        key: "custom:experiment:exp_other",
        entityType: "custom:experiment",
        entityId: "exp_other",
        spaceId: space.id,
        scopeRootType: "custom:experiment",
        scopeRootId: "exp_other",
        version: 1,
        updatedAt: "2026-12-04T00:00:00.000Z",
        syncSeq: 2,
        data: {
          id: "exp_other",
          typeId: "custom:experiment",
          workspaceId: "ws_1",
          spaceId: space.id,
          title: "Alpha Stopped Experiment",
          summary: "Wrong status",
          data: { status: "stopped" },
          trashedAt: null,
          deletedAt: null,
          visibility: "user",
          trustTier: "owner_authored",
          version: 1,
          syncSeq: 2,
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z",
        },
      },
    ]);

    const offlineEngine = {
      getState: () => ({ online: false, bootstrapComplete: true }),
      subscribe: () => () => {},
    } as unknown as SyncEngine;

    let latestResult: ReturnType<typeof useOpenObjectSavedViewQuery> | null = null;
    function OfflineProbe() {
      latestResult = useOpenObjectSavedViewQuery(customView);
      return <div data-testid="offline-result-count">{latestResult.query.data?.items.length ?? -1}</div>;
    }

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <SyncEngineProvider engine={offlineEngine} replicaStore={replicaStore}>
        <OfflineProbe />
      </SyncEngineProvider>,
      { container: harness.container, queryClient },
    );
    try {
      await waitForCondition(
        () => latestResult?.query.data?.source === "replica",
        { label: "offline replica AST query resolved" },
      );
      expect(latestResult!.query.data!.items.map((item) => item.id)).toEqual(["exp_match"]);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
