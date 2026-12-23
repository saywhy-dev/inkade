import "../../../test-utils/bootstrap-dom.ts";
import { describe, expect, it } from "bun:test";
import {
  asCalendarEventId,
  asCalendarSubId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type CalendarEventInstance,
  type CalendarScheduledTaskItem,
  type CalendarSubscription,
  type TaskRecord,
} from "@inkade/core";
import { makeTestTask, WEB_TEST_ISO } from "../../../test-utils/factories.ts";
import {
  buildAgendaEventInputs,
  buildSubscriptionMetaMap,
  resolveAgendaEventTiming,
  resolveAgendaProjectionTasks,
  toAgendaBoundaryYmd,
} from "./agenda-event-projection.ts";
import {
  collectAgendaBusyDates,
  filterAgendaBacklogTasks,
  resolveAgendaCapacity,
  selectAgendaBacklogTasks,
  summarizeAgendaPlannedRange,
  sumAgendaPlannedMinutes,
} from "./agenda-planning-derivations.ts";
import { instantToWallClock, zonedWallClockToInstant } from "./agenda-timezone.ts";

function makeTask(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return makeTestTask({
    id: asTaskId(id),
    orderKey: id,
    title: `Task ${id}`,
    timezone: "UTC",
    scheduledDate: "2026-12-11",
    scheduledStartMin: 9 * 60,
    durationMin: 30,
    ...overrides,
  });
}

function makeSubscription(): CalendarSubscription {
  return {
    id: asCalendarSubId("cal_1"),
    workspaceId: asWorkspaceId("ws_default"),
    name: "Team ICS",
    url: "https://example.com/team.ics",
    color: "#2563eb",
    enabled: true,
    etag: null,
    lastModified: null,
    lastSyncedAt: null,
    lastError: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
  };
}

function makeExternal(): CalendarEventInstance {
  return {
    id: "evt_1",
    eventId: asCalendarEventId("cev_1"),
    subscriptionId: asCalendarSubId("cal_1"),
    subscriptionName: "Team ICS",
    color: "#2563eb",
    uid: "uid-1",
    title: "Standup",
    description: null,
    location: null,
    startAt: new Date(2026, 11, 11, 10, 0, 0).toISOString(),
    endAt: new Date(2026, 11, 11, 10, 30, 0).toISOString(),
    allDay: false,
    timezone: null,
    recurring: false,
    readOnly: true,
  };
}

function makeSummary(overrides: Partial<CalendarScheduledTaskItem> = {}): CalendarScheduledTaskItem {
  return {
    taskId: asTaskId("tsk_summary"),
    taskKey: "TSK-9",
    spaceId: asSpaceId("spc_research"),
    projectId: null,
    statusId: "wfs_todo" as CalendarScheduledTaskItem["statusId"],
    priority: "p2",
    title: "Summary only task",
    scheduledDate: "2026-12-12",
    scheduledStartMin: 11 * 60,
    scheduledSlot: "morning",
    durationMin: 45,
    dueDate: null,
    dueTimeMin: null,
    recurrenceRule: null,
    completedAt: null,
    canceledAt: null,
    ...overrides,
  };
}

describe("Agenda timezone projection", () => {
  it("converts a wall clock in a task timezone into the exact instant", () => {
    expect(zonedWallClockToInstant("2026-12-11", 9 * 60, "Asia/Shanghai").toISOString()).toBe(
      "2026-12-11T01:00:00.000Z",
    );
    expect(zonedWallClockToInstant("2026-12-11", 9 * 60, "UTC").toISOString()).toBe(
      "2026-12-11T09:00:00.000Z",
    );
  });

  it("keeps the wall clock across a DST boundary", () => {
    expect(zonedWallClockToInstant("2026-03-08", 9 * 60, "America/New_York").toISOString()).toBe(
      "2026-03-08T13:00:00.000Z",
    );
    expect(instantToWallClock(new Date("2026-03-08T13:00:00.000Z"), "America/New_York")).toEqual({
      date: "2026-03-08",
      startMin: 9 * 60,
    });
  });

  it("degrades to local wall clock for an unsupported zone instead of throwing", () => {
    const instant = zonedWallClockToInstant("2026-12-11", 8 * 60, "Mars/Olympus");
    expect(instant.getHours()).toBe(8);
    expect(instant.getMinutes()).toBe(0);
  });
});

