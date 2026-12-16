import type { BusinessHoursInput, ViewOptions } from "@fullcalendar/react";
import { AGENDA_CONFIG } from "../../shared/task-presenters.ts";

/**
 * The six enterprise Agenda views. Everything outside this module (toolbars,
 * keyboard map, projection helpers, persistence) reads the union, so adding a
 * seventh view is a one-file change.
 */
export type AgendaCalendarViewType =
  | "timeGridDay"
  | "timeGridThreeDay"
  | "timeGridWorkWeek"
  | "timeGridWeek"
  | "dayGridMonth"
  | "listWeek";

export const AGENDA_CALENDAR_VIEW_TYPES: readonly AgendaCalendarViewType[] = [
  "timeGridDay",
  "timeGridThreeDay",
  "timeGridWorkWeek",
  "timeGridWeek",
  "dayGridMonth",
  "listWeek",
] as const;

export type AgendaViewLabelKey =
  | "tasks.agendaDayView"
  | "tasks.agendaThreeDayView"
  | "tasks.agendaWorkWeekView"
  | "tasks.agendaWeekView"
  | "tasks.agendaMonthView"
  | "tasks.agendaListView";

export const AGENDA_VIEW_LABEL_KEYS: Readonly<Record<AgendaCalendarViewType, AgendaViewLabelKey>> = {
  timeGridDay: "tasks.agendaDayView",
  timeGridThreeDay: "tasks.agendaThreeDayView",
  timeGridWorkWeek: "tasks.agendaWorkWeekView",
  timeGridWeek: "tasks.agendaWeekView",
  dayGridMonth: "tasks.agendaMonthView",
  listWeek: "tasks.agendaListView",
};

/**
 * Custom FullCalendar v7 view definitions. `timeGrid` / `dayGrid` / `list` are
 * the stock view types shipped by the MIT plugins; the custom entries only add
 * a duration/window on top of them.
 */
export const AGENDA_CALENDAR_VIEWS: Readonly<Record<AgendaCalendarViewType, ViewOptions>> = {
  timeGridDay: { type: "timeGrid", duration: { days: 1 } },
  timeGridThreeDay: { type: "timeGrid", duration: { days: 3 } },
  timeGridWorkWeek: { type: "timeGrid", duration: { weeks: 1 }, weekends: false },
  timeGridWeek: { type: "timeGrid", duration: { weeks: 1 } },
  dayGridMonth: { type: "dayGrid", duration: { months: 1 } },
  listWeek: { type: "list", duration: { weeks: 1 } },
};

/** Every event kind the Agenda grid can render (tasks, meetings, virtual recurrences). */
export type AgendaEventKind = "task" | "external" | "task_recurrence_preview";

export interface AgendaEventClassInput {
  readonly kind: AgendaEventKind;
  readonly allDay?: boolean | undefined;
  readonly completed?: boolean | undefined;
}

const AGENDA_EVENT_KIND_CLASS: Readonly<Record<AgendaEventKind, string>> = {
  task: "inkade-fc-task-event",
  external: "inkade-fc-external-event",
  task_recurrence_preview: "inkade-fc-recurrence-preview",
};

/**
 * Single source for the CSS contract each event kind renders with. The
 * projection writes this list onto the FullCalendar `EventInput` and the card
 * derives it from its model, so adding a kind only changes this table.
 */
export function resolveAgendaEventClassNames(input: AgendaEventClassInput): string {
  const classes = [AGENDA_EVENT_KIND_CLASS[input.kind]];
  if (input.kind === "task" && input.allDay) classes.push("inkade-fc-untimed-event");
  if (input.kind === "task" && input.completed) classes.push("inkade-fc-task-completed");
  return classes.join(" ");
}

export type AgendaSlotDensity = "compact" | "standard" | "comfortable";

export interface AgendaSlotDensitySpec {
  /** FullCalendar `slotMinHeight`; `fullcalendar.css` mirrors it as `--agenda-slot-h`. */
  readonly slotMinHeight: number;
  readonly slotDuration: string;
  readonly snapDuration: string;
}

/**
 * Single geometry table for the time grid. `fullcalendar.css` renders one
 * `--agenda-slot-h` per density from these exact numbers, so the axis, the
 * lanes and FullCalendar's own slot measurement never disagree.
 */
export const AGENDA_SLOT_DENSITY_CONFIG: Readonly<
  Record<AgendaSlotDensity, AgendaSlotDensitySpec>
> = {
  compact: { slotMinHeight: 16, slotDuration: "00:30:00", snapDuration: "00:15:00" },
  standard: { slotMinHeight: 22, slotDuration: "00:15:00", snapDuration: "00:15:00" },
  comfortable: { slotMinHeight: 30, slotDuration: "00:15:00", snapDuration: "00:15:00" },
};

const AGENDA_DEFAULT_WORK_HOURS = { start: "09:00", end: "18:00" } as const;

/**
 * How far above the first working hour the grid opens. Scrolling to
 * `workHoursStart - 30m` keeps the first working-hour label well clear of the
 * scroll viewport's top edge instead of letting it be clipped in half.
 */
export const AGENDA_SCROLL_LEAD_IN_MIN = 30;

/** Blocks up to this length render on a single compact line. */
const AGENDA_COMPACT_BLOCK_MAX_MIN = 30;

/** Blocks at least this long get the second (time + duration) line. */
const AGENDA_ROOMY_BLOCK_MIN_MIN = 45;

const CLOCK_RE = /^(\d{1,2}):(\d{2})$/;

