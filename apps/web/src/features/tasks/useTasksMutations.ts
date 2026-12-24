import {
  TASK_RECURRENCE_MODES,
  type ProjectId,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import { computeNextRecurrenceDate } from "@inkade/core/schedule-runtime";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useLocalFirstTaskMutations } from "@inkade/client-runtime";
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
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { invalidateAllTaskDomainCaches } from "./tasks-local-first-helpers.ts";
import {
  buildScheduleUpdateInput,
  resolveSchedulePastDeadlineNotice,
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
  readonly onRetainFailedSelection?: ((failedIds: readonly TaskId[]) => void) | undefined;
}

function resolveUpdatedFieldLabel(
  patch: TaskSchedulePatch,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (patch.statusId !== undefined) return t("entities.boardFieldStatus");
  if (patch.projectId !== undefined) return t("entities.boardFieldProject");
  if (patch.priority !== undefined) return t("entities.boardFieldPriority");
  return t("entities.boardFieldSchedule");
}

function buildScheduleRevertPatch(task: TaskRecord, patch: TaskSchedulePatch): UpdateTaskInput {
  return {
    ...(patch.statusId !== undefined ? { statusId: task.statusId } : {}),
    ...(patch.projectId !== undefined ? { projectId: task.projectId } : {}),
    ...(patch.priority !== undefined ? { priority: task.priority } : {}),
    ...(patch.scheduledDate !== undefined
      ? {
          scheduledDate: task.scheduledDate,
          scheduledEndDate: task.scheduledEndDate ?? null,
        }
      : {}),
    ...(patch.scheduledSlot !== undefined ? { scheduledSlot: task.scheduledSlot } : {}),
    ...(patch.scheduledStartMin !== undefined ? { scheduledStartMin: task.scheduledStartMin } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: task.durationMin } : {}),
    ...(patch.orderKey !== undefined ? { orderKey: task.orderKey } : {}),
  };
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
      markRecentlyCompleted(vars.task.id, vars.nextCompleted);
      void localTaskMutations.complete
        .mutateAsync({ taskId: vars.task.id, completed: vars.nextCompleted, baseVersion: vars.task.version })
        .then((res) => {
          if (vars.nextCompleted && !vars.skipUndo) {
            const title = vars.task.title || t("common.untitled");
            const resolved = res.task ?? vars.task;
            const spawnedRecurring =
              Boolean(resolved.spawnedNextTaskId) ||
              Boolean(vars.task.completedAt === null && vars.task.recurrenceRule && !vars.task.spawnedNextTaskId);
            const anchorDate =
              resolved.recurrenceMode === TASK_RECURRENCE_MODES.byKey.Completion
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
              timeout: 5000,
              undoLabel: t("common.undo"),
              undoErrorTitle: t("tasks.toggleFailed"),
              onUndo: async () => {
                const latest =
                  queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(vars.task.id)) ??
                  resolved;
                const undoRes = await localTaskMutations.complete.mutateAsync({
                  taskId: latest.id,
                  completed: false,
                  baseVersion: latest.version,
                });
                markRecentlyCompleted(vars.task.id, false);
                if (!undoRes.mutationId) {
                  await Promise.all(invalidateAllTaskDomainCaches(queryClient, vars.task.id));
                }
              },
            });
          }
          if (!res.mutationId) {
            void Promise.all(invalidateAllTaskDomainCaches(queryClient, vars.task.id));
          }
        })
        .catch((err: unknown) => {
          markRecentlyCompleted(vars.task.id, false);
          inkadeNotifier.error(t("tasks.toggleFailed"), err);
        });
    },
  };

  const updateScheduleMutation = {
    isPending: localTaskMutations.update.isPending,
    variables: localTaskMutations.update.variables ? { taskId: localTaskMutations.update.variables.taskId } : undefined,
    mutate: (vars: {
      readonly task: TaskRecord;
      readonly patch: TaskSchedulePatch;
      readonly suppressUndoToast?: boolean | undefined;
    }): void => {
      void updateScheduleMutation.mutateAsync(vars).catch(() => undefined);
    },
    mutateAsync: async (vars: {
      readonly task: TaskRecord;
      readonly patch: TaskSchedulePatch;
      readonly suppressUndoToast?: boolean | undefined;
    }): Promise<void> => {
      if (isReadOnly) throw new Error("Read-only mode");
      try {
        const res = await localTaskMutations.update.mutateAsync({ taskId: vars.task.id, patch: buildScheduleUpdateInput(vars.patch), baseVersion: vars.task.version });
        setWhenOpenTaskId(null);
        if (!vars.suppressUndoToast) {
          const revertPatch = buildScheduleRevertPatch(vars.task, vars.patch);
          const hasRevertFields = Object.keys(revertPatch).length > 0;
          const fieldLabel = resolveUpdatedFieldLabel(vars.patch, t);
          if (hasRevertFields) {
            inkadeNotifier.withUndo({
              title: t("entities.boardScheduleUpdatedToast", { field: fieldLabel }),
              timeout: 4500,
              undoLabel: t("common.undo"),
              undoErrorTitle: t("tasks.rescheduleFailed"),
              onUndo: async () => {
                const latest =
                  queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(vars.task.id)) ??
                  res.task ??
                  vars.task;
                const undoRes = await localTaskMutations.update.mutateAsync({
                  taskId: latest.id,
                  patch: revertPatch,
                  baseVersion: latest.version,
                });
                if (!undoRes.mutationId) {
                  await Promise.all(invalidateAllTaskDomainCaches(queryClient, vars.task.id));
                }
              },
            });
          } else {
            inkadeNotifier.success(resolveScheduleUpdateToastMessage(vars.patch, todayStr, t));
          }
        }
        const pastDeadline = resolveSchedulePastDeadlineNotice(vars.task, vars.patch, t);
        if (pastDeadline) {
          inkadeNotifier.warning(pastDeadline.title, pastDeadline.description);
        }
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
  const coreMutations = useTaskCoreMutations({ t, isReadOnly, todayStr });
  const batchAndBinding = useTaskBatchAndBindingMutations({
    t,
    isReadOnly,
    onClearBatchSelection: options.onClearBatchSelection,
    onRetainFailedSelection: options.onRetainFailedSelection,
  });
  const quickAddAndDelete = useTaskQuickAddAndDeleteMutations(options);
  const convertNoteToDocMutation = useTaskConvertNoteMutation({ t, isReadOnly, spaces: options.spaces, navigation: options.navigation });

  return {
    ...coreMutations,
    ...batchAndBinding,
    ...quickAddAndDelete,
    convertNoteToDocMutation,
  };
}
