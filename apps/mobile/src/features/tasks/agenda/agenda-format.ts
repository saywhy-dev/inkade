/**
 * Locale-aware labels for the native Mobile Agenda. Pure string helpers: no rendering,
 * no platform APIs, so both blocks and sheets share identical time wording.
 */
import {
  formatDailyHeaderDate,
  formatDailyShortCalendarDate,
  formatDailyWeekdayShort,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";

type AgendaTranslator = ReturnType<typeof useInkadeTranslation>["t"];

/** Zero-padded 24h clock label (`09:05`). */
export function formatAgendaMinute(minute: number): string {
  const normalized = Math.max(0, Math.min(23 * 60 + 59, Math.round(minute)));
  const hours = String(Math.floor(normalized / 60)).padStart(2, "0");
  const minutes = String(normalized % 60).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** `10:00 – 11:30` for a timed block. */
export function formatAgendaTimeRange(
  t: AgendaTranslator,
  startMin: number,
  endMin: number,
): string {
  return t("mobile.agenda.timeRange", {
    start: formatAgendaMinute(startMin),
    end: formatAgendaMinute(endMin),
  });
}

/** Natural duration wording (`45 分钟` / `1h 30m`). */
export function formatAgendaDuration(t: AgendaTranslator, minutes: number): string {
  const total = Math.max(1, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const remainder = total % 60;
  if (hours === 0) return t("mobile.agenda.durationMinutes", { minutes: remainder });
  if (remainder === 0) return t("mobile.agenda.durationHours", { hours });
  return t("mobile.agenda.durationHoursMinutes", { hours, minutes: remainder });
}

/** Weekday abbreviation for a column header (`周二` / `Tue`). */
export function formatAgendaWeekday(weekdayIndex: number, locale: string): string {
  return formatDailyWeekdayShort(weekdayIndex, locale);
}

/** Day-of-month number rendered under the weekday label. */
export function formatAgendaDayNumber(isoDate: string): string {
  const parts = isoDate.split("-");
  return parts[2] ?? isoDate;
}

/** Header label for the focused range. */
export function formatAgendaRangeLabel(
  dates: readonly string[],
  locale: string,
): string {
  const first = dates[0];
  if (!first) return "";
  if (dates.length <= 1) return formatDailyHeaderDate(first, locale);
  const last = dates[dates.length - 1] ?? first;
  return `${formatDailyShortCalendarDate(first, locale)} – ${formatDailyShortCalendarDate(last, locale)}`;
}
