import { isValidDailyDate } from "./ids.ts";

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

export interface FormatRelativeTimeOptions {
  readonly nowMs?: number | undefined;
  readonly maxRelativeDays?: number | undefined;
  readonly locale?: string | undefined;
}

const rtfCache = new Map<string, Intl.RelativeTimeFormat>();

function getRelativeTimeFormatter(locale: string): Intl.RelativeTimeFormat | null {
  if (typeof Intl === "undefined" || typeof Intl.RelativeTimeFormat !== "function") {
    return null;
  }
  const cached = rtfCache.get(locale);
  if (cached) return cached;
  const created = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
    style: "narrow",
  });
  rtfCache.set(locale, created);
  return created;
}

/**
 * Formats an ISO timestamp as a concise localized relative string via `Intl.RelativeTimeFormat`,
 * falling back to `YYYY-MM-DD` beyond `maxRelativeDays` (default 14) or when parsing fails.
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
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  const rtf = getRelativeTimeFormatter(locale);

  if (diffSec < 15) {
    return rtf ? rtf.format(0, "second") : locale.startsWith("zh") ? "现在" : "now";
  }
  if (diffSec < 60) {
    return rtf ? rtf.format(-diffSec, "second") : `${diffSec}s`;
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return rtf ? rtf.format(-diffMin, "minute") : `${diffMin}m`;
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return rtf ? rtf.format(-diffHour, "hour") : `${diffHour}h`;
  }
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < maxRelativeDays) {
    return rtf ? rtf.format(-diffDay, "day") : `${diffDay}d`;
  }
  return /^\d{4}-\d{2}-\d{2}/.test(isoDate)
    ? isoDate.slice(0, 10)
    : formatLocalIsoDate(new Date(parsed));
}
