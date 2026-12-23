import { z } from "zod";
import {
  ID_PREFIXES,
  projectIdSchema,
  taskIdSchema,
  threadBindingIdSchema,
  workflowStateIdSchema,
} from "../../ids.ts";
import {
  TASK_PRIORITIES,
  adeKindSchema,
  dailyDateSchema,
  taskPrioritySchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

const TASK_PRIORITIES_LABEL = TASK_PRIORITIES.values.map((p) => `'${p}'`).join("|");

const taskSharedMutationFields = {
  projectId: projectIdSchema.nullable().optional(),
  statusId: workflowStateIdSchema.optional(),
  parentTaskId: taskIdSchema.nullable().optional(),
  priority: taskPrioritySchema.optional(),
  dueDate: dailyDateSchema.nullable().optional(),
  scheduledDate: dailyDateSchema.nullable().optional(),
  assigneeId: z.string().trim().min(1).max(128).nullable().optional(),
  descriptionMarkdown: z.string().max(200_000).optional(),
  tags: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
};

/**
 * Strict handler-boundary schema for `manage_task` enforcing action-specific required fields
 * while keeping the exported MCP tool `inputSchema` flat for broad host JSON-Schema compatibility.
 */
export const manageTaskStrictSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("get"),
    taskId: taskIdSchema,
  }),
  z.object({
    action: z.literal("create"),
    spaceId: mcpSpaceRefSchema,
    title: z.string().trim().min(1).max(1000),
    ...taskSharedMutationFields,
  }),
  z.object({
    action: z.literal("update"),
    taskId: taskIdSchema,
    spaceId: mcpSpaceRefSchema.optional(),
    title: z.string().trim().min(1).max(1000).optional(),
    ...taskSharedMutationFields,
  }),
  z.object({
    action: z.literal("delete"),
    taskId: taskIdSchema,
  }),
  z.object({
    action: z.literal("complete"),
    taskId: taskIdSchema,
  }),
  z.object({
    action: z.literal("reorder"),
    taskId: taskIdSchema,
    parentTaskId: taskIdSchema.nullable().optional(),
  }),
]);
export type ManageTaskStrictInput = z.infer<typeof manageTaskStrictSchema>;

