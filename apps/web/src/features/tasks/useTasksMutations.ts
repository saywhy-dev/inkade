import {
  computeNextRecurrenceDate,
  type ProjectId,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useLocalFirstTaskMutations } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useRecentlyCompletedTasks } from "./hooks/useRecentlyCompletedTasks.ts";
import {
  useTaskBatchAndBindingMutations,
  useTaskConvertNoteMutation,
  useTaskQuickAddAndDeleteMutations,
} from "./hooks/useTaskLifecycleMutations.ts";
import { useTasksQuickAddState } from "./hooks/useTasksQuickAddState.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { invalidateAllTaskDomainCaches } from "./tasks-local-first-helpers.ts";
import {
  buildScheduleUpdateInput,
  resolveScheduleUpdateToastMessage,
} from "./tasks-mutation-helpers.ts";
import type { QuickAddPreset } from "./types.ts";

export interface UseTasksMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly tomorrowStr: string;
  readonly quickAddPreset: QuickAddPreset;
  readonly spaceFilter: SpaceId | null;
  readonly projectFilter: ProjectId | null;
  readonly spaces: readonly Space[];
  readonly navigation: AppNavigationAdapter;
  readonly onCreatedTask: (task: TaskRecord) => void;
  readonly onClearBatchSelection: () => void;
}

function useTaskCoreMutations({ t, isReadOnly, todayStr }: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly todayStr: string;
}) {
  const { recentlyCompletedIds, markRecentlyCompleted } = useRecentlyCompletedTasks();
  const [whenOpenTaskId, setWhenOpenTaskId] = useState<TaskId | null>(null);
  const localTaskMutations = useLocalFirstTaskMutations();
  const queryClient = useQueryClient();

  const toggleTodoMutation = {
    isPending: localTaskMutations.complete.isPending,
    mutate: (vars: { readonly task: TaskRecord; readonly nextCompleted: boolean; readonly skipUndo?: boolean }): void => {
      if (isReadOnly) return;
      void localTaskMutations.complete
        .mutateAsync({ taskId: vars.task.id, completed: vars.nextCompleted, baseVersion: vars.task.version })
        .then((res) => {
          markRecentlyCompleted(vars.task.id, vars.nextCompleted);
          if (vars.nextCompleted && !vars.skipUndo) {
            const title = vars.task.title || t("common.untitled");
            const resolved = res.task ?? vars.task;
            const spawnedRecurring =
              Boolean(resolved.spawnedNextTaskId) ||
              Boolean(vars.task.completedAt === null && vars.task.recurrenceRule && !vars.task.spawnedNextTaskId);
            const anchorDate =
              resolved.recurrenceMode === "completion"
                ? todayStr
                : (resolved.scheduledDate ?? resolved.dueDate ?? todayStr);
            const nextDate = resolved.recurrenceRule
              ? computeNextRecurrenceDate(anchorDate, resolved.recurrenceRule)
              : (resolved.scheduledDate ?? todayStr);
            const toastTitle = spawnedRecurring
              ? t("tasks.recurringSpawnedToast", { title, date: nextDate })
              : t("tasks.completedUndoToast", { title });
            inkadeNotifier.withUndo({
              title: toastTitle,
              onUndo: () => {
                const latest =
                  queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(vars.task.id)) ??
                  resolved;
                toggleTodoMutation.mutate({
                  task: latest,
                  nextCompleted: false,
                  skipUndo: true,
                });
              },
            });
          }
          if (!res.mutationId) {
            void Promise.all(invalidateAllTaskDomainCaches(queryClient, vars.task.id));
          }
        })
        .catch((err: unknown) => inkadeNotifier.error(t("tasks.toggleFailed"), err));
    },
  };

  const updateScheduleMutation = {
    isPending: localTaskMutations.update.isPending,
    variables: localTaskMutations.update.variables ? { taskId: localTaskMutations.update.variables.taskId } : undefined,
    mutate: (vars: { readonly task: TaskRecord; readonly patch: TaskSchedulePatch }): void => {
      void updateScheduleMutation.mutateAsync(vars).catch(() => undefined);
    },
    mutateAsync: async (vars: { readonly task: TaskRecord; readonly patch: TaskSchedulePatch }): Promise<void> => {
      if (isReadOnly) throw new Error("Read-only mode");
      try {
        const res = await localTaskMutations.update.mutateAsync({ taskId: vars.task.id, patch: buildScheduleUpdateInput(vars.patch), baseVersion: vars.task.version });
        setWhenOpenTaskId(null);
        inkadeNotifier.success(resolveScheduleUpdateToastMessage(vars.patch, todayStr, t));
        if (!res.mutationId) {
          void Promise.all(invalidateAllTaskDomainCaches(queryClient, vars.task.id));
        }
      } catch (err) {
        inkadeNotifier.error(t("tasks.rescheduleFailed"), err);
        throw err;
      }
    },
  };

  const updateDetailMutation = {
    isPending: localTaskMutations.update.isPending,
    mutateAsync: async (vars: { readonly task: TaskRecord; readonly patch: UpdateTaskInput }): Promise<void> => {
      if (isReadOnly) throw new Error("Read-only mode");
      try {
        const res = await localTaskMutations.update.mutateAsync({ taskId: vars.task.id, patch: vars.patch, baseVersion: vars.task.version });
        if (!res.mutationId) {
          void Promise.all(invalidateAllTaskDomainCaches(queryClient, vars.task.id));
        }
      } catch (err) {
        const isScheduleOnly = vars.patch.scheduledDate !== undefined || vars.patch.scheduledStartMin !== undefined || vars.patch.scheduledSlot !== undefined || vars.patch.durationMin !== undefined;
        inkadeNotifier.error(isScheduleOnly ? t("tasks.rescheduleFailed") : t("tasks.detailSaveFailed"), err);
        throw err;
      }
    },
  };

  return { whenOpenTaskId, setWhenOpenTaskId, recentlyCompletedIds, toggleTodoMutation, updateScheduleMutation, updateDetailMutation };
}

export function useTasksMutations(options: UseTasksMutationsOptions) {
  const { t, isReadOnly, todayStr } = options;
  const quickAddState = useTasksQuickAddState({ t, todayStr });
  const coreMutations = useTaskCoreMutations({ t, isReadOnly, todayStr });
  const batchAndBinding = useTaskBatchAndBindingMutations({ t, isReadOnly, onClearBatchSelection: options.onClearBatchSelection });
  const quickAddAndDelete = useTaskQuickAddAndDeleteMutations({ ...options, resetQuickAdd: quickAddState.resetQuickAdd });
  const convertNoteToDocMutation = useTaskConvertNoteMutation({ t, isReadOnly, spaces: options.spaces, navigation: options.navigation });

  const handleQuickAddSubmit = quickAddState.quickAddForm.handleSubmit((values) => {
    const trimmed = values.text.trim();
    if (!trimmed || quickAddAndDelete.quickAddMutation.isPending) return;
    quickAddAndDelete.quickAddMutation.mutate({
      rawText: trimmed,
      descriptionMarkdown: quickAddState.quickAddNote,
      spaceId: quickAddState.quickAddSpaceId ?? options.spaceFilter ?? undefined,
      projectId: quickAddState.quickAddProjectId ?? options.projectFilter ?? undefined,
      statusId: quickAddState.quickAddStatusId ?? undefined,
    });
  });

  return {
    ...quickAddState,
    ...coreMutations,
    ...batchAndBinding,
    ...quickAddAndDelete,
    convertNoteToDocMutation,
    handleQuickAddSubmit,
  };
}
