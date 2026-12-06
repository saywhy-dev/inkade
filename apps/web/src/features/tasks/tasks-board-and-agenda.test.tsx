import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import {
  asCalendarEventId,
  asCalendarSubId,
  asDocumentId,
  asDocumentTaskId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  parseQuickTaskSyntax,
  type CalendarEventInstance,
  type CalendarSubscription,
  type OutlineNode,
  type Space,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type React from "react";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { OutlineKanbanBoard } from "../kanban/OutlineKanbanBoard.tsx";
import { TASK_PRIORITY_STYLES } from "../kanban/task-styles.ts";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";
import { resolveItemScheduledDate, TaskItemCard } from "./TaskItemCard.tsx";
import { TaskSchedulePopover } from "./TaskSchedulePopover.tsx";
import { TasksAgendaView } from "./TasksAgendaView.tsx";
import { TasksBoardView } from "./TasksBoardView.tsx";
import { TasksView } from "./TasksView.tsx";

function renderStaticWithProviders(
  node: React.ReactElement,
  locale: "zh-CN" | "en-US" = "en-US",
  seedQuery?: (qc: QueryClient) => void,
): string {
  initInkadeI18n(locale);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  seedQuery?.(queryClient);
  const client = createInkadeClient({
    baseUrl: "http://127.0.0.1:0",
    fetch: () => Promise.resolve(new Response("[]", { status: 200 })),
  });

  return renderToStaticMarkup(
    <InkadeI18nProvider locale={locale}>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <InkadeSdkProvider client={client}>{node}</InkadeSdkProvider>
        </ToastProvider>
      </QueryClientProvider>
    </InkadeI18nProvider>,
  );
}

const SAMPLE_SPACE: Space = makeTestSpace({
  id: asSpaceId("spc_eng"),
  workspaceId: asWorkspaceId("ws_1"),
  name: "Engineering",
  slug: "engineering",
  icon: "code",
  color: "#4f46e5",
  defaultKind: "outline",
  sortOrder: 1,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
});

function makeTaskItem(overrides: {
  readonly id?: string;
  readonly sourceEngine?: "outline" | "markdown";
  readonly docKind?: "outline" | "article" | "clip";
  readonly docTitle?: string;
  readonly contentMarkdown?: string;
  readonly noteMarkdown?: string | null;
  readonly checked?: boolean | null;
  readonly priority?: OutlineNode["priority"];
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly scheduledSlot?: OutlineNode["scheduledSlot"];
  readonly durationMin?: number | null;
  readonly dueDate?: string | null | undefined;
  readonly recurrenceRule?: OutlineNode["recurrenceRule"];
  readonly dailyDate?: string | null;
  readonly subtasks?: WorkspaceTaskItem["subtasks"];
  readonly withBinding?: boolean;
} = {}): WorkspaceTaskItem {
  const sourceEngine = overrides.sourceEngine ?? "outline";
  const id = asOutlineNodeId(overrides.id ?? "node_1");
  const taskId = sourceEngine === "markdown" ? asDocumentTaskId(`tsk_${id}`) : id;
  const docId = asDocumentId(sourceEngine === "markdown" ? "doc_art_1" : "doc_1");
  const wsId = asWorkspaceId("ws_1");
  const contentMarkdown = overrides.contentMarkdown ?? "Ship enterprise telemetry #infra";
  const dailyDate = overrides.dailyDate === undefined ? null : overrides.dailyDate;
  return {
    sourceEngine,
    taskId,
    node: {
      id,
      documentId: docId,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown,
      contentText: contentMarkdown,
      ...(overrides.noteMarkdown != null ? { noteMarkdown: overrides.noteMarkdown } : {}),
      checked: overrides.checked === undefined ? false : overrides.checked,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      ...(overrides.priority !== undefined ? { priority: overrides.priority } : {}),
      ...(overrides.scheduledDate !== undefined ? { scheduledDate: overrides.scheduledDate } : {}),
      ...(overrides.scheduledStartMin !== undefined
        ? { scheduledStartMin: overrides.scheduledStartMin }
        : {}),
      ...(overrides.scheduledSlot !== undefined ? { scheduledSlot: overrides.scheduledSlot } : {}),
      ...(overrides.durationMin !== undefined ? { durationMin: overrides.durationMin } : {}),
      ...(overrides.dueDate !== undefined ? { dueDate: overrides.dueDate } : {}),
      ...(overrides.recurrenceRule !== undefined
        ? { recurrenceRule: overrides.recurrenceRule }
        : {}),
      createdAt: "2026-11-25T08:00:00Z",
      updatedAt: "2026-11-25T08:00:00Z",
      deletedAt: null,
    },
    document: {
      id: docId,
      title: overrides.docTitle ?? (sourceEngine === "markdown" ? "Architecture RFC" : "Q4 Launch Plan"),
      kind: overrides.docKind ?? (sourceEngine === "markdown" ? "article" : "outline"),
      spaceId: SAMPLE_SPACE.id,
      dailyDate,
      tags: ["infra"],
    },
    bindings:
      overrides.withBinding === false
        ? []
        : [
            {
              id: asThreadBindingId("bnd_1"),
              workspaceId: wsId,
              documentId: docId,
              nodeId: id,
              selectionAnchor: null,
              adeKind: "codex",
              externalWorkspaceId: null,
              externalThreadId: "thr_1",
              deepLink: null,
              title: "Verify telemetry migration",
              status: "running",
              lastSummary: null,
              unreadResult: false,
              lastSyncedAt: "2026-11-25T08:00:00Z",
              createdAt: "2026-11-25T08:00:00Z",
            },
          ],
    ...(overrides.subtasks ? { subtasks: overrides.subtasks } : {}),
  };
}

describe("Tasks cards, board, agenda & quick-add behavior", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("renders TaskItemCard metadata, single completion checkbox, source engine & deadline badges", () => {
    const timedTask = makeTaskItem({
      priority: "p1",
      scheduledDate: "2026-11-25",
      scheduledStartMin: 14 * 60 + 30,
      scheduledSlot: "morning",
      durationMin: 90,
      dueDate: "2026-11-25",
      recurrenceRule: "weekly",
      subtasks: [
        { id: asOutlineNodeId("sub_1"), contentMarkdown: "Schema check", contentText: "Schema check", checked: true },
        { id: asOutlineNodeId("sub_2"), contentMarkdown: "Run benchmarks", contentText: "Run benchmarks", checked: false },
      ],
    });

    const html = renderStaticWithProviders(
      <TaskItemCard
        item={timedTask}
        onOpenDetail={() => {}}
        onToggleBatchSelect={() => {}}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        space={SAMPLE_SPACE}
        todayDate="2026-11-25"
      />,
      "en-US",
    );

    expect(html).toContain("P1");
    expect(html).toContain("2026-11-25");
    expect(html).toContain("14:30");
    expect(html).toContain("Morning");
    expect(html).toContain("1.5h");
    expect(html).toContain("Weekly");
    expect(html).toContain("Due today");
    expect(html).toContain("1/2");
    expect(html).toContain("Q4 Launch Plan");
    expect(html).toContain("Engineering");
    expect(html).toContain("Ship enterprise telemetry");
    expect(html).toContain("Open task details");
    const checkboxMatches = html.match(/role="checkbox"/g) ?? [];
    expect(checkboxMatches).toHaveLength(1);
    expect(html).toContain('data-slot="task-batch-select"');

    const articleTask = makeTaskItem({
      id: "art_1",
      sourceEngine: "markdown",
      docKind: "article",
      contentMarkdown: "Polish security section",
      scheduledDate: "2026-11-25",
      dueDate: "2026-11-23",
      withBinding: false,
    });
    const htmlArticle = renderStaticWithProviders(
      <TaskItemCard
        item={articleTask}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        space={SAMPLE_SPACE}
        todayDate="2026-11-25"
      />,
      "en-US",
    );
    expect(htmlArticle).toContain("Article");
    expect(htmlArticle).toContain("Overdue 2d");

    const clipTask = makeTaskItem({
      id: "clip_1",
      sourceEngine: "markdown",
      docKind: "clip",
      contentMarkdown: "Follow up clipped benchmark",
      scheduledDate: "2026-11-25",
      dueDate: "2026-11-28",
      withBinding: false,
    });
    const htmlClip = renderStaticWithProviders(
      <TaskItemCard
        item={clipTask}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        space={SAMPLE_SPACE}
        todayDate="2026-11-25"
      />,
      "en-US",
    );
    expect(htmlClip).toContain("Clip");
    expect(htmlClip).toContain("Due in 3d");

    const htmlQuiet = renderStaticWithProviders(
      <TaskItemCard
        item={articleTask}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        showDetails={false}
        space={SAMPLE_SPACE}
        todayDate="2026-11-25"
      />,
      "en-US",
    );
    expect(htmlQuiet).toContain("Overdue 2d");
    expect(htmlQuiet).toContain("2026-11-25");
    expect(htmlQuiet).not.toContain("Architecture RFC");
    expect(htmlQuiet).not.toContain("Engineering");
  });

  it("renders Anytime badge when unscheduled and omits priority labels when unprioritized", () => {
    const p3Anytime = makeTaskItem({
      priority: "p3",
      scheduledDate: null,
      dailyDate: null,
    });
    const htmlP3 = renderStaticWithProviders(
      <TaskItemCard
        item={p3Anytime}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        todayDate="2026-11-25"
      />,
      "en-US",
    );
    expect(htmlP3).toContain("Anytime");
    expect(htmlP3).toContain("P3");

    expect("barClass" in TASK_PRIORITY_STYLES.none).toBe(false);
    expect(TASK_PRIORITY_STYLES.none.iconClass).toBe("");
    const unprioritized = makeTaskItem({
      priority: undefined,
      scheduledDate: "2026-11-25",
    });
    const htmlNone = renderStaticWithProviders(
      <TaskItemCard
        item={unprioritized}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        todayDate="2026-11-25"
      />,
      "en-US",
    );
    expect(htmlNone).not.toContain(">P1<");
    expect(htmlNone).not.toContain(">P2<");
    expect(htmlNone).not.toContain(">P3<");
    expect(htmlNone).not.toContain(">P4<");
  });

  it("renders TaskSchedulePopover trigger in both zh-CN and en-US", () => {
    const triggerZh = renderStaticWithProviders(
      <TaskSchedulePopover
        onUpdate={() => {}}
        todayDate="2026-11-25"
        value={{
          scheduledDate: "2026-11-25",
          scheduledSlot: "afternoon",
          scheduledStartMin: 870,
          durationMin: 60,
          priority: "p2",
          recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
          dueDate: "2026-11-28",
        }}
      />,
      "zh-CN",
    );
    expect(triggerZh).toContain("安排日程");

    const triggerEn = renderStaticWithProviders(
      <TaskSchedulePopover
        onUpdate={() => {}}
        todayDate="2026-11-25"
        value={{
          scheduledDate: null,
          scheduledSlot: null,
          durationMin: null,
          priority: null,
          recurrenceRule: null,
        }}
      />,
      "en-US",
    );
    expect(triggerEn).toContain("When");
  });

  it("renders TasksBoardView with streamlined schedule columns (Overdue, Today, Upcoming, Anytime)", () => {
    const spacesById = new Map([[SAMPLE_SPACE.id, SAMPLE_SPACE]]);
    const tasks: WorkspaceTaskItem[] = [
      makeTaskItem({ id: "t_over", contentMarkdown: "Overdue item", scheduledDate: "2026-11-24", priority: "p1" }),
      makeTaskItem({ id: "t_any", contentMarkdown: "Anytime item", scheduledDate: null, priority: "p4" }),
      makeTaskItem({ id: "t_today", contentMarkdown: "Today item", scheduledDate: "2026-11-25", scheduledSlot: "morning", durationMin: 45 }),
      makeTaskItem({ id: "t_tmw", contentMarkdown: "Tomorrow item", scheduledDate: "2026-11-26" }),
      makeTaskItem({ id: "t_week", contentMarkdown: "Week item", scheduledDate: "2026-11-29" }),
      makeTaskItem({ id: "t_up", contentMarkdown: "Upcoming item", scheduledDate: "2026-12-10" }),
    ];

    const html = renderStaticWithProviders(
      <TasksBoardView
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        spacesById={spacesById}
        tasks={tasks}
        todayDate="2026-11-25"
      />,
      "en-US",
    );

    expect(html).toContain('data-board-column="schedule:overdue"');
    expect(html).toContain('data-board-column="schedule:today"');
    expect(html).toContain('data-board-column="schedule:upcoming"');
    expect(html).toContain('data-board-column="schedule:anytime"');
    expect(html).not.toContain('data-board-column="schedule:tomorrow"');
    expect(html).not.toContain('data-board-column="schedule:week"');
    expect(html).toContain('data-slot="board-lane"');
    expect(html).toContain("Overdue item");
    expect(html).toContain("Anytime item");
    expect(html).toContain("Today item");
    expect(html).toContain("Tomorrow item");
    expect(html).toContain("Week item");
    expect(html).toContain("Upcoming item");
    expect(html).toContain("45m");
  });

  it("renders TasksAgendaView hourly timeline, anytime rail, and overlays read-only ICS events", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const spacesById = new Map([[SAMPLE_SPACE.id, SAMPLE_SPACE]]);
    const anytimeTask = makeTaskItem({
      id: "ag_pool",
      sourceEngine: "markdown",
      docKind: "clip",
      contentMarkdown: "Unscheduled clip review",
      scheduledDate: null,
      withBinding: false,
    });
    const exactTask = makeTaskItem({
      id: "ag_exact",
      contentMarkdown: "Architecture Sync",
      scheduledDate: "2026-11-25",
      scheduledStartMin: 14 * 60 + 30,
      scheduledSlot: "afternoon",
      durationMin: 45,
      priority: "p1",
      withBinding: false,
    });

    const sub: CalendarSubscription = {
      id: asCalendarSubId("csub_team"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Team Calendar",
      url: "https://example.com/team.ics",
      color: "#0284c7",
      enabled: true,
      etag: null,
      lastModified: null,
      lastSyncedAt: "2026-11-25T08:00:00Z",
      lastError: null,
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-11-01T00:00:00Z",
    };
    const extEvent: CalendarEventInstance = {
      id: "evt_team_1",
      eventId: asCalendarEventId("cevt_team_1"),
      subscriptionId: sub.id,
      subscriptionName: sub.name,
      uid: "ics-uid-1",
      title: "Product Design Critique",
      startAt: "2026-11-25T16:00:00Z",
      endAt: "2026-11-25T17:00:00Z",
      allDay: false,
      timezone: "UTC",
      recurring: false,
      readOnly: true,
      location: "Room B",
      description: "Weekly critique",
      color: "#0284c7",
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.calendarSubscriptions(), [sub]);
    queryClient.setQueryData(
      inkadeQueryKeys.calendarEvents({
        start: "2026-11-24T00:00:00Z",
        end: "2026-12-02T23:59:59Z",
      }),
      [extEvent],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.calendarEvents({
        start: "2026-11-25T00:00:00Z",
        end: "2026-11-26T00:00:00Z",
      }),
      [extEvent],
    );

    const handle = await renderWithApp(
      <TasksAgendaView
        onOpenDetail={() => {}}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        spacesById={spacesById}
        tasks={[anytimeTask, exactTask]}
        todayDate="2026-11-25"
      />,
      { container: harness.container, queryClient },
    );

    try {
      const container = harness.container;
      expect(container.querySelector('[data-testid="tasks-agenda-view"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="agenda-anytime-rail"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="agenda-calendars-trigger"]')).not.toBeNull();
      expect(container.textContent).toContain("06:00");
      expect(container.textContent).toContain("22:00");
      expect(container.textContent).toContain("Day");
      expect(container.textContent).toContain("Week");
      expect(container.textContent).toContain("Calendars");
      expect(container.textContent).toContain("Unscheduled clip review");
      expect(container.textContent).toContain("Architecture Sync");
      expect(container.textContent).toContain("Product Design Critique");
      expect(container.textContent).toContain("1 external");
    } finally {
      await handle.unmount();
    }
  });

  it("renders OutlineKanbanBoard with priority, slot/duration/recurrence metadata and priority group tab", () => {
    const nodes: OutlineNode[] = [
      {
        id: asOutlineNodeId("kb_1"),
        documentId: asDocumentId("doc_daily"),
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Refactor scheduler",
        contentText: "Refactor scheduler",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        priority: "p1",
        scheduledDate: "2026-11-26",
        scheduledSlot: "afternoon",
        durationMin: 60,
        recurrenceRule: "weekdays",
        createdAt: "2026-11-25T08:00:00Z",
        updatedAt: "2026-11-25T08:00:00Z",
        deletedAt: null,
      },
    ];

    const html = renderStaticWithProviders(
      <OutlineKanbanBoard
        currentDate="2026-11-25"
        documentId={asDocumentId("doc_daily")}
        nodes={nodes}
      />,
      "en-US",
    );

    expect(html).toContain("By Priority");
    expect(html).toContain("P1");
    expect(html).toContain("2026-11-26");
    expect(html).toContain("Afternoon");
    expect(html).toContain("1h");
    expect(html).toContain("Weekdays");
  });

  it("parses bilingual quick syntax tokens accurately for live preview", () => {
    const parsed = parseQuickTaskSyntax(
      "Ship release !1 明天 上午 1.5h 每周",
      new Date(Date.UTC(2026, 10, 25, 12, 0, 0)),
    );
    expect(parsed.title).toBe("Ship release");
    expect(parsed.priority).toBe("p1");
    expect(parsed.scheduledDate).toBe("2026-11-26");
    expect(parsed.scheduledSlot).toBe("morning");
    expect(parsed.durationMin).toBe(90);
    expect(parsed.recurrenceRule).toBe("weekly");
  });

  it("renders Anytime badge instead of dailyDate when a daily-doc task has scheduledDate omitted or null", () => {
    const omittedScheduledDateItem = makeTaskItem({
      id: "daily_anytime_omitted",
      contentMarkdown: "Unscheduled daily task",
      dailyDate: "2026-11-25",
    });
    const explicitNullItem = makeTaskItem({
      id: "daily_anytime_null",
      contentMarkdown: "Explicit anytime daily task",
      dailyDate: "2026-11-25",
      scheduledDate: null,
    });

    expect(resolveItemScheduledDate(omittedScheduledDateItem)).toBeNull();
    expect(resolveItemScheduledDate(explicitNullItem)).toBeNull();

    for (const item of [omittedScheduledDateItem, explicitNullItem]) {
      const html = renderStaticWithProviders(
        <TaskItemCard
          item={item}
          onToggleComplete={() => {}}
          onUpdateSchedule={() => {}}
          todayDate="2026-11-25"
        />,
        "en-US",
      );
      expect(html).toContain("Anytime");
      expect(html).not.toContain("2026-11-25");
    }
  });

  it("places unscheduled tasks with overdue dueDate into schedule:overdue column on TasksBoardView", () => {
    const spacesById = new Map([[SAMPLE_SPACE.id, SAMPLE_SPACE]]);
    const overdueAnytimeTask = makeTaskItem({
      id: "due_only_overdue",
      contentMarkdown: "Overdue deadline only",
      dailyDate: "2026-11-25",
      dueDate: "2026-11-24",
    });

    const html = renderStaticWithProviders(
      <TasksBoardView
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        spacesById={spacesById}
        tasks={[overdueAnytimeTask]}
        todayDate="2026-11-25"
      />,
      "en-US",
    );

    const overdueIdx = html.indexOf('data-board-column="schedule:overdue"');
    const todayIdx = html.indexOf('data-board-column="schedule:today"');
    const taskIdx = html.indexOf("Overdue deadline only");
    expect(overdueIdx).toBeGreaterThan(-1);
    expect(todayIdx).toBeGreaterThan(overdueIdx);
    expect(taskIdx).toBeGreaterThan(overdueIdx);
    expect(taskIdx).toBeLessThan(todayIdx);
  });

  it("reflects active URL engine filter count in TasksView and renders empty markup when TaskDetailDrawer is closed", async () => {
    const task = makeTaskItem({
      id: "drawer_1",
      sourceEngine: "markdown",
      docKind: "article",
      contentMarkdown: "Draft release post",
      noteMarkdown: "## Acceptance\n- Verify links",
      scheduledDate: "2026-11-25",
      scheduledStartMin: 600,
      dueDate: "2026-11-29",
    });

    const drawerHtml = renderStaticWithProviders(
      <TaskDetailDrawer
        item={task}
        onOpenChange={() => {}}
        onSave={() => {}}
        open={false}
        space={SAMPLE_SPACE}
        todayDate="2026-11-25"
      />,
      "zh-CN",
    );
    expect(drawerHtml).toBe("");

    harness = installWebDomHarness({ locale: "en-US" });
    const handleEn = await renderWithApp(<TasksView urlState={{ engine: "markdown" }} />, {
      container: harness.container,
    });
    try {
      const filterTriggerEn = harness.container.querySelector(
        '[data-testid="tasks-filter-trigger"]',
      );
      expect(filterTriggerEn).not.toBeNull();
      expect(filterTriggerEn?.textContent).toContain("Filter");
      expect(filterTriggerEn?.textContent).toContain("1");
    } finally {
      await handleEn.unmount();
    }

    harness.reset();
    initInkadeI18n("zh-CN");
    const handleZh = await renderWithApp(<TasksView urlState={{ engine: "markdown" }} />, {
      container: harness.container,
    });
    try {
      const filterTriggerZh = harness.container.querySelector(
        '[data-testid="tasks-filter-trigger"]',
      );
      expect(filterTriggerZh).not.toBeNull();
      expect(filterTriggerZh?.textContent).toContain("筛选");
      expect(filterTriggerZh?.textContent).toContain("1");
    } finally {
      await handleZh.unmount();
    }
  });

  it("handles board column quick-add with todayDate referenceDate and preserves Anytime without implicit today hijack", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const spacesById = new Map([[SAMPLE_SPACE.id, SAMPLE_SPACE]]);
    const recorded: unknown[] = [];

    const buildBoard = (groupBy: "schedule" | "priority") => (
      <TasksBoardView
        groupBy={groupBy}
        onQuickAddToColumn={(opts) => {
          recorded.push(opts);
        }}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        spacesById={spacesById}
        tasks={[]}
        todayDate="2026-11-25"
      />
    );

    const handle = await renderWithApp(buildBoard("schedule"), { container: harness.container });

    try {
      const container = harness.container;
      const win = harness.window;

      const submitInColumn = async (columnId: string, value: string) => {
        const col = container.querySelector(`[data-board-column="${columnId}"]`);
        expect(col).not.toBeNull();
        if (!col!.querySelector("input")) {
          const addTrigger = Array.from(col!.querySelectorAll("button")).find((btn) =>
            btn.textContent?.includes("Add task"),
          );
          expect(addTrigger).not.toBeUndefined();
          await act(async () => {
            addTrigger!.click();
            await Promise.resolve();
          });
        }
        const input = col!.querySelector<HTMLInputElement>("input");
        expect(input).not.toBeNull();
        const valueDesc = Object.getOwnPropertyDescriptor(
          win.HTMLInputElement.prototype,
          "value",
        );
        await act(async () => {
          valueDesc?.set?.call(input, value);
          input!.dispatchEvent(new win.Event("input", { bubbles: true }));
          await Promise.resolve();
        });
        const form = col!.querySelector("form");
        expect(form).not.toBeNull();
        await act(async () => {
          form!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
          await Promise.resolve();
        });
      };

      await submitInColumn("schedule:anytime", "Review weekly");
      await submitInColumn("schedule:anytime", "Call mom 上午");
      await submitInColumn("schedule:anytime", "Call mom @today");
      await submitInColumn("schedule:anytime", "Ship docs 明天");
      await submitInColumn("schedule:upcoming", "Prep slides 上午");

      await handle.rerender(buildBoard("priority"));
      await submitInColumn("priority:p1", "Triage outage");

      expect(recorded).toEqual([
        { rawText: "Review weekly", scheduledDate: null },
        { rawText: "Call mom 上午", scheduledDate: null },
        { rawText: "Call mom @today" },
        { rawText: "Ship docs 明天" },
        { rawText: "Prep slides 上午", scheduledDate: "2026-11-26" },
        { rawText: "Triage outage", priority: "p1" },
      ]);
    } finally {
      await handle.unmount();
    }
  });
});
