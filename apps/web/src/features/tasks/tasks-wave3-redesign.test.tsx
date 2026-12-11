import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { initInkadeI18n, t as translate } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { usePreferencesStore } from "../shell/preferences-store.ts";
import { TaskItemCard } from "./TaskItemCard.tsx";
import { TaskSchedulePopover } from "./TaskSchedulePopover.tsx";
import { TasksAgendaView, useAgendaCalendarHeight } from "./TasksAgendaView.tsx";
import { TasksView } from "./TasksView.tsx";
import { resolveTaskCardShellClass } from "./task-card-derivations.ts";
import {
  buildTasksBoardColumns,
  computeBoardDropSchedulePatch,
} from "./tasks-board-helpers.ts";

function makeTask(params: {
  readonly id: string;
  readonly title: string;
  readonly priority?: "p1" | "p2" | "p3" | "p4" | null;
  readonly checked?: boolean;
  readonly scheduledDate?: string | null;
  readonly dueDate?: string | null;
  readonly durationMin?: number | null;
}): WorkspaceTaskItem {
  const node = makeTestNode({
    id: asOutlineNodeId(params.id),
    documentId: asDocumentId("doc_wave3_tasks"),
    contentMarkdown: params.title,
    contentText: params.title,
    checked: params.checked ?? false,
    priority: params.priority ?? null,
    scheduledDate: params.scheduledDate === undefined ? "2026-12-11" : params.scheduledDate,
    ...(params.dueDate !== undefined ? { dueDate: params.dueDate } : {}),
    ...(params.durationMin !== undefined ? { durationMin: params.durationMin } : {}),
  });
  return {
    sourceEngine: "outline",
    taskId: node.id,
    node,
    document: {
      id: asDocumentId("doc_wave3_tasks"),
      spaceId: asSpaceId("spc_work"),
      kind: "outline",
      title: "Sprint Backlog",
      dailyDate: null,
      tags: ["ops"],
    },
    bindings: [],
  };
}

function makeTasksClient(tasks: readonly WorkspaceTaskItem[]) {
  const createdPayloads: Array<Record<string, unknown>> = [];
  const doc = makeTestDoc({ id: asDocumentId("doc_wave3_tasks"), spaceId: asSpaceId("spc_work") });
  const client = createTestInkadeClient(() =>
    Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  );
  client.spaces.list = () =>
    Promise.resolve([
      makeTestSpace({ id: asSpaceId("spc_work"), workspaceId: asWorkspaceId("ws_1"), name: "Work" }),
    ]);
  client.documents.list = () => Promise.resolve([]);
  client.savedViews.list = () => Promise.resolve([]);
  client.tasks.listPage = () =>
    Promise.resolve({ tasks: [...tasks], total: tasks.length, hasMore: false });
  client.tasks.create = (input) => {
    createdPayloads.push(input);
    const title = input.title ?? input.contentMarkdown ?? "Untitled";
    const node = makeTestNode({
      id: asOutlineNodeId("nod_created_inline"),
      documentId: doc.id,
      contentMarkdown: title,
      contentText: title,
      scheduledDate: input.scheduledDate ?? null,
    });
    return Promise.resolve({ node, document: doc });
  };
  return { client, createdPayloads };
}

