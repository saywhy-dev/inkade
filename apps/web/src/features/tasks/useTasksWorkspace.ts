import {
  classifyTaskBucket,
  type OutlineNode,
  type OutlineNodeId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces } from "@inkade/sdk/react";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useTasksBatchAndKeyboard } from "./hooks/useTasksBatchAndKeyboard.ts";
import { useTasksFilterAndUrlState } from "./hooks/useTasksFilterAndUrlState.ts";
import { useTasksListModel } from "./hooks/useTasksListModel.ts";
import type { TasksViewProps } from "./types.ts";
import { useTasksMutations } from "./useTasksMutations.ts";

export interface UseTasksWorkspaceOptions extends TasksViewProps {
  readonly scrollToNodeIdRef: React.MutableRefObject<((nodeId: OutlineNodeId) => void) | null>;
}

export function useTasksWorkspace({
  readonly: readonlyProp,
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

  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [quickAddExpanded, setQuickAddExpanded] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<OutlineNodeId | null>(null);
  const [detailNodeId, setDetailNodeId] = useState<OutlineNodeId | null>(null);
  const [selectedBatchIds, setSelectedBatchIds] = useState<ReadonlySet<OutlineNodeId>>(
    () => new Set(),
  );

  const quickAddInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Map<OutlineNodeId, HTMLDivElement>>(new Map());

  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);

  const filterState = useTasksFilterAndUrlState({
    t,
    initialViewMode,
    urlState,
    onUrlStateChange,
  });

  const clearBatchSelection = useCallback(() => {
    setSelectedBatchIds(new Set());
  }, []);

  const handleCreatedNode = useCallback(
    (createdNode: OutlineNode): void => {
      setSelectedNodeId(createdNode.id);
      if (filterState.statusFilter === "completed") {
        filterState.setStatusFilter("open");
      }
      const scheduledDate = createdNode.scheduledDate ?? null;
      const bucket = classifyTaskBucket(
        {
          checked: createdNode.checked,
          scheduledDate,
          dueDate: createdNode.dueDate ?? null,
        },
        todayStr,
      );
      if (
        (filterState.groupFilter === "today" && scheduledDate !== todayStr) ||
        (filterState.groupFilter === "overdue" && bucket !== "overdue") ||
        (filterState.groupFilter === "anytime" && scheduledDate !== null)
      ) {
        filterState.setGroupFilter("all");
      }
    },
    [filterState, todayStr],
  );

  const mutations = useTasksMutations({
    t,
    isReadOnly,
    todayStr,
    tomorrowStr,
    quickAddPreset: filterState.quickAddPreset,
    spaceFilter: filterState.spaceFilter,
    spaces,
    navigation,
    onCreatedNode: handleCreatedNode,
    onClearBatchSelection: clearBatchSelection,
  });

  const listModel = useTasksListModel({
    t,
    todayStr,
    spaces,
    viewMode: filterState.viewMode,
    groupFilter: filterState.groupFilter,
    statusFilter: filterState.statusFilter,
    showCompletedInAll: filterState.showCompletedInAll,
    priorityFilter: filterState.priorityFilter,
    sourceEngineFilter: filterState.sourceEngineFilter,
    spaceFilter: filterState.spaceFilter,
    tagFilter: filterState.tagFilter,
    searchQuery: filterState.searchQuery,
    recentlyCompletedIds: mutations.recentlyCompletedIds,
  });

  const handleJumpToContext = useCallback(
    (item: WorkspaceTaskItem): void => {
      if (item.document.dailyDate) {
        navigation.openDaily(item.document.dailyDate, { nodeId: item.node.id });
      } else {
        navigation.openDocument(item.document.id);
      }
    },
    [navigation],
  );

  const batchAndKeyboard = useTasksBatchAndKeyboard({
    isReadOnly,
    allTasks: listModel.allTasks,
    visibleOrderedTasks: listModel.visibleOrderedTasks,
    dispatchTarget,
    whenOpenNodeId: mutations.whenOpenNodeId,
    selectedNodeId,
    setSelectedNodeId,
    selectedBatchIds,
    setSelectedBatchIds,
    detailNodeId,
    clearBatchSelection,
    quickAddInputRef,
    rowRefs,
    scrollToNodeIdRef,
    setDispatchTarget,
    setQuickAddExpanded,
    setWhenOpenNodeId: mutations.setWhenOpenNodeId,
    onToggleTodo: (node, nextChecked) =>
      mutations.toggleTodoMutation.mutate({ node, nextChecked }),
    onJumpToContext: handleJumpToContext,
  });

  const showQuickAddRow = !isReadOnly && (quickAddExpanded || mutations.hasQuickTokens);

  return {
    t,
    navigation,
    isReadOnly,
    todayStr,
    tomorrowStr,
    ...filterState,
    dispatchTarget,
    setDispatchTarget,
    quickAddExpanded,
    setQuickAddExpanded,
    selectedNodeId: batchAndKeyboard.selectedNodeId,
    setSelectedNodeId,
    detailNodeId,
    setDetailNodeId,
    detailItem: batchAndKeyboard.detailItem,
    selectedBatchIds,
    setSelectedBatchIds,
    clearBatchSelection,
    selectedAllCompleted: batchAndKeyboard.selectedAllCompleted,
    selectedIdsArray: batchAndKeyboard.selectedIdsArray,
    handleToggleBatchSelect: batchAndKeyboard.handleToggleBatchSelect,
    quickAddInputRef,
    rowRefs,
    ...listModel,
    showQuickAddRow,
    handleJumpToContext,
    ...mutations,
  };
}

export type TasksWorkspaceState = ReturnType<typeof useTasksWorkspace>;
