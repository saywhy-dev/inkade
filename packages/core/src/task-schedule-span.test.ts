import { describe, expect, it } from "bun:test";
import { InkadeError } from "./errors.ts";
import * as coreRoot from "./index.ts";
import * as corePure from "./pure.ts";
import {
  buildClearTaskSchedulePatch,
  buildScheduleTaskForTodayPatch,
  dedupeTaskInstances,
  normalizeTaskScheduleUpdate,
  projectYesterdayRolloverTasks,
  resolveSafeTaskSourceExcerpt,
  resolveTaskInstanceKey,
} from "./task-schedule-span.ts";

describe("task-schedule-span K05 single-source contracts", () => {
  it("dual-exports all K05 helpers from both @inkade/core and @inkade/core/pure", () => {
    for (const name of [
      "buildClearTaskSchedulePatch",
      "normalizeTaskScheduleUpdate",
      "resolveTaskInstanceKey",
      "dedupeTaskInstances",
      "resolveSafeTaskSourceExcerpt",
      "isTaskScheduleSpanValid",
      "resolveTaskScheduleSpan",
    ] as const) {
      expect(typeof corePure[name]).toBe("function");
      expect(coreRoot[name]).toBe(corePure[name]);
    }
  });

  it("clears scheduled span fields without touching dueDate or dueTimeMin", () => {
    const clearPatch = buildClearTaskSchedulePatch();
    expect(clearPatch).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
    expect("dueDate" in clearPatch).toBe(false);
    expect("dueTimeMin" in clearPatch).toBe(false);

    const existing = {
      scheduledDate: "2026-12-23",
      scheduledEndDate: "2026-12-26",
      scheduledSlot: "morning" as const,
      scheduledStartMin: 540,
      durationMin: 60,
      dueDate: "2026-12-31",
      dueTimeMin: 1080,
    };
    const normalized = normalizeTaskScheduleUpdate(existing, {
      scheduledDate: null,
      scheduledEndDate: "2026-12-28",
      scheduledSlot: "afternoon",
      scheduledStartMin: 840,
      durationMin: 90,
    });
    expect(normalized).toEqual(clearPatch);
    expect({ ...existing, ...normalized }).toMatchObject({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: "2026-12-31",
      dueTimeMin: 1080,
    });
  });

  it("validates multi-day scheduled spans and rejects inverted ranges", () => {
    expect(
      normalizeTaskScheduleUpdate(
        { scheduledDate: "2026-12-20", scheduledEndDate: null },
        { scheduledDate: "2026-12-22", scheduledEndDate: "2026-12-25" },
      ),
    ).toEqual({
      scheduledDate: "2026-12-22",
      scheduledEndDate: "2026-12-25",
    });

    expect(
      normalizeTaskScheduleUpdate(
        { scheduledDate: null, scheduledEndDate: null },
        { scheduledEndDate: "2026-12-25" },
      ),
    ).toEqual({
      scheduledEndDate: null,
    });

    expect(
      normalizeTaskScheduleUpdate(
        { scheduledDate: "2026-12-20", scheduledEndDate: "2026-12-22" },
        { scheduledSlot: "evening" },
      ),
    ).toEqual({
      scheduledSlot: "evening",
    });

    expect(() =>
      normalizeTaskScheduleUpdate(
        { scheduledDate: "2026-12-20", scheduledEndDate: "2026-12-22" },
        { scheduledDate: "2026-12-25" },
      ),
    ).toThrow(InkadeError);
  });

  it("deduplicates recurring and carry-over task instances by (taskId, instanceDate)", () => {
    expect(resolveTaskInstanceKey("tsk_1", "2026-12-23")).toBe("tsk_1::2026-12-23");
    expect(resolveTaskInstanceKey(" tsk_1 ", "2026-12-23T09:00:00.000Z")).toBe("tsk_1::2026-12-23");
    expect(resolveTaskInstanceKey("tsk_1", null)).toBe("tsk_1::unscheduled");

    const rows = [
      { taskId: "tsk_1", date: "2026-12-23", source: "virtual" as const },
      { taskId: "tsk_1", date: "2026-12-24", source: "virtual" as const },
      { taskId: "tsk_1", date: "2026-12-23T12:00:00.000Z", source: "real" as const },
      { taskId: "tsk_2", date: "2026-12-23", source: "carryover" as const },
      { taskId: "tsk_2", date: "2026-12-23", source: "real" as const },
    ];
    const deduped = dedupeTaskInstances(
      rows,
      (item) => ({ taskId: item.taskId, instanceDate: item.date }),
      { prefer: (candidate, existing) => candidate.source === "real" && existing.source !== "real" },
    );
    expect(deduped).toEqual([
      { taskId: "tsk_1", date: "2026-12-23T12:00:00.000Z", source: "real" },
      { taskId: "tsk_1", date: "2026-12-24", source: "virtual" },
      { taskId: "tsk_2", date: "2026-12-23", source: "real" },
    ]);
  });

  it("redacts private source excerpts across spaces or wider scopes unless explicitly permitted", () => {
    expect(
      resolveSafeTaskSourceExcerpt({
        sourceSpaceId: "spc_private",
        targetSpaceId: "spc_private",
        excerpt: "Quarterly budget figure",
        sourceRef: "inkade://doc/doc_1",
      }),
    ).toEqual({
      allowed: true,
      excerpt: "Quarterly budget figure",
      sourceRef: "inkade://doc/doc_1",
      reason: "same_space",
    });

    expect(
      resolveSafeTaskSourceExcerpt({
        sourceSpaceId: "spc_private",
        targetSpaceId: "spc_shared",
        excerpt: "Secret quote",
        sourceRef: "inkade://doc/doc_1",
      }),
    ).toEqual({
      allowed: false,
      excerpt: null,
      sourceRef: "inkade://doc/doc_1",
      reason: "cross_space_redacted",
    });

    expect(
      resolveSafeTaskSourceExcerpt({
        sourceSpaceId: "spc_private",
        targetSpaceId: "spc_private",
        excerpt: "Restricted note",
        sourceRef: "inkade://doc/doc_1",
        targetHasBroaderAccess: true,
      }),
    ).toEqual({
      allowed: false,
      excerpt: null,
      sourceRef: "inkade://doc/doc_1",
      reason: "broader_target_redacted",
    });

    expect(
      resolveSafeTaskSourceExcerpt({
        sourceSpaceId: null,
        targetSpaceId: "spc_shared",
        excerpt: "Unknown origin quote",
        sourceRef: "inkade://doc/doc_2",
      }),
    ).toEqual({
      allowed: false,
      excerpt: null,
      sourceRef: "inkade://doc/doc_2",
      reason: "cross_space_redacted",
    });

    expect(
      resolveSafeTaskSourceExcerpt({
        sourceSpaceId: "spc_private",
        targetSpaceId: "spc_shared",
        excerpt: "Approved quote",
        sourceRef: "inkade://doc/doc_1",
        allowCrossSpaceExcerpt: true,
      }),
    ).toEqual({
      allowed: true,
      excerpt: "Approved quote",
      sourceRef: "inkade://doc/doc_1",
      reason: "explicit_allow",
    });

    expect(
      resolveSafeTaskSourceExcerpt({
        sourceSpaceId: "spc_private",
        targetSpaceId: "spc_shared",
        excerpt: "   ",
        sourceRef: "inkade://doc/doc_1",
      }),
    ).toEqual({
      allowed: true,
      excerpt: null,
      sourceRef: "inkade://doc/doc_1",
      reason: "empty_excerpt",
    });
  });

  it("exports projectYesterdayRolloverTasks and buildScheduleTaskForTodayPatch from @inkade/core root", () => {
    expect(coreRoot.projectYesterdayRolloverTasks).toBe(projectYesterdayRolloverTasks);
    expect(coreRoot.buildScheduleTaskForTodayPatch).toBe(buildScheduleTaskForTodayPatch);
  });

  it("projects yesterday and overdue unfinished tasks across midnight without mutating inputs", () => {
    const yesterdayTask = {
      id: "tsk_yesterday",
      scheduledDate: "2026-12-22",
      dueDate: "2026-12-25",
      dueTimeMin: 1020,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
    };
    const overdueTask = {
      id: "tsk_overdue",
      scheduledDate: "2026-12-19",
      dueDate: "2026-12-20",
      dueTimeMin: 540,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
    };
    const completedTask = {
      id: "tsk_done",
      scheduledDate: "2026-12-22",
      dueDate: null,
      dueTimeMin: null,
      completedAt: "2026-12-22T18:00:00.000Z",
      canceledAt: null,
      trashedAt: null,
    };
    const trashedTask = {
      id: "tsk_trashed",
      scheduledDate: "2026-12-22",
      dueDate: null,
      dueTimeMin: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: "2026-12-22T19:00:00.000Z",
    };
    const futureTask = {
      id: "tsk_future",
      scheduledDate: "2026-12-24",
      dueDate: null,
      dueTimeMin: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
    };

    const resultDay1 = projectYesterdayRolloverTasks({
      activeDate: "2026-12-23",
      candidates: [overdueTask, completedTask, trashedTask, futureTask, yesterdayTask],
    });
    expect(resultDay1.map((item) => [item.task.id, item.origin, item.sourceDate])).toEqual([
      ["tsk_yesterday", "yesterday", "2026-12-22"],
      ["tsk_overdue", "overdue", "2026-12-19"],
    ]);
    expect(resultDay1[0]?.originalDueDate).toBe("2026-12-25");
    expect(resultDay1[0]?.originalDueTimeMin).toBe(1020);
    expect(resultDay1[0]?.originalScheduledDate).toBe("2026-12-22");
    expect(yesterdayTask.scheduledDate).toBe("2026-12-22");
    expect(yesterdayTask.dueDate).toBe("2026-12-25");

    // Midnight rollover shifts origin labels without touching TZ or mutating tasks
    const resultDay2 = projectYesterdayRolloverTasks({
      activeDate: "2026-12-24",
      candidates: [overdueTask, yesterdayTask],
    });
    expect(resultDay2.map((item) => [item.task.id, item.origin, item.sourceDate])).toEqual([
      ["tsk_yesterday", "overdue", "2026-12-22"],
      ["tsk_overdue", "overdue", "2026-12-19"],
    ]);

    // Reopening a completed yesterday task re-enters the projection automatically
    const reopened = { ...completedTask, completedAt: null };
    const resultReopened = projectYesterdayRolloverTasks({
      activeDate: "2026-12-23",
      candidates: [reopened],
    });
    expect(resultReopened.map((item) => item.task.id)).toEqual(["tsk_done"]);
  });

  it("deduplicates recurring instances and offline merged copies without duplicating tasks already on activeDate", () => {
    const recurringYesterday = {
      id: "tsk_rec",
      instanceDate: "2026-12-22",
      scheduledDate: "2026-12-22",
      dueDate: null,
      dueTimeMin: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      source: "virtual" as const,
    };
    const recurringYesterdayReal = {
      ...recurringYesterday,
      source: "real" as const,
    };
    const recurringToday = {
      id: "tsk_rec",
      instanceDate: "2026-12-23",
      scheduledDate: "2026-12-23",
      dueDate: null,
      dueTimeMin: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      source: "real" as const,
    };
    const mergedOld = {
      id: "tsk_merged",
      scheduledDate: "2026-12-22",
      dueDate: "2026-12-22",
      dueTimeMin: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      source: "virtual" as const,
    };
    const mergedMovedToday = {
      ...mergedOld,
      scheduledDate: "2026-12-23",
      source: "real" as const,
    };

    const result = projectYesterdayRolloverTasks({
      activeDate: "2026-12-23",
      candidates: [recurringYesterday, recurringYesterdayReal, mergedOld, mergedMovedToday],
      todayScheduledTasks: [recurringToday],
      prefer: (candidate, existing) => candidate.source === "real" && existing.source !== "real",
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.instanceKey).toBe("tsk_rec::2026-12-22");
    expect(result[0]?.task.source).toBe("real");
    expect(result[0]?.origin).toBe("yesterday");
  });

  it("buildScheduleTaskForTodayPatch updates scheduledDate only, clears inverted end date, and keeps dueDate/dueTimeMin untouched", () => {
    const invertedSpan = {
      scheduledDate: "2026-12-20",
      scheduledEndDate: "2026-12-22",
      scheduledSlot: "morning" as const,
      scheduledStartMin: 540,
      durationMin: 45,
      dueDate: "2026-12-30",
      dueTimeMin: 1080,
    };
    const patchInverted = buildScheduleTaskForTodayPatch(invertedSpan, "2026-12-23");
    expect(patchInverted).toEqual({
      scheduledDate: "2026-12-23",
      scheduledEndDate: null,
    });
    expect("dueDate" in patchInverted).toBe(false);
    expect("dueTimeMin" in patchInverted).toBe(false);

    const activeSpan = {
      scheduledDate: "2026-12-21",
      scheduledEndDate: "2026-12-26",
      dueDate: "2026-12-28",
      dueTimeMin: 900,
    };
    const patchActive = buildScheduleTaskForTodayPatch(activeSpan, "2026-12-23");
    expect(patchActive).toEqual({
      scheduledDate: "2026-12-23",
    });
    expect("dueDate" in patchActive).toBe(false);
    expect("dueTimeMin" in patchActive).toBe(false);
  });

  it("excludes multi-day tasks spanning or ending on activeDate while retaining spans ended before activeDate", () => {
    const spanningToday = {
      id: "tsk_span_across",
      scheduledDate: "2026-12-20",
      scheduledEndDate: "2026-12-26",
      dueDate: null,
      dueTimeMin: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
    };
    const endingToday = {
      id: "tsk_span_end_today",
      scheduledDate: "2026-12-21",
      scheduledEndDate: "2026-12-23",
      dueDate: null,
      dueTimeMin: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
    };
    const endedYesterday = {
      id: "tsk_span_ended_yest",
      scheduledDate: "2026-12-20",
      scheduledEndDate: "2026-12-22",
      dueDate: null,
      dueTimeMin: null,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
    };

    const result = projectYesterdayRolloverTasks({
      activeDate: "2026-12-23",
      candidates: [spanningToday, endingToday, endedYesterday],
    });
    expect(result.map((item) => item.task.id)).toEqual(["tsk_span_ended_yest"]);
  });
});