describe("Agenda range projection", () => {
  it("prefers local records over server summaries and appends summary-only tasks", () => {
    const local = makeTask("tsk_local");
    const projection = resolveAgendaProjectionTasks({
      tasks: [local],
      overviewTasks: [
        makeSummary({ taskId: local.id, title: "stale summary" }),
        makeSummary({ taskId: asTaskId("tsk_summary") }),
      ],
      userTimeZone: "Asia/Shanghai",
    });
    const byId = new Map(projection.map((task) => [task.taskId, task]));
    expect(byId.get(local.id)?.title).toBe("Task tsk_local");
    expect(byId.get(local.id)?.task).toBe(local);
    expect(byId.get(asTaskId("tsk_summary"))?.task).toBeNull();
    expect(byId.get(asTaskId("tsk_summary"))?.timezone).toBe("Asia/Shanghai");
    expect(projection).toHaveLength(2);
  });

  it("keeps only the calendar day of an ISO range boundary", () => {
    expect(toAgendaBoundaryYmd("2026-12-06T00:00:00+08:00")).toBe("2026-12-06");
    expect(toAgendaBoundaryYmd("2026-12-06")).toBe("2026-12-06");
    expect(toAgendaBoundaryYmd("")).toBe("");
    expect(toAgendaBoundaryYmd("not-a-date")).toBe("");
  });
});

describe("Agenda event timing", () => {
  it("projects a timed block in the task timezone and an untimed block as all-day", () => {
    const timed = resolveAgendaEventTiming({
      ...resolveAgendaProjectionTasks({ tasks: [makeTask("tsk_t")], overviewTasks: [], userTimeZone: "UTC" })[0]!,
    });
    expect(timed?.allDay).toBe(false);
    expect((timed?.start as Date).toISOString()).toBe("2026-12-11T09:00:00.000Z");
    expect((timed?.end as Date).toISOString()).toBe("2026-12-11T09:30:00.000Z");

    const allDayTask = makeTask("tsk_a", { scheduledStartMin: null, scheduledSlot: null });
    const allDay = resolveAgendaEventTiming(
      resolveAgendaProjectionTasks({ tasks: [allDayTask], overviewTasks: [], userTimeZone: "UTC" })[0]!,
    );
    expect(allDay).toEqual({ allDay: true, start: "2026-12-11" });
  });

  it("renders a multi-day span as one inclusive all-day bar", () => {
    const spanning = makeTask("tsk_span", {
      scheduledDate: "2026-12-11",
      scheduledEndDate: "2026-12-13",
      scheduledStartMin: 600,
    });
    const timing = resolveAgendaEventTiming(
      resolveAgendaProjectionTasks({ tasks: [spanning], overviewTasks: [], userTimeZone: "UTC" })[0]!,
    );
    expect(timing).toEqual({ allDay: true, start: "2026-12-11", end: "2026-12-14" });
  });
});

describe("Agenda event inputs", () => {
  const subscription = makeSubscription();
  const meta = buildSubscriptionMetaMap([subscription]);

  function build(overrides: Partial<Parameters<typeof buildAgendaEventInputs>[0]> = {}) {
    const tasks = [makeTask("tsk_1"), makeTask("tsk_done", { completedAt: WEB_TEST_ISO })];
    return buildAgendaEventInputs({
      projectionTasks: resolveAgendaProjectionTasks({ tasks, overviewTasks: [], userTimeZone: "UTC" }),
      virtualRecurrences: [],
      externalEvents: [makeExternal()],
      subscriptionMetaById: meta,
      colorMode: "space",
      readonly: false,
      showCompleted: true,
      ...overrides,
    });
  }

  it("colors task blocks from the active mode and keeps all-day and timed blocks durationEditable", () => {
    const tasks = [
      makeTask("tsk_1"),
      makeTask("tsk_allday", { scheduledStartMin: null, scheduledSlot: null }),
      makeTask("tsk_span", { scheduledDate: "2026-12-11", scheduledEndDate: "2026-12-13" }),
    ];
    const events = buildAgendaEventInputs({
      projectionTasks: resolveAgendaProjectionTasks({ tasks, overviewTasks: [], userTimeZone: "UTC" }),
      virtualRecurrences: [],
      externalEvents: [makeExternal()],
      subscriptionMetaById: meta,
      colorMode: "space",
      readonly: false,
      showCompleted: true,
    });
    const task = events.find((event) => event.id === "task:tsk_1");
    expect(task?.color).toBeTruthy();
    expect(task?.editable).toBe(true);
    expect(task?.durationEditable).toBe(true);
    expect(task?.className).toContain("inkade-fc-task-event");
    expect(task?.className).not.toContain("border-l");

    const allDay = events.find((event) => event.id === "task:tsk_allday");
    expect(allDay?.allDay).toBe(true);
    expect(allDay?.durationEditable).toBe(true);

    const span = events.find((event) => event.id === "task:tsk_span");
    expect(span?.allDay).toBe(true);
    expect(span?.durationEditable).toBe(true);

    const byPriority = build({ colorMode: "priority" });
    expect(byPriority.find((event) => event.id === "task:tsk_1")?.color).not.toBe(task?.color);
  });

  it("hides completed tasks when the preference is off", () => {
    const events = build({ showCompleted: false });
    expect(events.some((event) => event.id === "task:tsk_done")).toBe(false);
    expect(events.some((event) => event.id === "task:tsk_1")).toBe(true);
  });

  it("renders external meetings read-only with their calendar accent", () => {
    const external = build().find((event) => event.id === "ext:evt_1");
    expect(external?.editable).toBe(false);
    expect(external?.startEditable).toBe(false);
    expect(external?.color).toBe("#2563eb");
    expect(external?.className).toBe("inkade-fc-external-event");
  });

  it("projects recurring occurrences as dashed, non-editable previews", () => {
    const source = makeTask("tsk_recurring", { recurrenceRule: "weekly" });
    const events = buildAgendaEventInputs({
      projectionTasks: resolveAgendaProjectionTasks({ tasks: [source], overviewTasks: [], userTimeZone: "UTC" }),
      virtualRecurrences: [
        {
          id: "recurrence:tsk_recurring:2026-12-18",
          kind: "task_recurrence_preview",
          sourceTaskId: source.id,
          task: source,
          occurrenceDate: "2026-12-18",
          scheduledStartMin: 9 * 60,
          durationMin: 30,
        },
      ],
      externalEvents: [],
      subscriptionMetaById: meta,
      colorMode: "space",
      readonly: false,
      showCompleted: false,
    });
    const preview = events.find((event) => event.id === "recurrence:tsk_recurring:2026-12-18");
    expect(preview?.className).toBe("inkade-fc-recurrence-preview");
    expect(preview?.editable).toBe(false);
    expect((preview?.start as Date).toISOString()).toBe("2026-12-18T09:00:00.000Z");
  });
});

