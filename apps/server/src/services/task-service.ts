import type {
  AdeThreadBinding,
  BatchUpdateTasksInput,
  CancelTaskDelegationInput,
  CompleteFocusSessionInput,
  CreateFocusSessionInput,
  CreateTaskReminderInput,
  DelegateTaskInput,
  FocusSessionId,
  FocusSessionRecord,
  ListTasksQuery,
  PaginatedTaskListResponse,
  RescheduleTaskInput,
  TaskAssignmentRecord,
  TaskAssignmentReleaseReason,
  TaskId,
  TaskProjectionStats,
  TaskRecord,
  TaskReminderId,
  TaskReminderRecord,
  ThreadBindingId,
  UpdateTaskInput,
  UserId,
} from "@inkade/core";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import {
  batchUpdateTasksOp,
  deleteTaskOp,
  rescheduleTaskOp,
  restoreTaskOp,
} from "./task/batch-reschedule.ts";
import {
  assignTaskOp,
  cancelDelegateOp,
  delegateToAgentOp,
  listAssignmentsOp,
  releaseDelegateOp,
  unassignTaskOp,
} from "./task/delegation.ts";
import {
  getTaskByKeyOp,
  getTaskOp,
  getTaskStatsOp,
  listSubtasksOp,
  listTasksOp,
  listTasksPageOp,
} from "./task/listing.ts";
import {
  completeTaskOp,
  createTaskOp,
  reorderTaskOp,
  updateTaskOp,
  type CreateTaskOpOptions,
  type CreateTaskServiceInput,
} from "./task/mutations.ts";
import {
  claimDueRemindersOp,
  completeFocusSessionOp,
  createReminderOp,
  deleteReminderOp,
  listFocusSessionsOp,
  listRemindersOp,
  listUserFocusSessionsOp,
  startFocusSessionOp,
  type ClaimDueRemindersInput,
  type ClaimedDueReminderDto,
} from "./task/reminders-focus.ts";
import type {
  TaskBatchUpdateResult,
  TaskCancelDelegateResult,
  TaskDelegationResult,
  TaskDeleteResult,
  TaskReleaseDelegateResult,
  TaskServiceDeps,
  TaskWakeEvent,
} from "./task/types.ts";

export type {
  CreateTaskServiceInput,
  TaskBatchUpdateResult,
  TaskCancelDelegateResult,
  TaskDelegationResult,
  TaskDeleteResult,
  TaskReleaseDelegateResult,
  TaskServiceDeps,
  TaskWakeEvent,
};

/**
 * First-class V2 Task domain service supporting SQL-pushed filtering & cursor pagination,
 * recurrence progression, Linear-style dual-track human/agent delegation, reminders, and focus sessions.
 */
export class TaskService {
  constructor(private readonly deps: TaskServiceDeps) {}

  listTasksPage(
    principal: Principal,
    query?: ListTasksQuery,
  ): Promise<PaginatedTaskListResponse> {
    return listTasksPageOp(this.deps, principal, query);
  }

  listTaskPage(
    principal: Principal,
    query?: ListTasksQuery,
  ): Promise<PaginatedTaskListResponse> {
    return listTasksPageOp(this.deps, principal, query);
  }

  listTasks(principal: Principal, query?: ListTasksQuery): Promise<readonly TaskRecord[]> {
    return listTasksOp(this.deps, principal, query);
  }

  getTaskStats(principal: Principal, query?: ListTasksQuery): Promise<TaskProjectionStats> {
    return getTaskStatsOp(this.deps, principal, query);
  }

  getTask(
    principal: Principal,
    taskId: TaskId,
    options?: { readonly includeTrashed?: boolean | undefined },
  ): Promise<TaskRecord> {
    return getTaskOp(this.deps, principal, taskId, options);
  }

  getTaskByKey(principal: Principal, taskKey: string): Promise<TaskRecord> {
    return getTaskByKeyOp(this.deps, principal, taskKey);
  }

  listSubtasks(principal: Principal, taskId: TaskId): Promise<readonly TaskRecord[]> {
    return listSubtasksOp(this.deps, principal, taskId);
  }

  createTask(
    principal: Principal,
    input: CreateTaskServiceInput,
    ctx?: ExecutionContext,
    options?: CreateTaskOpOptions,
  ): Promise<TaskRecord> {
    return createTaskOp(this.deps, principal, input, ctx, options);
  }

  updateTask(
    principal: Principal,
    taskId: TaskId,
    input: UpdateTaskInput,
    ctx?: ExecutionContext,
  ): Promise<TaskRecord> {
    return updateTaskOp(this.deps, principal, taskId, input, ctx);
  }

  completeTask(
    principal: Principal,
    taskId: TaskId,
    completed = true,
    expectedVersion?: number,
    ctx?: ExecutionContext,
  ): Promise<TaskRecord> {
    return completeTaskOp(this.deps, principal, taskId, completed, expectedVersion, ctx);
  }

