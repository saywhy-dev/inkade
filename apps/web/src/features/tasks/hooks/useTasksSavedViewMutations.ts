import { isTaskSavedView, type SavedView, type SavedViewId } from "@inkade/core";
import { useInkadeMutation, useInkadeSavedViews } from "@inkade/sdk/react";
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

  const createTaskSavedViewMutation = useInkadeMutation<SavedView, string>(
    {
      mutationFn: (_client, name) =>
        savedViewMutations.create.mutateAsync({
          targetEntityType: "task",
          name: name.trim(),
          filter: {
            target: "tasks",
            targetEntityType: "task",
            taskFilter: serializeTaskFilterToSavedView(filterState, {
              viewMode,
              boardGroupBy,
              groupFilter,
              statusFilter,
              filterRules,
            }),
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
      createTaskSavedViewMutation,
      deleteTaskSavedViewMutation,
    }),
    [taskSavedViews, createTaskSavedViewMutation, deleteTaskSavedViewMutation],
  );
}
