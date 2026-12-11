import type { OutlineNode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces } from "@inkade/sdk/react";
import { useCallback, useMemo } from "react";
import type { useAppNavigation } from "../shell/navigation.ts";
import { useTasksFilterAndUrlState } from "./hooks/useTasksFilterAndUrlState.ts";
import { useTasksListModel } from "./hooks/useTasksListModel.ts";
import { useTasksSavedViewMutations } from "./hooks/useTasksSavedViewMutations.ts";
import { shouldResetGroupForCreatedNode, useTasksWorkspaceVisibleTasks } from "./tasks-workspace-derived.ts";
import { TASK_RULE_STATUS } from "./tasks-filter-rules.ts";
import { useTaskFilterRules } from "./tasks-filter-rules-state.ts";
import { useTasksMutations } from "./useTasksMutations.ts";
import type { TasksViewProps, TaskStatusFilter } from "./types.ts";

export interface TasksWorkspaceDataOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly tomorrowStr: string;
  readonly initialViewMode: TasksViewProps["initialViewMode"];
  readonly urlState: TasksViewProps["urlState"];
  readonly onUrlStateChange: TasksViewProps["onUrlStateChange"];
  readonly clearBatchSelection: () => void;
}

/** Stable seed object for the rule layer so its memo does not invalidate on every render. */
function useTaskRuleSeedState(filterState: ReturnType<typeof useTasksFilterAndUrlState>) {
  return useMemo(
    () => ({
      status: filterState.statusFilter,
      priority: filterState.priorityFilter,
      sourceEngine: filterState.sourceEngineFilter,
      spaceId: filterState.spaceFilter,
      tag: filterState.tagFilter ? filterState.tagFilter : null,
      query: filterState.searchQuery,
    }),
    [
      filterState.priorityFilter,
      filterState.searchQuery,
      filterState.sourceEngineFilter,
      filterState.spaceFilter,
      filterState.statusFilter,
      filterState.tagFilter,
    ],
  );
}

/**
 * Filter layer + list projection + mutations. `handleCreatedNode` is defined here because a fresh
 * quick-add row must not inherit a now-invalid status/group filter.
 */
export function useTasksWorkspaceData(options: TasksWorkspaceDataOptions) {
  const { clearBatchSelection, isReadOnly, navigation, onUrlStateChange, t, todayStr, tomorrowStr, urlState } = options;
  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const filterState = useTasksFilterAndUrlState({ initialViewMode: options.initialViewMode, urlState, onUrlStateChange });
  const ruleSeedState = useTaskRuleSeedState(filterState);
  const filterRulesLayer = useTaskFilterRules({
    filterState: ruleSeedState,
    activeSavedViewId: filterState.activeSavedViewId,
    isUrlControlled: Boolean(onUrlStateChange),
    ...(urlState ? { urlState } : {}),
    ...(onUrlStateChange ? { onUrlStateChange } : {}),
    scalarSetters: {
      setStatusFilter: filterState.setStatusFilter,
      setPriorityFilter: filterState.setPriorityFilter,
      setSourceEngineFilter: filterState.setSourceEngineFilter,
      setSpaceFilter: filterState.setSpaceFilter,
      setTagFilter: filterState.setTagFilter,
    },
  });
  const { filterRules } = filterRulesLayer;
  const effectiveStatusFilter: TaskStatusFilter = filterRulesLayer.scalars.statusFilter;
  const hasStatusRule = filterRules.some((r) => r.dimensionId === TASK_RULE_STATUS && r.values.length > 0);
  const savedViews = useTasksSavedViewMutations({
    t,
    activeSavedViewId: filterState.activeSavedViewId,
    setActiveSavedViewId: filterState.setActiveSavedViewId,
    filterState: ruleSeedState,
    filterRules,
    viewMode: filterState.viewMode,
    boardGroupBy: filterState.boardGroupBy,
    groupFilter: filterState.groupFilter,
    statusFilter: effectiveStatusFilter,
  });

  const handleCreatedNode = useCallback(
    (createdNode: OutlineNode): void => {
      if (filterState.statusFilter === "completed") filterState.setStatusFilter("open");
      if (shouldResetGroupForCreatedNode(filterState.groupFilter, createdNode, todayStr)) {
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
    boardGroupBy: filterState.boardGroupBy,
    groupFilter: filterState.groupFilter,
    statusFilter: effectiveStatusFilter,
    showCompletedInAll: filterState.showCompletedInAll,
    priorityFilter: filterRulesLayer.scalars.priorityFilter,
    sourceEngineFilter: filterRulesLayer.scalars.sourceEngineFilter,
    spaceFilter: filterRulesLayer.scalars.spaceFilter,
    tagFilter: filterRulesLayer.scalars.tagFilter,
    searchQuery: filterState.searchQuery,
    recentlyCompletedIds: mutations.recentlyCompletedIds,
  });
  const visible = useTasksWorkspaceVisibleTasks({
    t,
    filterState,
    filterRulesLayer,
    listModel,
    mutations,
    effectiveStatusFilter,
    hasStatusRule,
    todayStr,
  });

  return { t, spaces, filterState, savedViews, filterRulesLayer, filterRules, hasStatusRule, effectiveStatusFilter, mutations, listModel, ...visible };
}

