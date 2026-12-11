import type {
  ProjectId,
  SavedView,
  SavedViewId,
  SpaceId,
  TaskPriority,
  TasksStatusFilter,
  WorkflowStateId,
} from "@inkade/core";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useUserPreferences } from "../../shell/preferences-store.ts";
import type { ActiveFilterRule } from "../../shell/unified-filter-logic.ts";
import {
  countActiveTaskFilters,
  DEFAULT_TASK_FILTER_STATE,
  deserializeSavedViewTaskFilter,
  serializeTaskFilterToUrl,
  type TaskFilterState,
} from "../task-filters.ts";
import { serializeTaskFilterUrlParam } from "../tasks-filter-rules.ts";
import type {
  ExtendedTasksBoardGroupMode,
  QuickAddPreset,
  TaskGroupFilter,
  TasksBoardGroupMode,
  TaskStatusFilter,
  TasksViewProps,
  TasksViewUrlState,
  TasksWorkspaceMode,
} from "../types.ts";

function useTasksDisplayModeState(params: {
  readonly initialViewMode?: TasksWorkspaceMode | undefined;
  readonly urlState?: TasksViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
}) {
  const { initialViewMode, urlState, onUrlStateChange } = params;
  const { preferences, updatePreferences } = useUserPreferences();
  const [extendedBoardGroup, setExtendedBoardGroup] = useState<ExtendedTasksBoardGroupMode | null>(null);

  const viewMode: TasksWorkspaceMode = urlState?.view ?? initialViewMode ?? preferences.tasks.viewMode;
  const persistedBoardGroup: TasksBoardGroupMode = urlState?.boardGroup ?? preferences.tasks.boardGroupBy;
  const boardGroupBy: ExtendedTasksBoardGroupMode = extendedBoardGroup ?? persistedBoardGroup;
  const groupFilter: TaskGroupFilter = urlState?.group ?? preferences.tasks.groupFilter;
  const prefStatusFilter: TasksStatusFilter = urlState?.status ?? preferences.tasks.statusFilter;
  const statusFilter: TaskStatusFilter = prefStatusFilter === "done" ? "completed" : prefStatusFilter;

  const setViewMode = useCallback(
    (next: TasksWorkspaceMode) => {
      updatePreferences({ tasks: { viewMode: next } });
      onUrlStateChange?.({ view: next });
    },
    [onUrlStateChange, updatePreferences],
  );
  const setBoardGroupBy = useCallback(
    (next: ExtendedTasksBoardGroupMode) => {
      if (next === "schedule" || next === "priority") {
        setExtendedBoardGroup(null);
        updatePreferences({ tasks: { boardGroupBy: next } });
        onUrlStateChange?.({ boardGroup: next });
      } else {
        setExtendedBoardGroup(next);
      }
    },
    [onUrlStateChange, updatePreferences],
  );
  const setGroupFilter = useCallback(
    (next: TaskGroupFilter) => onUrlStateChange?.({ group: next }),
    [onUrlStateChange],
  );
  const setStatusFilter = useCallback(
    (next: TaskStatusFilter) => onUrlStateChange?.({ status: next === "completed" ? "done" : next }),
    [onUrlStateChange],
  );
  const setQuickAddPreset = useCallback(
    (next: QuickAddPreset) => updatePreferences({ tasks: { quickAddPreset: next } }),
    [updatePreferences],
  );
  const setShowCompletedInAll = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof updater === "function" ? updater(preferences.tasks.showCompletedInAll) : updater;
      updatePreferences({ tasks: { showCompletedInAll: next } });
    },
    [preferences.tasks.showCompletedInAll, updatePreferences],
  );
  const setShowCardDetails = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof updater === "function" ? updater(preferences.tasks.showCardDetails) : updater;
      updatePreferences({ tasks: { showCardDetails: next } });
    },
    [preferences.tasks.showCardDetails, updatePreferences],
  );

  return useMemo(
    () => ({
      canvasWidth: preferences.layout.workspaceCanvasWidth,
      updatePreferences,
      viewMode,
      setViewMode,
      boardGroupBy,
      persistedBoardGroup,
      setBoardGroupBy,
      groupFilter,
      setGroupFilter,
      statusFilter,
      setStatusFilter,
      quickAddPreset: preferences.tasks.quickAddPreset,
      setQuickAddPreset,
      showCompletedInAll: preferences.tasks.showCompletedInAll,
      setShowCompletedInAll,
      showCardDetails: preferences.tasks.showCardDetails,
      setShowCardDetails,
    }),
    [
      preferences,
      updatePreferences,
      viewMode,
      setViewMode,
      boardGroupBy,
      persistedBoardGroup,
      setBoardGroupBy,
      groupFilter,
      setGroupFilter,
      statusFilter,
      setStatusFilter,
      setQuickAddPreset,
      setShowCompletedInAll,
      setShowCardDetails,
    ],
  );
}

