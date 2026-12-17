import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  todayLocalDateString,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import type { MobileTaskQuickSheetProps } from "./MobileTaskQuickSheet.tsx";
import { computeNextWeekIsoDate, computeTomorrowIsoDate } from "./task-helpers.ts";

const WS = asWorkspaceId("ws_main");
const SPC = asSpaceId("spc_main");
const TODO_STATE = asWorkflowStateId("wst_todo");
const FIXED_ISO = "2026-12-08T00:00:00.000Z";

let MobileTasksScreen: React.ComponentType;
let MobileTaskQuickSheet: React.ComponentType<MobileTaskQuickSheetProps>;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  MobileTasksScreen = (await import("../../../app/(tabs)/tasks.tsx")).default;
  MobileTaskQuickSheet = (await import("./MobileTaskQuickSheet.tsx")).MobileTaskQuickSheet;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function buildTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: asTaskId("tsk_due_1"),
    workspaceId: WS,
    spaceId: SPC,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: "DUE-1",
    orderKey: "a0",
    title: "Polish due dates",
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
  ];
}

async function renderTasks(task: TaskRecord): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(<MobileTasksScreen />, {
    seedData: { tasks: [task], workflowStates: [...buildWorkflowStates()] },
    seedReplicaTasks: [task],
  });
  activeScreen = screen;
  await screen.waitFor(() => screen.queryByTestId(`task-row-${task.id}`));
  return screen;
}

async function openQuickSheet(screen: RenderedMobileScreen, taskId: string): Promise<void> {
  await screen.press(screen.getByTestId(`task-quick-action-${taskId}`));
  await screen.waitFor(() => screen.queryByTestId("task-quick-sheet"));
  expect(screen.getAllByTestId("task-quick-sheet")).toHaveLength(1);
}

async function taskPatchPayloads(
  screen: RenderedMobileScreen,
  taskId: string,
): Promise<readonly Record<string, unknown>[]> {
  const mutations = await screen.outboxStore.listMutations();
  const payloads: Record<string, unknown>[] = [];
  for (const mutation of mutations) {
    const op = mutation.op;
    if (op.op !== "object.patch" || op.entityType !== "task") continue;
    if (String(op.entityId) !== taskId) continue;
    payloads.push({ ...(op.patch as Record<string, unknown>) });
  }
  return payloads;
}

async function replicaTask(screen: RenderedMobileScreen, taskId: string): Promise<TaskRecord> {
  const entity = await screen.replicaStore.getEntity<TaskRecord>("task", taskId);
  if (!entity) throw new Error(`missing replica task ${taskId}`);
  return entity.data;
}

