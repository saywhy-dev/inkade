import type { TaskPriority } from "@inkade/core";

export interface TaskPriorityPickerOption {
  readonly priority: TaskPriority;
  readonly shortcut: string;
}

/** Linear-style priority options with single-digit keyboard shortcuts for quick assignment. */
export const TASK_PRIORITY_PICKER_OPTIONS: readonly TaskPriorityPickerOption[] = [
  { priority: "p1", shortcut: "1" },
  { priority: "p2", shortcut: "2" },
  { priority: "p3", shortcut: "3" },
  { priority: "p4", shortcut: "4" },
  { priority: "none", shortcut: "0" },
];

/** Linear-style single-key priority cycle: P1 → P2 → P3 → P4 → None → P1. */
const TASK_PRIORITY_CYCLE: readonly TaskPriority[] = TASK_PRIORITY_PICKER_OPTIONS.map(
  (option) => option.priority,
);

export function cycleTaskPriority(current: TaskPriority | null | undefined): TaskPriority {
  const resolved = current ?? "none";
  const index = TASK_PRIORITY_CYCLE.indexOf(resolved);
  const nextIndex = index < 0 ? 0 : (index + 1) % TASK_PRIORITY_CYCLE.length;
  return TASK_PRIORITY_CYCLE[nextIndex] ?? "p1";
}
