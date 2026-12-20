import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  type TaskRecord,
} from "@inkade/core";
import React, { act } from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let TasksScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  TasksScreen = (await import("../../../app/(tabs)/tasks.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

const WS = asWorkspaceId("ws_main");
const ALLOWED_SPACE = asSpaceId("spc_inbox");
const HIDDEN_SPACE = asSpaceId("spc_hidden");
const TODO_STATE = asWorkflowStateId("wst_todo");
const FIXED_ISO = "2026-12-08T00:00:00.000Z";

function buildTask(index: number, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: asTaskId(`tsk_u300_${String(index).padStart(4, "0")}`),
    workspaceId: WS,
    spaceId: ALLOWED_SPACE,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: index,
    taskKey: `U-${index}`,
    orderKey: String(index).padStart(4, "0"),
    title: `Unscheduled task ${index}`,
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
    dueDate: index < 40 ? "2026-12-30" : null,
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

describe("MobileTasksTabScreen #20 authorized unscheduled count & pagination", () => {
  test("shows exact authorized count 300 while initial load <= 200, and paginates all 300 in unscheduled pane", async () => {
    const authorizedUnscheduled = Array.from({ length: 300 }, (_, i) => buildTask(i + 1));
    const authorizedScheduled = Array.from({ length: 5 }, (_, i) =>
      buildTask(400 + i, { scheduledDate: "2026-12-22", scheduledStartMin: 600, durationMin: 30 }),
    );
    const unauthorizedUnscheduled = Array.from({ length: 17 }, (_, i) =>
      buildTask(900 + i, { spaceId: HIDDEN_SPACE, title: `Secret hidden task ${i}` }),
    );
    const allServerTasks = [
      ...authorizedUnscheduled,
      ...authorizedScheduled,
      ...unauthorizedUnscheduled,
    ];

    const screen = await renderMobileScreen(<TasksScreen />, {
      seedData: {
        whoami: {
          workspaceId: WS,
          serverInstanceId: "srv_mobile_test",
          principalKind: "user",
          tokenId: null,
          tokenName: "Scoped Mobile",
          userId: asUserId("usr_mobile_1"),
          scope: {
            permission: "write",
            spaceIds: [ALLOWED_SPACE],
            includeDescendants: true,
            denyHardDelete: false,
          },
          visibleSpaces: [],
          effectiveSummary: {
            permission: "write",
            allowedSpaceIds: [ALLOWED_SPACE],
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: null,
            allowedTrustTiers: null,
            denyHardDelete: false,
          },
          workspaces: [],
        },
        tasks: allServerTasks,
      },
      isOnline: true,
    });
    activeScreen = screen;

    await screen.waitFor(() => {
      const text = screen.getByTestId("tasks-mode-unscheduled").textContent ?? "";
      return text.includes("300");
    }, 4_000);

    const listPageCalls = screen.requests
      .filter((r) => r.method === "GET" && r.path === "/api/v1/tasks")
      .map((r) => {
        const params = new URLSearchParams(r.search);
        return {
          scheduledState: params.get("scheduledState") ?? undefined,
          includeCompleted: params.get("includeCompleted") === "true",
          limit: Number(params.get("limit") ?? "0"),
          cursor: params.get("cursor") ?? undefined,
        };
      });

    expect(screen.getByTestId("tasks-mode-unscheduled").textContent).toContain("300");
    expect(listPageCalls.length).toBeGreaterThan(0);
    expect(listPageCalls.every((c) => c.limit <= 200)).toBe(true);

    await screen.press(screen.getByTestId("tasks-mode-unscheduled"));
    await screen.waitFor(() => screen.queryByTestId("agenda-unscheduled-pool"));
    await screen.waitFor(() => screen.queryByTestId("agenda-pool-task-tsk_u300_0001"));
    expect(screen.queryByTestId("agenda-pool-task-tsk_u300_0200")).not.toBeNull();
    expect(screen.queryByTestId("agenda-pool-task-tsk_u300_0201")).toBeNull();

    const poolCallsAfterOpen = screen.requests
      .filter((r) => r.method === "GET" && r.path === "/api/v1/tasks")
      .map((r) => new URLSearchParams(r.search));
    expect(
      poolCallsAfterOpen.some(
        (p) =>
          p.get("scheduledState") === "unscheduled" &&
          p.get("includeCompleted") === "false" &&
          Number(p.get("limit") ?? "0") === 200,
      ),
    ).toBe(true);

    const loadMoreBtn = await screen.waitFor(() => screen.queryByTestId("agenda-unscheduled-load-more"));
    await act(async () => {
      await screen.press(loadMoreBtn);
    });
    await screen.waitFor(() => screen.queryByTestId("agenda-pool-task-tsk_u300_0300"));
    const renderedTaskIds = new Set(
      [...screen.container.querySelectorAll('[data-testid^="agenda-pool-task-tsk_u300_"]')]
        .map((el) => el.getAttribute("data-testid"))
        .filter((id): id is string => id !== null && /^agenda-pool-task-tsk_u300_\d{4}$/.test(id)),
    );
    expect(renderedTaskIds.size).toBe(300);
    expect(screen.container.textContent).not.toContain("Secret hidden task");
  });
});
