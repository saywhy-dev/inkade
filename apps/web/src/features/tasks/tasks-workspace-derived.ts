import {
  classifyTaskBucket,
  type OutlineNode,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useMemo } from "react";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import type { useTaskFilterRules } from "./tasks-filter-rules-state.ts";
import {
  buildVisibleOrderedTasks,
  filterWorkspaceTasks,
  groupTasksIntoBuckets,
} from "./tasks-list-selectors.ts";
import type { TaskGroupFilter, TaskStatusFilter } from "./types.ts";
import type { useTasksFilterAndUrlState } from "./hooks/useTasksFilterAndUrlState.ts";
import type { useTasksListModel } from "./hooks/useTasksListModel.ts";
import type { useTasksMutations } from "./useTasksMutations.ts";

/**
 * A newly created task may not belong to the group the user is currently looking at (a task with a
 * due date is not "anytime"). Resetting to `all` keeps the fresh row visible instead of vanishing.
 */
export function shouldResetGroupForCreatedNode(
  groupFilter: TaskGroupFilter,
  createdNode: OutlineNode,
  todayStr: string,
): boolean {
  const scheduledDate = createdNode.scheduledDate ?? null;
  const bucket = classifyTaskBucket(
    { checked: createdNode.checked, scheduledDate, dueDate: createdNode.dueDate ?? null },
    todayStr,
  );
  return (
    (groupFilter === "today" && scheduledDate !== todayStr) ||
    (groupFilter === "overdue" && bucket !== "overdue") ||
    (groupFilter === "anytime" && scheduledDate !== null)
  );
}

export interface TasksWorkspaceVisibleTasksParams {
  readonly t: SharedI18nTranslateFn;
  readonly filterState: ReturnType<typeof useTasksFilterAndUrlState>;
  readonly filterRulesLayer: ReturnType<typeof useTaskFilterRules>;
  readonly listModel: ReturnType<typeof useTasksListModel>;
  readonly mutations: ReturnType<typeof useTasksMutations>;
  readonly effectiveStatusFilter: TaskStatusFilter;
  readonly hasStatusRule: boolean;
  readonly todayStr: string;
}

/**
 * Multi-select / exclusion rules (`is_any_of` / `is_not`) cannot ride the scalar server filter, so
 * the authoritative list is re-derived from the same pure selectors once such a rule exists.
 */
export function useTasksWorkspaceVisibleTasks(
  params: TasksWorkspaceVisibleTasksParams,
): {
  readonly filteredTasks: readonly WorkspaceTaskItem[];
  readonly bucketedGroups: ReturnType<typeof useTasksListModel>["bucketedGroups"];
  readonly visibleOrderedTasks: readonly WorkspaceTaskItem[];
} {
  const {
    effectiveStatusFilter,
    filterRulesLayer,
    filterState,
    hasStatusRule,
    listModel,
    mutations,
    todayStr,
  } = params;
  const { filterRules } = filterRulesLayer;
  const extraRuleCount = filterRulesLayer.scalars.extraRuleCount;
  const recentlyCompletedIds = mutations.recentlyCompletedIds;

  return useMemo(() => {
    if (extraRuleCount === 0 && !hasStatusRule) {
      return {
        filteredTasks: listModel.filteredTasks,
        bucketedGroups: listModel.bucketedGroups,
        visibleOrderedTasks: listModel.visibleOrderedTasks,
      };
    }
    const nextFiltered = filterWorkspaceTasks({
      allTasks: listModel.allTasks,
      todayStr,
      groupFilter: filterState.groupFilter,
      statusFilter: effectiveStatusFilter,
      priorityFilter: filterRulesLayer.scalars.priorityFilter,
      sourceEngineFilter: filterRulesLayer.scalars.sourceEngineFilter,
      searchQuery: filterState.searchQuery,
      recentlyCompletedIds,
      filterRules,
    });
    const nextBucketed = groupTasksIntoBuckets({
      filteredTasks: nextFiltered,
      recentlyCompletedIds,
      statusFilter: effectiveStatusFilter,
      todayStr,
    });
    return {
      filteredTasks: nextFiltered,
      bucketedGroups: nextBucketed,
      visibleOrderedTasks: buildVisibleOrderedTasks({
        viewMode: filterState.viewMode,
        boardGroupBy: filterState.boardGroupBy,
        todayDate: todayStr,
        t: params.t,
        groupFilter: filterState.groupFilter,
        statusFilter: effectiveStatusFilter,
        showCompletedInAll: filterState.showCompletedInAll,
        filteredTasks: nextFiltered,
        bucketedGroups: nextBucketed,
      }),
    };
  }, [
    extraRuleCount,
    filterRules,
    filterRulesLayer.scalars.priorityFilter,
    filterRulesLayer.scalars.sourceEngineFilter,
    filterState.boardGroupBy,
    filterState.groupFilter,
    filterState.searchQuery,
    filterState.showCompletedInAll,
    filterState.viewMode,
    hasStatusRule,
    listModel.allTasks,
    listModel.bucketedGroups,
    listModel.filteredTasks,
    listModel.visibleOrderedTasks,
    params.t,
    recentlyCompletedIds,
    todayStr,
    effectiveStatusFilter,
  ]);
}
