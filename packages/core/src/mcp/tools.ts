import { z } from "zod";
import {
  apiTokenIdSchema,
  documentArtifactIdSchema,
  documentIdSchema,
  highlightIdSchema,
  outlineNodeIdSchema,
  taskTargetIdSchema,
  templateIdSchema,
  threadBindingIdSchema,
} from "../ids.ts";
import { PERMISSION_RANK } from "../scope.ts";
import { TASK_SCHEDULE_SLOTS } from "../schedule.ts";
import { taskBucketSchema, taskPrioritySchema, taskRecurrenceRuleSchema } from "../task-schemas.ts";
import {
  adeKindSchema,
  adeThreadStatusSchema,
  agentPendingApprovalSchema,
  agentSteeringNoteSchema,
  agentStepItemSchema,
  artifactCapabilitiesSchema,
  artifactSourcesArraySchema,
  ARTIFACT_HTML_MAX_BYTES,
  ARTIFACT_MAX_HEIGHT_PX,
  ARTIFACT_MIN_HEIGHT_PX,
  auditDecisionSchema,
  auditTransportSchema,
  dailyDateSchema,
  documentKindSchema,
  highlightColorSchema,
  humanDecisionUrgencySchema,
  outlineBatchOperationSchema,
  scaffoldSectionInputSchema,
  scheduledStartMinSchema,
  sectionPatchModeSchema,
  selectionAnchorSchema,
  semanticSearchModeSchema,
  spacePropertySchemaFieldsArraySchema,
  taskSourceEngineSchema,
  type DocumentKind,
  type TokenPermission,
  type TokenScope,
} from "../types/index.ts";
import {
  mcpDocumentRefSchema,
  mcpGenericRecordSchema,
  mcpOutputObject,
  mcpSpaceRefSchema,
} from "./schemas.ts";
import { mcpResponseFormatSchema, type McpToolset } from "./toolsets.ts";

export const INKADE_TOOL_ACTION_CATEGORIES = [
  "read",
  "write",
  "ui",
  "remove",
  "governance",
] as const;
export type InkadeToolActionCategory = (typeof INKADE_TOOL_ACTION_CATEGORIES)[number];

export interface InkadeToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface InkadeToolDefinition<
  TName extends string = string,
  TShape extends z.ZodRawShape = z.ZodRawShape,
  TOutShape extends z.ZodRawShape = z.ZodRawShape,
> {
  readonly name: `inkade_${TName}`;
  readonly mcpName: TName;
  readonly title: string;
  readonly toolset: McpToolset;
  readonly description: string;
  readonly whenToUse: string;
  readonly requiredPermission: TokenPermission;
  readonly requiredKinds?: readonly DocumentKind[] | undefined;
  readonly actionCategory: InkadeToolActionCategory;
  readonly mutating: boolean;
  readonly inputShape: TShape;
  readonly inputSchema: z.ZodObject<TShape>;
  readonly outputSchema: z.ZodObject<TOutShape>;
  readonly annotations: InkadeToolAnnotations;
}

function defineToolDefinition<
  const TName extends string,
  TShape extends z.ZodRawShape,
  TOutShape extends z.ZodRawShape,
>(spec: {
  readonly mcpName: TName;
  readonly title: string;
  readonly toolset: McpToolset;
  readonly description: string;
  readonly whenToUse: string;
  readonly requiredPermission: TokenPermission;
  readonly requiredKinds?: readonly DocumentKind[] | undefined;
  readonly actionCategory: InkadeToolActionCategory;
  readonly mutating: boolean;
  readonly inputShape: TShape;
  readonly outputShape: TOutShape;
  readonly destructiveHint?: boolean | undefined;
  readonly idempotentHint?: boolean | undefined;
  readonly openWorldHint: boolean;
}): InkadeToolDefinition<TName, TShape, TOutShape> {
  return {
    name: `inkade_${spec.mcpName}`,
    mcpName: spec.mcpName,
    title: spec.title,
    toolset: spec.toolset,
    description: spec.description,
    whenToUse: spec.whenToUse,
    requiredPermission: spec.requiredPermission,
    ...(spec.requiredKinds ? { requiredKinds: spec.requiredKinds } : {}),
    actionCategory: spec.actionCategory,
    mutating: spec.mutating,
    inputShape: spec.inputShape,
    inputSchema: z.object(spec.inputShape),
    outputSchema: mcpOutputObject(spec.outputShape),
    annotations: {
      readOnlyHint: !spec.mutating,
      destructiveHint: spec.destructiveHint ?? false,
      idempotentHint: spec.idempotentHint ?? !spec.mutating,
      openWorldHint: spec.openWorldHint,
    },
  };
}

