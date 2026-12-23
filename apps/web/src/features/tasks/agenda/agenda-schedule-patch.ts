import { formatLocalIsoDate, slotForScheduledStartMin } from "@inkade/core";
import { buildClearTaskSchedulePatch } from "@inkade/core/pure";
import { AGENDA_CONFIG, clampAgendaDurationMin } from "../../shared/task-presenters.ts";
import { shiftDailyDate } from "../../shell/dates.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { instantToWallClock } from "./agenda-timezone.ts";

/** Fields the Agenda undo ledger replays. */
export interface AgendaScheduleState {
  readonly scheduledDate: string | null;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledSlot: string | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly priority: string | null;
}

/** Untimed tasks and multi-day spans both project onto FullCalendar's all-day row. */
export function isAgendaTaskAllDay(task: {
  readonly scheduledDate: string | null | undefined;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledStartMin: number | null | undefined;
}): boolean {
  const hasMultiDaySpan = Boolean(
    task.scheduledDate && task.scheduledEndDate && task.scheduledEndDate > task.scheduledDate,
  );
  return (
    task.scheduledStartMin === null || task.scheduledStartMin === undefined || hasMultiDaySpan
  );
}

export function taskScheduleSnapshot(task: AgendaScheduleState): TaskSchedulePatch {
  return {
    scheduledDate: task.scheduledDate,
    scheduledEndDate: task.scheduledEndDate ?? null,
    scheduledSlot: task.scheduledSlot as TaskSchedulePatch["scheduledSlot"],
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
    priority: task.priority as TaskSchedulePatch["priority"],
  };
}

/** The "back to the unscheduled pool" patch: clears date, slot, start time and duration. */
export function resolveAgendaUnschedulePatch(): TaskSchedulePatch {
  return buildClearTaskSchedulePatch();
}

export function isAgendaSchedulePatchEqual(
  left: TaskSchedulePatch | AgendaScheduleState,
  right: TaskSchedulePatch | AgendaScheduleState,
): boolean {
  return (
    (left.scheduledDate ?? null) === (right.scheduledDate ?? null) &&
    (left.scheduledEndDate ?? null) === (right.scheduledEndDate ?? null) &&
    (left.scheduledSlot ?? null) === (right.scheduledSlot ?? null) &&
    (left.scheduledStartMin ?? null) === (right.scheduledStartMin ?? null) &&
    (left.durationMin ?? null) === (right.durationMin ?? null)
  );
}

function isLocalMidnight(date: Date): boolean {
  return (
    date.getHours() === 0 &&
    date.getMinutes() === 0 &&
    date.getSeconds() === 0 &&
    date.getMilliseconds() === 0
  );
}

function resolveAllDaySpan(
  start: Date,
  end: Date | null,
  timeZone: string | null | undefined,
): { readonly scheduledDate: string; readonly scheduledEndDate: string | null } | null {
  const hasValidEnd = end instanceof Date && !Number.isNaN(end.getTime());
  // FullCalendar emits browser-local midnights for all-day bars; honor those civil dates directly
  // so dragging/resizing in a non-UTC browser never shifts a UTC task by a day.
  if (isLocalMidnight(start) && (!hasValidEnd || isLocalMidnight(end))) {
    const scheduledDate = formatLocalIsoDate(start);
    let scheduledEndDate: string | null = null;
    if (hasValidEnd) {
      const inclusiveEnd = shiftDailyDate(formatLocalIsoDate(end), -1);
      if (inclusiveEnd > scheduledDate) scheduledEndDate = inclusiveEnd;
    }
    return { scheduledDate, scheduledEndDate };
  }
  const wall = instantToWallClock(start, timeZone);
  if (!wall) return null;
  let scheduledEndDate: string | null = null;
  if (hasValidEnd) {
    const endWall = instantToWallClock(end, timeZone);
    if (endWall) {
      const inclusiveEnd =
        endWall.startMin === 0 ? shiftDailyDate(endWall.date, -1) : endWall.date;
      if (inclusiveEnd > wall.date) scheduledEndDate = inclusiveEnd;
    }
  }
  return { scheduledDate: wall.date, scheduledEndDate };
}

/**
 * Grid Date → task wall clock. The grid reports browser-local instants, but a task stores its
 * schedule in its own timezone, so the patch must be written in the task's clock to keep the
 * absolute instant stable for users who schedule across zones.
 */
export function resolveAgendaDropPatch(options: {
  readonly eventStart: Date | null | undefined;
  readonly eventEnd: Date | null | undefined;
  readonly allDay: boolean;
  readonly fallbackDurationMin: number | null | undefined;
  readonly timeZone: string | null | undefined;
}): TaskSchedulePatch | null {
  const start = options.eventStart ?? null;
  if (!(start instanceof Date) || Number.isNaN(start.getTime())) return null;
  if (options.allDay) {
    const span = resolveAllDaySpan(start, options.eventEnd ?? null, options.timeZone);
    if (!span) return null;
    return {
      scheduledDate: span.scheduledDate,
      scheduledEndDate: span.scheduledEndDate,
      scheduledStartMin: null,
      scheduledSlot: null,
    };
  }
  const wall = instantToWallClock(start, options.timeZone);
  if (!wall) return null;
  const startMin = Math.max(0, Math.min(AGENDA_CONFIG.maxStartMinOfDay, wall.startMin));
  const rawDuration =
    options.eventEnd instanceof Date && !Number.isNaN(options.eventEnd.getTime())
      ? Math.round((options.eventEnd.getTime() - start.getTime()) / 60_000)
      : options.fallbackDurationMin;
  return {
    scheduledDate: wall.date,
    scheduledStartMin: startMin,
    scheduledSlot: slotForScheduledStartMin(startMin),
    durationMin: clampAgendaDurationMin(rawDuration),
  };
}

/** Duration preset chips (`15m / 30m / 45m / 1h / 2h`) in minutes. */
export const AGENDA_DURATION_STEPS: readonly number[] = [15, 30, 45, 60, 120] as const;

export function resolveAgendaDurationStepPatch(durationMin: number): TaskSchedulePatch {
  return { durationMin: clampAgendaDurationMin(durationMin) };
}
