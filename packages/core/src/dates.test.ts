import { describe, expect, test } from "bun:test";
import {
  formatDailyCompactHeading,
  formatDailyHeaderDate,
  formatDailyHeading,
  formatDailyMonthYearLabel,
  formatDailyShortCalendarDate,
  formatDailyWeekdayShort,
  formatDailyWeekRange,
  formatLocalIsoDate,
  formatRelativeTime,
  formatUtcIsoDate,
  parseIsoCalendarDate,
  parseIsoToLocalCalendarDate,
  resolveDailyCalendarParts,
  resolveTaskSchedulePresetDate,
  shiftIsoCalendarDate,
  shiftLocalCalendarDate,
  todayLocalDateString,
} from "./dates.ts";

describe("dates: calendar formatting, strict ISO parsing, shifting, and relative time", () => {
  test("formatLocalIsoDate, formatUtcIsoDate, todayLocalDateString, and shiftLocalCalendarDate handle month/year/leap boundaries", () => {
    const localFeb28Leap = new Date(2024, 1, 28, 15, 30, 0);
    expect(formatLocalIsoDate(localFeb28Leap)).toBe("2024-02-28");
    expect(todayLocalDateString(localFeb28Leap)).toBe("2024-02-28");
    expect(formatLocalIsoDate(shiftLocalCalendarDate(localFeb28Leap, 1))).toBe("2024-02-29");
    expect(formatLocalIsoDate(shiftLocalCalendarDate(localFeb28Leap, 2))).toBe("2024-03-01");

    const localYearEnd = new Date(2026, 11, 31, 23, 0, 0);
    expect(formatLocalIsoDate(shiftLocalCalendarDate(localYearEnd, 1))).toBe("2027-01-01");
    expect(formatLocalIsoDate(shiftLocalCalendarDate(new Date(2026, 0, 1), -1))).toBe("2025-12-31");

    expect(formatUtcIsoDate(new Date("2026-03-01T00:30:00.000Z"))).toBe("2026-03-01");
  });

  test("parseIsoCalendarDate trims valid calendar dates and rejects overflow dates", () => {
    const parsed = parseIsoCalendarDate("  2024-02-29  ");
    expect(parsed).not.toBeNull();
    expect(formatUtcIsoDate(parsed!)).toBe("2024-02-29");

    expect(parseIsoCalendarDate("2026-02-29")).toBeNull();
    expect(parseIsoCalendarDate("2026-02-31")).toBeNull();
    expect(parseIsoCalendarDate("2026-13-01")).toBeNull();
    expect(parseIsoCalendarDate("2026-00-10")).toBeNull();
    expect(parseIsoCalendarDate("not-a-date")).toBeNull();
  });

  test("parseIsoToLocalCalendarDate returns local midnight for valid dates and falls back cleanly on invalid/padded inputs", () => {
    const fallback = new Date(2026, 5, 15, 18, 45, 30);

    const valid = parseIsoToLocalCalendarDate("2026-11-26", fallback);
    expect(formatLocalIsoDate(valid)).toBe("2026-11-26");
    expect(valid.getHours()).toBe(0);
    expect(valid.getMinutes()).toBe(0);

    // Invalid / missing / untrimmed values fall back to local midnight of fallback
    for (const bad of [undefined, null, "", "2026-02-31", " 2026-11-26 "]) {
      const res = parseIsoToLocalCalendarDate(bad, fallback);
      expect(formatLocalIsoDate(res)).toBe("2026-06-15");
      expect(res.getHours()).toBe(0);
      expect(res.getMinutes()).toBe(0);
    }
  });

  test("formatRelativeTime covers second/minute/hour/day thresholds, maxRelativeDays cutoff, future clamping, and invalid input", () => {
    const baseMs = Date.parse("2026-12-06T12:00:00.000Z");
    const rtfEn = new Intl.RelativeTimeFormat("en-US", { numeric: "auto", style: "narrow" });
    const rtfZh = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto", style: "narrow" });

    // < 15s and future timestamps clamp to 0 seconds ("now")
    expect(
      formatRelativeTime("2026-12-06T11:59:50.000Z", { nowMs: baseMs, locale: "en-US" }),
    ).toBe(rtfEn.format(0, "second"));
    expect(
      formatRelativeTime("2026-12-06T13:00:00.000Z", { nowMs: baseMs, locale: "en-US" }),
    ).toBe(rtfEn.format(0, "second"));

    // 30 seconds ago
    expect(
      formatRelativeTime("2026-12-06T11:59:30.000Z", { nowMs: baseMs, locale: "en-US" }),
    ).toBe(rtfEn.format(-30, "second"));

    // 15 minutes ago (zh-CN)
    expect(
      formatRelativeTime("2026-12-06T11:45:00.000Z", { nowMs: baseMs, locale: "zh-CN" }),
    ).toBe(rtfZh.format(-15, "minute"));

    // 5 hours ago
    expect(
      formatRelativeTime("2026-12-06T07:00:00.000Z", { nowMs: baseMs, locale: "en-US" }),
    ).toBe(rtfEn.format(-5, "hour"));

    // 3 days ago (within maxRelativeDays)
    expect(
      formatRelativeTime("2026-12-03T12:00:00.000Z", {
        nowMs: baseMs,
        maxRelativeDays: 7,
        locale: "en-US",
      }),
    ).toBe(rtfEn.format(-3, "day"));

    // >= maxRelativeDays falls back to YYYY-MM-DD prefix
    expect(
      formatRelativeTime("2026-11-20T12:00:00.000Z", {
        nowMs: baseMs,
        maxRelativeDays: 14,
        locale: "en-US",
      }),
    ).toBe("2026-11-20");

    // Non-parseable timestamp returns input verbatim
    expect(formatRelativeTime("not-an-iso-timestamp", { nowMs: baseMs })).toBe(
      "not-an-iso-timestamp",
    );
  });

  test("formatRelativeTime falls back to localized zh-CN and en-US strings when Intl.RelativeTimeFormat is unavailable (Hermes)", () => {
    const baseMs = Date.parse("2026-12-06T12:00:00.000Z");
    const originalRtf = Intl.RelativeTimeFormat;

    try {
      Object.defineProperty(Intl, "RelativeTimeFormat", {
        value: undefined,
        configurable: true,
        writable: true,
      });

      expect(
        formatRelativeTime("2026-12-06T11:59:55.000Z", { nowMs: baseMs, locale: "zh-CN" }),
      ).toBe("刚刚");
      expect(
        formatRelativeTime("2026-12-06T11:59:17.000Z", { nowMs: baseMs, locale: "zh-CN" }),
      ).toBe("43秒前");
      expect(
        formatRelativeTime("2026-12-06T11:55:00.000Z", { nowMs: baseMs, locale: "zh-CN" }),
      ).toBe("5分钟前");
      expect(
        formatRelativeTime("2026-12-06T10:00:00.000Z", { nowMs: baseMs, locale: "zh-CN" }),
      ).toBe("2小时前");
      expect(
        formatRelativeTime("2026-12-03T12:00:00.000Z", { nowMs: baseMs, locale: "zh-CN" }),
      ).toBe("3天前");
      expect(
        formatRelativeTime("2026-11-20T12:00:00.000Z", { nowMs: baseMs, locale: "zh-CN" }),
      ).toBe("2026-11-20");

      expect(
        formatRelativeTime("2026-12-06T11:59:55.000Z", { nowMs: baseMs, locale: "en-US" }),
      ).toBe("now");
      expect(
        formatRelativeTime("2026-12-06T11:59:17.000Z", { nowMs: baseMs, locale: "en-US" }),
      ).toBe("43s");
      expect(
        formatRelativeTime("2026-12-06T11:55:00.000Z", { nowMs: baseMs, locale: "en-US" }),
      ).toBe("5m");
      expect(
        formatRelativeTime("2026-12-06T10:00:00.000Z", { nowMs: baseMs, locale: "en-US" }),
      ).toBe("2h");
      expect(
        formatRelativeTime("2026-12-03T12:00:00.000Z", { nowMs: baseMs, locale: "en-US" }),
      ).toBe("3d");
    } finally {
      Object.defineProperty(Intl, "RelativeTimeFormat", {
        value: originalRtf,
        configurable: true,
        writable: true,
      });
    }
  });
});