export const INKADE_TOOL_DEFINITIONS_BY_NAME = {
  // =========================================================================
  // Toolset: core (4 tools) — Scope discovery & Space hierarchy management
  // =========================================================================
  whoami_scope: defineToolDefinition({
    mcpName: "whoami_scope",
    title: "Inspect Caller Scope",
    toolset: "core",
    description:
      "Return the caller's effective TokenScope, visible space IDs, and active MCP toolsets.",
    whenToUse: "Check permissions and visible Spaces before reading or mutating.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {},
    outputShape: {
      principalKind: z.string(),
      workspaceId: z.string(),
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
    toolset: "core",
    description: "List authorized Spaces with IDs, slugs, and slash paths (`path`).",
    whenToUse: "Discover Space hierarchy before browsing or creating documents.",
    requiredPermission: "read",
    actionCategory: "read",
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
    toolset: "core",
    description:
      "Idempotently ensure a 1-to-N level Space path exists (creating missing segments). Root requires '*' write scope.",
    whenToUse: "Create or resolve nested Spaces (e.g. ['Research', '01-Board']) in one call.",
    requiredPermission: "write",
    actionCategory: "write",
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
        .describe("Anchor parent Space (spc_*, slug, or path); omit/null for workspace root."),
      slug: z.string().trim().min(1).max(120).optional().describe("Explicit slug for newly created leaf Space."),
      icon: z.string().trim().min(1).max(64).optional().describe("Icon name for leaf Space (e.g. 'BookOpen')."),
      color: z.string().trim().min(1).max(32).optional().describe("Color token for leaf Space (e.g. 'emerald')."),
      defaultKind: documentKindSchema.optional().describe("Default doc kind: 'article'|'outline'|'clip'."),
      sortOrder: z.number().int().optional().describe("Sibling sort weight for leaf Space (lower first)."),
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
    toolset: "core",
    description: "Rename, reparent, reorder, or update metadata of an existing authorized Space.",
    whenToUse: "Reorganize or rename an existing Space without touching its documents.",
    requiredPermission: "write",
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema,
      parentId: mcpSpaceRefSchema
        .nullable()
        .optional()
        .describe("New parent Space (spc_*, slug, or path), or null for root ('*' scope)."),
      name: z.string().trim().min(1).max(120).optional().describe("New Space name."),
      slug: z.string().trim().min(1).max(120).optional().describe("New unique Space slug."),
      icon: z.string().trim().min(1).max(64).nullable().optional().describe("Icon name or null to clear."),
      color: z.string().trim().min(1).max(32).nullable().optional().describe("Color token or null to clear."),
      defaultKind: documentKindSchema.nullable().optional().describe("Default doc kind or null to clear."),
      sortOrder: z.number().int().optional().describe("Sibling sort weight."),
    },
    outputShape: {
      space: mcpGenericRecordSchema,
    },
  }),

  // =========================================================================
  // Toolset: docs (15 tools) — Discovery, Documents, Revisions, Schemas, Packs
  // =========================================================================
  search_documents: defineToolDefinition({
    mcpName: "search_documents",
    title: "Search Documents",
    toolset: "docs",
    description:
      "Search authorized documents and outline nodes (`mode`: 'hybrid' default, 'keyword' FTS5, or 'semantic').",
    whenToUse: "Find notes by keyword or concept across Spaces, kinds, or tags.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      q: z.string().trim().min(1).max(500).describe("Search query."),
      mode: semanticSearchModeSchema
        .default("hybrid")
        .describe("'hybrid' (default, RRF + FTS5 fallback), 'keyword', or 'semantic'."),
      spaceId: mcpSpaceRefSchema.optional(),
      kind: documentKindSchema.optional().describe("Kind filter: 'article'|'outline'|'clip'."),
      tag: z.string().min(1).optional().describe("Tag filter (no '#')."),
      limit: z.number().int().min(1).max(100).default(15).describe("Max hits (1–100; default 15)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      mode: z.string(),
      hits: z.array(mcpGenericRecordSchema),
      trustTier: z.string(),
      untrustedDataNotice: z.string().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
    },
  }),

  list_documents: defineToolDefinition({
    mcpName: "list_documents",
    title: "List Documents",
    toolset: "docs",
    description: "List paginated document summaries filtered by Space, kind, tag, or pinned flag.",
    whenToUse: "Browse documents with `total`/`hasMore`/`nextOffset` pagination.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema.optional(),
      kind: documentKindSchema.optional().describe("Kind filter: 'article'|'outline'|'clip'."),
      tag: z.string().min(1).optional().describe("Tag filter (no '#')."),
      pinnedOnly: z.boolean().optional().describe("Only pinned docs when true."),
      includeTrashed: z.boolean().optional().describe("Include trashed docs (default false)."),
      limit: z.number().int().min(1).max(200).default(50).describe("Page size (1–200; default 50)."),
      offset: z.number().int().min(0).default(0).describe("Offset (0-based)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      documents: z.array(mcpGenericRecordSchema),
      total: z.number(),
      hasMore: z.boolean(),
      nextOffset: z.number().nullable(),
    },
  }),

  get_document: defineToolDefinition({
    mcpName: "get_document",
    title: "Get Document",
    toolset: "docs",
    description:
      "Read a document by `documentId` or `spaceSlug/docSlug` with Markdown, heading TOC, outline nodes, and `maxChars` guard.",
    whenToUse: "Inspect latest `version`, headings, and content before patching or summarizing.",
    requiredPermission: "read",
    actionCategory: "read",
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
      trustTier: z.string(),
      untrustedDataNotice: z.string().optional(),
    },
  }),

  upsert_document: defineToolDefinition({
    mcpName: "upsert_document",
    title: "Upsert Document",
    toolset: "docs",
    description:
      "Idempotently create or update a document by `documentId` or `(spaceId, slug)`; returns a compact receipt.",
    whenToUse:
      "Create a doc, update by ID, or idempotently sync by `(spaceId, slug)`. Prefer `patch_document_section` for partial edits.",
    requiredPermission: "write",
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.optional().describe("Existing doc ID (doc_*) to update directly."),
      spaceId: mcpSpaceRefSchema.optional(),
      kind: documentKindSchema.optional().describe("Kind on create: 'article'|'outline'|'clip'."),
      title: z.string().trim().max(300).optional().describe("Document title."),
      slug: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe("Stable slug; matches existing doc in `spaceId` for idempotent upsert."),
      dailyDate: dailyDateSchema.nullable().optional().describe("Daily outline date (YYYY-MM-DD)."),
      contentMarkdown: z.string().optional().describe("Canonical Markdown body."),
      tags: z.array(z.string().trim().min(1)).optional().describe("Full tag list (no '#')."),
      sourceUrl: z.string().url().nullable().optional().describe("Source HTTP(S) URL."),
      properties: mcpGenericRecordSchema.nullable().optional().describe("Space-schema property map."),
      pinned: z.boolean().optional().describe("Pin state."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock version on update."),
      changeSummary: z.string().trim().max(500).nullable().optional().describe("Revision summary."),
      syncBacklinks: z.boolean().optional().describe("Rewrite [[wikilinks]] when renaming title."),
      returnContent: z.boolean().default(false).describe("Echo `contentMarkdown` in receipt (default false)."),
    },
    outputShape: {
      action: z.enum(["created", "updated"]),
      document: mcpGenericRecordSchema,
      schemaValidation: mcpGenericRecordSchema.optional(),
    },
  }),

  scaffold_document: defineToolDefinition({
    mcpName: "scaffold_document",
    title: "Scaffold Progressive Document",
    toolset: "docs",
    description:
      "Create an article skeleton with `inkade-pending` placeholders for progressive section authoring.",
    whenToUse: "Publish report outline first, then fill each block via `patch_document_section(targetPendingId)`.",
    requiredPermission: "write",
    requiredKinds: ["article"],
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema,
      title: z.string().trim().min(1).max(300).describe("Article title."),
      slug: z.string().trim().min(1).max(160).optional().describe("Optional URL-safe slug."),
      introMarkdown: z.string().optional().describe("Intro Markdown before first section."),
      tags: z.array(z.string().trim().min(1)).default([]).describe("Tags (no '#')."),
      bindingId: threadBindingIdSchema.optional().describe("Linked ADE thread binding ID (thr_*)."),
      properties: mcpGenericRecordSchema.nullable().optional().describe("Space-schema properties."),
      pinned: z.boolean().default(false).describe("Pin on create (default false)."),
      sections: z.array(scaffoldSectionInputSchema).min(1).max(50).describe("Ordered section skeletons (1–50)."),
      returnContent: z.boolean().default(false).describe("Echo `contentMarkdown` (default false)."),
    },
    outputShape: {
      document: mcpGenericRecordSchema,
      pendingBlockIds: z.array(z.string()),
      schemaValidation: mcpGenericRecordSchema.optional(),
    },
  }),

  patch_document_section: defineToolDefinition({
    mcpName: "patch_document_section",
    title: "Patch Document Section",
    toolset: "docs",
    description:
      "Surgically patch one heading (`headingPath`) or replace an `inkade-pending` block (`targetPendingId`); returns compact receipt.",
    whenToUse: "Preferred edit tool for long articles and scaffolded pending blocks.",
    requiredPermission: "write",
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema,
      headingPath: z
        .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
        .optional()
        .describe("Heading title or nested path (e.g. ['Findings', 'Pricing'])."),
      targetPendingId: z.string().trim().min(1).max(120).optional().describe("Target pending block ID."),
      mode: sectionPatchModeSchema.default("replace").describe("'replace' (default), 'append', or 'prepend'."),
      markdown: z.string().describe("Markdown content to write into the section."),
      createIfMissing: z.boolean().default(false).describe("Append new heading if missing (default false)."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock version."),
      changeSummary: z.string().trim().max(500).nullable().optional().describe("Revision diff summary."),
      returnContent: z.boolean().default(false).describe("Echo full `contentMarkdown` (default false)."),
    },
    outputShape: {
      document: mcpGenericRecordSchema,
    },
  }),

  trash_document: defineToolDefinition({
    mcpName: "trash_document",
    title: "Trash Document",
    toolset: "docs",
    description: "Move an authorized document to trash (reversible soft delete).",
    whenToUse: "Soft-delete an obsolete document without permanent loss.",
    requiredPermission: "write",
    actionCategory: "remove",
    mutating: true,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema,
    },
    outputShape: {
      document: mcpGenericRecordSchema,
    },
  }),

  inspect_document_revisions: defineToolDefinition({
    mcpName: "inspect_document_revisions",
    title: "Inspect Revisions & Diff",
    toolset: "docs",
    description:
      "List revision history for a document, or compute unified diff when `fromVersion` and `toVersion` are given.",
    whenToUse: "Inspect change history or diff exact edits between two versions.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema,
      fromVersion: z.number().int().positive().optional().describe("Base version for diff."),
      toVersion: z.number().int().positive().optional().describe("Target version for diff."),
      limit: z.number().int().min(1).max(100).default(20).describe("Max revisions when listing (default 20)."),
    },
    outputShape: {
      mode: z.enum(["list", "diff"]),
      documentId: z.string(),
      revisions: z.array(mcpGenericRecordSchema).optional(),
      diff: mcpGenericRecordSchema.optional(),
    },
  }),

  clip_url: defineToolDefinition({
    mcpName: "clip_url",
    title: "Clip Web URL",
    toolset: "docs",
    description: "Fetch and extract a public HTTP(S) URL into a clean Markdown clip document.",
    whenToUse: "Save a web reference URL cleanly with optional image mirroring.",
    requiredPermission: "write",
    requiredKinds: ["clip"],
    actionCategory: "write",
    mutating: true,
    openWorldHint: true,
    inputShape: {
      url: z.string().url().describe("Public HTTP(S) URL."),
      spaceId: mcpSpaceRefSchema.optional(),
      tags: z.array(z.string().trim().min(1)).default([]).describe("Tags (no '#')."),
      title: z.string().trim().min(1).max(300).optional().describe("Optional title override."),
      mirrorImages: z.boolean().default(true).describe("Mirror images locally (default true)."),
      saveHtmlSnapshot: z.boolean().default(true).describe("Save HTML snapshot (default true)."),
    },
    outputShape: {
      document: mcpGenericRecordSchema,
      mirroredImages: z.number().optional(),
      snapshotAttachmentId: z.string().nullable().optional(),
      warnings: z.array(z.string()).optional(),
    },
  }),

  create_upload_url: defineToolDefinition({
    mcpName: "create_upload_url",
    title: "Create Upload Spec",
    toolset: "docs",
    description: "Validate upload permission and return HTTP endpoint instructions for binary attachments.",
    whenToUse: "Get upload endpoint metadata before posting an image or PDF.",
    requiredPermission: "append",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.nullable().optional().describe("Target doc ID (doc_*), or null."),
      filename: z.string().trim().min(1).max(255).describe("Filename with extension (e.g. 'chart.png')."),
      mimeType: z.string().trim().min(1).max(160).optional().describe("MIME type (e.g. 'image/png')."),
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

  get_space_schema: defineToolDefinition({
    mcpName: "get_space_schema",
    title: "Get Space Property Schema",
    toolset: "docs",
    description: "Read the typed property field schema defined for a Space or Template.",
    whenToUse: "Check valid keys, select options, and `requiredByAgent` before writing structured properties.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema,
      templateId: templateIdSchema.optional().describe("Optional Template ID (tpl_*)."),
    },
    outputShape: {
      schema: mcpGenericRecordSchema.nullable(),
    },
  }),

  upsert_space_schema: defineToolDefinition({
    mcpName: "upsert_space_schema",
    title: "Upsert Space Property Schema",
    toolset: "docs",
    description: "Create or replace typed property columns for a Space (or Template), powering PowerTable and inkade-view.",
    whenToUse: "Define or update structured fields (text, number, select, multi_select, date, checkbox, url, relation_doc).",
    requiredPermission: "write",
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema,
      templateId: templateIdSchema.nullable().optional().describe("Template ID (tpl_*; admin only) or null."),
      fields: spacePropertySchemaFieldsArraySchema.describe("Ordered list of property field definitions."),
    },
    outputShape: {
      schema: mcpGenericRecordSchema,
    },
  }),

  get_context_pack: defineToolDefinition({
    mcpName: "get_context_pack",
    title: "List or Read Context Pack",
    toolset: "docs",
    description: "List Context Packs when `slug` is omitted, or render a BPE-budgeted Context Pack by `slug`.",
    whenToUse: "Discover packs (omit `slug`) or fetch curated project context in one call (pass `slug`).",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      slug: z.string().trim().min(1).max(120).optional().describe("Pack slug to render; omit to list packs."),
      maxTokens: z.number().int().min(500).max(200000).optional().describe("BPE token budget (500–200,000)."),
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
    toolset: "docs",
    description: "List reusable document and daily outline templates.",
    whenToUse: "Discover template IDs before calling `create_from_template`.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      kind: documentKindSchema.optional().describe("Kind filter: 'article'|'outline'|'clip'."),
    },
    outputShape: {
      templates: z.array(mcpGenericRecordSchema),
    },
  }),

  create_from_template: defineToolDefinition({
    mcpName: "create_from_template",
    title: "Create from Template",
    toolset: "docs",
    description: "Instantiate a document or populate a Daily outline from a saved template.",
    whenToUse: "Create standardized specs, reports, or daily structures from a `tpl_*` template.",
    requiredPermission: "write",
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      templateId: templateIdSchema.describe("Template ID (tpl_*)."),
      spaceId: mcpSpaceRefSchema.optional(),
      title: z.string().trim().min(1).max(300).optional().describe("Title override."),
      dailyDate: dailyDateSchema.optional().describe("Target Daily date (YYYY-MM-DD)."),
      tags: z.array(z.string().trim().min(1)).optional().describe("Extra tags (no '#')."),
      variables: z.record(z.string(), z.string()).optional().describe("Template placeholder map."),
    },
    outputShape: {
      document: mcpGenericRecordSchema,
      nodesCreated: z.number().optional(),
    },
  }),

  // =========================================================================
  // Toolset: outline (5 tools) — Daily Outline & Cross-Engine Tasks
  // =========================================================================
  get_daily_outline: defineToolDefinition({
    mcpName: "get_daily_outline",
    title: "Get Daily Outline",
    toolset: "outline",
    description: "Get or idempotently create the Daily outline and nodes for `YYYY-MM-DD` (defaults to today).",
    whenToUse: "Read Daily outline node IDs before appending bullets or mutating tasks.",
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
      document: mcpGenericRecordSchema,
      nodes: z.array(mcpGenericRecordSchema),
    },
  }),

  append_outline_node: defineToolDefinition({
    mcpName: "append_outline_node",
    title: "Append Outline Node / Reply",
    toolset: "outline",
    description: "Append a bullet, task, or child reply (`parentNodeId`) into an outline without overwriting siblings.",
    whenToUse: "Add a bullet, checklist item, or reply under `parentNodeId` (allowed on `append` tokens).",
    requiredPermission: "append",
    requiredKinds: ["outline"],
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.describe("Outline doc ID (doc_*)."),
      parentNodeId: outlineNodeIdSchema.nullable().default(null).describe("Parent node ID (nod_*) for reply, or null for root."),
      afterNodeId: outlineNodeIdSchema.nullable().optional().describe("Insert after sibling nod_*."),
      beforeNodeId: outlineNodeIdSchema.nullable().optional().describe("Insert before sibling nod_*."),
      contentMarkdown: z.string().describe("Bullet Markdown text."),
      noteMarkdown: z.string().optional().describe("Multi-line Markdown note."),
      checked: z.boolean().nullable().default(null).describe("null=bullet, false=open task, true=done."),
      collapsed: z.boolean().default(false).describe("Collapse children (default false)."),
      sourceBindingId: threadBindingIdSchema.nullable().optional().describe("Author ADE binding ID (thr_*)."),
      priority: taskPrioritySchema.nullable().optional().describe("'p1'|'p2'|'p3'|'p4'|null."),
      scheduledDate: dailyDateSchema.nullable().optional().describe("Scheduled YYYY-MM-DD or null."),
      scheduledSlot: z.enum(TASK_SCHEDULE_SLOTS).nullable().optional().describe("Time slot or null."),
      scheduledStartMin: scheduledStartMinSchema.nullable().optional().describe("Start minute 0–1439 (540=09:00)."),
      dueDate: dailyDateSchema.nullable().optional().describe("Deadline YYYY-MM-DD."),
      durationMin: z.number().int().min(1).max(1440).nullable().optional().describe("Duration minutes (1–1440)."),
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
    description: "Atomically apply 1–500 create (with tempId), update, move, or delete ops on an outline document.",
    whenToUse: "Edit, check off, reorganize, or bulk-create outline nodes without breaking thread anchors.",
    requiredPermission: "write",
    requiredKinds: ["outline"],
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema.optional().describe("Target outline doc ID (doc_*)."),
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
    description: "List paginated tasks across Outline (`nod_*`) and Markdown (`tsk_*`) checklists.",
    whenToUse: "Review open, scheduled, overdue, or completed tasks.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      status: z.enum(["open", "completed", "all"]).default("open").describe("'open' (default), 'completed', or 'all'."),
      sourceEngine: taskSourceEngineSchema.optional().describe("'outline' or 'markdown'."),
      spaceId: mcpSpaceRefSchema.optional(),
      tag: z.string().min(1).optional().describe("Parent doc tag (no '#')."),
      priority: taskPrioritySchema.optional().describe("'p1'|'p2'|'p3'|'p4'."),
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
      "Create, edit, check off, or reschedule a task (`nod_*` or `tsk_*`); set `scheduledDate: null` for Anytime.",
    whenToUse: "Create or update any workspace task and its schedule/deadline/recurrence.",
    requiredPermission: "write",
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      taskId: taskTargetIdSchema.optional().describe("Task ID (nod_* or tsk_*) to update; omit to create."),
      documentId: documentIdSchema.optional().describe("Target doc ID (doc_*) on create."),
      spaceId: mcpSpaceRefSchema.optional(),
      title: z.string().trim().min(1).max(4000).optional().describe("Task title Markdown (required on create)."),
      noteMarkdown: z.string().max(20000).optional().describe("Markdown notes."),
      checked: z.boolean().optional().describe("Completion state."),
      priority: taskPrioritySchema.nullable().optional().describe("'p1'|'p2'|'p3'|'p4'|null."),
      scheduledDate: dailyDateSchema.nullable().optional().describe("YYYY-MM-DD or null (Anytime)."),
      scheduledStartMin: scheduledStartMinSchema.nullable().optional().describe("Start minute 0–1439 or null."),
      scheduledSlot: z.enum(TASK_SCHEDULE_SLOTS).nullable().optional().describe("Time slot or null."),
      dueDate: dailyDateSchema.nullable().optional().describe("Deadline YYYY-MM-DD or null."),
      durationMin: z.number().int().min(1).max(1440).nullable().optional().describe("Duration minutes (1–1440) or null."),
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

  // =========================================================================
  // Toolset: highlights (3 tools) — W3C Highlights & Marginalia Comment Threads
  // =========================================================================
  list_highlights: defineToolDefinition({
    mcpName: "list_highlights",
    title: "List Highlights & Threads",
    toolset: "highlights",
    description:
      "List W3C highlights for one document or across workspace; set `includeComments: true` to include comment threads.",
    whenToUse: "Read highlights, marginalia notes, and open/resolved comment threads.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema.optional(),
      spaceId: mcpSpaceRefSchema.optional(),
      tag: z.string().trim().min(1).max(120).optional().describe("Tag filter (no '#')."),
      color: highlightColorSchema.optional().describe("'amber'|'emerald'|'sky'|'rose'."),
      status: z.enum(["all", "open", "resolved"]).default("all").describe("'all'|'open'|'resolved'."),
      kind: documentKindSchema.optional().describe("'article'|'outline'|'clip'."),
      query: z.string().trim().max(300).optional().describe("Quote/note substring filter."),
      includeComments: z.boolean().default(false).describe("Include comment threads/replies for `documentId`."),
      limit: z.number().int().min(1).max(200).default(50).describe("Page size (1–200; default 50)."),
      offset: z.number().int().min(0).max(50000).default(0).describe("Offset (0-based)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      highlights: z.array(mcpGenericRecordSchema),
      threads: z.array(mcpGenericRecordSchema).optional(),
      total: z.number().optional(),
      hasMore: z.boolean().optional(),
    },
  }),

  create_highlight: defineToolDefinition({
    mcpName: "create_highlight",
    title: "Create Highlight",
    toolset: "highlights",
    description: "Create a persistent W3C highlight and optional note on an authorized document.",
    whenToUse: "Annotate a verbatim quote in an article or clip.",
    requiredPermission: "append",
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema,
      quote: z.string().min(1).max(4000).describe("Exact verbatim quote."),
      prefixContext: z.string().max(1000).default("").describe("Text before quote."),
      suffixContext: z.string().max(1000).default("").describe("Text after quote."),
      color: highlightColorSchema.default("amber").describe("'amber'|'emerald'|'sky'|'rose'."),
      noteMarkdown: z.string().max(10000).default("").describe("Marginalia Markdown note."),
      bindingId: threadBindingIdSchema.nullable().optional().describe("Linked ADE binding ID (thr_*)."),
    },
    outputShape: {
      highlight: mcpGenericRecordSchema,
    },
  }),

  reply_comment_thread: defineToolDefinition({
    mcpName: "reply_comment_thread",
    title: "Reply Comment Thread",
    toolset: "highlights",
    description: "Post an agent reply to a highlight comment thread, optionally resolving it.",
    whenToUse: "Answer human marginalia feedback after inspecting or patching the doc.",
    requiredPermission: "append",
    actionCategory: "write",
    mutating: true,
    openWorldHint: false,
    inputShape: {
      highlightId: highlightIdSchema.describe("Highlight ID (hl_*)."),
      bodyMarkdown: z.string().trim().min(1).max(10000).describe("Reply Markdown."),
      resolve: z.boolean().optional().describe("Resolve thread after replying."),
    },
    outputShape: {
      comment: mcpGenericRecordSchema.optional(),
      highlight: mcpGenericRecordSchema.optional(),
      resolved: z.boolean().optional(),
    },
  }),

  // =========================================================================
  // Toolset: ade (6 tools) — ADE Thread Orchestration, Wakes & Live Focus
  // =========================================================================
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
      documentId: documentIdSchema.optional().describe("Filter by doc ID (doc_*)."),
      nodeId: outlineNodeIdSchema.optional().describe("Filter by node ID (nod_*)."),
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
      bindingId: threadBindingIdSchema.describe("Binding ID (thr_*)."),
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
    description: "Bind a session (`action:'bind'`), claim a queued binding (`action:'claim'`), or sync progress (`action:'update'`).",
    whenToUse: "Manage ADE thread binding lifecycle, steps, summary, and approvals.",
    requiredPermission: "append",
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      action: z.enum(["bind", "claim", "update"]).describe("'bind', 'claim', or 'update'."),
      bindingId: threadBindingIdSchema.optional().describe("Binding ID (thr_*); required for claim/update."),
      documentId: documentIdSchema.optional().describe("Doc ID (doc_*); required for bind."),
      nodeId: outlineNodeIdSchema.nullable().optional().describe("Anchor node ID (nod_*) on bind."),
      selectionAnchor: selectionAnchorSchema.nullable().optional().describe("Selection anchor on bind."),
      adeKind: adeKindSchema.optional().describe("Host slug (e.g. 'claude-code', 'codex', 'any')."),
      externalWorkspaceId: z.string().min(1).nullable().optional().describe("Host workspace ID."),
      externalThreadId: z.string().min(1).optional().describe("External session ID; required for bind/claim."),
      deepLink: z.string().min(1).nullable().optional().describe("Deep link URL."),
      title: z.string().trim().min(1).max(300).optional().describe("Thread title; required for bind."),
      status: adeThreadStatusSchema.optional().describe("Thread status."),
      lastSummary: z.string().nullable().optional().describe("Latest progress/result summary."),
      unreadResult: z.boolean().optional().describe("Mark result unread for human."),
      parentBindingId: threadBindingIdSchema.nullable().optional().describe("Parent binding ID (thr_*)."),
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
      documentId: documentIdSchema.optional().describe("Related doc ID (doc_*)."),
      bindingId: threadBindingIdSchema.optional().describe("Related binding ID (thr_*)."),
      nodeId: outlineNodeIdSchema.optional().describe("Related node ID (nod_*)."),
      question: z.string().trim().min(1).max(1000).describe("Blocking question."),
      context: z.string().trim().max(4000).optional().describe("Supporting context."),
      options: z.array(z.string().trim().min(1).max(200)).min(1).max(8).optional().describe("1–8 choice options."),
      urgency: humanDecisionUrgencySchema.default("normal").describe("'low'|'normal'|'high'."),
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
      bindingId: threadBindingIdSchema.optional().describe("Filter by binding ID (thr_*)."),
      documentId: documentIdSchema.optional().describe("Filter by doc ID (doc_*)."),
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

  // =========================================================================
  // Toolset: artifacts (2 tools) — Sandboxed Interactive HTML Artifacts
  // =========================================================================
  validate_document_artifact: defineToolDefinition({
    mcpName: "validate_document_artifact",
    title: "Validate Artifact HTML",
    toolset: "artifacts",
    description: "Pre-flight check artifact HTML against 512 KiB cap, CSP, `<title>`, and capabilities.",
    whenToUse: "Validate single-file HTML before calling `upsert_document_artifact`.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      htmlSource: z.string().min(1).max(ARTIFACT_HTML_MAX_BYTES * 2).describe("Single-file HTML with <title>."),
      capabilities: artifactCapabilitiesSchema.optional().describe("Sandbox capabilities."),
      sources: artifactSourcesArraySchema.optional().describe("Declared data sources."),
      fallbackMarkdown: z.string().max(200000).optional().describe("Static Markdown fallback."),
    },
    outputShape: {
      valid: z.boolean(),
      byteSize: z.number(),
      title: z.string().nullable(),
      errors: z.array(z.string()),
      warnings: z.array(z.string()),
    },
  }),

  upsert_document_artifact: defineToolDefinition({
    mcpName: "upsert_document_artifact",
    title: "Upsert Document Artifact",
    toolset: "artifacts",
    description:
      "Create an interactive HTML artifact on `documentId`, or update `artifactId` with optimistic `ifMatchSha256`.",
    whenToUse: "Embed or revise an interactive calculator, chart, or visual widget in an article.",
    requiredPermission: "write",
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      artifactId: documentArtifactIdSchema.optional().describe("Artifact ID (art_*) to update; omit to create."),
      ifMatchSha256: z.string().trim().min(1).optional().describe("Latest sha256 (required when updating)."),
      documentId: documentIdSchema.optional().describe("Target doc ID (doc_*; required on create)."),
      title: z.string().trim().min(1).max(300).optional().describe("Artifact title (required on create)."),
      htmlSource: z.string().min(1).max(ARTIFACT_HTML_MAX_BYTES * 2).optional().describe("HTML <=512KiB (required on create)."),
      capabilities: artifactCapabilitiesSchema.optional().describe("Sandbox capabilities."),
      sources: artifactSourcesArraySchema.optional().describe("Authorized data sources."),
      fallbackMarkdown: z.string().trim().min(1).max(200000).optional().describe("Static fallback (required on create)."),
      heightPx: z.number().int().min(ARTIFACT_MIN_HEIGHT_PX).max(ARTIFACT_MAX_HEIGHT_PX).optional().describe("Iframe height px."),
      appendFenceToDocument: z.boolean().optional().describe("Append fence block on create (default true)."),
    },
    outputShape: {
      action: z.enum(["created", "updated"]),
      artifact: mcpGenericRecordSchema,
      document: mcpGenericRecordSchema.optional(),
      fenceMarkdown: z.string().optional(),
      validation: mcpGenericRecordSchema.optional(),
    },
  }),

  // =========================================================================
  // Toolset: admin (1 tool) — Governance & Audit
  // =========================================================================
  get_audit_logs: defineToolDefinition({
    mcpName: "get_audit_logs",
    title: "Inspect Audit Logs",
    toolset: "admin",
    description: "Inspect agent/token audit logs, denials, and reversible batches (admin only).",
    whenToUse: "Audit activity or find `batchId` values for rollback.",
    requiredPermission: "admin",
    actionCategory: "governance",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      tokenId: apiTokenIdSchema.optional().describe("Token ID (tok_*)."),
      decision: auditDecisionSchema.optional().describe("'allowed' or 'denied'."),
      transport: auditTransportSchema.optional().describe("'rest'|'mcp'|'ws'|'system'."),
      action: z.string().min(1).optional().describe("Exact action name."),
      limit: z.number().int().min(1).max(500).default(100).describe("Max rows (1–500; default 100)."),
      offset: z.number().int().min(0).default(0).describe("Offset (0-based)."),
    },
    outputShape: {
      auditLogs: z.array(mcpGenericRecordSchema),
    },
  }),
} as const;

