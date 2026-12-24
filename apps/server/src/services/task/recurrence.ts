import { Temporal } from "temporal-polyfill";
import { computeNextRecurrenceDate } from "@inkade/core/recurrence-runtime";
import {
  TASK_RECURRENCE_MODES,
  TASK_SOURCE_KINDS,
  type TaskRecord,
  type UserId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { sanitizeTimeZone } from "../calendar-timezone.ts";
import { pickApplicableWorkflowState } from "./types.ts";

export interface ReconcileTaskRecurrenceResult {
  readonly task: TaskRecord;
  readonly spawnedTask: TaskRecord | null;
}

/** Shifts a multi-day span end by the same day delta as the next occurrence start. */
function shiftScheduledEndDate(
  startDate: string,
  endDate: string | null | undefined,
  nextStartDate: string,
): string | null {
  if (!endDate) return null;
  const deltaDays = Temporal.PlainDate.from(startDate).until(
    Temporal.PlainDate.from(nextStartDate),
  ).days;
  return Temporal.PlainDate.from(endDate).add({ days: deltaDays }).toString();
}

function resolveCompletionAnchorDate(
  completedAt: string | null,
  timezone: string | null,
): string {
  const tz = sanitizeTimeZone(timezone);
  if (completedAt) {
    try {
      return Temporal.Instant.from(completedAt).toZonedDateTimeISO(tz).toPlainDate().toString();
    } catch {
      // intentional-fallback: fall back to current date in task timezone if timestamp is malformed
    }
  }
  return Temporal.Now.zonedDateTimeISO(tz).toPlainDate().toString();
}

/**
 * Synchronizes recurring task instance generation or un-edited child cleanup inside the same
 * transaction when a recurring Task transitions across completed / open states.
 */
export async function reconcileTaskRecurrenceOnUpdate(
  kernel: Pick<InkadeDbKernel, "work">,
  workspaceId: WorkspaceId,
  before: TaskRecord,
  after: TaskRecord,
  reporterId: UserId | null,
): Promise<ReconcileTaskRecurrenceResult> {
  const wasCompleted = before.completedAt !== null;
  const isNowCompleted = after.completedAt !== null;

  if (!wasCompleted && isNowCompleted && after.recurrenceRule && !after.spawnedNextTaskId) {
    const completionDate = resolveCompletionAnchorDate(after.completedAt, after.timezone);
    const anchorDate =
      after.recurrenceMode === TASK_RECURRENCE_MODES.byKey.Completion
        ? completionDate
        : (after.scheduledDate ?? after.dueDate ?? completionDate);
    const nextDate = computeNextRecurrenceDate(anchorDate, after.recurrenceRule);
    const openState = await pickApplicableWorkflowState(
      kernel,
      workspaceId,
      after.spaceId,
      after.projectId,
      ["unstarted", "backlog", "started"],
    );
    const spawnedTask = await kernel.work.createTask(
      workspaceId,
      {
        spaceId: after.spaceId,
        projectId: after.projectId,
        milestoneId: after.milestoneId,
        parentTaskId: after.parentTaskId,
        title: after.title,
        descriptionMarkdown: after.descriptionMarkdown,
        ...(openState ? { statusId: openState.id } : {}),
        priority: after.priority,
        assigneeId: after.assigneeId,
        estimate: after.estimate,
        scheduledDate: after.scheduledDate ? nextDate : null,
        scheduledEndDate: after.scheduledDate
          ? shiftScheduledEndDate(after.scheduledDate, after.scheduledEndDate, nextDate)
          : null,
        scheduledSlot: after.scheduledSlot,
        scheduledStartMin: after.scheduledStartMin,
        durationMin: after.durationMin,
        dueDate: after.dueDate ? nextDate : null,
        dueTimeMin: after.dueTimeMin,
        timezone: after.timezone,
        recurrenceRule: after.recurrenceRule,
        recurrenceMode: after.recurrenceMode,
        sourceKind: TASK_SOURCE_KINDS.byKey.Native,
        properties: after.properties,
        tags: [...after.tags],
        parseQuickSyntax: false,
      },
      {
        reporterId: after.reporterId ?? reporterId,
        trustTier: after.trustTier,
      },
    );
    const linked = await kernel.work.updateTask(
      workspaceId,
      after.id,
      {},
      { spawnedNextTaskId: spawnedTask.id },
    );
    return { task: linked, spawnedTask };
  }

  if (wasCompleted && !isNowCompleted && after.spawnedNextTaskId) {
    const child = await kernel.work.getTaskById(workspaceId, after.spawnedNextTaskId);
    if (
      child &&
      child.completedAt === null &&
      child.trashedAt === null &&
      child.version === 1
    ) {
      await kernel.work.trashTaskTree(workspaceId, child.id);
    }
    const unlinked = await kernel.work.updateTask(
      workspaceId,
      after.id,
      {},
      { spawnedNextTaskId: null },
    );
    return { task: unlinked, spawnedTask: null };
  }

  return { task: after, spawnedTask: null };
}
