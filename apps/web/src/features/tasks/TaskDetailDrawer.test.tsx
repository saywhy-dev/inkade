import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asEntityCommentId,
  asFocusSessionId,
  asProjectId,
  asSpaceId,
  asTaskAssignmentId,
  asTaskId,
  asTaskReminderId,
  asThreadBindingId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  type BridgeSessionId,
  type BridgeSessionRecord,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
  type WorkspaceMember,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { t } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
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
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useTaskDraftAutosave } from "./hooks/useTaskDraftAutosave.ts";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";
import { TasksView, type TasksViewUrlState } from "./TasksView.tsx";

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
        () => body.querySelector<HTMLButtonElement>('[data-priority-option="p1"]'),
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

    const queryClient = createTestQueryClient();
    const ownerWhoami = {
      workspaceId: "ws_default",
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: member.userId,
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "admin",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
      },
    };
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
    queryClient.setQueryData(inkadeQueryKeys.whoami(), ownerWhoami);
    const client = createTestInkadeClient((url) => {
      const path = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url).pathname;
      if (path === "/api/v1/whoami") {
        return Promise.resolve(new Response(JSON.stringify(ownerWhoami), { status: 200 }));
      }
      if (path === "/api/v1/bridge-sessions") {
        return Promise.resolve(new Response(JSON.stringify({ sessions: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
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
        assignment: {
          id: asTaskAssignmentId("tas_1"),
          workspaceId: initialTask.workspaceId,
          taskId: initialTask.id,
          bindingId: binding.id,
          assignedAt: WEB_TEST_ISO,
          releasedAt: null,
          releaseReason: null,
        },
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
      { container: harness.container, client, queryClient },
    );

    try {
      const body = harness.document.body;
      const moreActionsBtn = await waitForCondition(
        () => body.querySelector<HTMLButtonElement>('[aria-label="More task actions"]'),
        { label: "more task actions trigger" },
      );
      await act(async () => {
        moreActionsBtn.click();
        await Promise.resolve();
      });
      const startBtn = await waitForCondition(
        () => body.querySelector<HTMLElement>('[data-testid="task-delegate-start-btn"]'),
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
      // Without an online host consumer, delegate confirmation stays disabled.
      expect(confirmBtn.disabled).toBe(true);
      await act(async () => {
        queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), [
          {
            id: "brs_delegate_online" as BridgeSessionId,
            workspaceId: space.workspaceId,
            harnessName: "codex",
            adeKind: "codex",
            externalThreadId: "thr_delegate_1",
            workspacePath: "/repo",
            pid: 1234,
            capabilities: { hookDialect: "claude-code" },
            status: "online",
            lastSeenAt: WEB_TEST_ISO,
            createdAt: WEB_TEST_ISO,
          },
        ]);
        await Promise.resolve();
      });
      await waitForCondition(() => (!confirmBtn.disabled ? true : null), {
        label: "delegate confirm enabled once matching host is online",
      });
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });
      await waitForCondition(() => delegated, { label: "task delegated" });
      // Duplicate mention OptionalSelect must be removed from TaskDetailCommentsSection
      expect(body.querySelector('[data-testid="task-comment-mention-select"]')).toBeNull();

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

      // Subtasks reorder (via more-actions menu)
      const subtaskMoreBtn = body.querySelector<HTMLButtonElement>(
        `[data-testid="task-subtask-more-${subtask2.id}"]`,
      );
      expect(subtaskMoreBtn).not.toBeNull();
      await act(async () => {
        subtaskMoreBtn!.click();
        await Promise.resolve();
      });
      const moveUpBtn = await waitForCondition(
        () => body.querySelector<HTMLElement>(`[data-testid="task-subtask-move-up-${subtask2.id}"]`),
        { label: "subtask move up menu item" },
      );
      await act(async () => {
        moveUpBtn.click();
        await Promise.resolve();
      });
      await waitForCondition(() => reorderCalledWith !== null, { label: "subtask reordered" });

      // TaskTrackingChip stays lazy until expanded, then mounts focus timer & reminders
      expect(body.querySelector('[data-testid="task-tracking-panel"]')).toBeNull();
      const trackingChip = body.querySelector<HTMLButtonElement>('[data-testid="task-focus-chip"]');
      expect(trackingChip).not.toBeNull();
      await act(async () => {
        trackingChip!.click();
        await Promise.resolve();
      });

      // Start Focus timer & add reminder
      const focusBtn = await waitForCondition(
        () => body.querySelector<HTMLButtonElement>('[data-testid="task-focus-start-btn"]'),
        { label: "focus start btn mounted after expanding chip" },
      );
      await act(async () => {
        focusBtn.click();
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

  it("loads an out-of-filter duplicate-name task by stable taskId without clearing active filters, guards stale responses, and shows unavailable state on 404/403", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_eng"), name: "Eng" });
    const projectA = makeTestProject({ id: asProjectId("prj_a"), name: "Project A", spaceId: space.id });
    const projectB = makeTestProject({ id: asProjectId("prj_b"), name: "Project B", spaceId: space.id });
    const statusOpen = makeTestWorkflowState({ id: asWorkflowStateId("wfs_open"), name: "Open", category: "unstarted" });

    const visibleTask = makeTestTask({
      id: asTaskId("tsk_dup_a"),
      spaceId: space.id,
      projectId: projectA.id,
      statusId: statusOpen.id,
      title: "Same Name",
      descriptionMarkdown: "Visible in project A",
    });
    const outOfFilterTask = makeTestTask({
      id: asTaskId("tsk_dup_b"),
      spaceId: space.id,
      projectId: projectB.id,
      statusId: statusOpen.id,
      title: "Same Name",
      descriptionMarkdown: "Out-of-filter target in project B",
    });
    const commentTargetId = asEntityCommentId("cmt_focus_1");

    let resolveLateTaskA!: (task: TaskRecord) => void;
    const lateTaskAPromise = new Promise<TaskRecord>((resolve) => {
      resolveLateTaskA = resolve;
    });

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/comments")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              comments: [
                {
                  id: commentTargetId,
                  workspaceId: asWorkspaceId("ws_default"),
                  spaceId: space.id,
                  targetType: "task",
                  targetId: outOfFilterTask.id,
                  parentId: null,
                  anchorKind: "entity",
                  anchorData: null,
                  bodyMarkdown: "Linked discussion note",
                  authorType: "human",
                  authorId: null,
                  authorName: "Alice",
                  status: "open",
                  bindingId: null,
                  deletedAt: null,
                  createdAt: WEB_TEST_ISO,
                  updatedAt: WEB_TEST_ISO,
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/api/v1/spaces")) return Promise.resolve(new Response(JSON.stringify({ spaces: [space] }), { status: 200 }));
      if (url.includes("/api/v1/projects")) return Promise.resolve(new Response(JSON.stringify({ projects: [projectA, projectB] }), { status: 200 }));
      if (url.includes("/api/v1/workflow-states")) return Promise.resolve(new Response(JSON.stringify({ states: [statusOpen] }), { status: 200 }));
      if (url.includes("/api/v1/tasks?") || url.endsWith("/api/v1/tasks")) {
        return Promise.resolve(new Response(JSON.stringify({ tasks: [visibleTask], total: 1, hasMore: false }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ documents: [], bindings: [], views: [], members: [], subtasks: [], reminders: [], sessions: [] }), { status: 200 }));
    });
    client.tasks.get = (taskId) => {
      if (taskId === asTaskId("tsk_late_a")) return lateTaskAPromise;
      if (taskId === outOfFilterTask.id) return Promise.resolve(outOfFilterTask);
      return Promise.reject(new Error("404 Task not found"));
    };

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <TasksView
        embedded
        urlState={{ project: projectA.id, taskId: asTaskId("tsk_late_a") }}
      />,
      { container: harness.container, client, queryClient },
    );

    try {
      const body = harness.window.document.body;
      // Switch quickly to outOfFilterTask while tsk_late_a is still pending
      await handle.rerender(
        <TasksView
          embedded
          urlState={{
            project: projectA.id,
            taskId: outOfFilterTask.id,
            commentId: commentTargetId,
          }}
        />,
      );

      // Late response for tsk_late_a resolves AFTER switching -> must NOT overwrite outOfFilterTask!
      await act(async () => {
        resolveLateTaskA({
          ...visibleTask,
          id: asTaskId("tsk_late_a"),
          title: "Stale Late Task",
        });
        await Promise.resolve();
      });

      await waitForCondition(
        () => body.textContent?.includes("Out-of-filter target in project B") === true,
        { label: "out-of-filter task B loaded in drawer" },
      );
      expect(body.textContent).not.toContain("Stale Late Task");
      // Active project filter chip for Project A stays intact
      expect(harness.container.querySelector('[data-testid="tasks-active-filter-chips"]')?.textContent).toContain("Project A");
      // Focused comment row is highlighted
      await waitForCondition(
        () => body.querySelector(`[data-testid="task-comment-${commentTargetId}"][data-focused-comment="true"]`) !== null,
        { label: "linked task comment highlighted" },
      );

      // Unauthorized / deleted task shows explicit unavailable state without falling back to visibleTask
      await handle.rerender(
        <TasksView
          embedded
          urlState={{ project: projectA.id, taskId: asTaskId("tsk_forbidden_404") }}
        />,
      );
      await waitForCondition(
        () => body.querySelector('[data-testid="task-detail-unavailable"]') !== null,
        { label: "unavailable task state rendered" },
      );
      expect(body.querySelector('[data-testid="task-detail-back-btn"]')).not.toBeNull();
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("closes drawer when URL taskId clears to undefined, avoids replace race on in-app back, and stays on tasks when closing a direct deep link", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const space = makeTestSpace({ id: asSpaceId("spc_nav"), name: "Nav" });
    const statusOpen = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_nav_open"),
      name: "Open",
      category: "unstarted",
    });
    const visibleTask = makeTestTask({
      id: asTaskId("tsk_nav_vis"),
      spaceId: space.id,
      statusId: statusOpen.id,
      title: "Visible task",
    });

    const createClient = () => {
      const client = createTestInkadeClient((input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/whoami")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ principalId: "usr_1", scope: { permission: "admin", spaceIds: "*" } }),
              { status: 200 },
            ),
          );
        }
        if (url.includes("/api/v1/spaces")) {
          return Promise.resolve(new Response(JSON.stringify({ spaces: [space] }), { status: 200 }));
        }
        if (url.includes("/api/v1/projects")) {
          return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
        }
        if (url.includes("/api/v1/workflow-states")) {
          return Promise.resolve(
            new Response(JSON.stringify({ states: [statusOpen] }), { status: 200 }),
          );
        }
        if (url.includes("/api/v1/tasks?") || url.endsWith("/api/v1/tasks")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ tasks: [visibleTask], total: 1, hasMore: false }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ documents: [], bindings: [], views: [], members: [] }),
            { status: 200 },
          ),
        );
      });
      client.tasks.get = () => Promise.reject(new Error("404 Task not found"));
      return client;
    };

    const mountTasksRouter = (initialEntries: string[], urlStateUpdates: TasksViewUrlState[]) => {
      const rootRoute = createRootRoute();
      const inboxRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/inbox",
        component: () => <div data-testid="mock-inbox-page">Inbox</div>,
      });
      const tasksRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/tasks",
        validateSearch: (raw: Record<string, unknown>) => ({
          taskId: typeof raw.taskId === "string" ? asTaskId(raw.taskId) : undefined,
          commentId: typeof raw.commentId === "string" ? asEntityCommentId(raw.commentId) : undefined,
        }),
        component: function TasksRouteHarness() {
          const search = tasksRoute.useSearch();
          return (
            <TasksView
              onUrlStateChange={(next) => {
                urlStateUpdates.push(next);
                void router.navigate({
                  to: "/tasks",
                  replace: true,
                  search: {
                    ...(next.taskId ? { taskId: next.taskId } : {}),
                    ...(next.commentId ? { commentId: next.commentId } : {}),
                  },
                });
              }}
              urlState={{
                taskId: search.taskId,
                commentId: search.commentId,
              }}
            />
          );
        },
      });
      const router = createRouter({
        routeTree: rootRoute.addChildren([inboxRoute, tasksRoute]),
        history: createMemoryHistory({ initialEntries }),
      });
      return router;
    };

    // Part A: URL taskId cleared to undefined closes drawer; closing with upstream in-app history
    // navigates back to /inbox without issuing a competing onUrlStateChange replace.
    const updatesInApp: TasksViewUrlState[] = [];
    const inAppRouter = mountTasksRouter(["/inbox"], updatesInApp);
    const qc1 = createTestQueryClient();
    const handle1 = await renderWithApp(<RouterProvider router={inAppRouter} />, {
      container: h.container,
      client: createClient(),
      queryClient: qc1,
    });
    try {
      await waitForCondition(
        () => h.container.querySelector('[data-testid="mock-inbox-page"]') !== null,
        { label: "initial inbox page mounted" },
      );

      await act(async () => {
        await inAppRouter.navigate({
          to: "/tasks",
          search: { taskId: asTaskId("tsk_missing_inapp"), commentId: undefined },
        });
      });
      await waitForCondition(
        () => h.window.document.body.querySelector('[data-testid="task-detail-unavailable"]') !== null,
        { label: "unavailable drawer opens on /tasks?taskId=..." },
      );

      // Simulate browser history clearing taskId in URL -> drawer must close!
      await act(async () => {
        await inAppRouter.navigate({ to: "/tasks", search: { taskId: undefined, commentId: undefined } });
      });
      await waitForCondition(
        () => h.window.document.body.querySelector('[data-testid="task-detail-unavailable"]') === null,
        { label: "clearing URL taskId closes detail drawer" },
      );

      // Push /inbox -> /tasks?taskId=tsk_missing_back, then click task-detail-back-btn
      await act(async () => {
        await inAppRouter.navigate({ to: "/inbox" });
      });
      await waitForCondition(
        () => h.container.querySelector('[data-testid="mock-inbox-page"]') !== null,
        { label: "returned to /inbox before second deep-link push" },
      );
      await act(async () => {
        await inAppRouter.navigate({
          to: "/tasks",
          search: { taskId: asTaskId("tsk_missing_back"), commentId: undefined },
        });
      });
      const backBtn = await waitForCondition(
        () => h.window.document.body.querySelector<HTMLButtonElement>('[data-testid="task-detail-back-btn"]'),
        { label: "back button rendered on unavailable deep link" },
      );
      updatesInApp.length = 0;
      act(() => {
        backBtn.click();
      });
      await waitForCondition(() => inAppRouter.state.location.pathname === "/inbox", {
        label: "navigated back to upstream /inbox",
      });
      expect(updatesInApp).toEqual([]);
    } finally {
      await qc1.cancelQueries();
      await handle1.unmount();
    }

    // Part B: Direct deep link (no upstream history) clears URL state and stays on /tasks.
    const updatesDirect: TasksViewUrlState[] = [];
    const directRouter = mountTasksRouter(["/tasks?taskId=tsk_missing_direct"], updatesDirect);
    const qc2 = createTestQueryClient();
    const handle2 = await renderWithApp(<RouterProvider router={directRouter} />, {
      container: h.container,
      client: createClient(),
      queryClient: qc2,
    });
    try {
      const backBtn = await waitForCondition(
        () => h.window.document.body.querySelector<HTMLButtonElement>('[data-testid="task-detail-back-btn"]'),
        { label: "direct deep link back button rendered" },
      );
      act(() => {
        backBtn.click();
      });
      await waitForCondition(() => updatesDirect.length > 0, {
        label: "direct deep link clears URL params instead of leaving /tasks",
      });
      expect(updatesDirect[0]).toEqual({ taskId: undefined, commentId: undefined });
      expect(directRouter.state.location.pathname).toBe("/tasks");
    } finally {
      await qc2.cancelQueries();
      await handle2.unmount();
    }
  });

  it("restores focus to the previous task row when the last row in Today bucket completes and disappears from list", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const todayIso = getTodayDailyDate();
    const space = makeTestSpace({ id: asSpaceId("spc_focus"), name: "Focus" });
    const statusOpen = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_focus_open"),
      name: "Open",
      category: "unstarted",
    });
    const statusDone = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_focus_done"),
      name: "Done",
      category: "completed",
    });
    let firstTask = makeTestTask({
      id: asTaskId("tsk_focus_first"),
      spaceId: space.id,
      statusId: statusOpen.id,
      title: "First Today Task",
      orderKey: "a001",
      scheduledDate: todayIso,
    });
    let lastTask = makeTestTask({
      id: asTaskId("tsk_focus_last"),
      spaceId: space.id,
      statusId: statusOpen.id,
      title: "Last Today Task",
      orderKey: "a002",
      scheduledDate: todayIso,
    });

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ principalId: "usr_1", scope: { permission: "admin", spaceIds: "*" } }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(new Response(JSON.stringify({ spaces: [space] }), { status: 200 }));
      }
      if (url.includes("/api/v1/projects")) {
        return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
      }
      if (url.includes("/api/v1/workflow-states")) {
        return Promise.resolve(
          new Response(JSON.stringify({ states: [statusOpen, statusDone] }), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/tasks?") || url.endsWith("/api/v1/tasks")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ tasks: [firstTask, lastTask], total: 2, hasMore: false }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            documents: [],
            bindings: [],
            views: [],
            members: [],
            links: [],
            schemas: [],
            subtasks: [],
            reminders: [],
            sessions: [],
            comments: [],
          }),
          { status: 200 },
        ),
      );
    });
    client.tasks.get = (id) => Promise.resolve(id === lastTask.id ? lastTask : firstTask);
    client.tasks.complete = (id, completed = true) => {
      const target = id === lastTask.id ? lastTask : firstTask;
      const updated: TaskRecord = {
        ...target,
        completedAt: completed ? WEB_TEST_ISO : null,
        statusId: completed ? statusDone.id : statusOpen.id,
      };
      if (id === lastTask.id) lastTask = updated;
      else firstTask = updated;
      return Promise.resolve(updated);
    };
    client.tasks.update = (id, patch) => {
      const target = id === lastTask.id ? lastTask : firstTask;
      const updated: TaskRecord = {
        ...target,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.descriptionMarkdown !== undefined
          ? { descriptionMarkdown: patch.descriptionMarkdown }
          : {}),
        completedAt: WEB_TEST_ISO,
        statusId: statusDone.id,
      };
      if (id === lastTask.id) lastTask = updated;
      else firstTask = updated;
      return Promise.resolve(updated);
    };

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <TasksView urlState={{ view: "list", group: "all", status: "open" }} />,
      { container: h.container, client, queryClient },
    );

    try {
      const cards = await waitForCondition(
        () => {
          const nodes = [...h.container.querySelectorAll<HTMLElement>('[data-slot="task-item-card"]')];
          return nodes.length === 2 ? nodes : null;
        },
        { label: "both today task cards rendered" },
      );
      const lastCard = cards.find((node) => node.textContent?.includes("Last Today Task"))!;
      act(() => {
        lastCard.click();
      });

      const completeCheckbox = await waitForCondition(
        () =>
          h.window.document.body.querySelector<HTMLElement>(
            '[role="checkbox"][aria-label="Task Details"]',
          ),
        { label: "detail drawer completion checkbox" },
      );
      await act(async () => {
        completeCheckbox.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      // After completing, Last Today Task leaves the open list once the brief completion hold clears.
      await waitForCondition(
        () =>
          [...h.container.querySelectorAll<HTMLElement>('[data-slot="task-item-card"]')].every(
            (node) => !node.textContent?.includes("Last Today Task"),
          )
            ? true
            : null,
        { label: "completed last row removed from open bucket", timeoutMs: 3000 },
      );

      const openSurface = h.window.document.body.querySelector<HTMLElement>(
        '[data-popup-part="surface"][data-open]',
      )!;
      const closeBtn = openSurface.querySelector<HTMLButtonElement>(
        '[data-popup-part="close"]',
      )!;
      act(() => {
        closeBtn.click();
      });

      await waitForCondition(
        () =>
          h.window.document.activeElement?.textContent?.includes("First Today Task") === true
            ? true
            : null,
        { label: "focus clamps to preceding row in Today bucket" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("awaits failing in-flight saves before close, prevents cross-task dirty pollution on task switch, and blocks delete confirm close while deleting", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const taskA = makeTestTask({ id: asTaskId("tsk_inflight_a"), title: "Task Alpha" });
    const taskB = makeTestTask({ id: asTaskId("tsk_inflight_b"), title: "Task Beta" });

    let rejectTaskASave: ((err: Error) => void) | null = null;
    const savedCalls: Array<{ id: TaskId; patch: UpdateTaskInput }> = [];
    let latestHook!: ReturnType<typeof useTaskDraftAutosave>;

    function AutosaveProbe({
      task,
      onSave,
    }: {
      readonly task: TaskRecord;
      readonly onSave: (target: TaskRecord, patch: UpdateTaskInput) => Promise<void>;
    }) {
      const state = useTaskDraftAutosave({
        task,
        open: true,
        todayDate: "2026-12-05",
        readonly: false,
        onSave,
      });
      latestHook = state;
      return <div data-testid="autosave-probe" data-indicator={state.saveIndicator}>{state.titleDraft}</div>;
    }

    const handle = await renderWithApp(
      <AutosaveProbe
        onSave={(target, patch) => {
          savedCalls.push({ id: target.id, patch });
          return new Promise<void>((_resolve, reject) => {
            rejectTaskASave = reject;
          });
        }}
        task={taskA}
      />,
      { container: harness.container },
    );

    try {
      // Case 1: flush starts an in-flight save; empty patch during close MUST still await it & reject
      act(() => {
        latestHook.updateTitleDraft("Task Alpha Edited");
        latestHook.flushPendingTextEdits();
      });
      expect(savedCalls).toHaveLength(1);

      const closeState: { status: "pending" | "resolved" | "rejected" } = { status: "pending" };
      const closePromise = latestHook.flushPendingTextEditsBeforeClose().then(
        () => {
          closeState.status = "resolved";
        },
        () => {
          closeState.status = "rejected";
        },
      );
      await Promise.resolve();
      expect(closeState.status).toBe("pending");

      await act(async () => {
        rejectTaskASave!(new Error("Network down"));
        await closePromise;
      });
      expect(closeState.status).toBe("rejected");

      // Case 2: Switch Task A -> Task B while another save for A is in flight; A failure must NOT pollute B
      let rejectSwitchSave: ((err: Error) => void) | null = null;
      await handle.rerender(
        <AutosaveProbe
          onSave={(target, patch) => {
            savedCalls.push({ id: target.id, patch });
            if (target.id === taskA.id) {
              return new Promise<void>((_resolve, reject) => {
                rejectSwitchSave = reject;
              });
            }
            return Promise.resolve();
          }}
          task={taskA}
        />,
      );
      act(() => {
        latestHook.updateTitleDraft("Task A Unfinished");
        latestHook.flushPendingTextEdits();
      });
      await handle.rerender(
        <AutosaveProbe
          onSave={(target, patch) => {
            savedCalls.push({ id: target.id, patch });
            return Promise.resolve();
          }}
          task={taskB}
        />,
      );
      await act(async () => {
        rejectSwitchSave!(new Error("Stale A failure"));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(latestHook.saveIndicator).toBe("idle");
      expect(latestHook.titleDraft).toBe("Task Beta");
      const countBeforeB = savedCalls.length;
      await act(async () => {
        await latestHook.flushPendingTextEditsBeforeClose();
      });
      expect(savedCalls.length).toBe(countBeforeB);
    } finally {
      await handle.unmount();
    }

    // Case 3: TaskDetailDrawer delete confirmation ignores Esc close while deleting=true
    let deleteOpen = true;
    const h2 = await renderWithApp(
      <TaskDetailDrawer
        deleting
        onDelete={() => new Promise(() => {})}
        onOpenChange={(next) => {
          deleteOpen = next;
        }}
        onSave={() => {}}
        open
        task={taskB}
        todayDate="2026-12-05"
      />,
      { container: harness.container },
    );
    try {
      const moreActionsBtn = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLButtonElement>(
            'button[aria-label="More task actions"]',
          ),
        { label: "task detail more actions button" },
      );
      act(() => {
        moreActionsBtn.click();
      });
      const deleteTrigger = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="task-detail-delete-btn"]'),
        { label: "task detail delete button" },
      );
      act(() => {
        deleteTrigger.click();
      });
      const confirmDialog = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="task-delete-confirm"]'),
        { label: "task delete confirm dialog" },
      );
      act(() => {
        confirmDialog.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      expect(harness.document.body.querySelector('[data-testid="task-delete-confirm"]')).not.toBeNull();
      expect(deleteOpen).toBe(true);
    } finally {
      await h2.unmount();
    }
  });

  it("pauses autosave during delete, discards pending edits before close so deleted tasks never trigger onSave, and keeps A->B->A drafts synced", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const taskA = makeTestTask({ id: asTaskId("tsk_guard_a"), title: "Task Alpha", priority: "none" });
    const taskB = makeTestTask({ id: asTaskId("tsk_guard_b"), title: "Task Beta", priority: "none" });
    const savedCalls: Array<{ id: TaskId; patch: UpdateTaskInput }> = [];
    let latestHook!: ReturnType<typeof useTaskDraftAutosave>;
    let setOpenFromOutside!: (next: boolean) => void;

    function DeleteProbe({
      initialTask,
      onDelete,
    }: {
      readonly initialTask: TaskRecord;
      readonly onDelete: (target: TaskRecord) => Promise<void>;
    }) {
      const [open, setOpen] = React.useState(true);
      setOpenFromOutside = setOpen;
      const state = useTaskDraftAutosave({
        task: initialTask,
        open,
        todayDate: "2026-12-05",
        readonly: false,
        onSave: (target, patch) => {
          savedCalls.push({ id: target.id, patch });
          return Promise.resolve();
        },
        onDelete,
        onClose: () => setOpen(false),
      });
      latestHook = state;
      return <div data-testid="delete-probe">{state.titleDraft}</div>;
    }

    const React = await import("react");
    let deletedCount = 0;
    const h1 = await renderWithApp(
      <DeleteProbe
        initialTask={taskA}
        onDelete={() => {
          deletedCount += 1;
          return Promise.resolve();
        }}
      />,
      { container: harness.container },
    );
    try {
      act(() => {
        latestHook.updateTitleDraft("Unsaved before delete");
        latestHook.updateNoteDraft("Unsaved note");
        latestHook.requestDelete();
      });
      await new Promise((r) => setTimeout(r, 500));
      expect(savedCalls).toEqual([]);

      await act(async () => {
        latestHook.handleConfirmDelete();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(deletedCount).toBe(1);
      await new Promise((r) => setTimeout(r, 500));
      expect(savedCalls).toEqual([]);
      setOpenFromOutside(false);
    } finally {
      await h1.unmount();
    }

    // A -> B -> A fast switch clears stale textDraftState and optimisticState synchronously
    function SwitchProbe({ task, open }: { readonly task: TaskRecord; readonly open: boolean }) {
      const state = useTaskDraftAutosave({
        task,
        open,
        todayDate: "2026-12-05",
        readonly: false,
        onSave: (target, patch) => {
          savedCalls.push({ id: target.id, patch });
          return Promise.resolve();
        },
      });
      latestHook = state;
      return <div data-testid="switch-probe">{state.titleDraft}</div>;
    }

    const h2 = await renderWithApp(<SwitchProbe open task={taskA} />, { container: harness.container });
    try {
      act(() => {
        latestHook.updateTitleDraft("Alpha Draft");
        latestHook.applyDiscretePatch({ priority: "p1" });
      });
      expect(latestHook.titleDraft).toBe("Alpha Draft");
      expect(latestHook.priorityDraft).toBe("p1");

      await h2.rerender(<SwitchProbe open task={taskB} />);
      expect(latestHook.titleDraft).toBe("Task Beta");

      await h2.rerender(<SwitchProbe open task={taskA} />);
      expect(latestHook.titleDraft).toBe("Task Alpha");
      expect(latestHook.priorityDraft).toBe("none");

      // Re-editing after returning to A marks dirty and saves cleanly on close
      const beforeCloseCalls = savedCalls.length;
      act(() => {
        latestHook.updateTitleDraft("Alpha Fresh");
      });
      await act(async () => {
        await latestHook.flushPendingTextEditsBeforeClose();
      });
      expect(savedCalls.slice(beforeCloseCalls)).toEqual([
        { id: taskA.id, patch: { title: "Alpha Fresh" } },
      ]);

      // Closing (!open) and reopening on the same task also clears stale textDraftState
      act(() => {
        latestHook.updateTitleDraft("Before Close Draft");
      });
      await h2.rerender(<SwitchProbe open={false} task={taskA} />);
      await h2.rerender(<SwitchProbe open task={taskA} />);
      expect(latestHook.titleDraft).toBe("Task Alpha");
    } finally {
      await h2.unmount();
    }
  });

  it("ignores stale earlier save rejections via saveSeq and awaits sameTaskInFlight even when close produces a new patch", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const taskA = makeTestTask({ id: asTaskId("tsk_seq_a"), title: "Seq Alpha" });
    const deferreds: Array<{
      readonly patch: UpdateTaskInput;
      readonly resolve: () => void;
      readonly reject: (err: Error) => void;
    }> = [];
    let latestHook!: ReturnType<typeof useTaskDraftAutosave>;

    function SeqProbe({ task }: { readonly task: TaskRecord }) {
      const state = useTaskDraftAutosave({
        task,
        open: true,
        todayDate: "2026-12-05",
        readonly: false,
        onSave: (_target, patch) =>
          new Promise<void>((resolve, reject) => {
            deferreds.push({ patch, resolve, reject });
          }),
      });
      latestHook = state;
      return <div data-testid="seq-probe" data-indicator={state.saveIndicator} />;
    }

    const handle = await renderWithApp(<SeqProbe task={taskA} />, { container: harness.container });
    try {
      // Save #1 ("Title v1") and concurrent Save #2 ("Title v2")
      act(() => {
        latestHook.updateTitleDraft("Title v1");
        latestHook.flushPendingTextEdits();
        latestHook.updateTitleDraft("Title v2");
        latestHook.flushPendingTextEdits();
      });
      expect(deferreds).toHaveLength(2);

      // Save #2 finishes first -> saved
      await act(async () => {
        deferreds[1]!.resolve();
        await Promise.resolve();
      });
      expect(latestHook.saveIndicator).toBe("saved");
      expect(latestHook.actionError).toBeNull();

      // Stale Save #1 rejects later -> must NOT flip indicator to error or re-dirty title
      await act(async () => {
        deferreds[0]!.reject(new Error("Stale v1 failed"));
        await Promise.resolve();
      });
      expect(latestHook.saveIndicator).toBe("saved");
      expect(latestHook.actionError).toBeNull();

      const countAfterSuperseded = deferreds.length;
      await act(async () => {
        await latestHook.flushPendingTextEditsBeforeClose();
      });
      expect(deferreds).toHaveLength(countAfterSuperseded);

      // Now an in-flight note save runs while title is edited -> close flush produces a non-empty patch
      // and MUST still await the in-flight note save failure
      act(() => {
        latestHook.updateNoteDraft("Note in flight");
        latestHook.flushPendingTextEdits();
        latestHook.updateTitleDraft("Title v3");
      });
      expect(deferreds).toHaveLength(countAfterSuperseded + 1);
      const noteIdx = countAfterSuperseded;

      const closeOutcome: { status: "pending" | "resolved" | "rejected" } = { status: "pending" };
      let closePromise!: Promise<void>;
      act(() => {
        closePromise = latestHook.flushPendingTextEditsBeforeClose().then(
          () => {
            closeOutcome.status = "resolved";
          },
          () => {
            closeOutcome.status = "rejected";
          },
        );
      });
      expect(deferreds).toHaveLength(countAfterSuperseded + 2);
      const titleV3Idx = countAfterSuperseded + 1;

      await act(async () => {
        deferreds[titleV3Idx]!.resolve();
        await Promise.resolve();
      });
      expect(closeOutcome.status).toBe("pending");

      await act(async () => {
        deferreds[noteIdx]!.reject(new Error("Note failed"));
        await closePromise;
      });
      expect(closeOutcome.status).toBe("rejected");
    } finally {
      await handle.unmount();
    }
  });

  it("clears field-scoped optimistic patches on success and isolates concurrent failures", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const baseTask = makeTestTask({
      id: asTaskId("tsk_opt_scope"),
      title: "Optimistic Task",
      priority: "none",
      dueDate: null,
    });
    const deferreds: Array<{
      readonly patch: UpdateTaskInput;
      readonly resolve: () => void;
      readonly reject: (err: Error) => void;
    }> = [];
    let latestHook!: ReturnType<typeof useTaskDraftAutosave>;

    function Probe({ task }: { readonly task: TaskRecord }): React.ReactElement {
      const state = useTaskDraftAutosave({
        task,
        open: true,
        todayDate: "2026-12-05",
        readonly: false,
        onSave: (_target, patch) =>
          new Promise<void>((resolve, reject) => {
            deferreds.push({ patch, resolve, reject });
          }),
      });
      latestHook = state;
      return <div data-testid="optimistic-probe">{state.priorityDraft}</div>;
    }

    const handle = await renderWithApp(<Probe task={baseTask} />, { container: harness.container });
    try {
      act(() => {
        latestHook.applyDiscretePatch({ priority: "p1" });
      });
      expect(deferreds).toHaveLength(1);
      expect(latestHook.priorityDraft).toBe("p1");

      const remoteTask = { ...baseTask, priority: "p2" as const };
      await handle.rerender(<Probe task={remoteTask} />);
      // The in-flight optimistic value still wins until its own commit succeeds.
      expect(latestHook.priorityDraft).toBe("p1");
      await act(async () => {
        deferreds[0]!.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      // Success clears the overlay so the newer remote/SSE value is visible.
      expect(latestHook.priorityDraft).toBe("p2");

      act(() => {
        latestHook.applyDiscretePatch({ priority: "p1" });
        latestHook.applyDiscretePatch({ dueDate: "2026-12-20" });
      });
      expect(deferreds).toHaveLength(3);
      const prioritySave = deferreds[1]!;
      const dueSave = deferreds[2]!;
      expect(prioritySave.patch.priority).toBe("p1");
      expect(dueSave.patch.dueDate).toBe("2026-12-20");

      await act(async () => {
        prioritySave.reject(new Error("priority failed"));
        await Promise.resolve();
        await Promise.resolve();
      });
      // Failure rolls back only the failed field; newer due-date optimism survives.
      expect(latestHook.priorityDraft).toBe("p2");
      expect(latestHook.dueDateDraft).toBe("2026-12-20");
      expect(latestHook.actionError).toBe(String(t("tasks.detailAutoSaveFailedAlert")));
      expect(latestHook.actionError).not.toContain("priority failed");

      const remoteWithDue = { ...remoteTask, dueDate: "2026-12-21" };
      await handle.rerender(<Probe task={remoteWithDue} />);
      await act(async () => {
        dueSave.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(latestHook.dueDateDraft).toBe("2026-12-21");
    } finally {
      await handle.unmount();
    }
  });

  it("flushes a paused outgoing task on switch, reports its background failure on return, and guards delete completion by task identity", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const taskA = makeTestTask({ id: asTaskId("tsk_pause_a"), title: "Paused Alpha" });
    const taskB = makeTestTask({ id: asTaskId("tsk_pause_b"), title: "Paused Beta" });
    const saves: Array<{
      readonly taskId: TaskId;
      readonly patch: UpdateTaskInput;
      readonly resolve: () => void;
      readonly reject: (err: Error) => void;
    }> = [];
    let latestHook!: ReturnType<typeof useTaskDraftAutosave>;
    let resolveDelete!: () => void;
    let rejectDelete!: (err: Error) => void;
    let closeCount = 0;

    function Probe({ task }: { readonly task: TaskRecord }): React.ReactElement {
      const state = useTaskDraftAutosave({
        task,
        open: true,
        todayDate: "2026-12-05",
        readonly: false,
        onSave: (target, patch) =>
          new Promise<void>((resolve, reject) => {
            saves.push({ taskId: target.id, patch, resolve, reject });
          }),
        onDelete: () =>
          new Promise<void>((resolve, reject) => {
            resolveDelete = resolve;
            rejectDelete = reject;
          }),
        onClose: () => {
          closeCount += 1;
        },
      });
      latestHook = state;
      return <div data-testid="pause-probe">{state.titleDraft}</div>;
    }

    const handle = await renderWithApp(<Probe task={taskA} />, { container: harness.container });
    try {
      act(() => {
        latestHook.updateTitleDraft("Alpha paused draft");
        latestHook.requestDelete();
        latestHook.handleConfirmDelete();
      });
      await handle.rerender(<Probe task={taskB} />);
      // Switching while autosave is paused still flushed the outgoing A draft.
      expect(saves).toHaveLength(1);
      expect(saves[0]?.taskId).toBe(taskA.id);
      expect(saves[0]?.patch.title).toBe("Alpha paused draft");

      await act(async () => {
        saves[0]!.reject(new Error("Alpha background save failed"));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(latestHook.titleDraft).toBe("Paused Beta");
      expect(latestHook.actionError).toBeNull();
      await handle.rerender(<Probe task={taskA} />);
      expect(latestHook.actionError).toBe(String(t("tasks.detailAutoSaveFailedAlert")));
      expect(latestHook.actionError).not.toContain("Alpha background save failed");

      // Delete for A resolving after switching to B must not clear B's draft or close the drawer.
      act(() => {
        latestHook.updateTitleDraft("Beta fresh draft");
        latestHook.requestDelete();
        latestHook.handleConfirmDelete();
      });
      await handle.rerender(<Probe task={taskB} />);
      act(() => {
        latestHook.updateTitleDraft("Beta still here");
      });
      await act(async () => {
        resolveDelete();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(latestHook.titleDraft).toBe("Beta still here");
      expect(closeCount).toBe(0);

      // Delete failure resumes autosave with the still-dirty draft scheduled.
      act(() => {
        latestHook.updateTitleDraft("Beta delete retry draft");
        latestHook.requestDelete();
        latestHook.handleConfirmDelete();
      });
      await act(async () => {
        rejectDelete(new Error("delete failed"));
        await Promise.resolve();
        await Promise.resolve();
      });
      const saveCountAfterDeleteFailure = saves.length;
      await new Promise((resolve) => setTimeout(resolve, 520));
      expect(saves.length).toBeGreaterThan(saveCountAfterDeleteFailure);
      expect(saves.at(-1)?.patch.title).toBe("Beta delete retry draft");
    } finally {
      await handle.unmount();
    }
  });

  it("keeps the blocked-close warning scoped to the task whose save failed", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const taskA = makeTestTask({ id: asTaskId("tsk_close_scope_a"), title: "Close Scope Alpha" });
    const taskB = makeTestTask({ id: asTaskId("tsk_close_scope_b"), title: "Close Scope Beta" });
    let rejectSave: ((err: Error) => void) | null = null;
    let saveCalls = 0;

    const app = await renderWithApp(
      <TaskDetailDrawer
        onOpenChange={() => {}}
        onSave={() => {
          saveCalls += 1;
          return new Promise<void>((_resolve, reject) => {
            rejectSave = reject;
          });
        }}
        open
        task={taskA}
        todayDate="2026-12-05"
      />,
      { container: harness.container },
    );
    try {
      const titleComposer = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>(
            '[data-testid="task-detail-title-composer"] .ProseMirror',
          ),
        { label: "task title composer" },
      );
      expect(titleComposer).not.toBeNull();
      await act(async () => {
        const pasteEvent = new harness!.window.Event("paste", {
          bubbles: true,
          cancelable: true,
        }) as ClipboardEvent;
        Object.defineProperty(pasteEvent, "clipboardData", {
          configurable: true,
          value: {
            files: [],
            getData: (type: string) => (type === "text/plain" ? " Draft needing save" : ""),
          },
        });
        titleComposer.dispatchEvent(pasteEvent);
        await Promise.resolve();
      });
      const surface = harness.document.body.querySelector<HTMLElement>(
        '[data-popup-part="surface"][data-open]',
      )!;
      const closeBtn = surface.querySelector<HTMLButtonElement>('[data-popup-part="close"]')!;
      act(() => {
        closeBtn.click();
      });
      await waitForCondition(() => saveCalls === 1, { label: "close flush save started" });
      await act(async () => {
        rejectSave!(new Error("close save failed"));
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          (harness!.document.body.textContent ?? "").includes("Could not save your latest edits")
            ? true
            : null,
        { label: "blocked close warning visible on task A" },
      );

      await app.rerender(
        <TaskDetailDrawer
          onOpenChange={() => {}}
          onSave={() => Promise.resolve()}
          open
          task={taskB}
          todayDate="2026-12-05"
        />,
      );
      await waitForCondition(
        () =>
          !(harness!.document.body.textContent ?? "").includes("Could not save your latest edits")
            ? true
            : null,
        { label: "task A warning not leaked onto task B" },
      );
    } finally {
      await app.unmount();
    }
  });

  it("moves TaskTrackingChip out of TaskDetailPropertyStrip, avoids duplicate More properties label, widens reminder DatePicker, and resets drawer local state on taskId change (#23)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            comments: [],
            links: [],
            schemas: [],
            reminders: [],
            sessions: [],
            subtasks: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const taskA = makeTestTask({ id: asTaskId("tsk_reset_a"), title: "Task Alpha", priority: "p3" });
    const taskB = makeTestTask({ id: asTaskId("tsk_reset_b"), title: "Task Beta", priority: "p1" });

    const app = await renderWithApp(
      <TaskDetailDrawer
        onOpenChange={() => {}}
        onSave={() => Promise.resolve()}
        open
        task={taskA}
        todayDate="2026-12-05"
      />,
      { client, container: harness.container },
    );
    try {
      const strip = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="task-detail-property-strip"]'),
        { label: "property strip rendered" },
      );
      expect(strip.querySelector('[data-testid="task-tracking-chip"]')).toBeNull();
      expect(harness.document.body.querySelector('[data-testid="task-tracking-chip"]')).not.toBeNull();

      // Only one visible "More properties" label across the drawer & duplicate strip panel removed
      const morePropCount = (harness.document.body.textContent ?? "").match(/More properties/g)?.length ?? 0;
      expect(morePropCount).toBe(1);
      expect(harness.document.body.querySelector('[data-testid="task-detail-more-properties"]')).toBeNull();

      // Reminder DatePicker is lazy-mounted and not clipped to narrow w-32
      expect(harness.document.body.querySelector('[data-testid="task-reminders-section"]')).toBeNull();
      const trackingChipBtn = harness.document.body.querySelector<HTMLButtonElement>('[data-testid="task-focus-chip"]')!;
      await act(async () => {
        trackingChipBtn.click();
        await Promise.resolve();
      });
      const remSection = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="task-reminders-section"]'),
        { label: "reminders section mounted after expanding tracking chip" },
      );
      const remDateTrigger = remSection.querySelector<HTMLElement>('[data-slot="inkade-date-picker-trigger"]');
      expect(remDateTrigger).not.toBeNull();
      expect(remDateTrigger!.className).not.toContain("w-32");

      // Expand local UI state on task A
      const moreToggle = harness.document.body.querySelector<HTMLButtonElement>('[data-testid="task-more-properties-toggle"]')!;
      await act(async () => {
        moreToggle.click();
        await Promise.resolve();
      });
      expect(moreToggle.getAttribute("aria-expanded")).toBe("true");

      // Switch to task B -> local UI state resets cleanly
      await app.rerender(
        <TaskDetailDrawer
          onOpenChange={() => {}}
          onSave={() => Promise.resolve()}
          open
          task={taskB}
          todayDate="2026-12-05"
        />,
      );
      const resetToggle = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="task-more-properties-toggle"]'),
        { label: "task B more properties toggle" },
      );
      expect(resetToggle.getAttribute("aria-expanded")).toBe("false");
    } finally {
      await app.unmount();
    }
  });

  it("renders parent task breadcrumb, guards Escape rename against blur commit, and gates online BridgeSession + ThreadSteeringBar on capabilities", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_p3"), name: "Workspace" });
    const wf = makeTestWorkflowState({ id: asWorkflowStateId("wfs_p3"), name: "Todo", category: "unstarted" });
    const parentTask = makeTestTask({
      id: asTaskId("tsk_parent_ref"),
      spaceId: space.id,
      statusId: wf.id,
      taskKey: "KRN-10",
      title: "Parent Epic Task",
    });
    const activeBinding = makeTestBinding({
      id: asThreadBindingId("bnd_online_1"),
      spaceId: space.id,
      target: { entityType: "task", entityId: asTaskId("tsk_child_ref") },
      adeKind: "codex",
      externalThreadId: "thr_live_1",
      title: "Active Worker",
      status: "running",
    });
    const childTask = makeTestTask({
      id: asTaskId("tsk_child_ref"),
      spaceId: space.id,
      statusId: wf.id,
      parentTaskId: parentTask.id,
      delegatedBindingId: activeBinding.id,
      title: "Child Subtask",
    });
    const subtask = makeTestTask({
      id: asTaskId("tsk_sub_esc"),
      parentTaskId: childTask.id,
      spaceId: space.id,
      title: "Original Subtask Title",
    });
    const onlineBridge: BridgeSessionRecord = {
      id: "brs_online_1" as BridgeSessionId,
      workspaceId: space.workspaceId,
      harnessName: "codex",
      adeKind: "codex",
      externalThreadId: "thr_live_1",
      workspacePath: "/repo",
      pid: 1234,
      capabilities: {},
      status: "online",
      lastSeenAt: WEB_TEST_ISO,
      createdAt: WEB_TEST_ISO,
    };

    const updatedTitles: string[] = [];
    const selectedParents: TaskId[] = [];
    let currentWhoami: Record<string, unknown> = {
      workspaceId: "ws_default",
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: "usr_owner",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "admin",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
      },
    };
    const client = createTestInkadeClient((url) => {
      const path = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url).pathname;
      if (path === "/api/v1/whoami") {
        return Promise.resolve(new Response(JSON.stringify(currentWhoami), { status: 200 }));
      }
      if (path === "/api/v1/bridge-sessions") {
        return Promise.resolve(new Response(JSON.stringify({ sessions: [onlineBridge] }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    client.tasks.listSubtasks = () => Promise.resolve([subtask]);
    client.tasks.update = (_id, input) => {
      if (input.title) updatedTitles.push(input.title);
      return Promise.resolve({ ...subtask, ...(input.title !== undefined ? { title: input.title } : {}) });
    };
    client.links.list = () => Promise.resolve([]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), [onlineBridge]);
    queryClient.setQueryData(inkadeQueryKeys.whoami(), currentWhoami);

    const app = await renderWithApp(
      <TaskDetailDrawer
        bindings={[activeBinding]}
        onOpenChange={() => {}}
        onSave={() => {}}
        onSelectParentTask={(id) => selectedParents.push(id)}
        open
        parentTask={parentTask}
        space={space}
        spaces={[space]}
        subtasks={[subtask]}
        task={childTask}
        todayDate="2026-12-05"
        workflowState={wf}
        workflowStates={[wf]}
      />,
      { container: harness.container, client, queryClient },
    );
    try {
      const body = harness.document.body;
      const breadcrumb = await waitForCondition(
        () => body.querySelector<HTMLButtonElement>('[data-testid="task-detail-parent-breadcrumb"]'),
        { label: "parent breadcrumb rendered" },
      );
      expect(breadcrumb.textContent).toContain("Parent Epic Task");
      await act(async () => {
        breadcrumb.click();
        await Promise.resolve();
      });
      expect(selectedParents).toEqual([parentTask.id]);

      // Online bridge green dot visible; steering bar collapsed behind explicit Manage & steer toggle
      await waitForCondition(
        () => body.querySelector<HTMLElement>('[data-testid="task-bridge-online-indicator"]'),
        { label: "bridge online indicator rendered" },
      );
      expect(body.querySelector('[data-testid="task-delegate-steering-bar"]')).toBeNull();
      const manageToggle = body.querySelector<HTMLButtonElement>('[data-testid="task-delegate-manage-toggle"]')!;
      expect(manageToggle).not.toBeNull();
      await act(async () => {
        manageToggle.click();
        await Promise.resolve();
      });
      expect(body.querySelector('[data-testid="task-delegate-steering-bar"]')).not.toBeNull();

      // Escape during subtask rename cancels without blur committing
      const renameBtn = body.querySelector<HTMLButtonElement>(`[data-testid="task-subtask-rename-${subtask.id}"]`)!;
      await act(async () => {
        renameBtn.click();
        await Promise.resolve();
      });
      const renameInput = await waitForCondition(
        () => body.querySelector<HTMLInputElement>(`[data-testid="task-subtask-rename-input-${subtask.id}"]`),
        { label: "subtask rename input rendered" },
      );
      await act(async () => {
        renameInput.value = "Draft Should Not Save";
        renameInput.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
        renameInput.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        renameInput.dispatchEvent(new harness!.window.FocusEvent("blur", { bubbles: true }));
        await Promise.resolve();
      });
      expect(updatedTitles).toEqual([]);

      // Fail-closed capability gating hides ThreadSteeringBar when readonly
      await act(async () => {
        currentWhoami = {
          workspaceId: "ws_default",
          principalKind: "api_token",
          tokenId: "tok_ro",
          tokenName: "RO",
          userId: null,
          scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
          visibleSpaces: [],
          effectiveSummary: {
            permission: "read",
            allowedSpaceIds: "*",
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: null,
            denyHardDelete: true,
          },
        };
        queryClient.setQueryData(inkadeQueryKeys.whoami(), currentWhoami);
        await Promise.resolve();
      });
      await waitForCondition(
        () => (body.querySelector('[data-testid="task-delegate-steering-bar"]') === null ? true : null),
        { label: "steering bar hidden when readonly" },
      );

      // Without a matching online bridge consumer, manage/steer toggle is hidden even for admin
      await act(async () => {
        queryClient.setQueryData(inkadeQueryKeys.whoami(), {
          workspaceId: "ws_default",
          principalKind: "user",
          tokenId: null,
          tokenName: "",
          userId: "usr_owner",
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
          visibleSpaces: [],
          effectiveSummary: {
            permission: "admin",
            allowedSpaceIds: "*",
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: null,
            denyHardDelete: false,
          },
        });
        queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
        await Promise.resolve();
      });
      await waitForCondition(
        () => (body.querySelector('[data-testid="task-delegate-manage-toggle"]') === null ? true : null),
        { label: "manage/steer toggle hidden without matching online bridge" },
      );

      // More properties section uses GridDisclosure instead of raw hidden toggle
      const moreBody = body.querySelector<HTMLElement>('[data-testid="task-more-properties-body"]');
      expect(moreBody?.closest('[data-slot="grid-disclosure"]')).not.toBeNull();
    } finally {
      await app.unmount();
    }
  });

  it("renders a structured 3-section skeleton while TaskDetailDrawer is loading", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <TaskDetailDrawer
        loading
        onOpenChange={() => {}}
        onSave={() => Promise.resolve()}
        open
        task={null}
        todayDate="2026-12-05"
      />,
      { container: harness.container },
    );
    try {
      const loadingEl = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="task-detail-loading"]'),
        { label: "task detail 3-section loading skeleton" },
      );
      expect(loadingEl.getAttribute("aria-busy")).toBe("true");
      expect(loadingEl.children.length).toBe(3);
    } finally {
      await handle.unmount();
    }
  });
});
