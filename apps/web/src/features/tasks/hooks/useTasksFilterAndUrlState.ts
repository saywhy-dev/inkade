import type {
  SavedView,
  SavedViewId,
  SpaceId,
  TaskPriority,
  TaskSourceEngine,
  TasksStatusFilter,
} from "@inkade/core";
import { useCallback, useMemo, useState } from "react";
import type { SharedI18nTranslateFn } from "../../shared/formatters.ts";
import { useUserPreferences } from "../../shell/preferences-store.ts";
import {
  countActiveTaskFilters,
  DEFAULT_TASK_FILTER_STATE,
  deserializeSavedViewTaskFilter,
  serializeTaskFilterToUrl,
  type TaskFilterState,
} from "../task-filters.ts";
import type {
  QuickAddPreset,
  TaskGroupFilter,
  TasksBoardGroupMode,
  TaskStatusFilter,
  TasksViewProps,
  TasksWorkspaceMode,
} from "../types.ts";
import { useTasksSavedViewMutations } from "./useTasksSavedViewMutations.ts";

export function useTasksFilterAndUrlState({
  t,
  initialViewMode,
  urlState,
  onUrlStateChange,
}: Pick<TasksViewProps, "initialViewMode" | "urlState" | "onUrlStateChange"> & {
  readonly t: SharedI18nTranslateFn;
}) {
  const { preferences, updatePreferences } = useUserPreferences();

  const viewMode: TasksWorkspaceMode = urlState?.view ?? initialViewMode ?? preferences.tasks.viewMode;
  const boardGroupBy: TasksBoardGroupMode = urlState?.boardGroup ?? preferences.tasks.boardGroupBy;
  const groupFilter: TaskGroupFilter = urlState?.group ?? preferences.tasks.groupFilter;
  const prefStatusFilter: TasksStatusFilter = urlState?.status ?? preferences.tasks.statusFilter;
  const statusFilter: TaskStatusFilter = prefStatusFilter === "done" ? "completed" : prefStatusFilter;
  const quickAddPreset: QuickAddPreset = preferences.tasks.quickAddPreset;
  const showCompletedInAll = preferences.tasks.showCompletedInAll;
  const showCardDetails = preferences.tasks.showCardDetails;

  const [activeSavedViewId, setActiveSavedViewId] = useState<SavedViewId | null>(null);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);

  const isUrlControlled = Boolean(onUrlStateChange);
  const [localFilters, setLocalFilters] = useState<TaskFilterState>(() => ({
    priority: urlState?.priority ?? null,
    sourceEngine: urlState?.engine ?? null,
    spaceId: urlState?.space ?? null,
    tag: urlState?.tag ?? null,
    query: urlState?.q ?? "",
  }));

  const filterState: TaskFilterState = useMemo(
    () =>
      isUrlControlled
        ? {
            priority: urlState?.priority ?? null,
            sourceEngine: urlState?.engine ?? null,
            spaceId: urlState?.space ?? null,
            tag: urlState?.tag ?? null,
            query: urlState?.q ?? "",
          }
        : localFilters,
    [isUrlControlled, localFilters, urlState],
  );

  const setViewMode = useCallback(
    (next: TasksWorkspaceMode) => {
      updatePreferences({ tasks: { viewMode: next } });
      onUrlStateChange?.({ view: next });
    },
    [onUrlStateChange, updatePreferences],
  );

  const setBoardGroupBy = useCallback(
    (next: TasksBoardGroupMode) => {
      updatePreferences({ tasks: { boardGroupBy: next } });
      onUrlStateChange?.({ boardGroup: next });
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

  const setPriorityFilter = useCallback(
    (next: TaskPriority | null) => {
      setLocalFilters((prev) => ({ ...prev, priority: next }));
      onUrlStateChange?.({ priority: next ?? undefined });
    },
    [onUrlStateChange],
  );

  const setSourceEngineFilter = useCallback(
    (next: TaskSourceEngine | null) => {
      setLocalFilters((prev) => ({ ...prev, sourceEngine: next }));
      onUrlStateChange?.({ engine: next ?? undefined });
    },
    [onUrlStateChange],
  );

  const setSpaceFilter = useCallback(
    (next: SpaceId | null) => {
      setLocalFilters((prev) => ({ ...prev, spaceId: next }));
      onUrlStateChange?.({ space: next ?? undefined });
    },
    [onUrlStateChange],
  );

  const currentTag = filterState.tag ?? "";
  const setTagFilter = useCallback(
    (updater: string | ((prev: string) => string)) => {
      const resolved = typeof updater === "function" ? updater(currentTag) : updater;
      const nextTag = resolved.trim().length > 0 ? resolved : null;
      setLocalFilters((prev) => ({ ...prev, tag: nextTag }));
      onUrlStateChange?.({ tag: nextTag ?? undefined });
    },
    [currentTag, onUrlStateChange],
  );

  const setSearchQuery = useCallback(
    (next: string) => {
      setLocalFilters((prev) => ({ ...prev, query: next }));
      onUrlStateChange?.({ q: next.length > 0 ? next : undefined });
    },
    [onUrlStateChange],
  );

  const savedViews = useTasksSavedViewMutations({
    t,
    activeSavedViewId,
    setActiveSavedViewId,
    filterState,
    viewMode,
    boardGroupBy,
    groupFilter,
    statusFilter,
  });

  const applyTaskSavedView = useCallback(
    (view: SavedView | null) => {
      if (!view) {
        setActiveSavedViewId(null);
        setLocalFilters(DEFAULT_TASK_FILTER_STATE);
        updatePreferences({ tasks: { viewMode: "list", boardGroupBy: "schedule", groupFilter: "today", statusFilter: "open" } });
        onUrlStateChange?.({ view: "list", boardGroup: "schedule", group: "today", status: "open", ...serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE) });
        return;
      }
      const restored = deserializeSavedViewTaskFilter(view.filter.taskFilter ?? {});
      setActiveSavedViewId(view.id);
      setLocalFilters(restored.filterState);
      updatePreferences({
        tasks: {
          viewMode: restored.viewMode,
          boardGroupBy: restored.boardGroup,
          groupFilter: restored.group,
          statusFilter: restored.resolvedStatus,
        },
      });
      onUrlStateChange?.({
        view: restored.viewMode,
        boardGroup: restored.boardGroup,
        group: restored.group,
        status: restored.resolvedStatus,
        ...serializeTaskFilterToUrl(restored.filterState),
      });
    },
    [onUrlStateChange, updatePreferences],
  );

  const clearAllTaskFilters = useCallback(() => {
    setActiveSavedViewId(null);
    setLocalFilters(DEFAULT_TASK_FILTER_STATE);
    updatePreferences({ tasks: { groupFilter: "all", statusFilter: "all" } });
    onUrlStateChange?.({ group: "all", status: "all", ...serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE) });
  }, [onUrlStateChange, updatePreferences]);

  return {
    canvasWidth: preferences.layout.workspaceCanvasWidth,
    updatePreferences,
    viewMode,
    setViewMode,
    boardGroupBy,
    setBoardGroupBy,
    groupFilter,
    setGroupFilter,
    statusFilter,
    setStatusFilter,
    quickAddPreset,
    setQuickAddPreset,
    showCompletedInAll,
    setShowCompletedInAll,
    showCardDetails,
    setShowCardDetails,
    priorityFilter: filterState.priority,
    setPriorityFilter,
    sourceEngineFilter: filterState.sourceEngine,
    setSourceEngineFilter,
    spaceFilter: filterState.spaceId,
    setSpaceFilter,
    tagFilter: currentTag,
    setTagFilter,
    searchQuery: filterState.query,
    setSearchQuery,
    activeFilterCount: countActiveTaskFilters(filterState),
    filterPopoverOpen,
    setFilterPopoverOpen,
    activeSavedViewId,
    ...savedViews,
    applyTaskSavedView,
    clearAllTaskFilters,
  };
}
