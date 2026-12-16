import type {
  TaskPriority,
  TaskRecord,
  WorkflowStateId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useLocalFirstTaskMutations, type UseLocalFirstTaskMutationsResult } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import type { AgendaSchedulePatch } from "./agenda/agenda-geometry.ts";
import { computeTomorrowIsoDate } from "./task-helpers.ts";
import { buildMobileTaskCreateInput, type MobileTaskCreateInput } from "./task-quick-syntax.ts";

type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

interface TaskActionRunnerContext {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly hapticsEnabled: boolean;
  readonly taskMutations: UseLocalFirstTaskMutationsResult;
  readonly invalidateTasks: (taskId?: TaskRecord["id"]) => Promise<void>;
  readonly showToast: ShowToastFn;
  readonly priorityLockIds?: Set<string> | undefined;
}

async function executeToggleTaskDone(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  isCurrentlyCompleted: boolean,
): Promise<void> {
  const nextCompleted = !isCurrentlyCompleted;
  void triggerImpactHaptic(ctx.hapticsEnabled, "light");
  try {
    const res = await ctx.taskMutations.complete.mutateAsync({
      taskId: task.id,
      completed: nextCompleted,
      baseVersion: task.version,
    });
    const undoBaseVersion = res?.task?.version ?? task.version + 1;
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: nextCompleted
          ? ctx.t("tasks.completedUndoToast", { title: task.title })
          : ctx.t("tasks.batchReopen"),
        tone: nextCompleted ? "success" : "default",
        haptic: "none",
        onUndo: () => {
          void ctx.taskMutations.complete
            .mutateAsync({
              taskId: task.id,
              completed: isCurrentlyCompleted,
              baseVersion: undoBaseVersion,
            })
            .then(() => ctx.invalidateTasks(task.id))
            .catch(() => {
              ctx.showToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
            });
        },
      },
      5000,
    );
  } catch {
    void ctx.invalidateTasks(task.id);
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
  }
}

async function executeDeferTaskToTomorrow(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
): Promise<void> {
  const tomorrowIso = computeTomorrowIsoDate();
  const prevScheduled = task.scheduledDate;
  void triggerImpactHaptic(ctx.hapticsEnabled, "medium");
  try {
    const res = await ctx.taskMutations.update.mutateAsync({
      taskId: task.id,
      patch: { scheduledDate: tomorrowIso },
      baseVersion: task.version,
    });
    const undoBaseVersion = res?.task?.version ?? task.version + 1;
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: ctx.t("tasks.whenRescheduledToast", { date: tomorrowIso }),
        tone: "default",
        haptic: "none",
        onUndo: () => {
          void ctx.taskMutations.update
            .mutateAsync({
              taskId: task.id,
              patch: { scheduledDate: prevScheduled },
              baseVersion: undoBaseVersion,
            })
            .then(() => ctx.invalidateTasks(task.id))
            .catch(() => {
              ctx.showToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
            });
        },
      },
      5000,
    );
  } catch (err) {
    void ctx.invalidateTasks(task.id);
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
  }
}

async function executeRescheduleTask(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  patch: AgendaSchedulePatch,
): Promise<void> {
  const previous: AgendaSchedulePatch = {
    scheduledDate: task.scheduledDate,
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
  };
  void triggerImpactHaptic(ctx.hapticsEnabled, "medium");
  try {
    const res = await ctx.taskMutations.update.mutateAsync({
      taskId: task.id,
      patch: { ...patch },
      baseVersion: task.version,
    });
    const undoBaseVersion = res?.task?.version ?? task.version + 1;
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: ctx.t("mobile.agenda.rescheduledToast"),
        tone: "default",
        haptic: "none",
        onUndo: () => {
          void ctx.taskMutations.update
            .mutateAsync({ taskId: task.id, patch: previous, baseVersion: undoBaseVersion })
            .then(() => ctx.invalidateTasks(task.id))
            .catch(() => {
              ctx.showToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
            });
        },
      },
      5000,
    );
  } catch (err) {
    void ctx.invalidateTasks(task.id);
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
  }
}

