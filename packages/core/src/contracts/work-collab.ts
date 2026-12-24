/**
 * Domain Slice B (Tasks, Calendar, Collaboration & Workflows) Zod-free endpoint descriptors,
 * client request input types, and the route contract manifest.
 *
 * This module MUST stay free of runtime Zod imports: every domain type is imported with
 * `import type`, and only `endpoint.ts` runtime helpers are referenced.
 */
import type {
  ApiTokenId,
  BridgeSessionId,
  CalendarSubId,
  EntityCommentId,
  ProjectId,
  ProjectMilestoneId,
  SpaceId,
  TaskAssignmentId,
  TaskId,
  TaskReminderId,
  ThreadBindingId,
  WorkflowStateId,
} from "../ids.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import type {
  CalendarEventInstance,
  CalendarScheduleOverview,
  CalendarSubscription,
  CreateCalendarSubscriptionInput,
  UpdateCalendarSubscriptionInput,
} from "../types/calendar.ts";
import type { WorkflowStateCategory } from "../domain-constants-pure.ts";
import type { AdeKind, AdeThreadStatus, CommentStatusFilter } from "../types/common.ts";
import type {
  CommentAnchorKind,
  CommentAuthorType,
  CommentColor,
  CreateEntityCommentHttpInput,
  DispatchEntityCommentInput,
  EntityCommentRecord,
  EntityCommentThread,
  PaginatedEntityCommentsResponse,
  UpdateEntityCommentInput,
} from "../types/entity-comment.ts";
import type { InboxFeedKind, InboxFeedResponse } from "../types/inbox.ts";
import type { TaskProjectionStats } from "../projections/task-projection.ts";
import type {
  BatchUpdateTasksInput,
  CompleteFocusSessionInput,
  CreateTaskInput,
  CreateTaskReminderInput,
  DelegateTaskInput,
  FocusSessionMode,
  FocusSessionRecord,
  PaginatedTaskListResponse,
  RescheduleTaskInput,
  TaskAssignmentRecord,
  TaskAssignmentReleaseReason,
  TaskFilterDateBucket,
  TaskPriority,
  TaskRecord,
  TaskRecurrenceMode,
  TaskRecurrenceRule,
  TaskReminderRecord,
  TaskScheduleSlot,
  TaskScheduledState,
  TaskReminderChannel,
} from "../types/task.ts";
import type {
  AdeThreadBinding,
  AgentActivityItem,
  ClaimThreadBindingInput,
  CreateThreadBindingInput,
  HumanDecisionUrgency,
  PatchThreadBindingInput,
} from "../types/thread.ts";
import type {
  CreateWorkflowStateInput,
  DeleteWorkflowStateInput,
  UpdateWorkflowStateInput,
  WorkflowScopeType,
  WorkflowStateRecord,
} from "../types/workflow.ts";
import type { ApproveThreadBindingInput, SteerThreadBindingRequestInput } from "../agent-control.ts";
import type {
  AckWakeEventInput,
  BridgeSessionRecord,
  BridgeSessionStatus,
  HeartbeatBridgeSessionInput,
  PollWakeEventsInput,
  WakeEnvelope,
} from "../wake.ts";
import {
  defineEndpointDescriptor,
  manifestEntry,
  type EndpointDescriptor,
  type ExtractPathParams,
  type HttpMethod,
  type RouteContractManifestEntry,
} from "./endpoint.ts";

type NoInput = Record<never, never>;
type TaskWireBody = { readonly task: TaskRecord };
type BindingWireBody = { readonly binding: AdeThreadBinding };
type CommentWireBody = { readonly comment: EntityCommentRecord };
type StateWireBody = { readonly state: WorkflowStateRecord };

// ---------------------------------------------------------------------------
// Tasks: client query and request body contracts
// ---------------------------------------------------------------------------

