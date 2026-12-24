import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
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
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestNode,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { getAdeStatusLabel } from "../agents/ade-status-labels.ts";
import { useThreadBindingControlMutations } from "../agents/useThreadBindingControlMutations.ts";
import { TopHeaderBar } from "../../components/TopHeaderBar.tsx";
import { DailyNodeContextMenu } from "./DailyNodeContextMenu.tsx";
import { DailyOutlineView } from "./DailyOutlineView.tsx";
import { DailyFocusRail } from "./DailyFocusRail.tsx";
import { DailyFocusTasksList } from "./DailyFocusTasksList.tsx";
import { DailyFocusTasksSection } from "./DailyFocusTasksSection.tsx";
import { DailyHeaderBar } from "./DailyHeaderBar.tsx";
import { DailyTodayFocusStrip } from "./DailyTodayFocusStrip.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";
import { resolveDailyQuickTaskInput } from "./daily-task-intent.ts";
import { resolveProjectQuickTaskInput } from "../projects/project-task-intent.ts";
import { buildDailyOutlineNodeContextMenuEntries } from "./daily-node-context-menu-entries.tsx";
import { omitLeadingGhostEmptyRootNodes } from "./daily-outline-helpers.ts";
import {
  clearRouteContextSnapshots,
  recordRouteContextSnapshot,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { buildVisibleScheduleGroups, flattenScheduleEntries, indexSpacesById } from "./selectors.ts";

describe("ade-status-labels & daily V2 selectors", () => {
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

  it("slices visible schedule groups to 10 first-class TaskRecord entries deterministically and indexes spaces", () => {
    const makeEntry = (idx: number) => ({
      task: makeTestTask({ id: asTaskId(`tsk_${idx}`), title: `Task ${idx}` }),
      bindings: [],
    });
    const groups = buildVisibleScheduleGroups(
      {
        morning: [1, 2, 3, 4].map(makeEntry),
        afternoon: [5, 6, 7, 8].map(makeEntry),
        evening: [9, 10, 11, 12].map(makeEntry),
        unslotted: [13].map(makeEntry),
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
        unslotted: [1, 2, 3].map(makeEntry),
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
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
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

  it("builds pure outline block context menu entries differentiated between plain nodes and checklist nodes", () => {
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
    expect(plainIds).toContain("copy-block-link");
    expect(plainIds).toContain("convert-doc");
    expect(plainIds).toContain("dispatch-ade");
    expect(plainIds).toContain("delete");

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
        onCopyBlockLink: noop,
        onConvertToDoc: noop,
        onDispatchAde: noop,
        onDelete: noop,
      },
      t,
    );
    const todoIds = todoEntries.map((entry) => entry.id);
    expect(todoIds).toContain("toggle-complete");
    expect(todoIds).toContain("open-details");
    expect(todoIds).toContain("toggle-collapse");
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
  });

  it("maps Daily outline/document views onto the ProseMirrorOutlineEditor viewMode preset inside one canvas", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = url.includes("/api/v1/documents/daily/")
        ? { document: makeTestDoc({ kind: "outline", dailyDate: "2026-12-11" }), nodes: [], created: false }
        : url.includes("/api/v1/workspaces/summary")
          ? { docCount: 1, taskCount: 0, inboxCount: 0 }
          : url.includes("/api/v1/tasks")
            ? { tasks: [], total: 0, hasMore: false }
            : [];
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const mountDailyMode = async (view: "outline" | "document" | "tasks") => {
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

    try {
      for (const [view, expectedMode] of [
        ["outline", "outline"],
        ["document", "document"],
        ["tasks", null],
      ] as const) {
        const handle = await mountDailyMode(view);
        try {
          // The Daily query resolves asynchronously: flush bounded microtask/macrotask turns
          // until the skeleton is replaced by the real canvas (never an unbounded sleep).
          for (let attempt = 0; attempt < 20 && harness.container.querySelector('[data-slot="outline-tree-skeleton"], [data-slot="tasks-list-skeleton"]'); attempt += 1) {
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1)); });
          }
          const bodyContainer = harness.container.querySelector('[data-testid="daily-body-container"]');
          expect(bodyContainer).not.toBeNull();
          expect(bodyContainer?.querySelector('[data-slot="document-canvas"]')).not.toBeNull();
          const editor = harness.container.querySelector("[data-outline-view-mode]");
          if (expectedMode === null) {
            expect(editor).toBeNull();
            expect(harness.container.querySelector('[data-testid="daily-tasks-quick-add"]')).not.toBeNull();
          } else {
            expect(editor?.getAttribute("data-outline-view-mode")).toBe(expectedMode);
          }
        } finally {
          await handle.unmount();
        }
      }
    } finally {
      if (prevScrollToDescriptor) {
        Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>)["scrollTo"];
      }
    }
  });

  it("renders DailyFocusRail with V2 scheduleBuckets and full-contrast empty states", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();

    const railState = {
      t: ((key: string) => key) as unknown as DailyWorkspaceState["t"],
      navigation: { openDocument: () => undefined, openInbox: () => undefined, openProject: () => undefined, openTasks: () => undefined },
      focusRailOpen: true,
      allDocsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
      dailyQuery: { isPending: false, isError: false },
      allBindingsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
      spaces: [],
      createdTodayDocs: [],
      yesterdayRolloverTasks: [],
      focusRailTasks: [],
      scheduleBuckets: { morning: [], afternoon: [], evening: [], unslotted: [] },
      totalPlannedMinutes: 0,
      pendingAdeBindings: [],
      unreadAgentDocsCount: 0,
      serendipityPicks: [],
      quotingDocId: null,
      handleQuoteToToday: () => Promise.resolve(),
    } as unknown as DailyWorkspaceState;

    const railHandle = await renderWithApp(<DailyFocusRail state={railState} />, {
      container: harness.container,
      client,
    });
    try {
      const focusRail = harness.container.querySelector('[data-testid="daily-focus-rail"]');
      expect(focusRail).not.toBeNull();
      expect(focusRail?.innerHTML).toContain("text-muted-foreground");
    } finally {
      await railHandle.unmount();
    }
  });
  it("switches Daily outline/document/tasks from the pressed-aware segmented header and hides the retired kanban mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const picks: string[] = [];
    const makeHeaderState = (viewMode: "outline" | "document" | "tasks") =>
      ({
        t: ((key: string) => key) as unknown as DailyWorkspaceState["t"],
        locale: "en-US",
        activeDate: "2026-12-11",
        todayStr: "2026-12-11",
        relBadge: "",
        isToday: true,
        viewMode,
        setViewMode: (next: string) => picks.push(next),
        goDate: () => undefined,
        datePickerOpen: false,
        setDatePickerOpen: () => undefined,
        dateDraft: "2026-12-11",
        setDateDraft: () => undefined,
        summaryQuery: { data: undefined },
        dailyDoc: null,
        activeNodes: [],
        reviewedAt: null,
        toggleReviewedMutation: { mutate: () => undefined, isPending: false },
        focusRailOpen: false,
        setFocusRailOpen: () => undefined,
      }) as unknown as DailyWorkspaceState;

    const headerHandle = await renderWithApp(<DailyHeaderBar state={makeHeaderState("document")} />, {
      container: harness.container,
      client: createTestInkadeClient(),
    });
    try {
      const items = Array.from(
        harness.container.querySelectorAll('[data-slot="segmented-control-item"]'),
      );
      expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
        "daily.viewModeOutline",
        "daily.viewModeDocument",
        "daily.viewModeTasks",
      ]);
      const pressedItem = items.find((item) => item.getAttribute("aria-pressed") === "true");
      expect(pressedItem?.getAttribute("aria-label")).toBe("daily.viewModeDocument");
      expect(harness.container.textContent).not.toContain("daily.viewModeKanban");

      const tasksItem = items.find((item) => item.getAttribute("aria-label") === "daily.viewModeTasks");
      await act(async () => {
        (tasksItem as HTMLButtonElement | undefined)?.click();
        await Promise.resolve();
      });
      expect(picks).toEqual(["tasks"]);

      // Wave 1 landed the scheduled-Briefings entry in Daily's ⋯ menu: it must survive the
      // view-mode cleanup instead of being swallowed by the retired Display popover.
      const menuTrigger = harness.container.querySelector('button[aria-label="daily.moreActionsAria"]');
      expect(menuTrigger).not.toBeNull();
      await act(async () => {
        const trigger = menuTrigger as HTMLElement;
        trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        trigger.click();
        await Promise.resolve();
      });
      const menuText = harness.window.document.body.textContent ?? "";
      expect(menuText).toContain("briefings.dailyMenuAction");
      expect(menuText).toContain("daily.focusRailToggleAria");
      // The retired always-on Agent console and the continuous stream toggle must not come back.
      expect(menuText).not.toContain("daily.composeAdeAction");
      expect(menuText).not.toContain("daily.streamModeContinuous");
    } finally {
      await headerHandle.unmount();
    }
  });

  it("flattens schedule buckets deterministically and keeps Today's Focus to five rows until expanded", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const entry = (idx: number, slot: "morning" | "afternoon" | "evening" | null) => ({
      task: makeTestTask({
        id: asTaskId(`tsk_focus_${idx}`),
        title: `Focus ${idx}`,
        scheduledSlot: slot,
        durationMin: idx % 2 === 0 ? 30 : null,
      }),
      bindings: [],
    });
    const buckets = {
      morning: [entry(1, "morning"), entry(2, "morning")],
      afternoon: [entry(3, "afternoon")],
      evening: [entry(4, "evening")],
      unslotted: [entry(5, null), entry(6, null), entry(7, null)],
    };

    expect(flattenScheduleEntries(buckets, true).map((item) => String(item.task.id))).toEqual([
      "tsk_focus_1",
      "tsk_focus_2",
      "tsk_focus_3",
      "tsk_focus_4",
      "tsk_focus_5",
      "tsk_focus_6",
      "tsk_focus_7",
    ]);
    expect(flattenScheduleEntries(buckets, false).map((item) => String(item.task.id))).toEqual([
      "tsk_focus_5",
      "tsk_focus_6",
      "tsk_focus_7",
    ]);

    const stripState = {
      t: ((key: string) => key) as unknown as DailyWorkspaceState["t"],
      navigation: { openProject: () => undefined, openTasks: () => undefined },
      isReadOnly: false,
      scheduleBuckets: buckets,
      toggleFocusTaskMutation: { mutate: () => undefined },
    } as unknown as DailyWorkspaceState;

    const stripHandle = await renderWithApp(<DailyTodayFocusStrip state={stripState} />, {
      container: harness.container,
      client: createTestInkadeClient(),
    });
    try {
      const strip = harness.container.querySelector('[data-testid="daily-today-focus"]');
      expect(strip).not.toBeNull();
      expect(strip?.className).toContain("border-b border-[var(--inkade-divider)]");
      expect(strip?.className).toContain("pb-3");
      expect(strip?.className).not.toContain("border-border/45");
      expect(strip?.className).not.toContain("rounded-lg border border-border/70 bg-muted/25");
      expect(strip?.className.split("border-b").length).toBe(2);
      const firstLi = strip?.querySelector("li");
      expect(firstLi?.className).toContain("items-center");
      expect(firstLi?.className).not.toContain("items-start");
      // Checkbox is a direct child: no non-flex mt-0.5 wrapper can create a 24px line box.
      const directDivs = Array.from(firstLi?.children ?? []).filter((el) => el.tagName === "DIV");
      expect(directDivs.some((el) => el.className.includes("mt-0.5"))).toBe(false);
      expect(firstLi?.querySelector('[role="checkbox"]')?.parentElement).toBe(firstLi);
      const textButton = Array.from(firstLi?.querySelectorAll("button") ?? []).find(
        (el) => el.getAttribute("role") !== "checkbox",
      );
      expect(textButton?.className).toContain("items-center");
      expect(textButton?.className).not.toContain("items-start");
      expect(strip?.querySelectorAll("li")).toHaveLength(5);
      const expandBtn = Array.from(harness.container.querySelectorAll("button")).find(
        (btn) => btn.textContent === "daily.todayFocusShowAll",
      );
      expect(expandBtn).not.toBeUndefined();
      await act(async () => {
        (expandBtn as HTMLElement | undefined)?.click();
        await Promise.resolve();
      });
      expect(harness.container.querySelectorAll('[data-testid="daily-today-focus"] li')).toHaveLength(7);
    } finally {
      await stripHandle.unmount();
    }
  });

  it("opens target task by stable taskId from all 3 Daily task surfaces while separating checkbox and project chip actions", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const project = makeTestProject({ id: asProjectId("prj_alpha"), name: "Alpha" });
    const taskA = makeTestTask({
      id: asTaskId("tsk_dup_a"),
      projectId: project.id,
      title: "Duplicate Name",
      scheduledDate: "2026-12-11",
    });
    const openedTaskIds: string[] = [];
    const openedProjectIds: string[] = [];
    const toggledIds: string[] = [];

    const sharedState = {
      t: ((key: string) => key) as unknown as DailyWorkspaceState["t"],
      navigation: {
        openProject: (projectId: string) => openedProjectIds.push(projectId),
        openTasks: (opts?: { readonly taskId?: string }) => {
          if (opts?.taskId) openedTaskIds.push(opts.taskId);
        },
      },
      isReadOnly: false,
      activeDate: "2026-12-11",
      todayStr: "2026-12-11",
      readerMeasure: "standard",
      dailyQuery: { isPending: false },
      focusTasks: [taskA],
      focusRailTasks: [{ task: taskA, bindings: [] }],
      bindingsByTaskId: new Map(),
      projectsById: new Map([[project.id, project]]),
      scheduleBuckets: {
        morning: [],
        afternoon: [],
        evening: [],
        unslotted: [{ task: taskA, bindings: [] }],
      },
      totalPlannedMinutes: 0,
      schedulePopoverTaskId: null,
      setSchedulePopoverTaskId: () => undefined,
      openDispatch: () => undefined,
      toggleFocusTaskMutation: {
        mutate: ({ task }: { readonly task: { readonly id: string } }) => toggledIds.push(task.id),
      },
      updateTaskScheduleMutation: { mutate: () => undefined, isPending: false, variables: undefined },
      quickCreateDailyTaskMutation: { mutateAsync: () => Promise.resolve(null), isPending: false },
    } as unknown as DailyWorkspaceState;

    const handle = await renderWithApp(
      <>
        <DailyTodayFocusStrip state={sharedState} />
        <DailyFocusTasksList state={sharedState} />
        <DailyFocusTasksSection state={sharedState} />
      </>,
      { container: harness.container, client: createTestInkadeClient() },
    );

    try {
      const stripBtn = harness.container.querySelector<HTMLButtonElement>(
        `[data-testid="daily-focus-strip-task-${taskA.id}"]`,
      )!;
      const listTitleBtn = harness.container.querySelector<HTMLButtonElement>(
        `[data-testid="daily-focus-task-title-${taskA.id}"]`,
      )!;
      const railBtn = harness.container.querySelector<HTMLButtonElement>(
        `[data-testid="daily-focus-rail-task-${taskA.id}"]`,
      )!;
      const projectChipBtn = harness.container.querySelector<HTMLButtonElement>(
        `[data-testid="daily-focus-task-project-${taskA.id}"]`,
      )!;
      const stripCheckbox = harness.container.querySelector<HTMLElement>(
        '[data-testid="daily-today-focus"] [role="checkbox"]',
      )!;
      const scheduleBtn = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="daily.schedulePickAria"]',
      );
      expect(scheduleBtn?.className).toContain("absolute");
      expect(scheduleBtn?.className).toContain("opacity-0");
      expect(scheduleBtn?.className).toContain("pointer-events-none");
      expect(scheduleBtn?.className).toContain("group-hover:opacity-100");

      act(() => {
        stripBtn.click();
        listTitleBtn.click();
        railBtn.click();
      });
      expect(openedTaskIds).toEqual([taskA.id, taskA.id, taskA.id]);
      expect(openedProjectIds).toEqual([]);

      // Checkbox toggles completion only; never navigates
      act(() => {
        stripCheckbox.click();
      });
      expect(toggledIds).toEqual([taskA.id]);
      expect(openedProjectIds).toEqual([]);

      // Project chip navigates to project only
      act(() => {
        projectChipBtn.click();
      });
      expect(openedProjectIds).toEqual([project.id]);
    } finally {
      await handle.unmount();
    }
  });

  it("renders persistent mobile All Tasks entry on zero-task Daily page when DailyTodayFocusStrip returns null", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = url.includes("/api/v1/documents/daily/")
        ? { document: makeTestDoc({ kind: "outline", dailyDate: "2026-12-11" }), nodes: [], created: false }
        : url.includes("/api/v1/tasks")
          ? { tasks: [], total: 0, hasMore: false }
          : url.includes("/api/v1/projects")
            ? { projects: [] }
            : url.includes("/api/v1/workflow-states")
              ? { states: [] }
              : [];
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const visitedPaths: string[] = [];
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily",
      component: () => <DailyOutlineView date="2026-12-11" embedded hideHeader />,
    });
    const tasksRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/tasks",
      component: () => {
        visitedPaths.push("/tasks");
        return <div data-testid="reached-all-tasks">Tasks</div>;
      },
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute, tasksRoute]),
      history: createMemoryHistory({ initialEntries: ["/daily"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      for (
        let i = 0;
        i < 20 && !harness.container.querySelector('[data-testid="daily-mobile-all-tasks-entry"]');
        i += 1
      ) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
        });
      }
      // 0 tasks today -> DailyTodayFocusStrip returns null, yet mobile All Tasks entry is visible
      expect(harness.container.querySelector('[data-testid="daily-today-focus"]')).toBeNull();
      const allTasksEntry = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="daily-mobile-all-tasks-entry"]',
      );
      expect(allTasksEntry).not.toBeNull();

      await act(async () => {
        allTasksEntry!.click();
        await Promise.resolve();
      });
      for (
        let i = 0;
        i < 20 && !harness.container.querySelector('[data-testid="reached-all-tasks"]');
        i += 1
      ) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
        });
      }
      expect(visitedPaths).toContain("/tasks");
    } finally {
      await handle.unmount();
      if (prevScrollToDescriptor) {
        Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>)["scrollTo"];
      }
    }
  });

  it("includes browser timezone on daily and project quick-add task intents and locks focus section writes in read-only mode", async () => {
    const expectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const dailyPayload = resolveDailyQuickTaskInput({
      rawText: "Write release notes",
      activeDate: "2026-12-11",
      spaceId: asSpaceId("spc_daily"),
    });
    expect(dailyPayload.timezone).toBe(expectedTz);

    const projectPayload = resolveProjectQuickTaskInput({
      rawText: "Audit sync queue",
      referenceDate: "2026-12-11",
      spaceId: asSpaceId("spc_proj"),
      projectId: asProjectId("prj_1"),
    });
    expect(projectPayload.timezone).toBe(expectedTz);

    const harness = installWebDomHarness({ locale: "en-US" });
    let handle: Awaited<ReturnType<typeof renderWithApp>> | null = null;
    try {
      const task = makeTestTask({
        id: asTaskId("tsk_ro"),
        title: "Readonly focus task",
        scheduledDate: "2026-12-11",
      });
      const focusState = {
        t: ((key: string) => key) as unknown as DailyWorkspaceState["t"],
        isReadOnly: true,
        dailyQuery: { isPending: false },
        focusRailTasks: [{ task, bindings: [] }],
        scheduleBuckets: {
          morning: [],
          afternoon: [],
          evening: [],
          unslotted: [{ task, bindings: [] }],
        },
        totalPlannedMinutes: 0,
        navigation: { openTasks: () => undefined, openProject: () => undefined },
        toggleFocusTaskMutation: { mutate: () => undefined },
      } as unknown as DailyWorkspaceState;
      handle = await renderWithApp(<DailyFocusTasksSection state={focusState} />, {
        container: harness.container,
      });
      const checkbox = harness.container.querySelector<HTMLButtonElement>('[role="checkbox"]');
      expect(checkbox).not.toBeNull();
      expect(
        Boolean(checkbox?.disabled) ||
          checkbox?.hasAttribute("data-disabled") ||
          checkbox?.getAttribute("aria-disabled") === "true",
      ).toBe(true);
    } finally {
      await handle?.unmount();
      harness.cleanup();
    }
  });

  it("restricts DailyNodeContextMenu task entries strictly to viewMode=tasks and disables focusRootId fallback (M4-P1-6)", async () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    let handle: Awaited<ReturnType<typeof renderWithApp>> | null = null;
    try {
      const docId = asDocumentId("doc_daily_ctx_mode");
      const node = makeTestNode({
        id: asOutlineNodeId("nod_doc_row_1"),
        documentId: docId,
        orderKey: "a0",
        contentMarkdown: "Outline row",
        contentText: "Outline row",
        checked: false,
      });
      const focusRoot = makeTestNode({
        id: asOutlineNodeId("nod_focus_root"),
        documentId: docId,
        orderKey: "a1",
        contentMarkdown: "Focus root",
        contentText: "Focus root",
        checked: false,
      });
      const makeState = (viewMode: "outline" | "document" | "tasks") =>
        ({
          dailyDoc: makeTestDoc({ id: docId, kind: "outline", title: "2026-12-11" }),
          activeDate: "2026-12-11",
          viewMode,
          isReadOnly: false,
          focusRootId: focusRoot.id,
          nodes: [node, focusRoot],
          activeNodes: [node, focusRoot],
          setFocusRootId: () => undefined,
          setViewMode: () => undefined,
          openDispatch: () => undefined,
          promoteOutlineNode: () => Promise.resolve(),
          updateNodeMutation: { mutate: () => undefined },
          deleteNodeMutation: { mutate: () => undefined },
        }) as unknown as DailyWorkspaceState;

      const editorRef = { current: null };
      handle = await renderWithApp(
        <DailyNodeContextMenu
          editorRef={editorRef}
          onCopyBlockLink={() => undefined}
          state={makeState("document")}
        >
          <div>
            <div data-node-id={node.id}>Row target</div>
            <div data-testid="daily-empty-space">Empty canvas</div>
          </div>
        </DailyNodeContextMenu>,
        { container: harness.container },
      );

      // Right-clicking outside [data-node-id] must not fall back to focusRootId
      act(() => {
        harness.container
          .querySelector('[data-testid="daily-empty-space"]')!
          .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      });
      expect(harness.document.body.querySelector('[role="menu"]')).toBeNull();

      // Right-clicking a node in document mode opens outline node actions (not task menu)
      act(() => {
        harness.container
          .querySelector(`[data-node-id="${node.id}"]`)!
          .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      });
      const docMenuText = harness.document.body.textContent ?? "";
      expect(docMenuText).toContain("Zoom into node");
      expect(docMenuText).not.toContain("Open task details");

      // Switching to tasks mode opens task context menu on [data-node-id]
      await handle.unmount();
      handle = await renderWithApp(
        <DailyNodeContextMenu
          editorRef={editorRef}
          onCopyBlockLink={() => undefined}
          state={makeState("tasks")}
        >
          <div>
            <div data-node-id={node.id}>Task row target</div>
          </div>
        </DailyNodeContextMenu>,
        { container: harness.container },
      );
      act(() => {
        harness.container
          .querySelector(`[data-node-id="${node.id}"]`)!
          .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      });
      const taskMenuText = harness.document.body.textContent ?? "";
      expect(taskMenuText).toContain("Open details");
      expect(taskMenuText).not.toContain("Zoom into node");
    } finally {
      await handle?.unmount();
      harness.cleanup();
    }
  });

  it("adds accessible aria-labels in DailyFocusTasksList and humanizes DailyOutlineView errors + tasks skeleton", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    const task = makeTestTask({ id: asTaskId("tsk_aria_1"), title: "Check Aria", scheduledDate: "2026-12-11" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/documents/daily/")) {
        return Promise.reject(new Error("signal timed out"));
      }
      return Promise.resolve(new Response(JSON.stringify({ tasks: [], projects: [], states: [] }), { status: 200 }));
    });

    const listHandle = await renderWithApp(
      <DailyFocusTasksList
        state={{
          t: (key: string) => key,
          readerMeasure: "comfortable",
          isReadOnly: false,
          activeDate: "2026-12-11",
          todayStr: "2026-12-11",
          focusTasks: [task],
          bindingsByTaskId: new Map(),
          projectsById: new Map(),
          navigation: { openTasks: () => undefined, openProject: () => undefined },
          openDispatch: () => undefined,
          openTaskDetail: () => undefined,
          toggleFocusTaskMutation: { mutate: () => undefined },
          updateTaskScheduleMutation: { isPending: false, variables: undefined, mutate: () => undefined },
          quickCreateDailyTaskMutation: { isPending: false, mutateAsync: () => Promise.resolve() },
        } as unknown as DailyWorkspaceState}
      />,
      { container: harness.container, client },
    );

    try {
      const row = harness.container.querySelector(`[data-testid="daily-focus-task-${task.id}"]`)!;
      expect(row.querySelector('[role="checkbox"]')?.getAttribute("aria-label")).toBe("daily.completeTaskAria");
      expect(row.querySelector('button[aria-label="daily.dispatchAde"]')).not.toBeNull();
    } finally {
      await listHandle.unmount();
    }

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily",
      component: () => <DailyOutlineView date="2026-12-11" embedded hideHeader />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute]),
      history: createMemoryHistory({ initialEntries: ["/daily?view=tasks"] }),
    });
    const viewHandle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient: createTestQueryClient(),
    });
    try {
      const errCard = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="daily-load-error-card"]'),
        { label: "humanized daily error card" },
      );
      const details = errCard.querySelector('[data-testid="daily-load-error-details"]');
      expect(details?.textContent).toContain("signal timed out");
      const visibleHeadlineText = (errCard.textContent ?? "").replace(details?.textContent ?? "", "");
      expect(visibleHeadlineText).not.toContain("signal timed out");
    } finally {
      await viewHandle.unmount();
      if (prevScrollToDescriptor) Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
      else Reflect.deleteProperty(globalThis, "scrollTo");
    }
  });

  it("preserves ?view= across openDaily date hops, restores focusRootId + scrollTop snapshot, and wires onJumpToContext on TaskDetailDrawer", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/daily/2026-12-11?view=document", locale: "en-US" });
    const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    clearRouteContextSnapshots();

    const space = makeTestSpace({ id: asSpaceId("spc_daily_w2"), name: "Daily Space" });
    const project = makeTestProject({
      id: asProjectId("prj_daily_w2"),
      spaceId: space.id,
      name: "Daily Linked Project",
      keyPrefix: "DLY",
    });
    const focusRoot = makeTestNode({
      id: asOutlineNodeId("nod_daily_focus_w2"),
      parentNodeId: null,
      contentMarkdown: "Zoomed Branch Root",
      orderKey: "a0",
    });
    const childNode = makeTestNode({
      id: asOutlineNodeId("nod_daily_child_w2"),
      parentNodeId: focusRoot.id,
      contentMarkdown: "Zoomed Branch Child",
      orderKey: "a1",
    });
    const dailyTask = makeTestTask({
      id: asTaskId("tsk_daily_w2"),
      spaceId: space.id,
      projectId: project.id,
      title: "Linked daily task",
      scheduledDate: "2026-12-11",
    });
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_w2"),
      spaceId: space.id,
      kind: "outline",
      dailyDate: "2026-12-11",
    });

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      let payload: unknown = [];
      if (url.includes("/whoami")) {
        payload = {
          principalId: "usr_daily_w2",
          workspaceId: "ws_default",
          scope: { permission: "admin", spaceIds: "*" },
        };
      } else if (url.includes("/api/v1/documents/daily/")) {
        payload = { document: dailyDoc, nodes: [focusRoot, childNode], created: false };
      } else if (url.includes("/api/v1/spaces")) payload = { spaces: [space] };
      else if (url.includes("/api/v1/projects")) payload = { projects: [project] };
      else if (url.includes("/api/v1/tasks/")) payload = { task: dailyTask };
      else if (url.includes("/api/v1/tasks")) payload = { tasks: [dailyTask], total: 1, hasMore: false };
      else if (url.includes("/api/v1/workspaces/summary")) payload = { docCount: 1, taskCount: 1, inboxCount: 0 };
      else if (url.includes("/thread-bindings")) payload = { bindings: [] };
      return Promise.resolve(
        new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    recordRouteContextSnapshot("/daily/2026-12-11?view=document", {
      kind: "doc",
      scrollTop: 145,
      focusRootId: focusRoot.id,
    });

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const dailyIndex = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily",
      component: () => <DailyOutlineView date="2026-12-11" urlState={{ view: "document" }} />,
    });
    const dailyDateRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily/$date",
      component: () => {
        const { date } = dailyDateRoute.useParams();
        return <DailyOutlineView date={date} urlState={{ view: "document" }} />;
      },
    });
    const projectDetailRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects/$projectId",
      component: () => <div data-testid="jumped-project-route" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyIndex, dailyDateRoute, projectDetailRoute]),
      history: createMemoryHistory({ initialEntries: ["/daily/2026-12-11?view=document"] }),
    });
    const queryClient = createTestQueryClient();
    const viewHandle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // Snapshot restores scrollTop and zoomed focusRootId on DailyMainCanvas.
      await waitForCondition(
        () =>
          Array.from(harness!.container.querySelectorAll("div")).some((div) => div.scrollTop === 145)
            ? true
            : null,
        { label: "daily canvas scrollTop restored from snapshot" },
      );

      // Clicking Previous day in ?view=document preserves ?view=document across openDaily date hops.
      const prevDayBtn = await waitForCondition(
        () =>
          harness!.container.querySelector<HTMLButtonElement>(
            'button[aria-label="Previous day"], button[aria-label="daily.prevDay"]',
          ),
        { label: "daily prevDay button" },
      );
      act(() => {
        prevDayBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(
        () => router.state.location.pathname === "/daily/2026-12-10",
        { label: "navigated to previous day" },
      );
      expect((router.state.location.search as { readonly view?: string }).view).toBe("document");

      // Switching to Tasks mode on 2026-12-11 and clicking a task opens TaskDetailDrawer with onJumpToContext wired to project.
      await viewHandle.unmount();
      const tasksRoot = createRootRoute({ component: () => <Outlet /> });
      const tasksDailyRoute = createRoute({
        getParentRoute: () => tasksRoot,
        path: "/daily/$date",
        component: () => <DailyOutlineView date="2026-12-11" urlState={{ view: "tasks" }} />,
      });
      const tasksProjectRoute = createRoute({
        getParentRoute: () => tasksRoot,
        path: "/projects/$projectId",
        component: () => <div data-testid="jumped-project-route" />,
      });
      const tasksRouter = createRouter({
        routeTree: tasksRoot.addChildren([tasksDailyRoute, tasksProjectRoute]),
        history: createMemoryHistory({ initialEntries: ["/daily/2026-12-11"] }),
      });
      const tasksHandle = await renderWithApp(<RouterProvider router={tasksRouter} />, {
        container: harness.container,
        client,
        queryClient,
      });
      try {
        const focusTaskTitle = await waitForCondition(
          () =>
            harness!.container.querySelector<HTMLElement>(
              `[data-testid="daily-focus-task-title-${dailyTask.id}"]`,
            ),
          { label: "Daily focus task title rendered" },
        );
        act(() => {
          focusTaskTitle.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        });

        const jumpBtn = await waitForCondition(
          () =>
            harness!.document.body.querySelector<HTMLButtonElement>(
              `button[title="${project.name}"]`,
            ),
          { label: "Daily TaskDetailDrawer project context jump button" },
        );
        act(() => {
          jumpBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        });
        await waitForCondition(
          () => tasksRouter.state.location.pathname === `/projects/${project.id}`,
          { label: "onJumpToContext navigated from Daily TaskDetailDrawer to project" },
        );
      } finally {
        await tasksHandle.unmount();
      }
    } finally {
      clearRouteContextSnapshots();
      await queryClient.cancelQueries();
      if (prevScrollToDescriptor) Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
      else Reflect.deleteProperty(globalThis, "scrollTo");
    }
  });

  it("loads outline_node bindings in DailyWorkspace and filters to current day's nodes (F-P2-01)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    const space = makeTestSpace({ id: asSpaceId("spc_daily_bnd"), name: "Daily" });
    const node = makeTestNode({
      id: asOutlineNodeId("nod_daily_bnd_1"),
      documentId: asDocumentId("doc_daily_bnd_1"),
      contentMarkdown: "Investigate Daily Binding",
    });
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_bnd_1"),
      spaceId: space.id,
      kind: "outline",
      dailyDate: "2026-12-12",
    });
    const bindingQueries: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      let payload: unknown = [];
      if (url.includes("/whoami")) {
        payload = { principalId: "usr_daily_bnd", workspaceId: "ws_default", scope: { permission: "admin", spaceIds: "*" } };
      } else if (url.includes("/api/v1/documents/daily/")) {
        payload = { document: dailyDoc, nodes: [node], created: false };
      } else if (url.includes("/api/v1/spaces")) payload = { spaces: [space] };
      else if (url.includes("/api/v1/projects")) payload = { projects: [] };
      else if (url.includes("/api/v1/tasks")) payload = { tasks: [], total: 0, hasMore: false };
      else if (url.includes("/api/v1/workspaces/summary")) payload = { docCount: 1, taskCount: 0, inboxCount: 0 };
      else if (url.includes("/api/v1/templates")) payload = { templates: [] };
      else if (url.includes("/api/v1/workflow-states")) payload = { states: [] };
      else if (url.includes("/api/v1/briefings/runs")) payload = { runs: [] };
      else if (url.includes("/thread-bindings")) {
        bindingQueries.push(url);
        if (url.includes("targetType=outline_node")) {
          payload = {
            bindings: [
              {
                id: "thr_daily_node_match",
                workspaceId: "ws_default",
                target: { entityType: "outline_node", entityId: node.id },
                adeKind: "codex",
                externalThreadId: "ext_daily_node_match",
                title: "Daily Node Chip",
                status: "running",
                workspacePath: null,
                deepLinkUrl: null,
                anchor: null,
                lastSummary: null,
                lastSyncedAt: WEB_TEST_ISO,
                unreadResult: false,
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
              },
              {
                id: "thr_daily_node_other",
                workspaceId: "ws_default",
                target: { entityType: "outline_node", entityId: "nod_other_doc" },
                adeKind: "claude_code",
                externalThreadId: "ext_daily_node_other",
                title: "Foreign Node Chip",
                status: "waiting_input",
                workspacePath: null,
                deepLinkUrl: null,
                anchor: null,
                lastSummary: null,
                lastSyncedAt: WEB_TEST_ISO,
                unreadResult: false,
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
              },
            ],
          };
        } else {
          payload = { bindings: [] };
        }
      }
      return Promise.resolve(
        new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily/$date",
      component: () => <DailyOutlineView date="2026-12-12" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute]),
      history: createMemoryHistory({ initialEntries: ["/daily/2026-12-12"] }),
    });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      const chips = await waitForCondition(
        () => {
          const found = harness!.container.querySelectorAll<HTMLElement>('[data-slot="ade-thread-chip"]');
          return found.length > 0 ? found : null;
        },
        { label: "daily outline node binding chip rendered" },
      );
      expect(bindingQueries.some((u) => u.includes("targetType=document"))).toBe(true);
      expect(bindingQueries.some((u) => u.includes("targetType=outline_node"))).toBe(true);
      expect(chips.length).toBe(1);
      expect(chips[0]?.getAttribute("data-ade-kind")).toBe("codex");
      expect(harness.container.querySelector('[data-ade-kind="claude_code"]')).toBeNull();
    } finally {
      await handle.unmount();
      await queryClient.cancelQueries();
      if (prevScrollToDescriptor) Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
      else Reflect.deleteProperty(globalThis, "scrollTo");
    }
  });
});
