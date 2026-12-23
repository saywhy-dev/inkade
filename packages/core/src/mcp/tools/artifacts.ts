import { z } from "zod";
import { ID_PREFIXES, documentArtifactIdSchema, documentIdSchema } from "../../ids.ts";
import {
  ARTIFACT_HTML_MAX_BYTES,
  ARTIFACT_MAX_HEIGHT_PX,
  ARTIFACT_MIN_HEIGHT_PX,
  artifactCapabilitiesSchema,
  artifactSourcesArraySchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

/**
 * Strict handler-boundary schema for `upsert_document_artifact` separating create vs. optimistic-locked update
 * while keeping the exported MCP tool `inputSchema` flat for broad host JSON-Schema compatibility.
 */
export const upsertDocumentArtifactStrictSchema = z.union([
  z.object({
    artifactId: z.undefined().optional(),
    ifMatchSha256: z.string().trim().min(1).optional(),
    documentId: documentIdSchema,
    title: z.string().trim().min(1).max(300),
    htmlSource: z.string().min(1).max(ARTIFACT_HTML_MAX_BYTES * 2),
    capabilities: artifactCapabilitiesSchema.optional(),
    sources: artifactSourcesArraySchema.optional(),
    fallbackMarkdown: z.string().trim().min(1).max(200000),
    heightPx: z.number().int().min(ARTIFACT_MIN_HEIGHT_PX).max(ARTIFACT_MAX_HEIGHT_PX).optional(),
    appendFenceToDocument: z.boolean().optional(),
  }),
  z.object({
    artifactId: documentArtifactIdSchema,
    ifMatchSha256: z.string().trim().min(1),
    documentId: documentIdSchema.optional(),
    title: z.string().trim().min(1).max(300).optional(),
    htmlSource: z.string().min(1).max(ARTIFACT_HTML_MAX_BYTES * 2).optional(),
    capabilities: artifactCapabilitiesSchema.optional(),
    sources: artifactSourcesArraySchema.optional(),
    fallbackMarkdown: z.string().trim().min(1).max(200000).optional(),
    heightPx: z.number().int().min(ARTIFACT_MIN_HEIGHT_PX).max(ARTIFACT_MAX_HEIGHT_PX).optional(),
    appendFenceToDocument: z.boolean().optional(),
  }),
]);
export type UpsertDocumentArtifactStrictInput = z.infer<typeof upsertDocumentArtifactStrictSchema>;

export const ARTIFACTS_MCP_TOOL_DEFINITIONS = {
  validate_document_artifact: defineToolDefinition({
    mcpName: "validate_document_artifact",
    title: "Validate Artifact HTML",
    toolset: MCP_TOOLSETS.byKey.Artifacts,
    description: "Pre-flight check artifact HTML against 512 KiB cap, CSP, `<title>`, and capabilities.",
    whenToUse: "Validate single-file HTML before calling `upsert_document_artifact`.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    requiredEntityTypes: ["document_artifact", "document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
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
    toolset: MCP_TOOLSETS.byKey.Artifacts,
    description:
      "Create an interactive HTML artifact on `documentId`, or update `artifactId` with optimistic `ifMatchSha256`.",
    whenToUse: "Embed or revise an interactive calculator, chart, or visual widget in an article.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["document_artifact", "document"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    strictInputSchema: upsertDocumentArtifactStrictSchema,
    inputShape: {
      artifactId: documentArtifactIdSchema
        .optional()
        .describe(`Artifact ID (${ID_PREFIXES.documentArtifact}_*) to update; omit to create.`),
      ifMatchSha256: z.string().trim().min(1).optional().describe("Latest sha256 (required when updating)."),
      documentId: documentIdSchema
        .optional()
        .describe(`Target doc ID (${ID_PREFIXES.document}_*; required on create).`),
      title: z.string().trim().min(1).max(300).optional().describe("Artifact title (required on create)."),
      htmlSource: z
        .string()
        .min(1)
        .max(ARTIFACT_HTML_MAX_BYTES * 2)
        .optional()
        .describe("HTML <=512KiB (required on create)."),
      capabilities: artifactCapabilitiesSchema.optional().describe("Sandbox capabilities."),
      sources: artifactSourcesArraySchema.optional().describe("Authorized data sources."),
      fallbackMarkdown: z
        .string()
        .trim()
        .min(1)
        .max(200000)
        .optional()
        .describe("Static fallback (required on create)."),
      heightPx: z
        .number()
        .int()
        .min(ARTIFACT_MIN_HEIGHT_PX)
        .max(ARTIFACT_MAX_HEIGHT_PX)
        .optional()
        .describe("Iframe height px."),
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
} as const;
