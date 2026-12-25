import {
  SAVED_VIEW_BOARD_GROUPS,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASKS_GROUP_FILTERS,
  TASKS_STATUS_FILTERS,
  TASKS_VIEW_MODES,
  type ProjectId,
  type SavedView,
  type SavedViewId,
  type SpaceId,
  type TaskPriority,
  type TasksStatusFilter,
  type UserPreferencesPatch,
  type WorkflowStateId,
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

function buildBoardGroupUrlPatch(
  next: ExtendedTasksBoardGroupMode,
): Partial<TasksViewUrlState> {
  if (next === SAVED_VIEW_BOARD_GROUPS.byKey.Schedule) {
    const patch: { boardGroup?: ExtendedTasksBoardGroupMode | undefined } = {};
    patch.boardGroup = undefined;
    return patch;
  }
  return { boardGroup: next };
}

function useTasksDisplayModeState(params: {
  readonly initialViewMode?: TasksWorkspaceMode | undefined;
  readonly urlState?: TasksViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
  readonly embedded?: boolean | undefined;
}) {
  const { embedded = false, initialViewMode, urlState, onUrlStateChange } = params;
  const { preferences, updatePreferences: rawUpdatePreferences } = useUserPreferences();
  const [extendedBoardGroup, setExtendedBoardGroup] = useState<ExtendedTasksBoardGroupMode | null>(null);
  const [prevUrlBoardGroup, setPrevUrlBoardGroup] = useState<ExtendedTasksBoardGroupMode | undefined>(
    urlState?.boardGroup,
  );
  if (urlState?.boardGroup !== prevUrlBoardGroup) {
    setPrevUrlBoardGroup(urlState?.boardGroup);
    if (urlState?.boardGroup !== undefined && extendedBoardGroup !== null) {
      setExtendedBoardGroup(null);
    }
  }
  // Embedded Tasks bodies own their display state so a Project campaign home never mutates
  // the user's global /tasks view preferences.
  const [embeddedDisplay, setEmbeddedDisplay] = useState(() => ({ ...preferences.tasks }));
  const updatePreferences = useCallback(
    (patch: UserPreferencesPatch) => {
      if (!embedded) {
        rawUpdatePreferences(patch);
        return;
      }
      if (patch.tasks) setEmbeddedDisplay((prev) => ({ ...prev, ...patch.tasks } as typeof prev));
    },
    [embedded, rawUpdatePreferences],
  );
  const displayPrefs = embedded ? embeddedDisplay : preferences.tasks;

  const viewMode: TasksWorkspaceMode =
    urlState?.view ?? initialViewMode ?? (embedded ? TASKS_VIEW_MODES.byKey.List : displayPrefs.viewMode);
  const persistedBoardGroup: ExtendedTasksBoardGroupMode = urlState?.boardGroup ?? displayPrefs.boardGroupBy;
  const boardGroupBy: ExtendedTasksBoardGroupMode = extendedBoardGroup ?? persistedBoardGroup;
  const groupFilter: TaskGroupFilter = urlState?.group ?? displayPrefs.groupFilter;
  const prefStatusFilter: TasksStatusFilter = urlState?.status ?? displayPrefs.statusFilter;
  const statusFilter: TaskStatusFilter =
    prefStatusFilter === TASKS_STATUS_FILTERS.byKey.Done
      ? SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed
      : prefStatusFilter;

  const setViewMode = useCallback(
    (next: TasksWorkspaceMode) => {
      updatePreferences({ tasks: { viewMode: next } });
      onUrlStateChange?.({ view: next });
    },
    [onUrlStateChange, updatePreferences],
  );
  const setBoardGroupBy = useCallback(
    (next: ExtendedTasksBoardGroupMode) => {
      if (isPersistedBoardGroup(next)) {
        setExtendedBoardGroup(null);
        updatePreferences({ tasks: { boardGroupBy: next } });
      } else {
        setExtendedBoardGroup(next);
      }
      onUrlStateChange?.(buildBoardGroupUrlPatch(next));
    },
    [onUrlStateChange, updatePreferences],
  );
  const setGroupFilter = useCallback(
    (next: TaskGroupFilter) => onUrlStateChange?.({ group: next }),
    [onUrlStateChange],
  );
  const setStatusFilter = useCallback(
    (next: TaskStatusFilter) =>
      onUrlStateChange?.({
        status: next === SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed ? TASKS_STATUS_FILTERS.byKey.Done : next,
      }),
    [onUrlStateChange],
  );
  const setQuickAddPreset = useCallback(
    (next: QuickAddPreset) => updatePreferences({ tasks: { quickAddPreset: next } }),
    [updatePreferences],
  );
  const setShowCompletedInAll = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof updater === "function" ? updater(displayPrefs.showCompletedInAll) : updater;
      updatePreferences({ tasks: { showCompletedInAll: next } });
    },
    [displayPrefs.showCompletedInAll, updatePreferences],
  );
  const setShowCardDetails = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof updater === "function" ? updater(displayPrefs.showCardDetails) : updater;
      updatePreferences({ tasks: { showCardDetails: next } });
    },
    [displayPrefs.showCardDetails, updatePreferences],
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
      setExtendedBoardGroup,
      groupFilter,
      setGroupFilter,
      statusFilter,
      setStatusFilter,
      quickAddPreset: displayPrefs.quickAddPreset,
      setQuickAddPreset,
      showCompletedInAll: displayPrefs.showCompletedInAll,
      setShowCompletedInAll,
      showCardDetails: displayPrefs.showCardDetails,
      setShowCardDetails,
    }),
    [
      displayPrefs.quickAddPreset,
      displayPrefs.showCardDetails,
      displayPrefs.showCompletedInAll,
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

function isPersistedBoardGroup(
  mode: ExtendedTasksBoardGroupMode,
): mode is TasksBoardGroupMode {
  return mode === SAVED_VIEW_BOARD_GROUPS.byKey.Schedule || mode === SAVED_VIEW_BOARD_GROUPS.byKey.Priority;
}

function buildSavedViewNavigationPatch(
  viewId: SavedViewId,
  restored: ReturnType<typeof deserializeSavedViewTaskFilter>,
): Partial<TasksViewUrlState> {
  return {
    viewId,
    view: restored.viewMode,
    ...buildBoardGroupUrlPatch(restored.boardGroup),
    group: restored.group,
    status: restored.resolvedStatus,
    filter: serializeTaskFilterUrlParam(restored.filterRules),
    ...serializeTaskFilterToUrl(restored.filterState),
  };
}

function useTaskSavedViewActions({
  display,
  onUrlStateChange,
  setActiveSavedViewId,
  setLocalFilters,
}: {
  readonly display: {
    readonly updatePreferences: (patch: UserPreferencesPatch) => void;
    readonly setExtendedBoardGroup: (next: ExtendedTasksBoardGroupMode | null) => void;
  };
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
  readonly setActiveSavedViewId: (viewId: SavedViewId | null) => void;
  readonly setLocalFilters: React.Dispatch<React.SetStateAction<TaskFilterState>>;
}) {
  const applyTaskSavedView = useCallback(
    (view: SavedView | null): readonly ActiveFilterRule[] => {
      if (!view) {
        setActiveSavedViewId(null);
        setLocalFilters(DEFAULT_TASK_FILTER_STATE);
        display.setExtendedBoardGroup(null);
        display.updatePreferences({
          tasks: {
            viewMode: TASKS_VIEW_MODES.byKey.List,
            boardGroupBy: SAVED_VIEW_BOARD_GROUPS.byKey.Schedule,
            groupFilter: TASKS_GROUP_FILTERS.byKey.Today,
            statusFilter: TASKS_STATUS_FILTERS.byKey.Open,
          },
        });
        onUrlStateChange?.({
          viewId: undefined,
          view: TASKS_VIEW_MODES.byKey.List,
          ...buildBoardGroupUrlPatch(SAVED_VIEW_BOARD_GROUPS.byKey.Schedule),
          group: TASKS_GROUP_FILTERS.byKey.Today,
          status: TASKS_STATUS_FILTERS.byKey.Open,
          filter: undefined,
          ...serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE),
        });
        return [];
      }
      const restored = deserializeSavedViewTaskFilter(view.filter.taskFilter ?? {});
      setActiveSavedViewId(view.id);
      setLocalFilters(restored.filterState);
      if (isPersistedBoardGroup(restored.boardGroup)) {
        display.setExtendedBoardGroup(null);
        display.updatePreferences({
          tasks: {
            viewMode: restored.viewMode,
            boardGroupBy: restored.boardGroup,
            groupFilter: restored.group,
            statusFilter: restored.resolvedStatus,
          },
        });
      } else {
        display.setExtendedBoardGroup(restored.boardGroup);
        display.updatePreferences({
          tasks: {
            viewMode: restored.viewMode,
            groupFilter: restored.group,
            statusFilter: restored.resolvedStatus,
          },
        });
      }
      onUrlStateChange?.(buildSavedViewNavigationPatch(view.id, restored));
      return restored.filterRules;
    },
    [display, onUrlStateChange, setActiveSavedViewId, setLocalFilters],
  );

  const clearAllTaskFilters = useCallback(() => {
    setActiveSavedViewId(null);
    setLocalFilters(DEFAULT_TASK_FILTER_STATE);
    display.updatePreferences({
      tasks: { groupFilter: TASKS_GROUP_FILTERS.byKey.All, statusFilter: TASKS_STATUS_FILTERS.byKey.Open },
    });
    onUrlStateChange?.({
      viewId: undefined,
      group: TASKS_GROUP_FILTERS.byKey.All,
      status: TASKS_STATUS_FILTERS.byKey.Open,
      filter: undefined,
      ...serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE),
    });
  }, [display, onUrlStateChange, setActiveSavedViewId, setLocalFilters]);

  return { applyTaskSavedView, clearAllTaskFilters };
}

