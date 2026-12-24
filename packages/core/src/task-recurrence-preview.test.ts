import { describe, expect, test } from "bun:test";

import {
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  asWorkflowStateId,
} from "./ids.ts";
import { projectVirtualRecurrences } from "./schedule-runtime.ts";
import { MAX_VIRTUAL_RECURRENCE_INSTANCES_PER_TASK } from "./task-schedule-pure.ts";
import type { TaskRecord } from "./types/task.ts";

const TS = "2026-01-01T00:00:00.000Z";

function task(index: number, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: asTaskId(`tsk_recur_preview_${index}`),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    projectId: asProjectId("prj_recur_preview"),
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: null,
    taskKey: null,
    orderKey: `a${String(index).padStart(6, "0")}`,
    title: `Recurring ${index}`,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: asWorkflowStateId("wfs_todo"),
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
    createdAt: TS,
    updatedAt: TS,
    ...overrides,
  };
}

function dates(tasks: readonly TaskRecord[], start: string, end: string): string[] {
  return projectVirtualRecurrences(tasks, start, end).map((i) => i.occurrenceDate);
}

describe("projectVirtualRecurrences", () => {
  test("expands DAILY recurrences strictly after the anchor and inside the inclusive window", () => {
    const daily = task(1, {
      scheduledDate: "2026-03-01",
      recurrenceRule: "daily",
      scheduledStartMin: 9 * 60,
      durationMin: 30,
    });

    const projected = projectVirtualRecurrences([daily], "2026-03-01", "2026-03-05");
    expect(projected.map((i) => i.occurrenceDate)).toEqual([
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-05",
    ]);
    expect(projected[0]).toMatchObject({
      id: `recurrence:${daily.id}:2026-03-02`,
      kind: "task_recurrence_preview",
      sourceTaskId: daily.id,
      scheduledStartMin: 540,
      durationMin: 30,
    });
    expect(projected[0]?.task).toBe(daily);
  });

  test("skips the anchor day so previews never duplicate the real task block", () => {
    const daily = task(2, { scheduledDate: "2026-03-01", recurrenceRule: "daily" });
    const projected = projectVirtualRecurrences([daily], "2026-02-25", "2026-03-01");
    expect(projected).toEqual([]);
    // A window entirely before the anchor also yields nothing.
    expect(dates([daily], "2026-01-01", "2026-02-28")).toEqual([]);
  });

  test("expands WEEKLY with BYDAY on the selected weekdays only", () => {
    const weekly = task(3, {
      scheduledDate: "2026-03-02", // Monday
      recurrenceRule: "FREQ=WEEKLY;BYDAY=MO,WE",
    });
    expect(dates([weekly], "2026-03-02", "2026-03-15")).toEqual([
      "2026-03-04",
      "2026-03-09",
      "2026-03-11",
    ]);
  });

  test("honours INTERVAL for WEEKLY and DAILY rules", () => {
    const biweekly = task(4, {
      scheduledDate: "2026-03-02",
      recurrenceRule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO",
    });
    expect(dates([biweekly], "2026-03-02", "2026-04-01")).toEqual([
      "2026-03-16",
      "2026-03-30",
    ]);

    const everyThreeDays = task(5, {
      scheduledDate: "2026-03-01",
      recurrenceRule: "FREQ=DAILY;INTERVAL=3",
    });
    expect(dates([everyThreeDays], "2026-03-01", "2026-03-10")).toEqual([
      "2026-03-04",
      "2026-03-07",
      "2026-03-10",
    ]);
  });

  test("clamps MONTHLY month-end recurrences like computeNextRecurrenceDate", () => {
    const monthly = task(6, { scheduledDate: "2026-01-31", recurrenceRule: "monthly" });
    expect(dates([monthly], "2026-01-31", "2026-05-31")).toEqual([
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
    ]);

    const explicitMonthly = task(7, {
      scheduledDate: "2026-01-15",
      recurrenceRule: "FREQ=MONTHLY;BYMONTHDAY=15",
    });
    expect(dates([explicitMonthly], "2026-01-15", "2026-04-30")).toEqual([
      "2026-02-15",
      "2026-03-15",
      "2026-04-15",
    ]);
  });

  test("expands YEARLY recurrences and respects UNTIL", () => {
    const yearly = task(8, {
      scheduledDate: "2026-02-15",
      recurrenceRule: "FREQ=YEARLY",
    });
    expect(dates([yearly], "2026-02-15", "2030-12-31")).toEqual([
      "2027-02-15",
      "2028-02-15",
      "2029-02-15",
      "2030-02-15",
    ]);

    const until = task(9, {
      scheduledDate: "2026-03-01",
      recurrenceRule: "FREQ=DAILY;UNTIL=20260303T000000Z",
    });
    expect(dates([until], "2026-03-01", "2026-03-10")).toEqual(["2026-03-02", "2026-03-03"]);
  });

  test("respects COUNT relative to DTSTART (anchor counts as the first occurrence)", () => {
    const counted = task(10, {
      scheduledDate: "2026-03-01",
      recurrenceRule: "FREQ=DAILY;COUNT=4",
    });
    expect(dates([counted], "2026-03-01", "2026-03-10")).toEqual([
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
    ]);
  });

  test("skips completed, canceled, trashed, rule-less and anchor-less tasks", () => {
    const tasks = [
      task(11, { scheduledDate: "2026-03-01", recurrenceRule: "daily", completedAt: TS }),
      task(12, { scheduledDate: "2026-03-01", recurrenceRule: "daily", canceledAt: TS }),
      task(13, { scheduledDate: "2026-03-01", recurrenceRule: "daily", trashedAt: TS }),
      task(14, { scheduledDate: "2026-03-01", recurrenceRule: null }),
      task(15, { recurrenceRule: "daily" }),
    ];
    expect(projectVirtualRecurrences(tasks, "2026-03-01", "2026-03-10")).toEqual([]);
  });

  test("falls back to dueDate as the anchor when the task is only due-dated", () => {
    const dueAnchored = task(16, {
      dueDate: "2026-03-05",
      recurrenceRule: "weekly",
      durationMin: 45,
    });
    const projected = projectVirtualRecurrences([dueAnchored], "2026-03-01", "2026-03-26");
    expect(projected.map((i) => i.occurrenceDate)).toEqual([
      "2026-03-12",
      "2026-03-19",
      "2026-03-26",
    ]);
    expect(projected[0]?.durationMin).toBe(45);
  });

  test("caps unbounded per-task expansion and honours a tighter maxPerTask", () => {
    const daily = task(17, { scheduledDate: "2026-01-01", recurrenceRule: "daily" });
    const capped = projectVirtualRecurrences([daily], "2026-01-01", "2031-01-01");
    expect(capped).toHaveLength(MAX_VIRTUAL_RECURRENCE_INSTANCES_PER_TASK);
    expect(capped[0]?.occurrenceDate).toBe("2026-01-02");

    const tighter = projectVirtualRecurrences([daily], "2026-01-01", "2031-01-01", {
      maxPerTask: 3,
    });
    expect(tighter.map((i) => i.occurrenceDate)).toEqual([
      "2026-01-02",
      "2026-01-03",
      "2026-01-04",
    ]);
    expect(projectVirtualRecurrences([daily], "2026-01-01", "2031-01-01", { maxPerTask: 0 }))
      .toEqual([]);
  });

  test("sorts across tasks by occurrence date, start minute and id, and ignores invalid windows", () => {
    const first = task(18, {
      scheduledDate: "2026-03-01",
      recurrenceRule: "weekly",
      scheduledStartMin: 15 * 60,
    });
    const second = task(19, {
      scheduledDate: "2026-02-28",
      recurrenceRule: "weekly",
      scheduledStartMin: 9 * 60,
    });
    const projected = projectVirtualRecurrences([first, second], "2026-03-01", "2026-03-08");
    expect(projected.map((i) => `${i.sourceTaskId}:${i.occurrenceDate}`)).toEqual([
      `${second.id}:2026-03-07`,
      `${first.id}:2026-03-08`,
    ]);

    expect(projectVirtualRecurrences([first], "2026-03-08", "2026-03-01")).toEqual([]);
    expect(projectVirtualRecurrences([first], "not-a-date", "2026-03-01")).toEqual([]);
    expect(projectVirtualRecurrences([first], "2026-03-01T00:00:00Z", "2026-03-08")).toHaveLength(
      1,
    );
  });

  test("tolerates malformed recurrence rule strings without throwing", () => {
    const broken = task(20, {
      scheduledDate: "2026-03-01",
      recurrenceRule: "EVERY OTHER BLUE MOON",
    });
    expect(projectVirtualRecurrences([broken], "2026-03-01", "2026-03-31")).toEqual([]);
  });
});
