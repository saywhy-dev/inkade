import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  parseQuickTaskSyntax,
} from "@inkade/core";
import React, { act } from "react";
import { useForm } from "react-hook-form";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  makeTestDoc,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { AgendaAnytimeRail } from "./AgendaAnytimeRail.tsx";
import { TasksQuickAddBar } from "./TasksQuickAddBar.tsx";
import { QuickAddSyntaxPreview } from "./components/QuickAddSyntaxPreview.tsx";
import {
  TaskPriorityButtonsList,
  TaskRecurrenceSelector,
} from "./components/TaskAttributeFields.tsx";
import {
  TaskDateAndTimePickers,
  TaskDurationButtonsGrid,
  TaskScheduleDeadlineField,
  TaskScheduleHeaderRow,
  TaskSlotButtonsGrid,
  TaskTimePresetsRow,
} from "./components/TaskScheduleFields.tsx";
import { TasksBoardColumn } from "./components/TasksBoardColumn.tsx";
import type { BoardColumnDef } from "./tasks-board-helpers.ts";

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
        <TaskPriorityButtonsList
          layout="grid"
          onSelect={(p) => events.push(`prio_grid:${p}`)}
          value="p2"
        />
        <TaskPriorityButtonsList
          layout="list"
          onSelect={(p) => events.push(`prio_list:${p}`)}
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

  test("QuickAddSyntaxPreview, TasksQuickAddBar, AgendaAnytimeRail, and TasksBoardColumn render & submit actions", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_daily"), name: "Daily" });
    const project = makeTestProject({ id: asProjectId("prj_1"), name: "Kernel", keyPrefix: "KRN" });
    const state = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "Todo" });
    const doc = makeTestDoc({ id: asDocumentId("doc_qa_1"), title: "Design Doc" });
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
    const anytimeRef = React.createRef<HTMLDivElement>();

    function QuickAddHarness(): React.ReactElement {
      const form = useForm({ defaultValues: { text: "Ship release !p1 @09:00 30m @weekly" } });
      const inputRef = React.useRef<HTMLInputElement | null>(null);
      const parsed = parseQuickTaskSyntax("Ship release !p1 @09:00 30m @weekly", new Date(2026, 11, 12));
      return (
        <div>
          <QuickAddSyntaxPreview
            hasQuickTokens
            onClearLinkDoc={() => actions.push("clear_link_doc")}
            parsedQuickSyntax={{ ...parsed, scheduledDate: "2026-12-12", dueDate: "2026-12-15" }}
            selectedLinkDoc={doc}
          />
          <QuickAddSyntaxPreview
            hasQuickTokens
            parsedQuickSyntax={{ ...parsed, scheduledDate: null }}
            selectedLinkDoc={null}
          />
          <TasksQuickAddBar
            form={form}
            hasQuickTokens
            inputRef={inputRef}
            isPending={false}
            noteDraft="Notes"
            noteExpanded
            onNoteDraftChange={(md) => actions.push(`note:${md}`)}
            onPresetChange={(p) => actions.push(`preset:${p}`)}
            onSelectProjectId={(id) => actions.push(`proj:${String(id)}`)}
            onSelectSpaceId={(id) => actions.push(`spc:${String(id)}`)}
            onSelectStatusId={(id) => actions.push(`st:${String(id)}`)}
            onSubmit={(e) => {
              e.preventDefault();
              actions.push("qa_submit");
            }}
            onToggleNoteExpanded={() => actions.push("toggle_note")}
            parsedQuickSyntax={parsed}
            projects={[project]}
            quickAddPreset="today"
            selectedProjectId={project.id}
            selectedSpaceId={space.id}
            selectedStatusId={state.id}
            spaces={[space]}
            watchedText="Ship release !p1 @09:00 30m @weekly"
            workflowStates={[state]}
          />
          <AgendaAnytimeRail
            anytimeRef={anytimeRef}
            anytimeTasks={[tAny]}
            isMdUp
            onOpenDetail={(task) => actions.push(`detail:${task.id}`)}
            onQuickAdd={(txt) => actions.push(`rail_add:${txt}`)}
            onToggleComplete={(task, next) => actions.push(`toggle:${task.id}:${String(next)}`)}
            onUpdateSchedule={() => {
              actions.push("rail_sched");
            }}
            readonly={false}
            schedulePendingTaskId={null}
            todayDate="2026-12-12"
          />
          <AgendaAnytimeRail
            anytimeRef={anytimeRef}
            anytimeTasks={[]}
            isMdUp={false}
            onToggleComplete={() => undefined}
            onUpdateSchedule={() => undefined}
            readonly
            schedulePendingTaskId={null}
            todayDate="2026-12-12"
          />
          <TasksBoardColumn
            column={boardCol}
            onDropTask={(id, col) => actions.push(`drop:${id}:${col.id}`)}
            onOpenDetail={(task) => actions.push(`board_detail:${task.id}`)}
            onQuickAdd={(col, text) => actions.push(`board_add:${col.id}:${text}`)}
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
      const clearBtn = preview!.querySelector<HTMLButtonElement>("button");
      await act(async () => {
        clearBtn?.click();
        await Promise.resolve();
      });
      expect(actions).toContain("clear_link_doc");

      const rail = harness.document.body.querySelector('[data-testid="agenda-anytime-rail"]');
      expect(rail).not.toBeNull();
      const railBtn = rail!.querySelector<HTMLButtonElement>('button[type="button"]');
      await act(async () => {
        railBtn?.click();
        await Promise.resolve();
      });
      expect(actions).toContain(`detail:${tAny.id}`);

      const col = harness.document.body.querySelector(`[data-board-column="status:${state.id}"]`);
      expect(col).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
