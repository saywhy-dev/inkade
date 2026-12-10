import type { TaskScheduleSlot } from "@inkade/core";
import { getTodayDailyDate, shiftDailyDate } from "../../features/shell/dates.ts";
import { parseCaptureTags } from "../../features/capture/quick-capture-core.ts";

export interface ComposerSchedulePreset {
  readonly scheduledDate: string;
  readonly scheduledSlot: TaskScheduleSlot | "";
}

export type ComposerSchedulePresetId = "today" | "tonight" | "tomorrow" | "this_week" | "anytime";

/** Resolves the Linear-style today / tonight / tomorrow / this week / anytime schedule presets. */
export function resolveSchedulePreset(preset: ComposerSchedulePresetId): ComposerSchedulePreset {
  const today = getTodayDailyDate();
  if (preset === "anytime") return { scheduledDate: "", scheduledSlot: "" };
  if (preset === "today") return { scheduledDate: today, scheduledSlot: "today" };
  if (preset === "tonight") return { scheduledDate: today, scheduledSlot: "evening" };
  if (preset === "tomorrow") return { scheduledDate: shiftDailyDate(today, 1), scheduledSlot: "today" };
  return { scheduledDate: shiftDailyDate(today, 3), scheduledSlot: "today" };
}

export function mergeTagText(existing: string, next: string): string {
  const current = parseCaptureTags(existing);
  if (current.some((tag) => tag.toLowerCase() === next.trim().toLowerCase())) return existing;
  return [...current, next.trim()].join(", ");
}

export function removeTagText(existing: string, remove: string): string {
  return parseCaptureTags(existing)
    .filter((tag) => tag.toLowerCase() !== remove.trim().toLowerCase())
    .join(", ");
}
