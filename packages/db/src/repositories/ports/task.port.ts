import type {
  BatchUpdateTasksInput,
  CompleteFocusSessionInput,
  ContentTrustTier,
  CreateFocusSessionInput,
  CreateTaskInput,
  CreateTaskReminderInput,
  FocusSessionId,
  FocusSessionRecord,
  PaginatedTaskListResponse,
  ParsedListTasksQuery,
  ProjectId,
  RescheduleTaskInput,
  SpaceId,
  TaskAssignmentId,
  TaskAssignmentRecord,
  TaskAssignmentReleaseReason,
  TaskId,
  TaskRecord,
  TaskReminderId,
  TaskReminderRecord,
  ThreadBindingId,
  UpdateTaskInput,
  UserId,
  WorkflowStateId,
  WorkspaceId,
} from "@inkade/core";
import type { EntityScopePushdownFilter } from "../sqlite/scope-pushdown.ts";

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

export interface TaskRepo {
  listTasks(
    workspaceId: WorkspaceId,
    options?: ListTasksOptions,
  ): Promise<PaginatedTaskListResponse>;
  getTaskById(workspaceId: WorkspaceId, taskId: TaskId): Promise<TaskRecord | null>;
  getTaskByKey(workspaceId: WorkspaceId, taskKey: string): Promise<TaskRecord | null>;
  listSubtasks(
    workspaceId: WorkspaceId,
    parentTaskId: TaskId,
    scope?: EntityScopePushdownFilter,
  ): Promise<readonly TaskRecord[]>;
  getTaskSubtree(workspaceId: WorkspaceId, rootTaskId: TaskId): Promise<readonly TaskRecord[]>;
  allocateTaskSequence(
    workspaceId: WorkspaceId,
    projectId: ProjectId | null,
  ): Promise<TaskSequenceAllocation>;
  createTask(
    workspaceId: WorkspaceId,
    input: CreateTaskInput,
    options?: CreateTaskRepoOptions,
  ): Promise<TaskRecord>;
  updateTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
    input: UpdateTaskInput,
    options?: UpdateTaskRepoOptions,
  ): Promise<TaskRecord>;
  batchUpdateTasks(
    workspaceId: WorkspaceId,
    input: BatchUpdateTasksInput,
    scope?: EntityScopePushdownFilter,
  ): Promise<readonly TaskRecord[]>;
  rescheduleTask(workspaceId: WorkspaceId, input: RescheduleTaskInput): Promise<TaskRecord>;
  trashTaskTree(
    workspaceId: WorkspaceId,
    taskId: TaskId,
    trashedAt?: string,
  ): Promise<readonly TaskRecord[]>;
  restoreTask(workspaceId: WorkspaceId, taskId: TaskId): Promise<TaskRecord>;
  hardDeleteTaskTree(workspaceId: WorkspaceId, taskId: TaskId): Promise<readonly TaskId[]>;
  setTaskDelegation(
    workspaceId: WorkspaceId,
    taskId: TaskId,
    input: {
      readonly bindingId: ThreadBindingId | null;
      readonly nextStatusId?: WorkflowStateId | undefined;
      readonly cancelRevertStatusId?: WorkflowStateId | null | undefined;
      readonly expectedVersion?: number | undefined;
    },
  ): Promise<TaskRecord>;
  moveSpaceForProjectTasks(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
    spaceId: SpaceId,
  ): Promise<number>;
}

export interface TaskReminderRepo {
  listRemindersByTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
  ): Promise<readonly TaskReminderRecord[]>;
  listDuePendingReminders(
    workspaceId: WorkspaceId,
    asOfIso: string,
    limit?: number,
  ): Promise<readonly TaskReminderRecord[]>;
  createReminder(
    workspaceId: WorkspaceId,
    taskId: TaskId,
    input: CreateTaskReminderInput,
    options?: { readonly id?: TaskReminderId | undefined },
  ): Promise<TaskReminderRecord>;
  markReminderFired(
    workspaceId: WorkspaceId,
    reminderId: TaskReminderId,
    firedAt: string,
  ): Promise<TaskReminderRecord | null>;
  deleteReminder(workspaceId: WorkspaceId, reminderId: TaskReminderId): Promise<void>;
}

export interface FocusSessionRepo {
  listFocusSessionsByTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
  ): Promise<readonly FocusSessionRecord[]>;
  listFocusSessionsByUser(
    workspaceId: WorkspaceId,
    userId: UserId,
    options?: { readonly limit?: number | undefined },
  ): Promise<readonly FocusSessionRecord[]>;
  getFocusSessionById(
    workspaceId: WorkspaceId,
    sessionId: FocusSessionId,
  ): Promise<FocusSessionRecord | null>;
  startFocusSession(
    workspaceId: WorkspaceId,
    userId: UserId,
    input: CreateFocusSessionInput,
    options?: { readonly id?: FocusSessionId | undefined },
  ): Promise<FocusSessionRecord>;
  completeFocusSession(
    workspaceId: WorkspaceId,
    sessionId: FocusSessionId,
    input: CompleteFocusSessionInput,
  ): Promise<FocusSessionRecord>;
}

export interface RecordTaskAssignmentInput {
  readonly id?: TaskAssignmentId | undefined;
  readonly taskId: TaskId;
  readonly bindingId: ThreadBindingId | null;
  readonly assignedAt?: string | undefined;
}

export interface TaskAssignmentRepo {
  listAssignmentsByTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
  ): Promise<readonly TaskAssignmentRecord[]>;
  getActiveAssignmentByTask(
    workspaceId: WorkspaceId,
    taskId: TaskId,
  ): Promise<TaskAssignmentRecord | null>;
  recordAssignment(
    workspaceId: WorkspaceId,
    input: RecordTaskAssignmentInput,
  ): Promise<TaskAssignmentRecord>;
  releaseActiveAssignment(
    workspaceId: WorkspaceId,
    taskId: TaskId,
    reason: TaskAssignmentReleaseReason,
    releasedAt?: string,
  ): Promise<TaskAssignmentRecord | null>;
}
