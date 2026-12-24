import type {
  ContentTrustTier,
  ParsedListTasksQuery,
  ProjectId,
  ProjectStatus,
  SpaceId,
  TaskAssignmentId,
  TaskId,
  TaskReminderRecord,
  ThreadBindingId,
  UserId,
  WorkflowScopeType,
  WorkflowStateCategory,
  WorkflowStateId,
} from "@inkade/core";
import type { SqliteRepoContext } from "../helpers/common.ts";
import type { EntityScopePushdownFilter } from "../scope-pushdown.ts";
import { CalendarOps } from "./work/calendar-ops.ts";
import { FocusSessionOps } from "./work/focus-session-ops.ts";
import { ProjectOps } from "./work/project-ops.ts";
import { TaskAssignmentOps } from "./work/task-assignment-ops.ts";
import { TaskOps } from "./work/task-ops.ts";
import { TaskReminderOps } from "./work/task-reminder-ops.ts";
import { WorkflowStateOps } from "./work/workflow-state-ops.ts";

/**
 * Concrete work store: every method of the former `project`, `workflowState`, `task`,
 * `taskReminder`, `focusSession`, `taskAssignment`, and `calendar` repositories (58 methods,
 * zero name collisions) composed into one deep module.
 *
 * Task operations live in `work/task-ops.ts` so Wave 5 can register that exact path as the active
 * mutation target replacing the retired `task.repo.ts`.
 */
/**
 * Public method surface of one store part. Class `private readonly ctx` fields are
 * declaration-branded and therefore never part of `keyof`, which keeps the intersection from
 * collapsing to `never`.
 */
type PublicSurface<T> = Pick<T, keyof T>;

export type WorkStore = PublicSurface<ProjectOps> &
  PublicSurface<WorkflowStateOps> &
  PublicSurface<TaskOps> &
  PublicSurface<TaskReminderOps> &
  PublicSurface<FocusSessionOps> &
  PublicSurface<TaskAssignmentOps> &
  PublicSurface<CalendarOps>;