describe("dates: Daily heading SSOT (pure lookup tables, byte-stable across engines)", () => {
  test("formats full and compact Daily headings for zh-CN and en-US", () => {
    expect(formatDailyHeading("2026-12-08", "zh-CN")).toBe("2026 年 12 月 8 日 · 星期二");
    expect(formatDailyHeading("2026-12-08", "en-US")).toBe("Tuesday, Dec 8, 2026");
    expect(formatDailyCompactHeading("2026-12-08", "zh-CN")).toBe("12/8 周二");
    expect(formatDailyCompactHeading("2026-12-08", "en-US")).toBe("Tue 12/8");
  });

  test("formats the compact Mobile header, short date, weekday and month-year labels", () => {
    expect(formatDailyHeaderDate("2026-12-08", "zh-CN")).toBe("12月8日 · 周二");
    expect(formatDailyHeaderDate("2026-12-08", "en-US")).toBe("Dec 8 · Tue");
    expect(formatDailyShortCalendarDate("2026-12-05", "zh-CN")).toBe("12月5日");
    expect(formatDailyShortCalendarDate("2026-12-05", "en-US")).toBe("Dec 5");
    expect(formatDailyMonthYearLabel(2026, 11, "zh-CN")).toBe("2026年12月");
    expect(formatDailyMonthYearLabel(2026, 0, "en-US")).toBe("January 2026");
    expect([0, 1, 2, 3, 4, 5, 6].map((idx) => formatDailyWeekdayShort(idx, "zh-CN"))).toEqual([
      "周日",
      "周一",
      "周二",
      "周三",
      "周四",
      "周五",
      "周六",
    ]);
    expect(formatDailyWeekdayShort(2, "en-US")).toBe("Tue");
    expect(formatDailyWeekdayShort(-1, "en-US")).toBe("Sat");
    expect(formatDailyWeekdayShort(9, "zh-CN")).toBe("周二");
  });

  test("normalizes zh-like locale tags and degrades safely on invalid input", () => {
    expect(formatDailyHeading("2026-12-08", "zh-Hans-CN")).toBe("2026 年 12 月 8 日 · 星期二");
    expect(formatDailyHeading("2026-12-08", "en-GB")).toBe("Tuesday, Dec 8, 2026");
    expect(formatDailyHeading("not-a-date", "en-US")).toBe("not-a-date");
    expect(formatDailyHeaderDate("2026-13-45", "zh-CN")).toBe("2026-13-45");
    expect(formatDailyShortCalendarDate("", "en-US")).toBe("");
    expect(resolveDailyCalendarParts("2026-12-08")).toEqual({
      isoDate: "2026-12-08",
      year: 2026,
      monthIndex0: 11,
      dayOfMonth: 8,
      weekdayIndex: 2,
    });
    expect(resolveDailyCalendarParts("2026-02-30")).toBeNull();
  });

  test("compresses agenda week ranges by month/year overlap", () => {
    expect(formatDailyWeekRange("2026-12-01", "2026-12-08", "en-US")).toBe("Dec 1 – 7, 2026");
    expect(formatDailyWeekRange("2026-12-01", "2026-12-08", "zh-CN")).toBe(
      "2026 年 12 月 1 日 – 7 日",
    );
    expect(formatDailyWeekRange("2026-01-01", "2026-02-11", "zh-CN")).toBe(
      "2026 年 1 月 1 日 – 2 月 10 日",
    );
    expect(formatDailyWeekRange("2026-12-28", "2027-01-04", "en-US")).toBe(
      "Dec 28, 2026 – Jan 3, 2027",
    );
    expect(formatDailyWeekRange("2026-12-28", "2027-01-04", "zh-CN")).toBe(
      "2026 年 12 月 28 日 – 2027 年 1 月 3 日",
    );
    expect(formatDailyWeekRange("bad", "2026-12-08", "en-US")).toBe("bad");
  });

  test("shifts strict Daily dates across month/year boundaries without timezone drift", () => {
    expect(shiftIsoCalendarDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftIsoCalendarDate("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftIsoCalendarDate("2024-03-01", -1)).toBe("2024-02-29");
    expect(shiftIsoCalendarDate("2026-12-08", 0)).toBe("2026-12-08");
    expect(shiftIsoCalendarDate("2026-12-08", -3)).toBe("2026-12-05");
    expect(shiftIsoCalendarDate("nope", 1)).toBeNull();
  });
});

describe("dates: shared task schedule preset dates (Web + Native Mobile SSOT)", () => {
  test("resolves today and tomorrow across month, leap-day, and year boundaries", () => {
    expect(resolveTaskSchedulePresetDate("today", "2026-12-16")).toBe("2026-12-16");
    expect(resolveTaskSchedulePresetDate("tomorrow", "2026-12-31")).toBe("2027-01-01");
    expect(resolveTaskSchedulePresetDate("tomorrow", "2028-02-28")).toBe("2028-02-29");
    expect(resolveTaskSchedulePresetDate("tomorrow", "2026-12-16")).toBe("2026-12-17");
  });

  test("resolves next_week to the coming Monday from mid-week, weekend, and Monday references", () => {
    // Wednesday -> the following Monday, never today + 7 (which would be Wednesday).
    expect(resolveTaskSchedulePresetDate("next_week", "2026-12-16")).toBe("2026-12-21");
    // Friday / Sunday -> the coming Monday.
    expect(resolveTaskSchedulePresetDate("next_week", "2026-11-27")).toBe("2026-11-30");
    expect(resolveTaskSchedulePresetDate("next_week", "2026-11-29")).toBe("2026-11-30");
    // A Monday reference advances a full week instead of resolving to itself.
    expect(resolveTaskSchedulePresetDate("next_week", "2026-11-23")).toBe("2026-11-30");
  });

  test("resolves next_week across year boundaries without timezone drift", () => {
    expect(resolveTaskSchedulePresetDate("next_week", "2026-12-31")).toBe("2027-01-04");
    expect(resolveTaskSchedulePresetDate("next_week", "2026-12-28")).toBe("2027-01-04");
    expect(resolveTaskSchedulePresetDate("next_week", "2027-01-01")).toBe("2027-01-04");
  });

  test("falls back to today's local date for invalid references and accepts padded inputs", () => {
    const today = todayLocalDateString();
    expect(resolveTaskSchedulePresetDate("today", "not-a-date")).toBe(today);
    expect(resolveTaskSchedulePresetDate("tomorrow", "2026-02-31")).toBe(
      shiftIsoCalendarDate(today, 1) ?? "",
    );
    expect(resolveTaskSchedulePresetDate("next_week", "  2026-12-16  ")).toBe("2026-12-21");

    const expectedTodayNextWeek = resolveTaskSchedulePresetDate("next_week", today);
    for (const invalidRef of ["", "   ", "not-a-date", "2026-02-31"]) {
      const resolved = resolveTaskSchedulePresetDate("next_week", invalidRef);
      expect(resolved).toBe(expectedTodayNextWeek);
      expect(resolveDailyCalendarParts(resolved)?.weekdayIndex).toBe(1);
    }
  });
});
