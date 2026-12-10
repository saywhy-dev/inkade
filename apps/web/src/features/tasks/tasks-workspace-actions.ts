import type { OutlineNodeId, TaskPriority, WorkspaceTaskItem } from "@inkade/core";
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
  readonly setDetailNodeId: (nodeId: OutlineNodeId | null) => void;
  readonly setQuickAddExpanded: (expanded: boolean) => void;
  readonly quickAddInputRef: React.RefObject<HTMLInputElement | null>;
}

/** Jump from a task back to its source: a daily note node, or the owning document. */
export function useTaskContextJump(navigation: ReturnType<typeof useAppNavigation>) {
  return useCallback(
    (item: WorkspaceTaskItem): void => {
      if (item.document.dailyDate) {
        navigation.openDaily(item.document.dailyDate, { nodeId: item.node.id });
        return;
      }
      navigation.openDocument(item.document.id);
    },
    [navigation],
  );
}

/**
 * Every user-triggered task intent that is not a pure query or a raw mutation:
 * detail open, composer focus, priority cycling, convert-to-doc, delete and saved-view
 * application. Kept out of the workspace composition so each intent stays independently testable.
 */
export function useTasksWorkspaceActions(params: TasksWorkspaceActionsParams) {
  const {
    filterRulesLayer,
    filterState,
    mutations,
    quickAddInputRef,
    setDetailNodeId,
    setQuickAddExpanded,
  } = params;
  const { updateScheduleMutation, convertNoteToDocMutation, deleteTaskMutation } = mutations;

  const handleOpenDetail = useCallback(
    (item: WorkspaceTaskItem): void => {
      setDetailNodeId(item.node.id);
    },
    [setDetailNodeId],
  );

  /** Header `+` and every group footer `+` open the in-place task composer (target: task). */
  const openQuickAdd = useCallback((): void => {
    setQuickAddExpanded(true);
    window.setTimeout(() => quickAddInputRef.current?.focus(), 0);
  }, [quickAddInputRef, setQuickAddExpanded]);

  const handleCyclePriority = useCallback(
    (item: WorkspaceTaskItem): void => {
      const nextPriority: TaskPriority = cycleTaskPriority(item.node.priority ?? null);
      updateScheduleMutation.mutate({ item, patch: { priority: nextPriority } });
    },
    [updateScheduleMutation],
  );

  const handleConvertTaskToDoc = useCallback(
    (item: WorkspaceTaskItem): void => {
      const noteMarkdown =
        item.node.noteMarkdown?.trim() ||
        item.node.contentMarkdown?.trim() ||
        item.document.title.trim();
      if (!noteMarkdown) return;
      convertNoteToDocMutation.mutate({ item, noteMarkdown });
    },
    [convertNoteToDocMutation],
  );

  const handleDeleteTask = useCallback(
    (item: WorkspaceTaskItem): void => {
      deleteTaskMutation.mutate(item);
    },
    [deleteTaskMutation],
  );

  const applyTaskSavedView = useCallback(
    (view: Parameters<typeof filterState.applyTaskSavedView>[0]) => {
      filterRulesLayer.resetTaskRules();
      filterState.applyTaskSavedView(view);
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
