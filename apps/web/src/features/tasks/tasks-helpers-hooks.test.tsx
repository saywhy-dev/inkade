import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import { t as translate } from "@inkade/i18n";
import React, { act, useState } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { spyOn } from "bun:test";
import { inkadeNotifier, type UndoToastActionOptions } from "../shell/notifier.ts";
import { useTasksListModel } from "./hooks/useTasksListModel.ts";
import { useTasksMutations } from "./useTasksMutations.ts";
import {
  useTaskBatchAndBindingMutations,
  useTaskConvertNoteMutation,
  useTaskQuickAddAndDeleteMutations,
} from "./hooks/useTaskLifecycleMutations.ts";
import {
  buildTaskScheduleDiscretePatch,
  resolveTaskDraftFields,
  useTaskDraftTextFlusher,
  type TaskSaveIndicator,
} from "./hooks/useTaskDraftTextFlusher.ts";
import { useTasksBatchAndKeyboard } from "./hooks/useTasksBatchAndKeyboard.ts";
import { useTasksKeyboardExtras } from "./tasks-keyboard-extras.ts";
import { ShellShortcutsBridge } from "../../components/shell/ShellShortcutsBridge.tsx";
import {
  buildTasksBoardColumns,
  computeBoardDropSchedulePatch,
  resolveQuickAddColumnContextDefaults,
} from "./tasks-board-helpers.ts";
import {
  buildQuickAddCreateInput,
  buildScheduleUpdateInput,
  convertTaskNoteToDocument,
  renderConvertNoteToastLink,
  resolveScheduleUpdateToastMessage,
  resolveTaskArticleDisplayTitle,
  undoTaskNoteConversion,
} from "./tasks-mutation-helpers.ts";

