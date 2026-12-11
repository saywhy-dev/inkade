import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type AdeThreadStatus,
} from "@inkade/core";
import { initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { getAdeStatusLabel } from "../agents/ade-status-labels.ts";
import { useThreadBindingControlMutations } from "../agents/useThreadBindingControlMutations.ts";
import { TopHeaderBar } from "../../components/TopHeaderBar.tsx";
import { DailyOutlineView } from "./DailyOutlineView.tsx";
import { DailyFocusRail } from "./DailyFocusRail.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";
import { buildDailyOutlineNodeContextMenuEntries } from "./daily-node-context-menu-entries.tsx";
import { omitLeadingGhostEmptyRootNodes } from "./daily-outline-helpers.ts";
import { buildVisibleScheduleGroups, indexSpacesById } from "./selectors.ts";

describe("ade-status-labels & daily selectors", () => {
  beforeAll(() => {
    initInkadeI18n("en-US");
  });

  it("maps short and full ADE status labels consistently across all 6 statuses", () => {
    const t = ((key: string) => key) as unknown as ReturnType<typeof useInkadeTranslation>["t"];
    const statuses: readonly AdeThreadStatus[] = [
      "waiting_input",
      "running",
      "queued",
      "failed",
      "completed",
      "archived",
    ];
    for (const status of statuses) {
      expect(getAdeStatusLabel(status, t, "short").length).toBeGreaterThan(0);
      expect(getAdeStatusLabel(status, t, "full").length).toBeGreaterThan(0);
    }
    expect(getAdeStatusLabel("waiting_input", t, "short")).toBe("common.statusWaitingShort");
    expect(getAdeStatusLabel("waiting_input", t, "full")).toBe("common.statusWaitingInput");
  });

  it("slices visible schedule groups to 10 tasks deterministically and indexes spaces", () => {
    const docId = asDocumentId("doc_sched");
    const makeEntry = (idx: number) => ({
      node: makeTestNode({ id: asOutlineNodeId(`n_${idx}`), documentId: docId }),
      isExternal: false,
      documentTitle: "Daily",
    });
    const groups = buildVisibleScheduleGroups(
      {
        morning: [1, 2, 3, 4].map(makeEntry),
        afternoon: [5, 6, 7, 8].map(makeEntry),
        evening: [9, 10, 11, 12].map(makeEntry),
        today: [13].map(makeEntry),
      },
      true,
      10,
    );
    expect(groups.map((g) => [g.slot, g.entries.length])).toEqual([
      ["morning", 4],
      ["afternoon", 4],
      ["evening", 2],
    ]);

    const fallbackGroups = buildVisibleScheduleGroups(
      {
        morning: [],
        afternoon: [],
        evening: [],
        today: [1, 2, 3].map(makeEntry),
      },
      false,
      2,
    );
    expect(fallbackGroups).toHaveLength(1);
    expect(fallbackGroups[0]?.entries).toHaveLength(2);

    const sp1 = makeTestSpace({ id: asSpaceId("spc_one"), name: "One" });
    const indexed = indexSpacesById([sp1]);
    expect(indexed.get(sp1.id)?.name).toBe("One");
  });
});

describe("useThreadBindingControlMutations", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("patches threadBindings caches via prefix and clears steering drafts on steer", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const bindingId = asThreadBindingId("bnd_ctrl_1");
    const initialBinding: AdeThreadBinding = makeTestBinding({
      id: bindingId,
      workspaceId: asWorkspaceId("ws_1"),
      documentId: asDocumentId("doc_1"),
      adeKind: "codex",
      externalThreadId: "thr_ctrl",
      title: "Control Test",
      status: "waiting_input",
      unreadResult: true,
      lastSyncedAt: "2026-12-04T09:00:00.000Z",
      createdAt: "2026-12-04T09:00:00.000Z",
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Apply migration",
        risk: "medium",
        expiresAt: null,
      },
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [initialBinding]);

    const client = createTestInkadeClient();
    client.threadBindings.approve = () =>
      Promise.resolve({
        ...initialBinding,
        status: "running",
        pendingApproval: {
          ...initialBinding.pendingApproval!,
          decision: "approved",
          decidedAt: "2026-12-04T09:01:00.000Z",
        },
      });
    client.threadBindings.steer = () => Promise.resolve({ ...initialBinding, status: "running" });

    const drafts: Record<string, string> = { [bindingId]: "keep going" };
    let afterCount = 0;
    let controls!: ReturnType<typeof useThreadBindingControlMutations>;

    function Probe() {
      controls = useThreadBindingControlMutations({
        setSteeringDraftById: (updater) => {
          const next = typeof updater === "function" ? updater(drafts) : updater;
          Object.assign(drafts, next);
        },
        onAfterMutation: () => {
          afterCount += 1;
        },
      });
      return null;
    }

    const handle = await renderWithApp(<Probe />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await act(async () => {
        await controls.approveBindingMutation.mutateAsync({
          bindingId,
          approvalId: "apr_1",
          decision: "approved",
        });
      });

      const cachedAfterApprove = queryClient.getQueryData<readonly AdeThreadBinding[]>(
        inkadeQueryKeys.threadBindings({}),
      );
      expect(cachedAfterApprove?.[0]?.status).toBe("running");
      expect(cachedAfterApprove?.[0]?.pendingApproval?.decision).toBe("approved");

      await act(async () => {
        await controls.steerBindingMutation.mutateAsync({
          bindingId,
          text: "keep going",
          mode: "queued",
        });
      });
      expect(drafts[bindingId]).toBe("");
      expect(afterCount).toBe(2);
    } finally {
      await handle.unmount();
    }
  });

  it("strips leading seeded empty root nodes only when substantive root nodes exist", () => {
    const docId = asDocumentId("doc_ghost_1");
    const emptyRoot = makeTestNode({ id: asOutlineNodeId("n_ghost"), documentId: docId, orderKey: "a0", contentMarkdown: "", contentText: "", checked: null });
    const tempEmptyRoot = makeTestNode({ id: asOutlineNodeId("temp_draft_1"), documentId: docId, orderKey: "a0", contentMarkdown: "", contentText: "", checked: null });
    const realTask = makeTestNode({ id: asOutlineNodeId("n_real"), documentId: docId, orderKey: "a1", contentMarkdown: "Ship Loop 2B", contentText: "Ship Loop 2B", checked: false });
    const child = makeTestNode({ id: asOutlineNodeId("n_child"), documentId: docId, parentNodeId: emptyRoot.id, orderKey: "a0", contentMarkdown: "Has child", contentText: "Has child", checked: null });

    expect(omitLeadingGhostEmptyRootNodes([emptyRoot, realTask]).map((n) => n.id)).toEqual([realTask.id]);
    expect(omitLeadingGhostEmptyRootNodes([emptyRoot]).map((n) => n.id)).toEqual([emptyRoot.id]);
    expect(omitLeadingGhostEmptyRootNodes([tempEmptyRoot, realTask]).map((n) => n.id)).toEqual([tempEmptyRoot.id, realTask.id]);
    expect(omitLeadingGhostEmptyRootNodes([emptyRoot, child, realTask]).map((n) => n.id)).toEqual([emptyRoot.id, child.id, realTask.id]);
    expect(omitLeadingGhostEmptyRootNodes([emptyRoot, realTask], undefined, emptyRoot.id).map((n) => n.id)).toEqual([emptyRoot.id, realTask.id]);
  });

  it("builds full outline block context menu entries differentiated between plain nodes and todo nodes", () => {
    const t = ((key: string) => key) as unknown as ReturnType<typeof useInkadeTranslation>["t"];
    const docId = asDocumentId("doc_ctx_1");
    const plainNode = makeTestNode({ id: asOutlineNodeId("n_plain"), documentId: docId, orderKey: "a0", contentMarkdown: "Plain outline note", checked: null });
    const todoNode = makeTestNode({ id: asOutlineNodeId("n_todo"), documentId: docId, orderKey: "a1", contentMarkdown: "Task item", checked: false });
    const todoChild = makeTestNode({ id: asOutlineNodeId("n_sub"), documentId: docId, parentNodeId: todoNode.id, orderKey: "a0", contentMarkdown: "Substep", checked: null });
    const noop = () => undefined;

    const plainEntries = buildDailyOutlineNodeContextMenuEntries(
      {
        node: plainNode,
        activeNodes: [plainNode, todoNode, todoChild],
        focusRootId: null,
        isReadOnly: false,
        onToggleComplete: noop,
        onConvertToTodo: noop,
        onOpenDetails: noop,
        onZoomIn: noop,
        onToggleCollapse: noop,
        onIndent: noop,
        onOutdent: noop,
        onSchedulePreset: noop,
        onSetPriority: noop,
        onCopyBlockLink: noop,
        onConvertToDoc: noop,
        onDispatchAde: noop,
        onDelete: noop,
      },
      t,
    );
    const plainIds = plainEntries.map((entry) => entry.id);
    expect(plainIds).toContain("convert-todo");
    expect(plainIds).toContain("zoom-in");
    expect(plainIds).toContain("indent");
    expect(plainIds).toContain("outdent");
    expect(plainIds).toContain("copy-block-link");
    expect(plainIds).toContain("convert-doc");
    expect(plainIds).toContain("dispatch-ade");
    expect(plainIds).toContain("delete");
    expect(plainIds).not.toContain("schedule-sub");
    expect(plainIds).not.toContain("toggle-collapse");

    const todoEntries = buildDailyOutlineNodeContextMenuEntries(
      {
        node: todoNode,
        activeNodes: [plainNode, todoNode, todoChild],
        focusRootId: null,
        isReadOnly: false,
        onToggleComplete: noop,
        onConvertToTodo: noop,
        onOpenDetails: noop,
        onZoomIn: noop,
        onToggleCollapse: noop,
        onIndent: noop,
        onOutdent: noop,
        onSchedulePreset: noop,
        onSetPriority: noop,
        onCopyBlockLink: noop,
        onConvertToDoc: noop,
        onDispatchAde: noop,
        onDelete: noop,
      },
      t,
    );
    const todoIds = todoEntries.map((entry) => entry.id);
    expect(todoIds).toContain("toggle-complete");
    expect(todoIds).toContain("zoom-in");
    expect(todoIds).toContain("open-details");
    expect(todoIds).toContain("toggle-collapse");
    expect(todoIds).toContain("indent");
    expect(todoIds).toContain("outdent");
    expect(todoIds).toContain("schedule-sub");
    expect(todoIds).toContain("priority-sub");
    expect(todoIds).toContain("copy-block-link");
    expect(todoIds).toContain("convert-doc");
    expect(todoIds).toContain("dispatch-ade");
    expect(todoIds).toContain("delete");
    expect(todoEntries.find((entry) => entry.id === "indent")?.kind === "item" && todoEntries.find((entry) => entry.id === "indent")).toMatchObject({ disabled: false });
  });

  it("suppresses duplicate mobile date switcher dropdown in TopHeaderBar when Daily owns a ViewHeaderBar", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    const dailyTop = await renderWithApp(
      <TopHeaderBar
        hasViewHeader
        inspectorDoc={null}
        inspectorOpen={false}
        isSettingsRoute={false}
        onBackToWorkspace={() => undefined}
        onExpandSidebar={() => undefined}
        onOpenCommandPalette={() => undefined}
        onOpenMobileNav={() => undefined}
        onOpenQuickCapture={() => undefined}
        onToggleInspector={() => undefined}
        pathname="/daily/2026-12-11"
        realtimeState="connected"
        reconnectAttempt={0}
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: harness.container, client },
    );
    try {
      expect(
        harness.container.querySelector('[data-slot="mobile-view-switcher-trigger"]'),
      ).toBeNull();
    } finally {
      await dailyTop.unmount();
    }

    const inboxContainer = harness.document.createElement("div");
    harness.document.body.appendChild(inboxContainer);
    const inboxTop = await renderWithApp(
      <TopHeaderBar
        hasViewHeader
        inspectorDoc={null}
        inspectorOpen={false}
        isSettingsRoute={false}
        onBackToWorkspace={() => undefined}
        onExpandSidebar={() => undefined}
        onOpenCommandPalette={() => undefined}
        onOpenMobileNav={() => undefined}
        onOpenQuickCapture={() => undefined}
        onToggleInspector={() => undefined}
        pathname="/inbox"
        realtimeState="connected"
        reconnectAttempt={0}
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: inboxContainer, client },
    );
    try {
      expect(
        inboxContainer.querySelector('[data-slot="mobile-view-switcher-trigger"]'),
      ).not.toBeNull();
    } finally {
      await inboxTop.unmount();
    }
  });

  it("wraps non-kanban DailyOutlineView in DocumentCanvasFrame while keeping kanban full-width", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevScrollTo = globalThis.scrollTo;
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, value: () => {} });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = url.includes("/api/v1/daily/")
        ? { document: makeTestDoc({ kind: "outline", dailyDate: "2026-12-11" }), nodes: [] }
        : url.includes("/api/v1/workspaces/summary")
          ? { docCount: 1, taskCount: 0, inboxCount: 0 }
          : [];
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const mountDailyMode = async (view: "tasks" | "kanban") => {
      const rootRoute = createRootRoute({ component: () => <Outlet /> });
      const dailyRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () => <DailyOutlineView date="2026-12-11" embedded hideHeader urlState={{ view }} />,
      });
      const router = createRouter({
        routeTree: rootRoute.addChildren([dailyRoute]),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      });
      return renderWithApp(<RouterProvider router={router} />, {
        container: harness?.container,
        client,
      });
    };

    const tasksHandle = await mountDailyMode("tasks");
    try {
      const bodyContainer = harness.container.querySelector('[data-testid="daily-body-container"]');
      expect(bodyContainer).not.toBeNull();
      const canvas = bodyContainer?.querySelector('[data-slot="document-canvas"]');
      expect(canvas).not.toBeNull();
      expect(canvas?.getAttribute("data-has-margin-rail")).toBe("false");
    } finally {
      await tasksHandle.unmount();
    }

    const kanbanHandle = await mountDailyMode("kanban");
    try {
      const bodyContainer = harness.container.querySelector('[data-testid="daily-body-container"]');
      expect(bodyContainer).not.toBeNull();
      expect(bodyContainer?.className).toContain("max-w-none");
      expect(bodyContainer?.querySelector('[data-slot="document-canvas"]')).toBeNull();
    } finally {
      await kanbanHandle.unmount();
      if (prevScrollTo === undefined) {
        delete (globalThis as Record<string, unknown>)["scrollTo"];
      } else {
        Object.defineProperty(globalThis, "scrollTo", { configurable: true, value: prevScrollTo });
      }
    }
  });

  it("renders a single clean date in DailyHeaderBar h1 and uses full-contrast text-muted-foreground for empty states", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevScrollTo = globalThis.scrollTo;
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, value: () => {} });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = url.includes("/api/v1/daily/")
        ? { document: makeTestDoc({ kind: "outline", dailyDate: "2026-12-11" }), nodes: [] }
        : url.includes("/api/v1/workspaces/summary")
          ? { docCount: 1, taskCount: 0, inboxCount: 0 }
          : [];
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <DailyOutlineView date="2026-12-11" urlState={{ view: "tasks" }} />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dailyHeading = harness.container.querySelector('[data-testid="daily-header"] h1');
      expect(dailyHeading).not.toBeNull();
      expect(dailyHeading?.textContent?.trim()).toBe("Friday, Dec 11, 2026");

      const railState = {
        t: ((key: string) => key) as unknown as DailyWorkspaceState["t"],
        navigation: { openDocument: () => undefined, openInbox: () => undefined },
        focusRailOpen: true,
        allDocsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
        dailyQuery: { isPending: false, isError: false },
        allBindingsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
        spaces: [],
        createdTodayDocs: [],
        focusRailTasks: [],
        scheduleBuckets: { morning: [], afternoon: [], evening: [], today: [] },
        totalPlannedMinutes: 0,
        pendingAdeBindings: [],
        unreadAgentDocsCount: 0,
        serendipityPicks: [],
        serendipitySectionRef: { current: null },
        setSerendipitySeedOffset: () => undefined,
        quotingDocId: null,
        handleQuoteToToday: () => Promise.resolve(),
      } as unknown as DailyWorkspaceState;

      const railContainer = harness.document.createElement("div");
      harness.document.body.appendChild(railContainer);
      const railHandle = await renderWithApp(<DailyFocusRail state={railState} />, {
        container: railContainer,
        client,
      });
      try {
        const focusRail = railContainer.querySelector('[data-testid="daily-focus-rail"]');
        expect(focusRail).not.toBeNull();
        expect(focusRail?.innerHTML).not.toContain("text-muted-foreground/80");
        expect(focusRail?.innerHTML).toContain("text-muted-foreground");
      } finally {
        await railHandle.unmount();
      }
    } finally {
      await handle.unmount();
      if (prevScrollTo === undefined) {
        delete (globalThis as Record<string, unknown>)["scrollTo"];
      } else {
        Object.defineProperty(globalThis, "scrollTo", { configurable: true, value: prevScrollTo });
      }
    }
  });
});
