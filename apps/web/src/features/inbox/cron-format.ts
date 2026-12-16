import type { InkadeLocale } from "@inkade/i18n";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";

function parseStrictInt(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) return null;
  return num;
}

function formatTime24(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * Formats simple 5-field Cron schedules into localized human-readable time descriptions
 * while keeping raw expressions available for tooltips/secondary inspection.
 */
export function formatCronHumanReadable(
  cronExpr: string,
  t: SharedI18nTranslateFn,
  locale: InkadeLocale,
): string {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return cronExpr;
  const [minPart = "", hourPart = "", domPart = "", monthPart = "", dowPart = ""] = parts;
  const minute = parseStrictInt(minPart, 0, 59);
  const hour = parseStrictInt(hourPart, 0, 23);
  if (minute === null || hour === null || monthPart !== "*") {
    return cronExpr;
  }
  const timeStr = formatTime24(hour, minute);
  if (domPart === "*" && dowPart === "*") {
    return `${t("tasks.recurrenceDaily")} ${timeStr}`;
  }
  if (domPart === "*" && dowPart === "1-5") {
    return `${t("tasks.recurrenceWeekdays")} ${timeStr}`;
  }
  if (domPart === "*") {
    const dow = parseStrictInt(dowPart, 0, 7);
    if (dow !== null) {
      // Reference Sunday (2024-01-07 UTC) aligns day-of-week index 0..7 cleanly without locale branches.
      const weekday = new Intl.DateTimeFormat(locale, {
        weekday: "short",
        timeZone: "UTC",
      }).format(new Date(Date.UTC(2024, 0, 7 + (dow % 7))));
      return `${t("tasks.recurrenceWeekly")} · ${weekday} ${timeStr}`;
    }
  }
  const dom = parseStrictInt(domPart, 1, 31);
  if (dom !== null && dowPart === "*") {
    const dayLabel = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(2024, 0, dom)));
    return `${t("tasks.recurrenceMonthly")} · ${dayLabel} ${timeStr}`;
  }
  return cronExpr;
}