export function createWorkStore(ctx: SqliteRepoContext): WorkStore {
  const project = new ProjectOps(ctx);
  const workflowState = new WorkflowStateOps(ctx);
  const task = new TaskOps(ctx);
  const reminder = new TaskReminderOps(ctx);
  const focus = new FocusSessionOps(ctx);
  const assignment = new TaskAssignmentOps(ctx);
  const calendar = new CalendarOps(ctx);

  return {
    listProjects: (workspaceId, options) => project.listProjects(workspaceId, options),
    getProjectById: (workspaceId, projectId) => project.getProjectById(workspaceId, projectId),
    listProjectTaskStats: (workspaceId, options) => project.listProjectTaskStats(workspaceId, options),
    getProjectBySlug: (workspaceId, slug) => project.getProjectBySlug(workspaceId, slug),
    getProjectByKeyPrefix: (workspaceId, keyPrefix) => project.getProjectByKeyPrefix(workspaceId, keyPrefix),
    createProject: (workspaceId, input, options) => project.createProject(workspaceId, input, options),
    updateProject: (workspaceId, projectId, input) => project.updateProject(workspaceId, projectId, input),
    archiveProject: (workspaceId, projectId, archivedAt) => project.archiveProject(workspaceId, projectId, archivedAt),
    deleteProject: (workspaceId, projectId) => project.deleteProject(workspaceId, projectId),
    listMilestones: (workspaceId, projectId) => project.listMilestones(workspaceId, projectId),
    getMilestoneById: (workspaceId, milestoneId) => project.getMilestoneById(workspaceId, milestoneId),
    createMilestone: (workspaceId, projectId, input, options) => project.createMilestone(workspaceId, projectId, input, options),
    updateMilestone: (workspaceId, milestoneId, input, options) => project.updateMilestone(workspaceId, milestoneId, input, options),
    deleteMilestone: (workspaceId, milestoneId, options) => project.deleteMilestone(workspaceId, milestoneId, options),
    listWorkflowStates: (workspaceId, options) => workflowState.listWorkflowStates(workspaceId, options),
    getWorkflowStateById: (workspaceId, stateId) => workflowState.getWorkflowStateById(workspaceId, stateId),
    getDefaultWorkflowState: (workspaceId, options) => workflowState.getDefaultWorkflowState(workspaceId, options),
    ensureWorkspaceDefaultStates: (workspaceId) => workflowState.ensureWorkspaceDefaultStates(workspaceId),
    createWorkflowState: (workspaceId, input, options) => workflowState.createWorkflowState(workspaceId, input, options),
    updateWorkflowState: (workspaceId, stateId, input) => workflowState.updateWorkflowState(workspaceId, stateId, input),
    deleteWithFallback: (workspaceId, stateId, fallbackStateId) => workflowState.deleteWithFallback(workspaceId, stateId, fallbackStateId),
    listTasks: (workspaceId, options) => task.listTasks(workspaceId, options),
    getTaskStats: (workspaceId, options) => task.getTaskStats(workspaceId, options),
    getTaskById: (workspaceId, taskId) => task.getTaskById(workspaceId, taskId),
    getTaskByKey: (workspaceId, taskKey) => task.getTaskByKey(workspaceId, taskKey),
    listSubtasks: (workspaceId, parentTaskId, scope) => task.listSubtasks(workspaceId, parentTaskId, scope),
    getTaskSubtree: (workspaceId, rootTaskId) => task.getTaskSubtree(workspaceId, rootTaskId),
    allocateTaskSequence: (workspaceId, projectId) => task.allocateTaskSequence(workspaceId, projectId),
    createTask: (workspaceId, rawInput, options) => task.createTask(workspaceId, rawInput, options),
    updateTask: (workspaceId, taskId, input, options) => task.updateTask(workspaceId, taskId, input, options),
    batchUpdateTasks: (workspaceId, input, scope) => task.batchUpdateTasks(workspaceId, input, scope),
    rescheduleTask: (workspaceId, input) => task.rescheduleTask(workspaceId, input),
    trashTaskTree: (workspaceId, taskId, trashedAt) => task.trashTaskTree(workspaceId, taskId, trashedAt),
    restoreTask: (workspaceId, taskId) => task.restoreTask(workspaceId, taskId),
    hardDeleteTaskTree: (workspaceId, taskId) => task.hardDeleteTaskTree(workspaceId, taskId),
    setTaskDelegation: (workspaceId, taskId, input) => task.setTaskDelegation(workspaceId, taskId, input),
    moveSpaceForProjectTasks: (workspaceId, projectId, spaceId) => task.moveSpaceForProjectTasks(workspaceId, projectId, spaceId),
    listRemindersByTask: (workspaceId, taskId) => reminder.listRemindersByTask(workspaceId, taskId),
    listDuePendingReminders: (workspaceId, asOfIso, limit) => reminder.listDuePendingReminders(workspaceId, asOfIso, limit),
    claimDuePendingReminders: (workspaceId, asOfIso, catchupSinceIso) => reminder.claimDuePendingReminders(workspaceId, asOfIso, catchupSinceIso),
    createReminder: (workspaceId, taskId, input, options) => reminder.createReminder(workspaceId, taskId, input, options),
    markReminderFired: (workspaceId, reminderId, firedAt) => reminder.markReminderFired(workspaceId, reminderId, firedAt),
    deleteReminder: (workspaceId, reminderId) => reminder.deleteReminder(workspaceId, reminderId),
    listFocusSessionsByTask: (workspaceId, taskId) => focus.listFocusSessionsByTask(workspaceId, taskId),
    listFocusSessionsByUser: (workspaceId, userId, options) => focus.listFocusSessionsByUser(workspaceId, userId, options),
    getFocusSessionById: (workspaceId, sessionId) => focus.getFocusSessionById(workspaceId, sessionId),
    startFocusSession: (workspaceId, userId, input, options) => focus.startFocusSession(workspaceId, userId, input, options),
    completeFocusSession: (workspaceId, sessionId, input) => focus.completeFocusSession(workspaceId, sessionId, input),
    listAssignmentsByTask: (workspaceId, taskId) => assignment.listAssignmentsByTask(workspaceId, taskId),
    getActiveAssignmentByTask: (workspaceId, taskId) => assignment.getActiveAssignmentByTask(workspaceId, taskId),
    recordAssignment: (workspaceId, input) => assignment.recordAssignment(workspaceId, input),
    releaseActiveAssignment: (workspaceId, taskId, reason, releasedAt) => assignment.releaseActiveAssignment(workspaceId, taskId, reason, releasedAt),
    listCalendarSubscriptions: (workspaceId) => calendar.listCalendarSubscriptions(workspaceId),
    getCalendarSubscriptionById: (workspaceId, subscriptionId) => calendar.getCalendarSubscriptionById(workspaceId, subscriptionId),
    createCalendarSubscription: (workspaceId, input, options) => calendar.createCalendarSubscription(workspaceId, input, options),
    updateCalendarSubscription: (workspaceId, subscriptionId, patch) => calendar.updateCalendarSubscription(workspaceId, subscriptionId, patch),
    deleteCalendarSubscription: (workspaceId, subscriptionId) => calendar.deleteCalendarSubscription(workspaceId, subscriptionId),
    replaceCalendarEventsCache: (workspaceId, subscriptionId, events) => calendar.replaceCalendarEventsCache(workspaceId, subscriptionId, events),
    listCalendarEventsCache: (workspaceId, options) => calendar.listCalendarEventsCache(workspaceId, options),
  };
}

