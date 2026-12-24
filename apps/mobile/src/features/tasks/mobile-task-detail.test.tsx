import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  resolveDailyCalendarParts,
  todayLocalDateString,
  type EntityCommentListItem,
  type ProjectRecord,
  type Space,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { hydrateQueryClientFromReplica } from "@inkade/client-runtime";
import React, { act } from "react";
import { computeNextWeekIsoDate } from "./task-helpers.ts";
import { createOfflineFallbackWhoami } from "../../store/whoami-cache.ts";
import { ensureRnModuleMocks, setMockRouteParams } from "../../test-utils/rn-module-mocks.ts";
import type { RecordedMockRequest } from "../../test-utils/rn-mock-client.ts";
import {
  renderMobileScreen,
  type RenderMobileScreenOptions,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let MobileTasksScreen: React.ComponentType;
let TaskDetailRouteScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  MobileTasksScreen = (await import("../../../app/(tabs)/tasks.tsx")).default;
  TaskDetailRouteScreen = (await import("../../../app/task/[taskId].tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

const WS = asWorkspaceId("ws_main");
const SPC = asSpaceId("spc_inbox");
const TODO_STATE = asWorkflowStateId("wst_todo");
const FIXED_ISO = "2026-12-08T00:00:00.000Z";

function buildTask(index: number, overrides: Partial<TaskRecord> = {}): TaskRecord {
  const key = `RD-${index}`;
  return {
    id: asTaskId(`tsk_rd_${index}`),
    workspaceId: WS,
    spaceId: SPC,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: index,
    taskKey: key,
    orderKey: String(index).padStart(4, "0"),
    title: `Task ${key}`,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: TODO_STATE,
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

function buildTasks(count = 207): TaskRecord[] {
  return Array.from({ length: count }, (_, idx) => buildTask(idx + 1));
}

function buildWorkflowStates(): readonly WorkflowStateRecord[] {
  return [
    {
      id: TODO_STATE,
      workspaceId: WS,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    },
    {
      id: asWorkflowStateId("wst_progress"),
      workspaceId: WS,
      scopeType: "workspace",
      scopeId: null,
      name: "In Progress",
      category: "started",
      color: "sky",
      position: 1,
      isDefault: false,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    },
  ];
}

function listPageRequests(screen: RenderedMobileScreen): readonly RecordedMockRequest[] {
  return screen.requests.filter(
    (req) =>
      req.method === "GET" &&
      req.path === "/api/v1/tasks" &&
      new URLSearchParams(req.search).get("scheduledState") !== "unscheduled",
  );
}

function detailRequests(screen: RenderedMobileScreen): readonly RecordedMockRequest[] {
  return screen.requests.filter(
    (req) => req.method === "GET" && req.path.startsWith("/api/v1/tasks/"),
  );
}

function expectNoSecondListPage(screen: RenderedMobileScreen): void {
  const pages = listPageRequests(screen);
  expect(pages.length).toBeGreaterThan(0);
  for (const page of pages) {
    expect(new URLSearchParams(page.search).get("cursor")).toBeNull();
  }
}

async function renderDeepLink(
  taskId: string,
  options: RenderMobileScreenOptions = {},
): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(<TaskDetailRouteScreen />, {
    ...options,
    routeParams: { taskId, ...options.routeParams },
    seedData: { tasks: buildTasks(), ...options.seedData },
  });
  activeScreen = screen;
  return screen;
}

describe("P1-12 mobile full-screen task detail resolves any task ID independently of loaded list pages", () => {
  test("RD-200 deep link opens full-screen task detail and revalidates it by ID", async () => {
    const screen = await renderDeepLink("tsk_rd_200");
    const detail = await screen.waitFor(() => {
      const node = screen.queryByTestId("task-detail-screen");
      return node?.textContent?.includes("Task RD-200") ? node : null;
    });

    expect(detail.textContent).toContain("Task RD-200");
    expect(detailRequests(screen).some((req) => req.path === "/api/v1/tasks/tsk_rd_200")).toBe(true);
    expect(listPageRequests(screen)).toHaveLength(0);
  });

  test("RD-201 deep link opens full-screen task detail independently of page 1", async () => {
    const screen = await renderDeepLink("tsk_rd_201");
    const detail = await screen.waitFor(() => {
      const node = screen.queryByTestId("task-detail-screen");
      return node?.textContent?.includes("Task RD-201") ? node : null;
    });

    expect(detail.textContent).toContain("Task RD-201");
    expect(detailRequests(screen).some((req) => req.path === "/api/v1/tasks/tsk_rd_201")).toBe(true);
    expect(listPageRequests(screen)).toHaveLength(0);
  });

  test("RD-207 deep link opens full-screen task detail without prefetching list pages", async () => {
    const screen = await renderDeepLink("tsk_rd_207");
    const detail = await screen.waitFor(() => {
      const node = screen.queryByTestId("task-detail-screen");
      return node?.textContent?.includes("Task RD-207") ? node : null;
    });

    expect(detail.textContent).toContain("Task RD-207");
    expect(detailRequests(screen).some((req) => req.path === "/api/v1/tasks/tsk_rd_207")).toBe(true);
    expect(listPageRequests(screen)).toHaveLength(0);
  });

  test("loading deep link keeps the detail screen visible with an explicit loading state", async () => {
    const screen = await renderDeepLink("tsk_rd_207", {
      seedData: { tasks: buildTasks(), taskDetailDelayMs: 150 },
    });

    const loading = await screen.waitFor(() => screen.queryByTestId("task-detail-state-loading"));
    expect(loading.textContent).toContain("Loading task details");

    const detail = await screen.waitFor(() => {
      const node = screen.queryByTestId("task-detail-screen");
      return node?.textContent?.includes("Task RD-207") ? node : null;
    });
    expect(detail.textContent).toContain("Task RD-207");
  });

  test("offline cached RD-207 opens from the local replica without any network detail request", async () => {
    const tasks = buildTasks();

    const screen = await renderDeepLink("tsk_rd_207", {
      seedData: { tasks },
      seedReplicaTasks: tasks,
      isOnline: false,
    });
    const detail = await screen.waitFor(() => {
      const node = screen.queryByTestId("task-detail-screen");
      return node?.textContent?.includes("Task RD-207") ? node : null;
    });

    expect(detail.textContent).toContain("Task RD-207");
    expect(detailRequests(screen)).toHaveLength(0);
  });

  test("offline uncached RD-207 shows the offline-not-cached state instead of hiding the detail", async () => {
    const screen = await renderDeepLink("tsk_rd_207", { isOnline: false });

    const state = await screen.waitFor(() =>
      screen.queryByTestId("task-detail-state-offline_not_cached"),
    );
    expect(state.textContent).toContain("Not cached offline");
    expect(screen.queryByTestId("task-detail-state-not_found")).toBeNull();
  });

  test("403 shows the forbidden state with explicit exit instead of an editable detail", async () => {
    const screen = await renderDeepLink("tsk_rd_201", {
      seedData: { tasks: buildTasks(), deniedTaskIds: ["tsk_rd_201"] },
    });

    const state = await screen.waitFor(() => screen.queryByTestId("task-detail-state-forbidden"));
    expect(state.textContent).toContain("don't have access");
    expect(screen.queryByTestId("task-detail-delete-btn")).toBeNull();
  });

  test("404 shows the task-not-found state", async () => {
    const screen = await renderDeepLink("tsk_rd_999");

    const state = await screen.waitFor(() => screen.queryByTestId("task-detail-state-not_found"));
    expect(state.textContent).toContain("Task not found or deleted");
  });

  test("trashed task shows the deleted state instead of silently hiding the detail", async () => {
    const tasks = buildTasks();
    tasks[206] = buildTask(207, { trashedAt: FIXED_ISO });

    const screen = await renderDeepLink("tsk_rd_207", { seedData: { tasks } });
    const state = await screen.waitFor(() => screen.queryByTestId("task-detail-state-trashed"));

    expect(state.textContent).toContain("Task deleted");
  });

  test("tapping a task row hides taskKey/default Todo badge and pushes /task/[taskId] without resetting list state", async () => {
    const tasks = buildTasks();
    tasks[0] = buildTask(1, { taskKey: "INTERNAL-901", title: "Ship clean list row" });
    const screen = await renderMobileScreen(<MobileTasksScreen />, {
      seedData: { tasks, workflowStates: [...buildWorkflowStates()] },
    });
    activeScreen = screen;

    const row = await screen.waitFor(() => screen.queryByTestId("task-row-tsk_rd_1"));
    expect(row.textContent).toContain("Ship clean list row");
    expect(row.textContent).not.toContain("INTERNAL-901");
    expect(screen.queryByTestId("workflow-state-badge-wst_todo")).toBeNull();

    const listQueryEntries = screen.queryClient.getQueriesData({
      queryKey: ["workspace-adapter-tasks-list"],
    });
    const listQueryEntry = listQueryEntries[0];
    const cachedBefore = listQueryEntry?.[1];
    const listNodeBefore = screen.getByTestId("tasks-list");
    expect(cachedBefore).toBeTruthy();
    expect(listPageRequests(screen)).toHaveLength(1);

    await screen.press(row);
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/task/tsk_rd_1",
    });

    expect(screen.getByTestId("tasks-list")).toBe(listNodeBefore);
    expect(screen.getByTestId("task-row-tsk_rd_1")).toBeTruthy();
    expect(screen.queryClient.getQueryData(listQueryEntry![0])).toBe(cachedBefore);
    expect(listPageRequests(screen)).toHaveLength(1);
    expectNoSecondListPage(screen);
  });

  test("long-press opens the single-layer task quick sheet, updates status with undo feedback, and keeps dueDate", async () => {
    const task = buildTask(1, {
      scheduledDate: "2026-12-08",
      dueDate: "2026-12-20",
    });
    const screen = await renderMobileScreen(<MobileTasksScreen />, {
      seedData: { tasks: [task], workflowStates: [...buildWorkflowStates()] },
      seedReplicaTasks: [task],
    });
    activeScreen = screen;

    const row = await screen.waitFor(() => screen.queryByTestId("task-row-tsk_rd_1"));
    await screen.longPress(row);
    await screen.waitFor(() => screen.queryByTestId("task-quick-sheet"));
    expect(screen.getAllByTestId("task-quick-sheet")).toHaveLength(1);
    expect(screen.queryByTestId("task-detail-screen")).toBeNull();

    await screen.press(screen.getByTestId("task-quick-status-wst_progress"));
    await screen.waitFor(() => screen.queryByTestId("task-quick-sheet") === null);
    const updated = screen.seedState.tasks.find((item) => item.id === "tsk_rd_1");
    expect(updated?.statusId).toBe(asWorkflowStateId("wst_progress"));
    expect(updated?.dueDate).toBe("2026-12-20");
    await screen.waitFor(() => screen.queryByText(enUS.mobile.tasks.statusUpdatedToast));
    expect(screen.getByText(enUS.mobile.common.undo)).toBeTruthy();
  });

  test("explicit quick-action button schedules next week without touching dueDate", async () => {
    const task = buildTask(1, {
      scheduledDate: "2026-12-08",
      scheduledStartMin: 10 * 60,
      durationMin: 45,
      dueDate: "2026-12-20",
    });
    const screen = await renderMobileScreen(<MobileTasksScreen />, {
      seedData: { tasks: [task], workflowStates: [...buildWorkflowStates()] },
      seedReplicaTasks: [task],
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-row-tsk_rd_1"));
    await screen.press(screen.getByTestId("task-quick-action-tsk_rd_1"));
    await screen.waitFor(() => screen.queryByTestId("task-quick-sheet"));
    expect(screen.getAllByTestId("task-quick-sheet")).toHaveLength(1);
    expect(screen.queryByTestId("task-detail-screen")).toBeNull();

    await screen.press(screen.getByTestId("task-quick-next-week"));
    await screen.waitFor(() => screen.queryByTestId("task-quick-sheet") === null);
    const updated = screen.seedState.tasks.find((item) => item.id === "tsk_rd_1");
    const nextWeekIso = computeNextWeekIsoDate(todayLocalDateString());
    expect(updated?.scheduledDate).toBe(nextWeekIso);
    // "next week" always means the coming Monday, never today + 7.
    expect(resolveDailyCalendarParts(nextWeekIso)?.weekdayIndex).toBe(1);
    expect(updated?.scheduledStartMin).toBe(10 * 60);
    expect(updated?.durationMin).toBe(45);
    expect(updated?.dueDate).toBe("2026-12-20");
  });

  test("deep link with taskId and commentId forwards from Tasks tab to /task/[taskId], highlights target comment, and notices missing comments", async () => {
    const task = buildTask(1);
    const focusedCommentId = asEntityCommentId("cmt_task_focus_1");
    const taskComment: EntityCommentListItem = {
      id: focusedCommentId,
      workspaceId: WS,
      spaceId: SPC,
      targetType: "task",
      targetId: task.id,
      parentId: null,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: "Mobile task comment target",
      authorType: "human",
      authorId: null,
      authorName: "Bob",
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

    const tabScreen = await renderMobileScreen(<MobileTasksScreen />, {
      routeParams: { taskId: task.id, commentId: focusedCommentId },
      seedData: { tasks: [task], entityComments: [taskComment] },
    });
    activeScreen = tabScreen;
    await tabScreen.waitFor(() =>
      tabScreen.routerCalls.some(
        (call) =>
          call.method === "push" &&
          call.target === `/task/${task.id}?commentId=${focusedCommentId}`,
      ),
    );
    await tabScreen.unmount();
    activeScreen = null;

    let triggerRerender!: () => void;
    function DetailDeepLinkHarness(): React.ReactElement {
      const [, setTick] = React.useState(0);
      triggerRerender = () => setTick((v) => v + 1);
      return <TaskDetailRouteScreen />;
    }

    const screen = await renderMobileScreen(<DetailDeepLinkHarness />, {
      routeParams: { taskId: task.id, commentId: focusedCommentId },
      seedData: { tasks: [task], entityComments: [taskComment] },
    });
    activeScreen = screen;

    const focusedCard = await screen.waitFor(() =>
      screen.queryByTestId(`task-detail-comment-${focusedCommentId}`),
    );
    expect(focusedCard.textContent).toContain("Mobile task comment target");
    expect(focusedCard.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("task-detail-comment-missing")).toBeNull();

    // Missing commentId shows explicit missing-comment notice inside MobileTaskDetailScreen.
    act(() => {
      setMockRouteParams({ taskId: task.id, commentId: "cmt_missing_999" });
      triggerRerender();
    });
    const missingNotice = await screen.waitFor(() =>
      screen.queryByTestId("task-detail-comment-missing"),
    );
    expect(missingNotice.textContent).toContain(enUS.tasks.commentNotFoundNotice);
  });

  test("2A.2 removes duplicate header '+' and merges Unscheduled into top segmented switch without floating dock collision", async () => {
    const unscheduled = buildTask(1, { scheduledDate: null, title: "Unscheduled Backlog Item" });
    const screen = await renderMobileScreen(<MobileTasksScreen />, {
      seedData: { tasks: [unscheduled] },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("tasks-list"));
    expect(screen.queryByTestId("tasks-create-btn")).toBeNull();
    await screen.waitFor(() =>
      screen.getByTestId("tasks-mode-unscheduled").textContent?.includes("1") ? true : null,
    );

    await screen.press(screen.getByTestId("tasks-mode-unscheduled"));
    const pool = await screen.waitFor(() => {
      const node = screen.queryByTestId("agenda-unscheduled-pool");
      return node?.textContent?.includes("Unscheduled Backlog Item") ? node : null;
    });
    expect(pool.textContent).toContain("Unscheduled Backlog Item");
    expect(screen.queryByTestId("agenda-unscheduled-btn")).toBeNull();
  });

  test("2A.2b TaskDetail supports arbitrary calendar date selection for dueDate & scheduledDate, project/space reassignment, subtasks, and comment replies", async () => {
    const spcOther = asSpaceId("spc_research");
    const prjTarget = asProjectId("prj_mobile");
    const customSpaces: readonly Space[] = [
      {
        id: SPC,
        workspaceId: WS,
        parentId: null,
        slug: "inbox",
        name: "Inbox Space",
        color: "#6b7280",
        sortOrder: 0,
        archivedAt: null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
        icon: null,
        defaultKind: null,
        guidanceDocId: null,
      },
      {
        id: spcOther,
        workspaceId: WS,
        parentId: null,
        slug: "research",
        name: "Research Space",
        color: "#0ea5e9",
        sortOrder: 1,
        archivedAt: null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
        icon: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ];
    const customProjects: readonly ProjectRecord[] = [
      {
        id: prjTarget,
        workspaceId: WS,
        spaceId: SPC,
        name: "Mobile Rewrite",
        slug: "mobile-rewrite",
        summary: "",
        keyPrefix: "MOB",
        icon: null,
        color: "indigo",
        status: "planned",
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
        id: asProjectId("prj_other_space"),
        workspaceId: WS,
        spaceId: spcOther,
        name: "Research Only Project",
        slug: "research-only-project",
        summary: "",
        keyPrefix: "RES",
        icon: null,
        color: "sky",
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

    const parentTask = buildTask(1, {
      scheduledDate: todayLocalDateString(),
      dueDate: null,
      projectId: null,
      spaceId: SPC,
    });
    const existingSubtask = buildTask(2, {
      parentTaskId: parentTask.id,
      title: "Existing subtask",
      spaceId: SPC,
    });
    const rootCommentId = asEntityCommentId("cmt_root_reply_target");
    const rootComment: EntityCommentListItem = {
      id: rootCommentId,
      workspaceId: WS,
      spaceId: SPC,
      targetType: "task",
      targetId: parentTask.id,
      parentId: null,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: "Clarify acceptance criteria",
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
        tasks: [parentTask, existingSubtask],
        spaces: [...customSpaces],
        projects: [...customProjects],
        entityComments: [rootComment],
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-detail-due-date-pick-btn"));

    // 1. Arbitrary next-month calendar date for dueDate (does not alter scheduledDate)
    const todayDate = parseIsoToLocalCalendarDate(todayLocalDateString());
    const nextMonthDay15 = formatLocalIsoDate(
      new Date(todayDate.getFullYear(), todayDate.getMonth() + 1, 15),
    );
    await screen.press(screen.getByTestId("task-detail-due-date-pick-btn"));
    await screen.waitFor(() => screen.queryByTestId("task-detail-date-picker-next-month"));
    await screen.press(screen.getByTestId("task-detail-date-picker-next-month"));
    const dayCell = await screen.waitFor(() =>
      screen.queryByTestId(`task-detail-date-picker-day-${nextMonthDay15}`),
    );
    await screen.press(dayCell);
    await screen.waitFor(() =>
      screen.seedState.tasks.find((t) => t.id === parentTask.id)?.dueDate === nextMonthDay15
        ? true
        : null,
    );
    expect(screen.seedState.tasks.find((t) => t.id === parentTask.id)?.scheduledDate).toBe(
      todayLocalDateString(),
    );

    // 2. Arbitrary date picker for scheduledDate (tomorrow preset inside picker)
    const tomorrowIso = formatLocalIsoDate(
      new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate() + 1),
    );
    await screen.press(screen.getByTestId("task-detail-scheduled-date-pick-btn"));
    const tomorrowBtn = await screen.waitFor(() =>
      screen.queryByTestId("task-detail-date-picker-tomorrow"),
    );
    await screen.press(tomorrowBtn);
    await screen.waitFor(() =>
      screen.seedState.tasks.find((t) => t.id === parentTask.id)?.scheduledDate === tomorrowIso
        ? true
        : null,
    );
    expect(screen.seedState.tasks.find((t) => t.id === parentTask.id)?.dueDate).toBe(
      nextMonthDay15,
    );

    // 3. Project & Space reassignment (project picker must exclude projects from other spaces)
    await screen.press(screen.getByTestId("task-detail-project-row"));
    const projChip = await screen.waitFor(() =>
      screen.queryByTestId(`task-detail-project-chip-${prjTarget}`),
    );
    expect(screen.queryByTestId("task-detail-project-chip-prj_other_space")).toBeNull();
    await screen.press(projChip);
    await screen.waitFor(() =>
      screen.seedState.tasks.find((t) => t.id === parentTask.id)?.projectId === prjTarget
        ? true
        : null,
    );

    await screen.press(screen.getByTestId("task-detail-space-row"));
    const spaceChip = await screen.waitFor(() =>
      screen.queryByTestId(`task-detail-space-chip-${spcOther}`),
    );
    await screen.press(spaceChip);
    await screen.waitFor(() =>
      screen.seedState.tasks.find((t) => t.id === parentTask.id)?.spaceId === spcOther
        ? true
        : null,
    );

    // 4. Subtasks list + toggle + inline creation
    const existingSubRow = await screen.waitFor(() =>
      screen.queryByTestId(`task-detail-subtask-row-${existingSubtask.id}`),
    );
    expect(existingSubRow.textContent).toContain("Existing subtask");

    await screen.changeText(
      screen.getByTestId("task-detail-subtask-input") as HTMLInputElement,
      "Verify edge case",
    );
    await screen.press(screen.getByTestId("task-detail-subtask-add-btn"));
    const createdSubtask = await screen.waitFor(
      () =>
        screen.seedState.tasks.find(
          (t) => t.parentTaskId === parentTask.id && t.title === "Verify edge case",
        ) ?? null,
    );
    expect(createdSubtask.parentTaskId).toBe(parentTask.id);
    expect(createdSubtask.title).toBe("Verify edge case");

    // Replay a coalesced parent + child delta after the server has returned both rows.
    const childrenKey = inkadeQueryKeys.taskSubtasks(parentTask.id);
    const childIds = () => screen.queryClient.getQueryData<readonly TaskRecord[]>(childrenKey)?.map((t) => t.id);
    await screen.waitFor(() => {
      const ids = childIds();
      return ids?.includes(existingSubtask.id) && ids.includes(createdSubtask.id);
    });
    await act(async () => {
      await hydrateQueryClientFromReplica(screen.queryClient, screen.replicaStore, {
        online: true,
        hasPendingOutbox: true,
        delta: { upserts: [parentTask, createdSubtask].map((task) => ({ entityType: "task", entityId: task.id })) },
      });
    });
    expect(childIds()).toContain(existingSubtask.id);
    expect(childIds()).toContain(createdSubtask.id);

    const existingSubCheck = await screen.waitFor(() => {
      const newRow = screen.queryByTestId(`task-detail-subtask-row-${createdSubtask.id}`);
      const prevRow = screen.queryByTestId(`task-detail-subtask-row-${existingSubtask.id}`);
      const prevCheck = screen.queryByTestId(`task-detail-subtask-check-${existingSubtask.id}`);
      if (
        !newRow?.textContent?.includes("Verify edge case") ||
        !prevRow?.textContent?.includes("Existing subtask") ||
        !prevCheck ||
        prevCheck.hasAttribute("disabled") ||
        prevCheck.getAttribute("aria-disabled") === "true"
      ) {
        return null;
      }
      return prevCheck;
    });
    await screen.press(existingSubCheck);
    const completedSubtask = await screen.waitFor(() => {
      const current = screen.seedState.tasks.find((t) => t.id === existingSubtask.id);
      return current && typeof current.completedAt === "string" && current.completedAt.length > 0
        ? current
        : null;
    });
    expect(completedSubtask.id).toBe(existingSubtask.id);
    expect(completedSubtask.completedAt).toBeTruthy();

    // 5. Comment reply composer
    const replyBtn = await screen.waitFor(() =>
      screen.queryByTestId(`task-detail-comment-reply-btn-${rootCommentId}`),
    );
    await screen.press(replyBtn);
    const replyInput = await screen.waitFor(() =>
      screen.queryByTestId("task-detail-comment-reply-input"),
    );
    await screen.changeText(replyInput as HTMLInputElement, "Updated spec notes");
    const replySubmit = await screen.waitFor(() =>
      screen.queryByTestId("task-detail-comment-reply-submit"),
    );
    await screen.press(replySubmit);
    await screen.waitFor(() =>
      screen.seedState.entityComments.some(
        (c) => c.parentId === rootCommentId && c.bodyMarkdown === "Updated spec notes",
      )
        ? true
        : null,
    );
  });

  test("switching TaskDetail between tasks resets unsent subtask and comment reply drafts", async () => {
    const taskA = buildTask(1, { title: "Task Alpha" });
    const taskB = buildTask(2, { title: "Task Beta" });
    const commentAId = asEntityCommentId("cmt_draft_leak_a");
    const commentA: EntityCommentListItem = {
      id: commentAId,
      workspaceId: WS,
      spaceId: SPC,
      targetType: "task",
      targetId: taskA.id,
      parentId: null,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: "Alpha discussion",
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

    let triggerRerender!: () => void;
    function SwitchTaskHarness(): React.ReactElement {
      const [, setTick] = React.useState(0);
      triggerRerender = () => setTick((v) => v + 1);
      return <TaskDetailRouteScreen />;
    }

    const screen = await renderMobileScreen(<SwitchTaskHarness />, {
      routeParams: { taskId: taskA.id },
      seedData: { tasks: [taskA, taskB], entityComments: [commentA] },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-detail-subtask-input"));
    await screen.changeText(
      screen.getByTestId("task-detail-subtask-input") as HTMLInputElement,
      "Unsent subtask draft",
    );
    await screen.press(screen.getByTestId(`task-detail-comment-reply-btn-${commentAId}`));
    await screen.changeText(
      screen.getByTestId("task-detail-comment-reply-input") as HTMLInputElement,
      "Unsent comment reply",
    );

    act(() => {
      setMockRouteParams({ taskId: taskB.id });
      triggerRerender();
    });
    await screen.waitFor(() =>
      screen.queryByTestId("task-detail-screen")?.textContent?.includes("Task Beta") ? true : null,
    );

    const subtaskInputB = screen.getByTestId("task-detail-subtask-input") as HTMLInputElement;
    const commentReplyInputB = screen.getByTestId("task-detail-comment-reply-input") as HTMLInputElement;
    expect(subtaskInputB.value).toBe("");
    expect(commentReplyInputB.value).toBe("");
  });

  test("scoped token sessions never request /workspaces/:id/members on task detail or tasks list while user sessions do", async () => {
    const task = buildTask(1, { title: "Scoped token visible task" });
    const tokenWhoami = {
      ...createOfflineFallbackWhoami("token"),
      workspaceId: WS,
      principalKind: "token" as const,
      scope: {
        permission: "write" as const,
        spaceIds: "*" as const,
        includeDescendants: true,
        denyHardDelete: false,
      },
      effectiveSummary: {
        permission: "write" as const,
        allowedSpaceIds: "*" as const,
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
      },
    };
    const isMembersRequest = (path: string): boolean =>
      path.endsWith("/members") || path.includes("/members/");

    const tokenDetail = await renderDeepLink(task.id, {
      seedData: { tasks: [task], whoami: tokenWhoami },
    });
    activeScreen = tokenDetail;
    const detailNode = await tokenDetail.waitFor(() => {
      const node = tokenDetail.queryByTestId("task-detail-screen");
      return node?.textContent?.includes("Scoped token visible task") ? node : null;
    });
    expect(detailNode.textContent).toContain("Scoped token visible task");
    expect(tokenDetail.requests.some((req) => isMembersRequest(req.path))).toBe(false);
    await tokenDetail.unmount();
    activeScreen = null;

    const userDetail = await renderDeepLink(task.id, {
      seedData: { tasks: [task] },
    });
    activeScreen = userDetail;
    await userDetail.waitFor(() =>
      userDetail.requests.some((req) => req.path === `/api/v1/workspaces/${WS}/members`),
    );
    await userDetail.unmount();
    activeScreen = null;

    const tokenList = await renderMobileScreen(<MobileTasksScreen />, {
      seedData: { tasks: [task], whoami: tokenWhoami },
    });
    activeScreen = tokenList;
    await tokenList.waitFor(() => tokenList.queryByTestId(`task-row-${task.id}`));
    expect(tokenList.requests.some((req) => isMembersRequest(req.path))).toBe(false);
    await tokenList.unmount();
    activeScreen = null;

    const userList = await renderMobileScreen(<MobileTasksScreen />, {
      seedData: { tasks: [task] },
    });
    activeScreen = userList;
    await userList.waitFor(() => userList.queryByTestId(`task-row-${task.id}`));
    await userList.waitFor(() =>
      userList.requests.some((req) => req.path === `/api/v1/workspaces/${WS}/members`),
    );
  });
});
