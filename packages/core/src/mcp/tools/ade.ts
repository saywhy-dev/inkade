import { z } from "zod";
import {
  ID_PREFIXES,
  documentIdSchema,
  outlineNodeIdSchema,
  threadBindingIdSchema,
} from "../../ids.ts";
import {
  HUMAN_DECISION_URGENCIES,
  adeKindSchema,
  adeThreadStatusSchema,
  agentPendingApprovalSchema,
  agentSteeringNoteSchema,
  agentStepItemSchema,
  humanDecisionUrgencySchema,
  selectionAnchorSchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema } from "../schemas.ts";
import { defineToolDefinition } from "../tool-builder.ts";
import { mcpResponseFormatSchema } from "../toolsets.ts";

const URGENCY_LABEL = HUMAN_DECISION_URGENCIES.map((u) => `'${u}'`).join("|");

const threadBindingActionSharedFields = {
  adeKind: adeKindSchema.optional(),
  externalWorkspaceId: z.string().min(1).nullable().optional(),
  deepLink: z.string().min(1).nullable().optional(),
  status: adeThreadStatusSchema.optional(),
  lastSummary: z.string().nullable().optional(),
  unreadResult: z.boolean().optional(),
  parentBindingId: threadBindingIdSchema.nullable().optional(),
  progressSteps: z.array(agentStepItemSchema).max(100).optional(),
  pendingApproval: agentPendingApprovalSchema.nullable().optional(),
  steeringQueue: z.array(agentSteeringNoteSchema).max(100).optional(),
};

/**
 * Strict handler-boundary schema for `manage_thread_binding` enforcing action-specific required fields
 * while keeping the exported MCP tool `inputSchema` as a flat object for host compatibility.
 */
export const manageThreadBindingStrictSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("bind"),
    documentId: documentIdSchema,
    externalThreadId: z.string().min(1),
    title: z.string().trim().min(1).max(300),
    nodeId: outlineNodeIdSchema.nullable().optional(),
    selectionAnchor: selectionAnchorSchema.nullable().optional(),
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
]);
export type ManageThreadBindingStrictInput = z.infer<typeof manageThreadBindingStrictSchema>;

export const ADE_MCP_TOOL_DEFINITIONS = {
  list_bound_threads: defineToolDefinition({
    mcpName: "list_bound_threads",
    title: "List Bound Threads",
    toolset: "ade",
    description: "List ADE thread bindings visible under TokenScope.",
    whenToUse: "Inspect queued, running, or waiting-input tasks dispatched from Inkade.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.optional().describe(`Filter by doc ID (${ID_PREFIXES.document}_*).`),
      nodeId: outlineNodeIdSchema.optional().describe(`Filter by node ID (${ID_PREFIXES.outlineNode}_*).`),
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
    toolset: "ade",
    description: "Read a bound thread's approval state and steering notes, optionally marking steering delivered.",
    whenToUse: "Poll human decisions or steering queue for an active binding.",
    requiredPermission: "read",
    actionCategory: "read",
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
    title: "Bind, Claim, or Update Thread",
    toolset: "ade",
    description:
      "Bind a session (`action:'bind'`), claim a queued binding (`action:'claim'`), or sync progress (`action:'update'`).",
    whenToUse: "Manage ADE thread binding lifecycle, steps, summary, and approvals.",
    requiredPermission: "append",
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      action: z.enum(["bind", "claim", "update"]).describe("'bind', 'claim', or 'update'."),
      bindingId: threadBindingIdSchema
        .optional()
        .describe(`Binding ID (${ID_PREFIXES.threadBinding}_*); required for claim/update.`),
      documentId: documentIdSchema
        .optional()
        .describe(`Doc ID (${ID_PREFIXES.document}_*); required for bind.`),
      nodeId: outlineNodeIdSchema
        .nullable()
        .optional()
        .describe(`Anchor node ID (${ID_PREFIXES.outlineNode}_*) on bind.`),
      selectionAnchor: selectionAnchorSchema.nullable().optional().describe("Selection anchor on bind."),
      adeKind: adeKindSchema.optional().describe("Host slug (e.g. 'claude-code', 'codex', 'any')."),
      externalWorkspaceId: z.string().min(1).nullable().optional().describe("Host workspace ID."),
      externalThreadId: z.string().min(1).optional().describe("External session ID; required for bind/claim."),
      deepLink: z.string().min(1).nullable().optional().describe("Deep link URL."),
      title: z.string().trim().min(1).max(300).optional().describe("Thread title; required for bind."),
      status: adeThreadStatusSchema.optional().describe("Thread status."),
      lastSummary: z.string().nullable().optional().describe("Latest progress/result summary."),
      unreadResult: z.boolean().optional().describe("Mark result unread for human."),
      parentBindingId: threadBindingIdSchema
        .nullable()
        .optional()
        .describe(`Parent binding ID (${ID_PREFIXES.threadBinding}_*).`),
      progressSteps: z.array(agentStepItemSchema).max(100).optional().describe("Progress steps list."),
      pendingApproval: agentPendingApprovalSchema.nullable().optional().describe("Pending approval or null."),
      steeringQueue: z.array(agentSteeringNoteSchema).max(100).optional().describe("Steering notes."),
    },
    outputShape: {
      binding: mcpGenericRecordSchema,
    },
  }),

  request_human_decision: defineToolDefinition({
    mcpName: "request_human_decision",
    title: "Request Human Decision",
    toolset: "ade",
    description: "Escalate an irreversible blocking ambiguity to the human's Inbox Exceptions queue.",
    whenToUse: "Use sparingly only when blocked; normal edits run quietly with batch rollback.",
    requiredPermission: "append",
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.optional().describe(`Related doc ID (${ID_PREFIXES.document}_*).`),
      bindingId: threadBindingIdSchema
        .optional()
        .describe(`Related binding ID (${ID_PREFIXES.threadBinding}_*).`),
      nodeId: outlineNodeIdSchema.optional().describe(`Related node ID (${ID_PREFIXES.outlineNode}_*).`),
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
      documentId: z.string().nullable().optional(),
    },
  }),

  poll_wake_events: defineToolDefinition({
    mcpName: "poll_wake_events",
    title: "Poll Wake Events",
    toolset: "ade",
    description: "Poll or long-poll pending wake events for the current session, binding, or document.",
    whenToUse: "Fetch steering notes, approvals, or comment wakes without hooks/watch.",
    requiredPermission: "read",
    actionCategory: "read",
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
      documentId: documentIdSchema.optional().describe(`Filter by doc ID (${ID_PREFIXES.document}_*).`),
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
    toolset: "ade",
    description: "Read the human's live reading focus (doc, heading, selection) if shared and in scope.",
    whenToUse: "Check what the human is actively reading right now.",
    requiredPermission: "read",
    actionCategory: "read",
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
