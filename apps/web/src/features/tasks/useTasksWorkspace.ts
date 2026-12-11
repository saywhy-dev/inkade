import type { OutlineNodeId } from "@inkade/core";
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
  readonly scrollToNodeIdRef: React.MutableRefObject<((nodeId: OutlineNodeId) => void) | null>;
}

/** Composition root for the Tasks workspace: data, local selection, batch/keyboard, and intents. */
export function useTasksWorkspace({
  readonly: readonlyProp,
  embeddedInSpaceHub = false,
  initialViewMode,
  urlState,
  onUrlStateChange,
  scrollToNodeIdRef,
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
    setDetailNodeId: selection.setDetailNodeId,
    setQuickAddExpanded: selection.setQuickAddExpanded,
    quickAddInputRef: selection.quickAddInputRef,
  });

  const batch = useTasksWorkspaceBatch({
    ...selection,
    isReadOnly,
    allTasks: listModel.allTasks,
    visibleOrderedTasks,
    clearBatchSelection,
    scrollToNodeIdRef,
    whenOpenNodeId: mutations.whenOpenNodeId,
    setWhenOpenNodeId: mutations.setWhenOpenNodeId,
    onJumpToContext: handleJumpToContext,
    onOpenDetail: actions.handleOpenDetail,
    onToggleTodo: (node, nextChecked, item) =>
      mutations.toggleTodoMutation.mutate({ node, item, nextChecked }),
  });

  useTasksKeyboardExtras({
    enabled: filterState.viewMode === "list" || filterState.viewMode === "board",
    isReadOnly,
    dispatchOpen: selection.dispatchTarget !== null,
    visibleOrderedTasks,
    activeNodeId: batch.selectedNodeId,
    onOpenDetail: actions.handleOpenDetail,
    onJumpToContext: handleJumpToContext,
    onOpenPriorityPicker: (item) => {
      selection.setSelectedNodeId(item.node.id);
      selection.setPriorityPickerNodeId((prev) => (prev === item.node.id ? null : item.node.id));
    },
  });

  return {
    t,
    navigation,
    isReadOnly,
    embeddedInSpaceHub,
    todayStr,
    tomorrowStr,
    ...filterState,
    ...data.savedViews,
    ...data.filterRulesLayer,
    ...data.filterRulesLayer.scalars,
    filterRules: data.filterRules,
    setPriorityFilter: data.filterRulesLayer.setPriorityFilter,
    setSourceEngineFilter: data.filterRulesLayer.setSourceEngineFilter,
    setSpaceFilter: data.filterRulesLayer.setSpaceFilter,
    setTagFilter: data.filterRulesLayer.setTagFilter,
    applyTaskSavedView: actions.applyTaskSavedView,
    clearAllTaskFilters: actions.clearAllTaskFilters,
    dispatchTarget: selection.dispatchTarget,
    setDispatchTarget: selection.setDispatchTarget,
    quickAddExpanded: selection.quickAddExpanded,
    setQuickAddExpanded: selection.setQuickAddExpanded,
    selectedNodeId: batch.selectedNodeId,
    setSelectedNodeId: selection.setSelectedNodeId,
    detailNodeId: selection.detailNodeId,
    setDetailNodeId: selection.setDetailNodeId,
    priorityPickerNodeId: selection.priorityPickerNodeId,
    setPriorityPickerNodeId: selection.setPriorityPickerNodeId,
    detailItem: batch.detailItem,
    selectedBatchIds: selection.selectedBatchIds,
    setSelectedBatchIds: selection.setSelectedBatchIds,
    clearBatchSelection,
    selectedAllCompleted: batch.selectedAllCompleted,
    selectedIdsArray: batch.selectedIdsArray,
    handleToggleBatchSelect: batch.handleToggleBatchSelect,
    quickAddInputRef: selection.quickAddInputRef,
    rowRefs: selection.rowRefs,
    ...listModel,
    filteredTasks: data.filteredTasks,
    bucketedGroups: data.bucketedGroups,
    visibleOrderedTasks,
    showQuickAddRow: !isReadOnly && (selection.quickAddExpanded || mutations.hasQuickTokens),
    handleJumpToContext,
    handleOpenDetail: actions.handleOpenDetail,
    handleCyclePriority: actions.handleCyclePriority,
    openQuickAdd: actions.openQuickAdd,
    handleConvertTaskToDoc: actions.handleConvertTaskToDoc,
    handleDeleteTask: actions.handleDeleteTask,
    ...mutations,
  };
}

export type TasksWorkspaceState = ReturnType<typeof useTasksWorkspace>;
