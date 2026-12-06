import "../../test-utils/bootstrap-dom.ts";
import { describe, expect, it } from "bun:test";
import {
  asCalendarEventId,
  asCalendarSubId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type CalendarEventInstance,
  type CalendarSubscription,
  type WorkspaceTaskItem,
} from "@inkade/core";
import {
  buildAgendaCalendarEvents,
  buildSubscriptionMetaMap,
  layoutAgendaBlocks,
  minutesToLocalIso,
  slotForAgendaHour,
} from "./useAgendaEventProjection.ts";

function makeTask(id: string, overrides: Partial<WorkspaceTaskItem["node"]> = {}): WorkspaceTaskItem {
  const now = "2026-11-26T00:00:00.000Z";
  return {
    sourceEngine: "outline",
    node: {
      id: asOutlineNodeId(id),
      documentId: asDocumentId("doc_1"),
      parentNodeId: null,
      orderKey: id,
      contentMarkdown: `Task ${id}`,
      contentText: `Task ${id}`,
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      priority: "p2",
      dueDate: null,
      recurrenceRule: null,
      scheduledDate: "2026-11-26",
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: 30,
      rolledOverToDocId: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      ...overrides,
    },
    document: {
      id: asDocumentId("doc_1"),
      spaceId: asSpaceId("spc_1"),
      title: "Daily",
      kind: "outline",
      dailyDate: "2026-11-26",
      tags: [],
    },
    bindings: [],
    subtasks: [],
  };
}

describe("useAgendaEventProjection pure helpers", () => {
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

    const t1 = makeTask("n1", { scheduledStartMin: 9 * 60, durationMin: 60 });
    const t2 = makeTask("n2", { scheduledStartMin: 9 * 60 + 30, durationMin: 30 });
    const t3 = makeTask("n3", { scheduledStartMin: 10 * 60 + 30, durationMin: 30 });

    const blocks = layoutAgendaBlocks([t1, t2, t3], "2026-11-26");
    expect(blocks).toHaveLength(3);
    expect(blocks[0]?.laneIndex).toBe(0);
    expect(blocks[1]?.laneIndex).toBe(1);
    expect(blocks[2]?.laneIndex).toBe(0);
    expect(blocks[0]?.laneCount).toBe(2);
  });

  it("projects timed tasks, all-day tasks, and read-only external ICS events", () => {
    const timed = makeTask("n_timed", { scheduledStartMin: 10 * 60, durationMin: 45 });
    const allDay = makeTask("n_allday", { scheduledSlot: "today", checked: true });
    const unscheduled = makeTask("n_anytime", { scheduledDate: null },);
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
    const timedEv = events.find((e) => e.id === "task:n_timed");
    expect(timedEv?.allDay).toBe(false);
    expect(timedEv?.start).toBe("2026-11-26T10:00:00");
    expect(timedEv?.end).toBe("2026-11-26T10:45:00");
    expect(timedEv?.editable).toBe(true);

    const allDayEv = events.find((e) => e.id === "task:n_allday");
    expect(allDayEv?.allDay).toBe(true);
    expect(allDayEv?.durationEditable).toBe(false);
    expect((allDayEv?.extendedProps as { kind?: string; item?: WorkspaceTaskItem } | undefined)?.kind).toBe("task");
    expect(
      (allDayEv?.extendedProps as { item?: WorkspaceTaskItem } | undefined)?.item?.node.checked,
    ).toBe(true);

    const extEv = events.find((e) => e.id === "ext:inst_1");
    expect(extEv?.editable).toBe(false);
    expect(extEv?.title).toBe("Team Sync");
  });
});
