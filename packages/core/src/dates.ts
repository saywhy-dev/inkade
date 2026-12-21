import { isValidDailyDate } from "./ids-pure.ts";

export const MINUTES_PER_DAY = 1440;

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * Formats a JS `Date` into local calendar `YYYY-MM-DD`.
 */
export function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Formats a JS `Date` into UTC calendar `YYYY-MM-DD`.
 */
export function formatUtcIsoDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Formats the English UTC weekday name for a Date.
 */
export function formatUtcWeekdayName(date: Date): string {
  return WEEKDAY_NAMES[date.getUTCDay()] ?? "Monday";
}

/**
 * Returns today's local calendar date as `YYYY-MM-DD`.
 */
export function todayLocalDateString(now: Date = new Date()): string {
  return formatLocalIsoDate(now);
}

/**
 * Shifts a local JS `Date` by `deltaDays` whole calendar days.
 */
export function shiftLocalCalendarDate(base: Date, deltaDays: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays);
}

/**
 * Parses a strict `YYYY-MM-DD` calendar date into a UTC midnight `Date`, returning `null` if invalid.
 */
export function parseIsoCalendarDate(isoDate: string): Date | null {
  const trimmed = isoDate.trim();
  if (!isValidDailyDate(trimmed)) {
    return null;
  }
  const [year = 1970, month = 1, day = 1] = trimmed.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Parses a strict `YYYY-MM-DD` calendar date into a local midnight `Date`, returning `null` if invalid.
 */
export function parseLocalIsoDate(isoDate: string): Date | null {
  const trimmed = isoDate.trim();
  if (!isValidDailyDate(trimmed)) {
    return null;
  }
  const [year = 1970, month = 1, day = 1] = trimmed.split("-").map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Parses a strict `YYYY-MM-DD` calendar date into a local midnight `Date` (falling back to `fallback`).
 */
export function parseIsoToLocalCalendarDate(
  isoDate?: string | null,
  fallback: Date = new Date(),
): Date {
  if (!isoDate || !isValidDailyDate(isoDate)) {
    return new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate());
  }
  const [year = 1970, month = 1, day = 1] = isoDate.split("-").map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Formats minute-of-day (`0..1440`) as `HH:mm`.
 */
export function formatMinutesAsHm(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(MINUTES_PER_DAY, Math.round(totalMinutes)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export interface ParseClockTimeOptions {
  readonly allowSingleDigitHour?: boolean | undefined;
  readonly allow2400?: boolean | undefined;
}

/**
 * Parses `HH:mm` (or `H:mm` when `allowSingleDigitHour` is true) into minutes from midnight (`0..1439`, or `1440` when `allow2400` is true).
 */
export function parseClockTimeHm(
  hm: string,
  options?: ParseClockTimeOptions,
): number | null {
  const allowSingle = options?.allowSingleDigitHour !== false;
  const trimmed = hm.trim();
  const normalized = allowSingle ? trimmed.replace(/^(\d):/, "0$1:") : trimmed;
  if (options?.allow2400 && normalized === "24:00") {
    return MINUTES_PER_DAY;
  }
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(normalized);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Normalizes a clock time input (`"9:5"` -> `null`, `"9:05"` -> `"09:05"`) or returns `null` if invalid.
 */
export function normalizeTimeHmInput(raw: string): string | null {
  const minutes = parseClockTimeHm(raw, { allowSingleDigitHour: true, allow2400: false });
  return minutes === null ? null : formatMinutesAsHm(minutes);
}

export interface ParsedTimeRangeHm {
  readonly startMin: number;
  readonly endMin: number;
  readonly durationMin: number;
}

/**
 * Parses a clock range like `"14:30-16:00"` or `"9:00~10:30"` into validated start/end/duration minutes.
 */
export function parseTimeRangeHm(raw: string): ParsedTimeRangeHm | null {
  const match = /^(\d{1,2}:[0-5]\d)\s*[-~–]\s*(\d{1,2}:[0-5]\d)$/.exec(raw.trim());
  if (!match?.[1] || !match[2]) return null;
  const startMin = parseClockTimeHm(match[1], { allowSingleDigitHour: true, allow2400: false });
  const endMin = parseClockTimeHm(match[2], { allowSingleDigitHour: true, allow2400: true });
  if (startMin === null || endMin === null || endMin <= startMin) {
    return null;
  }
  return {
    startMin,
    endMin,
    durationMin: Math.min(MINUTES_PER_DAY, endMin - startMin),
  };
}

/**
 * Builds ordered `HH:mm` time slot strings across `[startMin, endMin)` at `stepMinutes` intervals.
 */
export function buildTimeSlots(
  stepMinutes = 30,
  startMin = 0,
  endMin = MINUTES_PER_DAY,
): readonly string[] {
  const safeStep = Number.isFinite(stepMinutes) ? Math.max(1, Math.floor(stepMinutes)) : 30;
  const safeStart = Number.isFinite(startMin) ? Math.max(0, Math.floor(startMin)) : 0;
  const safeEnd = Number.isFinite(endMin)
    ? Math.min(MINUTES_PER_DAY, Math.floor(endMin))
    : MINUTES_PER_DAY;
  const slots: string[] = [];
  for (let m = safeStart; m < safeEnd; m += safeStep) {
    slots.push(formatMinutesAsHm(m));
  }
  return slots;
}

export interface FormatRelativeTimeOptions {
  readonly nowMs?: number | undefined;
  readonly maxRelativeDays?: number | undefined;
  readonly locale?: string | undefined;
}

const RTF_CACHE_MAX = 32;
const rtfCache = new Map<string, Intl.RelativeTimeFormat>();

function getRelativeTimeFormatter(locale: string): Intl.RelativeTimeFormat | null {
  if (typeof Intl === "undefined" || typeof Intl.RelativeTimeFormat !== "function") {
    return null;
  }
  const cacheKey = locale.trim() || "en-US";
  const cached = rtfCache.get(cacheKey);
  if (cached) return cached;

  let created: Intl.RelativeTimeFormat;
  try {
    created = new Intl.RelativeTimeFormat(cacheKey, {
      numeric: "auto",
      style: "narrow",
    });
  } catch {
    if (cacheKey.toLowerCase().startsWith("zh")) {
      return null;
    }
    const fallbackCached = rtfCache.get("en-US");
    if (fallbackCached) return fallbackCached;
    try {
      created = new Intl.RelativeTimeFormat("en-US", {
        numeric: "auto",
        style: "narrow",
      });
    } catch {
      // intentional-fallback: best-effort lookup failed; absence is a valid fallback
      return null;
    }
  }

  if (rtfCache.size >= RTF_CACHE_MAX) {
    const oldestKey = rtfCache.keys().next().value;
    if (oldestKey !== undefined) {
      rtfCache.delete(oldestKey);
    }
  }
  rtfCache.set(cacheKey, created);
  return created;
}

function formatRelativeTimeFallback(
  unit: "now" | "second" | "minute" | "hour" | "day",
  amount: number,
  isZh: boolean,
): string {
  switch (unit) {
    case "now":
      return isZh ? "刚刚" : "now";
    case "second":
      return isZh ? `${amount}秒前` : `${amount}s`;
    case "minute":
      return isZh ? `${amount}分钟前` : `${amount}m`;
    case "hour":
      return isZh ? `${amount}小时前` : `${amount}h`;
    case "day":
      return isZh ? `${amount}天前` : `${amount}d`;
  }
}

/**
 * Formats an ISO timestamp as a concise localized relative string via `Intl.RelativeTimeFormat`,
 * falling back to localized strings (e.g. Android Hermes without `Intl.RelativeTimeFormat`)
 * and `YYYY-MM-DD` beyond `maxRelativeDays` (default 14) or when parsing fails.
 */
export function formatRelativeTime(
  isoDate: string,
  options?: FormatRelativeTimeOptions,
): string {
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) {
    return isoDate;
  }
  const nowMs = options?.nowMs ?? Date.now();
  const maxRelativeDays = options?.maxRelativeDays ?? 14;
  const locale = options?.locale ?? "en-US";
  const isZh = locale.trim().toLowerCase().startsWith("zh");
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  const rtf = getRelativeTimeFormatter(locale);

  if (diffSec < 15) {
    return rtf ? rtf.format(0, "second") : formatRelativeTimeFallback("now", 0, isZh);
  }
  if (diffSec < 60) {
    return rtf ? rtf.format(-diffSec, "second") : formatRelativeTimeFallback("second", diffSec, isZh);
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return rtf ? rtf.format(-diffMin, "minute") : formatRelativeTimeFallback("minute", diffMin, isZh);
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return rtf ? rtf.format(-diffHour, "hour") : formatRelativeTimeFallback("hour", diffHour, isZh);
  }
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < maxRelativeDays) {
    return rtf ? rtf.format(-diffDay, "day") : formatRelativeTimeFallback("day", diffDay, isZh);
  }
  return /^\d{4}-\d{2}-\d{2}/.test(isoDate)
    ? isoDate.slice(0, 10)
    : formatLocalIsoDate(new Date(parsed));
}

/**
 * Daily calendar formatting SSOT shared by Web, Desktop, and Native-First Mobile.
 *
 * Every helper here is pure, IO-free, timezone-independent for `YYYY-MM-DD` inputs (weekday
 * indices are derived from the local calendar triple, never from UTC offsets), and backed by
 * explicit lookup tables instead of `Intl`/ICU so Android Hermes, iOS JSC, and V8 emit
 * byte-identical strings for the same date + locale.
 */

const DAILY_WEEKDAY_SHORT_EN = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

const DAILY_WEEKDAY_LONG_EN = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const DAILY_WEEKDAY_SHORT_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

const DAILY_WEEKDAY_LONG_ZH = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
] as const;

const DAILY_MONTH_SHORT_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const DAILY_MONTH_LONG_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** Calendar parts resolved from a strict `YYYY-MM-DD` Daily date. */
export interface DailyCalendarParts {
  readonly isoDate: string;
  readonly year: number;
  readonly monthIndex0: number;
  readonly dayOfMonth: number;
  readonly weekdayIndex: number;
}

/** Returns true when a locale tag is Chinese (`zh`, `zh-CN`, `zh-Hans-CN`, ...). */
export function isZhLikeLocale(locale: string): boolean {
  return locale.trim().toLowerCase().startsWith("zh");
}

function normalizeWeekdayIndex(weekdayIndex: number): number {
  const floored = Number.isFinite(weekdayIndex) ? Math.floor(weekdayIndex) : 0;
  return ((floored % 7) + 7) % 7;
}

function normalizeMonthIndex0(monthIndex0: number): number {
  const floored = Number.isFinite(monthIndex0) ? Math.floor(monthIndex0) : 0;
  return ((floored % 12) + 12) % 12;
}

/**
 * Resolves strict `YYYY-MM-DD` calendar parts (including weekday index) or `null` when invalid.
 */
export function resolveDailyCalendarParts(isoDate: string): DailyCalendarParts | null {
  const trimmed = isoDate.trim().slice(0, 10);
  const parsed = parseLocalIsoDate(trimmed);
  if (!parsed) return null;
  return {
    isoDate: trimmed,
    year: parsed.getFullYear(),
    monthIndex0: parsed.getMonth(),
    dayOfMonth: parsed.getDate(),
    weekdayIndex: parsed.getDay(),
  };
}

/**
 * Shifts a strict `YYYY-MM-DD` Daily date by whole calendar days, returning `null` when invalid.
 */
export function shiftIsoCalendarDate(isoDate: string, deltaDays: number): string | null {
  const parts = resolveDailyCalendarParts(isoDate);
  if (!parts) return null;
  const safeDelta = Number.isFinite(deltaDays) ? Math.trunc(deltaDays) : 0;
  const shifted = shiftLocalCalendarDate(
    new Date(parts.year, parts.monthIndex0, parts.dayOfMonth),
    safeDelta,
  );
  return formatLocalIsoDate(shifted);
}

export type TaskSchedulePresetId = "today" | "tomorrow" | "next_week";

const DAYS_PER_WEEK = 7;

/**
 * Resolves the target `YYYY-MM-DD` date for a quick task-schedule preset.
 *
 * Single source of truth shared by Web and Native Mobile. `next_week` always means the coming
 * Monday strictly after the reference day (a Monday reference resolves 7 days ahead), never
 * `today + 7`. Invalid reference dates fall back to today's local calendar date.
 */
export function resolveTaskSchedulePresetDate(
  preset: TaskSchedulePresetId,
  referenceDate: string,
): string {
  const referenceParts = resolveDailyCalendarParts(referenceDate);
  const baseIsoDate = referenceParts?.isoDate ?? todayLocalDateString();
  if (preset === "today") {
    return baseIsoDate;
  }
  if (preset === "tomorrow") {
    return shiftIsoCalendarDate(baseIsoDate, 1) ?? baseIsoDate;
  }
  const weekdayIndex =
    (referenceParts ?? resolveDailyCalendarParts(baseIsoDate))?.weekdayIndex ?? 1;
  const daysUntilMonday = ((8 - weekdayIndex) % DAYS_PER_WEEK) || DAYS_PER_WEEK;
  return shiftIsoCalendarDate(baseIsoDate, daysUntilMonday) ?? baseIsoDate;
}

/** Formats a weekday index (`0..6`, Sunday-first) as `周日..周六` / `Sun..Sat`. */
export function formatDailyWeekdayShort(weekdayIndex: number, locale: string): string {
  const index = normalizeWeekdayIndex(weekdayIndex);
  return isZhLikeLocale(locale)
    ? (DAILY_WEEKDAY_SHORT_ZH[index] ?? DAILY_WEEKDAY_SHORT_ZH[0])
    : (DAILY_WEEKDAY_SHORT_EN[index] ?? DAILY_WEEKDAY_SHORT_EN[0]);
}

/** Formats `(year, monthIndex0)` as `2026年12月` / `December 2026`. */
export function formatDailyMonthYearLabel(
  year: number,
  monthIndex0: number,
  locale: string,
): string {
  const safeMonth0 = normalizeMonthIndex0(monthIndex0);
  const safeYear = Number.isFinite(year) ? Math.trunc(year) : 0;
  if (isZhLikeLocale(locale)) return `${safeYear}年${safeMonth0 + 1}月`;
  return `${DAILY_MONTH_LONG_EN[safeMonth0] ?? DAILY_MONTH_LONG_EN[0]} ${safeYear}`;
}

/** Formats `YYYY-MM-DD` as a short month-day string (`12月5日` / `Dec 5`). */
export function formatDailyShortCalendarDate(isoDate: string, locale: string): string {
  const parts = resolveDailyCalendarParts(isoDate);
  if (!parts) return isoDate;
  if (isZhLikeLocale(locale)) return `${parts.monthIndex0 + 1}月${parts.dayOfMonth}日`;
  const month = DAILY_MONTH_SHORT_EN[parts.monthIndex0] ?? DAILY_MONTH_SHORT_EN[0];
  return `${month} ${parts.dayOfMonth}`;
}

/**
 * Formats `YYYY-MM-DD` as the compact Mobile Daily header (`12月8日 · 周二` / `Dec 8 · Tue`).
 */
export function formatDailyHeaderDate(isoDate: string, locale: string): string {
  const parts = resolveDailyCalendarParts(isoDate);
  if (!parts) return isoDate;
  const weekday = formatDailyWeekdayShort(parts.weekdayIndex, locale);
  if (isZhLikeLocale(locale)) {
    return `${parts.monthIndex0 + 1}月${parts.dayOfMonth}日 · ${weekday}`;
  }
  const month = DAILY_MONTH_SHORT_EN[parts.monthIndex0] ?? DAILY_MONTH_SHORT_EN[0];
  return `${month} ${parts.dayOfMonth} · ${weekday}`;
}

/**
 * Formats `YYYY-MM-DD` as the full Daily heading (`2026 年 12 月 8 日 · 星期二` /
 * `Tuesday, Dec 8, 2026`).
 */
export function formatDailyHeading(isoDate: string, locale: string): string {
  const parts = resolveDailyCalendarParts(isoDate);
  if (!parts) return isoDate;
  if (isZhLikeLocale(locale)) {
    const weekday = DAILY_WEEKDAY_LONG_ZH[parts.weekdayIndex] ?? DAILY_WEEKDAY_LONG_ZH[0];
    return `${parts.year} 年 ${parts.monthIndex0 + 1} 月 ${parts.dayOfMonth} 日 · ${weekday}`;
  }
  const weekday = DAILY_WEEKDAY_LONG_EN[parts.weekdayIndex] ?? DAILY_WEEKDAY_LONG_EN[0];
  const month = DAILY_MONTH_SHORT_EN[parts.monthIndex0] ?? DAILY_MONTH_SHORT_EN[0];
  return `${weekday}, ${month} ${parts.dayOfMonth}, ${parts.year}`;
}

/**
 * Formats `YYYY-MM-DD` as the compact Daily heading used in nav popovers (`12/8 周二` / `Tue 12/8`).
 */
export function formatDailyCompactHeading(isoDate: string, locale: string): string {
  const parts = resolveDailyCalendarParts(isoDate);
  if (!parts) return isoDate;
  const weekday = formatDailyWeekdayShort(parts.weekdayIndex, locale);
  const monthDay = `${parts.monthIndex0 + 1}/${parts.dayOfMonth}`;
  return isZhLikeLocale(locale) ? `${monthDay} ${weekday}` : `${weekday} ${monthDay}`;
}

/**
 * Formats an agenda week range `[startIsoDate, endIsoDateExclusive)` with locale-aware
 * compression (`2026 年 12 月 1 日 – 7 日` / `Dec 1 – 7, 2026`).
 */
export function formatDailyWeekRange(
  startIsoDate: string,
  endIsoDateExclusive: string,
  locale: string,
): string {
  const startParts = resolveDailyCalendarParts(startIsoDate);
  const endParts = resolveDailyCalendarParts(endIsoDateExclusive);
  if (!startParts || !endParts) {
    return formatDailyHeading(startIsoDate.slice(0, 10), locale);
  }
  const lastDayIso = shiftIsoCalendarDate(endParts.isoDate, -1);
  const lastParts = lastDayIso ? resolveDailyCalendarParts(lastDayIso) : null;
  if (!lastParts) {
    return formatDailyHeading(startParts.isoDate, locale);
  }
  const sameYear = startParts.year === lastParts.year;
  const sameMonth = sameYear && startParts.monthIndex0 === lastParts.monthIndex0;

  if (isZhLikeLocale(locale)) {
    const startFull = `${startParts.year} 年 ${startParts.monthIndex0 + 1} 月 ${startParts.dayOfMonth} 日`;
    if (sameMonth) return `${startFull} – ${lastParts.dayOfMonth} 日`;
    if (sameYear) {
      return `${startFull} – ${lastParts.monthIndex0 + 1} 月 ${lastParts.dayOfMonth} 日`;
    }
    return `${startFull} – ${lastParts.year} 年 ${lastParts.monthIndex0 + 1} 月 ${lastParts.dayOfMonth} 日`;
  }

  const startShort = `${DAILY_MONTH_SHORT_EN[startParts.monthIndex0] ?? DAILY_MONTH_SHORT_EN[0]} ${startParts.dayOfMonth}`;
  const lastShort = `${DAILY_MONTH_SHORT_EN[lastParts.monthIndex0] ?? DAILY_MONTH_SHORT_EN[0]} ${lastParts.dayOfMonth}`;
  if (sameMonth) return `${startShort} – ${lastParts.dayOfMonth}, ${lastParts.year}`;
  if (sameYear) return `${startShort} – ${lastShort}, ${lastParts.year}`;
  return `${startShort}, ${startParts.year} – ${lastShort}, ${lastParts.year}`;
}
