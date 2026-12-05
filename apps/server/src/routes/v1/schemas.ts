import { z } from "zod";
import {
  adeKindSchema,
  adeThreadStatusSchema,
  asBriefingJobId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  briefingRunStatusSchema,
  bridgeSessionStatusSchema,
  documentKindSchema,
  searchQueryInputSchema,
  templateIdSchema,
} from "@inkade/core";

const emptyStringToUndefined = (val: unknown) =>
  typeof val === "string" && val.trim().length === 0 ? undefined : val;

export const booleanQuerySchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

export const listSpacesQuerySchema = z.object({
  includeArchived: booleanQuerySchema.optional(),
});

export const listDocumentsQuerySchema = z.object({
  spaceId: z.string().min(1).transform(asSpaceId).optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().min(1).optional(),
  pinnedOnly: booleanQuerySchema.optional(),
  includeTrashed: booleanQuerySchema.optional(),
  trashedOnly: booleanQuerySchema.optional(),
  unreadOnly: booleanQuerySchema.optional(),
  q: z.preprocess(emptyStringToUndefined, z.string().trim().min(1).max(300).optional()),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const deleteDocumentQuerySchema = z.object({
  hard: booleanQuerySchema.optional(),
});

export const exportDocumentQuerySchema = z.object({
  format: z.enum(["markdown", "md", "docx"]).default("markdown"),
});

export const revisionDiffQuerySchema = z.object({
  from: z.coerce.number().int().positive(),
  to: z.coerce.number().int().positive(),
});

export const listThreadBindingsQuerySchema = z.object({
  documentId: z.string().min(1).transform(asDocumentId).optional(),
  nodeId: z.string().min(1).transform(asOutlineNodeId).optional(),
  status: adeThreadStatusSchema.optional(),
});

export const searchRouteQuerySchema = z.object({
  q: searchQueryInputSchema.shape.q,
  spaceId: z.string().min(1).transform(asSpaceId).optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const rolloverOutlineNodesBodySchema = z.object({
  fromDocumentId: z.string().min(1).transform(asDocumentId),
  toDocumentId: z.string().min(1).transform(asDocumentId),
});

export const promoteOutlineNodeBodySchema = z.object({
  documentId: z.string().min(1).transform(asDocumentId).optional(),
  targetSpaceId: z.string().min(1).transform(asSpaceId),
  title: z.string().trim().min(1).max(300).optional(),
  tags: z.array(z.string().trim().min(1)).optional(),
  keepLinkInNode: z.boolean().optional(),
});

export const setupOwnerBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(200),
});

export const attachmentJsonBodySchema = z.object({
  documentId: z.string().min(1).transform(asDocumentId).nullable().optional(),
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(160).default("application/octet-stream"),
  contentBase64: z.string().min(1),
  extractedText: z.string().max(200_000).optional(),
});

export const attachmentExtractTextBodySchema = z.object({
  extractedText: z.string().max(200_000),
});

export const listAttachmentsQuerySchema = z.object({
  documentId: z.string().min(1).transform(asDocumentId).optional(),
  orphanOnly: booleanQuerySchema.optional(),
});

export const documentGraphQuerySchema = z.object({
  depth: z.coerce.number().int().min(1).max(2).default(2),
});

export const relatedDocumentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const listTemplatesQuerySchema = z.object({
  kind: documentKindSchema.optional(),
});

export const listShareLinksQuerySchema = z.object({
  documentId: z.string().min(1).transform(asDocumentId).optional(),
});

export const spaceSchemaQuerySchema = z.object({
  templateId: templateIdSchema.optional(),
});

export const listBridgeSessionsQuerySchema = z.object({
  status: bridgeSessionStatusSchema.optional(),
  harnessName: z.string().trim().min(1).max(120).optional(),
  adeKind: adeKindSchema.optional(),
  includeOffline: booleanQuerySchema.optional(),
});

export const waitWakeEventsQuerySchema = z.object({
  adeKind: adeKindSchema.optional(),
  externalThreadId: z.string().trim().min(1).max(300).optional(),
  workspacePath: z.string().trim().min(1).max(1000).optional(),
  bindingId: z.string().min(1).transform(asThreadBindingId).optional(),
  documentId: z.string().min(1).transform(asDocumentId).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  timeoutMs: z.coerce.number().int().min(0).max(30000).optional(),
  markDelivered: booleanQuerySchema.optional(),
});

export const booleanFlagQuerySchema = z
  .enum(["true", "false", "1", "0"])
  .transform((value) => value === "true" || value === "1");

export const outlineNodeSearchQuerySchema = z.object({
  q: z.string().default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const readContextPackQuerySchema = z.object({
  maxTokens: z.preprocess(emptyStringToUndefined, z.coerce.number().int().positive().optional()),
});

export const listAuditBatchesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(20),
});

export const getThreadBindingQuerySchema = z.object({
  consumeSteering: z.preprocess(emptyStringToUndefined, booleanFlagQuerySchema.optional()),
});

export const listCommentThreadsQuerySchema = z.object({
  status: z.enum(["open", "resolved", "all"]).default("all"),
});

export const runBriefingJobQuerySchema = z.object({
  simulateError: z.preprocess(emptyStringToUndefined, z.string().trim().min(1).optional()),
});

export const listBriefingRunsQuerySchema = z.object({
  jobId: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).transform(asBriefingJobId).optional(),
  ),
  status: z.preprocess(emptyStringToUndefined, briefingRunStatusSchema.optional()),
  undismissedOnly: z.preprocess(emptyStringToUndefined, booleanFlagQuerySchema.optional()),
  limit: z.preprocess(emptyStringToUndefined, z.coerce.number().int().positive().max(200).optional()),
  offset: z.preprocess(emptyStringToUndefined, z.coerce.number().int().min(0).optional()),
});

export const multipartTagsFieldSchema = z.preprocess((raw) => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const tags = parsed.map((v) => String(v).trim()).filter(Boolean);
        return tags.length > 0 ? tags : undefined;
      }
    } catch {
      // Fall back to delimited tokens
    }
  }
  const tags = trimmed
    .split(/[,\s]+/)
    .map((t) => t.trim().replace(/^#+/, ""))
    .filter(Boolean);
  return tags.length > 0 ? tags : undefined;
}, z.array(z.string()).optional());
