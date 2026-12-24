import "../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  LOCAL_SYNC_STORAGE_VERSION,
  tasksBoardGroupBySchema,
  type DocumentKind,
} from "@inkade/core";
import { inkadeQueryKeys, InkadeApiError } from "@inkade/sdk";
import { buildReplicaEntityRecord } from "@inkade/client-runtime";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, Component, Suspense, type ReactNode } from "react";
import {
  clearRouteContextSnapshots,
  peekRouteContextSnapshot,
} from "../features/shell/useWorkspaceListReturnRestore.ts";
import {
  graphSearchSchema,
  inboxSearchSchema,
  librarySearchSchema,
  preserveWorkspaceOverlaySearch,
  projectsSearchSchema,
  tasksSearchSchema,
  withWorkspaceOverlaySearch,
} from "../features/shell/route-search.ts";
import { spaceSearchSchema } from "../features/spaces/space-search.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../test-utils/render-with-app.tsx";
import { lazyRouteNamed } from "./lazy-route-named.ts";
import { StaleChunkLoadError } from "./lazy-named.ts";
import { router as appRouter } from "../router.tsx";
import { preloadDailyRoute, preloadLibraryRoute, preloadSpaceRoute, preloadTasksRoute } from "./route-preload.ts";
import { DEFAULT_WEB_ROUTER_CONTEXT } from "./router-context.ts";
import {
  DailyRouteView,
  GraphRouteView,
  InboxRouteView,
  LazyDocumentWorkspaceHost,
  LazyProjectDetailView,
  LazyTrashPage,
  LibraryRouteView,
  ProjectsRouteView,
  SpaceHubRouteView,
  TasksRouteView,
} from "./route-views.tsx";

function createRouteTestClient() {
  const space = makeTestSpace();
  const clipKind: DocumentKind = "clip";
  const clipDoc = {
    ...makeTestDoc({ kind: clipKind, spaceId: space.id }),
    triage: { archived: false, snoozedUntil: null, markedUnread: true },
  };
  return createTestInkadeClient((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let payload: unknown = { ok: true };
    if (url.includes("/whoami")) {
      payload = {
        principalId: "usr_1",
        workspaceId: "ws_default",
        scope: { permission: "admin", spaceIds: "*" },
      };
    } else if (url.includes("/api/v1/spaces")) payload = { spaces: [space] };
    else if (url.includes("/api/v1/workspace/graph")) payload = { nodes: [], edges: [] };
    else if (url.includes("/api/v1/documents/highlights/feed")) payload = { items: [], nextCursor: null, hasMore: false };
    else if (url.includes("/api/v1/documents")) {
      payload = { documents: [clipDoc], total: 1, nextCursor: null, hasMore: false };
    }
    else if (url.includes("/api/v1/projects")) payload = { projects: [] };
    else if (url.includes("/workflow-states")) payload = { states: [] };
    else if (url.includes("/api/v1/tasks")) payload = { tasks: [] };
    else if (url.includes("/thread-bindings")) payload = { bindings: [] };
    else if (url.includes("/audit-batches")) payload = { batches: [] };
    else if (url.includes("/api/v1/comments")) payload = { comments: [] };
    else if (url.includes("/api/v1/workspaces")) payload = { workspaces: [], workspace: null };
    else if (url.includes("/api/v1/saved-views")) payload = { savedViews: [] };
    else if (url.includes("/api/v1/inbox/feed")) {
      payload = {
        items: [
          {
            kind: "triage",
            id: `triage:${clipDoc.id}`,
            documentId: clipDoc.id,
            spaceId: clipDoc.spaceId,
            documentKind: clipDoc.kind,
            title: clipDoc.title,
            updatedAt: clipDoc.updatedAt,
            isRead: false,
            document: clipDoc,
          },
        ],
        nextCursor: null,
        counts: { total: 1, unread: 1, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
      };
    }
    else if (url.includes("/api/v1/inbox")) payload = { items: [], total: 0, counts: {} };
    else if (url.includes("/api/v1/briefings")) payload = { jobs: [], runs: [] };
    else if (url.includes("/api/v1/property-schemas")) payload = { schemas: [] };
    else if (url.includes("/api/v1/tags")) payload = { tags: [] };
    else if (url.includes("/api/v1/workspace/summary")) {
      payload = { clipsCount: 1, unreadDigestDocsCount: 0, unreadCount: 1 };
    }
    else if (url.includes("/api/v1/workspace/overview")) {
      payload = {
        unreadInboxCount: 0,
        pinnedDocCount: 0,
        totalDocCount: 0,
        openTaskCount: 0,
        activeThreadCount: 0,
      };
    }
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

function clickEl(el: Element): void {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function setSearchInputValue(input: HTMLInputElement, value: string): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function mountAllRouteViews(initialUrl: string) {
  const rootRoute = createRootRoute();

  const graphRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/graph",
    validateSearch: (s: Record<string, unknown>) => graphSearchSchema.parse(s),
    component: () => {
      const urlState = graphRoute.useSearch();
      return (
        <Suspense fallback={null}>
          <GraphRouteView urlState={urlState} />
        </Suspense>
      );
    },
  });

  const libraryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/library",
    validateSearch: (s: Record<string, unknown>) => librarySearchSchema.parse(s),
    component: () => {
      const urlState = libraryRoute.useSearch();
      return (
        <Suspense fallback={null}>
          <LibraryRouteView activeViewId={urlState.viewId} urlState={urlState} />
        </Suspense>
      );
    },
  });

  const projectsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects",
    validateSearch: (s: Record<string, unknown>) => projectsSearchSchema.parse(s),
    component: () => {
      const urlState = projectsRoute.useSearch();
      return (
        <Suspense fallback={null}>
          <ProjectsRouteView urlState={urlState} />
        </Suspense>
      );
    },
  });

  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/tasks",
    validateSearch: (s: Record<string, unknown>) => tasksSearchSchema.parse(s),
    component: () => {
      const urlState = tasksRoute.useSearch();
      return (
        <Suspense fallback={null}>
          <TasksRouteView urlState={urlState} />
        </Suspense>
      );
    },
  });

  const inboxRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/inbox",
    validateSearch: (s: Record<string, unknown>) => inboxSearchSchema.parse(s),
    component: () => {
      const { title, text, url, tab, q, item, filter } = inboxRoute.useSearch();
      const hasShare = Boolean(title || text || url);
      return (
        <Suspense fallback={null}>
          <InboxRouteView
            initialItemId={item}
            initialQuery={q}
            initialTab={tab}
            shareTarget={hasShare ? { title, text, url } : undefined}
            urlState={{ tab, q, item, filter }}
          />
        </Suspense>
      );
    },
  });

  const routeTree = rootRoute.addChildren([
    graphRoute,
    libraryRoute,
    projectsRoute,
    tasksRoute,
    inboxRoute,
  ]);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialUrl] }),
  });
}

