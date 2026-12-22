import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  formatLocalIsoDate,
  parseLocalIsoDate,
  shiftLocalCalendarDate,
  todayLocalDateString,
  type TaskRecord,
} from "@inkade/core";
import React, { act } from "react";
import { ensureRnModuleMocks } from "../../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../../test-utils/rn-screen-harness.tsx";

let TasksScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  TasksScreen = (await import("../../../../app/(tabs)/tasks.tsx")).default;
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
  return {
    id: asTaskId(`tsk_agenda_${index}`),
    workspaceId: WS,
    spaceId: SPC,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: index,
    taskKey: `AG-${index}`,
    orderKey: String(index).padStart(4, "0"),
    title: `Agenda task ${index}`,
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

async function renderTasksScreen(tasks: readonly TaskRecord[]): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(<TasksScreen />, {
    seedData: { tasks },
    seedReplicaTasks: tasks,
    isOnline: false,
  });
  activeScreen = screen;
  await screen.waitFor(() => screen.queryByTestId(`task-row-${tasks[0]?.id ?? ""}`));
  return screen;
}

function dayColumns(screen: RenderedMobileScreen, date: string): readonly HTMLElement[] {
  return Array.from(
    screen.container.querySelectorAll<HTMLElement>(`[data-testid="agenda-day-column-${date}"]`),
  );
}

function allDayColumns(screen: RenderedMobileScreen): readonly HTMLElement[] {
  return Array.from(
    screen.container.querySelectorAll<HTMLElement>('[data-testid^="agenda-day-column-"]'),
  );
}

describe("Mobile tasks screen Agenda mode", () => {
  test("switches List <-> Agenda, Day <-> 3-Day, steps dates, and keeps the list intact", async () => {
    const today = todayLocalDateString();
    const tasks = [
      buildTask(1, { scheduledDate: today, scheduledStartMin: 10 * 60, durationMin: 60 }),
      buildTask(2),
    ];
    const screen = await renderTasksScreen(tasks);

    expect(screen.queryByTestId("task-row-tsk_agenda_2")).not.toBeNull();
    await screen.press(screen.getByTestId("tasks-mode-agenda"));
    await screen.waitFor(() => screen.queryByTestId("agenda-task-block-tsk_agenda_1"));
    expect(screen.queryByTestId("task-row-tsk_agenda_1")).toBeNull();

    await screen.press(screen.getByTestId("agenda-range-three-day"));
    await screen.waitFor(() => allDayColumns(screen).length === 3);

    const nextRangeDate = formatLocalIsoDate(
      shiftLocalCalendarDate(parseLocalIsoDate(today) ?? new Date(), 3),
    );
    await screen.press(screen.getByTestId("agenda-next-btn"));
    await screen.waitFor(() => dayColumns(screen, nextRangeDate).length === 1);

    await screen.press(screen.getByTestId("tasks-mode-list"));
    await screen.waitFor(() => screen.queryByTestId("task-row-tsk_agenda_1"));
    expect(screen.queryByTestId("task-row-tsk_agenda_2")).not.toBeNull();
    expect(screen.queryByTestId("agenda-task-block-tsk_agenda_1")).toBeNull();
  });

  test("tapping a timed block opens quick sheet first and escalating pushes full-screen /task/[taskId] without losing Agenda state", async () => {
    const today = todayLocalDateString();
    const tasks = [
      buildTask(3, { scheduledDate: today, scheduledStartMin: 10 * 60, durationMin: 60 }),
    ];
    const screen = await renderTasksScreen(tasks);

    await screen.press(screen.getByTestId("tasks-mode-agenda"));
    const block = await screen.waitFor(() => screen.queryByTestId("agenda-task-block-tsk_agenda_3"));
    await screen.press(block);
    await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
    await screen.press(screen.getByText("Open full details"));

    await screen.waitFor(() =>
      screen.routerCalls.some((c) => c.method === "push" && c.target === "/task/tsk_agenda_3"),
    );
    expect(screen.queryByTestId("agenda-quick-sheet")).toBeNull();
    // Agenda stays mounted underneath the pushed full-screen detail so Back keeps date & scroll.
    expect(screen.queryByTestId("agenda-task-block-tsk_agenda_3")).not.toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  });

  test("short-pressing an agenda timed block opens inline quick-edit sheet instead of navigating straight to full detail", async () => {
    const today = todayLocalDateString();
    const tasks = [
      buildTask(4, { scheduledDate: today, scheduledStartMin: 11 * 60, durationMin: 60 }),
    ];
    const screen = await renderTasksScreen(tasks);

    await screen.press(screen.getByTestId("tasks-mode-agenda"));
    const block = await screen.waitFor(() => screen.queryByTestId("agenda-task-block-tsk_agenda_4"));
    await screen.press(block);

    const quick = await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
    expect(quick.textContent).toContain("Agenda task 4");
    expect(
      screen.routerCalls.some((c) => typeof c.target === "string" && c.target.startsWith("/task/")),
    ).toBe(false);
  });
});
