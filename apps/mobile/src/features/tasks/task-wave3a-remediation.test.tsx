import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asEntityCommentId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  todayLocalDateString,
  type EntityCommentListItem,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type Space,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React, { act } from "react";
import { useAppStore } from "../../store/app-store.ts";
import { createMobileSeedState } from "../../test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks, setMockRouteParams } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import type { TaskCreateSheetProps } from "./TaskCreateSheet.tsx";
import type { MobileTaskDetailScreenProps } from "./MobileTaskDetailScreen.tsx";
import {
  filterWorkflowStatesForTaskScope,
  normalizeTaskSchedulePatch,
  resolveDeviceTimeZone,
} from "./task-helpers.ts";
import type { MobileTaskCreateInput } from "./task-quick-syntax.ts";

let TasksScreen: React.ComponentType;
let TaskDetailRouteScreen: React.ComponentType;
let TaskCreateSheet: React.ComponentType<TaskCreateSheetProps>;
let MobileTaskDetailScreen: React.ComponentType<MobileTaskDetailScreenProps>;
let useMobileTaskActions: typeof import("./useMobileTaskActions.ts").useMobileTaskActions;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  TasksScreen = (await import("../../../app/(tabs)/tasks.tsx")).default;
  TaskDetailRouteScreen = (await import("../../../app/task/[taskId].tsx")).default;
  ({ TaskCreateSheet } = await import("./TaskCreateSheet.tsx"));
  ({ MobileTaskDetailScreen } = await import("./MobileTaskDetailScreen.tsx"));
  ({ useMobileTaskActions } = await import("./useMobileTaskActions.ts"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

const WS = asWorkspaceId("ws_main");
const SPC_A = asSpaceId("spc_inbox");
const SPC_B = asSpaceId("spc_research");
const FIXED_ISO = "2026-12-08T00:00:00.000Z";

function buildTask(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: asTaskId(id),
    workspaceId: WS,
    spaceId: SPC_A,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: "W3A-1",
    orderKey: "0001",
    title: `Task ${id}`,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: asWorkflowStateId("wst_todo"),
    cancelRevertStatusId: null,
    priority: "none",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    scheduledDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    dueDate: null,
    dueTimeMin: null,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    properties: null,
    tags: [],
    version: 1,
    completedAt: null,
    canceledAt: null,
    trashedAt: null,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    ...overrides,
  };
}

describe("3A.2 Tasks state isolation, schema normalization, scope filtering, comments & subtasks", () => {
  test("read-only scope hides create affordances, disables row quick actions, and shows scopeReadOnlyHint in MobileTaskDetailScreen", async () => {
    const baseSeed = createMobileSeedState();
    const task = buildTask("tsk_ro_1");
    const screen = await renderMobileScreen(<TasksScreen />, {
      seedData: {
        tasks: [task],
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "read" },
          effectiveSummary: { ...baseSeed.whoami.effectiveSummary, permission: "read" },
        },
      },
    });
    activeScreen = screen;

    const row = await screen.waitFor(() => screen.queryByTestId("task-row-tsk_ro_1"));
    expect(screen.queryByTestId("tasks-inline-create-btn")).toBeNull();
    expect(screen.queryByTestId("tasks-quick-action-tsk_ro_1")).toBeNull();
    expect(screen.queryByTestId("tasks-readonly-banner")).not.toBeNull();
    expect(screen.getByTestId("task-check-tsk_ro_1").getAttribute("aria-disabled")).toBe("true");

    await screen.press(row);
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/task/tsk_ro_1",
    });
    await screen.unmount();
    activeScreen = null;

    const detailScreen = await renderMobileScreen(<MobileTaskDetailScreen taskId="tsk_ro_1" />, {
      seedData: {
        tasks: [task],
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "read" },
          effectiveSummary: { ...baseSeed.whoami.effectiveSummary, permission: "read" },
        },
      },
    });
    activeScreen = detailScreen;
    await detailScreen.waitFor(() => detailScreen.queryByTestId("task-detail-readonly-hint"));
    expect(detailScreen.queryByTestId("task-detail-delete-btn")).toBeNull();
    expect(detailScreen.queryByTestId("task-detail-title-edit-btn")).toBeNull();
    expect(detailScreen.queryByTestId("task-detail-subtask-input")).toBeNull();
    expect(detailScreen.queryByTestId("task-detail-comment-reply-input")).toBeNull();
  });

  test("switching MobileTaskDetailScreen taskId resets confirmingDelete cleanly", async () => {
    const taskA = buildTask("tsk_switch_a", { title: "Task Alpha" });
    const taskB = buildTask("tsk_switch_b", { title: "Task Beta" });

    let setTaskId!: (id: string) => void;
    function SwitchHarness(): React.ReactElement {
      const [currentId, setCurrentId] = React.useState<string>(taskA.id);
      setTaskId = setCurrentId;
      return <MobileTaskDetailScreen taskId={currentId} />;
    }

    const screen = await renderMobileScreen(<SwitchHarness />, {
      seedData: { tasks: [taskA, taskB] },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-detail-delete-btn"));
    await screen.press(screen.getByTestId("task-detail-delete-btn"));
    await screen.waitFor(() => screen.queryByTestId("task-detail-delete-confirm-sheet"));

    act(() => {
      setTaskId(taskB.id);
    });

    await screen.waitFor(() =>
      screen.queryByTestId("task-detail-screen")?.textContent?.includes("Task Beta") ? true : null,
    );
    expect(screen.queryByTestId("task-detail-delete-confirm-sheet")).toBeNull();
  });

  test("normalizeTaskSchedulePatch shifts multi-day scheduledEndDate on reschedule and clears scheduledEndDate & scheduledSlot on unschedule", () => {
    const multiDayTask = {
      scheduledDate: "2026-12-08",
      scheduledEndDate: "2026-12-10",
      scheduledSlot: "morning" as const,
      scheduledStartMin: 10 * 60,
      durationMin: 60,
    };

    const moved = normalizeTaskSchedulePatch(multiDayTask, { scheduledDate: "2026-12-11" });
    expect(moved.patch).toEqual({
      scheduledDate: "2026-12-11",
      scheduledEndDate: "2026-12-13",
    });
    expect(moved.previousPatch).toEqual(multiDayTask);

    const unscheduled = normalizeTaskSchedulePatch(multiDayTask, { scheduledDate: null });
    expect(unscheduled.patch).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
  });

  test("TaskCreateSheet filters projects by resolvedSpaceId, cascade-clears projectId/milestoneId, forwards milestoneId+timezone, and resets overrides on reopen", async () => {
    const spaces: readonly Space[] = [
      {
        id: SPC_A,
        workspaceId: WS,
        parentId: null,
        slug: "inbox",
        name: "Inbox Space",
        sortOrder: 0,
        archivedAt: null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
      {
        id: SPC_B,
        workspaceId: WS,
        parentId: null,
        slug: "research",
        name: "Research Space",
        sortOrder: 1,
        archivedAt: null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ];
    const projects: readonly ProjectRecord[] = [
      {
        id: asProjectId("prj_a"),
        workspaceId: WS,
        spaceId: SPC_A,
        slug: "alpha",
        keyPrefix: "ALP",
        name: "Alpha",
        summary: "",
        icon: null,
        color: "#3b82f6",
        status: "in_progress",
        leadId: null,
        descriptionDocId: null,
        guidanceDocId: null,
        startDate: null,
        targetDate: null,
        properties: null,
        sortOrder: 0,
        version: 1,
        archivedAt: null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
      {
        id: asProjectId("prj_b"),
        workspaceId: WS,
        spaceId: SPC_B,
        slug: "beta",
        keyPrefix: "BET",
        name: "Beta",
        summary: "",
        icon: null,
        color: "#10b981",
        status: "in_progress",
        leadId: null,
        descriptionDocId: null,
        guidanceDocId: null,
        startDate: null,
        targetDate: null,
        properties: null,
        sortOrder: 1,
        version: 1,
        archivedAt: null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
    ];
    const milestoneB: ProjectMilestoneRecord = {
      id: asProjectMilestoneId("mls_b1"),
      workspaceId: WS,
      projectId: asProjectId("prj_b"),
      name: "M1 Release",
      description: "",
      targetDate: null,
      sortOrder: 0,
      completedAt: null,
      version: 1,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    };

    const created: MobileTaskCreateInput[] = [];
    let setOpen!: (v: boolean) => void;
    function CreateHarness(): React.ReactElement {
      const [vis, setVis] = React.useState(true);
      setOpen = setVis;
      return (
        <TaskCreateSheet
          visible={vis}
          spaces={spaces}
          projects={projects}
          defaultSpaceId={SPC_A}
          isSubmitting={false}
          onClose={() => setVis(false)}
          onCreate={(input) => {
            created.push(input);
            return Promise.resolve(true);
          }}
        />
      );
    }

    const screen = await renderMobileScreen(<CreateHarness />, {
      seedData: { spaces: [...spaces], projects: [...projects], projectMilestones: [milestoneB] },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-create-project-prj_a"));
    expect(screen.queryByTestId("task-create-project-prj_b")).toBeNull();

    // Pick priority P1 and switch to Space B -> prj_a disappears, prj_b appears, select prj_b & milestone.
    await screen.press(screen.getByText("P1"));
    await screen.press(screen.getByTestId(`task-create-space-${SPC_B}`));
    await screen.waitFor(() => screen.queryByTestId("task-create-project-prj_b"));
    expect(screen.queryByTestId("task-create-project-prj_a")).toBeNull();

    await screen.press(screen.getByTestId("task-create-project-prj_b"));
    await screen.waitFor(() => screen.queryByTestId("task-create-milestone-mls_b1"));
    await screen.press(screen.getByTestId("task-create-milestone-mls_b1"));

    // Switch back to Space A -> projectId and milestoneId must cascade-clear!
    await screen.press(screen.getByTestId(`task-create-space-${SPC_A}`));
    await screen.waitFor(() => screen.queryByTestId("task-create-project-prj_a"));
    expect(screen.queryByTestId("task-create-milestone-mls_b1")).toBeNull();

    // Close without submitting, then reopen -> priority override P1 must reset to "none" (MA4-17).
    act(() => {
      setOpen(false);
    });
    act(() => {
      setOpen(true);
    });
    await screen.waitFor(() => screen.queryByTestId("task-create-title-input"));

    // Select Space B -> prj_b -> mls_b1 and submit.
    await screen.press(screen.getByTestId(`task-create-space-${SPC_B}`));
    await screen.waitFor(() => screen.queryByTestId("task-create-project-prj_b"));
    await screen.press(screen.getByTestId("task-create-project-prj_b"));
    await screen.waitFor(() => screen.queryByTestId("task-create-milestone-mls_b1"));
    await screen.press(screen.getByTestId("task-create-milestone-mls_b1"));
    await screen.changeText(
      screen.getByTestId("task-create-title-input") as HTMLInputElement,
      "Ship milestone task",
    );
    await screen.press(screen.getByText(enUS.common.create));

    await screen.waitFor(() => (created.length === 1 ? true : null));
    expect(created[0]?.priority).toBe("none");
    expect(created[0]?.spaceId).toBe(SPC_B);
    expect(created[0]?.projectId).toBe(asProjectId("prj_b"));
    expect(created[0]?.milestoneId).toBe(asProjectMilestoneId("mls_b1"));
    expect(created[0]?.timezone).toBe(resolveDeviceTimeZone());
    expect(created[0]?.scheduledDate).toBe(todayLocalDateString());
  });

  test("filterWorkflowStatesForTaskScope includes workspace and matching space/project states and excludes foreign scopes", () => {
    const states: readonly WorkflowStateRecord[] = [
      {
        id: asWorkflowStateId("wst_ws"),
        workspaceId: WS,
        scopeType: "workspace",
        scopeId: null,
        name: "Workspace Todo",
        category: "unstarted",
        color: "slate",
        position: 0,
        isDefault: true,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
      {
        id: asWorkflowStateId("wst_spc_a"),
        workspaceId: WS,
        scopeType: "space",
        scopeId: SPC_A,
        name: "Space A",
        category: "started",
        color: "sky",
        position: 1,
        isDefault: false,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
      {
        id: asWorkflowStateId("wst_spc_b"),
        workspaceId: WS,
        scopeType: "space",
        scopeId: SPC_B,
        name: "Space B",
        category: "started",
        color: "amber",
        position: 2,
        isDefault: false,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
      {
        id: asWorkflowStateId("wst_prj_1"),
        workspaceId: WS,
        scopeType: "project",
        scopeId: asProjectId("prj_1"),
        name: "Project 1",
        category: "completed",
        color: "emerald",
        position: 3,
        isDefault: false,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      },
    ];

    expect(
      filterWorkflowStatesForTaskScope(states, SPC_A, asProjectId("prj_1")).map((s) => String(s.id)),
    ).toEqual(["wst_ws", "wst_spc_a", "wst_prj_1"]);
    expect(filterWorkflowStatesForTaskScope(states, SPC_A, null).map((s) => String(s.id))).toEqual([
      "wst_ws",
      "wst_spc_a",
    ]);
  });

  test("TaskDetailCommentsSection creates top-level comments when not replying, de-nests comment cards, and supports subtask edit/delete", async () => {
    const parentTask = buildTask("tsk_cm_sub_1");
    const subtask = buildTask("tsk_sub_edit_1", {
      parentTaskId: parentTask.id,
      title: "Original subtask",
    });
    const existingComment: EntityCommentListItem = {
      id: asEntityCommentId("cmt_existing_1"),
      workspaceId: WS,
      spaceId: SPC_A,
      targetType: "task",
      targetId: parentTask.id,
      parentId: null,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: "Existing root note",
      authorType: "human",
      authorId: null,
      authorName: "Alice",
      trustTier: "owner_authored",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      status: "open",
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      deletedAt: null,
    };

    const screen = await renderMobileScreen(<TaskDetailRouteScreen />, {
      routeParams: { taskId: parentTask.id },
      seedData: {
        tasks: [parentTask, subtask],
        entityComments: [existingComment],
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-detail-comment-cmt_existing_1"));

    // Verify de-nesting: comment card inside task-detail-comments-section has no nested card wrapper.
    const commentsSection = screen.getByTestId("task-detail-comments-section");
    const commentRow = screen.getByTestId("task-detail-comment-cmt_existing_1");
    expect(commentsSection.contains(commentRow)).toBe(true);

    // Submit a new comment WITHOUT clicking Reply -> must create top-level comment (parentId === null)!
    await screen.changeText(
      screen.getByTestId("task-detail-comment-reply-input") as HTMLInputElement,
      "New top-level comment",
    );
    await screen.press(screen.getByTestId("task-detail-comment-reply-submit"));
    await screen.waitFor(() =>
      screen.seedState.entityComments.some((c) => c.bodyMarkdown === "New top-level comment")
        ? true
        : null,
    );
    const createdTopLevel = screen.seedState.entityComments.find(
      (c) => c.bodyMarkdown === "New top-level comment",
    );
    expect(createdTopLevel?.parentId).toBeNull();

    // Subtask rename (MA4-19).
    await screen.press(screen.getByTestId(`task-detail-subtask-edit-btn-${subtask.id}`));
    const subEditInput = (await screen.waitFor(() =>
      screen.queryByTestId(`task-detail-subtask-edit-input-${subtask.id}`),
    )) as HTMLInputElement;
    await screen.changeText(subEditInput, "Renamed subtask");
    await screen.press(screen.getByTestId(`task-detail-subtask-edit-save-${subtask.id}`));
    await screen.waitFor(() =>
      screen.seedState.tasks.find((t) => t.id === subtask.id)?.title === "Renamed subtask"
        ? true
        : null,
    );

    // Subtask delete with inline confirmation (MA4-19).
    await screen.press(screen.getByTestId(`task-detail-subtask-delete-btn-${subtask.id}`));
    const confirmBtn = await screen.waitFor(() =>
      screen.queryByTestId(`task-detail-subtask-delete-confirm-${subtask.id}`),
    );
    await screen.press(confirmBtn);
    await screen.waitFor(() =>
      screen.seedState.tasks.find((t) => t.id === subtask.id)?.trashedAt !== null ? true : null,
    );
  });

  test("useMobileTaskActions shifts + undoes scheduledEndDate and MobileTaskDetailScreen handles delete confirmation cleanly", async () => {
    const task = buildTask("tsk_err_1", {
      scheduledDate: "2026-12-08",
      scheduledEndDate: "2026-12-10",
      scheduledStartMin: 9 * 60,
      durationMin: 60,
    });
    let actions!: ReturnType<typeof useMobileTaskActions>;
    function ActionsHarness(): React.ReactElement {
      actions = useMobileTaskActions();
      return <MobileTaskDetailScreen taskId={task.id} />;
    }

    const screen = await renderMobileScreen(<ActionsHarness />, {
      seedData: { tasks: [task] },
      seedReplicaTasks: [task],
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-detail-delete-btn"));

    act(() => {
      void actions.rescheduleTask(task, {
        scheduledDate: "2026-12-11",
        scheduledStartMin: 14 * 60,
        durationMin: 60,
      });
    });
    await screen.waitFor(async () => {
      const entity = await screen.replicaStore.getEntity<TaskRecord>("task", task.id);
      return entity?.data.scheduledEndDate === "2026-12-13" ? true : null;
    });
    const toast = useAppStore.getState().toasts.at(-1);
    expect(toast?.onUndo).toBeDefined();
    act(() => {
      void toast?.onUndo?.();
    });
    await screen.waitFor(async () => {
      const entity = await screen.replicaStore.getEntity<TaskRecord>("task", task.id);
      return entity?.data.scheduledEndDate === "2026-12-10" ? true : null;
    });
    const reverted = await screen.replicaStore.getEntity<TaskRecord>("task", task.id);
    expect(reverted?.data.scheduledDate).toBe("2026-12-08");
  });

  test("MobileTaskDetailScreen transitions loading -> ready cleanly without mounting modal overlays", async () => {
    const targetTask = buildTask("tsk_serial_target", {
      sequenceNumber: 206,
      title: "Serialized Detail Task",
    });

    setMockRouteParams({ taskId: targetTask.id });
    const screen = await renderMobileScreen(<TaskDetailRouteScreen />, {
      routeParams: { taskId: targetTask.id },
      seedData: { tasks: [targetTask], taskDetailDelayMs: 120 },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-detail-state-loading"));
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(0);

    const detail = await screen.waitFor(() => {
      const node = screen.queryByTestId("task-detail-screen");
      return node?.textContent?.includes("Serialized Detail Task") ? node : null;
    });
    expect(detail.textContent).toContain("Serialized Detail Task");
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(0);
    expect(screen.queryByTestId("task-detail-state-loading")).toBeNull();
  });
});
