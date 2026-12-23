import {
  buildScheduleTaskForTodayPatch,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useLocalFirstTaskMutations } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../shell/notifier.ts";
import { resolveDefaultWritableSpaceId } from "../shell/new-doc-draft.ts";
import { resolveDailyQuickTaskInput } from "./daily-task-intent.ts";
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
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly spaces: readonly Space[];
  readonly defaultSpaceId?: SpaceId | undefined;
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
    mutateAsync: async (draft: {
      readonly rawText: string;
      readonly dismissedTokenIds?: readonly string[] | undefined;
      readonly descriptionMarkdown?: string | undefined;
    }): Promise<TaskRecord | null> => {
      try {
        if (!defaultSpaceId && !spaces.some((s) => s.archivedAt === null)) {
          throw new Error(t("dropzone.noTargetSpaceError"));
        }
        const spaceId = resolveDefaultWritableSpaceId(spaces, undefined, defaultSpaceId);
        // The composer already resolved the NLP tokens; submit the clean title plus structured
        // fields so `!p1` / `45m` can never survive in the saved title.
        const input = resolveDailyQuickTaskInput({
          rawText: draft.rawText,
          activeDate,
          spaceId,
          ...(draft.dismissedTokenIds?.length ? { dismissedTokenIds: draft.dismissedTokenIds } : {}),
          ...(draft.descriptionMarkdown ? { descriptionMarkdown: draft.descriptionMarkdown } : {}),
        });
        const res = await localTaskMutations.create.mutateAsync({ input });
        inkadeNotifier.success(t("tasks.quickAddCreatedToast"));
        if (!res.mutationId) {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
        }
        return res.task;
      } catch (err) {
        inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err);
        // Rethrow so the composer keeps the draft instead of clearing a failed entry.
        throw err;
      }
    },
  };

  const saveTaskDetailMutation = {
    isPending: localTaskMutations.update.isPending,
    mutateAsync: async (vars: {
      readonly task: TaskRecord;
      readonly patch: UpdateTaskInput;
    }): Promise<void> => {
      const res = await localTaskMutations.update.mutateAsync({
        taskId: vars.task.id,
        patch: vars.patch,
        baseVersion: vars.task.version,
      });
      if (!res.mutationId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
      }
    },
  };

  const deleteTaskDetailMutation = {
    isPending: localTaskMutations.remove.isPending,
    mutateAsync: async (task: TaskRecord): Promise<void> => {
      try {
        const res = await localTaskMutations.remove.mutateAsync({ taskId: task.id });
        inkadeNotifier.success(t("tasks.deleteSuccessToast"));
        if (!res.mutationId) {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
        }
      } catch (err) {
        inkadeNotifier.error(t("tasks.deleteFailedToast"), err);
        throw err;
      }
    },
  };

  const scheduleTaskForTodayMutation = {
    isPending: localTaskMutations.update.isPending,
    variables: localTaskMutations.update.variables
      ? { taskId: localTaskMutations.update.variables.taskId }
      : undefined,
    mutate: (vars: { readonly task: TaskRecord; readonly todayDate: string }): void => {
      const patch: UpdateTaskInput = buildScheduleTaskForTodayPatch(vars.task, vars.todayDate);
      void localTaskMutations.update
        .mutateAsync({
          taskId: vars.task.id,
          patch,
          baseVersion: vars.task.version,
        })
        .then((res) => {
          inkadeNotifier.success(t("daily.yesterdayRolloverScheduledTodayToast"));
          if (!res.mutationId) {
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
          }
        })
        .catch((err: unknown) => {
          inkadeNotifier.error(t("daily.yesterdayRolloverScheduleFailed"), err);
        });
    },
  };

  return {
    updateTaskScheduleMutation,
    scheduleTaskForTodayMutation,
    toggleFocusTaskMutation,
    quickCreateDailyTaskMutation,
    saveTaskDetailMutation,
    deleteTaskDetailMutation,
  };
}