describe("route-views concurrent functional URL search updates", () => {
  const prevWebGl2Descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebGL2RenderingContext");
  const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  beforeAll(() => {
    if (typeof (globalThis as Record<string, unknown>)["WebGL2RenderingContext"] === "undefined") {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", {
        configurable: true,
        writable: true,
        value: {
          BYTE: 0x1400,
          UNSIGNED_BYTE: 0x1401,
          SHORT: 0x1402,
          UNSIGNED_SHORT: 0x1403,
          INT: 0x1404,
          UNSIGNED_INT: 0x1405,
          FLOAT: 0x1406,
          POINTS: 0x0000,
          LINES: 0x0001,
          TRIANGLES: 0x0004,
        },
      });
    }
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
  });

  afterAll(() => {
    if (prevWebGl2Descriptor) {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", prevWebGl2Descriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["WebGL2RenderingContext"];
    }
    if (prevScrollToDescriptor) {
      Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["scrollTo"];
    }
  });

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("GraphRouteView merges two synchronous URL patches without losing either", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const spaceId = asSpaceId("spc_research");
    const router = mountAllRouteViews(`/graph?spaceId=${spaceId}`);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client: createRouteTestClient(),
    });

    const switches = await waitForCondition(
      () => {
        const list = harness!.container.querySelectorAll<HTMLElement>('[role="switch"]');
        return list.length >= 2 ? Array.from(list) : null;
      },
      { label: "graph switches" },
    );

    act(() => {
      clickEl(switches[0]!);
      clickEl(switches[1]!);
    });

    await waitForCondition(
      () => {
        const s = router.state.location.search as Record<string, unknown>;
        return s["semantic"] === true && s["isolated"] === true ? s : null;
      },
      { label: "graph merged search params" },
    );
    expect(router.state.location.search).toMatchObject({
      spaceId,
      semantic: true,
      isolated: true,
    });
  });

  it("LibraryRouteView merges concurrent view and surface patches without dropping either", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const router = mountAllRouteViews("/library?tag=focus");
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client: createRouteTestClient(),
    });

    const controls = await waitForCondition(
      () => {
        const highlightsBtn = harness!.container.querySelector(
          '[data-testid="library-surface-highlights"]',
        );
        const listViewBtn = harness!.container.querySelector('button[aria-label="List"]');
        return highlightsBtn && listViewBtn ? { highlightsBtn, listViewBtn } : null;
      },
      { label: "library toolbar controls" },
    );

    act(() => {
      clickEl(controls.listViewBtn);
      clickEl(controls.highlightsBtn);
    });

    await waitForCondition(
      () => {
        const s = router.state.location.search as Record<string, unknown>;
        return s["view"] === "list" && s["surface"] === "highlights" ? s : null;
      },
      { label: "library merged search params" },
    );
    expect(router.state.location.search).toMatchObject({
      tag: "focus",
      view: "list",
      surface: "highlights",
    });
  });

  it("ProjectsRouteView merges concurrent archived switch and search query patches", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const router = mountAllRouteViews("/projects");
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client: createRouteTestClient(),
    });

    const controls = await waitForCondition(
      () => {
        const input = harness!.container.querySelector<HTMLInputElement>(
          '[data-testid="projects-search-input"]',
        );
        const archivedSwitch = harness!.container.querySelector('[role="switch"]');
        return input && archivedSwitch ? { input, archivedSwitch } : null;
      },
      { label: "projects toolbar controls" },
    );

    act(() => {
      clickEl(controls.archivedSwitch);
      setSearchInputValue(controls.input, "roadmap");
    });

    await waitForCondition(
      () => {
        const s = router.state.location.search as Record<string, unknown>;
        return s["archived"] === true && s["q"] === "roadmap" ? s : null;
      },
      { label: "projects merged search params" },
    );
    expect(router.state.location.search).toMatchObject({
      archived: true,
      q: "roadmap",
    });
  });

  it("TasksRouteView keeps concurrent patches without overwriting prev", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });

    // 1. TasksRouteView: Board button + KPI group chip
    const tasksRouter = mountAllRouteViews("/tasks?group=upcoming");
    rendered = await renderWithApp(<RouterProvider router={tasksRouter} />, {
      container: harness.container,
      client: createRouteTestClient(),
    });
    const tasksControls = await waitForCondition(
      () => {
        const boardBtn = harness!.container.querySelector('button[aria-label="Board"]');
        const todayBtn = Array.from(
          harness!.container.querySelectorAll('[role="group"] button'),
        ).find((btn) => btn.textContent?.includes("Today"));
        return boardBtn && todayBtn ? { boardBtn, todayBtn } : null;
      },
      { label: "tasks controls" },
    );
    act(() => {
      clickEl(tasksControls.boardBtn);
      clickEl(tasksControls.todayBtn);
    });
    await waitForCondition(
      () => {
        const s = tasksRouter.state.location.search as Record<string, unknown>;
        return s["view"] === "board" && s["group"] === "today" ? s : null;
      },
      { label: "tasks merged search params" },
    );
    expect(tasksRouter.state.location.search).toMatchObject({
      group: "today",
      view: "board",
    });
    await rendered.unmount();
  });

  it("InboxRouteView keeps concurrent tab and query patches", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const inboxRouter = mountAllRouteViews("/inbox?tab=clips&q=init");
    rendered = await renderWithApp(<RouterProvider router={inboxRouter} />, {
      container: harness.container,
      client: createRouteTestClient(),
    });
    const inboxControls = await waitForCondition(
      () => {
        const searchInput = harness!.container.querySelector<HTMLInputElement>(
          '[data-testid="inbox-search-input"]',
        );
        const digestTab = harness!.container.querySelector('[data-testid="inbox-pill-tab-digest"]');
        return searchInput && digestTab ? { searchInput, digestTab } : null;
      },
      { label: "inbox controls", timeoutMs: 4000 },
    );
    act(() => {
      setSearchInputValue(inboxControls.searchInput, "clipnote");
      clickEl(inboxControls.digestTab);
    });
    await waitForCondition(
      () => {
        const s = inboxRouter.state.location.search as Record<string, unknown>;
        return s["tab"] === "digest" && s["q"] === "clipnote" ? s : null;
      },
      { label: "inbox merged search params" },
    );
    expect(inboxRouter.state.location.search).toMatchObject({
      tab: "digest",
      q: "clipnote",
    });
  });

  it("wires native TanStack Router preload hooks, prewarms replica primary caches on intent preload, safely no-ops uninitialized, and silently aborts on invalid daily dates or 403/404", async () => {
    // 1. Primary route views expose TanStack Router `.preload()` chunk loaders (via lazyRouteComponent / withRoutePreload).
    for (const comp of [
      DailyRouteView,
      LibraryRouteView,
      TasksRouteView,
      SpaceHubRouteView,
      ProjectsRouteView,
      GraphRouteView,
      InboxRouteView,
      LazyProjectDetailView,
      LazyDocumentWorkspaceHost,
      LazyTrashPage,
    ]) {
      expect(typeof (comp as { preload?: unknown }).preload).toBe("function");
    }

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: {
        retry: false,
        staleTime: 15_000,
        gcTime: 5 * 60_000,
      },
    });
    const space = makeTestSpace({ id: asSpaceId("spc_preload_1"), name: "Research" });
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_preload"),
      spaceId: space.id,
      kind: "outline",
      title: "2026-12-12",
      dailyDate: "2026-12-12",
    });
    const dailyNode = makeTestNode({
      id: asOutlineNodeId("nod_daily_preload"),
      documentId: dailyDoc.id,
      contentMarkdown: "Preloaded daily note",
      contentText: "Preloaded daily note",
    });
    const articleDoc = makeTestDoc({
      id: asDocumentId("doc_article_preload"),
      spaceId: space.id,
      kind: "article",
      title: "Preloaded Article",
    });
    const workflowState = makeTestWorkflowState();
    const project = makeTestProject({
      id: asProjectId("prj_preload_1"),
      spaceId: space.id,
      name: "Preload Campaign",
      slug: "preload-campaign",
    });
    const task = makeTestTask({
      id: asTaskId("tsk_preload_1"),
      spaceId: space.id,
      projectId: project.id,
      statusId: workflowState.id,
      title: "Preloaded Task",
    });

    const replicaStore = new MemoryReplicaStore("ns_router_preload");
    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 6,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: Date.now(),
      lastPushAt: null,
      serverInstanceId: "srv_test",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });
    await replicaStore.applyEntriesMonotonic([
      {
        key: `space:${space.id}`,
        entityType: "space",
        entityId: space.id,
        spaceId: space.id,
        scopeRootType: "space",
        scopeRootId: space.id,
        syncSeq: 1,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: space,
      },
      {
        key: `document:${dailyDoc.id}`,
        entityType: "document",
        entityId: dailyDoc.id,
        spaceId: space.id,
        scopeRootType: "document",
        scopeRootId: dailyDoc.id,
        syncSeq: 2,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: dailyDoc,
      },
      {
        key: `outline_node:${dailyNode.id}`,
        entityType: "outline_node",
        entityId: dailyNode.id,
        spaceId: space.id,
        scopeRootType: "document",
        scopeRootId: dailyDoc.id,
        syncSeq: 3,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: dailyNode,
      },
      {
        key: `document:${articleDoc.id}`,
        entityType: "document",
        entityId: articleDoc.id,
        spaceId: space.id,
        scopeRootType: "document",
        scopeRootId: articleDoc.id,
        syncSeq: 4,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: articleDoc,
      },
      {
        key: `workflow_state:${workflowState.id}`,
        entityType: "workflow_state",
        entityId: workflowState.id,
        spaceId: space.id,
        scopeRootType: "space",
        scopeRootId: space.id,
        syncSeq: 5,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: workflowState,
      },
      {
        key: `project:${project.id}`,
        entityType: "project",
        entityId: project.id,
        spaceId: space.id,
        scopeRootType: "project",
        scopeRootId: project.id,
        syncSeq: 6,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: project,
      },
      {
        key: `task:${task.id}`,
        entityType: "task",
        entityId: task.id,
        spaceId: space.id,
        scopeRootType: "space",
        scopeRootId: space.id,
        syncSeq: 7,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: task,
      },
    ]);

    const prevHistory = appRouter.history;
    const prevContext = appRouter.options.context;
    try {
      const memHistory = createMemoryHistory({ initialEntries: ["/library"] });

      // 2. Uninitialized sync runtime safely no-ops without throwing or poisoning query cache.
      appRouter.update({
        history: memHistory,
        context: {
          queryClient,
          getSyncContext: () => null,
          getReplicaStore: () => null,
        },
      });
      await appRouter.preloadRoute({ to: "/daily/$date", params: { date: "2026-12-12" } });
      await appRouter.preloadRoute({ to: "/docs/$docId", params: { docId: articleDoc.id } });
      expect(queryClient.getQueryData(inkadeQueryKeys.dailyOutline("2026-12-12"))).toBeUndefined();
      expect(queryClient.getQueryData(inkadeQueryKeys.document(articleDoc.id))).toBeUndefined();

      // 3. With local replica ready, intent preload warms primary caches before navigation commits.
      const routerCtx = {
        queryClient,
        getSyncContext: () => null,
        getReplicaStore: () => replicaStore,
      };
      appRouter.update({
        history: memHistory,
        context: routerCtx,
      });

      await appRouter.preloadRoute({ to: "/daily/$date", params: { date: "2026-12-12" } });
      expect(queryClient.getQueryData(inkadeQueryKeys.dailyOutline("2026-12-12"))).toMatchObject({
        document: { id: dailyDoc.id },
        nodes: [{ id: dailyNode.id }],
      });

      await appRouter.preloadRoute({ to: "/docs/$docId", params: { docId: articleDoc.id } });
      expect(queryClient.getQueryData(inkadeQueryKeys.document(articleDoc.id))).toMatchObject({
        id: articleDoc.id,
        title: "Preloaded Article",
      });

      await appRouter.preloadRoute({ to: "/inbox" });
      expect(queryClient.getQueryData(inkadeQueryKeys.spaces(false))).toBeDefined();
      expect(queryClient.getQueryData(inkadeQueryKeys.documents({ limit: 300 }))).toBeDefined();

      await appRouter.preloadRoute({ to: "/library" });
      expect(queryClient.getQueryData(inkadeQueryKeys.infiniteDocuments({}))).toBeDefined();

      await appRouter.preloadRoute({ to: "/projects/$projectId", params: { projectId: project.id } });
      expect(queryClient.getQueryData(inkadeQueryKeys.project(project.id))).toMatchObject({
        id: project.id,
      });

      await appRouter.preloadRoute({ to: "/tasks" });
      expect(queryClient.getQueryData(inkadeQueryKeys.projects({}))).toBeDefined();

      // 4. Negative boundary: invalid daily date & missing/403/404 doc abort silently without active route change or broken cache.
      const beforeLocation = appRouter.state.location.pathname;
      const beforeCacheCount = queryClient.getQueryCache().getAll().length;

      await preloadDailyRoute(routerCtx, { searchStr: "?date=not-a-date" });
      await appRouter.preloadRoute({ to: "/daily/$date", params: { date: "2026-02-31" } });
      expect(queryClient.getQueryData(inkadeQueryKeys.dailyOutline("2026-02-31"))).toBeUndefined();
      expect(queryClient.getQueryData(inkadeQueryKeys.dailyOutline("not-a-date"))).toBeUndefined();

      const forbiddenId = asDocumentId("doc_forbidden_403");
      const getEntitySpy = spyOn(replicaStore, "getEntity").mockRejectedValueOnce(
        new InkadeApiError(403, "FORBIDDEN", "Forbidden", {}),
      );
      await appRouter.preloadRoute({ to: "/docs/$docId", params: { docId: forbiddenId } });
      getEntitySpy.mockRestore();
      expect(queryClient.getQueryState(inkadeQueryKeys.document(forbiddenId))).toBeUndefined();

      const missingId = asDocumentId("doc_missing_404");
      await appRouter.preloadRoute({ to: "/docs/$docId", params: { docId: missingId } });
      expect(queryClient.getQueryState(inkadeQueryKeys.document(missingId))).toBeUndefined();

      expect(appRouter.state.location.pathname).toBe(beforeLocation);
      expect(queryClient.getQueryCache().getAll().length).toBe(beforeCacheCount);
    } finally {
      appRouter.update({
        history: prevHistory,
        context: prevContext ?? DEFAULT_WEB_ROUTER_CONTEXT,
      });
    }
  });

  it("lazyRouteNamed surfaces StaleChunkLoadError when Vite preload error resolves undefined or rejects with chunk load error", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const caught: unknown[] = [];

    class CatchBoundary extends Component<
      { readonly children: ReactNode },
      { readonly hasError: boolean }
    > {
      override state = { hasError: false };
      static getDerivedStateFromError(): { readonly hasError: boolean } {
        return { hasError: true };
      }
      override componentDidCatch(error: unknown): void {
        caught.push(error);
      }
      override render(): ReactNode {
        return this.state.hasError ? null : this.props.children;
      }
    }

    const UndefLazy = lazyRouteNamed(
      () => Promise.resolve(undefined as unknown as { readonly GraphPage: () => null }),
      "GraphPage",
    );
    const FailedFetchLazy = lazyRouteNamed(
      () =>
        Promise.reject(
          new TypeError(
            "Failed to fetch dynamically imported module: https://example.test/GraphPage-old.js",
          ),
        ),
      "GraphPage",
    );

    const prevConsoleError = console.error;
    console.error = () => {};
    try {
      rendered = await renderWithApp(
        <>
          <CatchBoundary>
            <Suspense fallback={null}>
              <UndefLazy />
            </Suspense>
          </CatchBoundary>
          <CatchBoundary>
            <Suspense fallback={null}>
              <FailedFetchLazy />
            </Suspense>
          </CatchBoundary>
        </>,
        { container: harness.container, client: createRouteTestClient() },
      );
      await waitForCondition(() => caught.length === 2, {
        label: "both stale chunk errors caught by error boundary",
      });
    } finally {
      console.error = prevConsoleError;
    }

    expect(caught[0]).toBeInstanceOf(StaleChunkLoadError);
    expect(caught[1]).toBeInstanceOf(StaleChunkLoadError);
  });
});

