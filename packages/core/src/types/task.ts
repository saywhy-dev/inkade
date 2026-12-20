import { z } from "zod";
import {
  projectIdSchema,
  projectMilestoneIdSchema,
  spaceIdSchema,
  taskIdSchema,
  threadBindingIdSchema,
  workflowStateIdSchema,
  type FocusSessionId,
  type ProjectId,
  type ProjectMilestoneId,
  type SpaceId,
  type TaskAssignmentId,
  type TaskId,
  type TaskReminderId,
  type ThreadBindingId,
  type UserId,
  type WorkflowStateId,
  type WorkspaceId,
} from "../ids.ts";
import { isValidOrderKey } from "../ordering.ts";
import { isTaskScheduleSpanValid } from "../task-schedule-span.ts";
import { adeKindSchema, dailyDateSchema, isoTimestampSchema } from "./common.ts";
import type { ContentTrustTier } from "./trust.ts";
import { workflowStateCategorySchema } from "./workflow.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const TASK_PRIORITIES = /*#__PURE__*/ defineLiteralSet(["p1", "p2", "p3", "p4", "none"]);
export type TaskPriority = (typeof TASK_PRIORITIES.values)[number];
export const taskPrioritySchema = z.enum(TASK_PRIORITIES.values);

/** Date bucket filter values accepted by the task center query spec (excludes `completed`). */
export const TASK_FILTER_DATE_BUCKETS = /*#__PURE__*/ defineLiteralSet([
  "today",
  "overdue",
  "anytime",
  "tomorrow",
  "week",
  "upcoming",
]);
export const taskFilterDateBucketSchema = z.enum(TASK_FILTER_DATE_BUCKETS.values);
export type TaskFilterDateBucket = z.infer<typeof taskFilterDateBucketSchema>;

/** Server-side scheduling filter matching Mobile's `scheduledDate === null` semantics. */
export const TASK_SCHEDULED_STATES = /*#__PURE__*/ defineLiteralSet(["all", "scheduled", "unscheduled"]);
export const taskScheduledStateSchema = z.enum(TASK_SCHEDULED_STATES.values);
export type TaskScheduledState = z.infer<typeof taskScheduledStateSchema>;

export const TASK_SCHEDULE_SLOTS = /*#__PURE__*/ defineLiteralSet(["morning", "afternoon", "evening"]);
export type TaskScheduleSlot = (typeof TASK_SCHEDULE_SLOTS.values)[number];
export const taskScheduleSlotSchema = z.enum(TASK_SCHEDULE_SLOTS.values);

export const TASK_RECURRENCE_MODES = /*#__PURE__*/ defineLiteralSet(["schedule", "completion"]);
export type TaskRecurrenceMode = (typeof TASK_RECURRENCE_MODES.values)[number];
export const taskRecurrenceModeSchema = z.enum(TASK_RECURRENCE_MODES.values);

export const TASK_SOURCE_KINDS = /*#__PURE__*/ defineLiteralSet(["native", "markdown_mirror"]);
export type TaskSourceKind = (typeof TASK_SOURCE_KINDS.values)[number];
export const taskSourceKindSchema = z.enum(TASK_SOURCE_KINDS.values);

export const TASK_RECURRENCE_RULES = ["daily", "weekdays", "weekly", "monthly"] as const;
export type TaskRecurrencePreset = (typeof TASK_RECURRENCE_RULES)[number];
export type TaskRecurrenceRule = TaskRecurrencePreset | (string & {});

export const TASK_RRULE_STRING_REGEX =
  /^(?:RRULE:)?FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;[A-Z0-9_]+=[A-Z0-9_,+-]+)*$/i;

export const taskRecurrenceRuleSchema = z
  .union([
    z.enum(TASK_RECURRENCE_RULES),
    z.string().trim().regex(TASK_RRULE_STRING_REGEX, {
      message: "Invalid RFC 5545 recurrence rule string",
    }),
  ])
  .refine((val): val is TaskRecurrenceRule => typeof val === "string");

