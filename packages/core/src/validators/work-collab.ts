/**
 * Domain Slice B server-only Zod validators (Tasks, Calendar, Collaboration & Workflows).
 *
 * All request/query/param schemas formerly declared inline inside `apps/server/src/routes/v1/`
 * live here so routes bind to the shared contract descriptors without local `.extend`/`.omit`
 * duplicates. Client inputs stay in `@inkade/core/contracts` and never import this module.
 */
import { z } from "zod";
import {
  bridgeSessionIdSchema,
  calendarSubIdSchema,
  taskAssignmentIdSchema,
  taskIdSchema,
  threadBindingIdSchema,
  workflowStateIdSchema,
} from "../ids.ts";
import { openEntityTypeSchema } from "../open-objects/types.ts";
import { calendarIcsFeedQuerySchema, listScheduledTasksQuerySchema } from "../types/calendar.ts";
import { adeThreadStatusSchema, COMMENT_STATUS_FILTERS, isoTimestampSchema } from "../types/common.ts";
import { commentAuthorTypeSchema } from "../types/entity-comment.ts";
import { optionalBooleanQuerySchema } from "../types/route-queries.ts";
import {
  cancelTaskDelegationInputSchema,
  createFocusSessionInputSchema,
  listTasksQuerySchema,
  taskAssignmentReleaseReasonSchema,
  taskOrderKeySchema,
} from "../types/task.ts";
import { agentActivityItemSchema, humanDecisionUrgencySchema } from "../types/thread.ts";
import { httpQueryBooleanSchema } from "./query-coercion.ts";

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export const listTasksRouteQuerySchema = listTasksQuerySchema
  .extend({
    includeCompleted: optionalBooleanQuerySchema,
    includeTrashed: optionalBooleanQuerySchema,
    trashedOnly: optionalBooleanQuerySchema,
  })
  .strict();

export const taskStatsRouteQuerySchema = listTasksRouteQuerySchema
  .omit({ cursor: true, limit: true })
  .strict();

export const completeTaskBodySchema = z.object({
  completed: z.boolean().default(true),
  expectedVersion: z.number().int().positive().optional(),
});

export const reorderTaskBodySchema = z.object({
  orderKey: taskOrderKeySchema,
  parentTaskId: taskIdSchema.nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
});

export const releaseDelegateBodySchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
  expectedVersion: z.number().int().positive().optional(),
});

export const cancelTaskDelegateBodySchema = cancelTaskDelegationInputSchema.extend({
  force: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Task tracking (reminders, focus sessions, assignments)
// ---------------------------------------------------------------------------

export const startFocusSessionBodySchema = createFocusSessionInputSchema
  .omit({ taskId: true })
  .extend({ taskId: taskIdSchema.optional() });

export const claimDueRemindersBodySchema = z
  .object({
    asOfIso: z.string().datetime().optional(),
    catchupSinceIso: z.string().datetime().optional(),
  })
  .default({});

export const assignTaskBodySchema = z.object({
  assigneeId: z.string().trim().min(1).max(128).nullable().optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
});

export const deleteTaskReminderQuerySchema = z.object({
  taskId: taskIdSchema.optional(),
});

export const unassignTaskBodySchema = z.object({
  assignmentId: taskAssignmentIdSchema.optional(),
  releaseDelegate: z.boolean().optional(),
  reason: taskAssignmentReleaseReasonSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
});

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

export const calendarSubParamSchema = z.object({
  subscriptionId: calendarSubIdSchema,
});

export const calendarScheduleOverviewRouteQuerySchema = listScheduledTasksQuerySchema.extend({
  includeCompleted: httpQueryBooleanSchema.optional(),
  subscriptionId: calendarSubIdSchema.optional(),
});

export const calendarIcsFeedRouteQuerySchema = calendarIcsFeedQuerySchema.extend({
  includeCompleted: httpQueryBooleanSchema.optional(),
});

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

export const reorderWorkflowStatesBodySchema = z.object({
  stateIds: z.array(workflowStateIdSchema).min(1).max(200),
});

// ---------------------------------------------------------------------------
// Entity comments
// ---------------------------------------------------------------------------

export const listCommentThreadsRouteQuerySchema = z.object({
  targetType: openEntityTypeSchema,
  targetId: z.string().trim().min(1).max(160),
  status: z.enum(COMMENT_STATUS_FILTERS.values).default(COMMENT_STATUS_FILTERS.byKey.All),
});

export const replyEntityCommentBodySchema = z.object({
  bodyMarkdown: z.string().trim().min(1).max(20_000),
  authorType: commentAuthorTypeSchema.optional(),
  authorName: z.string().trim().min(1).max(120).optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  mentionBindingId: threadBindingIdSchema.nullable().optional(),
  bridgeSessionId: bridgeSessionIdSchema.nullable().optional(),
});

// ---------------------------------------------------------------------------
// Thread bindings
// ---------------------------------------------------------------------------

export const appendThreadActivityBodySchema = agentActivityItemSchema.extend({
  id: agentActivityItemSchema.shape.id.optional(),
  createdAt: agentActivityItemSchema.shape.createdAt.optional(),
});

export const releaseThreadBindingBodySchema = z.object({
  status: adeThreadStatusSchema.optional(),
  lastSummary: z.string().nullable().optional(),
  releasedAt: isoTimestampSchema.optional(),
});

export const cancelThreadBindingBodySchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
  lastSummary: z.string().trim().min(1).max(1000).optional(),
  force: z.boolean().optional(),
});

export const requestHumanDecisionBodySchema = z.object({
  targetType: openEntityTypeSchema.optional(),
  targetId: z.string().trim().min(1).max(160).optional(),
  bindingId: threadBindingIdSchema.optional(),
  question: z.string().trim().min(1).max(1000),
  context: z.string().trim().max(4000).optional(),
  options: z.array(z.string().trim().min(1).max(200)).min(1).max(8).readonly().optional(),
  urgency: humanDecisionUrgencySchema.default("normal"),
});
