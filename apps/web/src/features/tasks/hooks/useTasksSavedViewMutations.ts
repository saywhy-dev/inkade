import { isTaskSavedView, type SavedView, type SavedViewId, CORE_ENTITY_TYPES, SAVED_VIEW_TARGETS } from "@inkade/core";
import { useInkadeMutation, useInkadeSavedViews } from "@inkade/client-runtime";
import { useMemo } from "react";
import type { SharedI18nTranslateFn } from "../../shared/formatters.ts";
import { useLocalFirstSavedViewMutations } from "../../shared/local-first-saved-view.ts";
import type { ActiveFilterRule } from "../../shell/unified-filter-logic.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { serializeTaskFilterToSavedView, type TaskFilterState } from "../task-filters.ts";
import type {
  ExtendedTasksBoardGroupMode,
  TaskGroupFilter,
  TaskStatusFilter,
  TasksWorkspaceMode,
} from "../types.ts";

export function useTasksSavedViewMutations({
  t,
  activeSavedViewId,
  setActiveSavedViewId,
  filterState,
  filterRules,
  viewMode,
  boardGroupBy,
  groupFilter,
  statusFilter,
}: {
  readonly t: SharedI18nTranslateFn;
  readonly activeSavedViewId: SavedViewId | null;
  readonly setActiveSavedViewId: (id: SavedViewId | null) => void;
  readonly filterState: TaskFilterState;
  readonly filterRules?: readonly ActiveFilterRule[] | undefined;
  readonly viewMode: TasksWorkspaceMode;
  readonly boardGroupBy: ExtendedTasksBoardGroupMode;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
}) {
  const savedViewsQuery = useInkadeSavedViews();
  const savedViewMutations = useLocalFirstSavedViewMutations();
  const taskSavedViews = useMemo(
    () => (savedViewsQuery.data ?? []).filter(isTaskSavedView),
    [savedViewsQuery.data],
  );

  const currentTaskFilter = useMemo(
    () =>
      serializeTaskFilterToSavedView(filterState, {
        viewMode,
        boardGroupBy,
        groupFilter,
        statusFilter,
        filterRules,
      }),
    [boardGroupBy, filterRules, filterState, groupFilter, statusFilter, viewMode],
  );

  const activeSavedView = useMemo(
    () =>
      activeSavedViewId
        ? (taskSavedViews.find((view) => view.id === activeSavedViewId) ?? null)
        : null,
    [activeSavedViewId, taskSavedViews],
  );

  const isSavedViewDirty = useMemo(() => {
    if (!activeSavedView) return false;
    let savedFilter: object = {};
    if (activeSavedView.filter.taskFilter) {
      savedFilter = activeSavedView.filter.taskFilter;
    }
    return JSON.stringify(savedFilter) !== JSON.stringify(currentTaskFilter);
  }, [activeSavedView, currentTaskFilter]);

  const createTaskSavedViewMutation = useInkadeMutation<SavedView, string>(
    {
      mutationFn: (_client, name) =>
        savedViewMutations.create.mutateAsync({
          targetEntityType: CORE_ENTITY_TYPES.byKey.Task,
          name: name.trim(),
          filter: {
            target: SAVED_VIEW_TARGETS.byKey.Tasks,
            targetEntityType: CORE_ENTITY_TYPES.byKey.Task,
            taskFilter: currentTaskFilter,
          },
        }),
    },
    {
      networkMode: "always",
      onSuccess: (created) => {
        setActiveSavedViewId(created.id);
        inkadeNotifier.success(t("tasks.savedViewCreated", { name: created.name }));
      },
      onError: (err) => inkadeNotifier.error(t("tasks.savedViewActionFailed"), err),
    },
  );

  const updateTaskSavedViewMutation = useInkadeMutation<SavedView, SavedView>(
    {
      mutationFn: (_client, view) =>
        savedViewMutations.update.mutateAsync({
          view,
          patch: {
            filter: {
              ...view.filter,
              target: SAVED_VIEW_TARGETS.byKey.Tasks,
              targetEntityType: CORE_ENTITY_TYPES.byKey.Task,
              taskFilter: currentTaskFilter,
            },
          },
        }),
    },
    {
      networkMode: "always",
      onSuccess: (updated) => {
        inkadeNotifier.success(t("entities.savedViewUpdatedToast", { name: updated.name }));
      },
      onError: (err) => inkadeNotifier.error(t("tasks.savedViewActionFailed"), err),
    },
  );

  const deleteTaskSavedViewMutation = useInkadeMutation<void, SavedViewId>(
    {
      mutationFn: (_client, viewId) => savedViewMutations.remove.mutateAsync(viewId),
    },
    {
      networkMode: "always",
      onSuccess: (_, deletedId) => {
        if (activeSavedViewId === deletedId) setActiveSavedViewId(null);
        inkadeNotifier.success(t("tasks.savedViewDeleted"));
      },
      onError: (err) => inkadeNotifier.error(t("tasks.savedViewActionFailed"), err),
    },
  );

  return useMemo(
    () => ({
      taskSavedViews,
      activeSavedView,
      isSavedViewDirty,
      createTaskSavedViewMutation,
      updateTaskSavedViewMutation,
      deleteTaskSavedViewMutation,
    }),
    [
      taskSavedViews,
      activeSavedView,
      isSavedViewDirty,
      createTaskSavedViewMutation,
      updateTaskSavedViewMutation,
      deleteTaskSavedViewMutation,
    ],
  );
}
