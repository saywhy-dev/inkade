import type {
  SavedView,
  SavedViewId,
  SpaceId,
  TaskPriority,
  TaskSourceEngine,
  TasksStatusFilter,
} from "@inkade/core";
import type React from "react";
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
  TasksViewUrlState,
  TasksWorkspaceMode,
} from "../types.ts";
import { useTasksSavedViewMutations } from "./useTasksSavedViewMutations.ts";

function useTasksDisplayModeState(params: {
  readonly initialViewMode?: TasksWorkspaceMode | undefined;
  readonly urlState?: TasksViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
}) {
  const { initialViewMode, urlState, onUrlStateChange } = params;
  const { preferences, updatePreferences } = useUserPreferences();

  const viewMode: TasksWorkspaceMode = urlState?.view ?? initialViewMode ?? preferences.tasks.viewMode;
  const boardGroupBy: TasksBoardGroupMode = urlState?.boardGroup ?? preferences.tasks.boardGroupBy;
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

  // Stable identity: consumers wire these into `useCallback` deps and effects, so a fresh object
  // per render would invalidate memos and re-register listeners on every preference tick.
  return useMemo(
    () => ({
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

  const setPriorityFilter = useCallback(
    (next: TaskPriority | null) => {
      setLocalFilters((prev) => ({ ...prev, priority: next }));
      onUrlStateChange?.({ priority: next ?? undefined });
    },
    [onUrlStateChange, setLocalFilters],
  );
  const setSourceEngineFilter = useCallback(
    (next: TaskSourceEngine | null) => {
      setLocalFilters((prev) => ({ ...prev, sourceEngine: next }));
      onUrlStateChange?.({ engine: next ?? undefined });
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
      setPriorityFilter,
      setSourceEngineFilter,
      setSpaceFilter,
      setTagFilter,
      setSearchQuery,
    }),
    [setPriorityFilter, setSourceEngineFilter, setSpaceFilter, setTagFilter, setSearchQuery],
  );
}

export function useTasksFilterAndUrlState({
  t,
  initialViewMode,
  urlState,
  onUrlStateChange,
}: Pick<TasksViewProps, "initialViewMode" | "urlState" | "onUrlStateChange"> & {
  readonly t: SharedI18nTranslateFn;
}) {
  const display = useTasksDisplayModeState({ initialViewMode, urlState, onUrlStateChange });
  const [activeSavedViewId, setActiveSavedViewId] = useState<SavedViewId | null>(null);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);

  const isUrlControlled = Boolean(onUrlStateChange);
  const [localFilters, setLocalFilters] = useState<TaskFilterState>(() => ({
    status: display.statusFilter,
    priority: urlState?.priority ?? null,
    sourceEngine: urlState?.engine ?? null,
    spaceId: urlState?.space ?? null,
    tag: urlState?.tag ?? null,
    query: urlState?.q ?? "",
  }));

  const filterState: TaskFilterState = useMemo(
    () => ({
      ...(isUrlControlled
        ? {
            priority: urlState?.priority ?? null,
            sourceEngine: urlState?.engine ?? null,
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
  const savedViews = useTasksSavedViewMutations({
    t,
    activeSavedViewId,
    setActiveSavedViewId,
    filterState,
    viewMode: display.viewMode,
    boardGroupBy: display.boardGroupBy,
    groupFilter: display.groupFilter,
    statusFilter: display.statusFilter,
  });

  const applyTaskSavedView = useCallback(
    (view: SavedView | null) => {
      if (!view) {
        setActiveSavedViewId(null);
        setLocalFilters(DEFAULT_TASK_FILTER_STATE);
        display.updatePreferences({ tasks: { viewMode: "list", boardGroupBy: "schedule", groupFilter: "today", statusFilter: "open" } });
        onUrlStateChange?.({ view: "list", boardGroup: "schedule", group: "today", status: "open", ...serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE) });
        return;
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
      onUrlStateChange?.({
        view: restored.viewMode,
        boardGroup: restored.boardGroup,
        group: restored.group,
        status: restored.resolvedStatus,
        ...serializeTaskFilterToUrl(restored.filterState),
      });
    },
    [display, onUrlStateChange],
  );

  const clearAllTaskFilters = useCallback(() => {
    setActiveSavedViewId(null);
    setLocalFilters(DEFAULT_TASK_FILTER_STATE);
    display.updatePreferences({ tasks: { groupFilter: "all", statusFilter: "open" } });
    onUrlStateChange?.({ group: "all", status: "open", ...serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE) });
  }, [display, onUrlStateChange]);

  return useMemo(
    () => ({
      ...display,
      priorityFilter: filterState.priority,
      sourceEngineFilter: filterState.sourceEngine,
      spaceFilter: filterState.spaceId,
      tagFilter: currentTag,
      searchQuery: filterState.query,
      ...fieldSetters,
      activeFilterCount: countActiveTaskFilters(filterState),
      filterPopoverOpen,
      setFilterPopoverOpen,
      activeSavedViewId,
      ...savedViews,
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
      savedViews,
      applyTaskSavedView,
      clearAllTaskFilters,
    ],
  );
}
