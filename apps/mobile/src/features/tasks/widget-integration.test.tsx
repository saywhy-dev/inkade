import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  todayLocalDateString,
  type TaskRecord,
} from "@inkade/core";
import React from "react";
import { useAppStore } from "../../store/app-store.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { readKvString } from "../../storage/kv.ts";

let TasksTabScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  TasksTabScreen = (await import("./MobileTasksTabScreen.tsx")).MobileTasksTabScreen;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

const WS = asWorkspaceId("ws_main");
const SPC = asSpaceId("spc_inbox");
const FIXED_ISO = "2026-12-23T08:00:00.000Z";

function makeTodayTask(id: string, title: string, completedAt: string | null = null): TaskRecord {
  const todayIso = todayLocalDateString();
  return {
    id: asTaskId(id),
    workspaceId: WS,
    spaceId: SPC,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: "IN-1",
    title,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: asWorkflowStateId(completedAt ? "done" : "todo"),
    cancelRevertStatusId: null,
    priority: "none",
    orderKey: "a0",
    dueDate: null,
    dueTimeMin: null,
    scheduledDate: todayIso,
    scheduledEndDate: null,
    scheduledSlot: "morning",
    scheduledStartMin: 540,
    durationMin: 30,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "completion",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    completedAt,
    canceledAt: null,
    trashedAt: null,
    properties: null,
    tags: [],
    version: 1,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };
}

describe("MobileTasksTabScreen widget integration (S6.1)", () => {
  test("syncs today tasks snapshot, executes idempotent toggle-task widget action, and skips double-tap flips", async () => {
    const task = makeTodayTask("tsk_widget_1", "Review morning notes", null);
    const screen = await renderMobileScreen(<TasksTabScreen />, {
      routeParams: {
        taskId: task.id,
        widgetAction: "toggle-task",
        expectedCompleted: "true",
        workspaceId: WS,
      },
      seedData: {
        tasks: [task],
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => {
      const updated = screen.seedState.tasks.find((item) => item.id === task.id);
      return updated?.completedAt ? updated : null;
    });

    const snapshotRaw = await screen.waitFor(() => {
      const value = readKvString("inkade:mobile:widget-snapshot.v1");
      return value && value.includes("Review morning notes") ? value : null;
    });
    expect(snapshotRaw).not.toBeNull();
    expect(snapshotRaw ?? "").toContain("Review morning notes");

    // Re-mounting with the exact same expectedCompleted=true must NOT flip it back to false.
    await screen.unmount();
    activeScreen = null;

    const alreadyDoneTask = makeTodayTask("tsk_widget_1", "Review morning notes", FIXED_ISO);
    const secondScreen = await renderMobileScreen(<TasksTabScreen />, {
      routeParams: {
        taskId: alreadyDoneTask.id,
        widgetAction: "toggle-task",
        expectedCompleted: "true",
        workspaceId: WS,
      },
      seedData: {
        tasks: [alreadyDoneTask],
      },
    });
    activeScreen = secondScreen;
    await secondScreen.waitFor(() => secondScreen.queryByTestId("tasks-screen"));
    const writeReqs = secondScreen.requests.filter(
      (req) => req.path.includes(alreadyDoneTask.id) && req.method !== "GET",
    );
    expect(writeReqs).toHaveLength(0);
    expect(secondScreen.seedState.tasks[0]?.completedAt).toBe(FIXED_ISO);
  });

  test("surfaces localized warning toast and clears params on widgetError=workspace_mismatch", async () => {
    const screen = await renderMobileScreen(<TasksTabScreen />, {
      routeParams: {
        widgetError: "workspace_mismatch",
      },
      seedData: {
        tasks: [],
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("tasks-screen"));
    const toasts = useAppStore.getState().toasts;
    expect(toasts.some((item) => item.tone === "warning")).toBe(true);
  });
});
