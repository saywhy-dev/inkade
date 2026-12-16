import {
  formatDailyCompactHeading as formatDailyCompactHeadingFromCore,
  formatDailyHeading as formatDailyHeadingFromCore,
  formatDailyShortCalendarDate as formatDailyShortCalendarDateFromCore,
  formatDailyWeekRange,
  formatDailyWeekdayShort as formatDailyWeekdayShortFromCore,
  shiftIsoCalendarDate,
  todayLocalDateString,
} from "@inkade/core";
import { getInkadeLocale, type InkadeLocale, t } from "@inkade/i18n";
import { format } from "date-fns";

export function getTodayDailyDate(): string {
  return todayLocalDateString();
}

export function shiftDailyDate(dateStr: string, deltaDays: number): string {
  return shiftIsoCalendarDate(dateStr, deltaDays) ?? getTodayDailyDate();
}

/**
 * Full Daily heading. Delegates to the `@inkade/core` Daily formatting SSOT so Web, Desktop, and
 * Mobile emit byte-identical strings for the same date + locale.
 */
export function formatDailyHeading(
  dateStr: string,
  locale: InkadeLocale = getInkadeLocale(),
): string {
  return formatDailyHeadingFromCore(dateStr, locale);
}

/** Compact Daily heading (nav popovers), delegated to the `@inkade/core` Daily SSOT. */
export function formatDailyCompactHeading(
  dateStr: string,
  locale: InkadeLocale = getInkadeLocale(),
): string {
  return formatDailyCompactHeadingFromCore(dateStr, locale);
}

/** Short month-day string (`12月5日` / `Dec 5`), shared byte-for-byte with Mobile. */
export function formatDailyShortDate(
  dateStr: string,
  locale: InkadeLocale = getInkadeLocale(),
): string {
  return formatDailyShortCalendarDateFromCore(dateStr, locale);
}

/** Short weekday token (`周二` / `Tue`), shared byte-for-byte with Mobile. */
export function formatDailyWeekday(
  weekdayIndex: number,
  locale: InkadeLocale = getInkadeLocale(),
): string {
  return formatDailyWeekdayShortFromCore(weekdayIndex, locale);
}

/** Agenda week range, delegated to the `@inkade/core` Daily SSOT. */
export function formatAgendaWeekRange(
  startStr: string,
  endStr: string,
  locale: InkadeLocale = getInkadeLocale(),
): string {
  return formatDailyWeekRange(startStr.slice(0, 10), endStr.slice(0, 10), locale);
}

export function getRelativeDailyBadge(dateStr: string, todayStr: string = getTodayDailyDate()): string | null {
  if (dateStr === todayStr) return t("common.today");
  if (dateStr === shiftDailyDate(todayStr, -1)) return t("common.yesterday");
  if (dateStr === shiftDailyDate(todayStr, 1)) return t("common.tomorrow");
  return null;
}

export type TimestampFormatVariant =
  | "locale"
  | "short"
  | "compact"
  | "iso-short"
  | "iso-full"
  | "date-only"
  | "month-day"
  | "hm"
  | "iso-seconds"
  | "iso-date"
  // Local wall-clock mirrors of the `iso-*` shapes. `iso-*` stays UTC so wire/test/export output is
  // byte-stable; every user-facing "when did this happen" string must use the `local-*` variants.
  | "local-short"
  | "local-full"
  | "local-seconds"
  | "local-date";

export interface FormatTimestampOptions {
  readonly variant?: TimestampFormatVariant | undefined;
  readonly locale?: InkadeLocale | undefined;
}

/**
 * Formats an ISO timestamp string safely across display variants without throwing on invalid input.
 */
export function formatTimestamp(
  iso: string,
  options: FormatTimestampOptions = {},
): string {
  const { variant = "locale", locale = getInkadeLocale() } = options;
  if (!iso) return "";

  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    if (
      variant === "compact" ||
      variant === "iso-short" ||
      variant === "iso-full" ||
      variant === "iso-seconds" ||
      variant === "iso-date" ||
      variant === "local-short" ||
      variant === "local-full" ||
      variant === "local-seconds" ||
      variant === "local-date" ||
      variant === "date-only"
    ) {
      return iso.slice(0, 10);
    }
    return iso;
  }

  switch (variant) {
    case "short":
      return parsed.toLocaleString(locale, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    case "compact":
      return format(parsed, "MM-dd HH:mm");
    case "date-only":
      return format(parsed, "yyyy-MM-dd");
    case "month-day":
      return format(parsed, "MM-dd");
    case "hm":
      return format(parsed, "HH:mm");
    case "iso-short":
      return parsed.toISOString().slice(5, 16).replace("T", " ");
    case "iso-full":
      return parsed.toISOString().slice(0, 16).replace("T", " ");
    case "iso-seconds":
      return parsed.toISOString().slice(0, 19).replace("T", " ");
    case "iso-date":
      return parsed.toISOString().slice(0, 10);
    case "local-short":
      return format(parsed, "MM-dd HH:mm");
    case "local-full":
      return format(parsed, "yyyy-MM-dd HH:mm");
    case "local-seconds":
      return format(parsed, "yyyy-MM-dd HH:mm:ss");
    case "local-date":
      return format(parsed, "yyyy-MM-dd");
    case "locale":
    default:
      return parsed.toLocaleString(locale);
  }
}
