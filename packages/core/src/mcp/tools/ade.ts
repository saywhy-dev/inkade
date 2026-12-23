import { z } from "zod";
import { ID_PREFIXES, threadBindingIdSchema } from "../../ids.ts";
import {
  HUMAN_DECISION_URGENCIES,
  adeKindSchema,
  adeThreadStatusSchema,
  agentActivityItemSchema,
  agentActivityKindSchema,
  agentPendingApprovalSchema,
  agentStepItemSchema,
  entityTypeSchema,
  humanDecisionUrgencySchema,
  isoTimestampSchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS, mcpResponseFormatSchema } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

const URGENCY_LABEL = HUMAN_DECISION_URGENCIES.values.map((u) => `'${u}'`).join("|");

const targetEntityIdDescription = (role: string): string =>
  `${role} (${ID_PREFIXES.document}_*, ${ID_PREFIXES.task}_*, ${ID_PREFIXES.project}_*, ${ID_PREFIXES.outlineNode}_*).`;

const threadActivityWireSchema = z.object({
  id: z.string().trim().min(1).max(120),
  kind: agentActivityKindSchema,
  summary: z.string().trim().min(1).max(2000),
  detail: z.string().max(16_000).nullable().optional(),
  createdAt: z.string().trim().min(1).max(64),
  meta: mcpGenericRecordSchema.optional(),
});

const threadBindingActionSharedFields = {
  adeKind: adeKindSchema.optional(),
  externalWorkspaceId: z.string().min(1).nullable().optional(),
  deepLink: z.string().min(1).nullable().optional(),
  status: adeThreadStatusSchema.optional(),
  lastSummary: z.string().nullable().optional(),
  parentBindingId: threadBindingIdSchema.nullable().optional(),
  progressSteps: z.array(agentStepItemSchema).max(100).optional(),
  activities: z.array(agentActivityItemSchema).max(200).optional(),
  pendingApproval: agentPendingApprovalSchema.nullable().optional(),
  cancelRequestedAt: isoTimestampSchema.nullable().optional(),
};

/**
 * Strict handler-boundary schema for `manage_thread_binding` enforcing action-specific required fields
 * while keeping the exported MCP tool `inputSchema` flat for broad host JSON-Schema compatibility.
 */
export const manageThreadBindingStrictSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("bind"),
    targetType: entityTypeSchema,
    targetId: z.string().trim().min(1).max(160),
    externalThreadId: z.string().min(1),
    title: z.string().trim().min(1).max(300),
    anchor: mcpGenericRecordSchema.nullable().optional(),
    ...threadBindingActionSharedFields,
  }),
  z.object({
    action: z.literal("claim"),
    bindingId: threadBindingIdSchema,
    externalThreadId: z.string().min(1),
    ...threadBindingActionSharedFields,
  }),
  z.object({
    action: z.literal("update"),
    bindingId: threadBindingIdSchema,
    title: z.string().trim().min(1).max(300).optional(),
    ...threadBindingActionSharedFields,
  }),
  z.object({
    action: z.literal("cancel"),
    bindingId: threadBindingIdSchema,
    cancelRequestedAt: isoTimestampSchema.nullable().optional(),
    lastSummary: z.string().nullable().optional(),
  }),
]);
export type ManageThreadBindingStrictInput = z.infer<typeof manageThreadBindingStrictSchema>;

