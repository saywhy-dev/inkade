import {
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASKS_VIEW_MODES,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces } from "@inkade/client-runtime";
import { useCallback, useMemo } from "react";
import type { useAppNavigation } from "../shell/navigation.ts";
import { useTasksFilterAndUrlState } from "./hooks/useTasksFilterAndUrlState.ts";
import { useTasksListModel } from "./hooks/useTasksListModel.ts";
import { useTasksSavedViewMutations } from "./hooks/useTasksSavedViewMutations.ts";
import {
  shouldResetGroupForCreatedTask,
  useTasksWorkspaceVisibleTasks,
} from "./tasks-workspace-derived.ts";
import { hasTopBarStatusFilter } from "./tasks-filter-rules.ts";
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
  readonly embedded?: TasksViewProps["embedded"];
  readonly lockedProjectId?: TasksViewProps["lockedProjectId"];
  readonly lockedSpaceId?: TasksViewProps["lockedSpaceId"];
  readonly clearBatchSelection: () => void;
  readonly onRetainFailedSelection?: ((failedIds: readonly TaskId[]) => void) | undefined;
}

function useTaskRuleSeedState(filterState: ReturnType<typeof useTasksFilterAndUrlState>) {
  return useMemo(
    () => ({
      status: filterState.statusFilter,
      statusId: filterState.statusIdFilter,
      priority: filterState.priorityFilter,
      projectId: filterState.projectFilter,
      spaceId: filterState.spaceFilter,
      tag: filterState.tagFilter || null,
      query: filterState.searchQuery,
    }),
    [
      filterState.priorityFilter,
      filterState.projectFilter,
      filterState.searchQuery,
      filterState.spaceFilter,
      filterState.statusFilter,
      filterState.statusIdFilter,
      filterState.tagFilter,
    ],
  );
}

export function useTasksWorkspaceData(options: TasksWorkspaceDataOptions) {
  const { clearBatchSelection, embedded, isReadOnly, lockedProjectId, lockedSpaceId, navigation, onUrlStateChange, t, todayStr, tomorrowStr, urlState } = options;
  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const filterState = useTasksFilterAndUrlState({
    embedded,
    initialViewMode: options.initialViewMode,
    lockedProjectId,
    lockedSpaceId,
    onUrlStateChange,
    urlState,
  });
  const ruleSeedState = useTaskRuleSeedState(filterState);
  const filterRulesLayer = useTaskFilterRules({
    filterState: ruleSeedState,
    activeSavedViewId: filterState.activeSavedViewId,
    isUrlControlled: Boolean(onUrlStateChange),
    lockedProjectId,
    lockedSpaceId,
    ...(urlState ? { urlState } : {}),
    ...(onUrlStateChange ? { onUrlStateChange } : {}),
    scalarSetters: {
      setStatusFilter: filterState.setStatusFilter,
      setStatusIdFilter: filterState.setStatusIdFilter,
      setPriorityFilter: filterState.setPriorityFilter,
      setProjectFilter: filterState.setProjectFilter,
      setSpaceFilter: filterState.setSpaceFilter,
      setTagFilter: filterState.setTagFilter,
    },
  });
  const { filterRules } = filterRulesLayer;
  const effectiveStatusFilter: TaskStatusFilter = filterRulesLayer.scalars.statusFilter;
  const hasStatusRule = hasTopBarStatusFilter(filterRules);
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

  const handleCreatedTask = useCallback(
    (createdTask: TaskRecord): void => {
      if (filterState.statusFilter === SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed) filterState.setStatusFilter(SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open);
      if (shouldResetGroupForCreatedTask(filterState.groupFilter, createdTask, todayStr)) {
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
    spaceFilter: filterRulesLayer.scalars.spaceFilter,
    projectFilter: filterRulesLayer.scalars.projectFilter,
    spaces,
    navigation,
    onCreatedTask: handleCreatedTask,
    onClearBatchSelection: clearBatchSelection,
    onRetainFailedSelection: options.onRetainFailedSelection,
  });
  // Agenda owns completion visibility through `preferences.agenda.showCompleted` and the
  // top-bar unified filters, so its backing fetch ignores the default open-only status and
  // list group until an explicit status rule is present.
  const agendaOwnsTaskScope = filterState.viewMode === TASKS_VIEW_MODES.byKey.Agenda;
  const listModel = useTasksListModel({
    t,
    todayStr,
    spaces,
    viewMode: filterState.viewMode,
    boardGroupBy: filterState.boardGroupBy,
    groupFilter: agendaOwnsTaskScope ? "all" : filterState.groupFilter,
    statusFilter: agendaOwnsTaskScope && !hasStatusRule ? "all" : effectiveStatusFilter,
    showCompletedInAll: filterState.showCompletedInAll,
    statusIdFilter: filterRulesLayer.scalars.statusIdFilter,
    priorityFilter: filterRulesLayer.scalars.priorityFilter,
    projectFilter: filterRulesLayer.scalars.projectFilter,
    spaceFilter: filterRulesLayer.scalars.spaceFilter,
    tagFilter: filterRulesLayer.scalars.tagFilter,
    searchQuery: filterState.searchQuery,
    filterRules,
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

  return {
    t,
    spaces,
    filterState,
    savedViews,
    filterRulesLayer,
    filterRules,
    hasStatusRule,
    effectiveStatusFilter,
    mutations,
    listModel,
    ...visible,
  };
}
