import type { TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback } from "react";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useTasksWorkspaceBatch } from "./tasks-workspace-batch.ts";
import { useTaskContextJump, useTasksWorkspaceActions } from "./tasks-workspace-actions.ts";
import { useTasksWorkspaceData } from "./tasks-workspace-data.ts";
import { useTasksWorkspaceSelectionState } from "./tasks-workspace-selection.ts";
import { useTasksKeyboardExtras } from "./tasks-keyboard-extras.ts";
import type { TasksViewProps } from "./types.ts";

export interface UseTasksWorkspaceOptions extends TasksViewProps {
  readonly scrollToTaskIdRef: React.MutableRefObject<((taskId: TaskId) => void) | null>;
}

/** Composition root for the V2 first-class Tasks workspace. */
export function useTasksWorkspace({
  readonly: readonlyProp,
  embeddedInSpaceHub = false,
  initialViewMode,
  urlState,
  onUrlStateChange,
  scrollToTaskIdRef,
}: UseTasksWorkspaceOptions) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const todayStr = getTodayDailyDate();
  const tomorrowStr = computeDeferTargetDate(todayStr, "tomorrow");
  const selection = useTasksWorkspaceSelectionState();
  const setSelectedBatchIds = selection.setSelectedBatchIds;
  const clearBatchSelection = useCallback(() => setSelectedBatchIds(new Set()), [setSelectedBatchIds]);
  const handleJumpToContext = useTaskContextJump(navigation);

  const data = useTasksWorkspaceData({
    t,
    navigation,
    isReadOnly,
    todayStr,
    tomorrowStr,
    initialViewMode,
    urlState,
    onUrlStateChange,
    clearBatchSelection,
  });
  const { filterState, mutations, listModel, visibleOrderedTasks } = data;

  const actions = useTasksWorkspaceActions({
    filterState,
    filterRulesLayer: data.filterRulesLayer,
    mutations,
    setDetailTaskId: selection.setDetailTaskId,
    setQuickAddExpanded: selection.setQuickAddExpanded,
    quickAddInputRef: selection.quickAddInputRef,
  });

  const batch = useTasksWorkspaceBatch({
    ...selection,
    isReadOnly,
    allTasks: listModel.allTasks,
    visibleOrderedTasks,
    clearBatchSelection,
    scrollToTaskIdRef,
    whenOpenTaskId: mutations.whenOpenTaskId,
    setWhenOpenTaskId: mutations.setWhenOpenTaskId,
    onJumpToContext: handleJumpToContext,
    onOpenDetail: actions.handleOpenDetail,
    onToggleComplete: (task, nextCompleted) =>
      mutations.toggleTodoMutation.mutate({ task, nextCompleted }),
  });

  useTasksKeyboardExtras({
    enabled: filterState.viewMode === "list" || filterState.viewMode === "board",
    isReadOnly,
    dispatchOpen: selection.dispatchTarget !== null,
    visibleOrderedTasks,
    activeTaskId: batch.selectedTaskId,
    onOpenDetail: actions.handleOpenDetail,
    onJumpToContext: handleJumpToContext,
    onOpenPriorityPicker: (task) => {
      selection.setSelectedTaskId(task.id);
      selection.setPriorityPickerTaskId((prev) => (prev === task.id ? null : task.id));
    },
  });

  return {
    t, navigation, isReadOnly, embeddedInSpaceHub, todayStr, tomorrowStr,
    ...filterState, ...data.savedViews, ...data.filterRulesLayer, ...data.filterRulesLayer.scalars,
    filterRules: data.filterRules,
    setStatusIdFilter: data.filterRulesLayer.setStatusIdFilter, setPriorityFilter: data.filterRulesLayer.setPriorityFilter,
    setProjectFilter: data.filterRulesLayer.setProjectFilter, setSpaceFilter: data.filterRulesLayer.setSpaceFilter,
    setTagFilter: data.filterRulesLayer.setTagFilter,
    applyTaskSavedView: actions.applyTaskSavedView, clearAllTaskFilters: actions.clearAllTaskFilters,
    dispatchTarget: selection.dispatchTarget, setDispatchTarget: selection.setDispatchTarget,
    quickAddExpanded: selection.quickAddExpanded, setQuickAddExpanded: selection.setQuickAddExpanded,
    selectedTaskId: batch.selectedTaskId, setSelectedTaskId: selection.setSelectedTaskId,
    detailTaskId: selection.detailTaskId, setDetailTaskId: selection.setDetailTaskId,
    priorityPickerTaskId: selection.priorityPickerTaskId, setPriorityPickerTaskId: selection.setPriorityPickerTaskId,
    detailTask: batch.detailTask, selectedBatchIds: selection.selectedBatchIds, setSelectedBatchIds: selection.setSelectedBatchIds,
    clearBatchSelection, selectedAllCompleted: batch.selectedAllCompleted, selectedIdsArray: batch.selectedIdsArray,
    handleToggleBatchSelect: batch.handleToggleBatchSelect, quickAddInputRef: selection.quickAddInputRef, rowRefs: selection.rowRefs,
    ...listModel, filteredTasks: data.filteredTasks, bucketedGroups: data.bucketedGroups, visibleOrderedTasks,
    showQuickAddRow: !isReadOnly && (selection.quickAddExpanded || mutations.hasQuickTokens),
    handleJumpToContext, handleOpenDetail: actions.handleOpenDetail, handleCyclePriority: actions.handleCyclePriority,
    openQuickAdd: actions.openQuickAdd, handleConvertTaskToDoc: actions.handleConvertTaskToDoc, handleDeleteTask: actions.handleDeleteTask,
    ...mutations,
  };
}

export type TasksWorkspaceState = ReturnType<typeof useTasksWorkspace>;
