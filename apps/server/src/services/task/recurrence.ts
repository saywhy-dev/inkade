import {
  computeNextRecurrenceDate,
  formatUtcIsoDate,
  type TaskRecord,
  type UserId,
  type WorkspaceId,
} from "@inkade/core";
import type { TaskRepo, WorkflowStateRepo } from "@inkade/db";
import { pickApplicableWorkflowState } from "./types.ts";

export { computeNextRecurrenceDate };

export interface ReconcileTaskRecurrenceResult {
  readonly task: TaskRecord;
  readonly spawnedTask: TaskRecord | null;
}

/**
 * Synchronizes recurring task instance generation or un-edited child cleanup inside the same
 * transaction when a recurring Task transitions across completed / open states.
 */
export async function reconcileTaskRecurrenceOnUpdate(
  repos: {
    readonly taskRepo: TaskRepo;
    readonly workflowStateRepo: WorkflowStateRepo;
  },
  workspaceId: WorkspaceId,
  before: TaskRecord,
  after: TaskRecord,
  reporterId: UserId | null,
): Promise<ReconcileTaskRecurrenceResult> {
  const wasCompleted = before.completedAt !== null;
  const isNowCompleted = after.completedAt !== null;

  if (!wasCompleted && isNowCompleted && after.recurrenceRule && !after.spawnedNextTaskId) {
    const today = formatUtcIsoDate(new Date());
    const anchorDate =
      after.recurrenceMode === "completion"
        ? today
        : (after.scheduledDate ?? after.dueDate ?? today);
    const nextDate = computeNextRecurrenceDate(anchorDate, after.recurrenceRule);
    const openState = await pickApplicableWorkflowState(
      repos.workflowStateRepo,
      workspaceId,
      after.spaceId,
      after.projectId,
      ["unstarted", "backlog", "started"],
    );
    const spawnedTask = await repos.taskRepo.createTask(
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
        scheduledSlot: after.scheduledSlot,
        scheduledStartMin: after.scheduledStartMin,
        durationMin: after.durationMin,
        dueDate: after.dueDate ? nextDate : null,
        dueTimeMin: after.dueTimeMin,
        timezone: after.timezone,
        recurrenceRule: after.recurrenceRule,
        recurrenceMode: after.recurrenceMode,
        sourceKind: "native",
        properties: after.properties,
        tags: [...after.tags],
        parseQuickSyntax: false,
      },
      {
        reporterId: after.reporterId ?? reporterId,
        trustTier: after.trustTier,
      },
    );
    const linked = await repos.taskRepo.updateTask(
      workspaceId,
      after.id,
      {},
      { spawnedNextTaskId: spawnedTask.id },
    );
    return { task: linked, spawnedTask };
  }

  if (wasCompleted && !isNowCompleted && after.spawnedNextTaskId) {
    const child = await repos.taskRepo.getTaskById(workspaceId, after.spawnedNextTaskId);
    if (
      child &&
      child.completedAt === null &&
      child.trashedAt === null &&
      child.version === 1
    ) {
      await repos.taskRepo.trashTaskTree(workspaceId, child.id);
    }
    const unlinked = await repos.taskRepo.updateTask(
      workspaceId,
      after.id,
      {},
      { spawnedNextTaskId: null },
    );
    return { task: unlinked, spawnedTask: null };
  }

  return { task: after, spawnedTask: null };
}
