import "../../test-utils/bootstrap-dom.ts";
import { describe, expect, it } from "bun:test";
import {
  asCalendarEventId,
  asCalendarSubId,
  asTaskId,
  asWorkspaceId,
  type CalendarEventInstance,
  type CalendarSubscription,
  type TaskRecord,
} from "@inkade/core";
import { makeTestTask, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import {
  buildAgendaCalendarEvents,
  buildSubscriptionMetaMap,
  layoutAgendaBlocks,
  minutesToLocalIso,
  slotForAgendaHour,
} from "./agenda-projection-helpers.ts";

function makeTask(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return makeTestTask({
    id: asTaskId(id),
    orderKey: id,
    title: `Task ${id}`,
    priority: "p2",
    scheduledDate: "2026-11-26",
    durationMin: 30,
    ...overrides,
  });
}

describe("useAgendaEventProjection V2 pure helpers", () => {
  it("converts minutesToLocalIso across normal intervals and midnight rollover", () => {
    expect(minutesToLocalIso("2026-11-26", 9 * 60 + 15, 45)).toEqual({
      start: "2026-11-26T09:15:00",
      end: "2026-11-26T10:00:00",
    });
    expect(minutesToLocalIso("2026-11-26", 23 * 60 + 30, 60)).toEqual({
      start: "2026-11-26T23:30:00",
      end: "2026-11-27T00:00:00",
    });
  });

  it("maps agenda hours to schedule slots and resolves overlapping lanes", () => {
    expect(slotForAgendaHour(8)).toBe("morning");
    expect(slotForAgendaHour(14)).toBe("afternoon");
    expect(slotForAgendaHour(20)).toBe("evening");

    const t1 = makeTask("tsk_1", { scheduledStartMin: 9 * 60, durationMin: 60 });
    const t2 = makeTask("tsk_2", { scheduledStartMin: 9 * 60 + 30, durationMin: 30 });
    const t3 = makeTask("tsk_3", { scheduledStartMin: 10 * 60 + 30, durationMin: 30 });

    const blocks = layoutAgendaBlocks([t1, t2, t3]);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]?.laneIndex).toBe(0);
    expect(blocks[1]?.laneIndex).toBe(1);
    expect(blocks[2]?.laneIndex).toBe(0);
    expect(blocks[0]?.laneCount).toBe(2);
  });

  it("projects timed tasks, all-day tasks, and read-only external ICS events", () => {
    const timed = makeTask("tsk_timed", { scheduledStartMin: 10 * 60, durationMin: 45 });
    const allDay = makeTask("tsk_allday", { scheduledSlot: null, completedAt: WEB_TEST_ISO });
    const unscheduled = makeTask("tsk_anytime", { scheduledDate: null });
    const sub: CalendarSubscription = {
      id: asCalendarSubId("cal_1"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Work ICS",
      url: "https://example.com/cal.ics",
      color: "#2563eb",
      enabled: true,
      etag: null,
      lastModified: null,
      lastSyncedAt: null,
      lastError: null,
      createdAt: "2026-11-26T00:00:00.000Z",
      updatedAt: "2026-11-26T00:00:00.000Z",
    };
    const ext: CalendarEventInstance = {
      id: "inst_1",
      eventId: asCalendarEventId("ev_1"),
      subscriptionId: sub.id,
      subscriptionName: sub.name,
      color: sub.color,
      uid: "uid-1",
      title: "Team Sync",
      startAt: "2026-11-26T11:00:00Z",
      endAt: "2026-11-26T11:30:00Z",
      allDay: false,
      location: "Room A",
      description: null,
      timezone: null,
      recurring: false,
      readOnly: true,
    };

    const events = buildAgendaCalendarEvents({
      tasks: [timed, allDay, unscheduled],
      externalEvents: [ext],
      subscriptionMetaById: buildSubscriptionMetaMap([sub]),
      readonly: false,
    });

    expect(events).toHaveLength(3);
    const timedEv = events.find((e) => e.id === "task:tsk_timed");
    expect(timedEv?.allDay).toBe(false);
    expect(timedEv?.start).toBe("2026-11-26T10:00:00");
    expect(timedEv?.end).toBe("2026-11-26T10:45:00");
    expect(timedEv?.editable).toBe(true);

    const allDayEv = events.find((e) => e.id === "task:tsk_allday");
    expect(allDayEv?.allDay).toBe(true);
    expect(allDayEv?.durationEditable).toBe(false);
    expect((allDayEv?.extendedProps as { kind?: string; task?: TaskRecord } | undefined)?.kind).toBe("task");
    expect(
      (allDayEv?.extendedProps as { task?: TaskRecord } | undefined)?.task?.completedAt,
    ).toBe(WEB_TEST_ISO);

    const extEv = events.find((e) => e.id === "ext:inst_1");
    expect(extEv?.editable).toBe(false);
    expect(extEv?.title).toBe("Team Sync");
  });
});
