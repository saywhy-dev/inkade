import "../../test-utils/bootstrap-dom.ts";
import { describe, expect, test } from "bun:test";
import { asTaskId, asWorkflowStateId } from "@inkade/core";
import { installWebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestSpace, makeTestTask, makeTestWorkflowState } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TasksBoardColumn } from "./components/TasksBoardColumn.tsx";
import { sortTasksByOrderKey, type BoardColumnDef } from "./tasks-board-helpers.ts";
import { resolveTaskCardShellClass } from "./task-card-derivations.ts";

describe("tasks board column drop affordances", () => {
  test("renders cards in orderKey order with a tail drop zone and no whole-column tint", async () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace();
    const later = makeTestTask({
      id: asTaskId("tsk_later"),
      spaceId: space.id,
      title: "Later card",
      orderKey: "a2",
    });
    const earlier = makeTestTask({
      id: asTaskId("tsk_earlier"),
      spaceId: space.id,
      title: "Earlier card",
      orderKey: "a0",
    });
    const todoState = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_todo"),
      name: "Todo",
      category: "unstarted",
    });
    const column: BoardColumnDef = {
      accentClass: "bg-sky-500",
      droppable: true,
      id: "status:todo",
      items: sortTasksByOrderKey([later, earlier]),
      targetStatusId: asWorkflowStateId("wfs_todo"),
      title: "Todo",
    };
    const handle = await renderWithApp(
      <TasksBoardColumn
        column={column}
        onDropTask={() => undefined}
        onToggleComplete={() => undefined}
        onUpdateSchedule={() => undefined}
        readonly={false}
        spacesById={new Map([[space.id, space]])}
        todayDate="2026-12-01"
        workflowStateById={new Map([[todoState.id, todoState]])}
      />,
      { container: harness.container },
    );

    try {
      const lane = harness.container.querySelector('[data-board-column="status:todo"]')!;
      expect(lane.className).not.toContain("bg-primary/[0.06]");
      expect(lane.querySelector("[data-board-column-tail]")).not.toBeNull();
      const titles = Array.from(
        lane.querySelectorAll('[data-testid="task-card-title-text"]'),
      ).map((node) => node.textContent);
      expect(titles).toEqual(["Earlier card", "Later card"]);
      // Whole status column matches its target status: every card hides the repeated status pill.
      expect(lane.querySelectorAll('[data-slot="task-workflow-state-pill"]')).toHaveLength(0);
    } finally {
      await handle.unmount();
      harness.cleanup();
    }
  });

  test("dragging card becomes a same-height dashed slot instead of translucent content", () => {
    const shell = resolveTaskCardShellClass({
      compact: true,
      isDragging: true,
      readonly: false,
      draggable: true,
      recentlyCompleted: false,
      checkedForBatch: false,
      selected: false,
    });
    expect(shell).toContain("border-dashed");
    expect(shell).toContain("bg-muted/20");
    expect(shell).not.toContain("opacity-45");
  });

  test("board dedupe is column-level: cross-day schedule lanes keep every date visible", async () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace();
    const todo = makeTestWorkflowState({ id: asWorkflowStateId("wfs_col_todo"), name: "Todo", category: "unstarted" });
    const doing = makeTestWorkflowState({ id: asWorkflowStateId("wfs_col_doing"), name: "In Progress", category: "started" });
    const workflowStateById = new Map([
      [todo.id, todo],
      [doing.id, doing],
    ]);
    const makeTask = (
      suffix: string,
      orderKey: string,
      overrides: {
        readonly scheduledDate?: string | null;
        readonly statusId?: typeof todo.id;
      },
    ) =>
      makeTestTask({
        id: asTaskId(`tsk_col_${suffix}`),
        spaceId: space.id,
        title: `Card ${suffix}`,
        orderKey,
        statusId: todo.id,
        scheduledDate: null,
        ...overrides,
      });

    const todoA = makeTask("todo_a", "a0", { statusId: todo.id });
    const todoB = makeTask("todo_b", "a1", { statusId: todo.id });
    const doingA = makeTask("doing_a", "a2", { statusId: doing.id });
    const tomorrowA = makeTask("tomorrow_a", "b0", { scheduledDate: "2026-12-02" });
    const tomorrowB = makeTask("tomorrow_b", "b1", { scheduledDate: "2026-12-02" });
    const weekTask = makeTask("week", "b2", { scheduledDate: "2026-12-05" });
    const todayA = makeTask("today_a", "c0", { scheduledDate: "2026-12-01" });
    const todayB = makeTask("today_b", "c1", { scheduledDate: "2026-12-01" });
    const overdueA = makeTask("overdue_a", "d0", { scheduledDate: "2026-11-20" });
    const overdueB = makeTask("overdue_b", "d1", { scheduledDate: "2026-11-20" });
    const anytimeA = makeTask("anytime_a", "e0", { scheduledDate: null });
    const anytimeB = makeTask("anytime_b", "e1", { scheduledDate: null });
    const customDateA = makeTask("custom_a", "f0", { scheduledDate: "2026-12-20" });
    const customDateB = makeTask("custom_b", "f1", { scheduledDate: "2026-12-20" });
    const mixedDate = makeTask("mixed", "f2", { scheduledDate: "2026-12-21" });

    const columns: readonly BoardColumnDef[] = [
      {
        id: "status:todo",
        title: "Todo",
        accentClass: "bg-sky-500",
        droppable: false,
        items: [todoA, todoB],
        targetStatusId: todo.id,
      },
      {
        id: "status:doing",
        title: "Doing",
        accentClass: "bg-indigo-500",
        droppable: false,
        items: [doingA, todoA],
        targetStatusId: doing.id,
      },
      {
        id: "schedule:upcoming",
        title: "Tomorrow & later",
        accentClass: "bg-sky-500",
        droppable: false,
        items: sortTasksByOrderKey([tomorrowA, tomorrowB, weekTask]),
        targetScheduledDate: "2026-12-02",
      },
      {
        id: "schedule:today",
        title: "Today",
        accentClass: "bg-warning",
        droppable: false,
        items: [todayA, todayB],
        targetScheduledDate: "2026-12-01",
      },
      {
        id: "schedule:overdue",
        title: "Overdue",
        accentClass: "bg-red-500",
        droppable: false,
        items: [overdueA, overdueB],
      },
      {
        id: "schedule:anytime",
        title: "Anytime",
        accentClass: "bg-muted-foreground/60",
        droppable: false,
        items: [anytimeA, anytimeB],
        targetScheduledDate: null,
      },
      {
        id: "schedule:2026-12-20",
        title: "2026-12-20",
        accentClass: "bg-emerald-500",
        droppable: false,
        items: [customDateA, customDateB],
        targetScheduledDate: "2026-12-20",
      },
      {
        id: "schedule:2026-12-21",
        title: "2026-12-21",
        accentClass: "bg-emerald-500",
        droppable: false,
        items: sortTasksByOrderKey([customDateB, mixedDate]),
        targetScheduledDate: "2026-12-21",
      },
    ];

    const handle = await renderWithApp(
      <div>
        {columns.map((column) => (
          <TasksBoardColumn
            column={column}
            key={column.id}
            onDropTask={() => undefined}
            onToggleComplete={() => undefined}
            onUpdateSchedule={() => undefined}
            readonly={false}
            spacesById={new Map([[space.id, space]])}
            todayDate="2026-12-01"
            workflowStateById={workflowStateById}
          />
        ))}
      </div>,
      { container: harness.container },
    );
    try {
      const lane = (id: string) => harness.container.querySelector(`[data-board-column="${id}"]`)!;
      const countDateBadges = (id: string) =>
        lane(id).querySelectorAll('[data-slot="task-scheduled-date-badge"]').length;
      const countStatusPills = (id: string) =>
        lane(id).querySelectorAll('[data-slot="task-workflow-state-pill"]').length;

      // Whole column matches target status -> every status pill hidden; mixed column keeps pills.
      expect(countStatusPills("status:todo")).toBe(0);
      expect(countStatusPills("status:doing")).toBe(2);

      // Tomorrow & later is a cross-day lane: every row (even adjacent same-day cards) shows its date.
      expect(countDateBadges("schedule:upcoming")).toBe(3);
      // Unique-date lanes hide dates for the whole column; overdue never hides dates.
      expect(countDateBadges("schedule:today")).toBe(0);
      expect(countDateBadges("schedule:overdue")).toBe(2);
      expect(countDateBadges("schedule:anytime")).toBe(0);
      expect(countDateBadges("schedule:2026-12-20")).toBe(0);
      expect(countDateBadges("schedule:2026-12-21")).toBe(2);
    } finally {
      await handle.unmount();
      harness.cleanup();
    }
  });
});