describe("Agenda planning derivations", () => {
  it("marks every day of a multi-day span and each external meeting day busy", () => {
    const spanning = makeTask("tsk_span", { scheduledDate: "2026-12-11", scheduledEndDate: "2026-12-13" });
    const busy = collectAgendaBusyDates({
      projectionTasks: resolveAgendaProjectionTasks({
        tasks: [spanning],
        overviewTasks: [],
        userTimeZone: "UTC",
      }),
      externalEvents: [makeExternal()],
    });
    expect(busy.has("2026-12-11")).toBe(true);
    expect(busy.has("2026-12-13")).toBe(true);
    expect(busy.has("2026-12-14")).toBe(false);
    expect(busy.size).toBe(3);
  });

  it("computes the working-hours capacity and flags overloads", () => {
    expect(resolveAgendaCapacity({ plannedMin: 270, workHoursStart: "09:00", workHoursEnd: "18:00" })).toEqual({
      plannedMin: 270,
      capacityMin: 540,
      ratio: 0.5,
      overloaded: false,
    });
    const overloaded = resolveAgendaCapacity({
      plannedMin: 600,
      workHoursStart: "09:00",
      workHoursEnd: "18:00",
    });
    expect(overloaded.ratio).toBe(1);
    expect(overloaded.overloaded).toBe(true);
  });

  it("sums only the planned minutes of the focused day", () => {
    const tasks = [
      makeTask("tsk_a", { scheduledStartMin: 540, durationMin: 60 }),
      makeTask("tsk_b", { scheduledStartMin: 660, durationMin: 30 }),
      makeTask("tsk_other", { scheduledDate: "2026-12-12", durationMin: 120 }),
      makeTask("tsk_done", { durationMin: 60, completedAt: WEB_TEST_ISO }),
    ];
    const projection = resolveAgendaProjectionTasks({ tasks, overviewTasks: [], userTimeZone: "UTC" });
    expect(sumAgendaPlannedMinutes(projection, "2026-12-11")).toBe(90);
    expect(summarizeAgendaPlannedRange(projection)).toEqual({
      plannedCount: 3,
      totalPlannedMin: 210,
    });
  });

  it("keeps unscheduled and overdue work in the pool, and filters it by bucket", () => {
    const today = "2026-12-11";
    const unscheduled = makeTask("tsk_unscheduled", { scheduledDate: null, dueDate: null });
    const overdue = makeTask("tsk_overdue", { scheduledDate: "2026-12-01", dueDate: "2026-12-02", priority: "p1" });
    const scheduledToday = makeTask("tsk_today", { scheduledDate: today, dueDate: null });
    const done = makeTask("tsk_done", { scheduledDate: null, completedAt: WEB_TEST_ISO });
    const pool = selectAgendaBacklogTasks([unscheduled, overdue, scheduledToday, done], today);
    expect(pool.map((task) => task.id)).toEqual([unscheduled.id, overdue.id]);

    expect(filterAgendaBacklogTasks(pool, "overdue", today).map((t) => t.id)).toEqual([overdue.id]);
    expect(filterAgendaBacklogTasks(pool, "unscheduled", today).map((t) => t.id)).toEqual([unscheduled.id]);
    expect(filterAgendaBacklogTasks(pool, "all", today).map((t) => t.id)).toEqual([unscheduled.id, overdue.id]);
  });
});