export function useTasksFilterAndUrlState({
  initialViewMode,
  urlState,
  onUrlStateChange,
  embedded,
  lockedProjectId,
  lockedSpaceId,
}: Pick<
  TasksViewProps,
  "initialViewMode" | "urlState" | "onUrlStateChange" | "embedded" | "lockedProjectId" | "lockedSpaceId"
>) {
  const display = useTasksDisplayModeState({ initialViewMode, urlState, onUrlStateChange, embedded });
  const isUrlControlled = Boolean(onUrlStateChange);
  const [localSavedViewId, setLocalSavedViewId] = useState<SavedViewId | null>(
    () => urlState?.viewId ?? null,
  );
  const [localAgendaDate, setLocalAgendaDate] = useState<string | undefined>(
    () => urlState?.agendaDate,
  );
  const activeSavedViewId: SavedViewId | null = isUrlControlled
    ? (urlState?.viewId ?? null)
    : localSavedViewId;
  const agendaDate: string | undefined = isUrlControlled ? urlState?.agendaDate : localAgendaDate;
  const setActiveSavedViewId = useCallback(
    (viewId: SavedViewId | null) => {
      setLocalSavedViewId(viewId);
      onUrlStateChange?.({ viewId: viewId ?? undefined });
    },
    [onUrlStateChange],
  );
  const setAgendaDate = useCallback(
    (next: string | undefined) => {
      setLocalAgendaDate(next);
      onUrlStateChange?.({ agendaDate: next });
    },
    [onUrlStateChange],
  );
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);

  const [localFilters, setLocalFilters] = useState<TaskFilterState>(() => ({
    status: display.statusFilter,
    statusId: urlState?.statusId ?? null,
    priority: urlState?.priority ?? null,
    projectId: lockedProjectId ?? urlState?.project ?? null,
    spaceId: lockedSpaceId ?? urlState?.space ?? null,
    tag: urlState?.tag ?? null,
    query: urlState?.q ?? "",
  }));

  const filterState: TaskFilterState = useMemo(
    () => ({
      ...(isUrlControlled
        ? {
            statusId: urlState?.statusId ?? null,
            priority: urlState?.priority ?? null,
            projectId: lockedProjectId ?? urlState?.project ?? null,
            spaceId: lockedSpaceId ?? urlState?.space ?? null,
            tag: urlState?.tag ?? null,
            query: urlState?.q ?? "",
          }
        : localFilters),
      status: display.statusFilter,
    }),
    [display.statusFilter, isUrlControlled, lockedProjectId, lockedSpaceId, localFilters, urlState],
  );

  const currentTag = filterState.tag ?? "";
  const baseSetters = useTasksFilterFieldSetters({ currentTag, setLocalFilters, onUrlStateChange });
  const fieldSetters = useMemo(
    () => ({
      ...baseSetters,
      setProjectFilter: lockedProjectId ? () => undefined : baseSetters.setProjectFilter,
      setSpaceFilter: lockedSpaceId ? () => undefined : baseSetters.setSpaceFilter,
    }),
    [baseSetters, lockedProjectId, lockedSpaceId],
  );

  const { applyTaskSavedView, clearAllTaskFilters } = useTaskSavedViewActions({
    display,
    onUrlStateChange,
    setActiveSavedViewId: setLocalSavedViewId,
    setLocalFilters,
  });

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
      agendaDate,
      setAgendaDate,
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
      setActiveSavedViewId,
      agendaDate,
      setAgendaDate,
      applyTaskSavedView,
      clearAllTaskFilters,
    ],
  );
}
