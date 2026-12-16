import { describe, expect, test } from "bun:test";
import {
  AGENDA_DAY_END_MIN,
  AGENDA_DAY_START_MIN,
  AGENDA_HOUR_HEIGHT,
  assignAgendaLanes,
  computeAgendaBlockFrame,
  findAgendaFreeStartMin,
  resolveAgendaSwipeDirection,
} from "./agenda-geometry.ts";
import type { AgendaExternalEventInput, AgendaTaskInput } from "./agenda-entries.ts";
import {
  buildAgendaProjection,
  resolveAgendaDateRange,
  stepAgendaFocusDate,
} from "./agenda-layout.ts";
import { formatAgendaRangeLabel } from "./agenda-format.ts";
import { withAlpha } from "./agenda-palette.ts";

const FOCUS = "2026-12-08";

function makeTask(overrides: Partial<AgendaTaskInput> = {}): AgendaTaskInput {
  return {
    id: overrides.id ?? "tsk_1",
    title: overrides.title ?? "Task",
    priority: overrides.priority ?? "none",
    completed: overrides.completed ?? false,
    scheduledDate: overrides.scheduledDate ?? null,
    scheduledStartMin: overrides.scheduledStartMin ?? null,
    durationMin: overrides.durationMin ?? null,
  };
}

function localInstant(
  year: number,
  monthIndex: number,
  day: number,
  hours: number,
  minutes: number,
): string {
  return new Date(year, monthIndex, day, hours, minutes).toISOString();
}

function makeEvent(
  overrides: Partial<AgendaExternalEventInput> = {},
): AgendaExternalEventInput {
  return {
    id: overrides.id ?? "evt_1",
    title: overrides.title ?? "Standup",
    startAt: overrides.startAt ?? localInstant(2026, 11, 8, 10, 0),
    endAt: overrides.endAt ?? localInstant(2026, 11, 8, 11, 30),
    allDay: overrides.allDay ?? false,
    color: overrides.color ?? "#3b82f6",
    calendarName: overrides.calendarName ?? "Work",
  };
}

describe("resolveAgendaDateRange", () => {
  test("Day mode renders exactly the focused date", () => {
    const range = resolveAgendaDateRange(FOCUS, "day");
    expect(range.dates).toEqual([FOCUS]);
    expect(range.startDate).toBe(FOCUS);
    expect(range.endDate).toBe(FOCUS);
  });

  test("3-Day mode renders three consecutive dates starting at the focus date", () => {
    const range = resolveAgendaDateRange(FOCUS, "three-day");
    expect(range.dates).toEqual(["2026-12-08", "2026-12-09", "2026-12-10"]);
    expect(range.endDate).toBe("2026-12-10");
  });

  test("stepping advances by one day or by three days", () => {
    expect(stepAgendaFocusDate(FOCUS, "day", 1)).toBe("2026-12-09");
    expect(stepAgendaFocusDate(FOCUS, "day", -1)).toBe("2026-12-07");
    expect(stepAgendaFocusDate(FOCUS, "three-day", 1)).toBe("2026-12-11");
    expect(stepAgendaFocusDate(FOCUS, "three-day", -1)).toBe("2026-12-05");
  });

  test("range labels stay locale symmetric", () => {
    expect(formatAgendaRangeLabel([FOCUS], "en-US")).toContain("Dec 8");
    expect(formatAgendaRangeLabel([FOCUS, "2026-12-10"], "en-US")).toContain("Dec 10");
    expect(formatAgendaRangeLabel([FOCUS], "zh-CN")).toContain("12月8日");
  });
});

describe("computeAgendaBlockFrame", () => {
  test("maps minutes to a pixel frame inside the 06:00–23:00 grid", () => {
    const frame = computeAgendaBlockFrame(9 * 60 + 30, 90);
    expect(frame.top).toBe(3.5 * AGENDA_HOUR_HEIGHT);
    expect(frame.height).toBe(1.5 * AGENDA_HOUR_HEIGHT);
    expect(frame.startMin).toBe(570);
    expect(frame.endMin).toBe(660);
    expect(frame.clippedBefore).toBe(false);
    expect(frame.clippedAfter).toBe(false);
  });

  test("clips blocks that start before or run past the visible grid", () => {
    const early = computeAgendaBlockFrame(5 * 60 + 30, 60);
    expect(early.startMin).toBe(AGENDA_DAY_START_MIN);
    expect(early.clippedBefore).toBe(true);

    const late = computeAgendaBlockFrame(22 * 60 + 30, 120);
    expect(late.endMin).toBe(AGENDA_DAY_END_MIN);
    expect(late.clippedAfter).toBe(true);
  });

  test("keeps very short blocks tappable with a minimum height", () => {
    const frame = computeAgendaBlockFrame(10 * 60, 5);
    expect(frame.height).toBeGreaterThanOrEqual(24);
  });
});