function useTasksFilterFieldSetters(params: {
  readonly currentTag: string;
  readonly setLocalFilters: React.Dispatch<React.SetStateAction<TaskFilterState>>;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
}) {
  const { currentTag, setLocalFilters, onUrlStateChange } = params;

  const setStatusIdFilter = useCallback(
    (next: WorkflowStateId | null) => {
      setLocalFilters((prev) => ({ ...prev, statusId: next }));
      onUrlStateChange?.({ statusId: next ?? undefined });
    },
    [onUrlStateChange, setLocalFilters],
  );
  const setPriorityFilter = useCallback(
    (next: TaskPriority | null) => {
      setLocalFilters((prev) => ({ ...prev, priority: next }));
      onUrlStateChange?.({ priority: next ?? undefined });
    },
    [onUrlStateChange, setLocalFilters],
  );
  const setProjectFilter = useCallback(
    (next: ProjectId | null) => {
      setLocalFilters((prev) => ({ ...prev, projectId: next }));
      onUrlStateChange?.({ project: next ?? undefined });
    },
    [onUrlStateChange, setLocalFilters],
  );
  const setSpaceFilter = useCallback(
    (next: SpaceId | null) => {
      setLocalFilters((prev) => ({ ...prev, spaceId: next }));
      onUrlStateChange?.({ space: next ?? undefined });
    },
    [onUrlStateChange, setLocalFilters],
  );
  const setTagFilter = useCallback(
    (updater: string | ((prev: string) => string)) => {
      const resolved = typeof updater === "function" ? updater(currentTag) : updater;
      const nextTag = resolved.trim().length > 0 ? resolved : null;
      setLocalFilters((prev) => ({ ...prev, tag: nextTag }));
      onUrlStateChange?.({ tag: nextTag ?? undefined });
    },
    [currentTag, onUrlStateChange, setLocalFilters],
  );
  const setSearchQuery = useCallback(
    (next: string) => {
      setLocalFilters((prev) => ({ ...prev, query: next }));
      onUrlStateChange?.({ q: next.length > 0 ? next : undefined });
    },
    [onUrlStateChange, setLocalFilters],
  );

  return useMemo(
    () => ({
      setStatusIdFilter,
      setPriorityFilter,
      setProjectFilter,
      setSpaceFilter,
      setTagFilter,
      setSearchQuery,
    }),
    [setStatusIdFilter, setPriorityFilter, setProjectFilter, setSpaceFilter, setTagFilter, setSearchQuery],
  );
}

function buildSavedViewNavigationPatch(
  restored: ReturnType<typeof deserializeSavedViewTaskFilter>,
): Partial<TasksViewUrlState> {
  return {
    view: restored.viewMode,
    boardGroup: restored.boardGroup,
    group: restored.group,
    status: restored.resolvedStatus,
    filter: serializeTaskFilterUrlParam(restored.filterRules),
    ...serializeTaskFilterToUrl(restored.filterState),
  };
}