export const ADE_MCP_TOOL_DEFINITIONS = {
  list_bound_threads: defineToolDefinition({
    mcpName: "list_bound_threads",
    title: "List Bound Threads",
    toolset: MCP_TOOLSETS.byKey.Ade,
    description: "List ADE thread bindings visible under TokenScope.",
    whenToUse: "Inspect queued, running, waiting-input, or canceled bindings dispatched from Inkade.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      targetType: entityTypeSchema.optional().describe("Filter by target EntityType (e.g. 'task', 'document')."),
      targetId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe(targetEntityIdDescription("Filter by target entity ID")),
      spaceId: mcpSpaceRefSchema.optional(),
      status: adeThreadStatusSchema.optional().describe("Status filter."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      bindings: z.array(mcpGenericRecordSchema),
    },
  }),

  get_thread_binding: defineToolDefinition({
    mcpName: "get_thread_binding",
    title: "Get Thread Binding",
    toolset: MCP_TOOLSETS.byKey.Ade,
    description: "Read a bound thread's approval state and steering notes, optionally marking steering delivered.",
    whenToUse: "Poll human decisions or steering queue for an active binding.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      bindingId: threadBindingIdSchema.describe(`Binding ID (${ID_PREFIXES.threadBinding}_*).`),
      consumeSteering: z.boolean().optional().describe("Mark steering notes delivered."),
    },
    outputShape: {
      binding: mcpGenericRecordSchema,
    },
  }),

  manage_thread_binding: defineToolDefinition({
    mcpName: "manage_thread_binding",
    title: "Bind, Claim, Update, or Cancel Thread",
    toolset: MCP_TOOLSETS.byKey.Ade,
    description:
      "Bind a session (`action:'bind'`), claim a queued binding (`action:'claim'`), sync progress (`action:'update'`), or request/ack cancel (`action:'cancel'`).",
    whenToUse: "Manage entity-agnostic ADE thread binding lifecycle, steps, activities, and approvals.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Append,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    strictInputSchema: manageThreadBindingStrictSchema,
    inputShape: {
      action: z.enum(["bind", "claim", "update", "cancel"]).describe("'bind', 'claim', 'update', or 'cancel'."),
      bindingId: threadBindingIdSchema
        .optional()
        .describe(`Binding ID (${ID_PREFIXES.threadBinding}_*); required for claim/update/cancel.`),
      targetType: entityTypeSchema.optional().describe("Target EntityType (required for bind)."),
      targetId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe(targetEntityIdDescription("Target entity ID; required for bind")),
      anchor: mcpGenericRecordSchema.nullable().optional().describe("Optional selection/node anchor metadata on bind."),
      adeKind: adeKindSchema.optional().describe("Host slug (e.g. 'claude-code', 'codex', 'any')."),
      externalWorkspaceId: z.string().min(1).nullable().optional().describe("Host workspace ID."),
      externalThreadId: z.string().min(1).optional().describe("External session ID; required for bind/claim."),
      deepLink: z.string().min(1).nullable().optional().describe("Deep link URL."),
      title: z.string().trim().min(1).max(300).optional().describe("Thread title; required for bind."),
      status: adeThreadStatusSchema.optional().describe("Thread status."),
      lastSummary: z.string().nullable().optional().describe("Latest progress/result summary."),
      parentBindingId: threadBindingIdSchema
        .nullable()
        .optional()
        .describe(`Parent binding ID (${ID_PREFIXES.threadBinding}_*).`),
      progressSteps: z.array(agentStepItemSchema).max(100).optional().describe("Progress steps list."),
      activities: z.array(threadActivityWireSchema).max(200).optional().describe("Structured session activity stream."),
      pendingApproval: agentPendingApprovalSchema.nullable().optional().describe("Pending approval or null."),
      cancelRequestedAt: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .nullable()
        .optional()
        .describe("Cancel request ISO timestamp or null."),
    },
    outputShape: {
      binding: mcpGenericRecordSchema,
    },
  }),

  request_human_decision: defineToolDefinition({
    mcpName: "request_human_decision",
    title: "Request Human Decision",
    toolset: MCP_TOOLSETS.byKey.Ade,
    description: "Escalate an irreversible blocking ambiguity to the human's Inbox Exceptions queue.",
    whenToUse: "Use sparingly only when blocked; normal edits run quietly with batch rollback.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Append,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    openWorldHint: false,
    inputShape: {
      targetType: entityTypeSchema.optional().describe("Related entity type (e.g. 'task', 'document', 'project')."),
      targetId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe(targetEntityIdDescription("Related entity ID")),
      bindingId: threadBindingIdSchema
        .optional()
        .describe(`Related binding ID (${ID_PREFIXES.threadBinding}_*).`),
      question: z.string().trim().min(1).max(1000).describe("Blocking question."),
      context: z.string().trim().max(4000).optional().describe("Supporting context."),
      options: z
        .array(z.string().trim().min(1).max(200))
        .min(1)
        .max(8)
        .optional()
        .describe("1–8 choice options."),
      urgency: humanDecisionUrgencySchema.default("normal").describe(`${URGENCY_LABEL}.`),
    },
    outputShape: {
      binding: mcpGenericRecordSchema.optional(),
      decision: mcpGenericRecordSchema.optional(),
      targetType: z.string().optional(),
      targetId: z.string().nullable().optional(),
    },
  }),

  poll_wake_events: defineToolDefinition({
    mcpName: "poll_wake_events",
    title: "Poll Wake Events",
    toolset: MCP_TOOLSETS.byKey.Ade,
    description: "Poll or long-poll pending wake events (`inkade.wake.v2`) for the current session, binding, or entity.",
    whenToUse: "Fetch steering notes, approvals, or @agent comment wakes without hooks/watch.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    idempotentHint: false,
    openWorldHint: false,
    inputShape: {
      adeKind: adeKindSchema.optional().describe("Host slug override."),
      externalThreadId: z.string().trim().min(1).max(300).optional().describe("Session ID override."),
      workspacePath: z.string().trim().min(1).max(1000).optional().describe("Workspace path override."),
      bindingId: threadBindingIdSchema
        .optional()
        .describe(`Filter by binding ID (${ID_PREFIXES.threadBinding}_*).`),
      targetType: entityTypeSchema.optional().describe("Filter by target EntityType."),
      targetId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe(targetEntityIdDescription("Filter by target entity ID")),
      limit: z.number().int().min(1).max(50).optional().describe("Max events (1–50)."),
      timeoutMs: z.number().int().min(0).max(30000).optional().describe("Long-poll ms (0–30000)."),
      markDelivered: z.boolean().optional().describe("Mark delivered (default true)."),
    },
    outputShape: {
      wakes: z.array(mcpGenericRecordSchema),
    },
  }),

  get_viewer_context: defineToolDefinition({
    mcpName: "get_viewer_context",
    title: "Get Active Viewer Context",
    toolset: MCP_TOOLSETS.byKey.Ade,
    description: "Read the human's live reading focus (doc, heading, selection) if shared and in scope.",
    whenToUse: "Check what the human is actively reading right now.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {},
    outputShape: {
      visible: z.boolean(),
      reason: z.string().optional(),
      context: mcpGenericRecordSchema.nullable().optional(),
    },
  }),
} as const;
