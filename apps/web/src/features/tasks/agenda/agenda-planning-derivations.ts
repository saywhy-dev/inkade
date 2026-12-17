import type { CalendarEventInstance, TaskRecord } from "@inkade/core";
import { formatLocalIsoDate, isTaskCompleted } from "@inkade/core";
import { AGENDA_CONFIG, clampAgendaDurationMin } from "../../shared/task-presenters.ts";
import { shiftDailyDate } from "../../shell/dates.ts";
import type { AgendaProjectionTask } from "./agenda-event-projection.ts";
import { parseAgendaWallClock } from "./agenda-timezone.ts";

/** A multi-day span never paints more than a month of busy dots, even for corrupt data. */
const MAX_SPAN_DAYS = 62;

/**
 * Busy-day index for the Mini Month: every day a scheduled task (or an external meeting) occupies.
 * Multi-day spans expand across their whole range so the month never shows a phantom gap.
 */
export function collectAgendaBusyDates(options: {
  readonly projectionTasks: readonly AgendaProjectionTask[];
  readonly externalEvents: readonly CalendarEventInstance[];
}): ReadonlySet<string> {
  const dates = new Set<string>();
  for (const task of options.projectionTasks) {
    const start = task.scheduledDate;
    if (!start) continue;
    const end = task.scheduledEndDate && task.scheduledEndDate > start ? task.scheduledEndDate : start;
    let cursor = start;
    for (let step = 0; step < MAX_SPAN_DAYS; step += 1) {
      dates.add(cursor);
      if (cursor >= end) break;
      cursor = shiftDailyDate(cursor, 1);
    }
  }
  for (const event of options.externalEvents) {
    const parsed = new Date(event.startAt);
    if (Number.isNaN(parsed.getTime())) continue;
    const day = formatLocalIsoDate(parsed);
    dates.add(day);
    if (!event.allDay) continue;
    const last = new Date(event.endAt);
    // FullCalendar/ICS all-day ends are exclusive, so the last busy day is `end - 1ms`.
    if (Number.isNaN(last.getTime()) || last.getTime() - parsed.getTime() > MAX_SPAN_DAYS * 86_400_000) {
      continue;
    }
    let cursor = shiftDailyDate(day, 1);
    const exclusiveEnd = formatLocalIsoDate(new Date(last.getTime() - 1));
    for (let step = 0; step < MAX_SPAN_DAYS && cursor <= exclusiveEnd; step += 1) {
      dates.add(cursor);
      cursor = shiftDailyDate(cursor, 1);
    }
  }
  return dates;
}

export interface AgendaCapacity {
  /** Minutes already planned for the day (completed tasks excluded). */
  readonly plannedMin: number;
  /** Working-hours span in minutes, floored at one hour so the meter never divides by zero. */
  readonly capacityMin: number;
  /** `0..1`, clamped for the meter width. */
  readonly ratio: number;
  readonly overloaded: boolean;
}

/** Sunsama-style daily load against the configured working hours. */
export function resolveAgendaCapacity(options: {
  readonly plannedMin: number;
  readonly workHoursStart?: string | null | undefined;
  readonly workHoursEnd?: string | null | undefined;
}): AgendaCapacity {
  const startMin = parseAgendaWallClock(options.workHoursStart) ?? 9 * 60;
  const endMin = parseAgendaWallClock(options.workHoursEnd) ?? 18 * 60;
  const capacityMin = Math.max(60, endMin - startMin);
  const plannedMin = Math.max(0, Math.round(options.plannedMin));
  return {
    plannedMin,
    capacityMin,
    ratio: Math.min(1, plannedMin / capacityMin),
    overloaded: plannedMin > capacityMin,
  };
}

/** Planned minutes for one calendar day across projected tasks (completed work is not load). */
export function sumAgendaPlannedMinutes(
  projectionTasks: readonly AgendaProjectionTask[],
  date: string,
): number {
  return projectionTasks.reduce((total, task) => {
    if (task.scheduledDate !== date || task.completed) return total;
    return total + clampAgendaDurationMin(task.durationMin ?? AGENDA_CONFIG.defaultDurationMin);
  }, 0);
}

export interface AgendaPlannedRangeSummary {
  readonly plannedCount: number;
  readonly totalPlannedMin: number;
}

/**
 * Computes Agenda toolbar count and total planned minutes from the exact same visible-range
 * projected task list so both numbers always reflect one scope and filter set.
 */
export function summarizeAgendaPlannedRange(
  visibleTasks: readonly AgendaProjectionTask[],
): AgendaPlannedRangeSummary {
  let plannedCount = 0;
  let totalPlannedMin = 0;
  for (const task of visibleTasks) {
    if (task.completed) continue;
    plannedCount += 1;
    totalPlannedMin += clampAgendaDurationMin(task.durationMin ?? AGENDA_CONFIG.defaultDurationMin);
  }
  return { plannedCount, totalPlannedMin };
}

/**
 * Pool membership: unscheduled work plus overdue work that still has not been planned today.
 * Completed tasks never enter the pool (the grid owns completion, not the backlog).
 */
export function selectAgendaBacklogTasks(
  tasks: readonly TaskRecord[],
  todayDate: string,
): readonly TaskRecord[] {
  return tasks.filter((task) => {
    if (isTaskCompleted(task) || task.trashedAt) return false;
    if (task.scheduledDate === null) return true;
    return task.dueDate !== null && task.dueDate < todayDate;
  });
}

export type AgendaBacklogFilter = "all" | "overdue" | "unscheduled";

function isOverdue(task: { readonly dueDate: string | null }, todayDate: string): boolean {
  return task.dueDate !== null && task.dueDate < todayDate;
}

/** `unscheduled` is defined by the caller (the rail only ever shows unscheduled work). */
export function filterAgendaBacklogTasks<
  T extends {
    readonly dueDate: string | null;
    readonly scheduledDate: string | null;
  },
>(tasks: readonly T[], bucket: AgendaBacklogFilter, todayDate: string): readonly T[] {
  return tasks.filter((task) => {
    if (bucket === "overdue" && !isOverdue(task, todayDate)) return false;
    if (bucket === "unscheduled" && task.scheduledDate !== null) return false;
    return true;
  });
}