describe("resolveAgendaSwipeDirection", () => {
  test("maps horizontal pans to range steps and ignores small jitters", () => {
    expect(resolveAgendaSwipeDirection(-80)).toBe(1);
    expect(resolveAgendaSwipeDirection(80)).toBe(-1);
    expect(resolveAgendaSwipeDirection(-12)).toBe(0);
    expect(resolveAgendaSwipeDirection(12)).toBe(0);
  });
});

describe("assignAgendaLanes", () => {
  test("packs overlapping blocks into sibling lanes and resets for later clusters", () => {
    const placed = assignAgendaLanes([
      { key: "a", startMin: 540, endMin: 600 },
      { key: "b", startMin: 570, endMin: 630 },
      { key: "c", startMin: 585, endMin: 660 },
      { key: "d", startMin: 700, endMin: 760 },
    ]);
    const byKey = new Map(placed.map((entry) => [entry.key, entry]));
    expect(byKey.get("a")?.laneIndex).toBe(0);
    expect(byKey.get("b")?.laneIndex).toBe(1);
    expect(byKey.get("c")?.laneIndex).toBe(2);
    expect(byKey.get("a")?.laneCount).toBe(3);
    expect(byKey.get("c")?.laneCount).toBe(3);
    expect(byKey.get("d")?.laneIndex).toBe(0);
    expect(byKey.get("d")?.laneCount).toBe(1);
  });

  test("non-overlapping blocks share lane zero", () => {
    const placed = assignAgendaLanes([
      { key: "a", startMin: 540, endMin: 600 },
      { key: "b", startMin: 600, endMin: 660 },
    ]);
    expect(placed.every((entry) => entry.laneIndex === 0 && entry.laneCount === 1)).toBe(true);
  });
});

describe("findAgendaFreeStartMin", () => {
  test("returns the first aligned gap after occupied blocks", () => {
    const start = findAgendaFreeStartMin(
      [
        { startMin: 540, endMin: 600 },
        { startMin: 600, endMin: 660 },
      ],
      { durationMin: 60, earliestMin: 540, latestMin: 18 * 60 },
    );
    expect(start).toBe(11 * 60);
  });

  test("returns null when no gap fits inside the requested window", () => {
    const start = findAgendaFreeStartMin([{ startMin: 540, endMin: 720 }], {
      durationMin: 120,
      earliestMin: 540,
      latestMin: 660,
    });
    expect(start).toBeNull();
  });
});

