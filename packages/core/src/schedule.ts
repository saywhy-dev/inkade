import { formatMinutesAsHm, parseClockTimeHm } from "./dates.ts";

export const TASK_SCHEDULE_SLOTS = [
  "today",
  "morning",
  "afternoon",
  "evening",
] as const;

export type TaskScheduleSlot = (typeof TASK_SCHEDULE_SLOTS)[number];

export const TASK_DURATION_MINUTES = [15, 30, 45, 60, 90, 120] as const;

export type TaskDurationMinutes = (typeof TASK_DURATION_MINUTES)[number];

export function slotForScheduledStartMin(startMin: number): TaskScheduleSlot {
  if (startMin < 720) return "morning";
  if (startMin < 1080) return "afternoon";
  return "evening";
}

export function defaultStartMinForSlot(slot: TaskScheduleSlot): number {
  switch (slot) {
    case "morning":
      return 9 * 60;
    case "afternoon":
      return 14 * 60;
    case "evening":
      return 19 * 60 + 30;
    case "today":
    default:
      return 9 * 60;
  }
}

export function formatScheduledStartMin(startMin: number): string {
  const safeMin = Number.isFinite(startMin) ? startMin : 0;
  return formatMinutesAsHm(Math.max(0, Math.min(1439, Math.round(safeMin))));
}

export function parseScheduledTimeHm(hm: string): number | null {
  return parseClockTimeHm(hm, { allowSingleDigitHour: false, allow2400: false });
}