export interface ListTasksClientQuery {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly milestoneId?: ProjectMilestoneId | undefined;
  readonly parentTaskId?: TaskId | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly statusCategory?: WorkflowStateCategory | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly assigneeId?: string | undefined;
  readonly delegatedBindingId?: ThreadBindingId | undefined;
  readonly tag?: string | undefined;
  readonly scheduledDate?: string | undefined;
  readonly dueDate?: string | undefined;
  readonly includeCompleted?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly trashedOnly?: boolean | undefined;
  readonly q?: string | undefined;
  readonly filterRules?: string | undefined;
  readonly dateBucket?: TaskFilterDateBucket | undefined;
  readonly scheduledState?: TaskScheduledState | undefined;
  readonly today?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export type TaskStatsClientQuery = Omit<ListTasksClientQuery, "cursor" | "limit">;

export interface TaskStatsResponse {
  readonly stats: TaskProjectionStats;
}

export type CreateTaskBodyInput = CreateTaskInput;

export interface UpdateTaskBodyInput {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly milestoneId?: ProjectMilestoneId | null | undefined;
  readonly parentTaskId?: TaskId | null | undefined;
  readonly orderKey?: string | undefined;
  readonly title?: string | undefined;
  readonly descriptionMarkdown?: string | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly assigneeId?: string | null | undefined;
  readonly estimate?: number | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly durationMin?: number | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly dueTimeMin?: number | null | undefined;
  readonly timezone?: string | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | null | undefined;
  readonly recurrenceMode?: TaskRecurrenceMode | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly completed?: boolean | undefined;
  readonly canceled?: boolean | undefined;
  readonly trashed?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
}

export type BatchUpdateTasksBodyInput = BatchUpdateTasksInput;
export type RescheduleTaskBodyInput = RescheduleTaskInput;

export interface CompleteTaskBodyInput {
  readonly completed?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
}

export interface ReorderTaskBodyInput {
  readonly orderKey: string;
  readonly parentTaskId?: TaskId | null | undefined;
  readonly expectedVersion?: number | undefined;
}

export type DelegateTaskBodyInput = DelegateTaskInput;

export interface ReleaseDelegateBodyInput {
  readonly reason?: string | undefined;
  readonly expectedVersion?: number | undefined;
}

export interface CancelTaskDelegateBodyInput {
  readonly reason?: string | undefined;
  readonly revertToPriorStatus?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
}

export interface DeleteTaskQueryInput {
  readonly hard?: boolean | undefined;
}

export interface ClaimedDueReminder {
  readonly id: string;
  readonly taskId: string;
  readonly taskTitle: string;
  readonly fireAt: string;
  readonly channel: TaskReminderChannel;
  readonly firedAt: string;
}

export interface ClaimDueRemindersResponse {
  readonly reminders: readonly ClaimedDueReminder[];
}

export interface ClaimDueRemindersInput {
  readonly asOfIso?: string | undefined;
  readonly catchupSinceIso?: string | undefined;
}

export type CreateTaskReminderBodyInput = CreateTaskReminderInput;

export interface DeleteTaskReminderQueryInput {
  readonly taskId?: TaskId | undefined;
}

export interface StartFocusSessionBodyInput {
  readonly taskId?: TaskId | undefined;
  readonly mode?: FocusSessionMode | undefined;
  readonly plannedMinutes?: number | null | undefined;
  readonly note?: string | null | undefined;
}

export type CompleteFocusSessionBodyInput = CompleteFocusSessionInput;

export interface AssignTaskInput {
  readonly assigneeId?: string | null | undefined;
  readonly bindingId?: ThreadBindingId | null | undefined;
  readonly expectedVersion?: number | undefined;
}

export interface UnassignTaskBodyInput {
  readonly assignmentId?: TaskAssignmentId | undefined;
  readonly releaseDelegate?: boolean | undefined;
  readonly reason?: TaskAssignmentReleaseReason | undefined;
  readonly expectedVersion?: number | undefined;
}

export interface BatchUpdateTasksResponse {
  readonly updated: readonly TaskRecord[];
  readonly updatedCount: number;
}

export interface DelegateTaskResponse {
  readonly task: TaskRecord;
  readonly binding: AdeThreadBinding;
  readonly assignment: TaskAssignmentRecord;
}

// ---------------------------------------------------------------------------
// Calendar: client query contracts and wire responses
// ---------------------------------------------------------------------------

export type CreateCalendarSubscriptionBodyInput = CreateCalendarSubscriptionInput;
export type UpdateCalendarSubscriptionBodyInput = UpdateCalendarSubscriptionInput;

export interface CalendarEventsListQuery {
  readonly start: string;
  readonly end: string;
  readonly subscriptionId?: CalendarSubId | undefined;
  readonly timezone?: string | undefined;
}

export interface CalendarScheduleOverviewClientQuery {
  readonly start: string;
  readonly end: string;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly includeCompleted?: boolean | undefined;
  readonly timezone?: string | undefined;
  readonly subscriptionId?: CalendarSubId | undefined;
}

export interface CalendarFeedIcsUrlOptions {
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly includeCompleted?: boolean | undefined;
  readonly timezone?: string | undefined;
  readonly token?: string | undefined;
}

export interface SyncCalendarSubscriptionResponse {
  readonly subscription: CalendarSubscription;
  readonly syncedCount: number;
}

export interface CreateCalendarFeedTokenWireResponse {
  readonly tokenId: ApiTokenId;
  readonly rawToken: string;
  readonly expiresAt: string;
}

// ---------------------------------------------------------------------------
// Workflows: client query/body contracts and wire responses
// ---------------------------------------------------------------------------

export interface WorkflowStatesListQuery {
  readonly scopeType?: WorkflowScopeType | undefined;
  readonly scopeId?: string | undefined;
}

export type CreateWorkflowStateBodyInput = CreateWorkflowStateInput;
export type UpdateWorkflowStateBodyInput = UpdateWorkflowStateInput;
export type DeleteWorkflowStateBodyInput = DeleteWorkflowStateInput;

export interface ReorderWorkflowStatesBodyInput {
  readonly stateIds: readonly WorkflowStateId[];
}

export interface DeleteWorkflowStateResponse {
  readonly deleted: boolean;
  readonly id: WorkflowStateId;
  readonly fallbackStateId: WorkflowStateId;
  readonly reassignedCount?: number | undefined;
  readonly migratedTasks?: number | undefined;
}

// ---------------------------------------------------------------------------
// Entity comments: client query/body contracts and wire responses
// ---------------------------------------------------------------------------

export interface EntityCommentsListQuery {
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly color?: CommentColor | undefined;
  readonly status?: CommentStatusFilter | undefined;
  readonly tag?: string | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface ListCommentThreadsQueryInput {
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly status?: CommentStatusFilter | undefined;
}

export type CreateEntityCommentBodyInput = CreateEntityCommentHttpInput;
export type UpdateEntityCommentBodyInput = UpdateEntityCommentInput;

export interface ReplyEntityCommentBodyInput {
  readonly bodyMarkdown: string;
  readonly authorType?: CommentAuthorType | undefined;
  readonly authorName?: string | undefined;
  readonly bindingId?: ThreadBindingId | null | undefined;
  readonly mentionBindingId?: ThreadBindingId | null | undefined;
  readonly bridgeSessionId?: BridgeSessionId | null | undefined;
}

export type DispatchEntityCommentBodyInput = DispatchEntityCommentInput;

export type DispatchEntityCommentResponse =
  | {
      readonly dispatched: true;
      readonly comment: EntityCommentRecord;
      readonly binding: AdeThreadBinding | null;
      readonly wakeEvent: WakeEnvelope;
    }
  | {
      readonly dispatched: false;
      readonly comment: EntityCommentRecord;
      readonly binding: AdeThreadBinding | null;
      readonly wakeEvent: null;
    };

// ---------------------------------------------------------------------------
// Threads & wake: client query/body contracts
// ---------------------------------------------------------------------------

export interface ThreadBindingsListQuery {
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly status?: AdeThreadStatus | undefined;
}

export interface GetThreadBindingQueryInput {
  readonly consumeSteering?: boolean | undefined;
}

export type CreateThreadBindingBodyInput = CreateThreadBindingInput;
export type PatchThreadBindingBodyInput = PatchThreadBindingInput;

export interface RequestHumanDecisionBodyInput {
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly bindingId?: ThreadBindingId | undefined;
  readonly question: string;
  readonly context?: string | undefined;
  readonly options?: readonly string[] | undefined;
  readonly urgency?: HumanDecisionUrgency | undefined;
}

export type ClaimThreadBindingBodyInput = ClaimThreadBindingInput;
export type ApproveThreadBindingBodyInput = ApproveThreadBindingInput;
export type SteerThreadBindingBodyInput = SteerThreadBindingRequestInput;

export type AppendThreadActivityBodyInput = Omit<AgentActivityItem, "id" | "createdAt"> & {
  readonly id?: string | undefined;
  readonly createdAt?: string | undefined;
};

export interface ReleaseThreadBindingBodyInput {
  readonly status?: AdeThreadStatus | undefined;
  readonly lastSummary?: string | null | undefined;
  readonly releasedAt?: string | undefined;
}

export interface CancelThreadBindingInput {
  readonly reason?: string | undefined;
  readonly lastSummary?: string | undefined;
  readonly force?: boolean | undefined;
}

export type HeartbeatBridgeSessionBodyInput = HeartbeatBridgeSessionInput;

export interface BridgeSessionsListQuery {
  readonly status?: BridgeSessionStatus | undefined;
  readonly harnessName?: string | undefined;
  readonly adeKind?: AdeKind | undefined;
  readonly includeOffline?: boolean | undefined;
}

export type PollWakeEventsBodyInput = PollWakeEventsInput;

export interface WaitWakeEventsQueryInput {
  readonly adeKind?: AdeKind | undefined;
  readonly externalThreadId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly bindingId?: ThreadBindingId | undefined;
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly limit?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly markDelivered?: boolean | undefined;
}

export type AckWakeEventBodyInput = AckWakeEventInput;

// ---------------------------------------------------------------------------
// Inbox: client query contract
// ---------------------------------------------------------------------------

export interface InboxFeedClientQuery {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly includeRead?: boolean | undefined;
  readonly kind?: InboxFeedKind | undefined;
}

// ---------------------------------------------------------------------------
// Endpoint descriptor helper (runtime holds only { method, path, statuses })
// ---------------------------------------------------------------------------

const OK = [200] as const;
const CREATED = [201] as const;
const OK_CREATED = [200, 201] as const;

function descriptor<
  Method extends HttpMethod,
  Path extends string,
  Query,
  Body,
  Res,
  Statuses extends readonly number[] = readonly [200],
>(
  method: Method,
  path: Path,
  statuses: Statuses,
): EndpointDescriptor<Method, Path, ExtractPathParams<Path>, Query, Body, Res, Statuses> {
  return defineEndpointDescriptor<Method, Path, ExtractPathParams<Path>, Query, Body, Res, Statuses>({
    method,
    path,
    statuses,
  });
}

// ---------------------------------------------------------------------------
// Tasks endpoints
// ---------------------------------------------------------------------------

export const TASKS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/tasks", ListTasksClientQuery, undefined, PaginatedTaskListResponse>("GET", "/api/v1/tasks", OK);
export const TASKS_STATS_ENDPOINT = descriptor<"GET", "/api/v1/tasks/stats", TaskStatsClientQuery, undefined, TaskStatsResponse>("GET", "/api/v1/tasks/stats", OK);
export const TASKS_CREATE_ENDPOINT = descriptor<"POST", "/api/v1/tasks", NoInput, CreateTaskBodyInput, TaskWireBody, readonly [200, 201]>("POST", "/api/v1/tasks", OK_CREATED);
export const TASKS_BATCH_UPDATE_ENDPOINT = descriptor<"POST", "/api/v1/tasks/batch", NoInput, BatchUpdateTasksBodyInput, BatchUpdateTasksResponse>("POST", "/api/v1/tasks/batch", OK);
export const TASKS_RESCHEDULE_ENDPOINT = descriptor<"POST", "/api/v1/tasks/reschedule", NoInput, RescheduleTaskBodyInput, TaskWireBody>("POST", "/api/v1/tasks/reschedule", OK);
export const TASKS_GET_ENDPOINT = descriptor<"GET", "/api/v1/tasks/:id", NoInput, undefined, TaskWireBody>("GET", "/api/v1/tasks/:id", OK);
export const TASKS_UPDATE_ENDPOINT = descriptor<"PATCH", "/api/v1/tasks/:id", NoInput, UpdateTaskBodyInput, TaskWireBody>("PATCH", "/api/v1/tasks/:id", OK);
export const TASKS_DELETE_ENDPOINT = descriptor<"DELETE", "/api/v1/tasks/:id", DeleteTaskQueryInput, undefined, { readonly deleted: true; readonly hard: boolean; readonly id: TaskId }>("DELETE", "/api/v1/tasks/:id", OK);
export const TASKS_RESTORE_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/restore", NoInput, undefined, TaskWireBody>("POST", "/api/v1/tasks/:id/restore", OK);
export const TASKS_COMPLETE_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/complete", NoInput, CompleteTaskBodyInput, TaskWireBody>("POST", "/api/v1/tasks/:id/complete", OK);
export const TASKS_REORDER_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/reorder", NoInput, ReorderTaskBodyInput, TaskWireBody>("POST", "/api/v1/tasks/:id/reorder", OK);
export const TASKS_DELEGATE_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/delegate", NoInput, DelegateTaskBodyInput, DelegateTaskResponse>("POST", "/api/v1/tasks/:id/delegate", OK);
export const TASKS_RELEASE_DELEGATE_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/release-delegate", NoInput, ReleaseDelegateBodyInput, { readonly task: TaskRecord; readonly binding: AdeThreadBinding | null }>("POST", "/api/v1/tasks/:id/release-delegate", OK);
export const TASKS_CANCEL_DELEGATE_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/cancel-delegate", NoInput, CancelTaskDelegateBodyInput, { readonly task: TaskRecord; readonly binding: AdeThreadBinding | null; readonly cancelState: "canceled" | "cancel_requested" | "released" }>("POST", "/api/v1/tasks/:id/cancel-delegate", OK);
export const TASKS_SUBTASKS_ENDPOINT = descriptor<"GET", "/api/v1/tasks/:id/subtasks", NoInput, undefined, { readonly subtasks: readonly TaskRecord[] }>("GET", "/api/v1/tasks/:id/subtasks", OK);

// ---------------------------------------------------------------------------
// Task tracking endpoints (reminders, focus sessions, assignments)
// ---------------------------------------------------------------------------

export const TASK_REMINDERS_CLAIM_DUE_ENDPOINT = descriptor<"POST", "/api/v1/task-reminders/claim-due", NoInput, ClaimDueRemindersInput, ClaimDueRemindersResponse>("POST", "/api/v1/task-reminders/claim-due", OK);
export const TASK_REMINDERS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/tasks/:id/reminders", NoInput, undefined, { readonly reminders: readonly TaskReminderRecord[] }>("GET", "/api/v1/tasks/:id/reminders", OK);
export const TASK_REMINDERS_CREATE_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/reminders", NoInput, CreateTaskReminderBodyInput, { readonly reminder: TaskReminderRecord }, readonly [201]>("POST", "/api/v1/tasks/:id/reminders", CREATED);
export const TASK_REMINDERS_DELETE_ENDPOINT = descriptor<"DELETE", "/api/v1/task-reminders/:id", DeleteTaskReminderQueryInput, undefined, { readonly deleted: true; readonly id: TaskReminderId }>("DELETE", "/api/v1/task-reminders/:id", OK);
export const TASK_FOCUS_SESSIONS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/tasks/:id/focus-sessions", NoInput, undefined, { readonly sessions: readonly FocusSessionRecord[] }>("GET", "/api/v1/tasks/:id/focus-sessions", OK);
export const TASK_FOCUS_SESSIONS_START_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/focus-sessions", NoInput, StartFocusSessionBodyInput, { readonly session: FocusSessionRecord }, readonly [201]>("POST", "/api/v1/tasks/:id/focus-sessions", CREATED);
export const FOCUS_SESSIONS_STOP_ENDPOINT = descriptor<"POST", "/api/v1/focus-sessions/:id/stop", NoInput, CompleteFocusSessionBodyInput, { readonly session: FocusSessionRecord }>("POST", "/api/v1/focus-sessions/:id/stop", OK);
export const TASK_ASSIGNMENTS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/tasks/:id/assignments", NoInput, undefined, { readonly assignments: readonly TaskAssignmentRecord[] }>("GET", "/api/v1/tasks/:id/assignments", OK);
export const TASK_ASSIGNMENTS_ASSIGN_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/assignments", NoInput, AssignTaskInput, { readonly task: TaskRecord; readonly binding?: AdeThreadBinding | undefined; readonly assignment?: TaskAssignmentRecord | undefined }>("POST", "/api/v1/tasks/:id/assignments", OK);
export const TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT = descriptor<"POST", "/api/v1/tasks/:id/unassign", NoInput, UnassignTaskBodyInput, { readonly task: TaskRecord; readonly released: true }>("POST", "/api/v1/tasks/:id/unassign", OK);

// ---------------------------------------------------------------------------
// Calendar endpoints
// ---------------------------------------------------------------------------

export const CALENDAR_SUBSCRIPTIONS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/calendar-subscriptions", NoInput, undefined, { readonly subscriptions: readonly CalendarSubscription[] }>("GET", "/api/v1/calendar-subscriptions", OK);
export const CALENDAR_SUBSCRIPTIONS_CREATE_ENDPOINT = descriptor<"POST", "/api/v1/calendar-subscriptions", NoInput, CreateCalendarSubscriptionBodyInput, SyncCalendarSubscriptionResponse, readonly [201]>("POST", "/api/v1/calendar-subscriptions", CREATED);
export const CALENDAR_SUBSCRIPTIONS_UPDATE_ENDPOINT = descriptor<"PATCH", "/api/v1/calendar-subscriptions/:subscriptionId", NoInput, UpdateCalendarSubscriptionBodyInput, { readonly subscription: CalendarSubscription }>("PATCH", "/api/v1/calendar-subscriptions/:subscriptionId", OK);
export const CALENDAR_SUBSCRIPTIONS_DELETE_ENDPOINT = descriptor<"DELETE", "/api/v1/calendar-subscriptions/:subscriptionId", NoInput, undefined, { readonly deleted: true; readonly subscriptionId: string }>("DELETE", "/api/v1/calendar-subscriptions/:subscriptionId", OK);
export const CALENDAR_SUBSCRIPTIONS_REFRESH_ENDPOINT = descriptor<"POST", "/api/v1/calendar-subscriptions/:subscriptionId/refresh", NoInput, undefined, SyncCalendarSubscriptionResponse>("POST", "/api/v1/calendar-subscriptions/:subscriptionId/refresh", OK);
export const CALENDAR_EVENTS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/calendar-events", CalendarEventsListQuery, undefined, { readonly events: readonly CalendarEventInstance[] }>("GET", "/api/v1/calendar-events", OK);
export const CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT = descriptor<"GET", "/api/v1/calendar/schedule-overview", CalendarScheduleOverviewClientQuery, undefined, CalendarScheduleOverview>("GET", "/api/v1/calendar/schedule-overview", OK);
export const CALENDAR_FEED_ICS_ENDPOINT = descriptor<"GET", "/api/v1/calendar/feed.ics", CalendarFeedIcsUrlOptions, undefined, string>("GET", "/api/v1/calendar/feed.ics", OK);
export const CALENDAR_FEED_TOKEN_CREATE_ENDPOINT = descriptor<"POST", "/api/v1/calendar/feed-token", NoInput, undefined, CreateCalendarFeedTokenWireResponse, readonly [201]>("POST", "/api/v1/calendar/feed-token", CREATED);

// ---------------------------------------------------------------------------
// Workflow state endpoints
// ---------------------------------------------------------------------------

export const WORKFLOW_STATES_LIST_ENDPOINT = descriptor<"GET", "/api/v1/workflow-states", WorkflowStatesListQuery, undefined, { readonly states: readonly WorkflowStateRecord[] }>("GET", "/api/v1/workflow-states", OK);
export const WORKFLOW_STATES_CREATE_ENDPOINT = descriptor<"POST", "/api/v1/workflow-states", NoInput, CreateWorkflowStateBodyInput, StateWireBody, readonly [201]>("POST", "/api/v1/workflow-states", CREATED);
export const WORKFLOW_STATES_REORDER_ENDPOINT = descriptor<"POST", "/api/v1/workflow-states/reorder", NoInput, ReorderWorkflowStatesBodyInput, { readonly states: readonly WorkflowStateRecord[] }>("POST", "/api/v1/workflow-states/reorder", OK);
export const WORKFLOW_STATES_GET_ENDPOINT = descriptor<"GET", "/api/v1/workflow-states/:id", NoInput, undefined, StateWireBody>("GET", "/api/v1/workflow-states/:id", OK);
export const WORKFLOW_STATES_UPDATE_ENDPOINT = descriptor<"PATCH", "/api/v1/workflow-states/:id", NoInput, UpdateWorkflowStateBodyInput, StateWireBody>("PATCH", "/api/v1/workflow-states/:id", OK);
export const WORKFLOW_STATES_DELETE_ENDPOINT = descriptor<"DELETE", "/api/v1/workflow-states/:id", NoInput, DeleteWorkflowStateBodyInput, DeleteWorkflowStateResponse>("DELETE", "/api/v1/workflow-states/:id", OK);

// ---------------------------------------------------------------------------
// Entity comment endpoints
// ---------------------------------------------------------------------------

export const ENTITY_COMMENTS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/comments", EntityCommentsListQuery, undefined, PaginatedEntityCommentsResponse>("GET", "/api/v1/comments", OK);
export const ENTITY_COMMENT_THREADS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/comments/threads", ListCommentThreadsQueryInput, undefined, { readonly threads: readonly EntityCommentThread[] }>("GET", "/api/v1/comments/threads", OK);
export const ENTITY_COMMENTS_GET_ENDPOINT = descriptor<"GET", "/api/v1/comments/:id", NoInput, undefined, CommentWireBody>("GET", "/api/v1/comments/:id", OK);
export const ENTITY_COMMENTS_CREATE_ENDPOINT = descriptor<"POST", "/api/v1/comments", NoInput, CreateEntityCommentBodyInput, CommentWireBody, readonly [200, 201]>("POST", "/api/v1/comments", OK_CREATED);
export const ENTITY_COMMENTS_UPDATE_ENDPOINT = descriptor<"PATCH", "/api/v1/comments/:id", NoInput, UpdateEntityCommentBodyInput, CommentWireBody>("PATCH", "/api/v1/comments/:id", OK);
export const ENTITY_COMMENTS_DELETE_ENDPOINT = descriptor<"DELETE", "/api/v1/comments/:id", NoInput, undefined, { readonly deleted: true; readonly id: EntityCommentId }>("DELETE", "/api/v1/comments/:id", OK);
export const ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT = descriptor<"POST", "/api/v1/comments/:id/replies", NoInput, ReplyEntityCommentBodyInput, CommentWireBody, readonly [200, 201]>("POST", "/api/v1/comments/:id/replies", OK_CREATED);
export const ENTITY_COMMENT_DISPATCH_ENDPOINT = descriptor<"POST", "/api/v1/comments/:id/dispatch", NoInput, DispatchEntityCommentBodyInput, DispatchEntityCommentResponse>("POST", "/api/v1/comments/:id/dispatch", OK);

// ---------------------------------------------------------------------------
// Thread binding & wake endpoints
// ---------------------------------------------------------------------------

export const THREAD_BINDINGS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/thread-bindings", ThreadBindingsListQuery, undefined, { readonly bindings: readonly AdeThreadBinding[] }>("GET", "/api/v1/thread-bindings", OK);
export const THREAD_BINDINGS_GET_ENDPOINT = descriptor<"GET", "/api/v1/thread-bindings/:id", GetThreadBindingQueryInput, undefined, BindingWireBody>("GET", "/api/v1/thread-bindings/:id", OK);
export const THREAD_BINDINGS_CREATE_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings", NoInput, CreateThreadBindingBodyInput, BindingWireBody, readonly [201]>("POST", "/api/v1/thread-bindings", CREATED);
export const THREAD_BINDINGS_UPDATE_ENDPOINT = descriptor<"PATCH", "/api/v1/thread-bindings/:id", NoInput, PatchThreadBindingBodyInput, BindingWireBody>("PATCH", "/api/v1/thread-bindings/:id", OK);
export const THREAD_BINDINGS_DELETE_ENDPOINT = descriptor<"DELETE", "/api/v1/thread-bindings/:id", NoInput, undefined, { readonly deleted: true; readonly id: ThreadBindingId }>("DELETE", "/api/v1/thread-bindings/:id", OK);
export const THREAD_BINDINGS_REQUEST_DECISION_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/request-decision", NoInput, RequestHumanDecisionBodyInput, { readonly binding: AdeThreadBinding; readonly questionId: string }, readonly [201]>("POST", "/api/v1/thread-bindings/request-decision", CREATED);
export const THREAD_BINDINGS_CLAIM_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/claim", NoInput, ClaimThreadBindingBodyInput, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/claim", OK);
export const THREAD_BINDINGS_APPROVE_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/approve", NoInput, ApproveThreadBindingBodyInput, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/approve", OK);
export const THREAD_BINDINGS_STEER_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/steer", NoInput, SteerThreadBindingBodyInput, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/steer", OK);
export const THREAD_BINDINGS_ACTIVITIES_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/activities", NoInput, AppendThreadActivityBodyInput, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/activities", OK);
export const THREAD_BINDINGS_RELEASE_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/release", NoInput, ReleaseThreadBindingBodyInput, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/release", OK);
export const THREAD_BINDINGS_CANCEL_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/cancel", NoInput, CancelThreadBindingInput, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/cancel", OK);
export const THREAD_BINDINGS_RETRY_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/retry", NoInput, undefined, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/retry", OK);
export const THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/undo-approval", NoInput, undefined, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/undo-approval", OK);
export const THREAD_BINDINGS_COMPLETE_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/complete", NoInput, undefined, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/complete", OK);
export const THREAD_BINDINGS_ARCHIVE_ENDPOINT = descriptor<"POST", "/api/v1/thread-bindings/:id/archive", NoInput, undefined, BindingWireBody>("POST", "/api/v1/thread-bindings/:id/archive", OK);
export const WAKE_SESSIONS_HEARTBEAT_ENDPOINT = descriptor<"POST", "/api/v1/wake/sessions/heartbeat", NoInput, HeartbeatBridgeSessionBodyInput, { readonly session: BridgeSessionRecord }, readonly [200, 201]>("POST", "/api/v1/wake/sessions/heartbeat", OK_CREATED);
export const WAKE_SESSIONS_LIST_ENDPOINT = descriptor<"GET", "/api/v1/wake/sessions", BridgeSessionsListQuery, undefined, { readonly sessions: readonly BridgeSessionRecord[] }>("GET", "/api/v1/wake/sessions", OK);
export const WAKE_POLL_ENDPOINT = descriptor<"POST", "/api/v1/wake/poll", NoInput, PollWakeEventsBodyInput, { readonly wakes: readonly WakeEnvelope[] }>("POST", "/api/v1/wake/poll", OK);
export const WAKE_WAIT_ENDPOINT = descriptor<"GET", "/api/v1/wake/wait", WaitWakeEventsQueryInput, undefined, { readonly wakes: readonly WakeEnvelope[] }>("GET", "/api/v1/wake/wait", OK);
export const WAKE_ACK_ENDPOINT = descriptor<"POST", "/api/v1/wake/:id/ack", NoInput, AckWakeEventBodyInput, { readonly wake: WakeEnvelope }>("POST", "/api/v1/wake/:id/ack", OK);