describe("MobileTaskQuickSheet due-date quick actions", () => {
  test("maps Today, Tomorrow, Next Week, and Clear chips to due-date-only callbacks", async () => {
    const task = buildTask({ scheduledDate: "2026-12-08", dueDate: "2026-12-20" });
    const calls: Array<{ readonly taskId: string; readonly dueDate: string | null }> = [];
    const screen = await renderMobileScreen(
      <MobileTaskQuickSheet
        visible
        task={task}
        workflowStates={buildWorkflowStates()}
        todayIso="2026-12-08"
        onClose={() => undefined}
        onToggleDone={() => undefined}
        onChangeStatus={() => undefined}
        onReschedule={() => undefined}
        onUpdateDueDate={(target, dueDate) => {
          calls.push({ taskId: target.id, dueDate });
        }}
      />,
    );
    activeScreen = screen;
    await screen.waitFor(() => screen.queryByTestId("task-quick-sheet"));
    expect(screen.getAllByTestId("task-quick-sheet")).toHaveLength(1);

    await screen.press(screen.getByTestId("task-quick-due-today"));
    await screen.press(screen.getByTestId("task-quick-due-tomorrow"));
    await screen.press(screen.getByTestId("task-quick-due-next-week"));
    await screen.press(screen.getByTestId("task-quick-due-clear"));

    expect(calls).toEqual([
      { taskId: task.id, dueDate: "2026-12-08" },
      { taskId: task.id, dueDate: "2026-12-09" },
      { taskId: task.id, dueDate: "2026-12-14" },
      { taskId: task.id, dueDate: null },
    ]);
  });

  test("due-date chip patches only dueDate, never scheduledDate, and Undo restores the prior due date", async () => {
    const task = buildTask({
      scheduledDate: "2026-12-08",
      scheduledStartMin: 10 * 60,
      durationMin: 45,
      dueDate: "2026-12-20",
    });
    const screen = await renderTasks(task);
    await openQuickSheet(screen, task.id);

    const tomorrowIso = computeTomorrowIsoDate(todayLocalDateString());
    await screen.press(screen.getByTestId("task-quick-due-tomorrow"));
    await screen.waitFor(() => screen.queryByTestId("task-quick-sheet") === null);

    await screen.waitFor(() => screen.queryByText(enUS.mobile.tasks.dueDateUpdatedToast));
    expect(screen.getByTestId("global-toast-undo-btn")).toBeTruthy();

    const afterUpdate = await replicaTask(screen, task.id);
    expect(afterUpdate.dueDate).toBe(tomorrowIso);
    expect(afterUpdate.scheduledDate).toBe("2026-12-08");
    expect(afterUpdate.scheduledStartMin).toBe(10 * 60);
    expect(afterUpdate.durationMin).toBe(45);
    expect(await taskPatchPayloads(screen, task.id)).toEqual([{ dueDate: tomorrowIso }]);

    await screen.press(screen.getByTestId("global-toast-undo-btn"));
    await screen.waitFor(
      async () => (await replicaTask(screen, task.id)).dueDate === "2026-12-20",
    );

    const restored = await replicaTask(screen, task.id);
    expect(restored.scheduledDate).toBe("2026-12-08");
    expect(restored.scheduledStartMin).toBe(10 * 60);
    expect(restored.durationMin).toBe(45);
    // Pending patches for the same task compact in the outbox; the undo patch carries the prior dueDate.
    expect(await taskPatchPayloads(screen, task.id)).toEqual([{ dueDate: "2026-12-20" }]);
  });

  test("Clear chip is absent when no due date is set", async () => {
    const task = buildTask({ scheduledDate: "2026-12-08", dueDate: null });
    const screen = await renderTasks(task);
    await openQuickSheet(screen, task.id);

    expect(screen.getByTestId("task-quick-due-today")).toBeTruthy();
    expect(screen.getByTestId("task-quick-due-tomorrow")).toBeTruthy();
    expect(screen.getByTestId("task-quick-due-next-week")).toBeTruthy();
    expect(screen.queryByTestId("task-quick-due-clear")).toBeNull();
  });

  test("Clear chip appears with a due date and patches only { dueDate: null }", async () => {
    const task = buildTask({
      scheduledDate: "2026-12-08",
      scheduledStartMin: 10 * 60,
      durationMin: 45,
      dueDate: "2026-12-20",
    });
    const screen = await renderTasks(task);
    await openQuickSheet(screen, task.id);

    await screen.press(screen.getByTestId("task-quick-due-clear"));
    await screen.waitFor(() => screen.queryByTestId("task-quick-sheet") === null);
    await screen.waitFor(() => screen.queryByText(enUS.mobile.tasks.dueDateUpdatedToast));
    expect(screen.getByTestId("global-toast-undo-btn")).toBeTruthy();

    const cleared = await replicaTask(screen, task.id);
    expect(cleared.dueDate).toBeNull();
    expect(cleared.scheduledDate).toBe("2026-12-08");
    expect(cleared.scheduledStartMin).toBe(10 * 60);
    expect(cleared.durationMin).toBe(45);
    expect(await taskPatchPayloads(screen, task.id)).toEqual([{ dueDate: null }]);
  });

  test("schedule chips patch scheduling fields only and never mutate dueDate", async () => {
    const task = buildTask({
      scheduledDate: "2026-12-08",
      scheduledStartMin: 10 * 60,
      durationMin: 45,
      dueDate: "2026-12-20",
    });
    const screen = await renderTasks(task);
    const todayIso = todayLocalDateString();
    const presets = [
      { testId: "task-quick-today", scheduledDate: todayIso },
      { testId: "task-quick-tomorrow", scheduledDate: computeTomorrowIsoDate(todayIso) },
      { testId: "task-quick-next-week", scheduledDate: computeNextWeekIsoDate(todayIso) },
      { testId: "task-quick-unscheduled", scheduledDate: null },
    ] as const;

    for (const preset of presets) {
      await openQuickSheet(screen, task.id);
      await screen.press(screen.getByTestId(preset.testId));
      await screen.waitFor(() => screen.queryByTestId("task-quick-sheet") === null);
      await screen.waitFor(async () => {
        const current = await replicaTask(screen, task.id);
        return current.scheduledDate === preset.scheduledDate;
      });

      // Pending patches for the same task compact in the outbox; any leaked dueDate would persist here.
      const payloads = await taskPatchPayloads(screen, task.id);
      expect(payloads).toHaveLength(1);
      const payload = payloads[0];
      expect(payload).toBeDefined();
      const expectedKeys =
        preset.scheduledDate === null
          ? [
              "durationMin",
              "scheduledDate",
              "scheduledEndDate",
              "scheduledSlot",
              "scheduledStartMin",
            ]
          : ["durationMin", "scheduledDate", "scheduledSlot", "scheduledStartMin"];
      expect(Object.keys(payload ?? {}).sort()).toEqual(expectedKeys);
      expect(payload).not.toHaveProperty("dueDate");
      expect(payload?.scheduledDate).toBe(preset.scheduledDate);
      expect(payload?.scheduledSlot).toBe(preset.scheduledDate === null ? null : "morning");
      expect(payload?.scheduledStartMin).toBe(preset.scheduledDate === null ? null : 10 * 60);
      expect(payload?.durationMin).toBe(preset.scheduledDate === null ? null : 45);

      const current = await replicaTask(screen, task.id);
      expect(current.dueDate).toBe("2026-12-20");
      expect(current.scheduledDate).toBe(preset.scheduledDate);
      expect(current.scheduledStartMin).toBe(preset.scheduledDate === null ? null : 10 * 60);
      expect(current.durationMin).toBe(preset.scheduledDate === null ? null : 45);
    }
  });
});
