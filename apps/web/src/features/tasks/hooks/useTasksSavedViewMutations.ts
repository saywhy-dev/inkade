import { isTaskSavedView, type SavedViewId } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useDeleteSavedViewMutation,
  useInkadeClient,
  useInkadeSavedViews,
} from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { SharedI18nTranslateFn } from "../../shared/formatters.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { serializeTaskFilterToSavedView, type TaskFilterState } from "../task-filters.ts";
import type { TaskGroupFilter, TasksBoardGroupMode, TaskStatusFilter, TasksWorkspaceMode } from "../types.ts";

export function useTasksSavedViewMutations({
  t,
  activeSavedViewId,
  setActiveSavedViewId,
  filterState,
  viewMode,
  boardGroupBy,
  groupFilter,
  statusFilter,
}: {
  readonly t: SharedI18nTranslateFn;
  readonly activeSavedViewId: SavedViewId | null;
  readonly setActiveSavedViewId: (id: SavedViewId | null) => void;
  readonly filterState: TaskFilterState;
  readonly viewMode: TasksWorkspaceMode;
  readonly boardGroupBy: TasksBoardGroupMode;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
}) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const savedViewsQuery = useInkadeSavedViews();
  const taskSavedViews = useMemo(
    () => (savedViewsQuery.data ?? []).filter(isTaskSavedView),
    [savedViewsQuery.data],
  );

  const createTaskSavedViewMutation = useMutation({
    mutationFn: async (name: string) =>
      client.savedViews.create({
        name: name.trim(),
        filter: {
          target: "tasks",
          taskFilter: serializeTaskFilterToSavedView(filterState, {
            viewMode,
            boardGroupBy,
            groupFilter,
            statusFilter,
          }),
        },
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.savedViews() });
      setActiveSavedViewId(created.id);
      inkadeNotifier.success(t("tasks.savedViewCreated", { name: created.name }));
    },
    onError: (err) => inkadeNotifier.error(t("tasks.savedViewActionFailed"), err),
  });

  const deleteTaskSavedViewMutation = useDeleteSavedViewMutation({
    onSuccess: (_, deletedId) => {
      if (activeSavedViewId === deletedId) setActiveSavedViewId(null);
      inkadeNotifier.success(t("tasks.savedViewDeleted"));
    },
    onError: (err) => inkadeNotifier.error(t("tasks.savedViewActionFailed"), err),
  });

  return {
    taskSavedViews,
    createTaskSavedViewMutation,
    deleteTaskSavedViewMutation,
  };
}