describe("Tasks Wave 3.2 redesign", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    usePreferencesStore.getState().updatePreferences({
      tasks: {
        statusFilter: "open",
        viewMode: "list",
        groupFilter: "all",
        boardGroupBy: "schedule",
      },
    });
    harness?.cleanup();
    harness = null;
  });

  it("L4-C01 + L1-11: measures desktop Agenda height deterministically via ResizeObserver without height=100%/auto and softens half-hour lines", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let measuredContainerHeight = 824;
    let resizeObserverCallback: (() => void) | null = null;
    const origGlobalResizeObserver = globalThis.ResizeObserver;
    const origWindowResizeObserver: unknown = Reflect.get(harness.window, "ResizeObserver");
    class TrackingResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeObserverCallback = () => cb([], this);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Reflect.set(harness.window, "ResizeObserver", TrackingResizeObserver);
    globalThis.ResizeObserver = TrackingResizeObserver;

    const prevHeightDesc = Object.getOwnPropertyDescriptor(
      harness.window.HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(harness.window.HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("inkade-fc-container") ? measuredContainerHeight : 0;
      },
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.calendarSubscriptions(), []);
    queryClient.setQueryData(
      inkadeQueryKeys.calendarEvents({ start: "2026-12-10T00:00:00Z", end: "2026-12-18T23:59:59Z" }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.calendarEvents({ start: "2026-12-11T00:00:00Z", end: "2026-12-12T00:00:00Z" }),
      [],
    );

    const DesktopMeasureProbe = () => {
      const ref = { current: null as HTMLDivElement | null };
      const elRef = (node: HTMLDivElement | null) => {
        ref.current = node;
      };
      // Use a stable ref object populated via callback before useLayoutEffect runs.
      const height = useAgendaCalendarHeight(ref, true, true);
      return (
        <div
          className="inkade-fc-container"
          data-measured-height={height === null ? "null" : String(height)}
          data-testid="agenda-height-probe"
          ref={elRef}
        />
      );
    };

    try {
      const spacesById = new Map([
        [asSpaceId("spc_work"), makeTestSpace({ id: asSpaceId("spc_work"), name: "Work" })],
      ]);
      const handle = await renderWithApp(
        <>
          <DesktopMeasureProbe />
          <TasksAgendaView
            onOpenDetail={() => {}}
            onToggleComplete={() => {}}
            onUpdateSchedule={() => {}}
            spacesById={spacesById}
            tasks={[]}
            todayDate="2026-12-11"
          />
        </>,
        { container: harness.container, queryClient },
      );

      try {
        const probe = harness.container.querySelector('[data-testid="agenda-height-probe"]');
        expect(probe?.getAttribute("data-measured-height")).toBe("824");

        measuredContainerHeight = 910;
        await act(async () => {
          resizeObserverCallback?.();
          await Promise.resolve();
        });
        expect(probe?.getAttribute("data-measured-height")).toBe("910");

        const fcContainer = harness.container.querySelectorAll(".inkade-fc-container")[1];
        expect(fcContainer).toBeDefined();
        expect(fcContainer?.className).toContain(":30:00");
        const fcRoot = fcContainer?.firstElementChild as HTMLElement | null;
        expect(fcRoot).not.toBeNull();
        expect(fcRoot?.style.height).not.toBe("100%");
        expect(fcRoot?.style.height).not.toBe("auto");
        expect(fcRoot?.style.height).toBe("540px");
      } finally {
        await queryClient.cancelQueries();
        await handle.unmount();
      }
    } finally {
      Reflect.set(harness.window, "ResizeObserver", origWindowResizeObserver);
      globalThis.ResizeObserver = origGlobalResizeObserver;
      if (prevHeightDesc) {
        Object.defineProperty(harness.window.HTMLElement.prototype, "clientHeight", prevHeightDesc);
      }
    }
  });

  it("F-12 + F-11: opens TaskDetailDrawer on desktop single click, floats row actions, and renders single-layer board selection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const origMatchMedia = harness.window.matchMedia;
    harness.window.matchMedia = (query: string) => ({
      ...origMatchMedia(query),
      matches: query.includes("min-width: 768px"),
    });

    const boardSelectedClass = resolveTaskCardShellClass({
      compact: true,
      recentlyCompleted: false,
      checkedForBatch: false,
      selected: true,
      draggable: true,
      readonly: false,
      isDragging: false,
    });
    expect(boardSelectedClass).toContain("border-primary/65");
    expect(boardSelectedClass).toContain("shadow-xs");
    expect(boardSelectedClass).not.toContain("ring-2");

    const task = makeTask({
      id: "nod_click_1",
      title: "Audit single-click drawer",
      priority: "p1",
      durationMin: 30,
    });
    const { client } = makeTasksClient([task]);
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <TasksView onUrlStateChange={() => {}} urlState={{ view: "list", group: "all" }} />,
      { container: harness.container, client, queryClient },
    );

    try {
      const card = await waitForCondition(
        () => harness?.container.querySelector<HTMLElement>('[data-slot="task-item-card"]'),
        { label: "list task card rendered" },
      );
      expect(card.className).toContain("cursor-pointer");
      const batchBtn = card.querySelector('[data-testid="task-batch-select"]');
      expect(batchBtn?.className).toContain("hidden");
      expect(batchBtn?.className).toContain("sm:inline-flex");

      const titleEl = card.querySelector("p");
      expect(titleEl?.className).toContain("[text-wrap:pretty]");
      expect(card.querySelector('[data-testid="task-complete-toggle"]')?.getAttribute("data-touch-expand")).toBe("true");

      await act(async () => {
        titleEl?.dispatchEvent(new harness!.window.MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      const detailStrip = await waitForCondition(
        () => harness?.document.body.querySelector('[data-testid="task-detail-property-strip"]'),
        { label: "TaskDetailDrawer opened on desktop single click" },
      );
      expect(detailStrip).not.toBeNull();
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("F-09: expands inline group-add in Anytime without stealing focus to top quick-add bar", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const task = makeTask({ id: "nod_any_1", title: "Existing anytime task", scheduledDate: null });
    const { client, createdPayloads } = makeTasksClient([task]);
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <TasksView onUrlStateChange={() => {}} urlState={{ view: "list", group: "all" }} />,
      { container: harness.container, client, queryClient },
    );

    try {
      const addTrigger = await waitForCondition(
        () => harness?.container.querySelector<HTMLButtonElement>('[data-testid="tasks-group-add-anytime"]'),
        { label: "anytime group add trigger" },
      );
      await act(async () => {
        addTrigger.click();
        await Promise.resolve();
      });

      const inlineForm = await waitForCondition(
        () => harness?.container.querySelector<HTMLFormElement>('[data-testid="tasks-group-add-form-anytime"]'),
        { label: "inline anytime quick-add form" },
      );
      expect(harness.container.querySelector('[data-testid="tasks-quick-add-note-composer"]')).toBeNull();

      const input = inlineForm.querySelector<HTMLInputElement>("input");
      expect(input).not.toBeNull();
      const valueDesc = Object.getOwnPropertyDescriptor(harness.window.HTMLInputElement.prototype, "value");
      await act(async () => {
        valueDesc?.set?.call(input, "Inline backlog item");
        input?.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
        await Promise.resolve();
      });
      await act(async () => {
        inlineForm.dispatchEvent(new harness!.window.Event("submit", { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });

      await waitForCondition(() => createdPayloads.length === 1, { label: "inline create dispatched" });
      expect(createdPayloads[0]?.title).toBe("Inline backlog item");
      expect(createdPayloads[0]?.scheduledDate).toBeNull();

      await act(async () => {
        input?.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await Promise.resolve();
      });
      expect(harness.container.querySelector('[data-testid="tasks-group-add-form-anytime"]')).toBeNull();
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("L2-06: renames combined board column to Tomorrow & later and protects future dates on drop", () => {
    initInkadeI18n("en-US");
    const todayDate = "2026-12-11";
    const tomorrowTask = makeTask({ id: "t_tmw", title: "Tomorrow", scheduledDate: "2026-12-12" });
    const farFutureTask = makeTask({ id: "t_far", title: "Far future", scheduledDate: "2026-12-28" });
    const todayTask = makeTask({ id: "t_tod", title: "Today", scheduledDate: todayDate });

    const cols = buildTasksBoardColumns({
      tasks: [tomorrowTask, farFutureTask, todayTask],
      groupBy: "schedule",
      todayDate,
      t: translate,
    });
    const upcomingCol = cols.find((col) => col.id === "schedule:upcoming");
    expect(upcomingCol?.title).toBe("Tomorrow & later");
    expect(upcomingCol).toBeDefined();

    if (upcomingCol) {
      expect(computeBoardDropSchedulePatch(farFutureTask, upcomingCol, "schedule", todayDate)).toBeNull();
      expect(computeBoardDropSchedulePatch(tomorrowTask, upcomingCol, "schedule", todayDate)).toBeNull();
      expect(computeBoardDropSchedulePatch(todayTask, upcomingCol, "schedule", todayDate)).toEqual({
        scheduledDate: "2026-12-12",
      });
    }
  });

  it("L2-04: folds secondary When fields into GridDisclosure by default and auto-expands when present", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <TaskSchedulePopover
        onUpdate={() => {}}
        open
        todayDate="2026-12-11"
        value={{
          scheduledDate: "2026-12-11",
          scheduledSlot: "morning",
          durationMin: null,
          priority: "p2",
          recurrenceRule: null,
        }}
      />,
      { container: harness.container },
    );

    try {
      const moreBtn = await waitForCondition(
        () => harness?.document.body.querySelector<HTMLButtonElement>('[data-testid="task-schedule-more-toggle"]'),
        { label: "More options toggle" },
      );
      expect(moreBtn.getAttribute("aria-expanded")).toBe("false");
      expect(harness.document.body.textContent).toContain("Urgent");
      expect(harness.document.body.textContent).toContain("High");

      await act(async () => {
        moreBtn.click();
        await Promise.resolve();
      });
      expect(moreBtn.getAttribute("aria-expanded")).toBe("true");
      const deadlineCount = (harness.document.body.textContent ?? "").split("Deadline (Due)").length - 1;
      expect(deadlineCount).toBe(1);

      await handle.rerender(
        <TaskSchedulePopover
          key="with-due"
          onUpdate={() => {}}
          open
          todayDate="2026-12-11"
          value={{
            scheduledDate: "2026-12-11",
            scheduledSlot: null,
            durationMin: null,
            priority: "none",
            recurrenceRule: null,
            dueDate: "2026-12-20",
          }}
        />,
      );
      const expandedBtn = await waitForCondition(
        () => harness?.document.body.querySelector<HTMLButtonElement>('[data-testid="task-schedule-more-toggle"]'),
        { label: "auto-expanded More options toggle" },
      );
      expect(expandedBtn.getAttribute("aria-expanded")).toBe("true");
    } finally {
      await handle.unmount();
    }
  });

  it("L1-04 + J-01 + SpaceHub + L5-03: aligns fixed metadata columns, renders task error/filter-empty states, and hides SpaceHub duplicate heading", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const unprioritized = makeTask({
      id: "nod_align",
      title: "Aligned row",
      priority: null,
      scheduledDate: "2026-12-11",
    });
    const cardHandle = await renderWithApp(
      <TaskItemCard
        item={unprioritized}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        showDetails={false}
        todayDate="2026-12-11"
      />,
      { container: harness.container },
    );
    try {
      const card = harness.container.querySelector('[data-slot="task-item-card"]');
      expect(card?.innerHTML).toContain("sm:w-8");
      expect(card?.innerHTML).toContain("sm:w-36");
      expect(card?.innerHTML).toContain("sm:w-12");
      expect(card?.innerHTML).toContain("md:w-44");
    } finally {
      await cardHandle.unmount();
    }

    harness.reset();
    const origMatchMedia = harness.window.matchMedia;
    harness.window.matchMedia = (query: string) => ({
      ...origMatchMedia(query),
      matches: query.includes("min-width: 768px"),
    });
    const failingClient = createTestInkadeClient(() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
    );
    failingClient.spaces.list = () => Promise.resolve([]);
    failingClient.documents.list = () => Promise.resolve([]);
    failingClient.savedViews.list = () => Promise.resolve([]);
    failingClient.tasks.listPage = () => Promise.reject(new Error("boom"));

    const errorQueryClient = createTestQueryClient();
    const errorHandle = await renderWithApp(
      <TasksView embeddedInSpaceHub onUrlStateChange={() => {}} urlState={{ view: "list", group: "all" }} />,
      { container: harness.container, client: failingClient, queryClient: errorQueryClient },
    );
    try {
      const errorCard = await waitForCondition(
        () => harness?.container.querySelector('[data-testid="tasks-error-state"]'),
        { label: "tasks ViewLoadErrorCard" },
      );
      expect(errorCard.textContent).toContain("Unable to load tasks");
      expect(errorCard.textContent).not.toContain("Unable to load document");
      const header = harness.container.querySelector('[data-testid="tasks-header"]');
      expect(header?.querySelector("h1")).toBeNull();
      expect(harness.container.querySelector(".inkade-scroll-fade-x")).not.toBeNull();
      expect(
        header?.querySelector('[data-testid="tasks-header-new-task"]')?.getAttribute("data-touch-expand"),
      ).toBe("true");
    } finally {
      await errorQueryClient.cancelQueries();
      await errorHandle.unmount();
    }

    harness.reset();
    const { client: emptyFilteredClient } = makeTasksClient([]);
    const emptyQueryClient = createTestQueryClient();
    const emptyHandle = await renderWithApp(
      <TasksView onUrlStateChange={() => {}} urlState={{ view: "list", group: "today" }} />,
      { container: harness.container, client: emptyFilteredClient, queryClient: emptyQueryClient },
    );
    try {
      const clearBtn = await waitForCondition(
        () => harness?.container.querySelector<HTMLButtonElement>('[data-testid="tasks-empty-clear-filters"]'),
        { label: "filtered empty clear button" },
      );
      expect(clearBtn.textContent).toContain("Clear filter");
    } finally {
      await emptyQueryClient.cancelQueries();
      await emptyHandle.unmount();
    }
  });
});
