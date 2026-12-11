import { classifyTaskBucket, type TaskRecord } from "@inkade/core";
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

export function shouldResetGroupForCreatedTask(
  groupFilter: TaskGroupFilter,
  createdTask: TaskRecord,
  todayStr: string,
): boolean {
  const scheduledDate = createdTask.scheduledDate ?? null;
  const bucket = classifyTaskBucket(
    {
      completedAt: createdTask.completedAt,
      canceledAt: createdTask.canceledAt,
      scheduledDate,
      dueDate: createdTask.dueDate,
    },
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

export function useTasksWorkspaceVisibleTasks(
  params: TasksWorkspaceVisibleTasksParams,
): {
  readonly filteredTasks: readonly TaskRecord[];
  readonly bucketedGroups: ReturnType<typeof useTasksListModel>["bucketedGroups"];
  readonly visibleOrderedTasks: readonly TaskRecord[];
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
      allTasks: listModel.topLevelTasks,
      todayStr,
      groupFilter: filterState.groupFilter,
      statusFilter: effectiveStatusFilter,
      statusIdFilter: filterRulesLayer.scalars.statusIdFilter,
      priorityFilter: filterRulesLayer.scalars.priorityFilter,
      projectFilter: filterRulesLayer.scalars.projectFilter,
      searchQuery: filterState.searchQuery,
      recentlyCompletedIds,
      workflowStateById: listModel.workflowStateById,
      bindingsByTaskId: listModel.bindingsByTaskId,
      projectById: listModel.projectById,
      filterRules,
    });
    const nextBucketed = groupTasksIntoBuckets({
      filteredTasks: nextFiltered,
      recentlyCompletedIds,
      statusFilter: effectiveStatusFilter,
      todayStr,
      workflowStateById: listModel.workflowStateById,
    });
    return {
      filteredTasks: nextFiltered,
      bucketedGroups: nextBucketed,
      visibleOrderedTasks: buildVisibleOrderedTasks({
        viewMode: filterState.viewMode,
        boardGroupBy: filterState.boardGroupBy,
        todayDate: todayStr,
        t: params.t,
        workflowStates: listModel.workflowStates,
        projects: listModel.projects,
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
    filterRulesLayer.scalars.projectFilter,
    filterRulesLayer.scalars.statusIdFilter,
    filterState.boardGroupBy,
    filterState.groupFilter,
    filterState.searchQuery,
    filterState.showCompletedInAll,
    filterState.viewMode,
    hasStatusRule,
    listModel.bindingsByTaskId,
    listModel.bucketedGroups,
    listModel.filteredTasks,
    listModel.projectById,
    listModel.projects,
    listModel.topLevelTasks,
    listModel.visibleOrderedTasks,
    listModel.workflowStateById,
    listModel.workflowStates,
    params.t,
    recentlyCompletedIds,
    todayStr,
    effectiveStatusFilter,
  ]);
}