describe("tasks-mutation-helpers & tasks-board-helpers", () => {
  const space = makeTestSpace({ id: asSpaceId("spc_daily"), slug: "daily", name: "Daily" });
  const prjA = makeTestProject({ id: asProjectId("prj_a"), name: "Alpha", keyPrefix: "ALP" });
  const prjB = makeTestProject({ id: asProjectId("prj_b"), name: "Beta", keyPrefix: "BET" });
  const stTodo = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "Todo", category: "unstarted", position: 0 });
  const stDone = makeTestWorkflowState({ id: asWorkflowStateId("wfs_done"), name: "Done", category: "completed", position: 1 });

  test("buildQuickAddCreateInput, buildScheduleUpdateInput, toast formatting, and convertTaskNoteToDocument round-trip", async () => {
    const todayStr = "2026-12-12";
    const tomorrowStr = "2026-12-13";
    const baseOpts = {
      rawText: "Write V2 release notes !p1 #release @10:00 30m",
      descriptionMarkdown: "  Include gate metrics  ",
      todayStr,
      tomorrowStr,
      quickAddPreset: "tonight" as const,
      spaceFilter: space.id,
      spaces: [space],
    };

    const tonightInput = buildQuickAddCreateInput({ ...baseOpts, rawText: "Review specs" });
    expect(tonightInput.scheduledDate).toBe(todayStr);
    expect(tonightInput.scheduledSlot).toBe("evening");

    const tomorrowInput = buildQuickAddCreateInput({
      ...baseOpts,
      rawText: "Draft changelog",
      quickAddPreset: "tomorrow",
    });
    expect(tomorrowInput.scheduledDate).toBe(tomorrowStr);

    const anytimeInput = buildQuickAddCreateInput({
      ...baseOpts,
      rawText: "Backlog cleanup",
      quickAddPreset: "anytime",
      contextDefaults: { priority: "p3" },
      projectId: prjA.id,
      statusId: stTodo.id,
    });
    expect(anytimeInput.scheduledDate).toBeNull();
    expect(anytimeInput.priority).toBe("p3");
    expect(anytimeInput.projectId).toBe(prjA.id);

    const parsedInput = buildQuickAddCreateInput(baseOpts);
    expect(parsedInput.priority).toBe("p1");
    expect(parsedInput.scheduledStartMin).toBe(600);
    expect(parsedInput.durationMin).toBe(30);

    const schedPatch = buildScheduleUpdateInput({
      scheduledDate: "2026-12-15",
      scheduledStartMin: 840,
      durationMin: 45,
      priority: null,
      recurrenceRule: "weekly",
      dueDate: "2026-12-20",
      statusId: stTodo.id,
      projectId: prjA.id,
    });
    expect(schedPatch.scheduledSlot).toBe("afternoon");
    expect(schedPatch.priority).toBe("none");

    expect(resolveScheduleUpdateToastMessage({ scheduledDate: null }, todayStr, translate)).toBe(
      translate("tasks.whenClearToAnytime"),
    );
    expect(resolveScheduleUpdateToastMessage({ scheduledDate: todayStr }, todayStr, translate)).toBe(
      translate("tasks.rescheduledToast"),
    );
    expect(resolveScheduleUpdateToastMessage({ scheduledDate: tomorrowStr }, todayStr, translate)).toBe(
      translate("tasks.whenRescheduledToast", { date: tomorrowStr }),
    );
    expect(resolveScheduleUpdateToastMessage({ priority: "p2" }, todayStr, translate)).toBe(
      translate("tasks.boardPriorityUpdatedToast"),
    );
    expect(resolveScheduleUpdateToastMessage({ durationMin: 15 }, todayStr, translate)).toBe(
      translate("tasks.boardRescheduledToast"),
    );

    const doc = makeTestDoc({ id: asDocumentId("doc_conv_1"), title: "Task Note Doc" });
    expect(resolveTaskArticleDisplayTitle(doc, "Untitled")).toBe("Task Note Doc");

    const task = makeTestTask({
      id: asTaskId("tsk_conv_1"),
      spaceId: space.id,
      title: "Convert me",
      descriptionMarkdown: "Detailed note body",
    });
    const requests: string[] = [];
    const client = createTestInkadeClient((url, init) => {
      const path = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url).pathname;
      requests.push(`${init?.method ?? "GET"} ${path}`);
      if (path === "/api/v1/documents" && init?.method === "POST") {
        return Promise.resolve(new Response(JSON.stringify({ document: doc }), { status: 201 }));
      }
      if (path.startsWith("/api/v1/tasks/")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ task: { ...task, descriptionMarkdown: "[[Task Note Doc]]" } }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    let blankNoteRejected = false;
    try {
      await convertTaskNoteToDocument({
        client,
        spaces: [space],
        task,
        noteMarkdown: "   ",
        t: translate,
      });
    } catch {
      blankNoteRejected = true;
    }
    expect(blankNoteRejected).toBe(true);

    const converted = await convertTaskNoteToDocument({
      client,
      spaces: [space],
      task,
      noteMarkdown: "Detailed note body",
      t: translate,
    });
    expect(converted.article.id).toBe(doc.id);
    expect(converted.wikilinkSnippet).toContain("Task Note Doc");

    await undoTaskNoteConversion({ client, result: converted });
    expect(requests.some((r) => r.includes("/api/v1/documents/"))).toBe(true);
    expect(requests.some((r) => r.includes("/api/v1/entity-links"))).toBe(true);

    let closed = false;
    const navState: { openedDocId: string | null } = { openedDocId: null };
    const nav = {
      openDocument: (id: string) => {
        navState.openedDocId = id;
      },
    } as unknown as AppNavigationAdapter;
    const btnEl = renderConvertNoteToastLink({
      label: "Open",
      close: () => {
        closed = true;
      },
      navigation: nav,
      articleId: doc.id,
    });
    (btnEl.props as { readonly onClick: () => void }).onClick();
    expect(closed).toBe(true);
    expect(navState.openedDocId).toBe(doc.id);
  });

  test("buildTasksBoardColumns, computeBoardDropSchedulePatch, and resolveQuickAddColumnOptions cover all group modes", () => {
    const todayDate = "2026-12-12";
    const tOverdue = makeTestTask({
      id: asTaskId("tsk_b_over"),
      statusId: stTodo.id,
      projectId: prjA.id,
      priority: "p1",
      scheduledDate: "2026-12-10",
    });
    const tToday = makeTestTask({
      id: asTaskId("tsk_b_today"),
      statusId: stTodo.id,
      projectId: prjB.id,
      priority: "p2",
      scheduledDate: todayDate,
    });
    const tTomorrow = makeTestTask({
      id: asTaskId("tsk_b_tom"),
      statusId: stDone.id,
      projectId: null,
      priority: "none",
      scheduledDate: "2026-12-13",
    });
    const tAnytime = makeTestTask({
      id: asTaskId("tsk_b_any"),
      statusId: stTodo.id,
      projectId: null,
      priority: "p4",
      scheduledDate: null,
    });
    const tasks = [tOverdue, tToday, tTomorrow, tAnytime];

    const statusCols = buildTasksBoardColumns({
      tasks,
      groupBy: "status",
      todayDate,
      t: translate,
      workflowStates: [stTodo, stDone],
    });
    expect(statusCols.map((c) => c.id)).toEqual([`status:${stTodo.id}`, `status:${stDone.id}`]);
    expect(computeBoardDropSchedulePatch(tToday, statusCols[1]!, "status", todayDate)).toEqual({
      statusId: stDone.id,
    });
    expect(computeBoardDropSchedulePatch(tToday, statusCols[0]!, "status", todayDate)).toBeNull();

    const projectCols = buildTasksBoardColumns({
      tasks,
      groupBy: "project",
      todayDate,
      t: translate,
      projects: [prjA, prjB],
    });
    expect(projectCols.map((c) => c.id)).toEqual([`project:${prjA.id}`, `project:${prjB.id}`, "project:none"]);
    expect(computeBoardDropSchedulePatch(tToday, projectCols[2]!, "project", todayDate)).toEqual({
      projectId: null,
    });
    expect(computeBoardDropSchedulePatch(tAnytime, projectCols[2]!, "project", todayDate)).toBeNull();

    const priorityCols = buildTasksBoardColumns({
      tasks,
      groupBy: "priority",
      todayDate,
      t: translate,
    });
    expect(priorityCols).toHaveLength(5);
    expect(computeBoardDropSchedulePatch(tAnytime, priorityCols[0]!, "priority", todayDate)).toEqual({
      priority: "p1",
    });
    expect(computeBoardDropSchedulePatch(tOverdue, priorityCols[0]!, "priority", todayDate)).toBeNull();

    const scheduleCols = buildTasksBoardColumns({
      tasks,
      groupBy: "schedule",
      todayDate,
      t: translate,
    });
    expect(scheduleCols.map((c) => c.id)).toEqual([
      "schedule:overdue",
      "schedule:today",
      "schedule:upcoming",
      "schedule:anytime",
    ]);
    const todayCol = scheduleCols[1]!;
    const upcomingCol = scheduleCols[2]!;
    const anytimeCol = scheduleCols[3]!;
    expect(computeBoardDropSchedulePatch(tTomorrow, upcomingCol, "schedule", todayDate)).toBeNull();
    expect(computeBoardDropSchedulePatch(tAnytime, todayCol, "schedule", todayDate)).toEqual({
      scheduledDate: todayDate,
    });
    expect(computeBoardDropSchedulePatch(tToday, anytimeCol, "schedule", todayDate)).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });

    const otherSpaceId = asSpaceId("spc_other");
    const prjAInDaily = makeTestProject({ id: prjA.id, spaceId: space.id, name: "Alpha", keyPrefix: "ALP" });
    const prjBInDaily = makeTestProject({ id: prjB.id, spaceId: space.id, name: "Beta", keyPrefix: "BET" });
    const prjCInOther = makeTestProject({ id: asProjectId("prj_c"), spaceId: otherSpaceId, name: "Gamma", keyPrefix: "GAM" });
    const stPrjA = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_rev_a"),
      scopeType: "project",
      scopeId: prjAInDaily.id,
      name: "In Review",
      category: "started",
      position: 0,
    });
    const stPrjB = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_rev_b"),
      scopeType: "project",
      scopeId: prjBInDaily.id,
      name: "In Review",
      category: "started",
      position: 1,
    });
    const stPrjC = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_rev_c"),
      scopeType: "project",
      scopeId: prjCInOther.id,
      name: "In Review",
      category: "started",
      position: 2,
    });
    const stSpaceOther = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_spc_other"),
      scopeType: "space",
      scopeId: otherSpaceId,
      name: "Triage",
      category: "unstarted",
      position: 3,
    });
    const scopedCols = buildTasksBoardColumns({
      tasks: [],
      groupBy: "status",
      todayDate,
      t: translate,
      workflowStates: [stPrjA, stPrjB, stPrjC, stSpaceOther],
      projects: [prjAInDaily, prjBInDaily, prjCInOther],
    });
    expect(scopedCols[0]?.title).toBe("In Review · ALP");
    expect(scopedCols[1]?.title).toBe("In Review · BET");
    expect(scopedCols[2]?.title).toBe("In Review · GAM");
    expect(scopedCols[0]?.targetProjectId).toBe(prjAInDaily.id);
    expect(scopedCols[0]?.targetProjectSpaceId).toBe(space.id);
    expect(scopedCols[3]?.targetSpaceId).toBe(otherSpaceId);
    expect(resolveQuickAddColumnContextDefaults(scopedCols[0]!)).toEqual({
      workflowStateId: stPrjA.id,
      projectId: prjAInDaily.id,
    });
    expect(resolveQuickAddColumnContextDefaults(scopedCols[3]!)).toEqual({
      workflowStateId: stSpaceOther.id,
      spaceId: otherSpaceId,
    });
    const quickAddInput = buildQuickAddCreateInput({
      rawText: "Review PR",
      dismissedTokenIds: [],
      contextDefaults: resolveQuickAddColumnContextDefaults(scopedCols[0]!),
      todayStr: todayDate,
      tomorrowStr: "2026-12-13",
      quickAddPreset: "today",
      spaceFilter: space.id,
      spaces: [space],
    });
    expect(quickAddInput.projectId).toBe(prjAInDaily.id);
    expect(quickAddInput.statusId).toBe(stPrjA.id);

    const taskInB = makeTestTask({
      id: asTaskId("tsk_b_same_spc"),
      spaceId: space.id,
      projectId: prjBInDaily.id,
      statusId: stPrjB.id,
    });
    expect(computeBoardDropSchedulePatch(taskInB, scopedCols[0]!, "status", todayDate)).toEqual({
      statusId: stPrjA.id,
      projectId: prjAInDaily.id,
    });
    expect(computeBoardDropSchedulePatch(taskInB, scopedCols[2]!, "status", todayDate)).toBeNull();
    expect(computeBoardDropSchedulePatch(taskInB, scopedCols[3]!, "status", todayDate)).toBeNull();

    // A bare time inherits the surrounding context date instead of collapsing to "today"...
    const implicitMorning = buildQuickAddCreateInput({
      rawText: "Call Alex @09:00",
      todayStr: todayDate,
      tomorrowStr: "2026-12-13",
      quickAddPreset: "today",
      contextDefaults: { scheduledDate: "2026-12-15" },
      spaceFilter: space.id,
      spaces: [space],
    });
    expect(implicitMorning.scheduledDate).toBe("2026-12-15");
    expect(implicitMorning.scheduledStartMin).toBe(540);

    // ...while an explicit `@today` token in an Anytime column still wins for the day.
    const explicitToday = buildQuickAddCreateInput({
      rawText: "Pay rent @today",
      todayStr: todayDate,
      tomorrowStr: "2026-12-13",
      quickAddPreset: "today",
      contextDefaults: resolveQuickAddColumnContextDefaults(anytimeCol),
      spaceFilter: space.id,
      spaces: [space],
    });
    expect(explicitToday.scheduledDate).toBe(todayDate);
    expect(explicitToday.title).toBe("Pay rent");

    // Multi-day month drag selection forwards scheduledDate + scheduledEndDate
    const multiDayInput = buildQuickAddCreateInput({
      rawText: "Offsite Sprint",
      todayStr: todayDate,
      tomorrowStr: "2026-12-13",
      quickAddPreset: "today",
      contextDefaults: {
        scheduledDate: "2026-12-11",
        scheduledStartMin: null,
        scheduledSlot: null,
        durationMin: null,
      },
      scheduledEndDate: "2026-12-13",
      spaceFilter: space.id,
      spaces: [space],
    });
    expect(multiDayInput.scheduledDate).toBe("2026-12-11");
    expect(multiDayInput.scheduledEndDate).toBe("2026-12-13");
    expect(multiDayInput.title).toBe("Offsite Sprint");
  });
});