export type InkadeMcpToolName = keyof typeof INKADE_TOOL_DEFINITIONS_BY_NAME;

export const INKADE_TOOL_DEFINITIONS = Object.values(INKADE_TOOL_DEFINITIONS_BY_NAME) as readonly (
  typeof INKADE_TOOL_DEFINITIONS_BY_NAME[InkadeMcpToolName]
)[];

export const INKADE_MCP_TOOL_NAMES = Object.keys(
  INKADE_TOOL_DEFINITIONS_BY_NAME,
) as readonly InkadeMcpToolName[];

export type InkadeToolArgsMap = {
  readonly [K in InkadeMcpToolName]: z.infer<
    (typeof INKADE_TOOL_DEFINITIONS_BY_NAME)[K]["inputSchema"]
  >;
};

/**
 * Compile-time output contract map derived directly from each tool's Zod `outputSchema`.
 * Binding `McpToolHandlerMap` to `InkadeToolOutputMap[K]` guarantees handler return shapes
 * cannot silently drift from the advertised MCP 2025/2026 `outputSchema`.
 */
export type InkadeToolOutputMap = {
  readonly [K in InkadeMcpToolName]: z.input<
    (typeof INKADE_TOOL_DEFINITIONS_BY_NAME)[K]["outputSchema"]
  >;
};

