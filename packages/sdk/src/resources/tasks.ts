import type {
  AdeThreadBinding,
  BatchUpdateTasksInput,
  CancelTaskDelegationInput,
  CompleteFocusSessionInput,
  CreateFocusSessionInput,
  CreateTaskInput,
  CreateTaskReminderInput,
  DelegateTaskInput,
  FocusSessionId,
  FocusSessionRecord,
  PaginatedTaskListResponse,
  RescheduleTaskInput,
  TaskAssignmentId,
  TaskAssignmentRecord,
  TaskId,
  TaskRecord,
  TaskReminderId,
  TaskReminderRecord,
  ThreadBindingId,
  UpdateTaskInput,
  UserId,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";
import type { TaskListFilter } from "../query-keys.ts";

export type ListTasksParams = TaskListFilter;

export interface DelegateTaskResponse {
  readonly task: TaskRecord;
  readonly binding: AdeThreadBinding;
}

export interface BatchUpdateTasksResponse {
  readonly updated: readonly TaskRecord[];
}

export interface ClaimDueRemindersInput {
  readonly asOfIso?: string | undefined;
  readonly catchupSinceIso?: string | undefined;
}

export interface ClaimedDueReminder {
  readonly id: string;
  readonly taskId: string;
  readonly taskTitle: string;
  readonly fireAt: string;
  readonly channel: "in_app" | "push";
  readonly firedAt: string;
}

export interface ClaimDueRemindersResponse {
  readonly reminders: readonly ClaimedDueReminder[];
}

export interface AssignTaskInput {
  readonly assigneeId?: UserId | null | undefined;
  readonly bindingId?: ThreadBindingId | null | undefined;
}

export interface TasksResource {
  list(params?: ListTasksParams): Promise<readonly TaskRecord[]>;
  listPage(
    params?: ListTasksParams,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<PaginatedTaskListResponse>;
  get(taskId: TaskId): Promise<TaskRecord>;
  create(
    input: CreateTaskInput,
    options?: { readonly idempotencyKey?: string | undefined },
  ): Promise<TaskRecord>;
  update(taskId: TaskId, input: UpdateTaskInput): Promise<TaskRecord>;
  delete(
    taskId: TaskId,
    options?: { readonly hard?: boolean | undefined },
  ): Promise<{ readonly deleted: boolean; readonly id: TaskId }>;
  restore(taskId: TaskId): Promise<TaskRecord>;
  complete(taskId: TaskId, completed?: boolean): Promise<TaskRecord>;
  reorder(
    taskId: TaskId,
    input: { readonly orderKey: string; readonly parentTaskId?: TaskId | null | undefined },
  ): Promise<TaskRecord>;
  batchUpdate(input: BatchUpdateTasksInput): Promise<BatchUpdateTasksResponse>;
  reschedule(input: RescheduleTaskInput): Promise<TaskRecord>;
  delegate(taskId: TaskId, input: DelegateTaskInput): Promise<DelegateTaskResponse>;
  releaseDelegate(
    taskId: TaskId,
    input?: { readonly reason?: string | undefined; readonly expectedVersion?: number | undefined },
  ): Promise<TaskRecord>;
  cancelDelegate(taskId: TaskId, input?: CancelTaskDelegationInput): Promise<TaskRecord>;
  listSubtasks(taskId: TaskId): Promise<readonly TaskRecord[]>;
  claimDueReminders(input?: ClaimDueRemindersInput): Promise<ClaimDueRemindersResponse>;
  listReminders(taskId: TaskId): Promise<readonly TaskReminderRecord[]>;
  createReminder(taskId: TaskId, input: CreateTaskReminderInput): Promise<TaskReminderRecord>;
  deleteReminder(reminderId: TaskReminderId, taskId?: TaskId): Promise<void>;
  listFocusSessions(taskId: TaskId): Promise<readonly FocusSessionRecord[]>;
  startFocusSession(input: CreateFocusSessionInput): Promise<FocusSessionRecord>;
  stopFocusSession(
    sessionId: FocusSessionId,
    input: CompleteFocusSessionInput,
  ): Promise<FocusSessionRecord>;
  listAssignments(taskId: TaskId): Promise<readonly TaskAssignmentRecord[]>;
  assign(taskId: TaskId, input: AssignTaskInput): Promise<TaskAssignmentRecord>;
  unassign(
    taskId: TaskId,
    input?: { readonly assignmentId?: TaskAssignmentId | undefined; readonly reason?: string | undefined },
  ): Promise<void>;
}

function unwrapTask(res: { readonly task?: TaskRecord | undefined } & Partial<TaskRecord>): TaskRecord {
  return res.task ?? (res as TaskRecord);
}

async function listTaskPage(
  transport: InkadeHttpTransport,
  params: ListTasksParams = {},
  options?: { readonly signal?: AbortSignal | undefined },
): Promise<PaginatedTaskListResponse> {
  const query = buildQuery({
    spaceId: params.spaceId,
    projectId: params.projectId,
    milestoneId: params.milestoneId,
    parentTaskId: params.parentTaskId,
    statusId: params.statusId,
    statusCategory: params.statusCategory,
    priority: params.priority,
    assigneeId: params.assigneeId,
    delegatedBindingId: params.delegatedBindingId,
    tag: params.tag,
    scheduledDate: params.scheduledDate,
    dueDate: params.dueDate,
    includeCompleted: params.includeCompleted,
    includeTrashed: params.includeTrashed,
    q: params.q,
    filterRules: params.filterRules,
    dateBucket: params.dateBucket,
    today: params.today,
    cursor: params.cursor,
    limit: params.limit,
    offset: params.offset,
  });
  const res = await transport.requestJson<Partial<PaginatedTaskListResponse>>(`/api/v1/tasks${query}`, {
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  const tasks = res.tasks ?? [];
  return {
    tasks,
    total: res.total ?? tasks.length,
    hasMore: Boolean(res.hasMore),
    ...(res.nextCursor !== undefined ? { nextCursor: res.nextCursor } : {}),
  };
}

function createTaskCrudActions(transport: InkadeHttpTransport) {
  return {
    async list(params: ListTasksParams = {}) {
      return (await listTaskPage(transport, params)).tasks;
    },
    listPage: (params?: ListTasksParams, options?: { readonly signal?: AbortSignal | undefined }) =>
      listTaskPage(transport, params, options),
    async get(taskId: TaskId) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}`,
      );
      return unwrapTask(res);
    },
    async create(input: CreateTaskInput, options?: { readonly idempotencyKey?: string | undefined }) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        "/api/v1/tasks",
        {
          method: "POST",
          body: JSON.stringify(input),
          ...(options?.idempotencyKey ? { headers: { "Idempotency-Key": options.idempotencyKey } } : {}),
        },
      );
      return unwrapTask(res);
    },
    async update(taskId: TaskId, input: UpdateTaskInput) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}`,
        { method: "PATCH", body: JSON.stringify(input) },
      );
      return unwrapTask(res);
    },
    delete(taskId: TaskId, options?: { readonly hard?: boolean | undefined }) {
      const query = buildQuery({ hard: options?.hard });
      return transport.requestJson<{ readonly deleted: boolean; readonly id: TaskId }>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}${query}`,
        { method: "DELETE" },
      );
    },
    async restore(taskId: TaskId) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/restore`,
        { method: "POST" },
      );
      return unwrapTask(res);
    },
    async complete(taskId: TaskId, completed = true) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/complete`,
        { method: "POST", body: JSON.stringify({ completed }) },
      );
      return unwrapTask(res);
    },
    async reorder(
      taskId: TaskId,
      input: { readonly orderKey: string; readonly parentTaskId?: TaskId | null | undefined },
    ) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/reorder`,
        { method: "POST", body: JSON.stringify(input) },
      );
      return unwrapTask(res);
    },
    batchUpdate(input: BatchUpdateTasksInput) {
      return transport.requestJson<BatchUpdateTasksResponse>("/api/v1/tasks/batch", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    async reschedule(input: RescheduleTaskInput) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        "/api/v1/tasks/reschedule",
        { method: "POST", body: JSON.stringify(input) },
      );
      return unwrapTask(res);
    },
  };
}