describe("tasks hooks: batch/keyboard, draft flusher, and lifecycle mutations", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("useTasksBatchAndKeyboard handles j/k navigation, space toggle, x/Shift+x batch select, s/d/Enter/n/Escape", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const t1 = makeTestTask({ id: asTaskId("tsk_k1"), title: "First" });
    const t2 = makeTestTask({ id: asTaskId("tsk_k2"), title: "Second" });
    const t3 = makeTestTask({ id: asTaskId("tsk_k3"), title: "Third" });
    const tasks = [t1, t2, t3];

    const toggled: Array<{ id: TaskId; done: boolean }> = [];
    const jumped: TaskId[] = [];
    const opened: TaskId[] = [];
    const scrolled: TaskId[] = [];
    let latest: {
      readonly selectedTaskId: TaskId | null;
      readonly selectedIdsArray: readonly TaskId[];
      readonly detailTask: TaskRecord | null;
      readonly whenOpenTaskId: TaskId | null;
      readonly dispatchTarget: DispatchAdeTarget | null;
    } | null = null;

    function Probe(): React.ReactElement {
      const [selectedTaskId, setSelectedTaskId] = useState<TaskId | null>(null);
      const [selectedBatchIds, setSelectedBatchIds] = useState<ReadonlySet<TaskId>>(new Set());
      const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
      const [whenOpenTaskId, setWhenOpenTaskId] = useState<TaskId | null>(null);
      const rowRefs = React.useRef(new Map<TaskId, HTMLDivElement>());
      const scrollToTaskIdRef = React.useRef<((id: TaskId) => void) | null>((id) => {
        scrolled.push(id);
      });

      const res = useTasksBatchAndKeyboard({
        isReadOnly: false,
        keyboardEnabled: true,
        allTasks: tasks,
        visibleOrderedTasks: tasks,
        dispatchTarget,
        whenOpenTaskId,
        selectedTaskId,
        setSelectedTaskId,
        selectedBatchIds,
        setSelectedBatchIds,
        detailTaskId: t2.id,
        clearBatchSelection: () => setSelectedBatchIds(new Set()),
        rowRefs,
        scrollToTaskIdRef,
        setDispatchTarget,
        onOpenQuickAdd: () => undefined,
        setWhenOpenTaskId,
        onToggleComplete: (task, nextCompleted) => toggled.push({ id: task.id, done: nextCompleted }),
        onJumpToContext: (task) => jumped.push(task.id),
        onOpenDetail: (task) => opened.push(task.id),
      });

      latest = {
        selectedTaskId: res.selectedTaskId,
        selectedIdsArray: res.selectedIdsArray,
        detailTask: res.detailTask,
        whenOpenTaskId,
        dispatchTarget,
      };
      return <div />;
    }

    const handle = await renderWithApp(<Probe />, {
      container: harness.container,
      hotkeyScopes: ["shell", "workspace", "view:tasks"],
    });
    try {
      expect(latest!.detailTask?.id).toBe(t2.id);

      const fireKey = async (key: string, init: KeyboardEventInit = {}) => {
        await act(async () => {
          document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
          await Promise.resolve();
        });
      };

      await fireKey("j");
      expect(latest!.selectedTaskId).toBe(t1.id);
      await fireKey("x");
      expect(latest!.selectedIdsArray).toEqual([t1.id]);

      await fireKey("j");
      await fireKey("ArrowDown");
      expect(latest!.selectedTaskId).toBe(t3.id);
      await fireKey("x", { shiftKey: true });
      expect(new Set(latest!.selectedIdsArray)).toEqual(new Set([t1.id, t2.id, t3.id]));

      await fireKey("k");
      expect(latest!.selectedTaskId).toBe(t2.id);
      await fireKey(" ");
      expect(toggled).toEqual([{ id: t2.id, done: true }]);

      await fireKey("s");
      expect(latest!.whenOpenTaskId).toBe(t2.id);
      await fireKey("s");
      expect(latest!.whenOpenTaskId).toBeNull();

      await fireKey("Enter");
      expect(opened).toEqual([t2.id]);
      await fireKey("Enter", { shiftKey: true });
      expect(jumped).toEqual([t2.id]);

      await fireKey("d");
      expect(latest!.dispatchTarget?.target.entityId).toBe(t2.id);
      await fireKey("Escape");
      expect(latest!.dispatchTarget?.target.entityId).toBe(t2.id);

      await act(async () => {
        // Clear dispatch target by remounting clean batch escape check
      });
    } finally {
      await handle.unmount();
    }
  });

  test("Tasks keyboard lets g d / g p navigation chords win while single d / p keep dispatch and priority actions", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const t1 = makeTestTask({ id: asTaskId("tsk_chord_1"), title: "Chord Task" });
    const navigated: string[] = [];
    const priorityOpened: TaskId[] = [];
    let latest: {
      readonly dispatchTarget: DispatchAdeTarget | null;
    } | null = null;

    function Probe(): React.ReactElement {
      const [selectedTaskId, setSelectedTaskId] = useState<TaskId | null>(null);
      const [selectedBatchIds, setSelectedBatchIds] = useState<ReadonlySet<TaskId>>(new Set());
      const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
      const [whenOpenTaskId, setWhenOpenTaskId] = useState<TaskId | null>(null);
      const rowRefs = React.useRef(new Map<TaskId, HTMLDivElement>());
      const scrollToTaskIdRef = React.useRef<((id: TaskId) => void) | null>(null);
      const res = useTasksBatchAndKeyboard({
        isReadOnly: false,
        keyboardEnabled: true,
        allTasks: [t1],
        visibleOrderedTasks: [t1],
        dispatchTarget,
        whenOpenTaskId,
        selectedTaskId,
        setSelectedTaskId,
        selectedBatchIds,
        setSelectedBatchIds,
        detailTaskId: null,
        clearBatchSelection: () => setSelectedBatchIds(new Set()),
        rowRefs,
        scrollToTaskIdRef,
        setDispatchTarget,
        onOpenQuickAdd: () => undefined,
        setWhenOpenTaskId,
        onToggleComplete: () => undefined,
        onJumpToContext: () => undefined,
        onOpenDetail: () => undefined,
      });
      useTasksKeyboardExtras({
        enabled: true,
        isReadOnly: false,
        dispatchOpen: dispatchTarget !== null,
        visibleOrderedTasks: [t1],
        activeTaskId: res.selectedTaskId,
        onOpenPriorityPicker: (task) => priorityOpened.push(task.id),
      });
      latest = { dispatchTarget };
      return <div />;
    }

    const handle = await renderWithApp(
      <>
        <ShellShortcutsBridge
          enableWorkspaceTabs={false}
          hideQuickCapture
          isDesktop={false}
          isSettingsRoute={false}
          onNavigate={(to) => navigated.push(to)}
          onNavigateRawPath={(path) => navigated.push(path)}
          onOpenQuickCapture={() => undefined}
          onOpenShortcuts={() => undefined}
          onSetSidebarCollapsed={() => undefined}
          onToggleCommandPalette={() => undefined}
          onToggleRightRail={() => undefined}
          onToggleSettingsModal={() => undefined}
          pathname="/tasks"
          searchStr=""
          sidebarCollapsed={false}
        />
        <Probe />
      </>,
      { container: harness.container, hotkeyScopes: ["shell", "workspace", "view:tasks"] },
    );
    try {
      const fire = async (key: string) => {
        await act(async () => {
          document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
          await Promise.resolve();
        });
      };
      await fire("g");
      await fire("d");
      expect(navigated).toEqual(["/daily"]);
      expect(latest!.dispatchTarget).toBeNull();

      await fire("g");
      await fire("p");
      expect(navigated).toEqual(["/daily", "/projects"]);
      expect(priorityOpened).toEqual([]);

      await fire("p");
      expect(priorityOpened).toEqual([t1.id]);
      await fire("d");
      expect(latest!.dispatchTarget?.target.entityId).toBe(t1.id);
    } finally {
      await handle.unmount();
    }
  });

  test("useTaskDraftTextFlusher + helpers flush dirty drafts, handle rollback errors, and reset on task change", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const t1 = makeTestTask({
      id: asTaskId("tsk_fl_1"),
      title: "Original title",
      descriptionMarkdown: "Initial body",
      scheduledDate: "2026-12-12",
      scheduledStartMin: 540,
      durationMin: 30,
    });
    const t2 = makeTestTask({ id: asTaskId("tsk_fl_2"), title: "Second task" });

    expect(
      resolveTaskDraftFields(
        t1,
        { taskId: t1.id, title: "Draft T", descriptionMarkdown: "Draft B" },
        { taskId: t1.id, patch: { priority: "p1" } },
      ),
    ).toMatchObject({ titleDraft: "Draft T", noteDraft: "Draft B", priorityDraft: "p1", startTimeDraft: "09:00" });

    expect(
      buildTaskScheduleDiscretePatch({
        task: t1,
        todayDate: "2026-12-12",
        scheduledDateDraft: "2026-12-12",
        startTimeDraft: "09:00",
        durationDraft: 30,
        next: { date: "" },
      }),
    ).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledStartMin: null,
      scheduledSlot: null,
      durationMin: null,
    });

    expect(
      buildTaskScheduleDiscretePatch({
        task: t1,
        todayDate: "2026-12-12",
        scheduledDateDraft: "",
        startTimeDraft: "",
        durationDraft: null,
        next: { time: "19:30", duration: 45 },
      }),
    ).toEqual({
      scheduledDate: "2026-12-12",
      scheduledStartMin: 1170,
      scheduledSlot: "evening",
      durationMin: 45,
    });

    const savedPatches: UpdateTaskInput[] = [];
    let shouldFail = false;
    const stateBox: {
      save: TaskSaveIndicator;
      error: { readonly taskId: TaskId; readonly message: string } | null;
    } = { save: "idle", error: null };
    let api: ReturnType<typeof useTaskDraftTextFlusher> | null = null;

    function FlusherProbe({ activeTask }: { readonly activeTask: TaskRecord }): null {
      const [saveIndicator, setSaveIndicator] = useState<TaskSaveIndicator>("idle");
      const [actionErrorState, setActionErrorState] = useState<{ readonly taskId: TaskId; readonly message: string } | null>(null);
      stateBox.save = saveIndicator;
      stateBox.error = actionErrorState;
      api = useTaskDraftTextFlusher({
        task: activeTask,
        open: true,
        readonly: false,
        t: translate,
        onSave: (_t, patch) => {
          if (shouldFail) return Promise.reject(new Error("save boom"));
          savedPatches.push(patch);
          return Promise.resolve();
        },
        setSaveIndicator,
        setActionErrorState,
      });
      return null;
    }

    const handle = await renderWithApp(<FlusherProbe activeTask={t1} />, { container: harness.container });
    try {
      api!.titleDraftRef.current = "Updated title";
      api!.noteDraftRef.current = "Updated body";
      api!.titleDirtyRef.current = true;
      api!.noteDirtyRef.current = true;
      await act(async () => {
        api!.flushPendingTextEdits();
        await Promise.resolve();
      });
      expect(savedPatches).toEqual([{ title: "Updated title", descriptionMarkdown: "Updated body" }]);
      expect(stateBox.save).toBe("saved");

      shouldFail = true;
      api!.titleDraftRef.current = "Failed edit";
      api!.titleDirtyRef.current = true;
      await act(async () => {
        api!.flushPendingTextEdits();
        await Promise.resolve();
      });
      expect(stateBox.save).toBe("error");
      expect(stateBox.error?.message).toBe("Failed to save changes. Check your connection and retry.");
      expect(stateBox.error?.message).not.toContain("save boom");
      expect(api!.titleDirtyRef.current).toBe(true);

      shouldFail = false;
      api!.scheduleTextAutosave();
      await handle.rerender(<FlusherProbe activeTask={t2} />);
      expect(savedPatches.some((p) => p.title === "Failed edit")).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  test("useTaskLifecycleMutations wires batch update, markBindingRead, quickAdd, deleteTask, and convertNote", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_daily"), slug: "daily", name: "Daily" });
    const createdTask = makeTestTask({ id: asTaskId("tsk_lc_new"), scheduledDate: "2026-12-12" });
    const doc = makeTestDoc({ id: asDocumentId("doc_lc_1"), title: "Converted" });
    const requests: string[] = [];

    const client = createTestInkadeClient((url, init) => {
      const path = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url).pathname;
      const method = init?.method ?? "GET";
      requests.push(`${method} ${path}`);
      if (path === "/api/v1/tasks/batch") {
        return Promise.resolve(new Response(JSON.stringify({ updated: [createdTask] }), { status: 200 }));
      }
      if (path === "/api/v1/tasks" && method === "POST") {
        return Promise.resolve(new Response(JSON.stringify({ task: createdTask }), { status: 201 }));
      }
      if (path === "/api/v1/documents" && method === "POST") {
        return Promise.resolve(new Response(JSON.stringify({ document: doc }), { status: 201 }));
      }
      if (path.startsWith("/api/v1/tasks/")) {
        return Promise.resolve(new Response(JSON.stringify({ task: createdTask }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const createdOut: TaskRecord[] = [];
    let cleared = 0;
    let hooks: {
      batchUpdateMutation: ReturnType<typeof useTaskBatchAndBindingMutations>["batchUpdateMutation"];
      markBindingReadMutation: ReturnType<typeof useTaskBatchAndBindingMutations>["markBindingReadMutation"];
      quickAddMutation: ReturnType<typeof useTaskQuickAddAndDeleteMutations>["quickAddMutation"];
      deleteTaskMutation: ReturnType<typeof useTaskQuickAddAndDeleteMutations>["deleteTaskMutation"];
      convertNote: ReturnType<typeof useTaskConvertNoteMutation>;
    } | null = null;

    function LifecycleProbe(): null {
      const batch = useTaskBatchAndBindingMutations({
        t: translate,
        isReadOnly: false,
        onClearBatchSelection: () => {
          cleared += 1;
        },
      });
      const qa = useTaskQuickAddAndDeleteMutations({
        t: translate,
        isReadOnly: false,
        todayStr: "2026-12-12",
        tomorrowStr: "2026-12-13",
        quickAddPreset: "today",
        spaceFilter: space.id,
        projectFilter: null,
        spaces: [space],
        onCreatedTask: (task) => createdOut.push(task),
      });
      const convertNote = useTaskConvertNoteMutation({
        t: translate,
        isReadOnly: false,
        spaces: [space],
        navigation: { openDocument: () => undefined } as unknown as AppNavigationAdapter,
      });
      hooks = { ...batch, ...qa, convertNote };
      return null;
    }

    const handle = await renderWithApp(<LifecycleProbe />, {
      container: harness.container,
      client,
    });
    try {
      await act(async () => {
        await hooks!.batchUpdateMutation.mutateAsync({
          taskIds: [createdTask.id],
          completed: true,
        });
        await hooks!.markBindingReadMutation.mutateAsync(asThreadBindingId("bnd_1"));
        hooks!.quickAddMutation.mutate({ rawText: "Buy milk" });
        await new Promise((r) => setTimeout(r, 20));
        await hooks!.deleteTaskMutation.mutateAsync(createdTask);
        await hooks!.convertNote.mutateAsync({ task: createdTask, noteMarkdown: "Note text" });
      });

      expect(cleared).toBe(1);
      expect(createdOut).toHaveLength(1);
      expect(requests).toContain("POST /api/v1/tasks/batch");
      expect(requests).toContain("DELETE /api/v1/tasks/tsk_lc_new");
      expect(requests).toContain("POST /api/v1/documents");
    } finally {
      await handle.unmount();
    }
  });

  test("Task 1.2 withUndo triggers 5s undo for delete, batch update snapshot rollback, and task completion", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_undo"), slug: "undo", name: "Undo" });
    const taskA = makeTestTask({
      id: asTaskId("tsk_undo_a"),
      spaceId: space.id,
      title: "Task Alpha",
      priority: "p3",
      completedAt: null,
      scheduledDate: "2026-12-12",
      version: 2,
    });
    const taskB = makeTestTask({
      id: asTaskId("tsk_undo_b"),
      spaceId: space.id,
      title: "Task Beta",
      priority: "p2",
      completedAt: "2026-12-12T00:00:00.000Z",
      scheduledDate: null,
      version: 5,
    });

    const capturedUndo: UndoToastActionOptions[] = [];
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((opts) => {
      capturedUndo.push(opts);
      return "toast_undo";
    });

    const patchPayloads: Array<{ path: string; body: Record<string, unknown> }> = [];
    const createPayloads: Array<Record<string, unknown>> = [];
    const restorePaths: string[] = [];
    const completePayloads: Array<Record<string, unknown>> = [];

    const client = createTestInkadeClient((url, init) => {
      const path = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url).pathname;
      const method = init?.method ?? "GET";
      const parsed = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      if (path === "/api/v1/tasks/batch" && method === "POST") {
        return Promise.resolve(
          new Response(JSON.stringify({ updated: [{ ...taskA, priority: "p1" }, { ...taskB, priority: "p1" }] }), {
            status: 200,
          }),
        );
      }
      if (path.endsWith("/restore") && method === "POST") {
        restorePaths.push(path);
        return Promise.resolve(new Response(JSON.stringify({ task: taskA }), { status: 200 }));
      }
      if (path.endsWith("/complete") && method === "POST") {
        completePayloads.push(parsed);
        return Promise.resolve(
          new Response(JSON.stringify({ task: { ...taskA, completed: Boolean(parsed.completed), version: 3 } }), {
            status: 200,
          }),
        );
      }
      if (path === "/api/v1/tasks" && method === "POST") {
        createPayloads.push(parsed);
        return Promise.resolve(new Response(JSON.stringify({ task: taskA }), { status: 201 }));
      }
      if (path.startsWith("/api/v1/tasks/") && method === "PATCH") {
        patchPayloads.push({ path, body: parsed });
        return Promise.resolve(new Response(JSON.stringify({ task: taskA }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true, tasks: [] }), { status: 200 }));
    });

    let batchApi: ReturnType<typeof useTaskBatchAndBindingMutations> | null = null;
    let qaApi: ReturnType<typeof useTaskQuickAddAndDeleteMutations> | null = null;
    let tasksMutationsApi: ReturnType<typeof useTasksMutations> | null = null;

    function UndoProbe(): null {
      const qc = useQueryClient();
      React.useEffect(() => {
        qc.setQueryData(inkadeQueryKeys.tasks({ includeCompleted: true }), {
          pages: [{ tasks: [taskA, taskB], hasMore: false }],
          pageParams: [undefined],
        });
      }, [qc]);
      batchApi = useTaskBatchAndBindingMutations({
        t: translate,
        isReadOnly: false,
        onClearBatchSelection: () => undefined,
      });
      qaApi = useTaskQuickAddAndDeleteMutations({
        t: translate,
        isReadOnly: false,
        todayStr: "2026-12-12",
        tomorrowStr: "2026-12-13",
        quickAddPreset: "today",
        spaceFilter: space.id,
        projectFilter: null,
        spaces: [space],
        onCreatedTask: () => undefined,
      });
      tasksMutationsApi = useTasksMutations({
        t: translate,
        isReadOnly: false,
        todayStr: "2026-12-12",
        tomorrowStr: "2026-12-13",
        quickAddPreset: "today",
        spaceFilter: space.id,
        projectFilter: null,
        spaces: [space],
        navigation: { openDocument: () => undefined } as unknown as AppNavigationAdapter,
        onCreatedTask: () => undefined,
        onClearBatchSelection: () => undefined,
      });
      return null;
    }

    const handle = await renderWithApp(<UndoProbe />, { container: harness.container, client });
    try {
      // 1) Batch update snapshot rollback
      await act(async () => {
        await batchApi!.batchUpdateMutation.mutateAsync({
          taskIds: [taskA.id, taskB.id],
          priority: "p1",
        });
      });
      expect(capturedUndo).toHaveLength(1);
      expect(capturedUndo[0]?.timeout).toBe(5000);
      await act(async () => {
        await capturedUndo[0]!.onUndo();
      });
      expect(patchPayloads).toEqual([
        { path: `/api/v1/tasks/${taskA.id}`, body: { priority: "p3" } },
        { path: `/api/v1/tasks/${taskB.id}`, body: { priority: "p2" } },
      ]);

      // 2) Soft delete task -> undo restores original task ID via POST /tasks/:id/restore without recreating
      await act(async () => {
        await qaApi!.deleteTaskMutation.mutateAsync(taskA);
      });
      expect(capturedUndo).toHaveLength(2);
      expect(capturedUndo[1]?.timeout).toBe(5000);
      await act(async () => {
        await capturedUndo[1]!.onUndo();
      });
      expect(restorePaths).toEqual([`/api/v1/tasks/${taskA.id}/restore`]);
      expect(createPayloads).toEqual([]);

      // 3) Complete task -> undo uncompletes
      await act(async () => {
        tasksMutationsApi!.toggleTodoMutation.mutate({ task: taskA, nextCompleted: true });
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(capturedUndo).toHaveLength(3);
      expect(capturedUndo[2]?.timeout).toBe(5000);
      await act(async () => {
        await capturedUndo[2]!.onUndo();
      });
      expect(completePayloads.some((p) => p.completed === true)).toBe(true);
      expect(completePayloads.some((p) => p.completed === false)).toBe(true);
    } finally {
      undoSpy.mockRestore();
      await handle.unmount();
    }
  });

  test("useTasksListModel enforces spaceFilter + tagFilter and decouples KPI stats from active groupFilter", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const spaceA = makeTestSpace({ id: asSpaceId("spc_lm_a"), name: "Alpha" });
    const spaceB = makeTestSpace({ id: asSpaceId("spc_lm_b"), name: "Beta" });
    const todayAlpha = makeTestTask({
      id: asTaskId("tsk_lm_1"),
      spaceId: spaceA.id,
      title: "Today Alpha",
      tags: ["ops"],
      scheduledDate: "2026-12-12",
    });
    const anytimeAlpha = makeTestTask({
      id: asTaskId("tsk_lm_2"),
      spaceId: spaceA.id,
      title: "Anytime Alpha",
      tags: ["ops"],
      scheduledDate: null,
    });
    const todayBeta = makeTestTask({
      id: asTaskId("tsk_lm_3"),
      spaceId: spaceB.id,
      title: "Today Beta",
      tags: ["design"],
      scheduledDate: "2026-12-12",
    });

    const client = createTestInkadeClient((url) => {
      const parsedUrl = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url);
      if (parsedUrl.pathname === "/api/v1/tasks/stats") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              stats: {
                open: 2,
                completed: 0,
                total: 2,
                completionPercent: 0,
                today: 1,
                overdue: 0,
                anytime: 1,
                ade: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (parsedUrl.pathname === "/api/v1/tasks") {
        const group = parsedUrl.searchParams.get("group");
        const tasks = group === "today" ? [todayAlpha, todayBeta] : [todayAlpha, anytimeAlpha];
        return Promise.resolve(
          new Response(JSON.stringify({ tasks, totalCount: tasks.length, hasMore: false }), { status: 200 }),
        );
      }
      if (parsedUrl.pathname === "/api/v1/projects") return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
      if (parsedUrl.pathname === "/api/v1/workflow-states") return Promise.resolve(new Response(JSON.stringify({ states: [] }), { status: 200 }));
      if (parsedUrl.pathname === "/api/v1/workspace-members") return Promise.resolve(new Response(JSON.stringify({ members: [] }), { status: 200 }));
      if (parsedUrl.pathname === "/api/v1/documents") return Promise.resolve(new Response(JSON.stringify({ documents: [], hasMore: false }), { status: 200 }));
      if (parsedUrl.pathname === "/api/v1/thread-bindings") return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    let latestModel: ReturnType<typeof useTasksListModel> | null = null;
    function ListModelProbe(): null {
      latestModel = useTasksListModel({
        t: translate,
        todayStr: "2026-12-12",
        spaces: [spaceA, spaceB],
        viewMode: "list",
        boardGroupBy: "schedule",
        groupFilter: "today",
        statusFilter: "open",
        showCompletedInAll: false,
        statusIdFilter: null,
        priorityFilter: null,
        projectFilter: null,
        spaceFilter: spaceA.id,
        tagFilter: "ops",
        searchQuery: "",
        filterRules: [],
        recentlyCompletedIds: new Set(),
      });
      return null;
    }

    const handle = await renderWithApp(<ListModelProbe />, { container: harness.container, client });
    try {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
      // Active filtered list respects both spaceFilter (spaceA) and tagFilter ("ops") inside "today" group
      expect(latestModel!.filteredTasks.map((t) => t.id)).toEqual([todayAlpha.id]);
      // Decoupled KPI stats still include unscheduled/anytime task in spaceA+ops ("open": 2, "today": 1, "anytime": 1)
      expect(latestModel!.stats.open).toBe(2);
      expect(latestModel!.stats.today).toBe(1);
      expect(latestModel!.stats.anytime).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  test("useTasksListModel paginates with keyset cursor and refetches string pageParams without offset=NaN", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_cursor_web") });
    const task1 = makeTestTask({ id: asTaskId("tsk_cw_1"), spaceId: space.id, orderKey: "a0", title: "Task 1" });
    const task2 = makeTestTask({ id: asTaskId("tsk_cw_2"), spaceId: space.id, orderKey: "a1", title: "Task 2" });
    const cursor1 = btoa(JSON.stringify({ orderKey: "a0", id: task1.id }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const taskRequests: URL[] = [];

    const client = createTestInkadeClient((url) => {
      const parsedUrl = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url);
      if (parsedUrl.pathname === "/api/v1/tasks/stats") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              stats: {
                open: 2,
                completed: 0,
                total: 2,
                completionPercent: 0,
                today: 0,
                overdue: 0,
                anytime: 2,
                ade: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (parsedUrl.pathname === "/api/v1/tasks") {
        taskRequests.push(parsedUrl);
        const reqCursor = parsedUrl.searchParams.get("cursor");
        if (!reqCursor) {
          return Promise.resolve(
            new Response(JSON.stringify({ tasks: [task1], total: 2, hasMore: true, nextCursor: cursor1 }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ tasks: [task2], total: 2, hasMore: false, nextCursor: null }), { status: 200 }),
        );
      }
      if (parsedUrl.pathname === "/api/v1/projects") return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
      if (parsedUrl.pathname === "/api/v1/workflow-states") return Promise.resolve(new Response(JSON.stringify({ states: [] }), { status: 200 }));
      if (parsedUrl.pathname === "/api/v1/workspace-members") return Promise.resolve(new Response(JSON.stringify({ members: [] }), { status: 200 }));
      if (parsedUrl.pathname === "/api/v1/documents") return Promise.resolve(new Response(JSON.stringify({ documents: [], hasMore: false }), { status: 200 }));
      if (parsedUrl.pathname === "/api/v1/thread-bindings") return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    let latestModel: ReturnType<typeof useTasksListModel> | null = null;
    function Probe(): null {
      latestModel = useTasksListModel({
        t: translate,
        todayStr: "2026-12-12",
        spaces: [space],
        viewMode: "list",
        boardGroupBy: "schedule",
        groupFilter: "all",
        statusFilter: "all",
        showCompletedInAll: true,
        statusIdFilter: null,
        priorityFilter: null,
        projectFilter: null,
        spaceFilter: null,
        tagFilter: "",
        searchQuery: "",
        filterRules: [],
        recentlyCompletedIds: new Set(),
      });
      return null;
    }

    const handle = await renderWithApp(<Probe />, { container: harness.container, client });
    try {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
      expect(latestModel!.allTasks.map((t) => t.id)).toEqual([task1.id]);
      expect(latestModel!.hasMoreTasks).toBe(true);

      await act(async () => {
        await latestModel!.tasksQuery.fetchNextPage();
        await new Promise((r) => setTimeout(r, 40));
      });
      expect(latestModel!.allTasks.map((t) => t.id)).toEqual([task1.id, task2.id]);

      await act(async () => {
        await latestModel!.tasksQuery.refetch();
        await new Promise((r) => setTimeout(r, 40));
      });
      expect(taskRequests.length).toBeGreaterThanOrEqual(4);
      expect(taskRequests.every((u) => !u.searchParams.has("offset"))).toBe(true);
      expect(taskRequests.some((u) => u.searchParams.get("cursor") === cursor1)).toBe(true);
    } finally {
      await handle.unmount();
    }
  });
});
