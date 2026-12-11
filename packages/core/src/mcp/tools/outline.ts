import { z } from "zod";
import {
  ID_PREFIXES,
  documentIdSchema,
  highlightIdSchema,
  outlineNodeIdSchema,
  taskTargetIdSchema,
  threadBindingIdSchema,
} from "../../ids.ts";
import { TASK_SCHEDULE_SLOTS } from "../../schedule.ts";
import {
  TASK_PRIORITIES,
  taskBucketSchema,
  taskPrioritySchema,
  taskRecurrenceRuleSchema,
} from "../../task-schemas.ts";
import {
  TASK_SOURCE_ENGINES,
  dailyDateSchema,
  outlineBatchOperationSchema,
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  scheduledStartMinSchema,
  taskSourceEngineSchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition } from "../tool-builder.ts";
import { mcpResponseFormatSchema } from "../toolsets.ts";

const PRIORITY_VALUES_LABEL = TASK_PRIORITIES.filter((p) => p !== "none")
  .map((p) => `'${p}'`)
  .join("|");
const SOURCE_ENGINES_LABEL = TASK_SOURCE_ENGINES.map((e) => `'${e}'`).join(" or ");

export const OUTLINE_MCP_TOOL_DEFINITIONS = {
  get_daily_outline: defineToolDefinition({
    mcpName: "get_daily_outline",
    title: "Get Daily Outline",
    toolset: "outline",
    description:
      "Read the Daily outline and nodes for `YYYY-MM-DD` (defaults to today); never creates a document.",
    whenToUse:
      "Read Daily outline node IDs before appending bullets or mutating tasks. `document` is null when the date has no Daily yet.",
    requiredPermission: "read",
    requiredKinds: ["outline"],
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      date: dailyDateSchema.optional().describe("Date (YYYY-MM-DD); defaults to today."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      document: mcpGenericRecordSchema.nullable(),
      nodes: z.array(mcpGenericRecordSchema),
      created: z.boolean(),
    },
  }),

  append_outline_node: defineToolDefinition({
    mcpName: "append_outline_node",
    title: "Append Outline Node / Reply",
    toolset: "outline",
    description:
      "Append a bullet, task, or child reply (`parentNodeId`) into an outline without overwriting siblings.",
    whenToUse:
      "Add a bullet, checklist item, or reply under `parentNodeId` (allowed on `append` tokens).",
    requiredPermission: "append",
    requiredKinds: ["outline"],
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.describe(`Outline doc ID (${ID_PREFIXES.document}_*).`),
      parentNodeId: outlineNodeIdSchema
        .nullable()
        .default(null)
        .describe(`Parent node ID (${ID_PREFIXES.outlineNode}_*) for reply, or null for root.`),
      afterNodeId: outlineNodeIdSchema
        .nullable()
        .optional()
        .describe(`Insert after sibling ${ID_PREFIXES.outlineNode}_*.`),
      beforeNodeId: outlineNodeIdSchema
        .nullable()
        .optional()
        .describe(`Insert before sibling ${ID_PREFIXES.outlineNode}_*.`),
      contentMarkdown: z
        .string()
        .max(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH)
        .describe("Bullet Markdown text."),
      noteMarkdown: z.string().optional().describe("Multi-line Markdown note."),
      checked: z.boolean().nullable().default(null).describe("null=bullet, false=open task, true=done."),
      collapsed: z.boolean().default(false).describe("Collapse children (default false)."),
      sourceBindingId: threadBindingIdSchema
        .nullable()
        .optional()
        .describe(`Author ADE binding ID (${ID_PREFIXES.threadBinding}_*).`),
      priority: taskPrioritySchema.nullable().optional().describe(`${PRIORITY_VALUES_LABEL}|null.`),
      scheduledDate: dailyDateSchema.nullable().optional().describe("Scheduled YYYY-MM-DD or null."),
      scheduledSlot: z.enum(TASK_SCHEDULE_SLOTS).nullable().optional().describe("Time slot or null."),
      scheduledStartMin: scheduledStartMinSchema
        .nullable()
        .optional()
        .describe("Start minute 0–1439 (540=09:00)."),
      dueDate: dailyDateSchema.nullable().optional().describe("Deadline YYYY-MM-DD."),
      durationMin: z
        .number()
        .int()
        .min(1)
        .max(1440)
        .nullable()
        .optional()
        .describe("Duration minutes (1–1440)."),
      recurrenceRule: taskRecurrenceRuleSchema.nullable().optional().describe("RFC 5545 RRULE string."),
    },
    outputShape: {
      node: mcpGenericRecordSchema,
    },
  }),

  batch_mutate_outline: defineToolDefinition({
    mcpName: "batch_mutate_outline",
    title: "Mutate Outline Nodes",
    toolset: "outline",
    description:
      "Atomically apply 1–500 create (with tempId), update, move, or delete ops on an outline document.",
    whenToUse:
      "Edit, check off, reorganize, or bulk-create outline nodes without breaking thread anchors.",
    requiredPermission: "write",
    requiredKinds: ["outline"],
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.optional().describe(`Target outline doc ID (${ID_PREFIXES.document}_*).`),
      operations: z.array(outlineBatchOperationSchema).min(1).max(500).describe("Atomic ops array (1–500)."),
    },
    outputShape: {
      documentId: z.string().optional(),
      createdIds: z.record(z.string(), z.string()).optional(),
      nodes: z.array(mcpGenericRecordSchema).optional(),
      appliedCount: z.number().optional(),
    },
  }),

  list_tasks: defineToolDefinition({
    mcpName: "list_tasks",
    title: "List Tasks",
    toolset: "outline",
    description: `List paginated tasks across Outline (\`${ID_PREFIXES.outlineNode}_*\`) and Markdown (\`${ID_PREFIXES.documentTask}_*\`) checklists.`,
    whenToUse: "Review open, scheduled, overdue, or completed tasks.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      status: z.enum(["open", "completed", "all"]).default("open").describe("'open' (default), 'completed', or 'all'."),
      sourceEngine: taskSourceEngineSchema.optional().describe(SOURCE_ENGINES_LABEL),
      docId: documentIdSchema
        .optional()
        .describe(`Document ID (${ID_PREFIXES.document}_*) matching task doc or provenance source doc.`),
      spaceId: mcpSpaceRefSchema.optional(),
      tag: z.string().min(1).optional().describe("Parent doc tag (no '#')."),
      priority: taskPrioritySchema.optional().describe(PRIORITY_VALUES_LABEL),
      bucket: taskBucketSchema.optional().describe("Schedule bucket filter."),
      scheduledDate: dailyDateSchema.optional().describe("Scheduled YYYY-MM-DD."),
      dueDate: dailyDateSchema.optional().describe("Deadline YYYY-MM-DD."),
      includeAnytime: z.boolean().default(true).describe("Include Anytime tasks (default true)."),
      limit: z.number().int().min(1).max(200).default(50).describe("Page size (1–200; default 50)."),
      offset: z.number().int().min(0).default(0).describe("Offset (0-based)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      tasks: z.array(mcpGenericRecordSchema),
      total: z.number(),
      hasMore: z.boolean(),
      nextOffset: z.number().nullable(),
    },
  }),

  upsert_task: defineToolDefinition({
    mcpName: "upsert_task",
    title: "Upsert or Reschedule Task",
    toolset: "outline",
    description:
      `Create, edit, check off, or reschedule a task (\`${ID_PREFIXES.outlineNode}_*\` or \`${ID_PREFIXES.documentTask}_*\`); set \`scheduledDate: null\` for Anytime.`,
    whenToUse: "Create or update any workspace task and its schedule/deadline/recurrence.",
    requiredPermission: "write",
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      taskId: taskTargetIdSchema
        .optional()
        .describe(
          `Task ID (${ID_PREFIXES.outlineNode}_* or ${ID_PREFIXES.documentTask}_*) to update; omit to create.`,
        ),
      documentId: documentIdSchema.optional().describe(`Target doc ID (${ID_PREFIXES.document}_*) on create.`),
      spaceId: mcpSpaceRefSchema.optional(),
      sourceDocId: documentIdSchema
        .nullable()
        .optional()
        .describe(`Optional source doc ID (${ID_PREFIXES.document}_*) when spawning a follow-up task from another doc.`),
      sourceHighlightId: highlightIdSchema
        .nullable()
        .optional()
        .describe(`Optional source highlight ID (${ID_PREFIXES.highlight}_*) for provenance.`),
      title: z.string().trim().min(1).max(4000).optional().describe("Task title Markdown (required on create)."),
      noteMarkdown: z.string().max(20000).optional().describe("Markdown notes."),
      checked: z.boolean().optional().describe("Completion state."),
      priority: taskPrioritySchema.nullable().optional().describe(`${PRIORITY_VALUES_LABEL}|null.`),
      scheduledDate: dailyDateSchema.nullable().optional().describe("YYYY-MM-DD or null (Anytime)."),
      scheduledStartMin: scheduledStartMinSchema.nullable().optional().describe("Start minute 0–1439 or null."),
      scheduledSlot: z.enum(TASK_SCHEDULE_SLOTS).nullable().optional().describe("Time slot or null."),
      dueDate: dailyDateSchema.nullable().optional().describe("Deadline YYYY-MM-DD or null."),
      durationMin: z
        .number()
        .int()
        .min(1)
        .max(1440)
        .nullable()
        .optional()
        .describe("Duration minutes (1–1440) or null."),
      recurrenceRule: taskRecurrenceRuleSchema.nullable().optional().describe("RRULE string or null."),
    },
    outputShape: {
      task: mcpGenericRecordSchema.optional(),
      node: mcpGenericRecordSchema.optional(),
      document: mcpGenericRecordSchema.optional(),
      spawnedNextNode: mcpGenericRecordSchema.optional(),
      deletedSpawnedNodeId: z.string().nullable().optional(),
    },
  }),
} as const;
