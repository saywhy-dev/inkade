import { describe, expect, test } from "bun:test";
import {
  buildCronFromSimpleSchedule,
  computeNextBriefingOccurrence,
  formatTimeInputValue,
  parseCronToSimpleSchedule,
  parseTimeInputValue,
} from "./briefing-schedule.ts";

describe("X04 briefing natural-language schedule helpers", () => {
  test("round-trips daily, weekdays, and weekly schedules with 5-field cron", () => {
    expect(parseCronToSimpleSchedule("30 7 * * *")).toEqual({
      frequency: "daily",
      hour: 7,
      minute: 30,
      weekday: 1,
    });
    expect(buildCronFromSimpleSchedule({ frequency: "daily", hour: 8, minute: 15, weekday: 1 })).toBe("15 8 * * *");

    expect(parseCronToSimpleSchedule("0 9 * * 1-5")).toEqual({
      frequency: "weekdays",
      hour: 9,
      minute: 0,
      weekday: 1,
    });
    expect(buildCronFromSimpleSchedule({ frequency: "weekdays", hour: 9, minute: 5, weekday: 3 })).toBe("5 9 * * 1-5");

    expect(parseCronToSimpleSchedule("45 18 * * 5")).toEqual({
      frequency: "weekly",
      hour: 18,
      minute: 45,
      weekday: 5,
    });
    expect(buildCronFromSimpleSchedule({ frequency: "weekly", hour: 18, minute: 45, weekday: 5 })).toBe("45 18 * * 5");

    // Sunday index 7 normalizes cleanly to 0
    expect(parseCronToSimpleSchedule("0 10 * * 7").weekday).toBe(0);

    // Complex cron falls back to custom without fabricating a 07:30 time
    expect(parseCronToSimpleSchedule("*/15 * * * *")).toEqual({
      frequency: "custom",
      hour: null,
      minute: null,
      weekday: 1,
    });
    // Valid hour/minute are preserved for display while the full expression stays custom.
    expect(parseCronToSimpleSchedule("0 9 1 * *")).toEqual({
      frequency: "custom",
      hour: 9,
      minute: 0,
      weekday: 1,
    });
  });

  test("formats and parses HH:MM time inputs strictly", () => {
    expect(formatTimeInputValue(7, 5)).toBe("07:05");
    expect(parseTimeInputValue("07:05")).toEqual({ hour: 7, minute: 5 });
    expect(parseTimeInputValue("23:59")).toEqual({ hour: 23, minute: 59 });
    expect(parseTimeInputValue("24:00")).toBeNull();
    expect(parseTimeInputValue("bad")).toBeNull();
  });

  test("computes next occurrence in target timezone and returns null for custom/invalid timezone", () => {
    const now = new Date("2026-12-23T00:00:00.000Z"); // Wednesday 08:00 Asia/Shanghai
    const nextDaily = computeNextBriefingOccurrence("30 9 * * *", "Asia/Shanghai", "en-US", now);
    expect(nextDaily).not.toBeNull();
    expect(nextDaily).toContain("9:30");

    const nextWeekly = computeNextBriefingOccurrence("0 10 * * 5", "UTC", "en-US", now);
    expect(nextWeekly).not.toBeNull();
    expect(nextWeekly).toContain("Fri");

    expect(computeNextBriefingOccurrence("*/10 * * * *", "UTC", "en-US", now)).toBeNull();
    expect(computeNextBriefingOccurrence("0 9 * * *", "Invalid/No_Zone", "en-US", now)).toBeNull();
  });
});
