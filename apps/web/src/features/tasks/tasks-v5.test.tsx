import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  parseQuickTaskSyntax,
  type OutlineNode,
  type Space,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { OutlineKanbanBoard } from "../kanban/OutlineKanbanBoard.tsx";
import { bindPragmaticDraggable } from "../kanban/pragmatic-dnd.ts";
import { TASK_PRIORITY_STYLES } from "../kanban/task-styles.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TasksAgendaView } from "./TasksAgendaView.tsx";
import {
  layoutAgendaBlocks,
  slotForAgendaHour,
} from "./useAgendaEventProjection.ts";
import { resolveItemScheduledDate, TaskItemCard } from "./TaskItemCard.tsx";
import { TaskSchedulePopover } from "./TaskSchedulePopover.tsx";
import { TasksBoardView } from "./TasksBoardView.tsx";
import { TasksView } from "./TasksView.tsx";

function wrapWithProviders(
  node: React.ReactElement,
  locale: "zh-CN" | "en-US" = "en-US",
): string {
  initInkadeI18n(locale);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  const client = createInkadeClient({
    baseUrl: "http://127.0.0.1:0",
    fetch: () => Promise.resolve(new Response("[]", { status: 200 })),
  });

  return renderToStaticMarkup(
    <InkadeI18nProvider locale={locale}>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <InkadeSdkProvider client={client}>
            {node}
          </InkadeSdkProvider>
        </ToastProvider>
      </QueryClientProvider>
    </InkadeI18nProvider>,
  );
}

const SAMPLE_SPACE: Space = {
  id: asSpaceId("spc_eng"),
  workspaceId: asWorkspaceId("ws_1"),
  parentId: null,
  name: "Engineering",
  slug: "engineering",
  icon: "code",
  color: "#4f46e5",
  defaultKind: "outline",
  sortOrder: 1,
  archivedAt: null,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
};