// ---------------------------------------------------------------------------
// Inbox endpoint
// ---------------------------------------------------------------------------

export const INBOX_FEED_ENDPOINT = descriptor<"GET", "/api/v1/inbox/feed", InboxFeedClientQuery, undefined, InboxFeedResponse>("GET", "/api/v1/inbox/feed", OK);

// ---------------------------------------------------------------------------
// Route contract manifest (exhaustive over the 7 Slice B route modules)
// ---------------------------------------------------------------------------

export const WORK_COLLAB_ROUTE_CONTRACT_MANIFEST: readonly RouteContractManifestEntry[] = [
  manifestEntry(TASKS_LIST_ENDPOINT),
  manifestEntry(TASKS_STATS_ENDPOINT),
  manifestEntry(TASKS_CREATE_ENDPOINT),
  manifestEntry(TASKS_BATCH_UPDATE_ENDPOINT),
  manifestEntry(TASKS_RESCHEDULE_ENDPOINT),
  manifestEntry(TASKS_GET_ENDPOINT),
  manifestEntry(TASKS_UPDATE_ENDPOINT),
  manifestEntry(TASKS_DELETE_ENDPOINT),
  manifestEntry(TASKS_RESTORE_ENDPOINT),
  manifestEntry(TASKS_COMPLETE_ENDPOINT),
  manifestEntry(TASKS_REORDER_ENDPOINT),
  manifestEntry(TASKS_DELEGATE_ENDPOINT),
  manifestEntry(TASKS_RELEASE_DELEGATE_ENDPOINT),
  manifestEntry(TASKS_CANCEL_DELEGATE_ENDPOINT),
  manifestEntry(TASKS_SUBTASKS_ENDPOINT),
  manifestEntry(TASK_REMINDERS_CLAIM_DUE_ENDPOINT),
  manifestEntry(TASK_REMINDERS_LIST_ENDPOINT),
  manifestEntry(TASK_REMINDERS_CREATE_ENDPOINT),
  manifestEntry(TASK_REMINDERS_DELETE_ENDPOINT),
  manifestEntry(TASK_FOCUS_SESSIONS_LIST_ENDPOINT),
  manifestEntry(TASK_FOCUS_SESSIONS_START_ENDPOINT),
  manifestEntry(FOCUS_SESSIONS_STOP_ENDPOINT),
  manifestEntry(TASK_ASSIGNMENTS_LIST_ENDPOINT),
  manifestEntry(TASK_ASSIGNMENTS_ASSIGN_ENDPOINT),
  manifestEntry(TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT),
  manifestEntry(CALENDAR_SUBSCRIPTIONS_LIST_ENDPOINT),
  manifestEntry(CALENDAR_SUBSCRIPTIONS_CREATE_ENDPOINT),
  manifestEntry(CALENDAR_SUBSCRIPTIONS_UPDATE_ENDPOINT),
  manifestEntry(CALENDAR_SUBSCRIPTIONS_DELETE_ENDPOINT),
  manifestEntry(CALENDAR_SUBSCRIPTIONS_REFRESH_ENDPOINT),
  manifestEntry(CALENDAR_EVENTS_LIST_ENDPOINT),
  manifestEntry(CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT),
  manifestEntry(CALENDAR_FEED_TOKEN_CREATE_ENDPOINT),
  manifestEntry(WORKFLOW_STATES_LIST_ENDPOINT),
  manifestEntry(WORKFLOW_STATES_CREATE_ENDPOINT),
  manifestEntry(WORKFLOW_STATES_REORDER_ENDPOINT),
  manifestEntry(WORKFLOW_STATES_GET_ENDPOINT),
  manifestEntry(WORKFLOW_STATES_UPDATE_ENDPOINT),
  manifestEntry(WORKFLOW_STATES_DELETE_ENDPOINT),
  manifestEntry(ENTITY_COMMENTS_LIST_ENDPOINT),
  manifestEntry(ENTITY_COMMENT_THREADS_LIST_ENDPOINT),
  manifestEntry(ENTITY_COMMENTS_GET_ENDPOINT),
  manifestEntry(ENTITY_COMMENTS_CREATE_ENDPOINT),
  manifestEntry(ENTITY_COMMENTS_UPDATE_ENDPOINT),
  manifestEntry(ENTITY_COMMENTS_DELETE_ENDPOINT),
  manifestEntry(ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT),
  manifestEntry(ENTITY_COMMENT_DISPATCH_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_LIST_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_GET_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_CREATE_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_UPDATE_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_DELETE_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_REQUEST_DECISION_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_CLAIM_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_APPROVE_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_STEER_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_ACTIVITIES_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_RELEASE_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_CANCEL_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_RETRY_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_COMPLETE_ENDPOINT),
  manifestEntry(THREAD_BINDINGS_ARCHIVE_ENDPOINT),
  manifestEntry(WAKE_SESSIONS_HEARTBEAT_ENDPOINT),
  manifestEntry(WAKE_SESSIONS_LIST_ENDPOINT),
  manifestEntry(WAKE_POLL_ENDPOINT),
  manifestEntry(WAKE_WAIT_ENDPOINT),
  manifestEntry(WAKE_ACK_ENDPOINT),
  manifestEntry(INBOX_FEED_ENDPOINT),
  manifestEntry(
    CALENDAR_FEED_ICS_ENDPOINT,
    "stream_with_json_input",
    "Streams text/calendar iCalendar feed while validating query parameters via contract schema",
  ),
];