function createTaskDelegationActions(transport: InkadeHttpTransport) {
  return {
    delegate(taskId: TaskId, input: DelegateTaskInput) {
      return transport.requestJson<DelegateTaskResponse>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/delegate`,
        { method: "POST", body: JSON.stringify(input) },
      );
    },
    async releaseDelegate(
      taskId: TaskId,
      input?: { readonly reason?: string | undefined; readonly expectedVersion?: number | undefined },
    ) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/release-delegate`,
        { method: "POST", body: JSON.stringify(input ?? {}) },
      );
      return unwrapTask(res);
    },
    async cancelDelegate(taskId: TaskId, input?: CancelTaskDelegationInput) {
      const res = await transport.requestJson<{ readonly task?: TaskRecord } & Partial<TaskRecord>>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/cancel-delegate`,
        { method: "POST", body: JSON.stringify(input ?? {}) },
      );
      return unwrapTask(res);
    },
    async listSubtasks(taskId: TaskId) {
      const res = await transport.requestJson<{ readonly subtasks: readonly TaskRecord[] }>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/subtasks`,
      );
      return res.subtasks;
    },
  };
}

function createTaskTrackingActions(transport: InkadeHttpTransport) {
  return {
    async listReminders(taskId: TaskId) {
      const res = await transport.requestJson<{
        readonly reminders: readonly TaskReminderRecord[];
      }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/reminders`);
      return res.reminders;
    },
    async createReminder(taskId: TaskId, input: CreateTaskReminderInput) {
      const res = await transport.requestJson<{ readonly reminder: TaskReminderRecord }>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/reminders`,
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.reminder;
    },
    async claimDueReminders(input: ClaimDueRemindersInput = {}) {
      return transport.requestJson<ClaimDueRemindersResponse>("/api/v1/task-reminders/claim-due", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    async deleteReminder(reminderId: TaskReminderId, taskId?: TaskId) {
      const query = buildQuery(taskId !== undefined ? { taskId } : {});
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/task-reminders/${encodeURIComponent(reminderId)}${query}`,
        { method: "DELETE" },
      );
    },
    async listFocusSessions(taskId: TaskId) {
      const res = await transport.requestJson<{
        readonly sessions: readonly FocusSessionRecord[];
      }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/focus-sessions`);
      return res.sessions;
    },
    async startFocusSession(input: CreateFocusSessionInput) {
      const res = await transport.requestJson<{ readonly session: FocusSessionRecord }>(
        `/api/v1/tasks/${encodeURIComponent(input.taskId)}/focus-sessions`,
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.session;
    },
    async stopFocusSession(sessionId: FocusSessionId, input: CompleteFocusSessionInput) {
      const res = await transport.requestJson<{ readonly session: FocusSessionRecord }>(
        `/api/v1/focus-sessions/${encodeURIComponent(sessionId)}/stop`,
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.session;
    },
    async listAssignments(taskId: TaskId) {
      const res = await transport.requestJson<{
        readonly assignments: readonly TaskAssignmentRecord[];
      }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/assignments`);
      return res.assignments;
    },
    async assign(taskId: TaskId, input: AssignTaskInput) {
      const res = await transport.requestJson<{ readonly assignment: TaskAssignmentRecord }>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/assignments`,
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.assignment;
    },
    async unassign(
      taskId: TaskId,
      input?: { readonly assignmentId?: TaskAssignmentId | undefined; readonly reason?: string | undefined },
    ) {
      await transport.requestJson<{ readonly released: boolean }>(
        `/api/v1/tasks/${encodeURIComponent(taskId)}/unassign`,
        { method: "POST", body: JSON.stringify(input ?? {}) },
      );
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
