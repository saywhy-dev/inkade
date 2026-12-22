import type {
  ProjectId,
  ProjectMilestoneId,
  SpaceId,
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
import { computeTomorrowIsoDate, normalizeTaskSchedulePatch } from "./task-helpers.ts";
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
): Promise<boolean> {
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
            .catch((err) => {
              ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
            });
        },
      },
      5000,
    );
    return true;
  } catch (err) {
    void ctx.invalidateTasks(task.id);
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
    return false;
  }
}

type TaskUpdatePatch = Parameters<UseLocalFirstTaskMutationsResult["update"]["mutateAsync"]>[0]["patch"];

interface TaskUndoableUpdateSpec {
  readonly task: TaskRecord;
  readonly patch: TaskUpdatePatch;
  readonly previousPatch: TaskUpdatePatch;
  readonly successMessage: string;
  readonly successTone?: "default" | "success" | undefined;
  readonly haptic?: "light" | "medium" | undefined;
  readonly invalidateOnError?: boolean | undefined;
  readonly errorHaptic?: boolean | undefined;
  readonly lockIds?: Set<string> | undefined;
}

async function runTaskUpdateWithUndo(
  ctx: TaskActionRunnerContext,
  spec: TaskUndoableUpdateSpec,
): Promise<boolean> {
  const { task, lockIds } = spec;
  if (lockIds?.has(task.id)) return false;
  lockIds?.add(task.id);
  void triggerImpactHaptic(ctx.hapticsEnabled, spec.haptic ?? "light");
  try {
    const res = await ctx.taskMutations.update.mutateAsync({
      taskId: task.id,
      patch: spec.patch,
      baseVersion: task.version,
    });
    const undoBaseVersion = res?.task?.version ?? task.version + 1;
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: spec.successMessage,
        tone: spec.successTone ?? "success",
        haptic: "none",
        onUndo: () => {
          void ctx.taskMutations.update
            .mutateAsync({
              taskId: task.id,
              patch: spec.previousPatch,
              baseVersion: undoBaseVersion,
            })
            .then(() => ctx.invalidateTasks(task.id))
            .catch((err) => {
              ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
            });
        },
      },
      5000,
    );
    return true;
  } catch (err) {
    if (spec.invalidateOnError !== false) {
      void ctx.invalidateTasks(task.id);
    }
    if (spec.errorHaptic !== false) {
      void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    }
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
    return false;
  } finally {
    lockIds?.delete(task.id);
  }
}

async function executeDeferTaskToTomorrow(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
): Promise<void> {
  const tomorrowIso = computeTomorrowIsoDate();
  const normalized = normalizeTaskSchedulePatch(task, { scheduledDate: tomorrowIso });
  await runTaskUpdateWithUndo(ctx, {
    task,
    patch: normalized.patch,
    previousPatch: normalized.previousPatch,
    successMessage: ctx.t("tasks.whenRescheduledToast", { date: tomorrowIso }),
    successTone: "default",
    haptic: "medium",
    errorHaptic: false,
  });
}

async function executeRescheduleTask(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  patch: AgendaSchedulePatch,
): Promise<boolean> {
  const normalized = normalizeTaskSchedulePatch(task, patch);
  return runTaskUpdateWithUndo(ctx, {
    task,
    patch: normalized.patch,
    previousPatch: normalized.previousPatch,
    successMessage: ctx.t("mobile.agenda.rescheduledToast"),
    successTone: "default",
    haptic: "medium",
  });
}

async function executeUpdateTaskDueDate(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  dueDate: string | null,
): Promise<boolean> {
  return runTaskUpdateWithUndo(ctx, {
    task,
    patch: { dueDate },
    previousPatch: { dueDate: task.dueDate },
    successMessage: ctx.t("mobile.tasks.dueDateUpdatedToast"),
  });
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
  await runTaskUpdateWithUndo(ctx, {
    task,
    patch: { priority },
    previousPatch: { priority: task.priority },
    successMessage: ctx.t("mobile.tasks.priorityUpdatedToast"),
    invalidateOnError: false,
    lockIds: ctx.priorityLockIds,
  });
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
  return runTaskUpdateWithUndo(ctx, {
    task,
    patch,
    previousPatch: prevPatch,
    successMessage: ctx.t("mobile.tasks.detailsSavedToast"),
    invalidateOnError: false,
  });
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
    (task: TaskRecord, statusId: WorkflowStateId): Promise<boolean> =>
      runTaskUpdateWithUndo(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        {
          task,
          patch: { statusId },
          previousPatch: { statusId: task.statusId },
          successMessage: t("mobile.tasks.statusUpdatedToast"),
          invalidateOnError: false,
          errorHaptic: false,
        },
      ),
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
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

  const updateTaskScheduledDate = useCallback(
    async (task: TaskRecord, scheduledDate: string | null): Promise<void> => {
      const normalized = normalizeTaskSchedulePatch(task, { scheduledDate });
      await runTaskUpdateWithUndo(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        {
          task,
          patch: normalized.patch,
          previousPatch: normalized.previousPatch,
          successMessage: t("mobile.agenda.rescheduledToast"),
        },
      );
    },
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const updateTaskProject = useCallback(
    async (task: TaskRecord, projectId: ProjectId | null): Promise<void> => {
      if (task.projectId === projectId) return;
      await runTaskUpdateWithUndo(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        {
          task,
          patch: { projectId, milestoneId: null },
          previousPatch: { projectId: task.projectId, milestoneId: task.milestoneId },
          successMessage: t("mobile.tasks.detailsSavedToast"),
        },
      );
    },
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const updateTaskMilestone = useCallback(
    async (task: TaskRecord, milestoneId: ProjectMilestoneId | null): Promise<void> => {
      if (task.milestoneId === milestoneId) return;
      await runTaskUpdateWithUndo(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        {
          task,
          patch: { milestoneId },
          previousPatch: { milestoneId: task.milestoneId },
          successMessage: t("mobile.tasks.detailsSavedToast"),
        },
      );
    },
    [hapticsEnabled, invalidateTasks, showToast, t, taskMutations],
  );

  const updateTaskSpace = useCallback(
    async (task: TaskRecord, spaceId: SpaceId): Promise<void> => {
      if (task.spaceId === spaceId) return;
      await runTaskUpdateWithUndo(
        { t, hapticsEnabled, taskMutations, invalidateTasks, showToast },
        {
          task,
          patch: { spaceId, projectId: null, milestoneId: null },
          previousPatch: {
            spaceId: task.spaceId,
            projectId: task.projectId,
            milestoneId: task.milestoneId,
          },
          successMessage: t("mobile.tasks.detailsSavedToast"),
        },
      );
    },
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
      updateTaskScheduledDate,
      updateTaskProject,
      updateTaskMilestone,
      updateTaskSpace,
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
      updateTaskMilestone,
      updateTaskPriority,
      updateTaskProject,
      updateTaskScheduledDate,
      updateTaskSpace,
      updateTaskStatus,
    ],
  );
}
