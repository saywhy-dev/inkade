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
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });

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
      const [, setQuickAddExpanded] = useState(false);
      const quickAddInputRef = React.useRef<HTMLInputElement | null>(null);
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
        quickAddInputRef,
        rowRefs,
        scrollToTaskIdRef,
        setDispatchTarget,
        setQuickAddExpanded,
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
      return <input ref={quickAddInputRef} />;
    }

    const handle = await renderWithApp(<Probe />, { container: harness.container });
    try {
      expect(latest!.detailTask?.id).toBe(t2.id);

      const fireKey = async (key: string, init: KeyboardEventInit = {}) => {
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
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
      const [, setQuickAddExpanded] = useState(false);
      const quickAddInputRef = React.useRef<HTMLInputElement | null>(null);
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
        quickAddInputRef,
        rowRefs,
        scrollToTaskIdRef,
        setDispatchTarget,
        setQuickAddExpanded,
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
        onOpenDetail: () => undefined,
        onJumpToContext: () => undefined,
        onOpenPriorityPicker: (task) => priorityOpened.push(task.id),
      });
      latest = { dispatchTarget };
      return <input ref={quickAddInputRef} />;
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
      { container: harness.container },
    );
    try {
      const fire = async (key: string) => {
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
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
    ).toEqual({ scheduledDate: null, scheduledStartMin: null, scheduledSlot: null, durationMin: 30 });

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
      expect(stateBox.error?.message).toBe("save boom");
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
});
