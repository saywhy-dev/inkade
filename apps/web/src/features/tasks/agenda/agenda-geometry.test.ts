import "../../../test-utils/bootstrap-dom.ts";
import { describe, expect, it } from "bun:test";
import { asProjectId, asSpaceId } from "@inkade/core";
import { SEMANTIC_PALETTE } from "@inkade/ui";
import {
  AGENDA_SUBSCRIPTION_COLORS,
  hueForEntityId,
  resolveAgendaAccent,
} from "./agenda-event-colors.ts";
import {
  buildAgendaMiniMonth,
  resolveAgendaWeekdayLabels,
  shiftAgendaMonth,
} from "./AgendaMiniMonth.tsx";
import { resolveAgendaPopoverPosition } from "./AgendaAnchoredPopover.tsx";
import {
  AGENDA_DURATION_STEPS,
  isAgendaSchedulePatchEqual,
  isAgendaTaskAllDay,
  resolveAgendaDropPatch,
  resolveAgendaUnschedulePatch,
  taskScheduleSnapshot,
} from "./agenda-schedule-patch.ts";
import { resolveAgendaCalendarHeight } from "./agenda-responsive.ts";
import { resolveAgendaToolbarTitle } from "../components/AgendaToolbar.tsx";

describe("Agenda color modes", () => {
  it("paints by priority, by project, and falls back to the owning space", () => {
    expect(
      resolveAgendaAccent({
        mode: "priority",
        taskId: "tsk_1",
        spaceId: asSpaceId("spc_a"),
        projectId: asProjectId("prj_a"),
        priority: "p1",
      }),
    ).toBe(SEMANTIC_PALETTE.rose.oklchBase);
    expect(
      resolveAgendaAccent({
        mode: "project",
        taskId: "tsk_1",
        spaceId: asSpaceId("spc_a"),
        projectId: asProjectId("prj_a"),
        priority: "p1",
      }),
    ).toBe(SEMANTIC_PALETTE[hueForEntityId(asProjectId("prj_a"))].oklchBase);
    expect(
      resolveAgendaAccent({
        mode: "project",
        taskId: "tsk_1",
        spaceId: asSpaceId("spc_a"),
        projectId: null,
        priority: "p1",
      }),
    ).toBe(SEMANTIC_PALETTE[hueForEntityId(asSpaceId("spc_a"))].oklchBase);
  });

  it("gives every subscription swatch a valid #RRGGBB accent", () => {
    expect(AGENDA_SUBSCRIPTION_COLORS.length).toBeGreaterThanOrEqual(6);
    for (const color of AGENDA_SUBSCRIPTION_COLORS) {
      expect(color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe("Agenda Mini Month grid", () => {
  function build(overrides: Partial<Parameters<typeof buildAgendaMiniMonth>[0]> = {}) {
    return buildAgendaMiniMonth({
      monthAnchor: "2026-12-01",
      todayDate: "2026-12-11",
      activeDate: "2026-12-11",
      rangeStart: "2026-12-07",
      rangeEnd: "2026-12-13",
      busyDates: new Set(["2026-12-15"]),
      weekStartsOn: 1,
      ...overrides,
    });
  }

  it("emits six aligned weeks that start on the configured week day", () => {
    const weeks = build();
    expect(weeks).toHaveLength(6);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    // 2026-12-01 is a Tuesday, so a Monday-first grid starts on 2026-11-30.
    expect(weeks[0]?.[0]?.date).toBe("2026-11-30");
    expect(weeks[0]?.[0]?.inMonth).toBe(false);
    expect(weeks[0]?.[1]?.date).toBe("2026-12-01");
    expect(weeks[0]?.[1]?.inMonth).toBe(true);
  });

  it("flags today, selection, the active range, and busy days", () => {
    const days = build().flat();
    const selected = days.find((day) => day.date === "2026-12-11");
    expect(selected?.isToday).toBe(true);
    expect(selected?.isSelected).toBe(true);
    expect(selected?.inActiveRange).toBe(true);
    const busy = days.find((day) => day.date === "2026-12-15");
    expect(busy?.busy).toBe(true);
    expect(days.find((day) => day.date === "2026-12-20")?.inActiveRange).toBe(false);
  });

  it("steps months without drifting on the 1st, and labels weekdays in order", () => {
    expect(shiftAgendaMonth("2026-12-11", 1)).toBe("2027-01-01");
    expect(shiftAgendaMonth("2026-01-31", -1)).toBe("2025-12-01");
    expect(resolveAgendaWeekdayLabels("en-US", 1)[0]).toBe("M");
    expect(resolveAgendaWeekdayLabels("en-US", 0)[0]).toBe("S");
  });
});

describe("Anchored popover placement", () => {
  const anchor = { top: 300, left: 400, right: 600, bottom: 340, width: 200, height: 40 };

  it("opens below the anchor when there is room", () => {
    expect(
      resolveAgendaPopoverPosition({ anchor, width: 320, height: 240, viewportWidth: 1280, viewportHeight: 800 }),
    ).toEqual({ top: 346, left: 400 });
  });

  it("flips above and clamps inside the viewport near the edges", () => {
    const flipped = resolveAgendaPopoverPosition({
      anchor: { ...anchor, top: 640, bottom: 680, left: 1100 },
      width: 320,
      height: 240,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(flipped.top).toBe(394);
    expect(flipped.left).toBe(952);
    const clamped = resolveAgendaPopoverPosition({
      anchor: { ...anchor, top: 4, bottom: 20, left: -40 },
      width: 320,
      height: 900,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(clamped.left).toBe(8);
    expect(clamped.top).toBe(8);
  });
});

describe("Agenda schedule patches", () => {
  it("writes drag results in the task's own timezone", () => {
    expect(
      resolveAgendaDropPatch({
        eventStart: new Date("2026-12-11T09:00:00.000Z"),
        eventEnd: new Date("2026-12-11T10:30:00.000Z"),
        allDay: false,
        fallbackDurationMin: 30,
        timeZone: "UTC",
      }),
    ).toEqual({ scheduledDate: "2026-12-11", scheduledStartMin: 540, scheduledSlot: "morning", durationMin: 90 });

    expect(
      resolveAgendaDropPatch({
        eventStart: new Date("2026-12-11T09:00:00.000Z"),
        eventEnd: null,
        allDay: true,
        fallbackDurationMin: 30,
        timeZone: "UTC",
      }),
    ).toEqual({
      scheduledDate: "2026-12-11",
      scheduledEndDate: null,
      scheduledStartMin: null,
      scheduledSlot: null,
    });
    expect(
      resolveAgendaDropPatch({
        eventStart: new Date(2026, 11, 11, 0, 0, 0),
        eventEnd: new Date(2026, 11, 14, 0, 0, 0),
        allDay: true,
        fallbackDurationMin: null,
        timeZone: "UTC",
      }),
    ).toEqual({
      scheduledDate: "2026-12-11",
      scheduledEndDate: "2026-12-13",
      scheduledStartMin: null,
      scheduledSlot: null,
    });
    expect(
      resolveAgendaDropPatch({
        eventStart: new Date(2026, 11, 11, 0, 0, 0),
        eventEnd: new Date(2026, 11, 12, 0, 0, 0),
        allDay: true,
        fallbackDurationMin: null,
        timeZone: "America/New_York",
      }),
    ).toEqual({
      scheduledDate: "2026-12-11",
      scheduledEndDate: null,
      scheduledStartMin: null,
      scheduledSlot: null,
    });
    expect(
      resolveAgendaDropPatch({
        eventStart: new Date("2026-12-11T09:00:00.000Z"),
        eventEnd: new Date("2026-12-14T00:00:00.000Z"),
        allDay: true,
        fallbackDurationMin: null,
        timeZone: "UTC",
      }),
    ).toEqual({
      scheduledDate: "2026-12-11",
      scheduledEndDate: "2026-12-13",
      scheduledStartMin: null,
      scheduledSlot: null,
    });
    expect(
      resolveAgendaDropPatch({
        eventStart: null,
        eventEnd: null,
        allDay: false,
        fallbackDurationMin: 30,
        timeZone: "UTC",
      }),
    ).toBeNull();
  });

  it("snapshots and compares schedule fields including scheduledEndDate for the undo ledger", () => {
    const snapshot = taskScheduleSnapshot({
      scheduledDate: "2026-12-11",
      scheduledEndDate: null,
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      durationMin: 30,
      priority: "p2",
    });
    expect(snapshot).toEqual({
      scheduledDate: "2026-12-11",
      scheduledEndDate: null,
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      durationMin: 30,
      priority: "p2",
    });
    expect(isAgendaSchedulePatchEqual(snapshot, { ...snapshot })).toBe(true);
    expect(
      isAgendaSchedulePatchEqual(snapshot, { ...snapshot, scheduledEndDate: "2026-12-13" }),
    ).toBe(false);
    expect(isAgendaSchedulePatchEqual(snapshot, resolveAgendaUnschedulePatch())).toBe(false);
    expect(
      isAgendaTaskAllDay({
        scheduledDate: "2026-12-11",
        scheduledEndDate: null,
        scheduledStartMin: 540,
      }),
    ).toBe(false);
    expect(
      isAgendaTaskAllDay({
        scheduledDate: "2026-12-11",
        scheduledEndDate: null,
        scheduledStartMin: null,
      }),
    ).toBe(true);
    expect(
      isAgendaTaskAllDay({
        scheduledDate: "2026-12-11",
        scheduledEndDate: "2026-12-13",
        scheduledStartMin: 540,
      }),
    ).toBe(true);
    expect(resolveAgendaUnschedulePatch()).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
    expect(AGENDA_DURATION_STEPS).toEqual([15, 30, 45, 60, 120]);
  });
});

describe("Agenda toolbar + responsive height", () => {
  it("names the month, the day, or the visible range", () => {
    expect(
      resolveAgendaToolbarTitle({
        calendarView: "timeGridDay",
        activeDate: "2026-12-11",
        visibleRange: { start: "2026-12-11", end: "2026-12-11" },
        locale: "en-US",
      }),
    ).toContain("11");
    expect(
      resolveAgendaToolbarTitle({
        calendarView: "dayGridMonth",
        activeDate: "2026-12-11",
        visibleRange: { start: "2026-11-30", end: "2027-01-03" },
        locale: "en-US",
      }),
    ).toBe("December 2026");
    const range = resolveAgendaToolbarTitle({
      calendarView: "timeGridWeek",
      activeDate: "2026-12-11",
      visibleRange: { start: "2026-12-07", end: "2026-12-13" },
      locale: "en-US",
    });
    expect(range).toContain("Dec");
  });

  it("is flex-driven on desktop and pixel-sized below lg", () => {
    expect(resolveAgendaCalendarHeight(true, true)).toBeNull();
    expect(resolveAgendaCalendarHeight(false, true)).toBe(620);
    expect(resolveAgendaCalendarHeight(false, false)).toBe(540);
  });
});
