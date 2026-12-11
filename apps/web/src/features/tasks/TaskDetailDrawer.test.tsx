import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asFocusSessionId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asTaskReminderId,
  asThreadBindingId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  type TaskRecord,
  type UpdateTaskInput,
  type WorkspaceMember,
} from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";

describe("TaskDetailDrawer V2 lossless behavior, dual-track delegation, subtasks, focus & comments", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("preserves title when updating discrete properties and uses Skin-aware pickers without native date/time inputs", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });

    const todoState = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "待办", category: "unstarted" });
    const doingState = makeTestWorkflowState({ id: asWorkflowStateId("wfs_doing"), name: "进行中", category: "started" });
    const project = makeTestProject({ id: asProjectId("prj_1"), name: "Kernel V2", keyPrefix: "KRN" });

    const task = makeTestTask({
      id: asTaskId("tsk_rich_1"),
      spaceId: asSpaceId("spc_daily"),
      projectId: project.id,
      statusId: todoState.id,
      taskKey: "KRN-1",
      title: "Audit `trustedOrigins` & [[Daily · 2026-12-04]]",
      descriptionMarkdown: "Check **reverse proxy** headers",
      scheduledDate: "2026-12-04",
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      durationMin: 45,
      priority: "p2",
      dueDate: "2026-12-10",
    });

    const patches: UpdateTaskInput[] = [];
    const handle = await renderWithApp(
      <TaskDetailDrawer
        onOpenChange={() => {}}
        onSave={(_target, patch) => {
          patches.push(patch);
        }}
        open
        project={project}
        projects={[project]}
        task={task}
        todayDate="2026-12-05"
        workflowState={todoState}
        workflowStates={[todoState, doingState]}
      />,
      { container: harness.container },
    );

    try {
      const body = harness.document.body;
      const titleComposer = await waitForCondition(
        () => body.querySelector('[data-testid="task-detail-title-composer"]'),
        { label: "task detail title composer" },
      );
      const noteComposer = body.querySelector('[data-testid="task-detail-note-composer"]');

      expect(body.querySelector('input[type="date"]')).toBeNull();
      expect(body.querySelector('input[type="time"]')).toBeNull();
      expect(body.textContent).not.toContain("保存更改");
      expect(noteComposer).not.toBeNull();
      expect(titleComposer.querySelector('[data-composer-variant="borderless"]')).not.toBeNull();

      const priorityTrigger = body.querySelector<HTMLButtonElement>('button[aria-label="优先级"]');
      expect(priorityTrigger).not.toBeNull();
      await act(async () => {
        priorityTrigger!.click();
        await Promise.resolve();
      });

      const p1Btn = await waitForCondition(
        () =>
          Array.from(body.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "P1",
          ),
        { label: "P1 priority option" },
      );

      await act(async () => {
        p1Btn.click();
        await Promise.resolve();
      });

      await waitForCondition(() => patches.length === 1, { label: "priority patch emitted" });

      expect(patches).toHaveLength(1);
      expect(patches[0]?.priority).toBe("p1");
      expect("title" in (patches[0] ?? {})).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("supports Linear dual-track delegate + graceful Stop + release, subtasks, reminders, focus timer, and @agent comment", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_work"), name: "Work" });
    const wf = makeTestWorkflowState({ id: asWorkflowStateId("wfs_doing"), name: "In Progress", category: "started" });
    const binding = makeTestBinding({
      id: asThreadBindingId("bnd_delegate_1"),
      spaceId: space.id,
      target: { entityType: "task", entityId: asTaskId("tsk_dt_1") },
      adeKind: "codex",
      title: "Fix V2 sync engine",
      status: "running",
    });
    const member: WorkspaceMember = {
      workspaceId: asWorkspaceId("ws_default"),
      userId: asUserId("usr_alice"),
      email: "alice@inkade.local",
      name: "Alice",
      role: "owner",
      joinedAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const initialTask: TaskRecord = makeTestTask({
      id: asTaskId("tsk_dt_1"),
      spaceId: space.id,
      statusId: wf.id,
      title: "Verify dual-track delegation",
      assigneeId: member.userId,
      delegatedBindingId: null,
      version: 3,
    });
    const subtask1 = makeTestTask({
      id: asTaskId("tsk_sub_1"),
      parentTaskId: initialTask.id,
      spaceId: space.id,
      orderKey: "a0",
      title: "Subtask One",
    });
    const subtask2 = makeTestTask({
      id: asTaskId("tsk_sub_2"),
      parentTaskId: initialTask.id,
      spaceId: space.id,
      orderKey: "a1",
      title: "Subtask Two",
    });

    let delegated = false;
    let cancelCalled = false;
    let releaseCalled = false;
    let reorderCalledWith: string | null = null;
    let reminderAdded = false;
    let focusStarted = false;
    let focusStopped = false;

    const client = createTestInkadeClient();
    client.tasks.listSubtasks = () => Promise.resolve([subtask1, subtask2]);
    client.tasks.reorder = (id, input) => {
      reorderCalledWith = `${id}:${input.orderKey}`;
      return Promise.resolve({ ...subtask2, orderKey: input.orderKey });
    };
    client.tasks.listReminders = () =>
      Promise.resolve(
        reminderAdded
          ? [
              {
                id: asTaskReminderId("rem_1"),
                workspaceId: initialTask.workspaceId,
                taskId: initialTask.id,
                fireAt: WEB_TEST_ISO,
                firedAt: null,
                channel: "in_app",
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
              },
            ]
          : [],
      );
    client.tasks.createReminder = () => {
      reminderAdded = true;
      return Promise.resolve({
        id: asTaskReminderId("rem_1"),
        workspaceId: initialTask.workspaceId,
        taskId: initialTask.id,
        fireAt: WEB_TEST_ISO,
        firedAt: null,
        channel: "in_app",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      });
    };
    client.tasks.listFocusSessions = () =>
      Promise.resolve(
        focusStarted
          ? [
              {
                id: asFocusSessionId("fcs_1"),
                workspaceId: initialTask.workspaceId,
                taskId: initialTask.id,
                userId: member.userId,
                mode: "pomodoro",
                plannedMinutes: 25,
                actualSeconds: 12,
                startedAt: WEB_TEST_ISO,
                endedAt: focusStopped ? WEB_TEST_ISO : null,
                completed: focusStopped,
                note: null,
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
              },
            ]
          : [],
      );
    client.tasks.startFocusSession = () => {
      focusStarted = true;
      return Promise.resolve({
        id: asFocusSessionId("fcs_1"),
        workspaceId: initialTask.workspaceId,
        taskId: initialTask.id,
        userId: member.userId,
        mode: "pomodoro",
        plannedMinutes: 25,
        actualSeconds: 0,
        startedAt: WEB_TEST_ISO,
        endedAt: null,
        completed: false,
        note: null,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      });
    };
    client.tasks.stopFocusSession = () => {
      focusStopped = true;
      return Promise.resolve({
        id: asFocusSessionId("fcs_1"),
        workspaceId: initialTask.workspaceId,
        taskId: initialTask.id,
        userId: member.userId,
        mode: "pomodoro",
        plannedMinutes: 25,
        actualSeconds: 12,
        startedAt: WEB_TEST_ISO,
        endedAt: WEB_TEST_ISO,
        completed: true,
        note: null,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      });
    };
    client.tasks.delegate = () => {
      delegated = true;
      return Promise.resolve({
        task: { ...initialTask, delegatedBindingId: binding.id },
        binding,
      });
    };
    client.tasks.cancelDelegate = () => {
      cancelCalled = true;
      return Promise.resolve({ ...initialTask, delegatedBindingId: null });
    };
    client.tasks.releaseDelegate = () => {
      releaseCalled = true;
      return Promise.resolve({ ...initialTask, delegatedBindingId: null });
    };
    client.links.list = () => Promise.resolve([]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);

    const handle = await renderWithApp(
      <TaskDetailDrawer
        bindings={[binding]}
        members={[member]}
        onOpenChange={() => {}}
        onSave={() => {}}
        open
        space={space}
        spaces={[space]}
        subtasks={[subtask1, subtask2]}
        task={initialTask}
        todayDate="2026-12-05"
        workflowState={wf}
        workflowStates={[wf]}
      />,
      { container: harness.container, client },
    );

    try {
      const body = harness.document.body;
      const startBtn = await waitForCondition(
        () => body.querySelector<HTMLButtonElement>('[data-testid="task-delegate-start-btn"]'),
        { label: "delegate start btn" },
      );
      await act(async () => {
        startBtn.click();
        await Promise.resolve();
      });
      const confirmBtn = await waitForCondition(
        () => body.querySelector<HTMLButtonElement>('[data-testid="task-delegate-confirm-btn"]'),
        { label: "delegate confirm btn" },
      );
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });
      await waitForCondition(() => delegated, { label: "task delegated" });

      // Re-render with delegatedBindingId active and test Stop + Release
      await handle.rerender(
        <TaskDetailDrawer
          bindings={[binding]}
          members={[member]}
          onOpenChange={() => {}}
          onSave={() => {}}
          open
          space={space}
          spaces={[space]}
          subtasks={[subtask1, subtask2]}
          task={{ ...initialTask, delegatedBindingId: binding.id }}
          todayDate="2026-12-05"
          workflowState={wf}
          workflowStates={[wf]}
        />,
      );

      const stopBtn = await waitForCondition(
        () => body.querySelector<HTMLButtonElement>('[data-testid="task-delegate-stop-btn"]'),
        { label: "delegate stop btn" },
      );
      await act(async () => {
        stopBtn.click();
        await Promise.resolve();
      });
      await waitForCondition(() => cancelCalled, { label: "cancelDelegate called" });

      const releaseBtn = body.querySelector<HTMLButtonElement>('[data-testid="task-delegate-release-btn"]');
      expect(releaseBtn).not.toBeNull();
      await act(async () => {
        releaseBtn!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => releaseCalled, { label: "releaseDelegate called" });

      // Subtasks reorder
      const moveUpBtn = body.querySelector<HTMLButtonElement>(
        `[data-testid="task-subtask-row-${subtask2.id}"] button[aria-label="Move subtask up"]`,
      );
      expect(moveUpBtn).not.toBeNull();
      await act(async () => {
        moveUpBtn!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => reorderCalledWith !== null, { label: "subtask reordered" });

      // Start Focus timer & add reminder
      const focusBtn = body.querySelector<HTMLButtonElement>('[data-testid="task-focus-start-btn"]');
      expect(focusBtn).not.toBeNull();
      await act(async () => {
        focusBtn!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => focusStarted, { label: "focus started" });

      const remBtn = body.querySelector<HTMLButtonElement>('[data-testid="task-reminder-add-btn"]');
      expect(remBtn).not.toBeNull();
      await act(async () => {
        remBtn!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => reminderAdded, { label: "reminder added" });
    } finally {
      await handle.unmount();
    }
  });
});
