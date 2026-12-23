import type { TaskScheduleSlot, TasksQuickAddPreset } from "@inkade/core";
import { buildClearTaskSchedulePatch } from "@inkade/core/pure";
import { shiftDailyDate } from "../dates.ts";
import { TASK_SCHEDULE_SLOTS } from "@inkade/core";

export type SharedSchedulePresetId = TasksQuickAddPreset | "this_week";

export type SharedSchedulePresetLabelKey =
  | "tasks.whenToday"
  | "tasks.whenTonight"
  | "tasks.whenTomorrow"
  | "composer.whenThisWeek"
  | "tasks.whenAnytime";

export interface SharedSchedulePresetMeta {
  readonly id: SharedSchedulePresetId;
  readonly labelKey: SharedSchedulePresetLabelKey;
}

export const SHARED_SCHEDULE_PRESET_META: readonly SharedSchedulePresetMeta[] = [
  { id: "today", labelKey: "tasks.whenToday" },
  { id: "tonight", labelKey: "tasks.whenTonight" },
  { id: "tomorrow", labelKey: "tasks.whenTomorrow" },
  { id: "this_week", labelKey: "composer.whenThisWeek" },
  { id: "anytime", labelKey: "tasks.whenAnytime" },
];

export interface ResolvedSharedSchedulePreset {
  readonly scheduledDate: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
}

export function resolveSharedSchedulePreset(
  preset: SharedSchedulePresetId,
  referenceDate: string,
): ResolvedSharedSchedulePreset {
  if (preset === "anytime") {
    const clear = buildClearTaskSchedulePatch();
    return { scheduledDate: clear.scheduledDate, scheduledSlot: clear.scheduledSlot };
  }
  if (preset === "today") return { scheduledDate: referenceDate, scheduledSlot: null };
  if (preset === "tonight") return { scheduledDate: referenceDate, scheduledSlot: TASK_SCHEDULE_SLOTS.byKey.Evening };
  if (preset === "tomorrow") return { scheduledDate: shiftDailyDate(referenceDate, 1), scheduledSlot: null };
  return { scheduledDate: shiftDailyDate(referenceDate, 3), scheduledSlot: null };
}
