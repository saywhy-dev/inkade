import { describe, expect, it } from "bun:test";
import {
  analyzeTaskTiming,
  classifyTaskBucket,
  computeNextRecurrenceDate,
  parseQuickTaskSyntax,
  resolveEffectiveScheduledDate,
} from "./tasks.ts";
import { outlineSnapshotSchema } from "./json.ts";
import { parseJsonWithSchema } from "./json.ts";

describe("Enterprise Todo Core Helpers (Phase 31)", () => {
  const refFriday = new Date(2026, 10, 27); // 2026-11-27 (Friday)

  it("parses mixed EN/ZH quick syntax for priority, date, slot, duration, and recurrence", () => {
    const parsed = parseQuickTaskSyntax("Submit Q4 architecture RFC !1 明天 下午 1.5h weekly", refFriday);
    expect(parsed).toEqual({
      title: "Submit Q4 architecture RFC",
      priority: "p1",
      scheduledDate: "2026-11-28",
      scheduledSlot: "afternoon",
      durationMin: 90,
      recurrenceRule: "weekly",
    });
  });

  it("parses explicit Anytime pool and next-Monday syntax", () => {
    const anytimeTask = parseQuickTaskSyntax("Research WebGPU backends p3 anytime 45分钟", refFriday);
    expect(anytimeTask).toEqual({
      title: "Research WebGPU backends",
      priority: "p3",
      scheduledDate: null,
      durationMin: 45,
    });

    const nextMonTask = parseQuickTaskSyntax("Sync with team 下周一 上午 30m 每天", refFriday);
    expect(nextMonTask).toEqual({
      title: "Sync with team",
      scheduledDate: "2026-11-30",
      scheduledSlot: "morning",
      durationMin: 30,
      recurrenceRule: "daily",
    });

    const prefixedTask = parseQuickTaskSyntax("Ship release !p1 @tomorrow ~30m weekdays", refFriday);
    expect(prefixedTask).toEqual({
      title: "Ship release",
      priority: "p1",
      scheduledDate: "2026-11-28",
      durationMin: 30,
      recurrenceRule: "weekdays",
    });
  });

  it("handles recurrence edge cases (weekends, leap year, month-end clamping)", () => {
    expect(computeNextRecurrenceDate("2026-11-27", "weekdays")).toBe("2026-11-30"); // Fri -> Mon
    expect(computeNextRecurrenceDate("2026-11-28", "weekdays")).toBe("2026-11-30"); // Sat -> Mon
    expect(computeNextRecurrenceDate("2024-01-31", "monthly")).toBe("2024-02-29"); // Leap Feb
    expect(computeNextRecurrenceDate("2026-01-31", "monthly")).toBe("2026-02-28"); // Non-leap Feb
    expect(computeNextRecurrenceDate("2026-11-25", "daily")).toBe("2026-11-26");
    expect(computeNextRecurrenceDate("2026-11-25", "weekly")).toBe("2026-12-02");
  });

  it("resolves Anytime vs scheduled dates and classifies buckets cleanly", () => {
    expect(resolveEffectiveScheduledDate({ scheduledDate: null }, "2026-11-25")).toBeNull();
    expect(resolveEffectiveScheduledDate({ scheduledDate: "2026-11-28" }, "2026-11-25")).toBe("2026-11-28");
    expect(resolveEffectiveScheduledDate({}, "2026-11-25")).toBe("2026-11-25");

    expect(classifyTaskBucket({ checked: true, scheduledDate: "2026-11-25" }, "2026-11-25")).toBe("completed");
    expect(classifyTaskBucket({ checked: false, scheduledDate: null }, "2026-11-25")).toBe("anytime");
    expect(classifyTaskBucket({ checked: false, scheduledDate: "2026-11-24" }, "2026-11-25")).toBe("overdue");
    expect(classifyTaskBucket({ checked: false, scheduledDate: "2026-11-25" }, "2026-11-25")).toBe("today");
    expect(classifyTaskBucket({ checked: false, scheduledDate: "2026-11-26" }, "2026-11-25")).toBe("tomorrow");
    expect(classifyTaskBucket({ checked: false, scheduledDate: "2026-11-30" }, "2026-11-25")).toBe("week");
    expect(classifyTaskBucket({ checked: false, scheduledDate: "2026-12-10" }, "2026-11-25")).toBe("upcoming");
  });

  it("preserves scheduledStartMin and custom RRULE strings in outlineSnapshotSchema", () => {
    const raw = JSON.stringify([
      {
        id: "nod_sched_1",
        documentId: "doc_daily_1",
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "- [ ] Standup",
        contentText: "Standup",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        scheduledDate: "2026-11-27",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 30,
        recurrenceRule: "FREQ=WEEKLY;BYDAY=MO,WE",
        createdAt: "2026-11-27T00:00:00.000Z",
        updatedAt: "2026-11-27T00:00:00.000Z",
        deletedAt: null,
      },
    ]);
    const parsed = parseJsonWithSchema(raw, outlineSnapshotSchema, []);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.scheduledStartMin).toBe(540);
    expect(parsed[0]?.recurrenceRule).toBe("FREQ=WEEKLY;BYDAY=MO,WE");

    const invalid = parseJsonWithSchema(
      JSON.stringify([
        {
          id: "nod_bad",
          documentId: "doc_daily_1",
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "- [ ] Bad",
          contentText: "Bad",
          checked: false,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          recurrenceRule: "NOT_AN_RRULE",
          createdAt: "2026-11-27T00:00:00.000Z",
          updatedAt: "2026-11-27T00:00:00.000Z",
          deletedAt: null,
        },
      ]),
      outlineSnapshotSchema,
      null,
    );
    expect(invalid).toBeNull();
  });

  it("preserves rejected or out-of-range quick syntax tokens in task title instead of silently deleting them", () => {
    const ref = new Date(2026, 10, 27);
    const badDate = parseQuickTaskSyntax("Fix milestone @due:not-a-date @2026-02-31", ref);
    expect(badDate.dueDate).toBeUndefined();
    expect(badDate.scheduledDate).toBeUndefined();
    expect(badDate.title).toContain("@due:not-a-date");
    expect(badDate.title).toContain("@2026-02-31");

    const badDuration = parseQuickTaskSyntax("Read spec 0h 9999m FREQ=BOGUS", ref);
    expect(badDuration.durationMin).toBeUndefined();
    expect(badDuration.recurrenceRule).toBeUndefined();
    expect(badDuration.title).toContain("0h");
    expect(badDuration.title).toContain("9999m");
    expect(badDuration.title).toContain("FREQ=BOGUS");
  });

  it("parses chrono-node NLP date/time phrases, analyzes all 4 timing quadrants, and enforces 7/8 day bucket boundaries", () => {
    const ref = new Date(2026, 10, 27, 9, 0, 0); // 2026-11-27 (Friday)

    const zhNlp = parseQuickTaskSyntax("评审系统架构 后天下午3点", ref);
    expect(zhNlp.scheduledDate).toBe("2026-11-29");
    expect(zhNlp.scheduledStartMin).toBe(15 * 60);
    expect(zhNlp.scheduledSlot).toBe("afternoon");
    expect(zhNlp.title).toBe("评审系统架构");

    const enNlp = parseQuickTaskSyntax("Publish release notes Dec 4 at 3pm", ref);
    expect(enNlp.scheduledDate).toBe("2026-12-04");
    expect(enNlp.scheduledStartMin).toBe(15 * 60);
    expect(enNlp.title).toBe("Publish release notes");

    // 7-day vs 8-day bucket boundary relative to todayIso = 2026-11-25
    expect(classifyTaskBucket({ checked: false, scheduledDate: "2026-11-26" }, "2026-11-25")).toBe(
      "tomorrow",
    );
    expect(classifyTaskBucket({ checked: false, scheduledDate: "2026-12-02" }, "2026-11-25")).toBe(
      "week",
    );
    expect(classifyTaskBucket({ checked: false, scheduledDate: "2026-12-03" }, "2026-11-25")).toBe(
      "upcoming",
    );

    // analyzeTaskTiming covers all 4 quadrants and forces deadlineStatus="none" when completed
    expect(
      analyzeTaskTiming(
        { checked: false, scheduledDate: "2026-11-25", dueDate: "2026-11-24" },
        "2026-11-25",
      ),
    ).toEqual({
      bucket: "today",
      deadlineStatus: "overdue",
      daysUntilDue: -1,
      quadrant: "scheduled_and_due",
    });

    expect(
      analyzeTaskTiming({ checked: false, scheduledDate: "2026-11-26" }, "2026-11-25"),
    ).toEqual({
      bucket: "tomorrow",
      deadlineStatus: "none",
      daysUntilDue: null,
      quadrant: "scheduled_only",
    });

    expect(
      analyzeTaskTiming({ checked: false, dueDate: "2026-11-28" }, "2026-11-25"),
    ).toEqual({
      bucket: "week",
      deadlineStatus: "due_soon",
      daysUntilDue: 3,
      quadrant: "due_only",
    });

    expect(
      analyzeTaskTiming({ checked: false }, "2026-11-25"),
    ).toEqual({
      bucket: "anytime",
      deadlineStatus: "none",
      daysUntilDue: null,
      quadrant: "unscheduled",
    });

    expect(
      analyzeTaskTiming(
        { checked: true, scheduledDate: "2026-11-25", dueDate: "2026-11-20" },
        "2026-11-25",
      ),
    ).toMatchObject({
      bucket: "completed",
      deadlineStatus: "none",
      daysUntilDue: -5,
      quadrant: "scheduled_and_due",
    });

    // computeNextRecurrenceDate falls back safely on invalid base date and supports RFC 5545 RRULE
    expect(computeNextRecurrenceDate("2026-11-27", "FREQ=WEEKLY;BYDAY=MO,WE")).toBe("2026-11-30");
    expect(computeNextRecurrenceDate("invalid-date", "daily")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
