import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asProjectMilestoneId,
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  type TaskRecord,
} from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { formatCalendarLastSynced } from "./agenda/AgendaCalendarLayers.tsx";
import { resolveTaskDraftFields } from "./hooks/useTaskDraftTextFlusher.ts";
import { TaskDetailPropertyStrip } from "./components/TaskDetailPropertyStrip.tsx";
import { TaskDetailSubtasksSection } from "./components/TaskDetailSubtasksSection.tsx";
import { TasksSavedViewsControl } from "./components/TasksSavedViewsControl.tsx";
import { TasksView } from "./TasksView.tsx";

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value");
  act(() => {
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function pressTrigger(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected trigger element");
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, cancelable: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function pressEnter(input: HTMLInputElement): void {
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
  });
}

describe("Wave 3 tasks closeout: A6 / A7 / A10 and milestone binding", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("A6 labels external ICS subscriptions as read-only snapshots with an honest last refresh time", () => {
    let calls = 0;
    const translate = ((key: string, vars?: Record<string, string>) => {
      calls += 1;
      return vars?.time ? `${key}:${vars.time}` : key;
    }) as unknown as Parameters<typeof formatCalendarLastSynced>[1];
    expect(formatCalendarLastSynced(null, translate)).toBe("tasks.agendaCalendarNeverSynced");
    expect(formatCalendarLastSynced("not-a-date", translate)).toBe("tasks.agendaCalendarNeverSynced");
    expect(formatCalendarLastSynced(WEB_TEST_ISO, translate)).toContain("tasks.agendaCalendarLastSynced:");
    expect(calls).toBe(3);
  });

  it("A7 renames and deletes a subtask inline without opening the detail page", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const parent = makeTestTask({ id: asTaskId("tsk_parent_inline") });
    const subtask = makeTestTask({
      id: asTaskId("tsk_sub_inline"),
      parentTaskId: parent.id,
      title: "Old subtask title",
      orderKey: "a0",
    });
    const updates: { readonly id: string; readonly title?: string }[] = [];
    const deletes: string[] = [];
    const client = createTestInkadeClient();
    client.tasks.listSubtasks = () => Promise.resolve([subtask]);
    client.tasks.update = (taskId, input) => {
      updates.push({ id: taskId, ...(input.title !== undefined ? { title: input.title } : {}) });
      return Promise.resolve({ ...subtask, ...input } as TaskRecord);
    };
    client.tasks.delete = (taskId) => {
      deletes.push(taskId);
      return Promise.resolve({ deleted: true, id: taskId });
    };

    const handle = await renderWithApp(
      <TaskDetailSubtasksSection fallbackSubtasks={[subtask]} readonly={false} task={parent} />,
      { client, container: harness.container },
    );
    try {
      click(harness.container.querySelector('[data-testid="task-subtask-rename-tsk_sub_inline"]'));
      const renameInput = await waitForCondition(
        () => harness!.container.querySelector<HTMLInputElement>('[data-testid="task-subtask-rename-input-tsk_sub_inline"]'),
        { label: "inline rename input rendered" },
      );
      setInputValue(renameInput, "Renamed inline");
      pressEnter(renameInput);
      await waitForCondition(() => updates.length === 1, { label: "inline rename saved" });
      expect(updates[0]).toEqual({ id: "tsk_sub_inline", title: "Renamed inline" });

      expect(harness.container.querySelector('[data-testid="task-subtask-more-tsk_sub_inline"]')).toBeNull();
      const deleteButton = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-testid="task-subtask-delete-tsk_sub_inline"]'),
        { label: "inline subtask direct delete button rendered" },
      );
      click(deleteButton);
      const confirmDialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="task-subtask-delete-confirm"]'),
        { label: "inline subtask delete confirmation rendered" },
      );
      expect(deletes).toEqual([]);
      const confirmButton = [...confirmDialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Delete",
      );
      click(confirmButton);
      await waitForCondition(() => deletes.length === 1, { label: "inline subtask delete issued" });
      expect(deletes).toEqual(["tsk_sub_inline"]);
    } finally {
      await handle.unmount();
    }
  });

  it("A10 keeps Saved Views delete reachable and confirms before deleting", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const deleted: string[] = [];
    const handle = await renderWithApp(
      <TasksSavedViewsControl
        activeSavedViewId={null}
        deletePending={false}
        onApply={() => {}}
        onCreate={() => {}}
        onDelete={(viewId) => {
          deleted.push(viewId);
        }}
        savedViews={[{
          id: asSavedViewId("svw_wave3"),
          workspaceId: makeTestProject().workspaceId,
          targetEntityType: "task",
          name: "Wave 3 view",
          filter: {},
          displayMode: "grid",
          groupByField: null,
          visibleColumns: null,
          columnWidths: null,
          sortRules: null,
          sortOrder: 0,
          createdAt: WEB_TEST_ISO,
          updatedAt: WEB_TEST_ISO,
        }]}
      />,
      { container: harness.container },
    );
    try {
      pressTrigger(harness.container.querySelector('[data-testid="tasks-saved-views-trigger"]'));
      const deleteButton = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLButtonElement>('button[aria-label="Delete view Wave 3 view"]'),
        { label: "saved view delete button rendered" },
      );
      expect(deleteButton.className).not.toContain("opacity-0");
      click(deleteButton);

      const confirm = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="tasks-saved-view-delete-confirm"]'),
        { label: "saved view delete confirmation opened" },
      );
      expect(deleted).toEqual([]);
      const buttons = confirm.querySelectorAll("button");
      click(buttons[buttons.length - 1]);
      await waitForCondition(() => deleted.length === 1, { label: "saved view deleted after confirmation" });
      expect(deleted).toEqual(["svw_wave3"]);
    } finally {
      await handle.unmount();
    }
  });

  it("binds a project milestone through the task property strip drafts", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const project = makeTestProject({ id: asProjectId("prj_milestone_bind"), keyPrefix: "MSB" });
    const workflow = makeTestWorkflowState({ name: "Todo" });
    const task = makeTestTask({ id: asTaskId("tsk_milestone_bind"), projectId: project.id });
    const milestone = {
      id: asProjectMilestoneId("mls_wave3"),
      workspaceId: project.workspaceId,
      projectId: project.id,
      name: "Wave 3 exit",
      description: "",
      targetDate: null,
      sortOrder: 0,
      completedAt: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const fields = resolveTaskDraftFields(
      { ...task, milestoneId: milestone.id },
      null,
      null,
    );
    expect(fields.milestoneIdDraft).toBe(milestone.id);

    const handle = await renderWithApp(
      <TaskDetailPropertyStrip
        durationDraft={null}
        dueDateDraft=""
        milestoneIdDraft={milestone.id}
        onDeadlineChange={() => {}}
        onRecurrenceSelect={() => {}}
        onScheduleChange={() => {}}
        onSelectMilestone={() => {}}
        onSelectPriority={() => {}}
        onSelectProjectId={() => {}}
        onSelectStatusId={() => {}}
        priorityDraft="none"
        projectIdDraft={project.id}
        projects={[project]}
        readonly={false}
        recurrenceDraft=""
        scheduledDateDraft=""
        startTimeDraft=""
        statusIdDraft={workflow.id}
        task={task}
        todayDate="2026-12-06"
        workflowStates={[workflow]}
      />,
      { container: harness.container },
    );
    try {
      const milestoneSelect = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="task-detail-milestone-select"]'),
        { label: "milestone selector rendered on the property strip" },
      );
      expect(milestoneSelect).not.toBeNull();
      expect(harness.container.querySelector('[data-testid="task-detail-more-properties"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("hides TasksVirtualList select-all header checkbox when read-only (#10)", async () => {
    harness = installWebDomHarness({
      url: "http://localhost/tasks?embed=1&readonly=1",
      locale: "en-US",
    });
    const readonlyTask = makeTestTask({ id: asTaskId("tsk_ro_1"), title: "Readonly Task Row" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      let payload: unknown = { ok: true };
      if (url.includes("/whoami")) {
        payload = {
          principalId: "usr_ro",
          workspaceId: "ws_default",
          scope: { permission: "read", spaceIds: "*" },
        };
      } else if (url.includes("/api/v1/spaces")) payload = { spaces: [] };
      else if (url.includes("/api/v1/projects")) payload = { projects: [] };
      else if (url.includes("/workflow-states")) payload = { states: [makeTestWorkflowState()] };
      else if (url.includes("/api/v1/tasks/stats")) {
        payload = { stats: { open: 1, completed: 0, total: 1, completionPercent: 0, today: 0, overdue: 0, anytime: 1, ade: 0 } };
      } else if (url.includes("/api/v1/tasks")) payload = { tasks: [readonlyTask], total: 1 };
      else if (url.includes("/api/v1/documents")) payload = { documents: [], total: 0, hasMore: false };
      else if (url.includes("/api/v1/saved-views")) payload = { savedViews: [] };
      else if (url.includes("/thread-bindings")) payload = { bindings: [] };
      return Promise.resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const handle = await renderWithApp(<TasksView />, {
      container: harness.container,
      client,
    });
    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="tasks-virtual-list"]'),
        { label: "tasks virtual list mounted in read-only mode" },
      );
      expect(harness.container.querySelector('[data-testid="tasks-list-select-all-header"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("opens prefilled QuickCapture modal in task mode when clicking group + Add task (#19)", async () => {
    const { useWorkspaceShellStore } = await import("../shell/workspace-shell-store.ts");
    const { resolveInitialQuickCaptureDraft } = await import(
      "../../components/quick-capture/quick-capture-types.ts"
    );
    const { getTodayDailyDate } = await import("../shell/dates.ts");
    useWorkspaceShellStore.getState().setQuickCaptureOpen(false);

    harness = installWebDomHarness({
      url: "http://localhost/tasks",
      locale: "en-US",
    });
    const space = makeTestSpace({ id: asSpaceId("spc_grp"), name: "Product" });
    const project = makeTestProject({
      id: asProjectId("prj_grp"),
      spaceId: space.id,
      name: "Roadmap",
      keyPrefix: "RDM",
    });
    const today = getTodayDailyDate();
    const todayTask = makeTestTask({
      id: asTaskId("tsk_grp_1"),
      spaceId: space.id,
      projectId: project.id,
      taskKey: "RDM-1",
      scheduledDate: today,
      title: "Review roadmap",
    });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      let payload: unknown = { ok: true };
      if (url.includes("/whoami")) {
        payload = {
          principalId: "usr_rw",
          workspaceId: "ws_default",
          scope: { permission: "admin", spaceIds: "*" },
        };
      } else if (url.includes("/api/v1/spaces")) payload = { spaces: [space] };
      else if (url.includes("/api/v1/projects")) payload = { projects: [project] };
      else if (url.includes("/workflow-states")) payload = { states: [makeTestWorkflowState()] };
      else if (url.includes("/api/v1/tasks/stats")) {
        payload = { stats: { open: 1, completed: 0, total: 1, completionPercent: 0, today: 1, overdue: 0, anytime: 0, ade: 0 } };
      } else if (url.includes("/api/v1/tasks")) payload = { tasks: [todayTask], total: 1 };
      else if (url.includes("/api/v1/documents")) payload = { documents: [], total: 0, hasMore: false };
      else if (url.includes("/api/v1/saved-views")) payload = { savedViews: [] };
      else if (url.includes("/thread-bindings")) payload = { bindings: [] };
      return Promise.resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const handle = await renderWithApp(<TasksView urlState={{ project: project.id }} />, {
      container: harness.container,
      client,
    });
    try {
      const groupAddBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="tasks-group-add-today"]'),
        { label: "today group add button" },
      );
      expect(harness.container.querySelector('[data-testid="task-card-key"]')?.textContent).toBe("RDM-1");
      act(() => {
        groupAddBtn.click();
      });
      expect(harness.container.querySelector('[data-testid^="tasks-group-add-form-"]')).toBeNull();
      const shellState = useWorkspaceShellStore.getState();
      expect(shellState.quickCaptureOpen).toBe(true);
      expect(shellState.quickCapturePrefill).toEqual({
        intent: "task",
        destination: "space",
        spaceId: space.id,
        projectId: project.id,
        scheduledDate: today,
      });

      const resolved = resolveInitialQuickCaptureDraft(
        shellState.quickCapturePrefill,
        space.id,
        { intent: "note", destination: "inbox" },
        null,
      );
      expect(resolved.formValues.intent).toBe("task");
      expect(resolved.formValues.destination).toBe("space");
      expect(resolved.formValues.spaceId).toBe(space.id);
      expect(resolved.formValues.projectId).toBe(project.id);
      expect(resolved.formValues.scheduledDate).toBe(today);
    } finally {
      useWorkspaceShellStore.getState().setQuickCaptureOpen(false);
      await handle.unmount();
    }
  });
});
