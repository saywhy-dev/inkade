/**
 * Agenda timezone bridge.
 *
 * A task stores its schedule as a wall clock (`scheduledDate` + `scheduledStartMin`) in the task's
 * own IANA `timezone`. FullCalendar works in the browser's local timezone, so the projection must
 * convert wall clock → instant (and back when a drag writes a new schedule). Everything here is
 * pure and guarded: an unsupported identifier degrades to local wall clock instead of throwing.
 */

const ISO_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_RE = /^(\d{1,2}):(\d{2})$/;

export interface AgendaWallClock {
  readonly date: string;
  readonly startMin: number;
}

function readYmdParts(ymd: string): { readonly year: number; readonly month: number; readonly day: number } | null {
  const match = ISO_YMD_RE.exec(ymd.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/** `"09:00"` → `540`; `null` for anything unparseable. */
export function parseAgendaWallClock(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = CLOCK_RE.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function isAgendaTimeZoneSupported(timeZone: string | null | undefined): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    // intentional-fallback: probing an IANA id must not throw inside render/projection.
    return false;
  }
}

function formatParts(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour") % 24,
    minute: read("minute"),
    second: read("second"),
  };
}

function timeZoneOffsetMs(instantMs: number, timeZone: string): number {
  const parts = formatParts(new Date(instantMs), timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - instantMs;
}

/**
 * Interprets `ymd` + `startMin` as a wall clock in `timeZone` and returns the matching instant.
 * A second offset pass absorbs DST transitions; invalid zones fall back to local wall clock.
 */
export function zonedWallClockToInstant(
  ymd: string,
  startMin: number,
  timeZone: string | null | undefined,
): Date {
  const parts = readYmdParts(ymd);
  const safeMin = Number.isFinite(startMin) ? Math.max(0, Math.round(startMin)) : 0;
  const hours = Math.floor(safeMin / 60);
  const minutes = safeMin % 60;
  if (!parts) return new Date(Number.NaN);
  if (!isAgendaTimeZoneSupported(timeZone) || !timeZone) {
    return new Date(parts.year, parts.month - 1, parts.day, hours, minutes, 0, 0);
  }
  const base = Date.UTC(parts.year, parts.month - 1, parts.day, hours, minutes, 0, 0);
  const firstGuess = base - timeZoneOffsetMs(base, timeZone);
  const exact = base - timeZoneOffsetMs(firstGuess, timeZone);
  return new Date(exact);
}

/** The wall clock a browser-local instant corresponds to inside `timeZone`. */
export function instantToWallClock(
  instant: Date,
  timeZone: string | null | undefined,
): AgendaWallClock | null {
  if (Number.isNaN(instant.getTime())) return null;
  if (!isAgendaTimeZoneSupported(timeZone) || !timeZone) {
    return {
      date: `${String(instant.getFullYear()).padStart(4, "0")}-${String(instant.getMonth() + 1).padStart(2, "0")}-${String(instant.getDate()).padStart(2, "0")}`,
      startMin: instant.getHours() * 60 + instant.getMinutes(),
    };
  }
  const parts = formatParts(instant, timeZone);
  return {
    date: `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`,
    startMin: parts.hour * 60 + parts.minute,
  };
}

/** The user's own IANA zone, or `UTC` when the runtime cannot report one. */
export function resolveUserTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isAgendaTimeZoneSupported(zone) ? zone : "UTC";
  } catch {
    // intentional-fallback: browsers without Intl zone data project in UTC.
    return "UTC";
  }
}
