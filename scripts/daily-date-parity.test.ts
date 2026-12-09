import { describe, expect, test } from "bun:test";
import {
  formatDailyCompactHeading,
  formatDailyHeaderDate,
  formatDailyHeading,
  formatDailyMonthYearLabel,
  formatDailyShortCalendarDate,
  formatDailyWeekRange,
  resolveDailyCalendarParts,
  shiftIsoCalendarDate,
} from "../packages/core/src/dates.ts";
import {
  formatDailyHeaderDate as mobileFormatDailyHeaderDate,
  formatMonthYearLabel as mobileFormatMonthYearLabel,
  formatShortCalendarDate as mobileFormatShortCalendarDate,
  formatWeekdayShort as mobileFormatWeekdayShort,
} from "../apps/mobile/src/features/daily/daily-date-helpers.ts";
import {
  formatAgendaWeekRange as webFormatAgendaWeekRange,
  formatDailyCompactHeading as webFormatDailyCompactHeading,
  formatDailyHeading as webFormatDailyHeading,
  formatDailyShortDate as webFormatDailyShortDate,
  formatDailyWeekday as webFormatDailyWeekday,
  shiftDailyDate as webShiftDailyDate,
} from "../apps/web/src/features/shell/dates.ts";

const LOCALES = ["zh-CN", "en-US"] as const;

/** Dense deterministic date matrix: leap day, month/year boundaries, and a full 2026 sweep. */
function buildDateMatrix(): string[] {
  const dates = ["2024-02-29", "2025-12-31", "2026-01-01", "2026-01-31", "2026-03-01"];
  const start = Date.UTC(2026, 0, 1);
  for (let dayOffset = 0; dayOffset < 365; dayOffset += 1) {
    dates.push(new Date(start + dayOffset * 86_400_000).toISOString().slice(0, 10));
  }
  return dates;
}

const DATE_MATRIX = buildDateMatrix();

describe("Web <-> Mobile Daily date formatting parity", () => {
  test("both surfaces emit the exact same bytes as the @inkade/core Daily SSOT", () => {
    for (const locale of LOCALES) {
      for (const isoDate of DATE_MATRIX) {
        expect(webFormatDailyHeading(isoDate, locale)).toBe(formatDailyHeading(isoDate, locale));
        expect(webFormatDailyCompactHeading(isoDate, locale)).toBe(
          formatDailyCompactHeading(isoDate, locale),
        );
        expect(webFormatDailyShortDate(isoDate, locale)).toBe(
          formatDailyShortCalendarDate(isoDate, locale),
        );
        expect(mobileFormatDailyHeaderDate(isoDate, locale)).toBe(
          formatDailyHeaderDate(isoDate, locale),
        );
        expect(mobileFormatShortCalendarDate(isoDate, locale)).toBe(
          formatDailyShortCalendarDate(isoDate, locale),
        );
      }
    }
  });

  test("Web and Mobile render identical short dates and weekday tokens for the same date + locale", () => {
    for (const locale of LOCALES) {
      for (const isoDate of DATE_MATRIX) {
        expect(webFormatDailyShortDate(isoDate, locale)).toBe(
          mobileFormatShortCalendarDate(isoDate, locale),
        );
        const parts = resolveDailyCalendarParts(isoDate);
        expect(parts).not.toBeNull();
        if (!parts) continue;
        expect(webFormatDailyWeekday(parts.weekdayIndex, locale)).toBe(
          mobileFormatWeekdayShort(parts.weekdayIndex, locale),
        );
        expect(mobileFormatMonthYearLabel(parts.year, parts.monthIndex0, locale)).toBe(
          formatDailyMonthYearLabel(parts.year, parts.monthIndex0, locale),
        );
      }
    }
  });

  test("agenda week ranges and Daily date shifts match across Web and the core SSOT", () => {
    for (const locale of LOCALES) {
      expect(webFormatAgendaWeekRange("2026-12-01", "2026-12-08", locale)).toBe(
        formatDailyWeekRange("2026-12-01", "2026-12-08", locale),
      );
      expect(webFormatAgendaWeekRange("2026-12-28", "2027-01-04", locale)).toBe(
        formatDailyWeekRange("2026-12-28", "2027-01-04", locale),
      );
      for (const isoDate of ["2026-01-01", "2026-02-28", "2026-12-31", "2024-02-29"]) {
        for (const delta of [-7, -1, 0, 1, 7]) {
          expect(webShiftDailyDate(isoDate, delta)).toBe(
            shiftIsoCalendarDate(isoDate, delta) ?? isoDate,
          );
        }
      }
    }
  });

  test("pins the canonical Daily strings both platforms render", () => {
    expect(webFormatDailyHeading("2026-12-08", "zh-CN")).toBe("2026 年 12 月 8 日 · 星期二");
    expect(mobileFormatDailyHeaderDate("2026-12-08", "zh-CN")).toBe("12月8日 · 周二");
    expect(webFormatDailyHeading("2026-12-08", "en-US")).toBe("Tuesday, Dec 8, 2026");
    expect(mobileFormatDailyHeaderDate("2026-12-08", "en-US")).toBe("Dec 8 · Tue");
    expect(webFormatDailyShortDate("2026-12-08", "zh-CN")).toBe("12月8日");
    expect(mobileFormatShortCalendarDate("2026-12-08", "zh-CN")).toBe("12月8日");
    expect(webFormatDailyShortDate("2026-12-08", "en-US")).toBe("Dec 8");
    expect(mobileFormatShortCalendarDate("2026-12-08", "en-US")).toBe("Dec 8");
  });
});