export function useTasksFilterAndUrlState({
  initialViewMode,
  urlState,
  onUrlStateChange,
}: Pick<TasksViewProps, "initialViewMode" | "urlState" | "onUrlStateChange">) {
  const display = useTasksDisplayModeState({ initialViewMode, urlState, onUrlStateChange });
  const [activeSavedViewId, setActiveSavedViewId] = useState<SavedViewId | null>(null);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);

  const isUrlControlled = Boolean(onUrlStateChange);
  const [localFilters, setLocalFilters] = useState<TaskFilterState>(() => ({
    status: display.statusFilter,
    statusId: urlState?.statusId ?? null,
    priority: urlState?.priority ?? null,
    projectId: urlState?.project ?? null,
    spaceId: urlState?.space ?? null,
    tag: urlState?.tag ?? null,
    query: urlState?.q ?? "",
  }));

  const filterState: TaskFilterState = useMemo(
    () => ({
      ...(isUrlControlled
        ? {
            statusId: urlState?.statusId ?? null,
            priority: urlState?.priority ?? null,
            projectId: urlState?.project ?? null,
            spaceId: urlState?.space ?? null,
            tag: urlState?.tag ?? null,
            query: urlState?.q ?? "",
          }
        : localFilters),
      status: display.statusFilter,
    }),
    [display.statusFilter, isUrlControlled, localFilters, urlState],
  );

  const currentTag = filterState.tag ?? "";
  const fieldSetters = useTasksFilterFieldSetters({ currentTag, setLocalFilters, onUrlStateChange });

  const applyTaskSavedView = useCallback(
    (view: SavedView | null): readonly ActiveFilterRule[] => {
      if (!view) {
        setActiveSavedViewId(null);
        setLocalFilters(DEFAULT_TASK_FILTER_STATE);
        display.updatePreferences({
          tasks: { viewMode: "list", boardGroupBy: "schedule", groupFilter: "today", statusFilter: "open" },
        });
        onUrlStateChange?.({
          view: "list",
          boardGroup: "schedule",
          group: "today",
          status: "open",
          filter: undefined,
          ...serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE),
        });
        return [];
      }
      const restored = deserializeSavedViewTaskFilter(view.filter.taskFilter ?? {});
      setActiveSavedViewId(view.id);
      setLocalFilters(restored.filterState);
      display.updatePreferences({
        tasks: {
          viewMode: restored.viewMode,
          boardGroupBy: restored.boardGroup,
          groupFilter: restored.group,
          statusFilter: restored.resolvedStatus,
        },
      });
      onUrlStateChange?.(buildSavedViewNavigationPatch(restored));
      return restored.filterRules;
    },
    [display, onUrlStateChange],
  );

  const clearAllTaskFilters = useCallback(() => {
    setActiveSavedViewId(null);
    setLocalFilters(DEFAULT_TASK_FILTER_STATE);
    display.updatePreferences({ tasks: { groupFilter: "all", statusFilter: "open" } });
    onUrlStateChange?.({
      group: "all",
      status: "open",
      filter: undefined,
      ...serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE),
    });
  }, [display, onUrlStateChange]);

  return useMemo(
    () => ({
      ...display,
      statusIdFilter: filterState.statusId,
      priorityFilter: filterState.priority,
      projectFilter: filterState.projectId,
      spaceFilter: filterState.spaceId,
      tagFilter: currentTag,
      searchQuery: filterState.query,
      ...fieldSetters,
      activeFilterCount: countActiveTaskFilters(filterState),
      filterPopoverOpen,
      setFilterPopoverOpen,
      activeSavedViewId,
      setActiveSavedViewId,
      applyTaskSavedView,
      clearAllTaskFilters,
    }),
    [
      display,
      filterState,
      currentTag,
      fieldSetters,
      filterPopoverOpen,
      activeSavedViewId,
      applyTaskSavedView,
      clearAllTaskFilters,
    ],
  );
}
