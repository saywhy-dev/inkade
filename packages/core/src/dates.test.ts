import { describe, expect, test } from "bun:test";
import {
  formatLocalIsoDate,
  formatRelativeTime,
  formatUtcIsoDate,
  parseIsoCalendarDate,
  parseIsoToLocalCalendarDate,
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