export interface ScopeFilterableTool {
  readonly requiredPermission: TokenPermission;
  readonly requiredKinds?: readonly DocumentKind[] | undefined;
}

export interface ToolsetFilterableTool extends ScopeFilterableTool {
  readonly mcpName: InkadeMcpToolName;
  readonly toolset: McpToolset;
}

/**
 * Checks whether a single tool definition is permitted under the caller's TokenScope
 * (permission rank + optional allowedKinds intersection).
 */
export function isToolPermittedByScope(
  scope: Pick<TokenScope, "permission" | "allowedKinds">,
  tool: ScopeFilterableTool,
): boolean {
  if (PERMISSION_RANK[tool.requiredPermission] > PERMISSION_RANK[scope.permission]) {
    return false;
  }
  if (
    tool.requiredKinds &&
    tool.requiredKinds.length > 0 &&
    scope.allowedKinds &&
    scope.allowedKinds.length > 0
  ) {
    const allowedSet = new Set<DocumentKind>(scope.allowedKinds);
    if (!tool.requiredKinds.some((kind) => allowedSet.has(kind))) {
      return false;
    }
  }
  return true;
}

/**
 * Filters tool definitions permitted for the given token scope's permission level & allowed kinds.
 */
export function filterToolSpecsByScope<T extends ScopeFilterableTool>(
  scope: Pick<TokenScope, "permission" | "allowedKinds">,
  tools: readonly T[],
): readonly T[] {
  return tools.filter((tool) => isToolPermittedByScope(scope, tool));
}