/*
 * Port-free option/result shapes for the work store. V3.1 collapsed the former narrow project,
 * workflow, task, and calendar port interfaces into these concrete types so the work store never
 * depends on the legacy port layer. They live beside the store that owns them (never in a
 * type-only sibling) so every file in this domain is instrumented.
 */

export interface ListProjectsOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly status?: ProjectStatus | undefined;
  readonly includeArchived?: boolean | undefined;
  readonly scope?: EntityScopePushdownFilter | undefined;
}

export interface ListWorkflowStatesOptions {
  readonly scopeType?: WorkflowScopeType | undefined;
  readonly scopeId?: SpaceId | ProjectId | null | undefined;
  readonly category?: WorkflowStateCategory | undefined;
}

export interface ListTasksOptions extends Partial<ParsedListTasksQuery> {
  readonly scope?: EntityScopePushdownFilter | undefined;
}

export interface CreateTaskRepoOptions {
  readonly id?: TaskId | undefined;
  readonly sequenceNumber?: number | null | undefined;
  readonly taskKey?: string | null | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly reporterId?: UserId | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
}

/**
 * Intentionally avoids a single-field base wrapper with `CreateTaskRepoOptions` (only `trustTier`
 * overlaps). PATCH tri-state: `null` explicitly clears nullable columns while `undefined` preserves.
 */
export interface UpdateTaskRepoOptions {
  readonly statusId?: WorkflowStateId | undefined;
  readonly completedAt?: string | null | undefined;
  readonly canceledAt?: string | null | undefined;
  readonly cancelRevertStatusId?: WorkflowStateId | null | undefined;
  readonly spawnedNextTaskId?: TaskId | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
}

export interface TaskSequenceAllocation {
  readonly sequenceNumber: number;
  readonly taskKey: string;
}

export interface ClaimedDueReminderRecord extends Omit<TaskReminderRecord, "firedAt"> {
  readonly firedAt: string;
}

export interface RecordTaskAssignmentInput {
  readonly id?: TaskAssignmentId | undefined;
  readonly taskId: TaskId;
  readonly bindingId: ThreadBindingId | null;
  readonly assignedAt?: string | undefined;
}
