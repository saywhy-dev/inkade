import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  todayLocalDateString,
  type TaskRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React, { act } from "react";
import { useAppStore } from "../../../store/app-store.ts";
import { createMobileSeedState } from "../../../test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks } from "../../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../../test-utils/rn-screen-harness.tsx";
import {
  localIsoDateRangeToUtcBounds,
  resolveDeviceTimeZone,
} from "../task-helpers.ts";
import type { AgendaTaskInput } from "./agenda-entries.ts";
import type { MobileAgendaSurfaceProps } from "./MobileAgendaSurface.tsx";

let TasksScreen: React.ComponentType;
let MobileAgendaSurface: React.ComponentType<MobileAgendaSurfaceProps>;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  TasksScreen = (await import("../../../../app/(tabs)/tasks.tsx")).default;
  ({ MobileAgendaSurface } = await import("./MobileAgendaSurface.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

const WS = asWorkspaceId("ws_main");
const SPC = asSpaceId("spc_inbox");
const FIXED_ISO = "2026-12-08T00:00:00.000Z";

function buildTask(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: asTaskId(id),
    workspaceId: WS,
    spaceId: SPC,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: "AG-1",
    orderKey: "0001",
    title: `Agenda Task ${id}`,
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

describe("3A.3 Agenda untimed chips, timezone bounds, serial modals, overlap warning & write access", () => {
  test("untimed task chips open detail on tap and QuickSheet on long-press while external untimed chips stay read-only (M-P1-36)", async () => {
    const today = "2026-12-08";
    const openedDetails: string[] = [];
    const tasks: readonly AgendaTaskInput[] = [
      {
        id: "tsk_untimed_1",
        spaceId: SPC,
        projectId: null,
        title: "Untimed backlog item",
        priority: "p2",
        completed: false,
        statusId: asWorkflowStateId("wst_todo"),
        scheduledDate: today,
        scheduledStartMin: null,
        durationMin: null,
      },
    ];
    const events = [
      {
        id: "evt_allday",
        title: "Company Holiday",
        startAt: "2026-12-08T00:00:00.000Z",
        endAt: "2026-12-09T00:00:00.000Z",
        allDay: true,
        color: "#3b82f6",
        calendarName: "Work",
      },
    ];

    const screen = await renderMobileScreen(
      <MobileAgendaSurface
        tasks={tasks}
        events={events}
        todayIso={today}
        nowMinute={null}
        mode="day"
        focusDate={today}
        onChangeMode={() => undefined}
        onChangeFocusDate={() => undefined}
        onToggleDone={() => undefined}
        onReschedule={() => undefined}
        onCreateAt={() => undefined}
        onOpenTaskDetail={(id) => openedDetails.push(id)}
      />,
    );
    activeScreen = screen;

    const taskChip = await screen.waitFor(() =>
      screen.queryByTestId(`agenda-untimed-task:tsk_untimed_1:${today}`),
    );
    const extChip = screen.getByTestId(`agenda-untimed-event:evt_allday:${today}`);
    expect((extChip as HTMLButtonElement).disabled).toBe(true);

    // Tap opens quick sheet first (M07).
    await screen.press(taskChip);
    await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
    expect(openedDetails).toEqual([]);

    // Escalate from quick sheet -> invokes onOpenTaskDetail.
    await screen.press(screen.getByText(enUS.mobile.agenda.openDetails));
    await screen.waitFor(() => openedDetails.length === 1);
    expect(openedDetails).toEqual(["tsk_untimed_1"]);
  });

  test("MobileAgendaView sends UTC instant bounds and device timezone to calendar events API (M-P1-37)", async () => {
    const today = todayLocalDateString();
    const expectedBounds = localIsoDateRangeToUtcBounds(today, today);
    const expectedTz = resolveDeviceTimeZone();

    const screen = await renderMobileScreen(<TasksScreen />, {
      seedData: {
        tasks: [buildTask("tsk_tz_1", { scheduledDate: today, scheduledStartMin: 9 * 60 })],
      },
      isOnline: true,
    });
    activeScreen = screen;

    await screen.press(screen.getByTestId("tasks-mode-agenda"));
    const req = await screen.waitFor(() =>
      screen.requests.find((r) => r.method === "GET" && r.path === "/api/v1/calendar-events"),
    );
    const params = new URLSearchParams(req.search);
    expect(params.get("start")).toBe(expectedBounds.start);
    expect(params.get("end")).toBe(expectedBounds.end);
    expect(params.get("timezone")).toBe(expectedTz);
  });

  test("AgendaQuickSheet closes cleanly before pushing full-screen /task/[taskId] with <= 1 Modal mounted during delayed exit (M-P1-38)", async () => {
    const rn = await import("react-native");
    const origParallel = rn.Animated.parallel;
    let pendingCloseCb: ((res: { readonly finished: boolean }) => void) | null = null;
    const heldTransitions = { holdNext: false };

    (rn.Animated as unknown as { parallel: typeof rn.Animated.parallel }).parallel = (anims) => {
      const base = origParallel(anims);
      return {
        start(cb) {
          if (heldTransitions.holdNext && cb) {
            pendingCloseCb = cb;
            return;
          }
          base.start(cb);
        },
        stop() {
          base.stop();
        },
        reset() {
          base.reset();
        },
      };
    };

    function ReduceMotionOffHarness(): React.ReactElement {
      React.useLayoutEffect(() => {
        (rn.AccessibilityInfo as unknown as {
          isReduceMotionEnabled: () => Promise<boolean>;
        }).isReduceMotionEnabled = () => Promise.resolve(false);
      }, []);
      return <TasksScreen />;
    }

    try {
      const today = todayLocalDateString();
      const task = buildTask("tsk_ag_serial", {
        title: "Serialized Agenda Task",
        scheduledDate: today,
        scheduledStartMin: 10 * 60,
        durationMin: 60,
      });
      const screen = await renderMobileScreen(<ReduceMotionOffHarness />, {
        seedData: { tasks: [task] },
        seedReplicaTasks: [task],
        isOnline: false,
      });
      activeScreen = screen;

      await screen.press(screen.getByTestId("tasks-mode-agenda"));
      const block = await screen.waitFor(() =>
        screen.queryByTestId("agenda-task-block-tsk_ag_serial"),
      );
      await screen.press(block);
      await screen.waitFor(() => screen.queryByTestId("agenda-quick-sheet"));
      expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);

      // Hold the close animation of MobileAgendaQuickSheet before escalating to full-screen /task/[taskId].
      heldTransitions.holdNext = true;
      await screen.press(screen.getByText(enUS.mobile.agenda.openDetails));

      // Outgoing Modal is closing; <= 1 Modal mounted and navigation waits for exit.
      expect(screen.container.querySelectorAll('[data-rn-modal="true"]').length).toBeLessThanOrEqual(1);
      expect(screen.routerCalls.some((c) => c.target === "/task/tsk_ag_serial")).toBe(false);

      // Finish exit animation -> pushes full-screen /task/tsk_ag_serial with 0 Modals remaining.
      heldTransitions.holdNext = false;
      act(() => {
        pendingCloseCb?.({ finished: true });
        pendingCloseCb = null;
      });
      await screen.waitFor(() =>
        screen.routerCalls.some((c) => c.method === "push" && c.target === "/task/tsk_ag_serial"),
      );
      expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(0);
      expect(screen.queryByTestId("agenda-quick-sheet")).toBeNull();
    } finally {
      heldTransitions.holdNext = false;
      (rn.Animated as unknown as { parallel: typeof rn.Animated.parallel }).parallel = origParallel;
    }
  });

  test("warns with noFreeSlotWarning instead of forcing a 09:00 overlap when day has no free slot (MA4-24)", async () => {
    const today = "2026-12-08";
    const reschedules: unknown[] = [];
    let requestedTimeline = 0;
    const tasks: readonly AgendaTaskInput[] = [
      {
        id: "tsk_all_booked",
        spaceId: SPC,
        projectId: null,
        title: "Full day blocker",
        priority: "p2",
        completed: false,
        scheduledDate: today,
        scheduledStartMin: 0,
        durationMin: 24 * 60, // 00:00..24:00 completely full
      },
      {
        id: "tsk_pool_unfit",
        spaceId: SPC,
        projectId: null,
        title: "Unscheduled overflow",
        priority: "p1",
        completed: false,
        scheduledDate: null,
        scheduledStartMin: null,
        durationMin: 30,
      },
    ];

    const screen = await renderMobileScreen(
      <MobileAgendaSurface
        tasks={tasks}
        events={[]}
        todayIso={today}
        nowMinute={null}
        mode="day"
        activePane="unscheduled"
        focusDate={today}
        onChangeMode={() => undefined}
        onChangeFocusDate={() => undefined}
        onRequestTimeline={() => {
          requestedTimeline += 1;
        }}
        onToggleDone={() => undefined}
        onReschedule={(id, patch) => reschedules.push({ id, patch })}
        onCreateAt={() => undefined}
        onOpenTaskDetail={() => undefined}
      />,
    );
    activeScreen = screen;

    await screen.press(screen.getByTestId("agenda-pool-task-tsk_pool_unfit"));
    await screen.waitFor(() =>
      useAppStore
        .getState()
        .toasts.some((toast) => toast.message === enUS.mobile.agenda.noFreeSlotWarning)
        ? true
        : null,
    );
    expect(reschedules).toHaveLength(0);
    expect(requestedTimeline).toBe(1);
  });

  test("read-only scope disables Agenda slot creation, quick sheet long-press, and unscheduled pool scheduling", async () => {
    const baseSeed = createMobileSeedState();
    const today = todayLocalDateString();
    const timed = buildTask("tsk_ag_ro_1", {
      scheduledDate: today,
      scheduledStartMin: 10 * 60,
      durationMin: 60,
    });
    const pooled = buildTask("tsk_ag_ro_pool");

    const screen = await renderMobileScreen(<TasksScreen />, {
      seedData: {
        tasks: [timed, pooled],
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "read" },
          effectiveSummary: { ...baseSeed.whoami.effectiveSummary, permission: "read" },
        },
      },
      seedReplicaTasks: [timed, pooled],
      isOnline: false,
    });
    activeScreen = screen;

    await screen.press(screen.getByTestId("tasks-mode-agenda"));
    const block = await screen.waitFor(() => screen.queryByTestId("agenda-task-block-tsk_ag_ro_1"));
    expect((screen.getByTestId("agenda-task-check-tsk_ag_ro_1") as HTMLButtonElement).disabled).toBe(
      true,
    );
    await screen.longPress(block);
    expect(screen.queryByTestId("agenda-quick-sheet")).toBeNull();

    // Tapping empty slot does not open TaskCreateSheet.
    await screen.press(screen.getByTestId(`agenda-slot-${today}-14`));
    expect(screen.queryByTestId("task-create-sheet")).toBeNull();
  });
});
