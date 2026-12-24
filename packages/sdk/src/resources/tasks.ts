import type {
  CreateFocusSessionInput,
  FocusSessionId,
  FocusSessionRecord,
  PaginatedTaskListResponse,
  TaskAssignmentRecord,
  TaskId,
  TaskProjectionStats,
  TaskRecord,
  TaskReminderId,
  TaskReminderRecord,
} from "@inkade/core";
import {
  FOCUS_SESSIONS_STOP_ENDPOINT,
  TASKS_BATCH_UPDATE_ENDPOINT,
  TASKS_CANCEL_DELEGATE_ENDPOINT,
  TASKS_COMPLETE_ENDPOINT,
  TASKS_CREATE_ENDPOINT,
  TASKS_DELETE_ENDPOINT,
  TASKS_DELEGATE_ENDPOINT,
  TASKS_GET_ENDPOINT,
  TASKS_LIST_ENDPOINT,
  TASKS_RELEASE_DELEGATE_ENDPOINT,
  TASKS_REORDER_ENDPOINT,
  TASKS_RESCHEDULE_ENDPOINT,
  TASKS_RESTORE_ENDPOINT,
  TASKS_STATS_ENDPOINT,
  TASKS_SUBTASKS_ENDPOINT,
  TASKS_UPDATE_ENDPOINT,
  TASK_ASSIGNMENTS_ASSIGN_ENDPOINT,
  TASK_ASSIGNMENTS_LIST_ENDPOINT,
  TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT,
  TASK_FOCUS_SESSIONS_LIST_ENDPOINT,
  TASK_FOCUS_SESSIONS_START_ENDPOINT,
  TASK_REMINDERS_CLAIM_DUE_ENDPOINT,
  TASK_REMINDERS_CREATE_ENDPOINT,
  TASK_REMINDERS_DELETE_ENDPOINT,
  TASK_REMINDERS_LIST_ENDPOINT,
  type AssignTaskInput as CoreAssignTaskInput,
  type BatchUpdateTasksBodyInput,
  type BatchUpdateTasksResponse as CoreBatchUpdateTasksResponse,
  type CancelTaskDelegateBodyInput,
  type ClaimDueRemindersInput as CoreClaimDueRemindersInput,
  type ClaimDueRemindersResponse as CoreClaimDueRemindersResponse,
  type ClaimedDueReminder as CoreClaimedDueReminder,
  type CompleteFocusSessionBodyInput,
  type CompleteTaskBodyInput,
  type CreateTaskBodyInput,
  type CreateTaskReminderBodyInput,
  type DelegateTaskBodyInput,
  type DelegateTaskResponse as CoreDelegateTaskResponse,
  type DeleteTaskQueryInput,
  type DeleteTaskReminderQueryInput,
  type ReleaseDelegateBodyInput,
  type ReorderTaskBodyInput,
  type RescheduleTaskBodyInput,
  type UnassignTaskBodyInput,
  type UpdateTaskBodyInput,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";
import type { TaskListFilter, TaskStatsFilter } from "../query-keys.ts";

export type ListTasksParams = TaskListFilter;
export type TaskStatsParams = TaskStatsFilter;
export type DelegateTaskResponse = CoreDelegateTaskResponse;
export type BatchUpdateTasksResponse = CoreBatchUpdateTasksResponse;
export type ClaimedDueReminder = CoreClaimedDueReminder;
export type ClaimDueRemindersResponse = CoreClaimDueRemindersResponse;
export type ClaimDueRemindersInput = CoreClaimDueRemindersInput;
export type AssignTaskInput = CoreAssignTaskInput;

export interface TasksResource {
  list(params?: ListTasksParams): Promise<readonly TaskRecord[]>;
  listPage(
    params?: ListTasksParams,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<PaginatedTaskListResponse>;
  stats(
    params?: TaskStatsParams,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<TaskProjectionStats>;
  get(taskId: TaskId): Promise<TaskRecord>;
  create(
    input: CreateTaskBodyInput,
    options?: { readonly idempotencyKey?: string | undefined },
  ): Promise<TaskRecord>;
  update(taskId: TaskId, input: UpdateTaskBodyInput): Promise<TaskRecord>;
  delete(
    taskId: TaskId,
    options?: DeleteTaskQueryInput,
  ): Promise<{ readonly deleted: boolean; readonly id: TaskId }>;
  restore(taskId: TaskId): Promise<TaskRecord>;
  complete(taskId: TaskId, completed?: boolean): Promise<TaskRecord>;
  reorder(taskId: TaskId, input: ReorderTaskBodyInput): Promise<TaskRecord>;
  batchUpdate(input: BatchUpdateTasksBodyInput): Promise<BatchUpdateTasksResponse>;
  reschedule(input: RescheduleTaskBodyInput): Promise<TaskRecord>;
  delegate(taskId: TaskId, input: DelegateTaskBodyInput): Promise<DelegateTaskResponse>;
  releaseDelegate(taskId: TaskId, input?: ReleaseDelegateBodyInput): Promise<TaskRecord>;
  cancelDelegate(taskId: TaskId, input?: CancelTaskDelegateBodyInput): Promise<TaskRecord>;
  listSubtasks(taskId: TaskId): Promise<readonly TaskRecord[]>;
  claimDueReminders(input?: ClaimDueRemindersInput): Promise<ClaimDueRemindersResponse>;
  listReminders(taskId: TaskId): Promise<readonly TaskReminderRecord[]>;
  createReminder(taskId: TaskId, input: CreateTaskReminderBodyInput): Promise<TaskReminderRecord>;
  deleteReminder(reminderId: TaskReminderId, taskId?: TaskId): Promise<void>;
  listFocusSessions(taskId: TaskId): Promise<readonly FocusSessionRecord[]>;
  startFocusSession(input: CreateFocusSessionInput): Promise<FocusSessionRecord>;
  stopFocusSession(
    sessionId: FocusSessionId,
    input: CompleteFocusSessionBodyInput,
  ): Promise<FocusSessionRecord>;
  listAssignments(taskId: TaskId): Promise<readonly TaskAssignmentRecord[]>;
  assign(taskId: TaskId, input: AssignTaskInput): Promise<TaskAssignmentRecord>;
  unassign(taskId: TaskId, input?: UnassignTaskBodyInput): Promise<void>;
}

function unwrapTask(res: { readonly task?: TaskRecord | undefined } & Partial<TaskRecord>): TaskRecord {
  return res.task ?? (res as TaskRecord);
}

async function listTaskPage(
  transport: InkadeHttpTransport,
  params: ListTasksParams = {},
  options?: { readonly signal?: AbortSignal | undefined },
): Promise<PaginatedTaskListResponse> {
  const res = await transport.requestContract(
    TASKS_LIST_ENDPOINT,
    { query: params },
    options?.signal ? { signal: options.signal } : undefined,
  );
  const tasks = res.tasks ?? [];
  return {
    tasks,
    total: res.total ?? tasks.length,
    hasMore: Boolean(res.hasMore),
    nextCursor: res.nextCursor ?? null,
  };
}

function createTaskCrudActions(transport: InkadeHttpTransport) {
  return {
    async list(params: ListTasksParams = {}) {
      return (await listTaskPage(transport, params)).tasks;
    },
    listPage: (params?: ListTasksParams, options?: { readonly signal?: AbortSignal | undefined }) =>
      listTaskPage(transport, params, options),
    async stats(
      params: TaskStatsParams = {},
      options?: { readonly signal?: AbortSignal | undefined },
    ) {
      const res = await transport.requestContract(
        TASKS_STATS_ENDPOINT,
        { query: params },
        options?.signal ? { signal: options.signal } : undefined,
      );
      return res.stats;
    },
    async get(taskId: TaskId) {
      const res = await transport.requestContract(TASKS_GET_ENDPOINT, {
        params: { id: taskId },
      });
      return unwrapTask(res);
    },
    async create(input: CreateTaskBodyInput, options?: { readonly idempotencyKey?: string | undefined }) {
      const res = await transport.requestContract(
        TASKS_CREATE_ENDPOINT,
        { body: input },
        options?.idempotencyKey
          ? { headers: { "Idempotency-Key": options.idempotencyKey } }
          : undefined,
      );
      return unwrapTask(res);
    },
    async update(taskId: TaskId, input: UpdateTaskBodyInput) {
      const res = await transport.requestContract(TASKS_UPDATE_ENDPOINT, {
        params: { id: taskId },
        body: input,
      });
      return unwrapTask(res);
    },
    async delete(taskId: TaskId, options?: DeleteTaskQueryInput) {
      const query = options?.hard !== undefined ? { hard: options.hard } : {};
      return transport.requestContract(TASKS_DELETE_ENDPOINT, {
        params: { id: taskId },
        query,
      });
    },
    async restore(taskId: TaskId) {
      const res = await transport.requestContract(TASKS_RESTORE_ENDPOINT, {
        params: { id: taskId },
      });
      return unwrapTask(res);
    },
    async complete(taskId: TaskId, completed?: boolean) {
      const body: CompleteTaskBodyInput = completed === undefined ? {} : { completed };
      const res = await transport.requestContract(TASKS_COMPLETE_ENDPOINT, {
        params: { id: taskId },
        body,
      });
      return unwrapTask(res);
    },
    async reorder(taskId: TaskId, input: ReorderTaskBodyInput) {
      const res = await transport.requestContract(TASKS_REORDER_ENDPOINT, {
        params: { id: taskId },
        body: input,
      });
      return unwrapTask(res);
    },
    batchUpdate(input: BatchUpdateTasksBodyInput) {
      return transport.requestContract(TASKS_BATCH_UPDATE_ENDPOINT, { body: input });
    },
    async reschedule(input: RescheduleTaskBodyInput) {
      const res = await transport.requestContract(TASKS_RESCHEDULE_ENDPOINT, { body: input });
      return unwrapTask(res);
    },
  };
}

function createTaskDelegationActions(transport: InkadeHttpTransport) {
  return {
    delegate(taskId: TaskId, input: DelegateTaskBodyInput) {
      return transport.requestContract(TASKS_DELEGATE_ENDPOINT, {
        params: { id: taskId },
        body: input,
      });
    },
    async releaseDelegate(taskId: TaskId, input?: ReleaseDelegateBodyInput) {
      const res = await transport.requestContract(TASKS_RELEASE_DELEGATE_ENDPOINT, {
        params: { id: taskId },
        body: input ?? {},
      });
      return unwrapTask(res);
    },
    async cancelDelegate(taskId: TaskId, input?: CancelTaskDelegateBodyInput) {
      const res = await transport.requestContract(TASKS_CANCEL_DELEGATE_ENDPOINT, {
        params: { id: taskId },
        body: input ?? {},
      });
      return unwrapTask(res);
    },
    async listSubtasks(taskId: TaskId) {
      const res = await transport.requestContract(TASKS_SUBTASKS_ENDPOINT, {
        params: { id: taskId },
      });
      return res.subtasks;
    },
  };
}

function createTaskTrackingActions(transport: InkadeHttpTransport) {
  return {
    async listReminders(taskId: TaskId) {
      const res = await transport.requestContract(TASK_REMINDERS_LIST_ENDPOINT, {
        params: { id: taskId },
      });
      return res.reminders;
    },
    async createReminder(taskId: TaskId, input: CreateTaskReminderBodyInput) {
      const res = await transport.requestContract(TASK_REMINDERS_CREATE_ENDPOINT, {
        params: { id: taskId },
        body: input,
      });
      return res.reminder;
    },
    async claimDueReminders(input: ClaimDueRemindersInput = {}) {
      return transport.requestContract(TASK_REMINDERS_CLAIM_DUE_ENDPOINT, { body: input });
    },
    async deleteReminder(reminderId: TaskReminderId, taskId?: TaskId) {
      const query: DeleteTaskReminderQueryInput = taskId !== undefined ? { taskId } : {};
      await transport.requestContract(TASK_REMINDERS_DELETE_ENDPOINT, {
        params: { id: reminderId },
        query,
      });
    },
    async listFocusSessions(taskId: TaskId) {
      const res = await transport.requestContract(TASK_FOCUS_SESSIONS_LIST_ENDPOINT, {
        params: { id: taskId },
      });
      return res.sessions;
    },
    async startFocusSession(input: CreateFocusSessionInput) {
      const res = await transport.requestContract(TASK_FOCUS_SESSIONS_START_ENDPOINT, {
        params: { id: input.taskId },
        body: input,
      });
      return res.session;
    },
    async stopFocusSession(sessionId: FocusSessionId, input: CompleteFocusSessionBodyInput) {
      const res = await transport.requestContract(FOCUS_SESSIONS_STOP_ENDPOINT, {
        params: { id: sessionId },
        body: input,
      });
      return res.session;
    },
    async listAssignments(taskId: TaskId) {
      const res = await transport.requestContract(TASK_ASSIGNMENTS_LIST_ENDPOINT, {
        params: { id: taskId },
      });
      return res.assignments;
    },
    async assign(taskId: TaskId, input: AssignTaskInput) {
      const res = await transport.requestContract(TASK_ASSIGNMENTS_ASSIGN_ENDPOINT, {
        params: { id: taskId },
        body: input,
      });
      return res.assignment as TaskAssignmentRecord;
    },
    async unassign(taskId: TaskId, input?: UnassignTaskBodyInput) {
      await transport.requestContract(TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT, {
        params: { id: taskId },
        body: input ?? {},
      });
    },
  };
}

export function createTasksResource(transport: InkadeHttpTransport): TasksResource {
  return {
    ...createTaskCrudActions(transport),
    ...createTaskDelegationActions(transport),
    ...createTaskTrackingActions(transport),
  };
}
