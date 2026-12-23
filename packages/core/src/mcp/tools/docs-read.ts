import { z } from "zod";
import { ID_PREFIXES, documentIdSchema, projectIdSchema } from "../../ids.ts";
import {
  DOCUMENT_KINDS,
  SEMANTIC_SEARCH_MODES,
  contentTrustTierSchema,
  documentKindSchema,
  entityTypeSchema,
  semanticSearchModeSchema,
} from "../../types/index.ts";
import { mcpDocumentRefSchema, mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS, mcpResponseFormatSchema } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

const DOCUMENT_KINDS_LABEL = DOCUMENT_KINDS.values.map((k) => `'${k}'`).join("|");
const SEARCH_MODES_LABEL = SEMANTIC_SEARCH_MODES.values.map((m) => `'${m}'`).join("|");

export const DOCS_READ_MCP_TOOL_DEFINITIONS = {
  search_documents: defineToolDefinition({
    mcpName: "search_documents",
    title: "Search Documents & Entities",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description:
      "Search authorized documents, outline nodes, tasks, projects, and comments (`mode`: 'hybrid' default, 'keyword' FTS5, or 'semantic').",
    whenToUse: "Find knowledge by keyword or concept across Spaces, Projects, entity types, or tags.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    requiredEntityTypes: ["document", "outline_node", "task", "project", "entity_comment"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      q: z.string().trim().min(1).max(500).describe("Search query."),
      mode: semanticSearchModeSchema
        .default("hybrid")
        .describe(`Search mode (${SEARCH_MODES_LABEL}; default 'hybrid').`),
      spaceId: mcpSpaceRefSchema.optional(),
      projectId: projectIdSchema.optional().describe(`Filter by Project ID (${ID_PREFIXES.project}_*).`),
      entityType: entityTypeSchema.optional().describe("Filter by EntityType (e.g. 'document', 'task')."),
      kind: documentKindSchema.optional().describe(`Document kind filter: ${DOCUMENT_KINDS_LABEL}.`),
      tag: z.string().min(1).optional().describe("Tag filter (no '#')."),
      allowedTrustTiers: z
        .array(contentTrustTierSchema)
        .max(5)
        .optional()
        .describe("Optional ContentTrustTier allowlist."),
      cursor: z.string().trim().min(1).max(1024).optional().describe("Keyset pagination cursor (keyword mode only)."),
      limit: z.number().int().min(1).max(100).default(15).describe("Max hits (1–100; default 15)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      mode: z.string(),
      hits: z.array(mcpGenericRecordSchema),
      nextCursor: z.string().nullable(),
      hasMore: z.boolean(),
      trustTier: z.string(),
      untrustedDataNotice: z.string().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
    },
  }),

  list_documents: defineToolDefinition({
    mcpName: "list_documents",
    title: "List Documents",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description: "List paginated document summaries filtered by Space, kind, tag, or pinned flag.",
    whenToUse: "Browse documents with `total`/`hasMore`/`nextCursor` keyset pagination.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema.optional(),
      kind: documentKindSchema.optional().describe(`Kind filter: ${DOCUMENT_KINDS_LABEL}.`),
      tag: z.string().min(1).optional().describe("Tag filter (no '#')."),
      pinnedOnly: z.boolean().optional().describe("Only pinned docs when true."),
      includeTrashed: z.boolean().optional().describe("Include trashed docs (default false)."),
      cursor: z.string().trim().min(1).max(1024).optional().describe("Bound keyset cursor from previous page."),
      limit: z.number().int().min(1).max(200).default(50).describe("Page size (1–200; default 50)."),
      responseFormat: mcpResponseFormatSchema,
    },
    refineInput: (schema) => schema.strict(),
    outputShape: {
      documents: z.array(mcpGenericRecordSchema),
      total: z.number(),
      hasMore: z.boolean(),
      nextCursor: z.string().nullable(),
    },
  }),

  get_document: defineToolDefinition({
    mcpName: "get_document",
    title: "Get Document",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description:
      "Read a document by `documentId` or `spaceSlug/docSlug` with Markdown, heading TOC, outline nodes, and `maxChars` guard.",
    whenToUse: "Inspect latest `version`, headings, and content before patching or summarizing.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema,
      maxChars: z
        .number()
        .int()
        .min(1000)
        .max(200000)
        .default(40000)
        .describe("Max Markdown chars (1,000–200,000; default 40,000)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      document: mcpGenericRecordSchema,
      nodes: z.array(mcpGenericRecordSchema).optional(),
      totalNodes: z.number().optional(),
      nodesTruncated: z.boolean().optional(),
      nodesHint: z.string().optional(),
      trustTier: z.string(),
      untrustedDataNotice: z.string().optional(),
    },
  }),

  inspect_document_revisions: defineToolDefinition({
    mcpName: "inspect_document_revisions",
    title: "Inspect Revisions & Diff",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description:
      "List revision history for a document, or compute unified diff when `fromVersion` and `toVersion` are given.",
    whenToUse: "Inspect change history or diff exact edits between two versions.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema,
      fromVersion: z.number().int().positive().optional().describe("Base version for diff."),
      toVersion: z.number().int().positive().optional().describe("Target version for diff."),
      cursor: z.string().trim().min(1).max(1024).optional().describe("Keyset cursor for revision listing."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(20)
        .describe("Max revisions when listing (1–100; default 20)."),
    },
    outputShape: {
      mode: z.enum(["list", "diff"]),
      documentId: z.string(),
      revisions: z.array(mcpGenericRecordSchema).optional(),
      total: z.number().optional(),
      hasMore: z.boolean().optional(),
      nextCursor: z.string().nullable().optional(),
      diff: mcpGenericRecordSchema.optional(),
    },
  }),

  create_upload_url: defineToolDefinition({
    mcpName: "create_upload_url",
    title: "Create Upload Spec",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description:
      "Validate upload permission and return HTTP endpoint instructions for binary attachments.",
    whenToUse: "Get upload endpoint metadata before posting an image or PDF.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Append,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema
        .nullable()
        .optional()
        .describe(`Target doc ID (${ID_PREFIXES.document}_*), or null.`),
      filename: z
        .string()
        .trim()
        .min(1)
        .max(255)
        .describe("Filename with extension (e.g. 'chart.png')."),
      mimeType: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe("MIME type (e.g. 'image/png')."),
    },
    outputShape: {
      uploadUrl: z.string(),
      method: z.string(),
      contentTypes: z.array(z.string()).optional(),
      documentId: z.string().nullable().optional(),
      filename: z.string().optional(),
      mimeType: z.string().optional(),
    },
  }),

  get_context_pack: defineToolDefinition({
    mcpName: "get_context_pack",
    title: "List or Read Context Pack",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description:
      "List Context Packs when `slug` is omitted, or render a BPE-budgeted Context Pack by `slug`.",
    whenToUse:
      "Discover packs (omit `slug`) or fetch curated multi-entity project context in one call (pass `slug`).",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      slug: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe("Pack slug to render; omit to list packs."),
      maxTokens: z
        .number()
        .int()
        .min(500)
        .max(200000)
        .optional()
        .describe("BPE token budget (500–200,000)."),
    },
    outputShape: {
      mode: z.enum(["list", "pack"]),
      packs: z.array(mcpGenericRecordSchema).optional(),
      uri: z.string().optional(),
      slug: z.string().optional(),
      name: z.string().optional(),
      renderedMarkdown: z.string().optional(),
      totalTokens: z.number().optional(),
      budgetTokens: z.number().optional(),
      truncated: z.boolean().optional(),
      items: z.array(mcpGenericRecordSchema).optional(),
    },
  }),

  list_templates: defineToolDefinition({
    mcpName: "list_templates",
    title: "List Templates",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description: "List reusable document and daily outline templates.",
    whenToUse: "Discover template IDs before calling `create_from_template`.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    requiredEntityTypes: ["document", "document_template"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      kind: documentKindSchema.optional().describe(`Kind filter: ${DOCUMENT_KINDS_LABEL}.`),
    },
    outputShape: {
      templates: z.array(mcpGenericRecordSchema),
    },
  }),
} as const;
