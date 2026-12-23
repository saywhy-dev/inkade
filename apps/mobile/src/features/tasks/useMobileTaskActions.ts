import {
  asSpaceId,
  DOCUMENT_KINDS,
  WORKFLOW_STATE_CATEGORIES,
  type ProjectId,
  type ProjectMilestoneId,
  type SpaceId,
  type TaskPriority,
  type TaskRecord,
  type UpdateTaskInput,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import type { WorkspaceDataAdapter } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWorkspaceDataAdapter } from "../../providers/workspace-data-adapter-context.ts";
import type { LocalVaultTaskInput } from "../../storage/local-vault-store.ts";
import { useAppStore } from "../../store/app-store.ts";
import type { AgendaSchedulePatch } from "./agenda/agenda-geometry.ts";
import { computeTomorrowIsoDate, normalizeTaskSchedulePatch } from "./task-helpers.ts";
import { buildMobileTaskCreateInput, type MobileTaskCreateInput } from "./task-quick-syntax.ts";

type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

interface TaskActionRunnerContext {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly hapticsEnabled: boolean;
  readonly adapter: WorkspaceDataAdapter | null;
  readonly beginMutation: () => void;
  readonly endMutation: () => void;
  readonly invalidateTasks: (taskId?: TaskRecord["id"]) => Promise<void>;
  readonly showToast: ShowToastFn;
  readonly priorityLockIds?: Set<string> | undefined;
}

async function ensureAdapterDefaultSpace(
  adapter: WorkspaceDataAdapter,
  defaultName: string,
): Promise<SpaceId> {
  const existing = await adapter.spaces.list({ includeArchived: false });
  const preferred =
    existing.find((sp) => sp.slug === "inbox") ??
    existing.find((sp) => sp.id === "spc_local_inbox") ??
    existing[0];
  if (preferred) return preferred.id;
  const created = await adapter.spaces.create({
    id: asSpaceId("spc_local_inbox"),
    slug: "inbox",
    name: defaultName,
    defaultKind: DOCUMENT_KINDS.byKey.Article,
    sortOrder: 0,
  });
  return created.id;
}

