import type { TaskId, TaskPriority, TaskRecord } from "@inkade/core";
import type React from "react";
import { useCallback } from "react";
import type { useAppNavigation } from "../shell/navigation.ts";
import type { useTaskFilterRules } from "./tasks-filter-rules-state.ts";
import { cycleTaskPriority } from "./tasks-priority.ts";
import type { useTasksFilterAndUrlState } from "./hooks/useTasksFilterAndUrlState.ts";
import type { useTasksMutations } from "./useTasksMutations.ts";

interface TasksWorkspaceActionsParams {
  readonly filterState: ReturnType<typeof useTasksFilterAndUrlState>;
  readonly filterRulesLayer: ReturnType<typeof useTaskFilterRules>;
  readonly mutations: ReturnType<typeof useTasksMutations>;
  readonly requestDeleteTask: (task: TaskRecord) => void;
  readonly setDetailTaskId: (taskId: TaskId | null) => void;
  readonly setQuickAddExpanded: (expanded: boolean) => void;
  readonly quickAddInputRef: React.RefObject<HTMLInputElement | null>;
}

/** Jump from a task to its parent project, space hub, or scheduled daily note. */
export function useTaskContextJump(navigation: ReturnType<typeof useAppNavigation>) {
  return useCallback(
    (task: TaskRecord): void => {
      if (task.projectId) {
        navigation.openProject(task.projectId);
        return;
      }
      if (task.scheduledDate) {
        navigation.openDaily(task.scheduledDate);
        return;
      }
      navigation.openSpace(task.spaceId);
    },
    [navigation],
  );
}

export function useTasksWorkspaceActions(params: TasksWorkspaceActionsParams) {
  const {
    filterRulesLayer,
    filterState,
    mutations,
    quickAddInputRef,
    requestDeleteTask,
    setDetailTaskId,
    setQuickAddExpanded,
  } = params;
  const { updateScheduleMutation, convertNoteToDocMutation } = mutations;

  const handleOpenDetail = useCallback(
    (task: TaskRecord): void => {
      setDetailTaskId(task.id);
    },
    [setDetailTaskId],
  );

  const openQuickAdd = useCallback((): void => {
    setQuickAddExpanded(true);
    window.setTimeout(() => quickAddInputRef.current?.focus(), 0);
  }, [quickAddInputRef, setQuickAddExpanded]);

  const handleCyclePriority = useCallback(
    (task: TaskRecord): void => {
      const nextPriority: TaskPriority = cycleTaskPriority(task.priority);
      updateScheduleMutation.mutate({ task, patch: { priority: nextPriority } });
    },
    [updateScheduleMutation],
  );

  const handleConvertTaskToDoc = useCallback(
    (task: TaskRecord): void => {
      const noteMarkdown =
        task.descriptionMarkdown.trim() || task.title.trim();
      if (!noteMarkdown) return;
      convertNoteToDocMutation.mutate({ task, noteMarkdown });
    },
    [convertNoteToDocMutation],
  );

  const handleDeleteTask = useCallback(
    (task: TaskRecord): void => {
      requestDeleteTask(task);
    },
    [requestDeleteTask],
  );

  const applyTaskSavedView = useCallback(
    (view: Parameters<typeof filterState.applyTaskSavedView>[0]) => {
      filterRulesLayer.applySavedRuleSet(filterState.applyTaskSavedView(view));
    },
    [filterRulesLayer, filterState],
  );

  const clearAllTaskFilters = useCallback(() => {
    filterRulesLayer.resetTaskRules();
    filterState.clearAllTaskFilters();
  }, [filterRulesLayer, filterState]);

  return {
    handleOpenDetail,
    handleCyclePriority,
    openQuickAdd,
    handleConvertTaskToDoc,
    handleDeleteTask,
    applyTaskSavedView,
    clearAllTaskFilters,
  };
}
