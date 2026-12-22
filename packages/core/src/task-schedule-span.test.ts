import { describe, expect, it } from "bun:test";
import { InkadeError } from "./errors.ts";
import * as coreRoot from "./index.ts";
import * as corePure from "./pure.ts";
import {
  buildClearTaskSchedulePatch,
  dedupeTaskInstances,
  normalizeTaskScheduleUpdate,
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
});
