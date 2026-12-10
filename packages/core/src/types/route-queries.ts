import { z } from "zod";
import {
  apiTokenIdSchema,
  attachmentIdSchema,
  auditBatchIdSchema,
  auditLogIdSchema,
  briefingJobIdSchema,
  briefingRunIdSchema,
  contextPackIdSchema,
  documentArtifactIdSchema,
  documentAssetIdSchema,
  documentIdSchema,
  highlightIdSchema,
  ingestWebhookIdSchema,
  outlineNodeIdSchema,
  pdfAnnotationIdSchema,
  projectRuleIdSchema,
  publicSiteIdSchema,
  rssFeedIdSchema,
  savedViewIdSchema,
  shareLinkIdSchema,
  singleIdParamSchema,
  spaceIdSchema,
  templateIdSchema,
  threadBindingIdSchema,
  wakeEventIdSchema,
} from "../ids.ts";
import { coercedBooleanSchema, emptyStringToUndefined } from "../normalizers.ts";
import { bridgeSessionStatusSchema } from "../wake.ts";
import { briefingRunStatusSchema } from "./briefing.ts";
import { adeKindSchema, adeThreadStatusSchema, documentKindSchema } from "./common.ts";
import { searchQueryInputSchema } from "./search.ts";

export const optionalBooleanQuerySchema = z.preprocess(
  emptyStringToUndefined,
  coercedBooleanSchema.optional(),
);

export const listSpacesQuerySchema = z.object({
  includeArchived: optionalBooleanQuerySchema,
});

export const listDocumentsQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().min(1).optional(),
  pinnedOnly: optionalBooleanQuerySchema,
  includeTrashed: optionalBooleanQuerySchema,
  trashedOnly: optionalBooleanQuerySchema,
  unreadOnly: optionalBooleanQuerySchema,
  q: z.preprocess(emptyStringToUndefined, z.string().trim().min(1).max(300).optional()),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const deleteDocumentQuerySchema = z.object({
  hard: optionalBooleanQuerySchema,
});

export const exportDocumentQuerySchema = z.object({
  format: z.enum(["markdown", "md", "docx"]).default("markdown"),
});

export const revisionDiffQuerySchema = z.object({
  from: z.coerce.number().int().positive(),
  to: z.coerce.number().int().positive(),
});

export const listThreadBindingsQuerySchema = z.object({
  documentId: documentIdSchema.optional(),
  nodeId: outlineNodeIdSchema.optional(),
  status: adeThreadStatusSchema.optional(),
});

export const searchRouteQuerySchema = z.object({
  q: searchQueryInputSchema.shape.q,
  spaceId: spaceIdSchema.optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const rolloverOutlineNodesBodySchema = z.object({
  fromDocumentId: documentIdSchema,
  toDocumentId: documentIdSchema,
});

export const promoteOutlineNodeBodySchema = z.object({
  documentId: documentIdSchema.optional(),
  targetSpaceId: spaceIdSchema,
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
  documentId: documentIdSchema.nullable().optional(),
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(160).default("application/octet-stream"),
  contentBase64: z.string().min(1),
  extractedText: z.string().max(200_000).optional(),
});

export const attachmentExtractTextBodySchema = z.object({
  extractedText: z.string().max(200_000),
});

export const listAttachmentsQuerySchema = z.object({
  documentId: documentIdSchema.optional(),
  orphanOnly: optionalBooleanQuerySchema,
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
  documentId: documentIdSchema.optional(),
});

export const spaceSchemaQuerySchema = z.object({
  templateId: templateIdSchema.optional(),
});

export const listBridgeSessionsQuerySchema = z.object({
  status: bridgeSessionStatusSchema.optional(),
  harnessName: z.string().trim().min(1).max(120).optional(),
  adeKind: adeKindSchema.optional(),
  includeOffline: optionalBooleanQuerySchema,
});

export const waitWakeEventsQuerySchema = z.object({
  adeKind: adeKindSchema.optional(),
  externalThreadId: z.string().trim().min(1).max(300).optional(),
  workspacePath: z.string().trim().min(1).max(1000).optional(),
  bindingId: threadBindingIdSchema.optional(),
  documentId: documentIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  timeoutMs: z.coerce.number().int().min(0).max(30000).optional(),
  markDelivered: optionalBooleanQuerySchema,
});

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
  consumeSteering: optionalBooleanQuerySchema,
});

