import { slotForScheduledStartMin } from "@inkade/core";
import { AGENDA_CONFIG, clampAgendaDurationMin } from "../../shared/task-presenters.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { instantToWallClock } from "./agenda-timezone.ts";

/** Fields the Agenda undo ledger replays. */
export interface AgendaScheduleState {
  readonly scheduledDate: string | null;
  readonly scheduledSlot: string | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly priority: string | null;
}

export function taskScheduleSnapshot(task: AgendaScheduleState): TaskSchedulePatch {
  return {
    scheduledDate: task.scheduledDate,
    scheduledSlot: task.scheduledSlot as TaskSchedulePatch["scheduledSlot"],
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
    priority: task.priority as TaskSchedulePatch["priority"],
  };
}

/** The "back to the unscheduled pool" patch: clears date, slot, start time and duration. */
export function resolveAgendaUnschedulePatch(): TaskSchedulePatch {
  return {
    scheduledDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
  };
}

export function isAgendaSchedulePatchEqual(
  left: TaskSchedulePatch | AgendaScheduleState,
  right: TaskSchedulePatch | AgendaScheduleState,
): boolean {
  return (
    (left.scheduledDate ?? null) === (right.scheduledDate ?? null) &&
    (left.scheduledSlot ?? null) === (right.scheduledSlot ?? null) &&
    (left.scheduledStartMin ?? null) === (right.scheduledStartMin ?? null) &&
    (left.durationMin ?? null) === (right.durationMin ?? null)
  );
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
  const wall = instantToWallClock(start, options.timeZone);
  if (!wall) return null;
  if (options.allDay) {
    return { scheduledDate: wall.date, scheduledStartMin: null, scheduledSlot: null };
  }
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