async function executeUpdateTaskDueDate(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  dueDate: string | null,
): Promise<void> {
  const previousDueDate = task.dueDate;
  void triggerImpactHaptic(ctx.hapticsEnabled, "light");
  try {
    const res = await ctx.taskMutations.update.mutateAsync({
      taskId: task.id,
      patch: { dueDate },
      baseVersion: task.version,
    });
    const undoBaseVersion = res?.task?.version ?? task.version + 1;
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: ctx.t("mobile.tasks.dueDateUpdatedToast"),
        tone: "success",
        haptic: "none",
        onUndo: () => {
          void ctx.taskMutations.update
            .mutateAsync({
              taskId: task.id,
              patch: { dueDate: previousDueDate },
              baseVersion: undoBaseVersion,
            })
            .then(() => ctx.invalidateTasks(task.id))
            .catch(() => {
              ctx.showToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
            });
        },
      },
      5000,
    );
  } catch (err) {
    void ctx.invalidateTasks(task.id);
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
  }
}

async function executeCreateFirstClassTask(
  ctx: TaskActionRunnerContext,
  input: MobileTaskCreateInput,
): Promise<boolean> {
  try {
    const res = await ctx.taskMutations.create.mutateAsync({
      input: buildMobileTaskCreateInput(input),
    });
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "success");
    void ctx.invalidateTasks(res.task?.id);
    ctx.showToast({
      message: ctx.t("mobile.tasks.createdToast"),
      tone: "success",
      haptic: "none",
    });
    return true;
  } catch (err) {
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
    return false;
  }
}

async function executeUpdateTaskPriority(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  priority: TaskPriority,
): Promise<void> {
  if (task.priority === priority) return;
  if (ctx.priorityLockIds?.has(task.id)) return;
  ctx.priorityLockIds?.add(task.id);
  const previousPriority = task.priority;
  void triggerImpactHaptic(ctx.hapticsEnabled, "light");
  try {
    const res = await ctx.taskMutations.update.mutateAsync({
      taskId: task.id,
      patch: { priority },
      baseVersion: task.version,
    });
    const undoBaseVersion = res?.task?.version ?? task.version + 1;
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: ctx.t("mobile.tasks.priorityUpdatedToast"),
        tone: "success",
        haptic: "none",
        onUndo: () => {
          void ctx.taskMutations.update
            .mutateAsync({
              taskId: task.id,
              patch: { priority: previousPriority },
              baseVersion: undoBaseVersion,
            })
            .then(() => ctx.invalidateTasks(task.id))
            .catch(() => {
              ctx.showToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
            });
        },
      },
      5000,
    );
  } catch (err) {
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
  } finally {
    ctx.priorityLockIds?.delete(task.id);
  }
}

async function executeUpdateTaskDetails(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  patch: { readonly title?: string; readonly descriptionMarkdown?: string },
): Promise<boolean> {
  const prevPatch: { title?: string; descriptionMarkdown?: string } = {};
  if (patch.title !== undefined) {
    prevPatch.title = task.title;
  }
  if (patch.descriptionMarkdown !== undefined) {
    prevPatch.descriptionMarkdown = task.descriptionMarkdown;
  }
  if (Object.keys(prevPatch).length === 0) return true;
  void triggerImpactHaptic(ctx.hapticsEnabled, "light");
  try {
    const res = await ctx.taskMutations.update.mutateAsync({
      taskId: task.id,
      patch,
      baseVersion: task.version,
    });
    const undoBaseVersion = res?.task?.version ?? task.version + 1;
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: ctx.t("mobile.tasks.detailsSavedToast"),
        tone: "success",
        haptic: "none",
        onUndo: () => {
          void ctx.taskMutations.update
            .mutateAsync({
              taskId: task.id,
              patch: prevPatch,
              baseVersion: undoBaseVersion,
            })
            .then(() => ctx.invalidateTasks(task.id))
            .catch(() => {
              ctx.showToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
            });
        },
      },
      5000,
    );
    return true;
  } catch (err) {
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
    return false;
  }
}

