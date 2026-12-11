import type {
  Space,
  SpaceId,
  TaskId,
  TaskRecord,
  UpdateTaskInput,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useLocalFirstTaskMutations } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { resolveDefaultWritableSpaceId } from "../shell/new-doc-draft.ts";
import type { TaskSchedulePatch } from "../tasks/schedule-presets.ts";
import { buildScheduleUpdateInput } from "../tasks/tasks-mutation-helpers.ts";

export interface UpdateTaskScheduleVars {
  readonly taskId: TaskId;
  readonly patch: TaskSchedulePatch;
  readonly baseVersion?: number | undefined;
}

/**
 * First-class V2 Task mutations for Daily focus lists & focus rail.
 */
export function useDailyTaskMutations({
  t,
  activeDate,
  spaces,
  defaultSpaceId,
  setSchedulePopoverTaskId,
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly spaces: readonly Space[];
  readonly defaultSpaceId?: SpaceId | undefined;
  readonly setSchedulePopoverTaskId: React.Dispatch<React.SetStateAction<TaskId | null>>;
}) {
  const queryClient = useQueryClient();
  const localTaskMutations = useLocalFirstTaskMutations();

  const updateTaskScheduleMutation = {
    isPending: localTaskMutations.update.isPending,
    variables: localTaskMutations.update.variables
      ? { taskId: localTaskMutations.update.variables.taskId }
      : undefined,
    mutate: (vars: UpdateTaskScheduleVars): void => {
      const patch: UpdateTaskInput = buildScheduleUpdateInput(vars.patch);
      void localTaskMutations.update
        .mutateAsync({
          taskId: vars.taskId,
          patch,
          baseVersion: vars.baseVersion,
        })
        .then((res) => {
          setSchedulePopoverTaskId(null);
          inkadeNotifier.success(t("daily.scheduleUpdatedToast"));
          if (!res.mutationId) {
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
          }
        })
        .catch((err: unknown) => {
          inkadeNotifier.error(t("tasks.rescheduleFailed"), err);
        });
    },
  };

  const toggleFocusTaskMutation = {
    isPending: localTaskMutations.complete.isPending,
    mutate: (vars: { readonly task: TaskRecord; readonly nextCompleted: boolean }): void => {
      void localTaskMutations.complete
        .mutateAsync({
          taskId: vars.task.id,
          completed: vars.nextCompleted,
          baseVersion: vars.task.version,
        })
        .then((res) => {
          if (!res.mutationId) {
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
          }
        })
        .catch((err: unknown) => {
          inkadeNotifier.error(t("tasks.toggleFailed"), err);
        });
    },
  };

  const quickCreateDailyTaskMutation = {
    isPending: localTaskMutations.create.isPending,
    mutateAsync: async (title: string): Promise<TaskRecord | null> => {
      const spaceId = resolveDefaultWritableSpaceId(spaces, undefined, defaultSpaceId);
      try {
        const res = await localTaskMutations.create.mutateAsync({
          input: {
            spaceId,
            title,
            scheduledDate: activeDate,
            parseQuickSyntax: true,
            referenceDate: activeDate,
          },
        });
        inkadeNotifier.success(t("tasks.quickAddCreatedToast"));
        if (!res.mutationId) {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
        }
        return res.task;
      } catch (err) {
        inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err);
        return null;
      }
    },
  };

  return {
    updateTaskScheduleMutation,
    toggleFocusTaskMutation,
    quickCreateDailyTaskMutation,
  };
}