describe("buildAgendaProjection", () => {
  const tasks: readonly AgendaTaskInput[] = [
    makeTask({
      id: "tsk_sched",
      title: "Deep work",
      scheduledDate: FOCUS,
      scheduledStartMin: 10 * 60,
      durationMin: 60,
      priority: "p2",
    }),
    makeTask({
      id: "tsk_done",
      title: "Review",
      scheduledDate: FOCUS,
      scheduledStartMin: 11 * 60,
      durationMin: 30,
      completed: true,
    }),
    makeTask({ id: "tsk_untimed", title: "Inbox zero", scheduledDate: FOCUS }),
    makeTask({ id: "tsk_other_day", title: "Later", scheduledDate: "2026-12-10" }),
    makeTask({ id: "tsk_pool", title: "Backlog item", priority: "p1" }),
    makeTask({ id: "tsk_pool_done", title: "Finished backlog", completed: true }),
  ];

  const events: readonly AgendaExternalEventInput[] = [
    makeEvent({
      id: "evt_timed",
      title: "Standup",
      startAt: localInstant(2026, 11, 8, 12, 0),
      endAt: localInstant(2026, 11, 8, 13, 0),
    }),
    makeEvent({
      id: "evt_allday",
      title: "Offsite",
      startAt: "2026-12-09T00:00:00.000Z",
      endAt: "2026-12-10T00:00:00.000Z",
      allDay: true,
    }),
    makeEvent({
      id: "evt_multiday",
      title: "Conference",
      startAt: "2026-12-08T00:00:00.000Z",
      endAt: "2026-12-10T00:00:00.000Z",
      allDay: true,
    }),
  ];

  test("Day mode separates timed blocks, untimed items, and the unscheduled pool", () => {
    const projection = buildAgendaProjection({
      focusDate: FOCUS,
      mode: "day",
      todayIso: FOCUS,
      tasks,
      events,
    });
    const day = projection.days[0];
    expect(day?.date).toBe(FOCUS);
    expect(day?.isToday).toBe(true);
    expect(day?.timed.map((entry) => entry.taskId ?? entry.eventId)).toEqual([
      "tsk_sched",
      "tsk_done",
      "evt_timed",
    ]);
    expect(day?.untimed.map((entry) => entry.taskId ?? entry.eventId)).toEqual([
      "tsk_untimed",
      "evt_multiday",
    ]);
    expect(projection.pool.map((task) => task.id)).toEqual(["tsk_pool"]);
    expect(day?.timed[0]?.laneCount).toBe(1);
    expect(day?.timed[0]?.top).toBe(4 * AGENDA_HOUR_HEIGHT);
    expect(day?.timed[0]?.height).toBe(AGENDA_HOUR_HEIGHT);
  });

  test("3-Day mode adds the following days and spans all-day events across them", () => {
    const projection = buildAgendaProjection({
      focusDate: FOCUS,
      mode: "three-day",
      todayIso: FOCUS,
      tasks,
      events,
    });
    expect(projection.days).toHaveLength(3);
    const third = projection.days[2];
    expect(third?.date).toBe("2026-12-10");
    expect(third?.untimed.map((entry) => entry.taskId)).toEqual(["tsk_other_day"]);
    const second = projection.days[1];
    expect(second?.untimed.map((entry) => entry.eventId).sort()).toEqual([
      "evt_allday",
      "evt_multiday",
    ]);
  });

  test("external timed events stay read-only and keep their calendar identity", () => {
    const projection = buildAgendaProjection({
      focusDate: FOCUS,
      mode: "day",
      todayIso: FOCUS,
      tasks: [],
      events: [makeEvent({ id: "evt_timed", title: "Standup" })],
    });
    const entry = projection.days[0]?.timed[0];
    expect(entry?.kind).toBe("external");
    expect(entry?.readOnly).toBe(true);
    expect(entry?.calendarName).toBe("Work");
    expect(entry?.startMin).toBe(10 * 60);
    expect(entry?.endMin).toBe(11 * 60 + 30);
    expect(entry?.completed).toBe(false);
  });

  test("conflicting task and event blocks share lanes", () => {
    const projection = buildAgendaProjection({
      focusDate: FOCUS,
      mode: "day",
      todayIso: FOCUS,
      tasks: [
        makeTask({
          id: "tsk_overlap",
          scheduledDate: FOCUS,
          scheduledStartMin: 10 * 60,
          durationMin: 60,
        }),
      ],
      events: [makeEvent({ id: "evt_overlap", startAt: localInstant(2026, 11, 8, 10, 30) })],
    });
    const timed = projection.days[0]?.timed ?? [];
    expect(timed).toHaveLength(2);
    expect(timed.every((entry) => entry.laneCount === 2)).toBe(true);
    expect(new Set(timed.map((entry) => entry.laneIndex))).toEqual(new Set([0, 1]));
  });

  test("completed scheduled tasks remain visible while completed pool tasks stay out", () => {
    const projection = buildAgendaProjection({
      focusDate: FOCUS,
      mode: "day",
      todayIso: FOCUS,
      tasks,
      events: [],
    });
    expect(projection.days[0]?.timed.some((entry) => entry.completed)).toBe(true);
    expect(projection.pool.some((task) => task.completed)).toBe(false);
  });
});

describe("withAlpha", () => {
  test("composes translucent surfaces from hex accents", () => {
    expect(withAlpha("#3b82f6", 0.5)).toBe("rgba(59, 130, 246, 0.5)");
    expect(withAlpha("#fff", 1)).toBe("rgba(255, 255, 255, 1)");
    expect(withAlpha("currentColor", 0.5)).toBe("currentColor");
  });
});