export const TASKS_MCP_TOOL_DEFINITIONS = {
  manage_task: defineToolDefinition({
    mcpName: "manage_task",
    title: "Manage Task",
    toolset: MCP_TOOLSETS.byKey.Tasks,
    description:
      "Get, create, update, complete, reorder, or delete a first-class Task (`tsk_*`) with Space, Project, status, schedule, and assignee fields.",
    whenToUse:
      "Create or mutate structured tasks (`get`, `create`, `update`, `delete`, `complete`, `reorder`).",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["task"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    strictInputSchema: manageTaskStrictSchema,
    inputShape: {
      action: z
        .enum(["get", "create", "update", "delete", "complete", "reorder"])
        .describe("'get', 'create', 'update', 'delete', 'complete', or 'reorder'."),
      taskId: taskIdSchema
        .optional()
        .describe(`Task ID (${ID_PREFIXES.task}_*); required for get/update/delete/complete/reorder.`),
      spaceId: mcpSpaceRefSchema.optional(),
      projectId: projectIdSchema
        .nullable()
        .optional()
        .describe(`Project ID (${ID_PREFIXES.project}_*) or null.`),
      statusId: workflowStateIdSchema
        .optional()
        .describe(`WorkflowState ID (${ID_PREFIXES.workflowState}_*).`),
      parentTaskId: taskIdSchema
        .nullable()
        .optional()
        .describe(`Parent task ID (${ID_PREFIXES.task}_*) or null.`),
      title: z.string().trim().min(1).max(1000).optional().describe("Task title (required on create)."),
      priority: taskPrioritySchema.optional().describe(`Priority: ${TASK_PRIORITIES_LABEL}.`),
      dueDate: dailyDateSchema.nullable().optional().describe("Deadline date (YYYY-MM-DD) or null."),
      scheduledDate: dailyDateSchema
        .nullable()
        .optional()
        .describe("Scheduled date (YYYY-MM-DD) or null for Anytime."),
      assigneeId: z
        .string()
        .trim()
        .min(1)
        .max(128)
        .nullable()
        .optional()
        .describe(`Human assignee user ID (${ID_PREFIXES.user}_*) or null.`),
      descriptionMarkdown: z.string().max(200_000).optional().describe("Canonical Markdown description."),
      tags: z.array(z.string().trim().min(1).max(120)).max(100).optional().describe("Task tags (no '#')."),
    },
    refineInput: (schema) =>
      schema.superRefine((val, ctx) => {
        if (val.action === "create") {
          if (!val.spaceId) {
            ctx.addIssue({
              code: "custom",
              path: ["spaceId"],
              message: "spaceId is required when action is 'create'",
            });
          }
          if (!val.title) {
            ctx.addIssue({
              code: "custom",
              path: ["title"],
              message: "title is required when action is 'create'",
            });
          }
        } else if (!val.taskId) {
          ctx.addIssue({
            code: "custom",
            path: ["taskId"],
            message: `taskId is required when action is '${val.action}'`,
          });
        }
      }),
    outputShape: {
      action: z.enum(["get", "create", "update", "delete", "complete", "reorder"]),
      task: mcpGenericRecordSchema.optional(),
      deleted: z.boolean().optional(),
      spawnedNextTask: mcpGenericRecordSchema.optional(),
    },
  }),

  delegate_task: defineToolDefinition({
    mcpName: "delegate_task",
    title: "Delegate Task to ADE Agent",
    toolset: MCP_TOOLSETS.byKey.Tasks,
    description:
      "Delegate a first-class Task (`tsk_*`) to an ADE thread binding (`bnd_*`), recording assignment handoff and lease.",
    whenToUse:
      "Assign an AI agent session to execute a task while keeping human `assigneeId` accountability separate.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["task", "thread_binding"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: false,
    openWorldHint: false,
    inputShape: {
      taskId: taskIdSchema.describe(`Task ID (${ID_PREFIXES.task}_*) to delegate.`),
      bindingId: threadBindingIdSchema
        .optional()
        .describe(`Existing ADE thread binding ID (${ID_PREFIXES.threadBinding}_*); omit to create a new delegation binding.`),
      adeKind: adeKindSchema.optional().describe("Target ADE host slug (e.g. 'claude-code', 'codex', 'any')."),
      externalThreadId: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .optional()
        .describe("External host session ID if binding an active thread."),
      externalWorkspaceId: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .nullable()
        .optional()
        .describe("Optional external host workspace path/ID."),
      title: z.string().trim().min(1).max(300).optional().describe("Optional binding title override."),
      note: z
        .string()
        .trim()
        .min(1)
        .max(20_000)
        .optional()
        .describe("Optional delegation prompt or handoff note for the agent."),
      leaseDurationSec: z
        .number()
        .int()
        .min(30)
        .max(86_400)
        .optional()
        .describe("Delegation lease duration in seconds (30–86400)."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock task version."),
    },
    outputShape: {
      task: mcpGenericRecordSchema,
      binding: mcpGenericRecordSchema,
      assignment: mcpGenericRecordSchema.optional(),
    },
  }),

  cancel_task: defineToolDefinition({
    mcpName: "cancel_task",
    title: "Cancel Task or Stop Delegation",
    toolset: MCP_TOOLSETS.byKey.Tasks,
    description:
      "Gracefully stop an active task delegation (respecting harness cancel timeout) or cancel the task and revert status.",
    whenToUse: "Interrupt a delegated ADE run or mark a task canceled cleanly.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["task"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      taskId: taskIdSchema.describe(`Task ID (${ID_PREFIXES.task}_*) to cancel or stop delegation.`),
      reason: z.string().trim().min(1).max(500).optional().describe("Reason for cancel/stop."),
      force: z
        .boolean()
        .default(false)
        .describe("Force immediate release without waiting for harness ack timeout (default false)."),
      revertToPriorStatus: z
        .boolean()
        .default(true)
        .describe("Revert task status to cancelRevertStatusId on delegation release (default true)."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock task version."),
    },
    outputShape: {
      task: mcpGenericRecordSchema,
      binding: mcpGenericRecordSchema.nullable().optional(),
      cancelState: z.enum(["canceled", "cancel_requested", "released"]).optional(),
    },
  }),
} as const;