function makeTaskItem(overrides: {
  readonly id?: string;
  readonly contentMarkdown?: string;
  readonly checked?: boolean | null;
  readonly priority?: OutlineNode["priority"];
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledSlot?: OutlineNode["scheduledSlot"];
  readonly durationMin?: number | null;
  readonly dueDate?: string | null | undefined;
  readonly recurrenceRule?: OutlineNode["recurrenceRule"];
  readonly dailyDate?: string | null;
  readonly subtasks?: WorkspaceTaskItem["subtasks"];
} = {}): WorkspaceTaskItem {
  const id = asOutlineNodeId(overrides.id ?? "node_1");
  const docId = asDocumentId("doc_1");
  const wsId = asWorkspaceId("ws_1");
  const contentMarkdown = overrides.contentMarkdown ?? "Ship enterprise telemetry #infra";
  const dailyDate = overrides.dailyDate === undefined ? null : overrides.dailyDate;
  return {
    node: {
      id,
      documentId: docId,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown,
      contentText: contentMarkdown,
      checked: overrides.checked === undefined ? false : overrides.checked,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      ...(overrides.priority !== undefined ? { priority: overrides.priority } : {}),
      ...(overrides.scheduledDate !== undefined
        ? { scheduledDate: overrides.scheduledDate }
        : {}),
      ...(overrides.scheduledSlot !== undefined
        ? { scheduledSlot: overrides.scheduledSlot }
        : {}),
      ...(overrides.durationMin !== undefined
        ? { durationMin: overrides.durationMin }
        : {}),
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
      title: "Q4 Launch Plan",
      spaceId: asSpaceId("spc_eng"),
      dailyDate,
      tags: ["infra"],
    },
    bindings: [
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

describe("Phase 32 Enterprise Todo UI", () => {
  it("renders TaskItemCard with priority accent, slot/duration/recurrence/subtask metadata and a single completion checkbox", () => {
    const item = makeTaskItem({
      priority: "p1",
      scheduledDate: "2026-11-25",
      scheduledSlot: "morning",
      durationMin: 90,
      recurrenceRule: "weekly",
      subtasks: [
        { id: asOutlineNodeId("sub_1"), contentMarkdown: "Schema check", contentText: "Schema check", checked: true },
        { id: asOutlineNodeId("sub_2"), contentMarkdown: "Run benchmarks", contentText: "Run benchmarks", checked: false },
      ],
    });

    const html = wrapWithProviders(
      <TaskItemCard
        item={item}
        onToggleBatchSelect={() => {}}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        space={SAMPLE_SPACE}
        todayDate="2026-11-25"
      />,
      "en-US",
    );

    expect(html).toContain("bg-red-500");
    expect(html).toContain("P1");
    expect(html).toContain("2026-11-25");
    expect(html).toContain("Morning");
    expect(html).toContain("1.5h");
    expect(html).toContain("Weekly");
    expect(html).toContain("1/2");
    expect(html).toContain("Q4 Launch Plan");
    expect(html).toContain("Engineering");
    expect(html).toContain("Ship enterprise telemetry");
    // Completion Checkbox uses role="checkbox"; batch select uses aria-pressed button so Playwright strict checkbox selectors stay unique
    const checkboxMatches = html.match(/role="checkbox"/g) ?? [];
    expect(checkboxMatches.length).toBe(1);
    expect(html).toContain('data-slot="task-batch-select"');
  });

  it("renders Anytime badge when task has no scheduledDate", () => {
    const item = makeTaskItem({
      priority: "p3",
      scheduledDate: null,
      dailyDate: null,
    });
    const html = wrapWithProviders(
      <TaskItemCard
        item={item}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        todayDate="2026-11-25"
      />,
      "en-US",
    );
    expect(html).toContain("bg-blue-500");
    expect(html).toContain("Anytime");
    expect(html).toContain("P3");
  });

  it("renders TaskSchedulePopover trigger in both zh-CN and en-US", () => {
    const triggerZh = wrapWithProviders(
      <TaskSchedulePopover
        onUpdate={() => {}}
        todayDate="2026-11-25"
        value={{
          scheduledDate: "2026-11-25",
          scheduledSlot: "morning",
          durationMin: 30,
          priority: "p2",
          recurrenceRule: null,
        }}
      />,
      "zh-CN",
    );
    expect(triggerZh).toContain("安排日程");

    const triggerEn = wrapWithProviders(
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

  it("renders unprioritized TaskItemCard without a pale left vertical stripe", () => {
    expect("barClass" in TASK_PRIORITY_STYLES.none).toBe(false);
    expect(TASK_PRIORITY_STYLES.none.iconClass).toBe("");
    expect(typeof bindPragmaticDraggable).toBe("function");

    const item = makeTaskItem({
      priority: undefined,
      scheduledDate: "2026-11-25",
    });
    const html = wrapWithProviders(
      <TaskItemCard
        item={item}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        todayDate="2026-11-25"
      />,
      "en-US",
    );
    expect(html).not.toContain("bg-border/55");
    expect(html).not.toContain("left-0 w-[3px]");
  });

  it("renders TasksView with slim header, group pills, filter popover trigger, and quick syntax tooltip", () => {
    const html = wrapWithProviders(<TasksView />, "en-US");
    expect(html).toContain("List");
    expect(html).toContain("Board");
    expect(html).toContain("Agenda");
    expect(html).toContain("Filters");
    expect(html).toContain("Anytime");
    expect(html).toContain("Quick syntax:");
  });

  it("renders TasksBoardView with streamlined full-height schedule columns (Overdue, Today, Upcoming, Anytime)", () => {
    const spacesById = new Map([[SAMPLE_SPACE.id, SAMPLE_SPACE]]);
    const tasks: WorkspaceTaskItem[] = [
      makeTaskItem({ id: "t_over", contentMarkdown: "Overdue item", scheduledDate: "2026-11-24", priority: "p1" }),
      makeTaskItem({ id: "t_any", contentMarkdown: "Anytime item", scheduledDate: null, priority: "p4" }),
      makeTaskItem({ id: "t_today", contentMarkdown: "Today item", scheduledDate: "2026-11-25", scheduledSlot: "morning", durationMin: 45 }),
      makeTaskItem({ id: "t_tmw", contentMarkdown: "Tomorrow item", scheduledDate: "2026-11-26" }),
      makeTaskItem({ id: "t_week", contentMarkdown: "Week item", scheduledDate: "2026-11-29" }),
      makeTaskItem({ id: "t_up", contentMarkdown: "Upcoming item", scheduledDate: "2026-12-10" }),
    ];

    const html = wrapWithProviders(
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
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("items-stretch");
    expect(html).toContain('data-slot="board-lane"');
    expect(html).toContain("sm:min-w-[var(--inkade-board-lane-min)]");
    expect(html).toContain("min-w-0 max-w-full");
    expect(html).toContain("Overdue item");
    expect(html).toContain("Anytime item");
    expect(html).toContain("Today item");
    expect(html).toContain("Tomorrow item");
    expect(html).toContain("Week item");
    expect(html).toContain("Upcoming item");
    expect(html).toContain("45m");
  });

  it("renders TasksAgendaView hourly timeline 06:00-22:00 and places non-overlapping timeblocks", () => {
    expect(slotForAgendaHour(7)).toBe("morning");
    expect(slotForAgendaHour(14)).toBe("afternoon");
    expect(slotForAgendaHour(20)).toBe("evening");

    const spacesById = new Map([[SAMPLE_SPACE.id, SAMPLE_SPACE]]);
    const tasks: WorkspaceTaskItem[] = [
      makeTaskItem({
        id: "ag_any",
        contentMarkdown: "Backlog triage",
        scheduledDate: null,
      }),
      makeTaskItem({
        id: "ag_morn_1",
        contentMarkdown: "Morning standup",
        scheduledDate: "2026-11-25",
        scheduledSlot: "morning",
        durationMin: 30,
        priority: "p1",
      }),
      makeTaskItem({
        id: "ag_morn_2",
        contentMarkdown: "Code review",
        scheduledDate: "2026-11-25",
        scheduledSlot: "morning",
        durationMin: 60,
        priority: "p2",
      }),
    ];

    const blocks = layoutAgendaBlocks(tasks, "2026-11-25", {});
    expect(blocks.length).toBe(2);
    expect(blocks[0]?.startHour).toBe(9);
    expect(blocks[1]?.startHour).toBe(9.5);

    const html = wrapWithProviders(
      <TasksAgendaView
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        spacesById={spacesById}
        tasks={tasks}
        todayDate="2026-11-25"
      />,
      "en-US",
    );

    expect(html).toContain('data-testid="agenda-anytime-rail"');
    expect(html).toContain("06:00");
    expect(html).toContain("22:00");
    expect(html).toContain("Backlog triage");
    expect(html).toContain("Morning standup");
    expect(html).toContain("Code review");
  });

  it("renders OutlineKanbanBoard with priority stripe, slot/duration/recurrence badges and priority group tab", () => {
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

    const html = wrapWithProviders(
      <OutlineKanbanBoard currentDate="2026-11-25" documentId={asDocumentId("doc_daily")} nodes={nodes} />,
      "en-US",
    );

    expect(html).toContain("By Priority");
    expect(html).toContain("bg-red-500");
    expect(html).toContain("P1");
    expect(html).toContain("2026-11-26");
    expect(html).toContain("Afternoon");
    expect(html).toContain("1h");
    expect(html).toContain("Weekdays");
  });

  it("parses bilingual quick syntax tokens accurately for live preview", () => {
    const parsed = parseQuickTaskSyntax(
      "Ship release !1 明天 上午 1.5h 每周",
      new Date(2026, 10, 25),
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
      const html = wrapWithProviders(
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

    const html = wrapWithProviders(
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

  it("handles board column quick-add with todayDate referenceDate and preserves Anytime without implicit today hijack", () => {
    const webPkgDir = resolve(import.meta.dir, "../../..");
    const script = `
      import { JSDOM } from "jsdom";
      const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
        url: "http://localhost/",
      });
      const win = dom.window;
      Object.assign(globalThis, {
        IS_REACT_ACT_ENVIRONMENT: true,
        window: win,
        document: win.document,
        navigator: win.navigator,
        Node: win.Node,
        Element: win.Element,
        HTMLElement: win.HTMLElement,
        HTMLButtonElement: win.HTMLButtonElement,
        HTMLInputElement: win.HTMLInputElement,
        HTMLIFrameElement: win.HTMLIFrameElement,
        Event: win.Event,
        InputEvent: win.InputEvent,
        KeyboardEvent: win.KeyboardEvent,
        MutationObserver: win.MutationObserver,
        ResizeObserver: class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
        getComputedStyle: win.getComputedStyle.bind(win),
        requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
        cancelAnimationFrame: (id) => clearTimeout(id),
      });

      const React = await import("react");
      const { act } = React;
      const { createRoot } = await import("react-dom/client");
      const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
      const { asSpaceId, asWorkspaceId } = await import("@inkade/core");
      const { InkadeI18nProvider, initInkadeI18n } = await import("@inkade/i18n");
      const { createInkadeClient } = await import("@inkade/sdk");
      const { InkadeSdkProvider } = await import("@inkade/sdk/react");
      const { ToastProvider } = await import("@inkade/ui");
      const { TasksBoardView } = await import("./src/features/tasks/TasksBoardView.tsx");

      initInkadeI18n("en-US");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("[]", { status: 200 })),
      });
      const space = {
        id: asSpaceId("spc_eng"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        name: "Engineering",
        slug: "engineering",
        icon: "code",
        color: "#4f46e5",
        defaultKind: "outline",
        sortOrder: 1,
        archivedAt: null,
        createdAt: "2026-11-01T00:00:00Z",
        updatedAt: "2026-11-01T00:00:00Z",
      };
      const spacesById = new Map([[space.id, space]]);
      const recorded = [];
      const container = win.document.getElementById("root");
      const root = createRoot(container);

      const renderBoard = (groupBy) => {
        act(() => {
          root.render(
            React.createElement(
              InkadeI18nProvider,
              { locale: "en-US" },
              React.createElement(
                QueryClientProvider,
                { client: queryClient },
                React.createElement(
                  ToastProvider,
                  null,
                  React.createElement(
                    InkadeSdkProvider,
                    { client },
                    React.createElement(TasksBoardView, {
                      groupBy,
                      onQuickAddToColumn: (opts) => recorded.push(opts),
                      onToggleComplete: () => {},
                      onUpdateSchedule: () => {},
                      spacesById,
                      tasks: [],
                      todayDate: "2026-11-25",
                    }),
                  ),
                ),
              ),
            ),
          );
        });
      };

      const submitInColumn = async (columnId, value) => {
        const col = container.querySelector('[data-board-column="' + columnId + '"]');
        if (!col) throw new Error("Missing column " + columnId);
        if (!col.querySelector("input")) {
          const addTrigger = Array.from(col.querySelectorAll("button")).find((btn) =>
            btn.textContent?.includes("Add task"),
          );
          if (!addTrigger) throw new Error("Missing addTrigger in " + columnId);
          await act(async () => {
            addTrigger.click();
          });
        }
        const input = col.querySelector("input");
        if (!input) throw new Error("Missing input in " + columnId);
        const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
        await act(async () => {
          setter?.call(input, value);
          input.dispatchEvent(new win.Event("input", { bubbles: true }));
        });
        const form = col.querySelector("form");
        if (!form) throw new Error("Missing form in " + columnId);
        await act(async () => {
          form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
        });
      };

      renderBoard("schedule");
      await submitInColumn("schedule:anytime", "Review weekly");
      await submitInColumn("schedule:anytime", "Call mom 上午");
      await submitInColumn("schedule:anytime", "Call mom @today");
      await submitInColumn("schedule:anytime", "Ship docs 明天");
      await submitInColumn("schedule:upcoming", "Prep slides 上午");

      renderBoard("priority");
      await submitInColumn("priority:p1", "Triage outage");

      await act(async () => {
        root.unmount();
      });
      console.log(JSON.stringify(recorded));
    `;

    const res = Bun.spawnSync(["bun", "-e", script], {
      cwd: webPkgDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) {
      throw new Error(res.stderr.toString() || res.stdout.toString());
    }
    const recorded: unknown = JSON.parse(res.stdout.toString().trim().split("\n").pop()!);
    expect(recorded).toEqual([
      { rawText: "Review weekly", scheduledDate: null },
      { rawText: "Call mom 上午", scheduledDate: null },
      { rawText: "Call mom @today" },
      { rawText: "Ship docs 明天" },
      { rawText: "Prep slides 上午", scheduledDate: "2026-11-26" },
      { rawText: "Triage outage", priority: "p1" },
    ]);
  });
});
