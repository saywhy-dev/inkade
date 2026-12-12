import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type TaskRecord,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import type { RecordedMockRequest } from "../../test-utils/rn-mock-client.ts";
import {
  renderMobileScreen,
  type RenderMobileScreenOptions,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let MobileTasksScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  MobileTasksScreen = (await import("../../../app/tasks.tsx")).default;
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

function listPageRequests(screen: RenderedMobileScreen): readonly RecordedMockRequest[] {
  return screen.requests.filter((req) => req.method === "GET" && req.path === "/api/v1/tasks");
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
    expect(new URLSearchParams(page.search).get("offset") ?? "0").toBe("0");
  }
}

async function renderDeepLink(
  taskId: string,
  options: RenderMobileScreenOptions = {},
): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(<MobileTasksScreen />, {
    ...options,
    routeParams: { taskId },
    seedData: { tasks: buildTasks(), ...options.seedData },
  });
  activeScreen = screen;
  return screen;
}

describe("P1-12 mobile task detail resolves any task ID independently of loaded list pages", () => {
  test("RD-200 deep link opens the task detail and revalidates it by ID", async () => {
    const screen = await renderDeepLink("tsk_rd_200");
    const sheet = await screen.waitFor(() => screen.queryByTestId("task-detail-sheet"));

    expect(sheet.textContent).toContain("Task RD-200");
    expect(detailRequests(screen).some((req) => req.path === "/api/v1/tasks/tsk_rd_200")).toBe(true);
    expectNoSecondListPage(screen);
  });

  test("RD-201 deep link opens the task detail although page 1 only holds the first 200 tasks", async () => {
    const screen = await renderDeepLink("tsk_rd_201");
    const sheet = await screen.waitFor(() => screen.queryByTestId("task-detail-sheet"));

    expect(sheet.textContent).toContain("Task RD-201");
    expect(detailRequests(screen).some((req) => req.path === "/api/v1/tasks/tsk_rd_201")).toBe(true);
    expectNoSecondListPage(screen);
  });

  test("RD-207 deep link opens the task detail without prefetching the remaining list pages", async () => {
    const screen = await renderDeepLink("tsk_rd_207");
    const sheet = await screen.waitFor(() => screen.queryByTestId("task-detail-sheet"));

    expect(sheet.textContent).toContain("Task RD-207");
    expect(detailRequests(screen).some((req) => req.path === "/api/v1/tasks/tsk_rd_207")).toBe(true);
    expectNoSecondListPage(screen);
  });

  test("loading deep link keeps the detail container visible with an explicit loading state", async () => {
    const screen = await renderDeepLink("tsk_rd_207", {
      seedData: { tasks: buildTasks(), taskDetailDelayMs: 150 },
    });

    const loading = await screen.waitFor(() => screen.queryByTestId("task-detail-state-loading"));
    expect(loading.textContent).toContain("Loading task details");

    const sheet = await screen.waitFor(() => screen.queryByTestId("task-detail-sheet"));
    expect(sheet.textContent).toContain("Task RD-207");
  });

  test("offline cached RD-207 opens from the local replica without any network detail request", async () => {
    const tasks = buildTasks();

    const screen = await renderDeepLink("tsk_rd_207", {
      seedData: { tasks },
      seedReplicaTasks: tasks,
      isOnline: false,
    });
    const sheet = await screen.waitFor(() => screen.queryByTestId("task-detail-sheet"));

    expect(sheet.textContent).toContain("Task RD-207");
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

  test("403 on a stale list placeholder shows the forbidden state instead of an editable detail", async () => {
    const screen = await renderDeepLink("tsk_rd_201", {
      seedData: { tasks: buildTasks(), deniedTaskIds: ["tsk_rd_201"] },
    });

    const state = await screen.waitFor(() => screen.queryByTestId("task-detail-state-forbidden"));
    expect(state.textContent).toContain("don't have access");
    expect(screen.queryByTestId("task-detail-sheet")).toBeNull();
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

  test("closing the detail returns to the same list page without resetting pagination", async () => {
    const screen = await renderMobileScreen(<MobileTasksScreen />, {
      seedData: { tasks: buildTasks() },
    });
    activeScreen = screen;

    const row = await screen.waitFor(() => screen.queryByTestId("task-row-tsk_rd_1"));
    await screen.press(row);
    const sheet = await screen.waitFor(() => screen.queryByTestId("task-detail-sheet"));
    expect(sheet.textContent).toContain("Task RD-1");

    const listQueryKey = [...inkadeQueryKeys.tasks({ includeCompleted: true }), "infinite"];
    const cachedBefore = screen.queryClient.getQueryData(listQueryKey);
    const listNodeBefore = screen.getByTestId("tasks-list");
    expect(cachedBefore).toBeTruthy();
    expect(listPageRequests(screen)).toHaveLength(1);

    await screen.press(screen.getByAriaLabel("Close"));
    await screen.waitFor(() => (screen.queryByTestId("task-detail-sheet") === null ? true : null));

    expect(screen.getByTestId("tasks-list")).toBe(listNodeBefore);
    expect(screen.getByTestId("task-row-tsk_rd_1")).toBeTruthy();
    expect(screen.queryClient.getQueryData(listQueryKey)).toBe(cachedBefore);
    expect(listPageRequests(screen)).toHaveLength(1);
    expect(screen.routerCalls.some((call) => call.method === "setParams")).toBe(true);
  });
});