export const listCommentThreadsQuerySchema = z.object({
  status: z.enum(["open", "resolved", "all"]).default("all"),
});

export const runBriefingJobQuerySchema = z.object({
  simulateError: z.preprocess(emptyStringToUndefined, z.string().trim().min(1).optional()),
});

export const listBriefingRunsQuerySchema = z.object({
  jobId: z.preprocess(emptyStringToUndefined, briefingJobIdSchema.optional()),
  status: z.preprocess(emptyStringToUndefined, briefingRunStatusSchema.optional()),
  undismissedOnly: optionalBooleanQuerySchema,
  limit: z.preprocess(emptyStringToUndefined, z.coerce.number().int().positive().max(200).optional()),
  offset: z.preprocess(emptyStringToUndefined, z.coerce.number().int().min(0).optional()),
});

export const documentIdParamSchema = singleIdParamSchema(documentIdSchema);
export const docIdParamSchema = z.object({ docId: documentIdSchema });
export const documentRevisionRestoreParamSchema = z.object({
  id: documentIdSchema,
  version: z.coerce.number().int().positive(),
});
export const spaceIdParamSchema = singleIdParamSchema(spaceIdSchema);
export const outlineNodeIdParamSchema = singleIdParamSchema(outlineNodeIdSchema);
export const highlightIdParamSchema = singleIdParamSchema(highlightIdSchema);
export const documentArtifactIdParamSchema = singleIdParamSchema(documentArtifactIdSchema);
export const attachmentIdParamSchema = singleIdParamSchema(attachmentIdSchema);
export const apiTokenIdParamSchema = singleIdParamSchema(apiTokenIdSchema);
export const projectRuleIdParamSchema = singleIdParamSchema(projectRuleIdSchema);
export const auditLogIdParamSchema = singleIdParamSchema(auditLogIdSchema);
export const auditBatchIdParamSchema = z.object({ batchId: auditBatchIdSchema });
export const briefingJobIdParamSchema = singleIdParamSchema(briefingJobIdSchema);
export const briefingRunIdParamSchema = z.object({ runId: briefingRunIdSchema });
export const contextPackIdParamSchema = singleIdParamSchema(contextPackIdSchema);
export const contextPackSlugParamSchema = z.object({ slug: z.string().trim().min(1) });
export const rssFeedIdParamSchema = singleIdParamSchema(rssFeedIdSchema);
export const ingestWebhookIdParamSchema = singleIdParamSchema(ingestWebhookIdSchema);
export const webhookTokenParamSchema = z.object({ webhookToken: z.string().trim().min(1) });
export const documentAssetParamSchema = z.object({ assetId: documentAssetIdSchema });
export const pdfAnnotationParamSchema = z.object({
  assetId: documentAssetIdSchema,
  annotationId: pdfAnnotationIdSchema,
});
export const shareLinkIdParamSchema = singleIdParamSchema(shareLinkIdSchema);
export const templateIdParamSchema = singleIdParamSchema(templateIdSchema);
export const savedViewIdParamSchema = singleIdParamSchema(savedViewIdSchema);
export const publicSiteIdParamSchema = singleIdParamSchema(publicSiteIdSchema);
export const threadBindingIdParamSchema = singleIdParamSchema(threadBindingIdSchema);
export const wakeEventIdParamSchema = singleIdParamSchema(wakeEventIdSchema);
export const publicShareTokenParamSchema = z.object({ token: z.string().trim().min(1) });
export const publicShareAttachmentParamSchema = z.object({
  token: z.string().trim().min(1),
  id: attachmentIdSchema,
});
export const publicSiteSlugParamSchema = z.object({ slug: z.string().trim().min(1) });
export const publicSiteDocSlugParamSchema = z.object({
  slug: z.string().trim().min(1),
  docSlug: z.string().trim().min(1),
});
export const publicSiteAttachmentParamSchema = z.object({
  slug: z.string().trim().min(1),
  docSlug: z.string().trim().min(1),
  id: attachmentIdSchema,
});
