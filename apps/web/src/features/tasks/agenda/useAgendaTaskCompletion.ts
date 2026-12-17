import type { TaskId, TaskRecord } from "@inkade/core";
import { useCallback, useEffect, useRef } from "react";

export interface AgendaTaskCompletionState {
  readonly tasks: readonly TaskRecord[];
  /** Latest known record for a task, even after it leaves the filtered list. */
  readonly findLatestTask: (taskId: TaskId) => TaskRecord | null;
  readonly toggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
}

/**
 * Keeps the latest observed `TaskRecord` per ID addressable by `latestByIdRef` so open quick-edit
 * popovers and undo restores remain bound to a valid record even when completion filters remove it
 * from `tasks`. Optimistic completion updates live solely in `@inkade/sdk`.
 */
export function useAgendaTaskCompletion(
  tasks: readonly TaskRecord[],
  onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void,
): AgendaTaskCompletionState {
  const latestByIdRef = useRef<Map<TaskId, TaskRecord>>(new Map());

  useEffect(() => {
    // Merge (never replace): completed / unscheduled tasks must stay addressable by popovers.
    for (const task of tasks) latestByIdRef.current.set(task.id, task);
  }, [tasks]);

  const toggleComplete = useCallback(
    (task: TaskRecord, nextCompleted: boolean): void => {
      onToggleComplete(task, nextCompleted);
    },
    [onToggleComplete],
  );

  const findLatestTask = useCallback(
    (taskId: TaskId): TaskRecord | null => latestByIdRef.current.get(taskId) ?? null,
    [],
  );

  return { tasks, findLatestTask, toggleComplete };
}
