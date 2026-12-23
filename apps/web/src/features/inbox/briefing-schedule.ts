import { ignoreExpectedError, TASK_RECURRENCE_RULES } from "@inkade/core";

export type BriefingScheduleFrequency = "daily" | "weekdays" | "weekly" | "custom";
export type SimpleBriefingScheduleFrequency = Exclude<BriefingScheduleFrequency, "custom">;

export interface SimpleBriefingSchedule {
  readonly frequency: SimpleBriefingScheduleFrequency;
  readonly hour: number;
  readonly minute: number;
  /** 0 = Sunday .. 6 = Saturday (used when frequency === "weekly"). */
  readonly weekday: number;
}

export interface CustomBriefingSchedule {
  readonly frequency: "custom";
  readonly hour: number | null;
  readonly minute: number | null;
  readonly weekday: number;
}

export type ParsedBriefingSchedule = SimpleBriefingSchedule | CustomBriefingSchedule;

function parseStrictInt(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) return null;
  return num;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Parses simple 5-field Cron expressions into structured plain-language controls. */
export function parseCronToSimpleSchedule(cronExpr: string): ParsedBriefingSchedule {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) {
    return { frequency: "custom", hour: null, minute: null, weekday: 1 };
  }
  const [minPart = "", hourPart = "", domPart = "", monthPart = "", dowPart = ""] = parts;
  const minute = parseStrictInt(minPart, 0, 59);
  const hour = parseStrictInt(hourPart, 0, 23);
  if (minute === null || hour === null || domPart !== "*" || monthPart !== "*") {
    return {
      frequency: "custom",
      hour,
      minute,
      weekday: 1,
    };
  }
  if (dowPart === "*") {
    return { frequency: TASK_RECURRENCE_RULES.byKey.Daily, hour, minute, weekday: 1 };
  }
  if (dowPart === "1-5") {
    return { frequency: TASK_RECURRENCE_RULES.byKey.Weekdays, hour, minute, weekday: 1 };
  }
  const dow = parseStrictInt(dowPart, 0, 7);
  if (dow !== null) {
    return { frequency: TASK_RECURRENCE_RULES.byKey.Weekly, hour, minute, weekday: dow % 7 };
  }
  return { frequency: "custom", hour, minute, weekday: 1 };
}

/** Serializes a plain-language briefing schedule back into a valid 5-field Cron string. */
export function buildCronFromSimpleSchedule(schedule: SimpleBriefingSchedule): string {
  const min = Math.min(59, Math.max(0, Math.round(schedule.minute)));
  const hr = Math.min(23, Math.max(0, Math.round(schedule.hour)));
  if (schedule.frequency === TASK_RECURRENCE_RULES.byKey.Daily) return `${min} ${hr} * * *`;
  if (schedule.frequency === TASK_RECURRENCE_RULES.byKey.Weekdays) return `${min} ${hr} * * 1-5`;
  const dow = ((Math.round(schedule.weekday) % 7) + 7) % 7;
  return `${min} ${hr} * * ${dow}`;
}

/** Formats hour/minute into an HTML `<input type="time">` value (`HH:MM`). */
export function formatTimeInputValue(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

/** Parses an HTML `<input type="time">` string into hour/minute, or null when invalid. */
export function parseTimeInputValue(value: string): { readonly hour: number; readonly minute: number } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const rawHour = match[1];
  const rawMinute = match[2];
  if (rawHour === undefined || rawMinute === undefined) return null;
  const hour = parseStrictInt(rawHour, 0, 23);
  const minute = parseStrictInt(rawMinute, 0, 59);
  if (hour === null || minute === null) return null;
  return { hour, minute };
}

function getZonedDateParts(
  date: Date,
  timezone: string,
): { readonly hour: number; readonly minute: number; readonly weekday: number } | null {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour12: false,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    const parts = formatter.formatToParts(date);
    const weekdayMap: Readonly<Record<string, number>> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const wdPart = parts.find((p) => p.type === "weekday");
    const hrPart = parts.find((p) => p.type === "hour");
    const minPart = parts.find((p) => p.type === "minute");
    if (!wdPart || !hrPart || !minPart) return null;
    const weekday = weekdayMap[wdPart.value];
    const hourNum = Number(hrPart.value) % 24;
    const minuteNum = Number(minPart.value);
    if (weekday === undefined || !Number.isFinite(hourNum) || !Number.isFinite(minuteNum)) {
      return null;
    }
    return { hour: hourNum, minute: minuteNum, weekday };
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

/**
 * Computes the next upcoming execution timestamp for plain-language briefing schedules
 * (`daily`, `weekdays`, `weekly`) in the selected IANA timezone, without shipping a heavy
 * cron parser into the browser bundle. Returns `null` for `custom` or invalid timezones.
 */
export function computeNextBriefingOccurrence(
  cronExpr: string,
  timezone: string,
  locale: string,
  now: Date = new Date(),
): string | null {
  const simple = parseCronToSimpleSchedule(cronExpr);
  if (simple.frequency === "custom" || simple.hour === null || simple.minute === null) return null;

  const trimmedTz = timezone.trim();
  const tz = trimmedTz.length > 0 ? trimmedTz : "UTC";
  const candidate = new Date(now.getTime());
  candidate.setUTCSeconds(0, 0);
  candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);

  // Minute-precision scan capped to 8 days (11,520 steps max; exits early on match).
  // Use hour/day jumps when far away so it completes in <200 iterations.
  const limitMs = now.getTime() + 8 * 24 * 60 * 60 * 1000;
  while (candidate.getTime() <= limitMs) {
    const parts = getZonedDateParts(candidate, tz);
    if (!parts) return null;

    const weekdayMatches =
      simple.frequency === "daily" ||
      (simple.frequency === "weekdays" && parts.weekday >= 1 && parts.weekday <= 5) ||
      (simple.frequency === "weekly" && parts.weekday === simple.weekday);

    if (!weekdayMatches) {
      candidate.setUTCMinutes(candidate.getUTCMinutes() + (60 - parts.minute));
      continue;
    }
    if (parts.hour !== simple.hour) {
      candidate.setUTCMinutes(candidate.getUTCMinutes() + (60 - parts.minute));
      continue;
    }
    if (parts.minute === simple.minute) {
      return new Intl.DateTimeFormat(locale, {
        timeZone: tz,
        month: "short",
        day: "numeric",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(candidate);
    }
    const delta = parts.minute < simple.minute ? simple.minute - parts.minute : 60 - parts.minute;
    candidate.setUTCMinutes(candidate.getUTCMinutes() + Math.max(1, delta));
  }
  return null;
}