  reorderTask(
    principal: Principal,
    taskId: TaskId,
    input: {
      readonly orderKey: string;
      readonly parentTaskId?: TaskId | null | undefined;
      readonly expectedVersion?: number | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<TaskRecord> {
    return reorderTaskOp(this.deps, principal, taskId, input, ctx);
  }

  batchUpdateTasks(
    principal: Principal,
    input: BatchUpdateTasksInput,
    ctx?: ExecutionContext,
  ): Promise<TaskBatchUpdateResult> {
    return batchUpdateTasksOp(this.deps, principal, input, ctx);
  }

  rescheduleTask(
    principal: Principal,
    input: RescheduleTaskInput,
    ctx?: ExecutionContext,
  ): Promise<TaskRecord> {
    return rescheduleTaskOp(this.deps, principal, input, ctx);
  }

  deleteTask(
    principal: Principal,
    taskId: TaskId,
    options?: { readonly hard?: boolean | undefined },
    ctx?: ExecutionContext,
  ): Promise<TaskDeleteResult> {
    return deleteTaskOp(this.deps, principal, taskId, options, ctx);
  }

  restoreTask(
    principal: Principal,
    taskId: TaskId,
    ctx?: ExecutionContext,
  ): Promise<TaskRecord> {
    return restoreTaskOp(this.deps, principal, taskId, ctx);
  }

  delegateToAgent(
    principal: Principal,
    taskId: TaskId,
    input: DelegateTaskInput,
    ctx?: ExecutionContext,
  ): Promise<TaskDelegationResult> {
    return delegateToAgentOp(this.deps, principal, taskId, input, ctx);
  }

  releaseDelegate(
    principal: Principal,
    taskId: TaskId,
    input?: {
      readonly reason?: string | undefined;
      readonly expectedVersion?: number | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<TaskReleaseDelegateResult> {
    return releaseDelegateOp(this.deps, principal, taskId, input, ctx);
  }

  cancelDelegate(
    principal: Principal,
    taskId: TaskId,
    input?: CancelTaskDelegationInput & { readonly force?: boolean | undefined },
    ctx?: ExecutionContext,
  ): Promise<TaskCancelDelegateResult> {
    return cancelDelegateOp(this.deps, principal, taskId, input, ctx);
  }

  claimDueReminders(
    principal: Principal,
    input?: ClaimDueRemindersInput,
  ): Promise<{ readonly reminders: readonly ClaimedDueReminderDto[]; readonly mutatedSync: boolean }> {
    return claimDueRemindersOp(this.deps, principal, input);
  }

  listReminders(principal: Principal, taskId: TaskId): Promise<readonly TaskReminderRecord[]> {
    return listRemindersOp(this.deps, principal, taskId);
  }

  createReminder(
    principal: Principal,
    taskId: TaskId,
    input: CreateTaskReminderInput,
  ): Promise<TaskReminderRecord> {
    return createReminderOp(this.deps, principal, taskId, input);
  }

  deleteReminder(
    principal: Principal,
    reminderId: TaskReminderId,
    taskId?: TaskId,
  ): Promise<{ readonly deleted: true; readonly id: TaskReminderId }> {
    return deleteReminderOp(this.deps, principal, reminderId, taskId);
  }

  listFocusSessions(principal: Principal, taskId: TaskId): Promise<readonly FocusSessionRecord[]> {
    return listFocusSessionsOp(this.deps, principal, taskId);
  }

  listUserFocusSessions(
    principal: Principal,
    options?: { readonly activeOnly?: boolean | undefined; readonly limit?: number | undefined },
  ): Promise<readonly FocusSessionRecord[]> {
    return listUserFocusSessionsOp(this.deps, principal, options);
  }

  startFocusSession(
    principal: Principal,
    input: CreateFocusSessionInput,
  ): Promise<FocusSessionRecord> {
    return startFocusSessionOp(this.deps, principal, input);
  }

  completeFocusSession(
    principal: Principal,
    sessionId: FocusSessionId,
    input?: CompleteFocusSessionInput,
  ): Promise<FocusSessionRecord> {
    return completeFocusSessionOp(this.deps, principal, sessionId, input);
  }

  listAssignments(principal: Principal, taskId: TaskId): Promise<readonly TaskAssignmentRecord[]> {
    return listAssignmentsOp(this.deps, principal, taskId);
  }

  assignTask(
    principal: Principal,
    taskId: TaskId,
    input: {
      readonly assigneeId?: UserId | null | undefined;
      readonly bindingId?: ThreadBindingId | undefined;
      readonly expectedVersion?: number | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<{
    readonly task: TaskRecord;
    readonly binding?: AdeThreadBinding | undefined;
    readonly assignment?: TaskAssignmentRecord | undefined;
  }> {
    return assignTaskOp(this.deps, principal, taskId, input, ctx);
  }

  unassignTask(
    principal: Principal,
    taskId: TaskId,
    input?: {
      readonly releaseDelegate?: boolean | undefined;
      readonly reason?: TaskAssignmentReleaseReason | undefined;
      readonly expectedVersion?: number | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<TaskRecord> {
    return unassignTaskOp(this.deps, principal, taskId, input, ctx);
  }
}