export const TASK_ASSIGNMENT_RELEASE_REASONS = /*#__PURE__*/ defineLiteralSet([
  "completed",
  "canceled",
  "user_revoked",
  "lease_expired",
  "cancel_timeout",
  "reassigned",
]);
export type TaskAssignmentReleaseReason = (typeof TASK_ASSIGNMENT_RELEASE_REASONS.values)[number];
export const taskAssignmentReleaseReasonSchema = z.enum(TASK_ASSIGNMENT_RELEASE_REASONS.values);

export const FOCUS_SESSION_MODES = /*#__PURE__*/ defineLiteralSet(["pomodoro", "deep_work", "stopwatch"]);
export type FocusSessionMode = (typeof FOCUS_SESSION_MODES.values)[number];
export const focusSessionModeSchema = z.enum(FOCUS_SESSION_MODES.values);

export const TASK_REMINDER_CHANNELS = /*#__PURE__*/ defineLiteralSet(["in_app", "push"]);
export type TaskReminderChannel = (typeof TASK_REMINDER_CHANNELS.values)[number];
export const taskReminderChannelSchema = z.enum(TASK_REMINDER_CHANNELS.values);

export const taskScheduledMinuteSchema = z.number().int().min(0).max(1439);

const taskScheduleSpanMessage: { message: string; path: PropertyKey[] } = {
  message: "scheduledEndDate must be on or after scheduledDate",
  path: ["scheduledEndDate"],
};

export const taskOrderKeySchema = z
  .string()
  .min(2)
  .max(256)
  .refine(isValidOrderKey, { message: "Invalid fractional-indexing orderKey" });

