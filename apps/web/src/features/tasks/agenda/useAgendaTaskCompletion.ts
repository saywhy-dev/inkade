import { isTaskCompleted, type TaskId, type TaskRecord } from "@inkade/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface AgendaTaskCompletionState {
  /** Task list with optimistic completion patches applied. */
  readonly tasks: readonly TaskRecord[];
  /** Latest known record for a task, even after it leaves the filtered list. */
  readonly findLatestTask: (taskId: TaskId) => TaskRecord | null;
  readonly toggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
}

/**
 * Completion truth for the Agenda grid.
 *
 * The tasks query is not patched by local-first completion, so a completed task would otherwise
 * keep an unchecked checkbox (and disappear from an open-only list) until a refetch lands. This
 * overlay paints completion instantly and keeps the record addressable for the open popover and
 * the undo ledger.
 */
export function useAgendaTaskCompletion(
  tasks: readonly TaskRecord[],
  onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void,
): AgendaTaskCompletionState {
  const [overrides, setOverrides] = useState<ReadonlyMap<TaskId, boolean>>(() => new Map());
  const latestByIdRef = useRef<Map<TaskId, TaskRecord>>(new Map());

  const tasksWithCompletion = useMemo(() => {
    if (overrides.size === 0) return tasks;
    return tasks.map((task) => {
      const override = overrides.get(task.id);
      if (override === undefined || override === isTaskCompleted(task)) return task;
      return {
        ...task,
        completedAt: override ? (task.completedAt ?? new Date().toISOString()) : null,
      };
    });
  }, [overrides, tasks]);

  useEffect(() => {
    // Merge (never replace): completed / unscheduled tasks must stay addressable by popovers.
    for (const task of tasksWithCompletion) latestByIdRef.current.set(task.id, task);
  }, [tasksWithCompletion]);

  const toggleComplete = useCallback(
    (task: TaskRecord, nextCompleted: boolean): void => {
      setOverrides((previous) => {
        const next = new Map(previous);
        next.set(task.id, nextCompleted);
        return next;
      });
      onToggleComplete(task, nextCompleted);
    },
    [onToggleComplete],
  );

  const findLatestTask = useCallback(
    (taskId: TaskId): TaskRecord | null => latestByIdRef.current.get(taskId) ?? null,
    [],
  );

  return { tasks: tasksWithCompletion, findLatestTask, toggleComplete };
}
