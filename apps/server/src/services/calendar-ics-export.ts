import { Temporal } from "temporal-polyfill";
import { normalizeTaskRecurrenceRruleBody } from "@inkade/core";

import { sanitizeTimeZone } from "./calendar-service-ics.ts";

/** Prodid stamped on every outbound feed so subscribing clients can attribute the payload. */
const INKADE_ICS_PRODID = "-//Inkade//Agenda//EN";

/** Default `VEVENT` length when a scheduled task carries no explicit duration. */
const DEFAULT_ICS_EVENT_DURATION_MIN = 30;

/** RFC 5545 hard limit, in octets, for a single unfolded content line. */
const ICS_LINE_OCTET_LIMIT = 75;

const encoder = new TextEncoder();

/**
 * Structural subset of `CalendarScheduledTaskItem` needed to render a `VEVENT`.
 * Fields are optional so callers may pass a full task projection without remapping.
 */
export interface IcsFeedTaskInput {
  readonly taskId: string;
  readonly title: string;
  readonly taskKey?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  /** Optional inclusive multi-day span end (`YYYY-MM-DD`); RFC 5545 wants an exclusive `DTEND`. */
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly durationMin?: number | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly dueTimeMin?: number | null | undefined;
  readonly completedAt?: string | null | undefined;
  readonly canceledAt?: string | null | undefined;
  readonly recurrenceRule?: string | null | undefined;
}

export interface SerializeTasksToIcsFeedOptions {
  readonly calendarName?: string | undefined;
  readonly timezone?: string | undefined;
  /** Injectable clock for deterministic `DTSTAMP` values in tests. */
  readonly now?: Date | string | number | undefined;
  readonly defaultDurationMin?: number | undefined;
}

/** Escapes RFC 5545 `TEXT` values: backslash, semicolon, comma and newlines. */
function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/**
 * Folds a content line to 75 octets per RFC 5545 §3.1. Continuation lines start with one space
 * and the split never cuts a multi-byte UTF-8 sequence.
 */
