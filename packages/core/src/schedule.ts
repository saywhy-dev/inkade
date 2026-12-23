import { formatMinutesAsHm, parseClockTimeHm } from "./dates.ts";
import { assertNever } from "./domain-literals.ts";
import { TASK_SCHEDULE_SLOTS, type TaskScheduleSlot } from "./types/task.ts";

export { TASK_SCHEDULE_SLOTS, type TaskScheduleSlot };

export const TASK_DURATION_MINUTES = [15, 30, 45, 60, 90, 120] as const;

export type TaskDurationMinutes = (typeof TASK_DURATION_MINUTES)[number];

export function slotForScheduledStartMin(startMin: number): TaskScheduleSlot {
  if (startMin < 12 * 60) return TASK_SCHEDULE_SLOTS.byKey.Morning;
  if (startMin < 18 * 60) return TASK_SCHEDULE_SLOTS.byKey.Afternoon;
  return TASK_SCHEDULE_SLOTS.byKey.Evening;
}

export function defaultStartMinForSlot(slot: TaskScheduleSlot): number {
  switch (slot) {
    case TASK_SCHEDULE_SLOTS.byKey.Morning:
      return 9 * 60;
    case TASK_SCHEDULE_SLOTS.byKey.Afternoon:
      return 14 * 60;
    case TASK_SCHEDULE_SLOTS.byKey.Evening:
      return 19 * 60 + 30;
    default:
      return assertNever(slot, "TaskScheduleSlot");
  }
}

export function formatScheduledStartMin(startMin: number): string {
  if (!Number.isFinite(startMin)) return "00:00";
  const clamped = Math.max(0, Math.min(1439, Math.round(startMin)));
  return formatMinutesAsHm(clamped);
}

export function parseScheduledTimeHm(hm: string): number | null {
  return parseClockTimeHm(hm, { allowSingleDigitHour: false, allow2400: false });
}
