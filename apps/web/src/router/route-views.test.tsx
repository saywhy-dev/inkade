import "../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { asSpaceId, type DocumentKind } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, Suspense } from "react";
import {
  graphSearchSchema,
  inboxSearchSchema,
  librarySearchSchema,
  projectsSearchSchema,
  tasksSearchSchema,
  threadsSearchSchema,
} from "../features/shell/route-search.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace } from "../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../test-utils/render-with-app.tsx";
import {
  GraphRouteView,
  InboxRouteView,
  LibraryRouteView,
  ProjectsRouteView,
  TasksRouteView,
  ThreadsRouteView,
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
    else if (url.includes("/api/v1/threads")) payload = { threads: [] };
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

  const threadsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/threads",
    validateSearch: (s: Record<string, unknown>) => threadsSearchSchema.parse(s),
    component: () => {
      const urlState = threadsRoute.useSearch();
      return (
        <Suspense fallback={null}>
          <ThreadsRouteView urlState={urlState} />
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
    threadsRoute,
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

  it("TasksRouteView, ThreadsRouteView, and InboxRouteView keep concurrent patches without overwriting prev", async () => {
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

    // 2. ThreadsRouteView: Conflicts mode button + master search input
    harness.reset();
    const threadsRouter = mountAllRouteViews("/threads");
    rendered = await renderWithApp(<RouterProvider router={threadsRouter} />, {
      container: harness.container,
      client: createRouteTestClient(),
    });
    const threadsControls = await waitForCondition(
      () => {
        const conflictsBtn = Array.from(harness!.container.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("Conflict Radar"),
        );
        const searchInput = harness!.container.querySelector<HTMLInputElement>(
          '[data-testid="threads-search-input"]',
        );
        return conflictsBtn && searchInput ? { conflictsBtn, searchInput } : null;
      },
      { label: "threads controls" },
    );
    act(() => {
      clickEl(threadsControls.conflictsBtn);
      setSearchInputValue(threadsControls.searchInput, "sync");
    });
    await waitForCondition(
      () => {
        const s = threadsRouter.state.location.search as Record<string, unknown>;
        return s["mode"] === "conflicts" && s["q"] === "sync" ? s : null;
      },
      { label: "threads merged search params" },
    );
    expect(threadsRouter.state.location.search).toMatchObject({
      mode: "conflicts",
      q: "sync",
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
});