/** Parses `"9:00"` / `"09:00"` into minutes past midnight, or `null`. */
function parseAgendaClockMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = CLOCK_RE.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** Formats minutes past midnight as `HH:MM` (24h, never locale dependent). */
export function formatAgendaClockMinutes(minutes: number): string {
  const total = Number.isFinite(minutes) ? Math.round(minutes) : 0;
  const clamped = Math.max(0, Math.min(24 * 60 - 1, total));
  const hours = Math.floor(clamped / 60);
  const mins = clamped % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

/** Minutes past midnight for a local `Date`. */
export function getAgendaMinutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

function resolveClockMinutes(value: string | null | undefined, fallback: string): number {
  return parseAgendaClockMinutes(value) ?? parseAgendaClockMinutes(fallback) ?? 0;
}

/**
 * FullCalendar scroll anchor that gives the first working hour 30 minutes of
 * clearance, e.g. `09:00` → `08:30:00`.
 */
export function computeAgendaScrollTime(
  workHoursStart: string,
  leadInMin: number = AGENDA_SCROLL_LEAD_IN_MIN,
): string {
  const startMin = resolveClockMinutes(workHoursStart, AGENDA_DEFAULT_WORK_HOURS.start);
  const leadIn = Number.isFinite(leadInMin) ? Math.max(0, Math.round(leadInMin)) : 0;
  const anchorMin = Math.max(0, startMin - leadIn);
  return `${formatAgendaClockMinutes(anchorMin)}:00`;
}

export interface AgendaBusinessHoursInput {
  readonly workHoursStart?: string | null | undefined;
  readonly workHoursEnd?: string | null | undefined;
  readonly includeWeekends?: boolean | undefined;
}

/** Maps Agenda working-hour preferences onto FullCalendar's `businessHours`. */
export function buildAgendaBusinessHours(input: AgendaBusinessHoursInput = {}): BusinessHoursInput {
  const startMin = resolveClockMinutes(input.workHoursStart, AGENDA_DEFAULT_WORK_HOURS.start);
  const endMin = Math.max(
    startMin,
    resolveClockMinutes(input.workHoursEnd, AGENDA_DEFAULT_WORK_HOURS.end),
  );
  return [
    {
      daysOfWeek: input.includeWeekends ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5],
      startTime: formatAgendaClockMinutes(startMin),
      endTime: formatAgendaClockMinutes(endMin),
    },
  ];
}

export function resolveAgendaSlotDensity(value: string | null | undefined): AgendaSlotDensity {
  return value === "compact" || value === "comfortable" ? value : "standard";
}

export function getAgendaSlotDensitySpec(density: string | null | undefined): AgendaSlotDensitySpec {
  return AGENDA_SLOT_DENSITY_CONFIG[resolveAgendaSlotDensity(density)];
}

/** Views that render exactly one calendar day (used for toolbar wording). */
export function isSingleDayAgendaView(view: AgendaCalendarViewType): boolean {
  return view === "timeGridDay";
}

export type AgendaEventCardLayout = "compact" | "roomy";

/**
 * Short blocks (<= 30m) must stay legible on one line; from 45m up there is room
 * for a second meta line.
 */
export function resolveAgendaEventCardLayout(
  durationMin: number | null | undefined,
  allDay: boolean = false,
): AgendaEventCardLayout {
  if (allDay) return "compact";
  if (durationMin === null || durationMin === undefined || !Number.isFinite(durationMin)) {
    return "roomy";
  }
  const value = Math.max(0, Math.round(durationMin));
  if (value <= AGENDA_COMPACT_BLOCK_MAX_MIN) return "compact";
  return value >= AGENDA_ROOMY_BLOCK_MIN_MIN ? "roomy" : "compact";
}

/**
 * Guards `Intl` against invalid IANA identifiers up front, so no formatter call
 * ever throws inside render and silently drops the secondary time zone.
 */
function isAgendaTimeZoneSupported(timeZone: string | null | undefined): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    // intentional-fallback: an invalid IANA identifier must degrade to "no secondary zone" instead
    // of throwing inside render; the catch is the probe itself, not a swallowed error path.
    return false;
  }
}

/** `09:00`-style hour of `date` in `timeZone`, or `null` when unsupported. */
export function formatAgendaHourInTimeZone(date: Date, timeZone: string): string | null {
  if (!isAgendaTimeZoneSupported(timeZone)) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const hour = parts.find((part) => part.type === "hour")?.value;
  const minute = parts.find((part) => part.type === "minute")?.value;
  if (!hour || !minute) return null;
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

/** `UTC+8` / `UTC-5:30` style offset label, or `null` when unsupported. */
export function formatAgendaTimeZoneOffsetLabel(
  timeZone: string,
  at: Date = new Date(),
): string | null {
  if (!isAgendaTimeZoneSupported(timeZone)) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "shortOffset",
  }).formatToParts(at);
  const raw = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  if (!raw) return null;
  const normalized = raw.replace(/^GMT/i, "UTC");
  return normalized === "UTC" ? "UTC+0" : normalized;
}

/** Minutes between two `Date`s, floored at Agenda's minimum block. */
export function computeAgendaDurationMin(
  start: Date | null,
  end: Date | null,
  fallbackMin: number = AGENDA_CONFIG.defaultDurationMin,
): number {
  if (!start || !end) return fallbackMin;
  const raw = Math.round((end.getTime() - start.getTime()) / 60_000);
  return Math.max(AGENDA_CONFIG.minDurationMin, Math.min(AGENDA_CONFIG.maxDurationMin, raw));
}
