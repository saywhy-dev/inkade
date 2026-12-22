import {
  resolveTaskSchedulePresetDate,
  type ProjectId,
  type TaskPriority,
  type TaskRecurrenceRule,
  type TaskScheduleSlot,
  type WorkflowStateId,
} from "@inkade/core";
import { buildClearTaskSchedulePatch } from "@inkade/core/pure";
import { formatTimestamp } from "../shell/dates.ts";

export interface TaskScheduleValue {
  readonly scheduledDate: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin?: number | null | undefined;
  readonly durationMin: number | null;
  readonly priority: TaskPriority | null;
  readonly recurrenceRule: TaskRecurrenceRule | null;
  readonly dueDate?: string | null | undefined;
}

export interface TaskSchedulePatch {
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly durationMin?: number | null | undefined;
  readonly priority?: TaskPriority | null | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly orderKey?: string | undefined;
}

export const START_TIME_PRESETS: readonly number[] = [9 * 60, 14 * 60, 19 * 60 + 30];

export interface SchedulePresetDescriptor {
  readonly id: "today" | "tomorrow" | "next_week" | "anytime";
  readonly labelKey:
    | "tasks.whenToday"
    | "tasks.whenTomorrow"
    | "tasks.whenNextWeek"
    | "tasks.whenAnytime";
  readonly batchLabelKey:
    | "tasks.batchMoveToday"
    | "tasks.batchMoveTomorrow"
    | "tasks.batchMoveAnytime";
  readonly targetDate: string | null;
  readonly dateLabel?: string | undefined;
  readonly patch: TaskSchedulePatch;
}

function formatMonthDayLabel(ymd: string): string {
  return formatTimestamp(`${ymd}T12:00:00`, { variant: "month-day" });
}

export function buildQuickSchedulePresets(
  todayStr: string,
  _currentSlot: TaskScheduleSlot | null,
): readonly SchedulePresetDescriptor[] {
  const tomorrowDate = resolveTaskSchedulePresetDate("tomorrow", todayStr);
  const nextWeekDate = resolveTaskSchedulePresetDate("next_week", todayStr);

  return [
    {
      id: "today",
      labelKey: "tasks.whenToday",
      batchLabelKey: "tasks.batchMoveToday",
      targetDate: todayStr,
      dateLabel: formatMonthDayLabel(todayStr),
      patch: {
        scheduledDate: todayStr,
      },
    },
    {
      id: "tomorrow",
      labelKey: "tasks.whenTomorrow",
      batchLabelKey: "tasks.batchMoveTomorrow",
      targetDate: tomorrowDate,
      dateLabel: formatMonthDayLabel(tomorrowDate),
      patch: {
        scheduledDate: tomorrowDate,
      },
    },
    {
      id: "next_week",
      labelKey: "tasks.whenNextWeek",
      batchLabelKey: "tasks.batchMoveTomorrow",
      targetDate: nextWeekDate,
      dateLabel: formatMonthDayLabel(nextWeekDate),
      patch: {
        scheduledDate: nextWeekDate,
      },
    },
    {
      id: "anytime",
      labelKey: "tasks.whenAnytime",
      batchLabelKey: "tasks.batchMoveAnytime",
      targetDate: null,
      patch: buildClearTaskSchedulePatch(),
    },
  ];
}