/**
 * Filters tool definitions belonging to the requested active McpToolsets.
 */
export function filterToolSpecsByToolsets<T extends Pick<ToolsetFilterableTool, "toolset">>(
  toolsets: readonly McpToolset[],
  tools: readonly T[],
): readonly T[] {
  const allowed = new Set<McpToolset>(toolsets);
  return tools.filter((tool) => allowed.has(tool.toolset));
}

/**
 * Computes visible tools and hidden tool partitions for a given caller scope & requested toolsets.
 */
export function selectVisibleMcpTools<T extends ToolsetFilterableTool>(
  scope: Pick<TokenScope, "permission" | "allowedKinds">,
  toolsets: readonly McpToolset[],
  tools: readonly T[],
): {
  readonly visible: readonly T[];
  readonly hiddenByScope: ReadonlySet<InkadeMcpToolName>;
  readonly hiddenByToolset: ReadonlySet<InkadeMcpToolName>;
} {
  const toolsetSet = new Set<McpToolset>(toolsets);
  const visible: T[] = [];
  const hiddenByScope = new Set<InkadeMcpToolName>();
  const hiddenByToolset = new Set<InkadeMcpToolName>();

  for (const tool of tools) {
    if (!isToolPermittedByScope(scope, tool)) {
      hiddenByScope.add(tool.mcpName);
      continue;
    }
    if (!toolsetSet.has(tool.toolset)) {
      hiddenByToolset.add(tool.mcpName);
      continue;
    }
    visible.push(tool);
  }

  return { visible, hiddenByScope, hiddenByToolset };
}
