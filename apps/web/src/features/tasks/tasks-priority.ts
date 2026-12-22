import type { TaskPriority } from "@inkade/core";
import { TASK_PRIORITY_META } from "../shared/task-presenters.ts";

/** Linear-style single-key priority cycle: P1 → P2 → P3 → P4 → None → P1. */
const TASK_PRIORITY_CYCLE: readonly TaskPriority[] = TASK_PRIORITY_META.map(
  (option) => option.priority,
);

export function cycleTaskPriority(current: TaskPriority | null | undefined): TaskPriority {
  const resolved = current ?? "none";
  const index = TASK_PRIORITY_CYCLE.indexOf(resolved);
  const nextIndex = index < 0 ? 0 : (index + 1) % TASK_PRIORITY_CYCLE.length;
  return TASK_PRIORITY_CYCLE[nextIndex] ?? "p1";
}
