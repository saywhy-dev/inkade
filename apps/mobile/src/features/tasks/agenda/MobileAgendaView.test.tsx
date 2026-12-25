import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  todayLocalDateString,
  type WorkflowStateRecord,
} from "@inkade/core";
import type { SqliteExecutor } from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act, useState } from "react";
import { createLocalVaultSession } from "../../../api/local-vault-session.ts";
import { MobileSdkSyncProvider } from "../../../providers/MobileSdkSyncProvider.tsx";
import { createLocalVaultId } from "../../../storage/local-vault-id.ts";
import {
  openLocalVaultStore,
  resetLocalVaultHandleCacheForTesting,
} from "../../../storage/local-vault-store.ts";
import { useAppStore } from "../../../store/app-store.ts";
import {
  ensureRnModuleMocks,
} from "../../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../../test-utils/rn-screen-harness.tsx";
import { computeTomorrowIsoDate } from "../task-helpers.ts";
import type { AgendaRangeMode, AgendaSchedulePatch } from "./agenda-geometry.ts";
import type { AgendaExternalEventInput, AgendaTaskInput } from "./agenda-entries.ts";
import type { MobileTasksViewMode } from "../MobileTasksViewSwitch.tsx";

const FOCUS = "2026-12-08";

let Surface: typeof import("./MobileAgendaSurface.tsx")["MobileAgendaSurface"];
let AgendaView: typeof import("./MobileAgendaView.tsx")["MobileAgendaView"];
let ViewSwitch: typeof import("../MobileTasksViewSwitch.tsx")["MobileTasksViewSwitch"];
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ MobileAgendaSurface: Surface } = await import("./MobileAgendaSurface.tsx"));
  ({ MobileAgendaView: AgendaView } = await import("./MobileAgendaView.tsx"));
  ({ MobileTasksViewSwitch: ViewSwitch } = await import("../MobileTasksViewSwitch.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

interface RecordedCalls {
  readonly toggles: (readonly [string, boolean])[];
  readonly statuses: (readonly [string, string])[];
  readonly reschedules: (readonly [string, AgendaSchedulePatch])[];
  readonly creates: (readonly [string, number])[];
  readonly details: string[];
  requestsTimeline: number;
}

const makeCalls = (): RecordedCalls => ({
  toggles: [],
  statuses: [],
  reschedules: [],
  creates: [],
  details: [],
  requestsTimeline: 0,
});

const WORKFLOW_STATES: readonly WorkflowStateRecord[] = [
  {
    id: asWorkflowStateId("wst_todo"),
    workspaceId: asWorkspaceId("ws_test"),
    scopeType: "workspace",
    scopeId: null,
    name: "Todo",
    category: "unstarted",
    color: "slate",
    position: 0,
    isDefault: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: asWorkflowStateId("wst_started"),
    workspaceId: asWorkspaceId("ws_test"),
    scopeType: "workspace",
    scopeId: null,
    name: "In Progress",
    category: "started",
    color: "sky",
    position: 1,
    isDefault: false,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
];

const TASKS: readonly AgendaTaskInput[] = [
  {
    id: "tsk_sched",
    title: "Deep work",
    priority: "p2",
    completed: false,
    statusId: asWorkflowStateId("wst_todo"),
    scheduledDate: FOCUS,
    scheduledStartMin: 10 * 60,
    durationMin: 60,
  },
  {
    id: "tsk_done",
    title: "Review",
    priority: "none",
    completed: true,
    scheduledDate: FOCUS,
    scheduledStartMin: 11 * 60,
    durationMin: 30,
  },
  {
    id: "tsk_untimed",
    title: "Inbox zero",
    priority: "none",
    completed: false,
    scheduledDate: FOCUS,
    scheduledStartMin: null,
    durationMin: null,
  },
  {
    id: "tsk_pool",
    title: "Backlog item",
    priority: "p1",
    completed: false,
    scheduledDate: null,
    scheduledStartMin: null,
    durationMin: null,
  },
];

const EVENTS: readonly AgendaExternalEventInput[] = [
  {
    id: "evt_meeting",
    title: "Customer sync",
    startAt: new Date(2026, 11, 8, 12, 0).toISOString(),
    endAt: new Date(2026, 11, 8, 13, 0).toISOString(),
    allDay: false,
    color: "#3b82f6",
    calendarName: "Work",
  },
];

function createSurfaceHarness(
  calls: RecordedCalls,
  initialPane: "timeline" | "unscheduled" = "timeline",
): React.ComponentType {
  return function SurfaceHarness(): React.ReactElement {
    const [mode, setMode] = useState<AgendaRangeMode>("day");
    const [focusDate, setFocusDate] = useState(FOCUS);
    const [activePane, setActivePane] = useState<"timeline" | "unscheduled">(initialPane);
    return (
      <Surface
        tasks={TASKS}
        events={EVENTS}
        todayIso={FOCUS}
        nowMinute={null}
        mode={mode}
        activePane={activePane}
        focusDate={focusDate}
        workflowStates={WORKFLOW_STATES}
        onChangeMode={setMode}
        onChangeFocusDate={setFocusDate}
        onToggleDone={(taskId, completed) => calls.toggles.push([taskId, completed])}
        onChangeStatus={(taskId, statusId) => calls.statuses.push([taskId, statusId])}
        onReschedule={(taskId, patch) => calls.reschedules.push([taskId, patch])}
        onCreateAt={(date, startMin) => calls.creates.push([date, startMin])}
        onOpenTaskDetail={(taskId) => calls.details.push(taskId)}
        onRequestTimeline={() => {
          calls.requestsTimeline += 1;
          setActivePane("timeline");
        }}
      />
    );
  };
}

async function renderSurface(
  calls: RecordedCalls = makeCalls(),
  initialPane: "timeline" | "unscheduled" = "timeline",
): Promise<{ readonly screen: RenderedMobileScreen; readonly calls: RecordedCalls }> {
  const Harness = createSurfaceHarness(calls, initialPane);
  const screen = await renderMobileScreen(<Harness />);
  activeScreen = screen;
  await screen.waitFor(() =>
    screen.queryByTestId(
      initialPane === "unscheduled" ? "agenda-unscheduled-pool" : "agenda-task-block-tsk_sched",
    ),
  );
  return { screen, calls };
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

describe("MobileAgendaView mode switch", () => {
  test("reports List, Agenda, and Unscheduled selections from the Tasks page switch", async () => {
    const changes: MobileTasksViewMode[] = [];
    function SwitchHarness(): React.ReactElement {
      const [mode, setMode] = useState<MobileTasksViewMode>("list");
      return (
        <ViewSwitch
          value={mode}
          unscheduledCount={3}
          onChange={(next) => {
            changes.push(next);
            setMode(next);
          }}
        />
      );
    }
    const screen = await renderMobileScreen(<SwitchHarness />);
    activeScreen = screen;
    expect(screen.getByTestId("tasks-mode-unscheduled").textContent).toContain("3");
    await screen.press(screen.getByTestId("tasks-mode-agenda"));
    await screen.waitFor(() => changes.length === 1);
    expect(changes[0]).toBe("agenda");
    await screen.press(screen.getByTestId("tasks-mode-unscheduled"));
    await screen.waitFor(() => changes.length === 2);
    expect(changes[1]).toBe("unscheduled");
    await screen.press(screen.getByTestId("tasks-mode-list"));
    await screen.waitFor(() => changes.length === 3);
    expect(changes[2]).toBe("list");
  });
});

describe("MobileAgendaView surface", () => {
  test("renders the focused day with task pills and untimed chips without a floating bottom unscheduled pill", async () => {
    const { screen } = await renderSurface();
    expect(allDayColumns(screen)).toHaveLength(1);
    expect(dayColumns(screen, FOCUS)).toHaveLength(1);
    expect(screen.getByTestId("agenda-task-block-tsk_sched").textContent).toContain("Deep work");
    expect(screen.getByTestId("agenda-event-block-evt_meeting").textContent).toContain(
      "Customer sync",
    );
    expect(screen.queryByTestId("agenda-untimed-task:tsk_untimed:2026-12-08")).not.toBeNull();
    expect(screen.queryByTestId("agenda-unscheduled-btn")).toBeNull();
  });

  test("switches between Day and 3-Day ranges", async () => {
    const { screen } = await renderSurface();
    await screen.press(screen.getByTestId("agenda-range-three-day"));
    await screen.waitFor(() => allDayColumns(screen).length === 3);
    expect(dayColumns(screen, "2026-12-09")).toHaveLength(1);
    expect(dayColumns(screen, "2026-12-10")).toHaveLength(1);

    await screen.press(screen.getByTestId("agenda-range-day"));
    await screen.waitFor(() => allDayColumns(screen).length === 1);
    expect(dayColumns(screen, FOCUS)).toHaveLength(1);
  });

  test("steps the focused date with the previous and next buttons", async () => {
    const { screen } = await renderSurface();
    await screen.press(screen.getByTestId("agenda-next-btn"));
    await screen.waitFor(() => dayColumns(screen, "2026-12-09").length === 1);
    expect(dayColumns(screen, FOCUS)).toHaveLength(0);

    await screen.press(screen.getByTestId("agenda-prev-btn"));
    await screen.press(screen.getByTestId("agenda-prev-btn"));
    await screen.waitFor(() => dayColumns(screen, "2026-12-07").length === 1);
  });

  test("returns to today from a stepped date", async () => {
    const { screen } = await renderSurface();
    await screen.press(screen.getByTestId("agenda-next-btn"));
    await screen.waitFor(() => dayColumns(screen, "2026-12-09").length === 1);
    await screen.press(screen.getByTestId("agenda-today-btn"));
    await screen.waitFor(() => dayColumns(screen, FOCUS).length === 1);
  });

  test("toggles completion inline without opening the sheet", async () => {
    const { screen, calls } = await renderSurface();
    await screen.press(screen.getByTestId("agenda-task-check-tsk_sched"));
    await screen.waitFor(() => calls.toggles.length === 1);
    expect(calls.toggles[0]).toEqual(["tsk_sched", false]);
    expect(screen.queryByTestId("agenda-quick-sheet")).toBeNull();
  });

  test("long-pressing opens the quick sheet for quick completion, reschedule, unschedule and details", async () => {
    const { screen, calls } = await renderSurface();
    await screen.longPress(screen.getByTestId("agenda-task-block-tsk_sched"));
    const sheet = await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
    expect(sheet.textContent).toContain("Deep work");
    expect(sheet.textContent).toContain("10:00 – 11:00");

    await screen.press(screen.getByText("Mark complete"));
    await screen.waitFor(() => calls.toggles.length === 1);
    expect(calls.toggles[0]).toEqual(["tsk_sched", false]);

    await screen.press(screen.getByTestId("agenda-quick-tomorrow"));
    await screen.waitFor(() => calls.reschedules.length === 1);
    expect(calls.reschedules[0]).toEqual([
      "tsk_sched",
      { scheduledDate: "2026-12-09", scheduledStartMin: 10 * 60, durationMin: 60 },
    ]);

    await screen.press(screen.getByTestId("agenda-quick-earlier"));
    await screen.waitFor(() => calls.reschedules.length === 2);
    expect(calls.reschedules[1]?.[1].scheduledStartMin).toBe(9 * 60 + 30);

    await screen.press(screen.getByText("Move to unscheduled"));
    await screen.waitFor(() => calls.reschedules.length === 3);
    expect(calls.reschedules[2]?.[1]).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
    await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet") === null);
  });

  test("quick sheet switches workflow status and next-week schedule inside one sheet", async () => {
    const { screen, calls } = await renderSurface();
    await screen.longPress(screen.getByTestId("agenda-task-block-tsk_sched"));
    await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
    expect(screen.getAllByTestId("agenda-quick-sheet")).toHaveLength(1);

    await screen.press(screen.getByTestId("agenda-quick-status-wst_started"));
    await screen.waitFor(() => calls.statuses.length === 1);
    expect(calls.statuses[0]).toEqual(["tsk_sched", "wst_started"]);

    await screen.press(screen.getByTestId("agenda-quick-next-week"));
    await screen.waitFor(() => calls.reschedules.length === 1);
    expect(calls.reschedules[0]).toEqual([
      "tsk_sched",
      // FOCUS is Tuesday 2026-12-08; "next week" is the coming Monday, not today + 7.
      { scheduledDate: "2026-12-14", scheduledStartMin: 10 * 60, durationMin: 60 },
    ]);
    expect(screen.getAllByTestId("agenda-quick-sheet")).toHaveLength(1);
  });

  test("short-pressing a timed block opens the quick edit sheet first instead of jumping straight to full detail", async () => {
    const { screen, calls } = await renderSurface();
    await screen.press(screen.getByTestId("agenda-task-block-tsk_sched"));
    const sheet = await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
    expect(sheet.textContent).toContain("Deep work");
    expect(calls.details).toHaveLength(0);
  });

  test("escalates to the full task detail from the quick sheet", async () => {
    const { screen, calls } = await renderSurface();
    await screen.press(screen.getByTestId("agenda-task-block-tsk_sched"));
    await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
    await screen.press(screen.getByText("Open full details"));
    await screen.waitFor(() => calls.details.length === 1);
    expect(calls.details[0]).toBe("tsk_sched");
  });

  test("unscheduled pool hides irrelevant day/range switching controls and schedules onto the chosen target date", async () => {
    const { screen, calls } = await renderSurface(makeCalls(), "unscheduled");
    const pool = screen.getByTestId("agenda-unscheduled-pool");
    expect(pool.textContent).toContain("Backlog item");
    expect(screen.queryByTestId("agenda-range-mode")).toBeNull();
    expect(screen.queryByTestId("agenda-prev-btn")).toBeNull();
    expect(screen.queryByTestId("agenda-next-btn")).toBeNull();
    expect(screen.queryByTestId("agenda-pool-target-date-btn")).not.toBeNull();

    await screen.press(screen.getByTestId("agenda-pool-task-tsk_pool"));
    await screen.waitFor(() => calls.reschedules.length === 1);
    expect(calls.reschedules[0]).toEqual([
      "tsk_pool",
      { scheduledDate: FOCUS, scheduledStartMin: 9 * 60, durationMin: 30 },
    ]);
    await screen.waitFor(() => calls.requestsTimeline === 1);
    await screen.waitFor(() => screen.queryByTestId("agenda-task-block-tsk_sched"));
  });

  test("deduplicates duplicate task instances on the timeline projection", async () => {
    const { buildAgendaProjection } = await import("./agenda-layout.ts");
    const duplicate = TASKS[0]!;
    const projection = buildAgendaProjection({
      focusDate: FOCUS,
      mode: "day",
      todayIso: FOCUS,
      tasks: [duplicate, duplicate],
      events: [],
    });
    expect(projection.days[0]?.timed.filter((entry) => entry.taskId === duplicate.id)).toHaveLength(1);
  });

  test("an empty hour slot opens the create callback with that start minute", async () => {
    const { screen, calls } = await renderSurface();
    await screen.press(screen.getByTestId(`agenda-slot-${FOCUS}-14`));
    await screen.waitFor(() => calls.creates.length === 1);
    expect(calls.creates[0]).toEqual([FOCUS, 14 * 60]);
  });

  test("all-day quick sheet does not pre-select a time or duration, preserves all-day on reschedule, and allows switching to timed", async () => {
    const { screen, calls } = await renderSurface();
    await screen.press(screen.getByTestId(`agenda-untimed-task:tsk_untimed:${FOCUS}`));
    const sheet = await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
    expect(sheet.textContent).toContain("All day");
    expect(sheet.textContent).not.toContain("09:00");
    expect(screen.getByTestId("agenda-quick-all-day").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("agenda-quick-time-540").getAttribute("aria-selected")).toBe("false");
    expect(screen.getByTestId("agenda-quick-time-840").getAttribute("aria-selected")).toBe("false");
    expect(screen.getByTestId("agenda-quick-time-1140").getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByTestId("agenda-quick-earlier")).toBeNull();
    expect(screen.queryByTestId("agenda-quick-later")).toBeNull();
    expect(screen.queryByTestId("agenda-quick-duration-30")).toBeNull();
    expect(screen.queryByTestId("agenda-quick-duration-60")).toBeNull();
    expect(screen.queryByTestId("agenda-quick-duration-120")).toBeNull();

    await screen.press(screen.getByTestId("agenda-quick-tomorrow"));
    await screen.waitFor(() => calls.reschedules.length === 1);
    expect(calls.reschedules[0]).toEqual([
      "tsk_untimed",
      {
        scheduledDate: "2026-12-09",
        scheduledEndDate: null,
        scheduledStartMin: null,
        durationMin: null,
      },
    ]);

    await screen.press(screen.getByTestId("agenda-quick-time-540"));
    await screen.waitFor(() => calls.reschedules.length === 2);
    expect(calls.reschedules[1]).toEqual([
      "tsk_untimed",
      {
        scheduledDate: FOCUS,
        scheduledEndDate: null,
        scheduledStartMin: 540,
        durationMin: 30,
      },
    ]);
  });
});

describe("C-P1-42: MobileAgendaView in local_only mode with unconfigured connection", () => {
  test("renders scheduled and unscheduled local vault tasks and persists reschedule via adapter", async () => {
    resetLocalVaultHandleCacheForTesting();
    const db = new Database(":memory:");
    const executor: SqliteExecutor = {
      exec: (sql) => {
        db.exec(sql);
        return Promise.resolve();
      },
      run: (sql, params = []) => {
        const res = db
          .prepare(sql)
          .run(...(params as Parameters<ReturnType<typeof db.prepare>["run"]>));
        return Promise.resolve({
          changes: res.changes,
          lastInsertRowid: Number(res.lastInsertRowid),
        });
      },
      get: <T,>(sql: string, params: readonly unknown[] = []) =>
        Promise.resolve(
          (db
            .prepare(sql)
            .get(...(params as Parameters<ReturnType<typeof db.prepare>["get"]>)) as
            | T
            | undefined) ?? null,
        ),
      all: <T,>(sql: string, params: readonly unknown[] = []) =>
        Promise.resolve(
          db
            .prepare(sql)
            .all(...(params as Parameters<ReturnType<typeof db.prepare>["all"]>)) as T[],
        ),
      async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T>) {
        db.exec("BEGIN IMMEDIATE");
        try {
          const res = await fn(executor);
          db.exec("COMMIT");
          return res;
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      },
    };

    const todayIso = todayLocalDateString();
    const tomorrowIso = computeTomorrowIsoDate();
    const vaultId = createLocalVaultId();
    const handle = await openLocalVaultStore(vaultId, { executor });
    const localSession = await createLocalVaultSession({ vaultId, storeHandle: handle });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spaceId = asSpaceId("spc_local_agenda");
    const scheduledTaskId = asTaskId("tsk_local_sched_1");
    const unscheduledTaskId = asTaskId("tsk_local_unsched_1");

    await localSession.writer.upsertSpace({
      id: spaceId,
      slug: "agenda-local",
      name: "Local Agenda",
    });
    await localSession.writer.upsertTask({
      id: scheduledTaskId,
      spaceId,
      title: "Local Agenda Focus",
      scheduledDate: todayIso,
      scheduledStartMin: 10 * 60,
      durationMin: 60,
    });
    await localSession.writer.upsertTask({
      id: unscheduledTaskId,
      spaceId,
      title: "Local Backlog Item",
      scheduledDate: null,
      scheduledStartMin: null,
      durationMin: null,
    });

    try {
      const timelineScreen = await renderMobileScreen(
        <QueryClientProvider client={qc}>
          <MobileSdkSyncProvider localVaultSession={localSession} queryClient={qc}>
            <AgendaView activePane="timeline" onOpenTaskDetail={() => undefined} />
          </MobileSdkSyncProvider>
        </QueryClientProvider>,
        { connected: false, isOnline: false, locale: "en-US" },
      );
      activeScreen = timelineScreen;
      act(() => {
        useAppStore.setState({
          sessionMode: "local_only",
          activeLocalVaultId: vaultId,
          connection: { status: "unconfigured" },
          isOnline: false,
          toasts: [],
        });
      });

      const block = await timelineScreen.waitFor(() =>
        timelineScreen.queryByTestId(`agenda-task-block-${scheduledTaskId}`),
      );
      expect(block.textContent).toContain("Local Agenda Focus");

      // Toggle completion inline in local_only mode and assert reactive UI state flip.
      const checkBtn = timelineScreen.getByTestId(`agenda-task-check-${scheduledTaskId}`);
      expect(checkBtn.getAttribute("aria-checked")).toBe("false");
      await timelineScreen.press(checkBtn);
      await timelineScreen.waitFor(
        () =>
          timelineScreen
            .queryByTestId(`agenda-task-check-${scheduledTaskId}`)
            ?.getAttribute("aria-checked") === "true",
      );

      await timelineScreen.press(timelineScreen.getByTestId(`agenda-task-block-${scheduledTaskId}`));
      await timelineScreen.waitFor(() => timelineScreen.queryByTestId("agenda-quick-sheet"));
      await timelineScreen.press(timelineScreen.getByTestId("agenda-quick-tomorrow"));

      await timelineScreen.waitFor(async () => {
        const updated = await localSession.handle.stores.replicaStore.getEntity(
          "task",
          scheduledTaskId,
        );
        return (updated?.data as { readonly scheduledDate?: string | null } | undefined)
          ?.scheduledDate === tomorrowIso;
      });
      await timelineScreen.waitFor(
        () => timelineScreen.queryByTestId(`agenda-task-block-${scheduledTaskId}`) === null,
      );
      await timelineScreen.unmount();
      activeScreen = null;

      const poolScreen = await renderMobileScreen(
        <QueryClientProvider client={qc}>
          <MobileSdkSyncProvider localVaultSession={localSession} queryClient={qc}>
            <AgendaView activePane="unscheduled" onOpenTaskDetail={() => undefined} />
          </MobileSdkSyncProvider>
        </QueryClientProvider>,
        { connected: false, isOnline: false, locale: "en-US" },
      );
      activeScreen = poolScreen;
      act(() => {
        useAppStore.setState({
          sessionMode: "local_only",
          activeLocalVaultId: vaultId,
          connection: { status: "unconfigured" },
          isOnline: false,
          toasts: [],
        });
      });

      const poolItem = await poolScreen.waitFor(() =>
        poolScreen.queryByTestId(`agenda-pool-task-${unscheduledTaskId}`),
      );
      expect(poolItem.textContent).toContain("Local Backlog Item");
    } finally {
      await activeScreen?.unmount().catch(() => undefined);
      activeScreen = null;
      qc.clear();
      await localSession.dispose();
      db.close();
      resetLocalVaultHandleCacheForTesting();
    }
  });
});
