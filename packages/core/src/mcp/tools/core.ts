import { z } from "zod";
import { ID_PREFIXES, documentIdSchema } from "../../ids.ts";
import { DOCUMENT_KINDS, documentKindSchema } from "../../types/index.ts";
import { mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS, mcpResponseFormatSchema } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

const DOCUMENT_KINDS_LABEL = DOCUMENT_KINDS.values.map((k) => `'${k}'`).join("|");

export const CORE_MCP_TOOL_DEFINITIONS = {
  whoami_scope: defineToolDefinition({
    mcpName: "whoami_scope",
    title: "Inspect Caller Scope",
    toolset: MCP_TOOLSETS.byKey.Core,
    description:
      "Return the caller's effective TokenScope, visible space IDs, and active MCP toolsets.",
    whenToUse: "Check permissions and visible Spaces before reading or mutating.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {},
    outputShape: {
      principalKind: z.string(),
      tokenId: z.string().nullable().optional(),
      tokenName: z.string().nullable().optional(),
      scope: mcpGenericRecordSchema,
      visibleSpaceIds: z.array(z.string()),
      activeToolsets: z.array(z.string()).optional(),
    },
  }),

  list_spaces: defineToolDefinition({
    mcpName: "list_spaces",
    title: "List Spaces",
    toolset: MCP_TOOLSETS.byKey.Core,
    description: "List authorized Spaces with IDs, slugs, and slash paths (`path`).",
    whenToUse: "Discover Space hierarchy before browsing or creating documents.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      includeArchived: z.boolean().optional().describe("Include archived Spaces (default false)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      spaces: z.array(mcpGenericRecordSchema),
    },
  }),

  ensure_space_path: defineToolDefinition({
    mcpName: "ensure_space_path",
    title: "Ensure Space Path",
    toolset: MCP_TOOLSETS.byKey.Core,
    description:
      "Idempotently ensure a 1-to-N level Space path exists (creating missing segments). Root requires '*' write scope.",
    whenToUse: "Create or resolve nested Spaces (e.g. ['Research', '01-Board']) in one call.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      path: z
        .array(z.string().trim().min(1).max(120))
        .min(1)
        .max(10)
        .describe("Ordered Space names from parent to leaf (1–10 segments)."),
      parentId: mcpSpaceRefSchema
        .nullable()
        .optional()
        .describe(
          `Anchor parent Space (${ID_PREFIXES.space}_*, slug, or path); omit/null for workspace root.`,
        ),
      slug: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe("Explicit slug for newly created leaf Space."),
      icon: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .optional()
        .describe("Icon name for leaf Space (e.g. 'BookOpen')."),
      color: z
        .string()
        .trim()
        .min(1)
        .max(32)
        .optional()
        .describe("Color token for leaf Space (e.g. 'emerald')."),
      defaultKind: documentKindSchema.optional().describe(`Default doc kind: ${DOCUMENT_KINDS_LABEL}.`),
      guidanceDocId: documentIdSchema
        .nullable()
        .optional()
        .describe(`Owner-attested guidance Doc ID (${ID_PREFIXES.document}_*) or null.`),
      sortOrder: z
        .number()
        .int()
        .optional()
        .describe("Sibling sort weight for leaf Space (lower first)."),
    },
    outputShape: {
      leafSpace: mcpGenericRecordSchema,
      spaces: z.array(mcpGenericRecordSchema),
      createdCount: z.number(),
    },
  }),

  update_space: defineToolDefinition({
    mcpName: "update_space",
    title: "Update Space",
    toolset: MCP_TOOLSETS.byKey.Core,
    description: "Rename, reparent, reorder, or update metadata of an existing authorized Space.",
    whenToUse: "Reorganize or rename an existing Space without touching its documents.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema,
      parentId: mcpSpaceRefSchema
        .nullable()
        .optional()
        .describe(`New parent Space (${ID_PREFIXES.space}_*, slug, or path), or null for root ('*' scope).`),
      name: z.string().trim().min(1).max(120).optional().describe("New Space name."),
      slug: z.string().trim().min(1).max(120).optional().describe("New unique Space slug."),
      icon: z.string().trim().min(1).max(64).nullable().optional().describe("Icon name or null to clear."),
      color: z.string().trim().min(1).max(32).nullable().optional().describe("Color token or null to clear."),
      defaultKind: documentKindSchema.nullable().optional().describe("Default doc kind or null to clear."),
      guidanceDocId: documentIdSchema
        .nullable()
        .optional()
        .describe(`Owner-attested guidance Doc ID (${ID_PREFIXES.document}_*) or null.`),
      sortOrder: z.number().int().optional().describe("Sibling sort weight."),
    },
    outputShape: {
      space: mcpGenericRecordSchema,
    },
  }),
} as const;