describe("Wave 2 router overlay search and workbench contracts", () => {
  it("attaches ?peek= to all authenticated workspace routes and excludes public and /mobile-editor routes", () => {
    const routesByPath = appRouter.routesByPath as Record<
      string,
      {
        readonly options?: {
          readonly validateSearch?: ((search: Record<string, unknown>) => Record<string, unknown>) | undefined;
          readonly staticData?: { readonly tabTitleKey?: string | undefined } | undefined;
        } | undefined;
      }
    >;

    const authenticatedPaths = [
      "/",
      "/daily",
      "/daily/$date",
      "/tasks",
      "/projects",
      "/projects/$projectId",
      "/inbox",
      "/library",
      "/spaces/$spaceId",
      "/docs",
      "/docs/new",
      "/docs/$docId",
      "/search",
      "/graph",
      "/trash",
      "/settings",
      "/settings/$section",
    ] as const;

    for (const path of authenticatedPaths) {
      const validateSearch = routesByPath[path]?.options?.validateSearch;
      expect(typeof validateSearch).toBe("function");
      const parsed = validateSearch!({ peek: "doc:doc_peek_1" });
      expect(parsed["peek"]).toBe("doc:doc_peek_1");
    }

    const isolatedRoutesWithSearch = ["/clipper/pair", "/quick-capture"] as const;
    for (const path of isolatedRoutesWithSearch) {
      const route = routesByPath[path];
      expect(route).toBeDefined();
      expect((route?.options?.staticData as { readonly isPublic?: boolean } | undefined)?.isPublic).toBe(true);
      const validateSearch = route?.options?.validateSearch;
      expect(typeof validateSearch).toBe("function");
      const parsed = validateSearch!({ peek: "doc:doc_peek_1" });
      expect(parsed["peek"]).toBeUndefined();
    }

    const isolatedRoutesWithoutSearch = [
      "/share/$token",
      "/site/$slug",
      "/site/$slug/$docSlug",
      "/invite/$token",
      "/mobile-editor/preload",
      "/mobile-editor/$docId",
    ] as const;

    for (const path of isolatedRoutesWithoutSearch) {
      const route = routesByPath[path];
      expect(route).toBeDefined();
      expect((route?.options?.staticData as { readonly isPublic?: boolean } | undefined)?.isPublic).toBe(true);
      expect(route?.options?.validateSearch).toBeUndefined();
    }

    expect(routesByPath["/trash"]?.options?.staticData?.tabTitleKey).toBe("tabs.trash");

    const tasksValidate = routesByPath["/tasks"]?.options?.validateSearch;
    const projectDetailValidate = routesByPath["/projects/$projectId"]?.options?.validateSearch;
    expect(tasksValidate?.({ tab: "overview", peek: "doc:doc_1" })).toEqual({
      peek: "doc:doc_1",
    });
    expect(projectDetailValidate?.({ tab: "overview", peek: "doc:doc_1" })).toEqual({
      tab: "overview",
      peek: "doc:doc_1",
    });
  });

  it("preserves ?peek= and drops invalid schema params consistently via overlay search helpers", () => {
    const schema = withWorkspaceOverlaySearch(librarySearchSchema);
    const parsed = schema.parse({ tag: "design", peek: "doc:missing_doc" });
    expect(parsed).toEqual({ tag: "design", peek: "doc:missing_doc" });
    expect(
      preserveWorkspaceOverlaySearch(parsed, { sort: "title", peek: parsed.peek }),
    ).toEqual({
      sort: "title",
      peek: "doc:missing_doc",
    });
    expect(
      preserveWorkspaceOverlaySearch({ peek: "doc:doc_keep" }, { unreadOnly: true }),
    ).toEqual({
      unreadOnly: true,
      peek: "doc:doc_keep",
    });
  });

  it("syncs Library and SpaceHub boardGroup to URL while preserving ?peek= and restores Board grouping after full-page doc return", async () => {
    const docHighId = asDocumentId("doc_bg_high");
    const docLowId = asDocumentId("doc_bg_low");
    const dom = installWebDomHarness({
      url: `http://localhost/library?view=board&peek=doc:${docLowId}`,
      locale: "en-US",
    });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    dom.window.scrollTo = () => {};
    dom.window.HTMLElement.prototype.scrollTo = () => {};
    clearRouteContextSnapshots();
    const spaceA = makeTestSpace({ id: asSpaceId("spc_bg_a"), name: "Space Alpha" });
    const spaceB = makeTestSpace({ id: asSpaceId("spc_bg_b"), name: "Space Beta" });
    const docHigh = {
      ...makeTestDoc({
        id: docHighId,
        spaceId: spaceA.id,
        title: "Urgent Board Card",
      }),
      properties: { priority: "p1" },
    };
    const docLow = {
      ...makeTestDoc({
        id: docLowId,
        spaceId: spaceB.id,
        title: "Normal Board Card",
      }),
      properties: { priority: "p3" },
    };
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      let payload: unknown = { ok: true };
      if (url.includes("/api/v1/spaces/") && url.includes("/summary")) {
        payload = {
          spaceId: spaceA.id,
          documentCount: 1,
          openTaskCount: 0,
          completedTaskCount: 0,
          activeThreadCount: 1,
          waitingThreadCount: 0,
          openCommentCount: 0,
          pinnedDocuments: [],
        };
      } else if (url.includes("/api/v1/spaces")) payload = { spaces: [spaceA, spaceB] };
      else if (url.includes("/api/v1/documents")) {
        payload = { documents: [docHigh, docLow], total: 2, nextCursor: null, hasMore: false };
      } else if (url.includes("/api/v1/projects")) payload = { projects: [] };
      else if (url.includes("/api/v1/tasks")) payload = { tasks: [] };
      else if (url.includes("/thread-bindings")) payload = { bindings: [] };
      else if (url.includes("/api/v1/property-schemas")) payload = { schemas: [] };
      else if (url.includes("/api/v1/tags")) payload = { tags: [] };
      else if (url.includes("/api/v1/saved-views")) payload = { savedViews: [] };
      return Promise.resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [spaceA, spaceB]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), []);

    const rootRoute = createRootRoute();
    const libRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/library",
      validateSearch: (s: Record<string, unknown>) => withWorkspaceOverlaySearch(librarySearchSchema).parse(s),
      component: () => {
        const urlState = libRoute.useSearch();
        return (
          <Suspense fallback={null}>
            <LibraryRouteView activeViewId={urlState.viewId} urlState={urlState} />
          </Suspense>
        );
      },
    });
    const spaceRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/spaces/$spaceId",
      validateSearch: (s: Record<string, unknown>) => withWorkspaceOverlaySearch(spaceSearchSchema).parse(s),
      component: () => {
        const { spaceId } = spaceRoute.useParams();
        const urlState = spaceRoute.useSearch();
        return (
          <Suspense fallback={null}>
            <SpaceHubRouteView
              activeViewId={urlState.viewId}
              spaceId={asSpaceId(spaceId)}
              tab={urlState.tab}
              urlState={urlState}
            />
          </Suspense>
        );
      },
    });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      validateSearch: (s: Record<string, unknown>) => withWorkspaceOverlaySearch(librarySearchSchema).parse(s),
      component: () => <div data-testid="full-doc-destination">Full Doc</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([libRoute, spaceRoute, docRoute]),
      history: createMemoryHistory({
        initialEntries: [`/library?view=board&peek=doc:${docLow.id}`],
      }),
    });
    const unsubSyncUrl = router.subscribe("onResolved", ({ toLocation }) => {
      dom.window.history.replaceState(null, "", toLocation.href);
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: dom.container,
      client,
      queryClient,
    });

    try {
      // Initially grouped by Space in global Library
      await waitForCondition(
        () => dom.container.querySelector(`[data-testid="board-column-${spaceA.id}"]`),
        { label: "initial library board grouped by space" },
      );

      // Open ViewDisplayPopover and switch Group By to Priority -> syncs boardGroup=priority & preserves ?peek=
      const displayTrigger = dom.container.querySelector<HTMLButtonElement>('[data-testid="view-display-trigger"]')!;
      await act(async () => {
        displayTrigger.click();
        await Promise.resolve();
      });
      const groupBySection = await waitForCondition(
        () => dom.document.body.querySelector<HTMLElement>('[data-testid="view-display-group-by"]'),
        { label: "view-display-group-by rendered" },
      );
      const groupByTrigger = groupBySection.querySelector<HTMLElement>('[role="combobox"]');
      await act(async () => {
        groupByTrigger?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      const priorityOption = await waitForCondition(
        () =>
          Array.from(dom.document.body.querySelectorAll<HTMLElement>('[role="option"]')).find((el) =>
            el.textContent?.includes("Priority"),
          ) ?? null,
        { label: "Priority group-by option" },
      );
      await act(async () => {
        priorityOption.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
        priorityOption.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true, button: 0 }));
        priorityOption.dispatchEvent(new dom.window.MouseEvent("pointerup", { bubbles: true, button: 0 }));
        priorityOption.dispatchEvent(new dom.window.MouseEvent("mouseup", { bubbles: true, button: 0 }));
        priorityOption.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, button: 0 }));
        priorityOption.click();
        await Promise.resolve();
      });

      await waitForCondition(
        () => {
          const search = router.state.location.search as { readonly boardGroup?: unknown; readonly peek?: unknown };
          return search.boardGroup === "priority" && search.peek === `doc:${docLow.id}` ? true : null;
        },
        { label: "boardGroup=priority synced to URL while preserving peek" },
      );
      await waitForCondition(
        () => dom.container.querySelector('[data-testid="board-column-p1"]'),
        { label: "board lanes re-grouped by priority" },
      );

      // Open card in Full Page -> snapshot recorded under boardGroup=priority URL key -> Back restores priority grouping
      const boardCard = await waitForCondition(
        () => dom.container.querySelector<HTMLElement>(`[data-testid="board-card-${docHigh.id}"]`),
        { label: "board card rendered under priority lane" },
      );
      act(() => {
        clickEl(boardCard);
      });
      await waitForCondition(
        () => dom.container.querySelector('[data-testid="full-doc-destination"]'),
        { label: "navigated to full-page doc" },
      );
      const restoreKey = `/library?view=board&boardGroup=priority`;
      expect(peekRouteContextSnapshot(restoreKey)).toMatchObject({
        kind: "list",
        anchorId: docHigh.id,
      });

      act(() => {
        router.history.back();
      });
      await waitForCondition(
        () => dom.container.querySelector('[data-testid="board-column-p1"]'),
        { label: "returning from full-page doc preserves boardGroup=priority lanes" },
      );
      expect((router.state.location.search as { readonly boardGroup?: unknown }).boardGroup).toBe("priority");

      // SpaceHub preserves boardGroup across tab switches and doc round-trip
      await act(async () => {
        await router.navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: spaceA.id },
          search: { view: "board", boardGroup: "__space__" },
        });
      });
      await waitForCondition(
        () => dom.container.querySelector(`[data-testid="board-column-${spaceA.id}"]`),
        { label: "SpaceHub hydrates boardGroup=__space__ from URL" },
      );
      const collabTab = await waitForCondition(
        () => dom.container.querySelector<HTMLElement>('[data-testid="space-hub-collab-link"]'),
        { label: "space hub collab link" },
      );
      act(() => {
        clickEl(collabTab);
      });
      await waitForCondition(
        () => (router.state.location.search as { readonly tab?: unknown }).tab === "collab",
        { label: "switched to collab tab" },
      );
      expect((router.state.location.search as { readonly boardGroup?: unknown }).boardGroup).toBe("__space__");
    } finally {
      unsubSyncUrl();
      clearRouteContextSnapshots();
      await queryClient.cancelQueries();
      await handle.unmount();
      dom.cleanup();
    }
  });

  it("preloads Library, Space, and Tasks routes with keyset nextCursor without truncating >100 docs", async () => {
    const queryClient = createTestQueryClient();
    const replicaStore = new MemoryReplicaStore("preload-cursor-test");
    const space = makeTestSpace({ id: asSpaceId("spc_preload_docs") });
    const docs = Array.from({ length: 105 }, (_, i) =>
      makeTestDoc({
        id: asDocumentId(`doc_preload_${String(i + 1).padStart(3, "0")}`),
        spaceId: space.id,
        title: `Preload Doc ${i + 1}`,
        updatedAt: `2026-12-${String(20 - Math.floor(i / 6)).padStart(2, "0")}T${String(23 - (i % 6)).padStart(2, "0")}:00:00.000Z`,
      }),
    );
    const tasks = Array.from({ length: 205 }, (_, i) =>
      makeTestTask({
        id: asTaskId(`tsk_preload_${String(i + 1).padStart(3, "0")}`),
        spaceId: space.id,
        orderKey: `k${String(i + 1).padStart(4, "0")}`,
        title: `Preload Task ${i + 1}`,
      }),
    );
    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_preload",
      lastSeq: 10,
      scopeHash: "sc_preload",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_preload",
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("space", space.id, space, {
        spaceId: space.id,
        scopeRootType: "space",
        scopeRootId: space.id,
        updatedAt: WEB_TEST_ISO,
      }),
      ...docs.map((doc) =>
        buildReplicaEntityRecord("document", doc.id, doc, {
          spaceId: doc.spaceId,
          scopeRootType: "document",
          scopeRootId: doc.id,
          updatedAt: doc.updatedAt,
        }),
      ),
      ...tasks.map((task) =>
        buildReplicaEntityRecord("task", task.id, task, {
          spaceId: task.spaceId,
          scopeRootType: "task",
          scopeRootId: task.id,
          updatedAt: task.updatedAt,
        }),
      ),
    ]);
    const context = {
      ...DEFAULT_WEB_ROUTER_CONTEXT,
      queryClient,
      getReplicaStore: () => replicaStore,
      getSyncContext: () => null,
    };

    await preloadLibraryRoute(context, {});
    const libData = queryClient.getQueryData<{
      pages: Array<{ documents: readonly unknown[]; total: number; hasMore: boolean; nextCursor?: string | null }>;
      pageParams: readonly unknown[];
    }>(inkadeQueryKeys.infiniteDocuments({}));
    expect(libData?.pageParams).toEqual([null]);
    expect(libData?.pages[0]?.documents).toHaveLength(100);
    expect(libData?.pages[0]?.total).toBe(105);
    expect(libData?.pages[0]?.hasMore).toBe(true);
    expect(typeof libData?.pages[0]?.nextCursor).toBe("string");
    expect(libData?.pages[0]?.nextCursor?.length).toBeGreaterThan(0);

    await preloadSpaceRoute(context, space.id, {});
    const spaceData = queryClient.getQueryData<{
      pages: Array<{ documents: readonly unknown[]; total: number; hasMore: boolean; nextCursor?: string | null }>;
      pageParams: readonly unknown[];
    }>(inkadeQueryKeys.infiniteDocuments({ spaceId: space.id }));
    expect(spaceData?.pageParams).toEqual([null]);
    expect(spaceData?.pages[0]?.documents).toHaveLength(100);
    expect(spaceData?.pages[0]?.total).toBe(105);
    expect(spaceData?.pages[0]?.hasMore).toBe(true);
    expect(typeof spaceData?.pages[0]?.nextCursor).toBe("string");

    await preloadTasksRoute(context, { status: "all", group: "all" });
    const tasksData = queryClient.getQueryData<{
      pages: Array<{ tasks: readonly unknown[]; total: number; hasMore: boolean; nextCursor?: string | null }>;
      pageParams: readonly unknown[];
    }>([...inkadeQueryKeys.tasks({ includeCompleted: true }), "infinite"]);
    expect(tasksData?.pageParams).toEqual([null]);
    expect(tasksData?.pages[0]?.tasks).toHaveLength(200);
    expect(tasksData?.pages[0]?.total).toBe(205);
    expect(tasksData?.pages[0]?.hasMore).toBe(true);
    expect(typeof tasksData?.pages[0]?.nextCursor).toBe("string");
  });

  it("F-P1-04: optionalBooleanParam parses numeric 1 and 0 in route search schemas", () => {
    expect(inboxSearchSchema.parse({ unreadOnly: 1 })).toEqual({ unreadOnly: true });
    expect(inboxSearchSchema.parse({ unreadOnly: 0 })).toEqual({ unreadOnly: false });
  });

  it("F-P3-05: tasksSearchSchema preserves status/project boardGroup while tasksBoardGroupBySchema stays 2-value", () => {
    expect(tasksSearchSchema.parse({ view: "board", boardGroup: "status" })).toEqual({
      view: "board",
      boardGroup: "status",
    });
    expect(tasksSearchSchema.parse({ view: "board", boardGroup: "project" })).toEqual({
      view: "board",
      boardGroup: "project",
    });
    expect(tasksSearchSchema.parse({ view: "board", boardGroup: "invalid" }).boardGroup).toBeUndefined();
    expect(tasksBoardGroupBySchema.safeParse("schedule").success).toBe(true);
    expect(tasksBoardGroupBySchema.safeParse("priority").success).toBe(true);
    expect(tasksBoardGroupBySchema.safeParse("status").success).toBe(false);
    expect(tasksBoardGroupBySchema.safeParse("project").success).toBe(false);
  });
});