function foldIcsLine(line: string): string {
  if (encoder.encode(line).length <= ICS_LINE_OCTET_LIMIT) return line;
  const chunks: string[] = [];
  let current = "";
  let currentOctets = 0;
  let limit = ICS_LINE_OCTET_LIMIT;
  for (const char of line) {
    const octets = encoder.encode(char).length;
    if (currentOctets + octets > limit) {
      chunks.push(current);
      current = "";
      currentOctets = 0;
      limit = ICS_LINE_OCTET_LIMIT - 1;
    }
    current += char;
    currentOctets += octets;
  }
  if (current) chunks.push(current);
  return chunks.join("\r\n ");
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatUtcStamp(instant: Temporal.Instant): string {
  const zoned = instant.toZonedDateTimeISO("UTC");
  return `${zoned.year}${pad2(zoned.month)}${pad2(zoned.day)}T${pad2(zoned.hour)}${pad2(
    zoned.minute,
  )}${pad2(zoned.second)}Z`;
}

function formatDateValue(plain: Temporal.PlainDate): string {
  return `${plain.year}${pad2(plain.month)}${pad2(plain.day)}`;
}

function parseDateValue(raw: string | null | undefined): Temporal.PlainDate | null {
  const trimmed = raw?.trim().slice(0, 10);
  if (!trimmed || !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  try {
    return Temporal.PlainDate.from(trimmed);
  } catch {
    // intentional-fallback: malformed dates are omitted from the feed rather than crashing it
    return null;
  }
}

function resolveInstant(
  date: Temporal.PlainDate,
  startMin: number,
  timezone: string,
): Temporal.Instant {
  const minutesOfDay = Math.max(0, Math.min(24 * 60 - 1, Math.trunc(startMin)));
  return date
    .toPlainDateTime({
      hour: Math.floor(minutesOfDay / 60),
      minute: minutesOfDay % 60,
    })
    .toZonedDateTime(timezone)
    .toInstant();
}

function resolveNowInstant(now: SerializeTasksToIcsFeedOptions["now"]): Temporal.Instant {
  if (now === undefined) return Temporal.Now.instant();
  if (now instanceof Date) return Temporal.Instant.fromEpochMilliseconds(now.getTime());
  if (typeof now === "number") return Temporal.Instant.fromEpochMilliseconds(now);
  return Temporal.Instant.from(now);
}

function resolveStatusLine(task: IcsFeedTaskInput): string {
  if (task.completedAt) return "STATUS:COMPLETED";
  if (task.canceledAt) return "STATUS:CANCELLED";
  return "STATUS:CONFIRMED";
}

interface ResolvedEventTiming {
  readonly allDay: boolean;
  readonly startDate: Temporal.PlainDate;
  /** Exclusive `DTEND;VALUE=DATE` boundary; `null` for timed events. */
  readonly allDayEndDate: Temporal.PlainDate | null;
  readonly startMin: number | null;
  readonly endInstant: Temporal.Instant | null;
}

/**
 * Resolves the exclusive end date of an all-day span. A multi-day task ending on
 * `scheduledEndDate` occupies that whole day, so RFC 5545 `DTEND` is the following day.
 */
function resolveAllDayEndDate(
  startDate: Temporal.PlainDate,
  scheduledEndDate: string | null | undefined,
): Temporal.PlainDate {
  const end = parseDateValue(scheduledEndDate);
  if (end && Temporal.PlainDate.compare(end, startDate) > 0) {
    return end.add({ days: 1 });
  }
  return startDate.add({ days: 1 });
}

function resolveEventTiming(
  task: IcsFeedTaskInput,
  timezone: string,
  defaultDurationMin: number,
): ResolvedEventTiming | null {
  const scheduled = parseDateValue(task.scheduledDate);
  const due = parseDateValue(task.dueDate);
  const startDate = scheduled ?? due;
  if (!startDate) return null;

  const startMin = scheduled
    ? (task.scheduledStartMin ?? null)
    : (task.dueTimeMin ?? null);
  if (startMin === null) {
    return {
      allDay: true,
      startDate,
      allDayEndDate: resolveAllDayEndDate(startDate, task.scheduledEndDate),
      startMin: null,
      endInstant: null,
    };
  }

  const startInstant = resolveInstant(startDate, startMin, timezone);
  const durationMin =
    task.durationMin !== null && task.durationMin !== undefined && task.durationMin > 0
      ? task.durationMin
      : defaultDurationMin;
  const endInstant = startInstant.add({ minutes: durationMin });
  return { allDay: false, startDate, allDayEndDate: null, startMin, endInstant };
}

function buildEventLines(
  task: IcsFeedTaskInput,
  options: {
    readonly timezone: string;
    readonly dtstamp: string;
    readonly defaultDurationMin: number;
  },
): string[] | null {
  const timing = resolveEventTiming(task, options.timezone, options.defaultDurationMin);
  if (!timing) return null;

  const lines: string[] = [
    "BEGIN:VEVENT",
    `UID:task-${task.taskId}@inkade`,
    `DTSTAMP:${options.dtstamp}`,
  ];

  if (timing.allDay) {
    const endDate = timing.allDayEndDate ?? timing.startDate.add({ days: 1 });
    lines.push(
      `DTSTART;VALUE=DATE:${formatDateValue(timing.startDate)}`,
      `DTEND;VALUE=DATE:${formatDateValue(endDate)}`,
    );
  } else {
    lines.push(
      `DTSTART:${formatUtcStamp(resolveInstant(timing.startDate, timing.startMin ?? 0, options.timezone))}`,
      `DTEND:${formatUtcStamp(timing.endInstant as Temporal.Instant)}`,
    );
  }

  lines.push(`SUMMARY:${escapeIcsText(task.title)}`);

  const descriptionParts = [`Inkade ${task.taskKey ?? task.taskId}`];
  const due = parseDateValue(task.dueDate);
  const scheduled = parseDateValue(task.scheduledDate);
  if (due) {
    const sameDay = scheduled !== null && due.equals(scheduled);
    if (!sameDay) descriptionParts.push(`Due: ${due.toString()}`);
  }
  lines.push(`DESCRIPTION:${escapeIcsText(descriptionParts.join("\n"))}`);
  lines.push(resolveStatusLine(task));

  if (task.recurrenceRule) {
    const rruleBody = normalizeTaskRecurrenceRruleBody(task.recurrenceRule);
    if (rruleBody) lines.push(`RRULE:${rruleBody}`);
  }

  lines.push("TRANSP:OPAQUE", "END:VEVENT");
  return lines;
}

/**
 * Serializes principal-scoped scheduled tasks into an RFC 5545 `text/calendar` feed.
 *
 * The serializer is pure (timezone resolution + `DTSTAMP` clock are injectable) and never touches
 * repositories, so scope enforcement stays entirely in `CalendarService.listScheduledTasks`.
 */
export function serializeTasksToIcsFeed(
  tasks: readonly IcsFeedTaskInput[],
  options: SerializeTasksToIcsFeedOptions = {},
): string {
  const timezone = sanitizeTimeZone(options.timezone);
  const calendarName = options.calendarName?.trim() || "Inkade Schedule";
  const defaultDurationMin =
    options.defaultDurationMin && options.defaultDurationMin > 0
      ? options.defaultDurationMin
      : DEFAULT_ICS_EVENT_DURATION_MIN;
  const dtstamp = formatUtcStamp(resolveNowInstant(options.now));

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${INKADE_ICS_PRODID}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    `X-WR-TIMEZONE:${timezone}`,
    "X-PUBLISHED-TTL:PT15M",
  ];

  for (const task of tasks) {
    const eventLines = buildEventLines(task, { timezone, dtstamp, defaultDurationMin });
    if (eventLines) lines.push(...eventLines);
  }
  lines.push("END:VCALENDAR");

  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}
