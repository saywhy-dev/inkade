import { isTaskSavedView, type SavedView, type SavedViewId } from "@inkade/core";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useDeleteSavedViewMutation,
  useInkadeMutation,
  useInkadeSavedViews,
} from "@inkade/sdk/react";
import { useMemo } from "react";
import type { SharedI18nTranslateFn } from "../../shared/formatters.ts";
import type { ActiveFilterRule } from "../../shell/unified-filter-logic.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { serializeTaskFilterToSavedView, type TaskFilterState } from "../task-filters.ts";
import type {
  TaskGroupFilter,
  TasksBoardGroupMode,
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
  readonly boardGroupBy: TasksBoardGroupMode;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
}) {
  const savedViewsQuery = useInkadeSavedViews();
  const taskSavedViews = useMemo(
    () => (savedViewsQuery.data ?? []).filter(isTaskSavedView),
    [savedViewsQuery.data],
  );

  const createTaskSavedViewMutation = useInkadeMutation<SavedView, string>(
    {
      mutationFn: (client, name) =>
        client.savedViews.create({
          name: name.trim(),
          filter: {
            target: "tasks",
            taskFilter: serializeTaskFilterToSavedView(filterState, {
              viewMode,
              boardGroupBy,
              groupFilter,
              statusFilter,
              filterRules,
            }),
          },
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.savedViewChanged(queryClient),
    },
    {
      onSuccess: (created) => {
        setActiveSavedViewId(created.id);
        inkadeNotifier.success(t("tasks.savedViewCreated", { name: created.name }));
      },
      onError: (err) => inkadeNotifier.error(t("tasks.savedViewActionFailed"), err),
    },
  );

  const deleteTaskSavedViewMutation = useDeleteSavedViewMutation({
    onSuccess: (_, deletedId) => {
      if (activeSavedViewId === deletedId) setActiveSavedViewId(null);
      inkadeNotifier.success(t("tasks.savedViewDeleted"));
    },
    onError: (err) => inkadeNotifier.error(t("tasks.savedViewActionFailed"), err),
  });

  // Stable identity: `useTasksFilterAndUrlState` spreads this into its own memoized return object.
  return useMemo(
    () => ({
      taskSavedViews,
      createTaskSavedViewMutation,
      deleteTaskSavedViewMutation,
    }),
    [taskSavedViews, createTaskSavedViewMutation, deleteTaskSavedViewMutation],
  );
}
