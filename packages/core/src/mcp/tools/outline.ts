import { z } from "zod";
import {
  ID_PREFIXES,
  documentIdSchema,
  outlineNodeIdSchema,
  threadBindingIdSchema,
} from "../../ids.ts";
import {
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  dailyDateSchema,
  entityRefSchema,
  outlineBatchCreateOpSchema,
  outlineBatchDeleteOpSchema,
  outlineBatchMoveOpSchema,
  outlineBatchUpdateOpSchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS, mcpResponseFormatSchema } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

// MCP calls are immediate server-side writes; a local replica baseline does not apply, so the
// field-baseline envelope is excluded to keep the tool contract compact.
const mcpOutlineBatchOperationSchema = z.discriminatedUnion("op", [
  outlineBatchCreateOpSchema,
  outlineBatchUpdateOpSchema.omit({ baseFields: true, baseUpdatedAt: true, baseDeletedAt: true }),
  outlineBatchMoveOpSchema,
  outlineBatchDeleteOpSchema.omit({ baseFields: true, baseUpdatedAt: true, baseDeletedAt: true }),
]);

export const OUTLINE_MCP_TOOL_DEFINITIONS = {
  get_daily_outline: defineToolDefinition({
    mcpName: "get_daily_outline",
    title: "Get Daily Outline",
    toolset: MCP_TOOLSETS.byKey.Outline,
    description:
      "Read the Daily outline and nodes for `YYYY-MM-DD` (defaults to today); never creates a document.",
    whenToUse:
      "Read Daily outline node IDs before appending bullets or notes. `document` is null when the date has no Daily yet.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    requiredEntityTypes: ["document", "outline_node"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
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
    toolset: MCP_TOOLSETS.byKey.Outline,
    description:
      "Append a bullet, checklist item, embedded entity card, or child reply (`parentNodeId`) into an outline without overwriting siblings.",
    whenToUse:
      "Add a bullet, checklist item, or reply under `parentNodeId` (allowed on `append` tokens). Use `manage_task` for first-class Tasks.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Append,
    requiredEntityTypes: ["outline_node"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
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
      checked: z.boolean().nullable().default(null).describe("null=bullet, false=open checklist, true=done."),
      collapsed: z.boolean().default(false).describe("Collapse children (default false)."),
      sourceBindingId: threadBindingIdSchema
        .nullable()
        .optional()
        .describe(`Author ADE binding ID (${ID_PREFIXES.threadBinding}_*).`),
      embeddedEntity: entityRefSchema
        .nullable()
        .optional()
        .describe("Optional embedded first-class entity reference ({ entityType, entityId })."),
    },
    outputShape: {
      node: mcpGenericRecordSchema,
    },
  }),

  batch_mutate_outline: defineToolDefinition({
    mcpName: "batch_mutate_outline",
    title: "Mutate Outline Nodes",
    toolset: MCP_TOOLSETS.byKey.Outline,
    description:
      "Atomically apply 1–500 create (with tempId), update, move, or delete ops on an outline document.",
    whenToUse:
      "Edit, check off, reorganize, or bulk-create outline nodes without breaking thread anchors.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["outline_node"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.optional().describe(`Target outline doc ID (${ID_PREFIXES.document}_*).`),
      operations: z.array(mcpOutlineBatchOperationSchema).min(1).max(500).describe("Atomic ops array (1–500)."),
    },
    outputShape: {
      documentId: z.string().optional(),
      createdIds: z.record(z.string(), z.string()).optional(),
      nodes: z.array(mcpGenericRecordSchema).optional(),
      appliedCount: z.number().optional(),
    },
  }),
} as const;
