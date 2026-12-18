import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type EntityCommentListItem,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, StrictMode, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { LibraryHighlightsMode } from "../library/LibraryHighlightsMode.tsx";
import {
  ROUTE_SNAPSHOT_STORAGE_KEY,
  buildCurrentRouteRestoreKey,
  buildRouteRestoreKey,
  clearRouteContextSnapshots,
  clearWorkspaceListSnapshots,
  consumeRouteContextSnapshot,
  peekRouteContextSnapshot,
  recordRouteContextSnapshot,
  recordWorkspaceListSnapshot,
  useRegisterRouteSnapshotCapturer,
  useWorkspaceListReturnRestore,
} from "./useWorkspaceListReturnRestore.ts";
import { createAppHistoryService } from "./app-history.ts";
import { useAppNavigation } from "./navigation.ts";

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function makeTargetComment(
  id: string,
  targetType: "project" | "task",
  targetId: string,
  title: string,
): EntityCommentListItem {
  return {
    id: asEntityCommentId(id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    targetType,
    targetId,
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: { quote: `Quote for ${title}`, prefixContext: "", suffixContext: "" },
    bodyMarkdown: "",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: null,
    authorName: "Owner",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    deletedAt: null,
    targetTitle: title,
    targetTags: [],
  };
}

describe("useWorkspaceListReturnRestore regressions (#9)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    clearWorkspaceListSnapshots();
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("preserves snapshot across a cancelled first rAF (StrictMode) and focuses inner button inside non-focusable row container", async () => {
    harness = installWebDomHarness({ url: "http://localhost/library?view=list", locale: "en-US" });
    const restoreKey = buildCurrentRouteRestoreKey();
    recordWorkspaceListSnapshot(restoreKey, { scrollTop: 240, anchorId: "doc_row_2" });

    let cancelledFrames = 0;
    const queuedFrames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    const wrappedRaf = (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      queuedFrames.set(id, cb);
      return id;
    };
    const wrappedCancel = (id: number) => {
      if (queuedFrames.delete(id)) cancelledFrames += 1;
    };

    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: wrappedRaf,
    });
    Object.defineProperty(harness.window, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: wrappedRaf,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      writable: true,
      value: wrappedCancel,
    });
    Object.defineProperty(harness.window, "cancelAnimationFrame", {
      configurable: true,
      writable: true,
      value: wrappedCancel,
    });

    function RestoreProbe({ ready }: { readonly ready: boolean }) {
      const containerRef = useRef<HTMLDivElement | null>(null);
      const rowWrapperRef = useRef<HTMLDivElement | null>(null);
      useWorkspaceListReturnRestore({
        restoreKey,
        isReady: ready,
        getScrollContainer: () => containerRef.current,
        getItemElement: (id) => (id === "doc_row_2" ? rowWrapperRef.current : null),
      });
      return (
        <div data-testid="restore-scroll-container" ref={containerRef} style={{ height: 300, overflow: "auto" }}>
          <div ref={rowWrapperRef}>
            <button data-library-row-doc="doc_row_2" type="button">
              Row 2
            </button>
          </div>
        </div>
      );
    }

    // 1. Mount and unmount before the first rAF executes (mimics React StrictMode cleanup).
    rendered = await renderWithApp(<RestoreProbe ready />, { container: harness.container });
    expect(queuedFrames.size).toBeGreaterThanOrEqual(1);
    await rendered.unmount();
    rendered = null;
    expect(cancelledFrames).toBeGreaterThanOrEqual(1);

    // 2. Remount: snapshot must still exist and restore onto inner focusable button inside wrapper <div>.
    rendered = await renderWithApp(
      <StrictMode>
        <RestoreProbe ready />
      </StrictMode>,
      { container: harness.container },
    );
    const pendingCallbacks = [...queuedFrames.values()];
    queuedFrames.clear();
    expect(pendingCallbacks.length).toBeGreaterThanOrEqual(1);
    act(() => {
      for (const cb of pendingCallbacks) cb(performance.now());
    });

    const innerBtn = harness.container.querySelector<HTMLButtonElement>(
      'button[data-library-row-doc="doc_row_2"]',
    );
    expect(innerBtn).not.toBeNull();
    expect(harness.document.activeElement).toBe(innerBtn);

    const scrollContainer = harness.container.querySelector<HTMLElement>(
      '[data-testid="restore-scroll-container"]',
    );
    expect(scrollContainer?.scrollTop).toBe(240);

    // 3. Snapshot was consumed when the winning frame ran; subsequent mounts should not re-apply it.
    function RemountProbe() {
      const [show, setShow] = useState(true);
      return (
        <div>
          <button data-testid="toggle-probe" onClick={() => setShow((v) => !v)} type="button">
            Toggle
          </button>
          {show ? <RestoreProbe ready /> : null}
        </div>
      );
    }
    await rendered.unmount();
    rendered = await renderWithApp(<RemountProbe />, { container: harness.container });
    const toggle = harness.container.querySelector('[data-testid="toggle-probe"]');
    clickEl(toggle);
    clickEl(toggle);
    const followUpCallbacks = [...queuedFrames.values()];
    queuedFrames.clear();
    act(() => {
      for (const cb of followUpCallbacks) cb(performance.now());
    });
    const remountedContainer = harness.container.querySelector<HTMLElement>(
      '[data-testid="restore-scroll-container"]',
    );
    expect(remountedContainer?.scrollTop).toBe(0);
  });

  it("LibraryHighlightsMode snapshots scroll & anchor before opening project or task targets", async () => {
    harness = installWebDomHarness({ url: "http://localhost/library?surface=highlights", locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const projectComment = makeTargetComment("cmt_prj", "project", "prj_alpha", "Project Alpha");
    const taskComment = makeTargetComment("cmt_tsk", "task", "tsk_beta", "Task Beta");

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/comments")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ comments: [projectComment, taskComment], total: 2, hasMore: false }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);

    const openedProjects: string[] = [];
    const openedTasks: Array<{ taskId?: string | undefined; commentId?: string | undefined }> = [];

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        onOpenProject={(projectId) => openedProjects.push(projectId)}
        onOpenTasks={(opts) => openedTasks.push({ taskId: opts?.taskId, commentId: opts?.commentId })}
        spaces={[space]}
      />,
      { container: harness.container, client, queryClient },
    );

    const projectLink = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="highlight-doc-link-cmt_prj"]'),
      { label: "project highlight link rendered" },
    );
    const taskLink = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="highlight-doc-link-cmt_tsk"]',
    );
    expect(taskLink).not.toBeNull();

    // Open project target and confirm snapshot restores project anchor on return mount
    clickEl(projectLink);
    expect(openedProjects).toEqual([asProjectId("prj_alpha")]);
    await rendered.unmount();

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        onOpenProject={(projectId) => openedProjects.push(projectId)}
        onOpenTasks={(opts) => openedTasks.push({ taskId: opts?.taskId, commentId: opts?.commentId })}
        spaces={[space]}
      />,
      { container: harness.container, client, queryClient },
    );
    await waitForCondition(
      () =>
        harness!.document.activeElement ===
        harness!.container.querySelector('[data-testid="highlight-doc-link-cmt_prj"]'),
      { label: "project highlight focus restored after return" },
    );

    // Open task target and confirm snapshot restores task anchor on return mount
    clickEl(harness.container.querySelector('[data-testid="highlight-doc-link-cmt_tsk"]'));
    expect(openedTasks).toEqual([{ taskId: asTaskId("tsk_beta"), commentId: asEntityCommentId("cmt_tsk") }]);
    await rendered.unmount();

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        onOpenProject={(projectId) => openedProjects.push(projectId)}
        onOpenTasks={(opts) => openedTasks.push({ taskId: opts?.taskId, commentId: opts?.commentId })}
        spaces={[space]}
      />,
      { container: harness.container, client, queryClient },
    );
    await waitForCondition(
      () =>
        harness!.document.activeElement ===
        harness!.container.querySelector('[data-testid="highlight-doc-link-cmt_tsk"]'),
      { label: "task highlight focus restored after return" },
    );
  });

  it("persists 48-entry LRU snapshots in sessionStorage, strips ?peek=, supports doc/graph snapshots, and falls back to memory", () => {
    harness = installWebDomHarness({ url: "https://inkade.test/tasks?view=list&peek=doc:doc_9" });
    clearRouteContextSnapshots();

    expect(buildRouteRestoreKey("/tasks", "?view=list&peek=doc:doc_9")).toBe("/tasks?view=list");
    expect(buildCurrentRouteRestoreKey()).toBe("/tasks?view=list");

    for (let i = 0; i < 48; i += 1) {
      recordRouteContextSnapshot(`/route/${i}`, {
        kind: "list",
        scrollTop: i * 10,
        anchorId: `row_${i}`,
      });
    }
    // Re-touch oldest entry (/route/0), then insert a 49th entry -> /route/1 must be evicted, /route/0 kept.
    recordRouteContextSnapshot("/route/0", {
      kind: "list",
      scrollTop: 99,
      anchorId: "row_0_touched",
    });
    recordRouteContextSnapshot("/route/48", {
      kind: "list",
      scrollTop: 480,
      anchorId: "row_48",
    });

    const raw = harness.window.sessionStorage.getItem(ROUTE_SNAPSHOT_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as Array<[string, unknown]>;
    expect(parsed.length).toBe(48);
    expect(peekRouteContextSnapshot("/route/1")).toBeNull();
    expect(peekRouteContextSnapshot("/route/0")).toEqual({
      kind: "list",
      scrollTop: 99,
      anchorId: "row_0_touched",
    });

    const focusNodeId = asOutlineNodeId("nod_focus_1");
    recordRouteContextSnapshot("/docs/doc_1", {
      kind: "doc",
      scrollTop: 340,
      headingSlug: "architecture",
      focusRootId: focusNodeId,
    });
    recordRouteContextSnapshot("/graph", {
      kind: "graph",
      camera: { x: 1.25, y: -0.5, ratio: 0.75, angle: 0 },
      scopeExpanded: true,
      layoutVersion: "v1:2:n1,n2",
      selectedNodeId: "doc:doc_1",
    });
    expect(consumeRouteContextSnapshot("/docs/doc_1")).toEqual({
      kind: "doc",
      scrollTop: 340,
      headingSlug: "architecture",
      focusRootId: focusNodeId,
    });
    expect(consumeRouteContextSnapshot("/docs/doc_1")).toBeNull();
    expect(peekRouteContextSnapshot("/graph")).toEqual({
      kind: "graph",
      camera: { x: 1.25, y: -0.5, ratio: 0.75, angle: 0 },
      scopeExpanded: true,
      layoutVersion: "v1:2:n1,n2",
      selectedNodeId: "doc:doc_1",
    });

    const originalSetItem = harness.window.sessionStorage.setItem.bind(harness.window.sessionStorage);
    harness.window.sessionStorage.setItem = () => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    };
    try {
      recordRouteContextSnapshot("/fallback-only", {
        kind: "list",
        scrollTop: 215,
        anchorId: "fallback_item",
        itemIndex: 4,
      });
      expect(consumeRouteContextSnapshot("/fallback-only")).toEqual({
        kind: "list",
        scrollTop: 215,
        anchorId: "fallback_item",
        itemIndex: 4,
      });
    } finally {
      harness.window.sessionStorage.setItem = originalSetItem;
      clearRouteContextSnapshots();
    }
  });

  it("restores virtual list itemIndex via onScrollToIndex and auto-captures snapshots through navigation.ts and app-history.ts", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/inbox?peek=doc:doc_side" });
    clearRouteContextSnapshots();

    const scrolledIndices: number[] = [];
    recordRouteContextSnapshot("/inbox", {
      kind: "list",
      scrollTop: 0,
      anchorId: null,
      itemIndex: 17,
    });

    let triggerOpenDoc: (() => void) | null = null;
    function SnapshotHarnessView() {
      const navigation = useAppNavigation();
      useWorkspaceListReturnRestore({
        restoreKey: "/inbox",
        isReady: true,
        onScrollToIndex: (index) => {
          scrolledIndices.push(index);
        },
      });
      useRegisterRouteSnapshotCapturer("/inbox", () => ({
        kind: "doc",
        scrollTop: 512,
        headingSlug: "inbox-section",
      }));
      triggerOpenDoc = () => navigation.openDocument(asDocumentId("doc_next_1"));
      return <div data-testid="snapshot-harness">ready</div>;
    }

    function SnapshotCapturerOnlyView() {
      useRegisterRouteSnapshotCapturer("/inbox?tab=triage", () => ({
        kind: "graph",
        camera: { x: 2, y: 3, ratio: 0.5 },
        scopeExpanded: false,
        layoutVersion: "v1:1:doc_1",
        selectedNodeId: "doc:doc_1",
      }));
      return null;
    }

    const rootRoute = createRootRoute();
    const inboxRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/inbox",
      component: () => (
        <>
          <SnapshotHarnessView />
          <SnapshotCapturerOnlyView />
        </>
      ),
    });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: () => (
        <>
          <div data-testid="doc-target" />
          <SnapshotCapturerOnlyView />
        </>
      ),
    });
    const testRouter = createRouter({
      routeTree: rootRoute.addChildren([inboxRoute, docRoute]),
      history: createMemoryHistory({ initialEntries: ["/inbox?peek=doc:doc_side"] }),
    });

    const queryClient = createTestQueryClient();
    const client = createTestInkadeClient();
    let handle: RenderedAppHandle | null = null;
    try {
      handle = await renderWithApp(<RouterProvider router={testRouter} />, {
        container: harness.container,
        client,
        queryClient,
      });

      await waitForCondition(() => scrolledIndices.includes(17), { timeoutMs: 2000 });
      expect(scrolledIndices).toEqual([17]);

      // Outgoing navigation via single navigation.ts gateway automatically captures registered snapshot.
      act(() => {
        triggerOpenDoc?.();
      });
      await waitForCondition(
        () => Boolean(harness?.document.querySelector('[data-testid="doc-target"]')),
        { timeoutMs: 2000 },
      );
      expect(peekRouteContextSnapshot("/inbox")).toEqual({
        kind: "doc",
        scrollTop: 512,
        headingSlug: "inbox-section",
      });

      // AppHistoryService onBeforeNavigate captures snapshot keyed by outgoing pathname + search minus ?peek=.
      clearRouteContextSnapshots();
      const onBeforeHolder: {
        cb?: (event: {
          readonly fromLocation?: { readonly pathname?: string; readonly searchStr?: string };
          readonly toLocation?: { readonly pathname?: string; readonly searchStr?: string };
        }) => void;
      } = {};
      const historyService = createAppHistoryService({
        state: {
          location: {
            pathname: "/inbox",
            searchStr: "?tab=triage&peek=doc:doc_side",
            state: { __TSR_index: 0 },
          },
        },
        history: { back: () => {} },
        subscribe: (eventType, cb) => {
          if (eventType === "onBeforeNavigate") onBeforeHolder.cb = cb;
          return () => {};
        },
      });
      onBeforeHolder.cb?.({
        fromLocation: { pathname: "/inbox", searchStr: "?tab=triage&peek=doc:doc_side" },
        toLocation: { pathname: "/library", searchStr: "" },
      });
      expect(peekRouteContextSnapshot("/inbox?tab=triage")).toEqual({
        kind: "graph",
        camera: { x: 2, y: 3, ratio: 0.5 },
        scopeExpanded: false,
        layoutVersion: "v1:1:doc_1",
        selectedNodeId: "doc:doc_1",
      });
      historyService.destroy();
    } finally {
      await queryClient.cancelQueries();
      if (handle) await handle.unmount();
      clearRouteContextSnapshots();
    }
  });
});
