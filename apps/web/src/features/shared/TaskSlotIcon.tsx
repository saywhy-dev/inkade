import type { TaskScheduleSlot } from "@inkade/core";
import { cn } from "@inkade/ui";
import { ClockIcon, MoonIcon, SunIcon } from "@inkade/ui/icons";
import type React from "react";
import { TASK_SCHEDULE_SLOTS } from "@inkade/core";

export interface TaskSlotIconProps {
  readonly slot: TaskScheduleSlot;
  readonly className?: string | undefined;
}

/**
 * Canonical schedule-slot icon shared by task cards, kanban cards,
 * quick-add preview badges, and schedule controls.
 */
export function TaskSlotIcon({
  slot,
  className,
}: TaskSlotIconProps): React.ReactElement {
  if (slot === TASK_SCHEDULE_SLOTS.byKey.Morning) {
    return <SunIcon className={cn("size-3 shrink-0 text-amber-500", className)} />;
  }
  if (slot === TASK_SCHEDULE_SLOTS.byKey.Evening) {
    return <MoonIcon className={cn("size-3 shrink-0 text-indigo-500", className)} />;
  }
  return <ClockIcon className={cn("size-3 shrink-0 text-sky-500", className)} />;
}
