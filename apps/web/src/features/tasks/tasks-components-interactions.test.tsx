import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  type TaskRecord,
} from "@inkade/core";
import { parseQuickTaskSyntax } from "@inkade/core/schedule-runtime";
import { t as translate } from "@inkade/i18n";
import React, { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TaskComposerTokenChips } from "./composer/TaskComposerTokenChips.tsx";
import { TaskPriorityPicker } from "../shell/pickers/TaskPriorityPicker.tsx";
import { TaskRecurrenceSelector } from "./components/TaskAttributeFields.tsx";
import {
  TaskDateAndTimePickers,
  TaskDurationButtonsGrid,
  TaskScheduleDeadlineField,
  TaskScheduleHeaderRow,
  TaskSlotButtonsGrid,
  TaskTimePresetsRow,
} from "./components/TaskScheduleFields.tsx";
import { TasksHeaderBar } from "./TasksHeaderBar.tsx";
import { TasksBoardColumn } from "./components/TasksBoardColumn.tsx";
import { buildTasksVirtualRows } from "./tasks-list-rows.ts";
import type { BoardColumnDef } from "./tasks-board-helpers.ts";
import type { TasksFlatVirtualRow } from "./types.ts";

describe("tasks UI components interactive rendering", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("TaskScheduleFields and TaskAttributeFields trigger callbacks across all controls", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const events: string[] = [];

    const handle = await renderWithApp(
      <div>
        <TaskScheduleHeaderRow
          onClearToAnytime={() => events.push("clear_anytime")}
          scheduledDate="2026-12-12"
        />
        <TaskDateAndTimePickers
          onChangeDate={(d) => events.push(`date:${d}`)}
          onChangeTimeHm={(hm) => events.push(`time:${hm}`)}
          scheduledDate="2026-12-12"
          startTimeHm="09:00"
        />
        <TaskTimePresetsRow
          onSelectStartMin={(m, slot) => events.push(`preset:${String(m)}:${String(slot)}`)}
          startMin={540}
        />
        <TaskSlotButtonsGrid
          onToggleSlot={(slot) => events.push(`slot:${slot}`)}
          selectedSlot="morning"
        />
        <TaskDurationButtonsGrid
          durationMin={30}
          onClear={() => events.push("dur:clear")}
          onToggleDuration={(m) => events.push(`dur:${String(m)}`)}
        />
        <TaskScheduleDeadlineField
          dueDate="2026-12-20"
          onChangeDue={(d) => events.push(`due:${d}`)}
          onClear={() => events.push("due:clear")}
        />
        <TaskPriorityPicker
          inlineLayout="grid"
          mode="inline-buttons"
          onChange={(p) => events.push(`prio_grid:${p}`)}
          value="p2"
        />
        <TaskPriorityPicker
          inlineLayout="list"
          mode="inline-buttons"
          onChange={(p) => events.push(`prio_list:${p}`)}
          value="none"
        />
        <TaskRecurrenceSelector
          allowCustom
          onSelectRule={(r) => events.push(`rec:${String(r)}`)}
          value="daily"
        />
      </div>,
      { container: harness.container },
    );

    try {
      const buttons = [...harness.document.body.querySelectorAll<HTMLButtonElement>("button")];
      expect(buttons.length).toBeGreaterThan(15);

      await act(async () => {
        for (const btn of buttons) {
          btn.click();
        }
        await Promise.resolve();
      });

      const customInput = harness.document.body.querySelector<HTMLInputElement>(
        'input[aria-label*="Custom"], input[placeholder*="RRULE"]',
      ) ?? harness.document.body.querySelectorAll<HTMLInputElement>("input").item(
        harness.document.body.querySelectorAll("input").length - 1,
      );
      if (customInput) {
        await act(async () => {
          customInput.value = "invalid_rule";
          customInput.dispatchEvent(new Event("input", { bubbles: true }));
          customInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          await Promise.resolve();
        });
      }

      expect(events).toContain("clear_anytime");
      expect(events).toContain("dur:clear");
      expect(events).toContain("due:clear");
      expect(events.some((e) => e.startsWith("slot:"))).toBe(true);
      expect(events.some((e) => e.startsWith("prio_grid:"))).toBe(true);
      expect(events.some((e) => e.startsWith("prio_list:"))).toBe(true);
      expect(events.some((e) => e.startsWith("rec:"))).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  test("TaskComposerTokenChips and TasksBoardColumn footer QuickCapture trigger work cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_daily"), name: "Daily" });
    const project = makeTestProject({ id: asProjectId("prj_1"), name: "Kernel", keyPrefix: "KRN" });
    const state = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "Todo" });
    const tAny = makeTestTask({
      id: asTaskId("tsk_any_1"),
      title: "Anytime Item",
      priority: "p1",
      durationMin: 30,
      taskKey: "KRN-7",
      spaceId: space.id,
      projectId: project.id,
      statusId: state.id,
    });

    const boardCol: BoardColumnDef = {
      id: `status:${state.id}`,
      title: "Todo",
      accentClass: "bg-sky-500",
      items: [tAny],
      droppable: true,
      targetStatusId: state.id,
    };

    const actions: string[] = [];

    function QuickAddHarness(): React.ReactElement {
      const parsed = parseQuickTaskSyntax("Ship release !p1 @09:00 30m @weekly", new Date(2026, 11, 12));
      return (
        <div>
          <TaskComposerTokenChips
            onDismiss={(tokenId) => actions.push(`dismiss:${tokenId}`)}
            tokens={parsed.tokens}
          />
          <TasksBoardColumn
            column={boardCol}
            onDropTask={(id, col) => actions.push(`drop:${id}:${col.id}`)}
            onOpenDetail={(task) => actions.push(`board_detail:${task.id}`)}
            onQuickAdd={(col) => actions.push(`board_add:${col.id}`)}
            onSelectTask={(id) => actions.push(`board_sel:${id}`)}
            onToggleComplete={(task, next) => actions.push(`board_toggle:${task.id}:${String(next)}`)}
            onUpdateSchedule={() => {
              actions.push("board_sched");
            }}
            projectById={new Map([[project.id, project]])}
            readonly={false}
            spacesById={new Map([[space.id, space]])}
            todayDate="2026-12-12"
            workflowStateById={new Map([[state.id, state]])}
          />
        </div>
      );
    }

    const handle = await renderWithApp(<QuickAddHarness />, { container: harness.container });
    try {
      const preview = harness.document.body.querySelector('[data-testid="quick-syntax-preview"]');
      expect(preview).not.toBeNull();
      const dismissBtn = preview!.querySelector<HTMLButtonElement>("button");
      await act(async () => {
        dismissBtn?.click();
        await Promise.resolve();
      });
      expect(actions.some((action) => action.startsWith("dismiss:"))).toBe(true);

      const col = harness.document.body.querySelector(`[data-board-column="status:${state.id}"]`);
      expect(col).not.toBeNull();
      expect(col?.textContent).toContain("KRN-7");
      expect(col?.querySelector('[data-testid="task-card-key"]')?.textContent).toBe("KRN-7");

      // Board column footer invokes prefilled QuickCapture directly (no nested inline form).
      const footerTrigger = harness.document.body.querySelector<HTMLButtonElement>(
        `[data-testid="tasks-board-column-add-status:${state.id}"]`,
      );
      if (!footerTrigger) throw new Error("Expected the board quick-add trigger");
      await act(async () => {
        footerTrigger.click();
        await Promise.resolve();
      });
      expect(harness.document.body.querySelector('form[data-testid="board-quick-add-form"]')).toBeNull();
      expect(actions).toContain(`board_add:status:${state.id}`);
    } finally {
      await handle.unmount();
    }
  });

  test("list rows dedupe dates only for whole unique-date groups and never hide status", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_list_dedupe") });
    const todo = makeTestWorkflowState({ id: asWorkflowStateId("wfs_list_todo"), name: "Todo", category: "unstarted" });
    const doing = makeTestWorkflowState({ id: asWorkflowStateId("wfs_list_doing"), name: "In Progress", category: "started" });
    const makeTask = (suffix: string, overrides: Partial<TaskRecord>): TaskRecord =>
      makeTestTask({
        id: asTaskId(`tsk_${suffix}`),
        spaceId: space.id,
        statusId: todo.id,
        ...overrides,
      });

    const overdueA = makeTask("overdue_a", { scheduledDate: "2026-12-01", statusId: todo.id });
    const overdueB = makeTask("overdue_b", { scheduledDate: "2026-12-01", statusId: todo.id });
    const todayA = makeTask("today_a", { scheduledDate: "2026-12-12", statusId: todo.id });
    const todayB = makeTask("today_b", { scheduledDate: "2026-12-12", statusId: doing.id });
    const todayEvening = makeTask("today_evening", {
      scheduledDate: "2026-12-12",
      scheduledSlot: "evening",
      statusId: todo.id,
    });
    const tomorrowA = makeTask("tomorrow_a", { scheduledDate: "2026-12-13", statusId: todo.id });
    const tomorrowB = makeTask("tomorrow_b", { scheduledDate: "2026-12-13", statusId: todo.id });
    const weekA = makeTask("week_a", { scheduledDate: "2026-12-15", statusId: todo.id });
    const weekB = makeTask("week_b", { scheduledDate: "2026-12-15", statusId: todo.id });
    const upcomingA = makeTask("upcoming_a", { scheduledDate: "2026-12-25", statusId: todo.id });
    const upcomingB = makeTask("upcoming_b", { scheduledDate: "2026-12-25", statusId: todo.id });
    const anytimeA = makeTask("anytime_a", { scheduledDate: null, statusId: todo.id });
    const anytimeB = makeTask("anytime_b", { scheduledDate: null, statusId: todo.id });
    const completedA = makeTask("completed_a", {
      scheduledDate: "2026-12-10",
      completedAt: "2026-12-10T10:00:00.000Z",
      statusId: todo.id,
    });
    const completedB = makeTask("completed_b", {
      scheduledDate: "2026-12-10",
      completedAt: "2026-12-10T10:00:00.000Z",
      statusId: todo.id,
    });
    const bucketedGroups = {
      overdue: [overdueA, overdueB],
      today: [todayA, todayB],
      tomorrow: [tomorrowA, tomorrowB],
      week: [weekA, weekB],
      upcoming: [upcomingA, upcomingB],
      anytime: [anytimeA, anytimeB],
      completed: [completedA, completedB],
    };
    const allTasks = Object.values(bucketedGroups).flat();
    const rows = buildTasksVirtualRows({
      filteredTasks: allTasks,
      bucketedGroups,
      groupFilter: "all",
      statusFilter: "all",
      showCompletedInAll: true,
      t: translate,
    });
    const taskRows = rows.filter(
      (row): row is Extract<TasksFlatVirtualRow, { readonly kind: "task" }> => row.kind === "task",
    );
    const byId = new Map(taskRows.map((row) => [row.task.id, row]));

    // List rows never dedupe workflow status, even for adjacent same-status rows.
    expect(taskRows).toHaveLength(allTasks.length);
    expect(taskRows.every((row) => row.hideRepeatedStatus === undefined)).toBe(true);

    // Today / Tomorrow / Anytime headings uniquely define the date: hide date on every row.
    for (const id of [
      "tsk_today_a",
      "tsk_today_b",
      "tsk_tomorrow_a",
      "tsk_tomorrow_b",
      "tsk_anytime_a",
      "tsk_anytime_b",
    ]) {
      expect(byId.get(asTaskId(id))?.hideRepeatedDate).toBe(true);
    }

    // Cross-date groups display every row's own date, even when adjacent dates match.
    for (const id of [
      "tsk_overdue_a",
      "tsk_overdue_b",
      "tsk_week_a",
      "tsk_week_b",
      "tsk_upcoming_a",
      "tsk_upcoming_b",
      "tsk_completed_a",
      "tsk_completed_b",
    ]) {
      expect(byId.get(asTaskId(id))?.hideRepeatedDate).toBeUndefined();
    }

    // Search / filter states are cross-date views: never suppress any row's date.
    const filteredRows = buildTasksVirtualRows({
      filteredTasks: allTasks,
      bucketedGroups,
      groupFilter: "all",
      statusFilter: "all",
      showCompletedInAll: true,
      suppressDateDedupe: true,
      t: translate,
    });
    const filteredTaskRows = filteredRows.filter(
      (row): row is Extract<TasksFlatVirtualRow, { readonly kind: "task" }> => row.kind === "task",
    );
    expect(filteredTaskRows.every((row) => row.hideRepeatedDate === undefined)).toBe(true);

    // The Today slot sub-groups also hide dates for the whole sub-group and never hide status.
    const todaySlotRows = buildTasksVirtualRows({
      filteredTasks: [todayA, todayEvening],
      bucketedGroups,
      groupFilter: "today",
      statusFilter: "open",
      showCompletedInAll: false,
      t: translate,
    });
    const todayTaskRows = todaySlotRows.filter(
      (row): row is Extract<TasksFlatVirtualRow, { readonly kind: "task" }> => row.kind === "task",
    );
    expect(todayTaskRows).toHaveLength(2);
    expect(todayTaskRows.every((row) => row.hideRepeatedDate === true)).toBe(true);
    expect(todayTaskRows.every((row) => row.hideRepeatedStatus === undefined)).toBe(true);

    // Every header emitted by buildTodaySlotRows (Today + Tonight/Evening) carries bucket="today".
    const todayHeaders = todaySlotRows.filter(
      (row): row is Extract<TasksFlatVirtualRow, { readonly kind: "header" }> => row.kind === "header",
    );
    expect(todayHeaders.length).toBeGreaterThanOrEqual(2);
    expect(todayHeaders.every((header) => header.bucket === "today")).toBe(true);

    // Regression (Item 7): if Today or Tomorrow includes a due-only task (scheduledDate === null),
    // do not strip date badges so unscheduled tasks never pose as scheduled on that day.
    const dueOnlyToday = makeTask("due_only_today", { scheduledDate: null, dueDate: "2026-12-12" });
    const dueOnlyTomorrow = makeTask("due_only_tomorrow", { scheduledDate: null, dueDate: "2026-12-13" });
    const mixedGroups = {
      ...bucketedGroups,
      today: [todayA, dueOnlyToday],
      tomorrow: [tomorrowA, dueOnlyTomorrow],
    };
    const mixedRows = buildTasksVirtualRows({
      filteredTasks: [todayA, dueOnlyToday, tomorrowA, dueOnlyTomorrow, anytimeA],
      bucketedGroups: mixedGroups,
      groupFilter: "all",
      statusFilter: "all",
      showCompletedInAll: false,
      t: translate,
    }).filter((row): row is Extract<TasksFlatVirtualRow, { readonly kind: "task" }> => row.kind === "task");
    const mixedById = new Map(mixedRows.map((row) => [row.task.id, row]));
    expect(mixedById.get(todayA.id)?.hideRepeatedDate).toBeUndefined();
    expect(mixedById.get(dueOnlyToday.id)?.hideRepeatedDate).toBeUndefined();
    expect(mixedById.get(tomorrowA.id)?.hideRepeatedDate).toBeUndefined();
    expect(mixedById.get(dueOnlyTomorrow.id)?.hideRepeatedDate).toBeUndefined();
    expect(mixedById.get(anytimeA.id)?.hideRepeatedDate).toBe(true);
  });

  test("schedule:today board column preserves scheduled-date badges when a due-only task has scheduledDate === null", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_col_due"), name: "Board" });
    const todo = makeTestWorkflowState({ id: asWorkflowStateId("wfs_col_due"), name: "Todo", category: "unstarted" });
    const scheduledToday = makeTestTask({
      id: asTaskId("tsk_col_sched_today"),
      spaceId: space.id,
      statusId: todo.id,
      title: "Scheduled Today Card",
      scheduledDate: "2026-12-12",
    });
    const dueOnlyToday = makeTestTask({
      id: asTaskId("tsk_col_due_only"),
      spaceId: space.id,
      statusId: todo.id,
      title: "Due Today Only Card",
      scheduledDate: null,
      dueDate: "2026-12-12",
    });

    const mixedColumn: BoardColumnDef = {
      id: "schedule:today",
      title: "Today",
      accentClass: "bg-amber-500",
      targetScheduledDate: "2026-12-12",
      droppable: true,
      items: [scheduledToday, dueOnlyToday],
    };
    const pureTodayColumn: BoardColumnDef = {
      ...mixedColumn,
      items: [scheduledToday],
    };

    const handle = await renderWithApp(
      <div>
        <div data-testid="mixed-today-col">
          <TasksBoardColumn
            column={mixedColumn}
            onDropTask={() => undefined}
            onToggleComplete={() => undefined}
            onUpdateSchedule={() => undefined}
            projectById={new Map()}
            readonly={false}
            spacesById={new Map([[space.id, space]])}
            todayDate="2026-12-12"
            workflowStateById={new Map([[todo.id, todo]])}
          />
        </div>
        <div data-testid="pure-today-col">
          <TasksBoardColumn
            column={pureTodayColumn}
            onDropTask={() => undefined}
            onToggleComplete={() => undefined}
            onUpdateSchedule={() => undefined}
            projectById={new Map()}
            readonly={false}
            spacesById={new Map([[space.id, space]])}
            todayDate="2026-12-12"
            workflowStateById={new Map([[todo.id, todo]])}
          />
        </div>
      </div>,
      { container: harness.container },
    );

    try {
      const mixedCol = harness.container.querySelector('[data-testid="mixed-today-col"]')!;
      const pureCol = harness.container.querySelector('[data-testid="pure-today-col"]')!;
      expect(mixedCol.querySelector('[data-slot="task-scheduled-date-badge"]')).not.toBeNull();
      expect(pureCol.querySelector('[data-slot="task-scheduled-date-badge"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  test("TasksBoardColumn forwards onClickTag and TasksHeaderBar hides groupFilter in agenda & whitelists display options", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_board_tag"), name: "Board" });
    const todo = makeTestWorkflowState({ id: asWorkflowStateId("wfs_board_tag"), name: "Todo", category: "unstarted" });
    const taggedTask = makeTestTask({
      id: asTaskId("tsk_board_tag"),
      spaceId: space.id,
      statusId: todo.id,
      title: "Click Tag Card",
      tags: ["urgent"],
    });
    const column: BoardColumnDef = {
      id: "status:unstarted",
      title: "Todo",
      accentClass: "bg-blue-500",
      droppable: true,
      items: [taggedTask],
    };

    const clickedTags: string[] = [];
    const handle = await renderWithApp(
      <div>
        <TasksHeaderBar
          activeSavedViewId={null}
          boardGroupBy="schedule"
          canvasWidth="fluid"
          groupFilter="all"
          isReadOnly={false}
          kpiGroups={[
            { key: "all", label: "All", count: 3 },
            { key: "today", label: "Today", count: 1 },
          ]}
          onApplySavedView={() => undefined}
          onBoardGroupByChange={() => undefined}
          onCanvasWidthChange={() => undefined}
          onCreateSavedView={() => undefined}
          onDeleteSavedView={() => undefined}
          onGroupFilterChange={() => undefined}
          onOpenQuickAdd={() => undefined}
          onShowCardDetailsChange={() => undefined}
          onShowCompletedInAllChange={() => undefined}
          onViewModeChange={() => undefined}
          savedViewDeletePending={false}
          showCardDetails={false}
          showCompletedInAll={false}
          taskSavedViews={[]}
          viewMode="list"
        />
        <TasksBoardColumn
          column={column}
          onClickTag={(tag) => clickedTags.push(tag)}
          onDropTask={() => undefined}
          onToggleComplete={() => undefined}
          onUpdateSchedule={() => undefined}
          projectById={new Map()}
          readonly={false}
          spacesById={new Map([[space.id, space]])}
          todayDate="2026-12-12"
          workflowStateById={new Map([[todo.id, todo]])}
        />
      </div>,
      { container: harness.container },
    );

    try {
      const body = harness.document.body;
      // 1) Tag badge click on board card propagates via onClickTag
      const tagBtn = [...body.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
        btn.textContent?.includes("urgent"),
      );
      expect(tagBtn).toBeDefined();
      act(() => {
        tagBtn!.click();
      });
      expect(clickedTags).toEqual(["urgent"]);

      // 2) List + "all" shows KPI tabs and display popover (without duplicate boardGroupBy)
      const kpiGroupList = body.querySelector(`[role="group"][aria-label="${translate("tasks.groupAll")}"]`);
      expect(kpiGroupList).not.toBeNull();
      expect(kpiGroupList!.textContent).toContain("Today");
      const displayTrigger = body.querySelector<HTMLButtonElement>('[data-testid="view-display-trigger"]');
      expect(displayTrigger).not.toBeNull();
      await act(async () => {
        displayTrigger!.click();
        await Promise.resolve();
      });
      expect(body.textContent).toContain(translate("tasks.showCardDetailsToggle"));
      expect(body.textContent).toContain(translate("tasks.bucketCompleted"));
      expect(body.querySelector('[data-testid="view-display-group-by"]')).toBeNull();

      // 3) List + "today" hides showCompletedInAll while keeping showCardDetails
      await handle.rerender(
        <TasksHeaderBar
          activeSavedViewId={null}
          boardGroupBy="schedule"
          canvasWidth="fluid"
          groupFilter="today"
          isReadOnly={false}
          kpiGroups={[{ key: "all", label: "All", count: 3 }, { key: "today", label: "Today", count: 1 }]}
          onApplySavedView={() => undefined}
          onBoardGroupByChange={() => undefined}
          onCanvasWidthChange={() => undefined}
          onCreateSavedView={() => undefined}
          onDeleteSavedView={() => undefined}
          onGroupFilterChange={() => undefined}
          onOpenQuickAdd={() => undefined}
          onShowCardDetailsChange={() => undefined}
          onShowCompletedInAllChange={() => undefined}
          onViewModeChange={() => undefined}
          savedViewDeletePending={false}
          showCardDetails={false}
          showCompletedInAll={false}
          taskSavedViews={[]}
          viewMode="list"
        />,
      );
      const todayDisplayTrigger = body.querySelector<HTMLButtonElement>('[data-testid="view-display-trigger"]');
      expect(todayDisplayTrigger).not.toBeNull();
      await act(async () => {
        todayDisplayTrigger!.click();
        await Promise.resolve();
      });
      expect(body.textContent).toContain(translate("tasks.showCardDetailsToggle"));
      expect(body.textContent).not.toContain(translate("tasks.bucketCompleted"));

      // 4) Board hides list-only display toggles while keeping KPI tabs (and ViewDisplayPopover is omitted when readonly has no footer actions)
      await handle.rerender(
        <TasksHeaderBar
          activeSavedViewId={null}
          boardGroupBy="schedule"
          canvasWidth="fluid"
          groupFilter="all"
          isReadOnly
          kpiGroups={[{ key: "all", label: "All", count: 3 }, { key: "today", label: "Today", count: 1 }]}
          onApplySavedView={() => undefined}
          onBoardGroupByChange={() => undefined}
          onCanvasWidthChange={() => undefined}
          onCreateSavedView={() => undefined}
          onDeleteSavedView={() => undefined}
          onGroupFilterChange={() => undefined}
          onOpenQuickAdd={() => undefined}
          onShowCardDetailsChange={() => undefined}
          onShowCompletedInAllChange={() => undefined}
          onViewModeChange={() => undefined}
          savedViewDeletePending={false}
          showCardDetails={false}
          showCompletedInAll={false}
          taskSavedViews={[]}
          viewMode="board"
        />,
      );
      expect(body.querySelector(`[role="group"][aria-label="${translate("tasks.groupAll")}"]`)).not.toBeNull();
      expect(body.querySelector('[data-testid="view-display-trigger"]')).toBeNull();

      // 5) Agenda hides KPI tabs (and display popover when readonly)
      await handle.rerender(
        <TasksHeaderBar
          activeSavedViewId={null}
          boardGroupBy="schedule"
          canvasWidth="fluid"
          groupFilter="all"
          isReadOnly
          kpiGroups={[{ key: "all", label: "All", count: 3 }, { key: "today", label: "Today", count: 1 }]}
          onApplySavedView={() => undefined}
          onBoardGroupByChange={() => undefined}
          onCanvasWidthChange={() => undefined}
          onCreateSavedView={() => undefined}
          onDeleteSavedView={() => undefined}
          onGroupFilterChange={() => undefined}
          onOpenQuickAdd={() => undefined}
          onShowCardDetailsChange={() => undefined}
          onShowCompletedInAllChange={() => undefined}
          onViewModeChange={() => undefined}
          savedViewDeletePending={false}
          showCardDetails={false}
          showCompletedInAll={false}
          taskSavedViews={[]}
          viewMode="agenda"
        />,
      );
      expect(body.querySelector(`[role="group"][aria-label="${translate("tasks.groupAll")}"]`)).toBeNull();
      expect(body.querySelector('[data-testid="view-display-trigger"]')).toBeNull();

      // 6) Writable board and agenda with 0 saved views hide the shell display popover while exposing the first-view save action
      for (const writableMode of ["board", "agenda"] as const) {
        await handle.rerender(
          <TasksHeaderBar
            activeSavedViewId={null}
            boardGroupBy="schedule"
            canvasWidth="fluid"
            groupFilter="all"
            isReadOnly={false}
            kpiGroups={[{ key: "all", label: "All", count: 3 }]}
            onApplySavedView={() => undefined}
            onBoardGroupByChange={() => undefined}
            onCanvasWidthChange={() => undefined}
            onCreateSavedView={() => undefined}
            onDeleteSavedView={() => undefined}
            onGroupFilterChange={() => undefined}
            onOpenQuickAdd={() => undefined}
            onShowCardDetailsChange={() => undefined}
            onShowCompletedInAllChange={() => undefined}
            onViewModeChange={() => undefined}
            savedViewDeletePending={false}
            showCardDetails={false}
            showCompletedInAll={false}
            taskSavedViews={[]}
            viewMode={writableMode}
          />,
        );
        expect(body.querySelector('[data-testid="view-display-trigger"]')).toBeNull();
        expect(body.querySelector('[data-testid="tasks-save-first-view-trigger"]')).not.toBeNull();
      }
    } finally {
      await handle.unmount();
    }
  });
});