export interface TaskRecord {
  readonly id: TaskId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly projectId: ProjectId | null;
  readonly milestoneId: ProjectMilestoneId | null;
  readonly parentTaskId: TaskId | null;
  readonly treeDepth: number;
  readonly sequenceNumber: number | null;
  readonly taskKey: string | null;
  readonly orderKey: string;
  readonly title: string;
  readonly descriptionMarkdown: string;
  readonly descriptionText: string;
  readonly statusId: WorkflowStateId;
  readonly cancelRevertStatusId: WorkflowStateId | null;
  readonly priority: TaskPriority;
  readonly assigneeId: UserId | null;
  readonly delegatedBindingId: ThreadBindingId | null;
  readonly reporterId: UserId | null;
  readonly estimate: number | null;
  readonly scheduledDate: string | null;
  /** Optional multi-day span end (`YYYY-MM-DD`); `null`/omitted means a single-day task. */
  readonly scheduledEndDate?: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly dueTimeMin: number | null;
  readonly timezone: string;
  readonly recurrenceRule: TaskRecurrenceRule | null;
  readonly recurrenceMode: TaskRecurrenceMode;
  readonly spawnedNextTaskId: TaskId | null;
  readonly sourceKind: TaskSourceKind;
  readonly trustTier: ContentTrustTier;
  readonly properties: Record<string, unknown> | null;
  readonly tags: readonly string[];
  readonly version: number;
  readonly completedAt: string | null;
  readonly canceledAt: string | null;
  readonly trashedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TaskReminderRecord {
  readonly id: TaskReminderId;
  readonly workspaceId: WorkspaceId;
  readonly taskId: TaskId;
  readonly fireAt: string;
  readonly firedAt: string | null;
  readonly channel: TaskReminderChannel;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FocusSessionRecord {
  readonly id: FocusSessionId;
  readonly workspaceId: WorkspaceId;
  readonly taskId: TaskId;
  readonly userId: UserId;
  readonly mode: FocusSessionMode;
  readonly plannedMinutes: number | null;
  readonly actualSeconds: number;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly completed: boolean;
  readonly note: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TaskAssignmentRecord {
  readonly id: TaskAssignmentId;
  readonly workspaceId: WorkspaceId;
  readonly taskId: TaskId;
  readonly bindingId: ThreadBindingId | null;
  readonly assignedAt: string;
  readonly releasedAt: string | null;
  readonly releaseReason: TaskAssignmentReleaseReason | null;
}

export interface PaginatedTaskListResponse {
  readonly tasks: readonly TaskRecord[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor?: string | null | undefined;
}

export const createTaskInputSchema = z.object({
  spaceId: spaceIdSchema,
  projectId: projectIdSchema.nullable().optional(),
  milestoneId: projectMilestoneIdSchema.nullable().optional(),
  parentTaskId: taskIdSchema.nullable().optional(),
  orderKey: taskOrderKeySchema.optional(),
  title: z.string().trim().min(1).max(1000),
  descriptionMarkdown: z.string().max(200_000).default(""),
  statusId: workflowStateIdSchema.optional(),
  priority: taskPrioritySchema.optional(),
  assigneeId: z.string().trim().min(1).max(128).nullable().optional(),
  estimate: z.number().min(0).max(10_000).nullable().optional(),
  scheduledDate: dailyDateSchema.nullable().optional(),
  scheduledEndDate: dailyDateSchema.nullable().optional(),
  scheduledSlot: taskScheduleSlotSchema.nullable().optional(),
  scheduledStartMin: taskScheduledMinuteSchema.nullable().optional(),
  durationMin: z.number().int().min(1).max(1440).nullable().optional(),
  dueDate: dailyDateSchema.nullable().optional(),
  dueTimeMin: taskScheduledMinuteSchema.nullable().optional(),
  timezone: z.string().trim().min(1).max(80).default("UTC"),
  recurrenceRule: taskRecurrenceRuleSchema.nullable().optional(),
  recurrenceMode: taskRecurrenceModeSchema.default("schedule"),
  sourceKind: taskSourceKindSchema.default("native"),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(120)).max(100).default([]),
  parseQuickSyntax: z.boolean().default(true),
  referenceDate: dailyDateSchema.optional(),
}).refine(isTaskScheduleSpanValid, taskScheduleSpanMessage);
export type CreateTaskInput = z.input<typeof createTaskInputSchema>;
export type ParsedCreateTaskInput = z.infer<typeof createTaskInputSchema>;

export const updateTaskInputSchema = z.object({
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.nullable().optional(),
  milestoneId: projectMilestoneIdSchema.nullable().optional(),
  parentTaskId: taskIdSchema.nullable().optional(),
  orderKey: taskOrderKeySchema.optional(),
  title: z.string().trim().min(1).max(1000).optional(),
  descriptionMarkdown: z.string().max(200_000).optional(),
  statusId: workflowStateIdSchema.optional(),
  priority: taskPrioritySchema.optional(),
  assigneeId: z.string().trim().min(1).max(128).nullable().optional(),
  estimate: z.number().min(0).max(10_000).nullable().optional(),
  scheduledDate: dailyDateSchema.nullable().optional(),
  scheduledEndDate: dailyDateSchema.nullable().optional(),
  scheduledSlot: taskScheduleSlotSchema.nullable().optional(),
  scheduledStartMin: taskScheduledMinuteSchema.nullable().optional(),
  durationMin: z.number().int().min(1).max(1440).nullable().optional(),
  dueDate: dailyDateSchema.nullable().optional(),
  dueTimeMin: taskScheduledMinuteSchema.nullable().optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  recurrenceRule: taskRecurrenceRuleSchema.nullable().optional(),
  recurrenceMode: taskRecurrenceModeSchema.optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  completed: z.boolean().optional(),
  canceled: z.boolean().optional(),
  trashed: z.boolean().optional(),
  expectedVersion: z.number().int().positive().optional(),
}).refine(isTaskScheduleSpanValid, taskScheduleSpanMessage);
export type UpdateTaskInput = z.infer<typeof updateTaskInputSchema>;

export const batchUpdateTasksInputSchema = z.object({
  taskIds: z.array(taskIdSchema).min(1).max(200),
  projectId: projectIdSchema.nullable().optional(),
  milestoneId: projectMilestoneIdSchema.nullable().optional(),
  statusId: workflowStateIdSchema.optional(),
  priority: taskPrioritySchema.optional(),
  assigneeId: z.string().trim().min(1).max(128).nullable().optional(),
  scheduledDate: dailyDateSchema.nullable().optional(),
  scheduledSlot: taskScheduleSlotSchema.nullable().optional(),
  scheduledStartMin: taskScheduledMinuteSchema.nullable().optional(),
  durationMin: z.number().int().min(1).max(1440).nullable().optional(),
  dueDate: dailyDateSchema.nullable().optional(),
  dueTimeMin: taskScheduledMinuteSchema.nullable().optional(),
  recurrenceRule: taskRecurrenceRuleSchema.nullable().optional(),
  completed: z.boolean().optional(),
});
export type BatchUpdateTasksInput = z.infer<typeof batchUpdateTasksInputSchema>;

export const rescheduleTaskInputSchema = z.object({
  taskId: taskIdSchema,
  scheduledDate: dailyDateSchema.nullable(),
  scheduledEndDate: dailyDateSchema.nullable().optional(),
  scheduledSlot: taskScheduleSlotSchema.nullable().optional(),
  scheduledStartMin: taskScheduledMinuteSchema.nullable().optional(),
  durationMin: z.number().int().min(1).max(1440).nullable().optional(),
}).refine(isTaskScheduleSpanValid, taskScheduleSpanMessage);
export type RescheduleTaskInput = z.infer<typeof rescheduleTaskInputSchema>;

export const delegateTaskInputSchema = z.object({
  adeKind: adeKindSchema.optional(),
  bindingId: threadBindingIdSchema.optional(),
  externalThreadId: z.string().trim().min(1).max(300).optional(),
  externalWorkspaceId: z.string().trim().min(1).max(300).nullable().optional(),
  title: z.string().trim().min(1).max(300).optional(),
  prompt: z.string().trim().min(1).max(20_000).optional(),
  leaseDurationSec: z.number().int().min(30).max(86_400).optional(),
  expectedVersion: z.number().int().positive().optional(),
});
export type DelegateTaskInput = z.input<typeof delegateTaskInputSchema>;
export type ParsedDelegateTaskInput = z.infer<typeof delegateTaskInputSchema>;

export const cancelTaskDelegationInputSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
  revertToPriorStatus: z.boolean().default(true),
  expectedVersion: z.number().int().positive().optional(),
});
export type CancelTaskDelegationInput = z.input<typeof cancelTaskDelegationInputSchema>;

export const listTasksQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  milestoneId: projectMilestoneIdSchema.optional(),
  parentTaskId: taskIdSchema.optional(),
  statusId: workflowStateIdSchema.optional(),
  statusCategory: workflowStateCategorySchema.optional(),
  priority: taskPrioritySchema.optional(),
  assigneeId: z.string().trim().min(1).max(128).optional(),
  delegatedBindingId: threadBindingIdSchema.optional(),
  tag: z.string().trim().min(1).max(120).optional(),
  scheduledDate: dailyDateSchema.optional(),
  dueDate: dailyDateSchema.optional(),
  includeCompleted: z.coerce.boolean().default(false),
  includeTrashed: z.coerce.boolean().default(false),
  q: z.string().trim().max(300).optional(),
  /** Encoded canonical rules (`encodeFilterRulesToParam`) applied before pagination/counting. */
  filterRules: z.string().trim().max(16_384).optional(),
  dateBucket: taskFilterDateBucketSchema.optional(),
  scheduledState: taskScheduledStateSchema.optional(),
  /** Caller-local calendar date used to evaluate `dateBucket` consistently with the UI. */
  today: dailyDateSchema.optional(),
  cursor: z.string().trim().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();
export type ListTasksQuery = z.input<typeof listTasksQuerySchema>;
export type ParsedListTasksQuery = z.infer<typeof listTasksQuerySchema>;

export const createTaskReminderInputSchema = z.object({
  taskId: taskIdSchema.optional(),
  fireAt: isoTimestampSchema,
  channel: taskReminderChannelSchema.default("in_app"),
});
export type CreateTaskReminderInput = z.input<typeof createTaskReminderInputSchema>;

export const createFocusSessionInputSchema = z.object({
  taskId: taskIdSchema,
  mode: focusSessionModeSchema.default("pomodoro"),
  plannedMinutes: z.number().int().min(1).max(480).nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
});
export type CreateFocusSessionInput = z.input<typeof createFocusSessionInputSchema>;

export const completeFocusSessionInputSchema = z.object({
  actualSeconds: z.number().int().min(0).max(86_400),
  completed: z.boolean().default(true),
  note: z.string().trim().max(2000).nullable().optional(),
});
export type CompleteFocusSessionInput = z.input<typeof completeFocusSessionInputSchema>;
