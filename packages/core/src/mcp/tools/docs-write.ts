import { z } from "zod";
import { ID_PREFIXES, documentIdSchema, templateIdSchema, threadBindingIdSchema } from "../../ids.ts";
import {
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  PATCH_MODES,
  dailyDateSchema,
  documentIconSchema,
  documentKindSchema,
  documentStatusSchema,
  scaffoldSectionInputSchema,
  sectionPatchModeSchema,
} from "../../types/index.ts";
import { mcpDocumentRefSchema, mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

const DOCUMENT_KINDS_LABEL = DOCUMENT_KINDS.values.map((k) => `'${k}'`).join("|");
const DOCUMENT_STATUSES_LABEL = DOCUMENT_STATUSES.values.map((s) => `'${s}'`).join("|");
const PATCH_MODES_LABEL = PATCH_MODES.values.map((m) => `'${m}'`).join("|");

export const DOCS_WRITE_MCP_TOOL_DEFINITIONS = {
  upsert_document: defineToolDefinition({
    mcpName: "upsert_document",
    title: "Upsert Document",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description:
      "Idempotently create or update a document by `documentId` or `(spaceId, slug)`; returns a compact receipt.",
    whenToUse:
      "Create a doc, update by ID, or idempotently sync by `(spaceId, slug)`. Prefer `patch_document_section` for partial edits.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      documentId: documentIdSchema
        .optional()
        .describe(`Existing doc ID (${ID_PREFIXES.document}_*) to update directly.`),
      spaceId: mcpSpaceRefSchema.optional(),
      kind: documentKindSchema.optional().describe(`Kind on create: ${DOCUMENT_KINDS_LABEL}.`),
      title: z.string().trim().max(300).optional().describe("Document title."),
      icon: documentIconSchema.nullable().optional().describe("Optional emoji or short icon token (<= 32 chars)."),
      docStatus: documentStatusSchema
        .nullable()
        .optional()
        .describe(`Lifecycle status (${DOCUMENT_STATUSES_LABEL}) or null.`),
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
      properties: mcpGenericRecordSchema.nullable().optional().describe("Property schema map."),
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
    toolset: MCP_TOOLSETS.byKey.Docs,
    description:
      "Create an article skeleton with `inkade-pending` placeholders for progressive section authoring.",
    whenToUse: "Publish report outline first, then fill each block via `patch_document_section(targetPendingId)`.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema,
      title: z.string().trim().min(1).max(300).describe("Article title."),
      slug: z.string().trim().min(1).max(160).optional().describe("Optional URL-safe slug."),
      introMarkdown: z.string().optional().describe("Intro Markdown before first section."),
      tags: z.array(z.string().trim().min(1)).default([]).describe("Tags (no '#')."),
      bindingId: threadBindingIdSchema
        .optional()
        .describe(`Linked ADE thread binding ID (${ID_PREFIXES.threadBinding}_*).`),
      properties: mcpGenericRecordSchema.nullable().optional().describe("Entity property schema properties."),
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
    toolset: MCP_TOOLSETS.byKey.Docs,
    description:
      "Surgically patch one heading (`headingPath`) or replace an `inkade-pending` block (`targetPendingId`); returns compact receipt.",
    whenToUse: "Preferred edit tool for long articles and scaffolded pending blocks.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    openWorldHint: false,
    inputShape: {
      documentId: mcpDocumentRefSchema,
      headingPath: z
        .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
        .optional()
        .describe("Heading title or nested path (e.g. ['Findings', 'Pricing'])."),
      targetPendingId: z.string().trim().min(1).max(120).optional().describe("Target pending block ID."),
      mode: sectionPatchModeSchema.default("replace").describe(`Patch mode: ${PATCH_MODES_LABEL} (default 'replace').`),
      markdown: z.string().describe("Markdown content to write into the section."),
      createIfMissing: z.boolean().default(false).describe("Append new heading if missing (default false)."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock version."),
      changeSummary: z.string().trim().max(500).nullable().optional().describe("Revision diff summary."),
      returnContent: z.boolean().default(false).describe("Echo full `contentMarkdown` (default false)."),
    },
    refineInput: (schema) =>
      schema.superRefine((val, ctx) => {
        if (!val.targetPendingId && !val.headingPath) {
          ctx.addIssue({
            code: "custom",
            path: ["headingPath"],
            message: "Either targetPendingId or headingPath must be provided",
          });
        }
      }),
    outputShape: {
      document: mcpGenericRecordSchema,
    },
  }),

  trash_document: defineToolDefinition({
    mcpName: "trash_document",
    title: "Trash Document",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description: "Move an authorized document to trash (reversible soft delete).",
    whenToUse: "Soft-delete an obsolete document without permanent loss.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Remove,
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

  clip_url: defineToolDefinition({
    mcpName: "clip_url",
    title: "Clip Web URL",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description: "Fetch and extract a public HTTP(S) URL into a clean Markdown clip document.",
    whenToUse: "Save a web reference URL cleanly with optional image mirroring.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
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

  create_from_template: defineToolDefinition({
    mcpName: "create_from_template",
    title: "Create from Template",
    toolset: MCP_TOOLSETS.byKey.Docs,
    description: "Instantiate a document or populate a Daily outline from a saved template.",
    whenToUse: `Create standardized specs, reports, or daily structures from a \`${ID_PREFIXES.template}_*\` template.`,
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    openWorldHint: false,
    inputShape: {
      templateId: templateIdSchema.describe(`Template ID (${ID_PREFIXES.template}_*).`),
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
} as const;