async function executeDeleteTask(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
): Promise<boolean> {
  void triggerImpactHaptic(ctx.hapticsEnabled, "medium");
  try {
    await ctx.taskMutations.remove.mutateAsync({ taskId: task.id });
    void ctx.invalidateTasks(task.id);
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "success");
    ctx.showToast({
      message: ctx.t("tasks.deleteSuccessToast"),
      tone: "warning",
      haptic: "none",
    });
    return true;
  } catch (err) {
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
    return false;
  }
}

export function useMobileTaskActions() {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const taskMutations = useLocalFirstTaskMutations();
  const priorityLockIdsRef = useRef(new Set<string>());

  const invalidateTasks = useCallback(async (taskId?: TaskRecord["id"]) => {
    await Promise.all(inkadeInvalidations.taskChanged(queryClient, taskId)).catch(() => {
      /* Best-effort task cache refresh after local-first mutation */
    });
  }, [queryClient]);

  const toggleTaskDone = useCallback(
    (task: TaskRecord, isCurrentlyCompleted: boolean) =>
      executeToggleTaskDone(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        task,
        isCurrentlyCompleted,
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const deferTaskToTomorrow = useCallback(
    (task: TaskRecord) =>
      executeDeferTaskToTomorrow(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        task,
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const updateTaskPriority = useCallback(
    (task: TaskRecord, priority: TaskPriority) =>
      executeUpdateTaskPriority(
        {
          t,
          hapticsEnabled,
          taskMutations,
          invalidateTasks,
          showToast,
          priorityLockIds: priorityLockIdsRef.current,
        },
        task,
        priority,
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const updateTaskDetails = useCallback(
    (
      task: TaskRecord,
      patch: { readonly title?: string; readonly descriptionMarkdown?: string },
    ) =>
      executeUpdateTaskDetails(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        task,
        patch,
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const updateTaskDueDate = useCallback(
    (task: TaskRecord, dueDate: string | null) =>
      executeUpdateTaskDueDate(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        task,
        dueDate,
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const deleteTask = useCallback(
    (task: TaskRecord) =>
      executeDeleteTask(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        task,
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const updateTaskStatus = useCallback(
    async (task: TaskRecord, statusId: WorkflowStateId): Promise<void> => {
      const previousStatusId = task.statusId;
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        const res = await taskMutations.update.mutateAsync({
          taskId: task.id,
          patch: { statusId },
          baseVersion: task.version,
        });
        const undoBaseVersion = res?.task?.version ?? task.version + 1;
        void invalidateTasks(task.id);
        showToast(
          {
            message: t("mobile.tasks.statusUpdatedToast"),
            tone: "success",
            haptic: "none",
            onUndo: () => {
              void taskMutations.update
                .mutateAsync({
                  taskId: task.id,
                  patch: { statusId: previousStatusId },
                  baseVersion: undoBaseVersion,
                })
                .then(() => invalidateTasks(task.id))
                .catch(() => {
                  showToast({ message: t("tasks.toggleFailed"), tone: "error" });
                });
            },
          },
          5000,
        );
      } catch (err) {
        showToast({ message: formatErrorMessage(err, t), tone: "error" });
      }
    },
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations.update],
  );

  const createFirstClassTask = useCallback(
    (input: MobileTaskCreateInput) =>
      executeCreateFirstClassTask(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        input,
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const rescheduleTask = useCallback(
    (task: TaskRecord, patch: AgendaSchedulePatch) =>
      executeRescheduleTask(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        task,
        patch,
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const isMutating =
    taskMutations.create.isPending ||
    taskMutations.update.isPending ||
    taskMutations.complete.isPending ||
    taskMutations.remove.isPending;

  return useMemo(
    () => ({
      toggleTaskDone,
      deferTaskToTomorrow,
      updateTaskPriority,
      updateTaskStatus,
      updateTaskDetails,
      updateTaskDueDate,
      deleteTask,
      createFirstClassTask,
      rescheduleTask,
      isMutating,
    }),
    [
      createFirstClassTask,
      deferTaskToTomorrow,
      deleteTask,
      isMutating,
      rescheduleTask,
      toggleTaskDone,
      updateTaskDetails,
      updateTaskDueDate,
      updateTaskPriority,
      updateTaskStatus,
    ],
  );
}
