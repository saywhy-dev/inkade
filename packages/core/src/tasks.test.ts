import { describe, expect, it } from "bun:test";
import {
  computeNextRecurrenceDate,
  parseQuickTaskSyntax,
  resolveTaskCreateIntent,
  type QuickTaskSyntaxTokenKind,
} from "./schedule-runtime.ts";
import {
  analyzeTaskTiming,
  classifyTaskBucket,
  resolveEffectiveScheduledDate,
} from "./task-timing-pure.ts";
import { asSpaceId } from "./ids.ts";
import { createTaskInputSchema } from "./types/task.ts";

describe("Enterprise Task Core Helpers (V2 First-Class Task)", () => {
  const refFriday = new Date(2026, 10, 27); // 2026-11-27 (Friday)

  it("parses mixed EN/ZH quick syntax for priority, date, slot, duration, recurrence, dueTimeMin, and tags", () => {
    const parsed = parseQuickTaskSyntax("Submit Q4 architecture RFC !1 明天 下午 1.5h weekly", refFriday);
    expect(parsed).toMatchObject({
      title: "Submit Q4 architecture RFC",
      priority: "p1",
      scheduledDate: "2026-11-28",
      scheduledSlot: "afternoon",
      durationMin: 90,
      recurrenceRule: "weekly",
    });
    expect(parsed.tokens.map((token) => token.kind)).toEqual([
      "priority",
      "scheduledDate",
      "scheduledSlot",
      "durationMin",
      "recurrenceRule",
    ]);

    const full = parseQuickTaskSyntax(
      "Launch v2 kernel #release #kernel/v2 @2026-12-01 09:30 due:2026-12-05T18:00 !p2 45m",
      refFriday,
    );
    expect(full).toMatchObject({
      title: "Launch v2 kernel",
      priority: "p2",
      scheduledDate: "2026-12-01",
      scheduledStartMin: 9 * 60 + 30,
      scheduledSlot: "morning",
      durationMin: 45,
      dueDate: "2026-12-05",
      dueTimeMin: 18 * 60,
      tags: ["release", "kernel/v2"],
    });
  });

  it("emits one stable, source-anchored token per supported syntax kind and strips them from the clean title", () => {
    const raw = "Review spec !p1 #规划 明天 下午 15:00 45m due:2026-12-05T18:00 weekly";
    const parsed = parseQuickTaskSyntax(raw, { referenceDate: refFriday });
    const kinds: readonly QuickTaskSyntaxTokenKind[] = [
      "priority",
      "tag",
      "scheduledDate",
      "scheduledSlot",
      "scheduledStartMin",
      "durationMin",
      "dueDate",
      "dueTimeMin",
      "recurrenceRule",
    ];
    expect(parsed.tokens.map((token) => token.kind).sort()).toEqual([...kinds].sort());
    expect(new Set(parsed.tokens.map((token) => token.id)).size).toBe(parsed.tokens.length);
    for (const token of parsed.tokens) {
      expect(raw.slice(token.start, token.end)).toBe(token.raw);
      expect(token.id).toBe(`${token.kind}:${token.start}:${token.end}`);
    }
    expect(parsed.title).toBe("Review spec");
    expect(parsed).toMatchObject({
      priority: "p1",
      tags: ["规划"],
      scheduledDate: "2026-11-28",
      scheduledSlot: "afternoon",
      scheduledStartMin: 15 * 60,
      durationMin: 45,
      dueDate: "2026-12-05",
      dueTimeMin: 18 * 60,
      recurrenceRule: "weekly",
    });
    expect(parsed.activeTokens).toHaveLength(parsed.tokens.length);
    expect(parsed.dismissedTokens).toHaveLength(0);
  });

  it("round-trips dismissed tokens back into literal title text (Todoist-style dismissal)", () => {
    const raw = "阅读 1984 明天开会讨论";
    const parsed = parseQuickTaskSyntax(raw, refFriday);
    const dateToken = parsed.tokens.find((token) => token.kind === "scheduledDate");
    expect(dateToken?.raw).toBe("明天");

    const dismissed = parseQuickTaskSyntax(raw, {
      referenceDate: refFriday,
      dismissedTokenIds: [dateToken!.id],
    });
    expect(dismissed.title).toBe("阅读 1984 明天开会讨论");
    expect(dismissed.scheduledDate).toBeUndefined();
    expect(dismissed.dismissedTokens.map((token) => token.id)).toEqual([dateToken!.id]);
    expect(dismissed.activeTokens).toHaveLength(0);

    const priority = parseQuickTaskSyntax("Ship release !p1 明天", refFriday);
    const priorityDismissed = parseQuickTaskSyntax("Ship release !p1 明天", {
      referenceDate: refFriday,
      dismissedTokenIds: [priority.tokens.find((token) => token.kind === "priority")!.id],
    });
    expect(priorityDismissed.title).toBe("Ship release !p1");
    expect(priorityDismissed.priority).toBeUndefined();
    expect(priorityDismissed.scheduledDate).toBe("2026-11-28");

    const range = parseQuickTaskSyntax("Plan sprint 14:00-15:30", refFriday);
    const rangeDismissed = parseQuickTaskSyntax("Plan sprint 14:00-15:30", {
      referenceDate: refFriday,
      dismissedTokenIds: [range.tokens.find((token) => token.kind === "durationMin")!.id],
    });
    expect(rangeDismissed.title).toBe("Plan sprint 14:00-15:30");
    expect(rangeDismissed.scheduledStartMin).toBeUndefined();
    expect(rangeDismissed.durationMin).toBeUndefined();
    expect(rangeDismissed.scheduledDate).toBeUndefined();

    const due = parseQuickTaskSyntax("Ship release due:2026-12-05T18:00", refFriday);
    const dueDismissed = parseQuickTaskSyntax("Ship release due:2026-12-05T18:00", {
      referenceDate: refFriday,
      dismissedTokenIds: [due.tokens.find((token) => token.kind === "dueDate")!.id],
    });
    expect(dueDismissed.title).toBe("Ship release due:2026-12-05T18:00");
    expect(dueDismissed.dueDate).toBeUndefined();
    expect(dueDismissed.dueTimeMin).toBeUndefined();
  });

  it("parses explicit Anytime pool and next-Monday syntax", () => {
    const anytimeTask = parseQuickTaskSyntax("Research WebGPU backends p3 anytime 45分钟", refFriday);
    expect(anytimeTask).toMatchObject({
      title: "Research WebGPU backends",
      priority: "p3",
      scheduledDate: null,
      durationMin: 45,
    });
    expect(anytimeTask.tokens.find((token) => token.kind === "scheduledDate")?.value).toBeNull();

    const nextMonTask = parseQuickTaskSyntax("Sync with team 下周一 上午 30m 每天", refFriday);
    expect(nextMonTask).toMatchObject({
      title: "Sync with team",
      scheduledDate: "2026-11-30",
      scheduledSlot: "morning",
      durationMin: 30,
      recurrenceRule: "daily",
    });

    const prefixedTask = parseQuickTaskSyntax("Ship release !p1 @tomorrow ~30m weekdays", refFriday);
    expect(prefixedTask).toMatchObject({
      title: "Ship release",
      priority: "p1",
      scheduledDate: "2026-11-28",
      durationMin: 30,
      recurrenceRule: "weekdays",
    });
  });

  it("merges context defaults, quick syntax, and explicit overrides in strict precedence with tag union", () => {
    const raw = "评审产品方案 !p1 #规划 45m 明天 15:00";

    const parsedOnly = resolveTaskCreateIntent({ rawText: raw, referenceDate: "2026-11-27" });
    expect(parsedOnly.title).toBe("评审产品方案");
    expect(parsedOnly.fields).toMatchObject({
      scheduledDate: "2026-11-28",
      scheduledSlot: "afternoon",
      scheduledStartMin: 900,
      durationMin: 45,
      priority: "p1",
      dueDate: null,
      dueTimeMin: null,
      recurrenceRule: null,
      tags: ["规划"],
    });

    const withContext = resolveTaskCreateIntent({
      rawText: "评审产品方案 45m",
      referenceDate: "2026-11-27",
      contextDefaults: {
        spaceId: asSpaceId("spc_daily"),
        scheduledDate: "2026-11-27",
        priority: "p3",
        tags: ["ops", "规划"],
      },
    });
    expect(withContext.fields).toMatchObject({
      scheduledDate: "2026-11-27",
      durationMin: 45,
      priority: "p3",
      tags: ["ops", "规划"],
    });

    const withOverrides = resolveTaskCreateIntent({
      rawText: raw,
      referenceDate: "2026-11-27",
      contextDefaults: { scheduledDate: "2026-11-27", tags: ["ops"], priority: "p3" },
      explicitOverrides: {
        scheduledDate: "2026-12-01",
        priority: "p4",
        tags: ["OPS", "extra"],
      },
    });
    expect(withOverrides.fields).toEqual({
      scheduledDate: "2026-12-01",
      scheduledSlot: "afternoon",
      scheduledStartMin: 900,
      durationMin: 45,
      dueDate: null,
      dueTimeMin: null,
      priority: "p4",
      recurrenceRule: null,
      tags: ["ops", "规划", "extra"],
    });
  });

  it("forwards dismissed tokens through resolveTaskCreateIntent and keeps pure-syntax titles literal", () => {
    const raw = "阅读 1984 明天开会讨论";
    const base = resolveTaskCreateIntent({ rawText: raw, referenceDate: "2026-11-27" });
    const dateToken = base.tokens.find((token) => token.kind === "scheduledDate")!;
    const dismissed = resolveTaskCreateIntent({
      rawText: raw,
      referenceDate: "2026-11-27",
      dismissedTokenIds: [dateToken.id],
    });
    expect(dismissed.title).toBe(raw);
    expect(dismissed.fields.scheduledDate).toBeNull();
    expect(dismissed.dismissedTokens.map((token) => token.id)).toEqual([dateToken.id]);

    const pureSyntax = resolveTaskCreateIntent({ rawText: "!p1 明天", referenceDate: "2026-11-27" });
    expect(pureSyntax.title).toBe("!p1 明天");
    expect(pureSyntax.fields.priority).toBe("p1");
    expect(pureSyntax.fields.scheduledDate).toBe("2026-11-28");
  });

  it("accepts a positional reference Date (repo-layer callers) and an options object", () => {
    expect(parseQuickTaskSyntax("Sync 明天", refFriday).scheduledDate).toBe("2026-11-28");
    expect(
      parseQuickTaskSyntax("Sync 明天", { referenceDate: refFriday }).scheduledDate,
    ).toBe("2026-11-28");
    expect(parseQuickTaskSyntax("Sync 明天").tokens).toHaveLength(1);
  });

  it("handles recurrence edge cases (weekends, leap year, month-end clamping)", () => {
    expect(computeNextRecurrenceDate("2026-11-27", "weekdays")).toBe("2026-11-30"); // Fri -> Mon
    expect(computeNextRecurrenceDate("2026-11-28", "weekdays")).toBe("2026-11-30"); // Sat -> Mon
    expect(computeNextRecurrenceDate("2024-01-31", "monthly")).toBe("2024-02-29"); // Leap Feb
    expect(computeNextRecurrenceDate("2026-01-31", "monthly")).toBe("2026-02-28"); // Non-leap Feb
    expect(computeNextRecurrenceDate("2026-11-25", "daily")).toBe("2026-11-26");
    expect(computeNextRecurrenceDate("2026-11-25", "weekly")).toBe("2026-12-02");
  });

  it("resolves Anytime vs scheduled dates and classifies buckets cleanly using Task completedAt/canceledAt", () => {
    expect(resolveEffectiveScheduledDate({ scheduledDate: null }, "2026-11-25")).toBeNull();
    expect(resolveEffectiveScheduledDate({ scheduledDate: "2026-11-28" }, "2026-11-25")).toBe("2026-11-28");
    expect(resolveEffectiveScheduledDate({}, "2026-11-25")).toBe("2026-11-25");

    expect(
      classifyTaskBucket({ completedAt: "2026-11-25T10:00:00.000Z", scheduledDate: "2026-11-25" }, "2026-11-25"),
    ).toBe("completed");
    expect(
      classifyTaskBucket({ canceledAt: "2026-11-25T10:00:00.000Z", scheduledDate: "2026-11-25" }, "2026-11-25"),
    ).toBe("completed");
    expect(classifyTaskBucket({ completedAt: null, scheduledDate: null }, "2026-11-25")).toBe("anytime");
    expect(classifyTaskBucket({ completedAt: null, scheduledDate: "2026-11-24" }, "2026-11-25")).toBe("overdue");
    expect(classifyTaskBucket({ completedAt: null, scheduledDate: "2026-11-25" }, "2026-11-25")).toBe("today");
    expect(classifyTaskBucket({ completedAt: null, scheduledDate: "2026-11-26" }, "2026-11-25")).toBe("tomorrow");
    expect(classifyTaskBucket({ completedAt: null, scheduledDate: "2026-11-30" }, "2026-11-25")).toBe("week");
    expect(classifyTaskBucket({ completedAt: null, scheduledDate: "2026-12-10" }, "2026-11-25")).toBe("upcoming");
  });

  it("validates scheduledStartMin, dueTimeMin, tags, and custom RRULE strings against createTaskInputSchema", () => {
    const valid = createTaskInputSchema.safeParse({
      spaceId: "spc_daily",
      title: "Standup",
      scheduledDate: "2026-11-27",
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      dueTimeMin: 1080,
      durationMin: 30,
      recurrenceRule: "FREQ=WEEKLY;BYDAY=MO,WE",
      tags: ["ops"],
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.scheduledStartMin).toBe(540);
      expect(valid.data.dueTimeMin).toBe(1080);
      expect(valid.data.recurrenceRule).toBe("FREQ=WEEKLY;BYDAY=MO,WE");
      expect(valid.data.tags).toEqual(["ops"]);
    }

    const invalid = createTaskInputSchema.safeParse({
      spaceId: "spc_daily",
      title: "Bad task",
      recurrenceRule: "NOT_AN_RRULE",
    });
    expect(invalid.success).toBe(false);

    const referenceDate = createTaskInputSchema.safeParse({
      spaceId: "spc_daily",
      title: "Standup",
      referenceDate: "2026-11-27",
    });
    expect(referenceDate.success).toBe(true);
    if (referenceDate.success) {
      expect(referenceDate.data.referenceDate).toBe("2026-11-27");
    }
  });

  it("preserves rejected or out-of-range quick syntax tokens in task title instead of silently deleting them", () => {
    const ref = new Date(2026, 10, 27);
    const badDate = parseQuickTaskSyntax("Fix milestone @due:not-a-date @2026-02-31 #42", ref);
    expect(badDate.dueDate).toBeUndefined();
    expect(badDate.scheduledDate).toBeUndefined();
    expect(badDate.tags).toBeUndefined();
    expect(badDate.title).toContain("@due:not-a-date");
    expect(badDate.title).toContain("@2026-02-31");
    expect(badDate.title).toContain("#42");
    expect(badDate.tokens).toHaveLength(0);

    const badDuration = parseQuickTaskSyntax("Read spec 0h 9999m FREQ=BOGUS", ref);
    expect(badDuration.durationMin).toBeUndefined();
    expect(badDuration.recurrenceRule).toBeUndefined();
    expect(badDuration.title).toContain("0h");
    expect(badDuration.title).toContain("9999m");
    expect(badDuration.title).toContain("FREQ=BOGUS");
  });

  it("parses chrono-node NLP date/time phrases, analyzes all 4 quadrants, and enforces 7/8 day bucket boundaries", () => {
    const ref = new Date(2026, 10, 27, 9, 0, 0); // 2026-11-27 (Friday)

    const zhNlp = parseQuickTaskSyntax("评审系统架构 后天下午3点", ref);
    expect(zhNlp.scheduledDate).toBe("2026-11-29");
    expect(zhNlp.scheduledStartMin).toBe(15 * 60);
    expect(zhNlp.scheduledSlot).toBe("afternoon");
    expect(zhNlp.title).toBe("评审系统架构");
    expect(zhNlp.tokens.map((token) => token.raw)).toEqual(["后天下午3点", "后天下午3点"]);

    const enNlp = parseQuickTaskSyntax("Publish release notes Dec 4 at 3pm", ref);
    expect(enNlp.scheduledDate).toBe("2026-12-04");
    expect(enNlp.scheduledStartMin).toBe(15 * 60);
    expect(enNlp.title).toBe("Publish release notes");

    expect(classifyTaskBucket({ completedAt: null, scheduledDate: "2026-11-26" }, "2026-11-25")).toBe(
      "tomorrow",
    );
    expect(classifyTaskBucket({ completedAt: null, scheduledDate: "2026-12-02" }, "2026-11-25")).toBe(
      "week",
    );
    expect(classifyTaskBucket({ completedAt: null, scheduledDate: "2026-12-03" }, "2026-11-25")).toBe(
      "upcoming",
    );

    expect(
      analyzeTaskTiming(
        { completedAt: null, scheduledDate: "2026-11-25", dueDate: "2026-11-24" },
        "2026-11-25",
      ),
    ).toEqual({
      bucket: "today",
      deadlineStatus: "overdue",
      daysUntilDue: -1,
      quadrant: "scheduled_and_due",
    });

    expect(
      analyzeTaskTiming({ completedAt: null, scheduledDate: "2026-11-26" }, "2026-11-25"),
    ).toEqual({
      bucket: "tomorrow",
      deadlineStatus: "none",
      daysUntilDue: null,
      quadrant: "scheduled_only",
    });

    expect(
      analyzeTaskTiming({ completedAt: null, dueDate: "2026-11-28" }, "2026-11-25"),
    ).toEqual({
      bucket: "week",
      deadlineStatus: "due_soon",
      daysUntilDue: 3,
      quadrant: "due_only",
    });

    expect(analyzeTaskTiming({ completedAt: null }, "2026-11-25")).toEqual({
      bucket: "anytime",
      deadlineStatus: "none",
      daysUntilDue: null,
      quadrant: "unscheduled",
    });

    expect(
      analyzeTaskTiming(
        { completedAt: "2026-11-25T11:00:00.000Z", scheduledDate: "2026-11-25", dueDate: "2026-11-20" },
        "2026-11-25",
      ),
    ).toMatchObject({
      bucket: "completed",
      deadlineStatus: "none",
      daysUntilDue: -5,
      quadrant: "scheduled_and_due",
    });

    expect(computeNextRecurrenceDate("2026-11-27", "FREQ=WEEKLY;BYDAY=MO,WE")).toBe("2026-11-30");
    expect(computeNextRecurrenceDate("invalid-date", "daily")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