async function executeToggleTaskDone(
  ctx: TaskActionRunnerContext,
  task: TaskRecord,
  isCurrentlyCompleted: boolean,
): Promise<boolean> {
  if (!ctx.adapter) return false;
  const activeAdapter = ctx.adapter;
  const nextCompleted = !isCurrentlyCompleted;
  void triggerImpactHaptic(ctx.hapticsEnabled, "light");
  ctx.beginMutation();
  try {
    await activeAdapter.tasks.complete(task.id, nextCompleted);
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: nextCompleted
          ? ctx.t("tasks.completedUndoToast", { title: task.title })
          : ctx.t("tasks.batchReopen"),
        tone: nextCompleted ? "success" : "default",
        haptic: "none",
        onUndo: () => {
          void activeAdapter.tasks
            .complete(task.id, isCurrentlyCompleted)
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
  } finally {
    ctx.endMutation();
  }
}

type TaskUpdatePatch = Omit<UpdateTaskInput, "expectedVersion">;

export interface LocalVaultTaskPatch extends Partial<TaskUpdatePatch> {
  readonly completedAt?: string | null | undefined;
}

export interface BuildLocalVaultTaskUpsertOptions {
  readonly statusCategory?: WorkflowStateRecord["category"] | undefined;
  readonly nowIso?: string | undefined;
}

function resolveLocalTaskStatusCategory(
  statusId: string,
  explicitCategory?: WorkflowStateRecord["category"],
): WorkflowStateRecord["category"] {
  if (explicitCategory) return explicitCategory;
  const lower = statusId.trim().toLowerCase();
  if (lower === "done" || lower === "completed") {
    return WORKFLOW_STATE_CATEGORIES.byKey.Completed;
  }
  if (lower === "canceled" || lower === "cancelled") {
    return WORKFLOW_STATE_CATEGORIES.byKey.Canceled;
  }
  return WORKFLOW_STATE_CATEGORIES.byKey.Unstarted;
}

function resolveLocalTaskTimestamps(
  task: TaskRecord,
  patch: LocalVaultTaskPatch,
  options?: BuildLocalVaultTaskUpsertOptions,
): { readonly completedAt: string | null; readonly canceledAt: string | null } {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const statusCategory =
    patch.statusId !== undefined
      ? resolveLocalTaskStatusCategory(patch.statusId, options?.statusCategory)
      : undefined;

  let completedAt = task.completedAt;
  if (patch.completedAt !== undefined) {
    completedAt = patch.completedAt;
  } else if (patch.completed === true) {
    completedAt = task.completedAt ?? nowIso;
  } else if (patch.completed === false) {
    completedAt = null;
  } else if (statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed) {
    completedAt = task.completedAt ?? nowIso;
  } else if (statusCategory !== undefined) {
    completedAt = null;
  }

  let canceledAt = task.canceledAt;
  if (patch.canceled === true) {
    canceledAt = task.canceledAt ?? nowIso;
  } else if (patch.canceled === false) {
    canceledAt = null;
  } else if (statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled) {
    canceledAt = task.canceledAt ?? nowIso;
  } else if (statusCategory !== undefined) {
    canceledAt = null;
  }

  return { completedAt, canceledAt };
}

/**
 * Merges a partial task update patch onto the full existing `TaskRecord` for `local_only`
 * persistence, preserving every field (including explicit `null` clears) and keeping
 * `completedAt` / `canceledAt` aligned with `statusId` transitions.
 */
export function buildLocalVaultTaskUpsertInput(
  task: TaskRecord,
  patch: LocalVaultTaskPatch = {},
  options?: BuildLocalVaultTaskUpsertOptions,
): LocalVaultTaskInput {
  const scheduledEndDate =
    patch.scheduledEndDate !== undefined
      ? patch.scheduledEndDate
      : (task.scheduledEndDate ?? null);
  const { completedAt, canceledAt } = resolveLocalTaskTimestamps(task, patch, options);
  return {
    id: task.id,
    spaceId: patch.spaceId ?? task.spaceId,
    title: patch.title ?? task.title,
    statusId: patch.statusId ?? task.statusId,
    projectId: patch.projectId !== undefined ? patch.projectId : task.projectId,
    milestoneId: patch.milestoneId !== undefined ? patch.milestoneId : task.milestoneId,
    parentTaskId: patch.parentTaskId !== undefined ? patch.parentTaskId : task.parentTaskId,
    dueDate: patch.dueDate !== undefined ? patch.dueDate : task.dueDate,
    dueTimeMin: patch.dueTimeMin !== undefined ? patch.dueTimeMin : task.dueTimeMin,
    scheduledDate: patch.scheduledDate !== undefined ? patch.scheduledDate : task.scheduledDate,
    scheduledEndDate,
    scheduledSlot: patch.scheduledSlot !== undefined ? patch.scheduledSlot : task.scheduledSlot,
    scheduledStartMin:
      patch.scheduledStartMin !== undefined ? patch.scheduledStartMin : task.scheduledStartMin,
    durationMin: patch.durationMin !== undefined ? patch.durationMin : task.durationMin,
    timezone: patch.timezone ?? task.timezone,
    recurrenceRule:
      patch.recurrenceRule !== undefined ? patch.recurrenceRule : task.recurrenceRule,
    recurrenceMode: patch.recurrenceMode ?? task.recurrenceMode,
    estimate: patch.estimate !== undefined ? patch.estimate : task.estimate,
    assigneeId: patch.assigneeId !== undefined ? patch.assigneeId : task.assigneeId,
    sourceKind: task.sourceKind,
    priority: patch.priority ?? task.priority,
    orderKey: patch.orderKey ?? task.orderKey,
    descriptionMarkdown:
      patch.descriptionMarkdown !== undefined
        ? patch.descriptionMarkdown
        : task.descriptionMarkdown,
    properties: patch.properties !== undefined ? patch.properties : task.properties,
    tags: patch.tags !== undefined ? patch.tags : task.tags,
    completedAt,
    canceledAt,
    trashedAt: task.trashedAt,
  };
}

interface TaskUndoableUpdateSpec {
  readonly task: TaskRecord;
  readonly patch: LocalVaultTaskPatch;
  readonly statusCategory?: WorkflowStateRecord["category"] | undefined;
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
  if (!ctx.adapter || lockIds?.has(task.id)) return false;
  const activeAdapter = ctx.adapter;
  lockIds?.add(task.id);
  ctx.beginMutation();
  void triggerImpactHaptic(ctx.hapticsEnabled, spec.haptic ?? "light");
  try {
    const { completedAt: _completedAt, ...remotePatch } = spec.patch;
    const updated = await activeAdapter.tasks.update(task.id, remotePatch);
    const undoBaseVersion = updated?.version ?? task.version + 1;
    void ctx.invalidateTasks(task.id);
    ctx.showToast(
      {
        message: spec.successMessage,
        tone: spec.successTone ?? "success",
        haptic: "none",
        onUndo: () => {
          void activeAdapter.tasks
            .update(task.id, {
              ...spec.previousPatch,
              expectedVersion: undoBaseVersion,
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
    ctx.endMutation();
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
  if (!ctx.adapter) return false;
  ctx.beginMutation();
  try {
    const resolvedSpaceId =
      input.spaceId ??
      (await ensureAdapterDefaultSpace(ctx.adapter, ctx.t("mobile.localVault.defaultSpaceName")));
    const created = await ctx.adapter.tasks.create(
      buildMobileTaskCreateInput({ ...input, spaceId: resolvedSpaceId }),
    );
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "success");
    void ctx.invalidateTasks(created.id);
    ctx.showToast({
      message: ctx.t(
        ctx.adapter.mode === "local_only"
          ? "mobile.capture.createdTaskToast"
          : "mobile.tasks.createdToast",
      ),
      tone: "success",
      haptic: "none",
    });
    return true;
  } catch (err) {
    void triggerOutcomeHaptic(ctx.hapticsEnabled, "error");
    ctx.showToast({ message: formatErrorMessage(err, ctx.t), tone: "error" });
    return false;
  } finally {
    ctx.endMutation();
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
  if (!ctx.adapter) return false;
  void triggerImpactHaptic(ctx.hapticsEnabled, "medium");
  ctx.beginMutation();
  try {
    await ctx.adapter.tasks.delete(task.id);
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
  } finally {
    ctx.endMutation();
  }
}

export function useMobileTaskActions() {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const priorityLockIdsRef = useRef(new Set<string>());
  const [activeMutationCount, setActiveMutationCount] = useState(0);

  const beginMutation = useCallback(() => {
    setActiveMutationCount((prev) => prev + 1);
  }, []);
  const endMutation = useCallback(() => {
    setActiveMutationCount((prev) => Math.max(0, prev - 1));
  }, []);

  const invalidateTasks = useCallback(async (taskId?: TaskRecord["id"]) => {
    if (adapter?.mode === "local_only") return;
    await Promise.allSettled([
      ...inkadeInvalidations.taskChanged(queryClient, taskId),
      queryClient.invalidateQueries({ queryKey: ["workspace-adapter-tasks-list"] }),
      queryClient.invalidateQueries({ queryKey: ["workspace-adapter-space-hub-tasks"] }),
      queryClient.invalidateQueries({
        queryKey: ["workspace-adapter-value"],
        predicate: (q) => {
          const key = q.queryKey[3];
          return (
            typeof key === "string" &&
            (key.startsWith("task-detail:") ||
              key.startsWith("unscheduled:") ||
              key.startsWith("widget-today:") ||
              key.startsWith("project-detail-tasks:"))
          );
        },
      }),
    ]);
  }, [adapter?.mode, queryClient]);

  const baseCtx = useMemo<TaskActionRunnerContext>(
    () => ({
      t,
      hapticsEnabled,
      adapter,
      beginMutation,
      endMutation,
      invalidateTasks,
      showToast,
    }),
    [adapter, beginMutation, endMutation, hapticsEnabled, invalidateTasks, showToast, t],
  );

  const toggleTaskDone = useCallback(
    (task: TaskRecord, isCurrentlyCompleted: boolean) =>
      executeToggleTaskDone(baseCtx, task, isCurrentlyCompleted),
    [baseCtx],
  );

  const deferTaskToTomorrow = useCallback(
    (task: TaskRecord) => executeDeferTaskToTomorrow(baseCtx, task),
    [baseCtx],
  );

  const updateTaskPriority = useCallback(
    (task: TaskRecord, priority: TaskPriority) =>
      executeUpdateTaskPriority({ ...baseCtx, priorityLockIds: priorityLockIdsRef.current }, task, priority),
    [baseCtx],
  );

  const updateTaskDetails = useCallback(
    (task: TaskRecord, patch: { readonly title?: string; readonly descriptionMarkdown?: string }) =>
      executeUpdateTaskDetails(baseCtx, task, patch),
    [baseCtx],
  );

  const updateTaskDueDate = useCallback(
    (task: TaskRecord, dueDate: string | null) => executeUpdateTaskDueDate(baseCtx, task, dueDate),
    [baseCtx],
  );

  const deleteTask = useCallback((task: TaskRecord) => executeDeleteTask(baseCtx, task), [baseCtx]);

  const updateTaskStatus = useCallback(
    (
      task: TaskRecord,
      statusId: WorkflowStateId,
      statusCategory?: WorkflowStateRecord["category"],
    ): Promise<boolean> =>
      runTaskUpdateWithUndo(baseCtx, {
        task,
        patch: { statusId },
        statusCategory,
        previousPatch: { statusId: task.statusId },
        successMessage: t("mobile.tasks.statusUpdatedToast"),
        invalidateOnError: false,
        errorHaptic: false,
      }),
    [baseCtx, t],
  );

  const createFirstClassTask = useCallback(
    (input: MobileTaskCreateInput) => executeCreateFirstClassTask(baseCtx, input),
    [baseCtx],
  );

  const rescheduleTask = useCallback(
    (task: TaskRecord, patch: AgendaSchedulePatch) => executeRescheduleTask(baseCtx, task, patch),
    [baseCtx],
  );

  const updateTaskScheduledDate = useCallback(
    async (task: TaskRecord, scheduledDate: string | null): Promise<void> => {
      const normalized = normalizeTaskSchedulePatch(task, { scheduledDate });
      await runTaskUpdateWithUndo(baseCtx, {
        task,
        patch: normalized.patch,
        previousPatch: normalized.previousPatch,
        successMessage: t("mobile.agenda.rescheduledToast"),
      });
    },
    [baseCtx, t],
  );

  const updateTaskProject = useCallback(
    async (task: TaskRecord, projectId: ProjectId | null): Promise<void> => {
      if (task.projectId === projectId) return;
      await runTaskUpdateWithUndo(baseCtx, {
        task,
        patch: { projectId, milestoneId: null },
        previousPatch: { projectId: task.projectId, milestoneId: task.milestoneId },
        successMessage: t("mobile.tasks.detailsSavedToast"),
      });
    },
    [baseCtx, t],
  );

  const updateTaskMilestone = useCallback(
    async (task: TaskRecord, milestoneId: ProjectMilestoneId | null): Promise<void> => {
      if (task.milestoneId === milestoneId) return;
      await runTaskUpdateWithUndo(baseCtx, {
        task,
        patch: { milestoneId },
        previousPatch: { milestoneId: task.milestoneId },
        successMessage: t("mobile.tasks.detailsSavedToast"),
      });
    },
    [baseCtx, t],
  );

  const updateTaskSpace = useCallback(
    async (task: TaskRecord, spaceId: SpaceId): Promise<void> => {
      if (task.spaceId === spaceId) return;
      await runTaskUpdateWithUndo(baseCtx, {
        task,
        patch: { spaceId, projectId: null, milestoneId: null },
        previousPatch: {
          spaceId: task.spaceId,
          projectId: task.projectId,
          milestoneId: task.milestoneId,
        },
        successMessage: t("mobile.tasks.detailsSavedToast"),
      });
    },
    [baseCtx, t],
  );

  const isMutating = activeMutationCount > 0;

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
