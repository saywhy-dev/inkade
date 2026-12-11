import type {
  ProjectId,
  SpaceId,
  TaskPriority,
  TaskRecord,
  WorkflowStateId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useLocalFirstTaskMutations, type UseLocalFirstTaskMutationsResult } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { computeTomorrowIsoDate } from "./task-helpers.ts";

export interface TaskUndoToastState {
  readonly message: string;
  readonly tone: "default" | "success" | "warning" | "error";
  readonly onUndo?: (() => void | Promise<void>) | undefined;
}

interface TaskActionRunnerContext {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly hapticsEnabled: boolean;
  readonly taskMutations: UseLocalFirstTaskMutationsResult;
  readonly invalidateTasks: (taskId?: TaskRecord["id"]) => Promise<void>;
  readonly setUndoToast: (next: TaskUndoToastState | null) => void;
}

async function executeToggleTaskDone(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  isCurrentlyCompleted: boolean,
): Promise<void> {
  const nextCompleted = !isCurrentlyCompleted;
  void triggerImpactHaptic(ctx.hapticsEnabled, "light");
  try {
    await ctx.taskMutations.complete.mutateAsync({
      taskId: task.id,
      completed: nextCompleted,
      baseVersion: task.version,
    });
    void ctx.invalidateTasks(task.id);
    ctx.setUndoToast({
      message: nextCompleted
        ? ctx.t("tasks.completedUndoToast", { title: task.title })
        : ctx.t("tasks.batchReopen"),
      tone: nextCompleted ? "success" : "default",
      onUndo: () => {
        ctx.setUndoToast(null);
        void ctx.taskMutations.complete
          .mutateAsync({
            taskId: task.id,
            completed: isCurrentlyCompleted,
            baseVersion: task.version + 1,
          })
          .then(() => ctx.invalidateTasks(task.id))
          .catch(() => {
            ctx.setUndoToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
          });
      },
    });
  } catch {
    void ctx.invalidateTasks(task.id);
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.setUndoToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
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
    await ctx.taskMutations.update.mutateAsync({
      taskId: task.id,
      patch: { scheduledDate: tomorrowIso },
      baseVersion: task.version,
    });
    void ctx.invalidateTasks(task.id);
    ctx.setUndoToast({
      message: ctx.t("tasks.whenRescheduledToast", { date: tomorrowIso }),
      tone: "default",
      onUndo: () => {
        ctx.setUndoToast(null);
        void ctx.taskMutations.update
          .mutateAsync({
            taskId: task.id,
            patch: { scheduledDate: prevScheduled },
            baseVersion: task.version + 1,
          })
          .then(() => ctx.invalidateTasks(task.id))
          .catch(() => {
            ctx.setUndoToast({ message: ctx.t("tasks.toggleFailed"), tone: "error" });
          });
      },
    });
  } catch (err) {
    void ctx.invalidateTasks(task.id);
    ctx.setUndoToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
  }
}

async function executeCreateFirstClassTask(
  ctx: TaskActionRunnerContext,
  input: {
    readonly title: string;
    readonly descriptionMarkdown: string;
    readonly spaceId: SpaceId;
    readonly projectId: ProjectId | null;
    readonly scheduledDate: string | null;
    readonly priority: TaskPriority;
  },
): Promise<boolean> {
  try {
    const res = await ctx.taskMutations.create.mutateAsync({
      input: {
        title: input.title,
        descriptionMarkdown: input.descriptionMarkdown,
        spaceId: input.spaceId,
        projectId: input.projectId,
        scheduledDate: input.scheduledDate,
        priority: input.priority,
      },
    });
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "success");
    void ctx.invalidateTasks(res.task?.id);
    ctx.setUndoToast({ message: ctx.t("mobile.tasks.createdToast"), tone: "success" });
    return true;
  } catch (err) {
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.setUndoToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
    return false;
  }
}

export function useMobileTaskActions() {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const taskMutations = useLocalFirstTaskMutations();
  const [undoToast, setUndoToast] = useState<TaskUndoToastState | null>(null);

  const dismissUndoToast = useCallback(() => setUndoToast(null), []);

  const invalidateTasks = useCallback(async (taskId?: TaskRecord["id"]) => {
    await Promise.all(inkadeInvalidations.taskChanged(queryClient, taskId)).catch(() => {
      /* Best-effort task cache refresh after local-first mutation */
    });
  }, [queryClient]);

  const toggleTaskDone = useCallback(
    (task: TaskRecord, isCurrentlyCompleted: boolean) =>
      executeToggleTaskDone(
        { t, hapticsEnabled, taskMutations, invalidateTasks, setUndoToast },
        task,
        isCurrentlyCompleted,
      ),
    [hapticsEnabled, invalidateTasks, t, taskMutations],
  );

  const deferTaskToTomorrow = useCallback(
    (task: TaskRecord) =>
      executeDeferTaskToTomorrow(
        { t, hapticsEnabled, taskMutations, invalidateTasks, setUndoToast },
        task,
      ),
    [hapticsEnabled, invalidateTasks, t, taskMutations],
  );

  const updateTaskPriority = useCallback(
    async (task: TaskRecord, priority: TaskPriority): Promise<void> => {
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        await taskMutations.update.mutateAsync({
          taskId: task.id,
          patch: { priority },
          baseVersion: task.version,
        });
        void invalidateTasks(task.id);
      } catch (err) {
        setUndoToast({ message: formatErrorMessage(err, t), tone: "error" });
      }
    },
    [hapticsEnabled, invalidateTasks, t, taskMutations.update],
  );

  const updateTaskStatus = useCallback(
    async (task: TaskRecord, statusId: WorkflowStateId): Promise<void> => {
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        await taskMutations.update.mutateAsync({
          taskId: task.id,
          patch: { statusId },
          baseVersion: task.version,
        });
        void invalidateTasks(task.id);
        setUndoToast({ message: t("mobile.tasks.statusUpdatedToast"), tone: "success" });
      } catch (err) {
        setUndoToast({ message: formatErrorMessage(err, t), tone: "error" });
      }
    },
    [hapticsEnabled, invalidateTasks, t, taskMutations.update],
  );

  const createFirstClassTask = useCallback(
    (input: {
      readonly title: string;
      readonly descriptionMarkdown: string;
      readonly spaceId: SpaceId;
      readonly projectId: ProjectId | null;
      readonly scheduledDate: string | null;
      readonly priority: TaskPriority;
    }) =>
      executeCreateFirstClassTask(
        { t, hapticsEnabled, taskMutations, invalidateTasks, setUndoToast },
        input,
      ),
    [hapticsEnabled, invalidateTasks, t, taskMutations],
  );

  const isMutating =
    taskMutations.create.isPending ||
    taskMutations.update.isPending ||
    taskMutations.complete.isPending;

  return useMemo(
    () => ({
      undoToast,
      dismissUndoToast,
      toggleTaskDone,
      deferTaskToTomorrow,
      updateTaskPriority,
      updateTaskStatus,
      createFirstClassTask,
      isMutating,
    }),
    [
      createFirstClassTask,
      deferTaskToTomorrow,
      dismissUndoToast,
      isMutating,
      toggleTaskDone,
      undoToast,
      updateTaskPriority,
      updateTaskStatus,
    ],
  );
}
