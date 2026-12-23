import {
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  TASKS_GROUP_FILTERS,
  type ProjectId,
  type ProjectRecord,
  type TaskId,
  type TaskPriority,
  type TaskRecord,
} from "@inkade/core";
import { useCallback } from "react";
import type { useAppNavigation } from "../shell/navigation.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { useTaskFilterRules } from "./tasks-filter-rules-state.ts";
import { cycleTaskPriority } from "./tasks-priority.ts";
import type { useTasksFilterAndUrlState } from "./hooks/useTasksFilterAndUrlState.ts";
import type { useTasksMutations } from "./useTasksMutations.ts";

interface TasksWorkspaceActionsParams {
  readonly filterState: ReturnType<typeof useTasksFilterAndUrlState>;
  readonly filterRulesLayer: ReturnType<typeof useTaskFilterRules>;
  readonly mutations: ReturnType<typeof useTasksMutations>;
  readonly projectById: ReadonlyMap<ProjectId, ProjectRecord>;
  readonly todayStr: string;
  readonly requestDeleteTask: (task: TaskRecord) => void;
  readonly setDetailTaskId: (taskId: TaskId | null) => void;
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
    projectById,
    requestDeleteTask,
    setDetailTaskId,
    todayStr,
  } = params;
  const { updateScheduleMutation, convertNoteToDocMutation } = mutations;

  const handleOpenDetail = useCallback(
    (task: TaskRecord): void => {
      setDetailTaskId(task.id);
    },
    [setDetailTaskId],
  );

  const openQuickAdd = useCallback((): void => {
    const { spaceFilter, projectFilter, priorityFilter, statusIdFilter } = filterRulesLayer.scalars;
    const activeProject = projectFilter ? projectById.get(projectFilter) : undefined;
    const prefillSpaceId = spaceFilter ?? activeProject?.spaceId;
    const scheduledDate = filterState.groupFilter === TASKS_GROUP_FILTERS.byKey.Today ? todayStr : undefined;
    useWorkspaceShellStore.getState().openQuickCapture({
      intent: QUICK_CAPTURE_INTENTS.byKey.Task,
      destination: QUICK_CAPTURE_DESTINATIONS.byKey.Space,
      ...(prefillSpaceId ? { spaceId: prefillSpaceId } : {}),
      ...(projectFilter ? { projectId: projectFilter } : {}),
      ...(priorityFilter ? { priority: priorityFilter } : {}),
      ...(statusIdFilter ? { statusId: statusIdFilter } : {}),
      ...(scheduledDate ? { scheduledDate } : {}),
    });
  }, [filterRulesLayer.scalars, filterState.groupFilter, projectById, todayStr]);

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
