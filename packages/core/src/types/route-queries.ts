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
  entityCommentIdSchema,
  entityPropertySchemaIdSchema,
  focusSessionIdSchema,
  ingestWebhookIdSchema,
  linkIdSchema,
  outlineNodeIdSchema,
  pdfAnnotationIdSchema,
  projectIdSchema,
  projectMilestoneIdSchema,
  projectRuleIdSchema,
  publicSiteIdSchema,
  rssFeedIdSchema,
  savedViewIdSchema,
  shareLinkIdSchema,
  singleIdParamSchema,
  spaceIdSchema,
  taskIdSchema,
  taskReminderIdSchema,
  templateIdSchema,
  threadBindingIdSchema,
  trashGenerationSchema,
  wakeEventIdSchema,
  workflowStateIdSchema,
} from "../ids.ts";
import {
  coercedBooleanSchema,
  emptyStringToUndefined,
  httpQueryBooleanSchema,
} from "../normalizers.ts";
import { parseHttpQueryCsvItems } from "../normalizers-pure.ts";
import { CAPTURE_ORIGIN_GROUPS, CAPTURE_SOURCES } from "../contracts/capture-source-pure.ts";
import { briefingRunStatusSchema } from "./briefing.ts";
import {
  adeKindSchema,
  adeThreadStatusSchema,
  COMMENT_STATUS_FILTERS,
  documentKindSchema,
  sortDirectionSchema,
} from "./common.ts";
import { LIBRARY_PROJECTION_SORT_FIELDS } from "../projections/library-projection.ts";
import { BRIDGE_SESSION_STATUSES } from "../wake.ts";
import { objectBlobRoleSchema, openEntityTypeSchema } from "../open-objects/types.ts";
import { projectStatusSchema } from "./project.ts";
import { propertySchemaScopeTypeSchema } from "./property-schema.ts";
import { searchQueryInputSchema } from "./search.ts";
import { contentTrustTierSchema } from "./trust.ts";
import { workflowScopeTypeSchema } from "./workflow.ts";

export const optionalBooleanQuerySchema = z.preprocess(
  emptyStringToUndefined,
  coercedBooleanSchema.optional(),
);

export const listSpacesQuerySchema = z.object({
  includeArchived: optionalBooleanQuerySchema,
});

export const listProjectsQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  status: projectStatusSchema.optional(),
  includeArchived: optionalBooleanQuerySchema,
});

export const listWorkflowStatesQuerySchema = z.object({
  scopeType: workflowScopeTypeSchema.optional(),
  scopeId: z.string().trim().min(1).max(128).optional(),
});

export const listDocumentsQuerySchema = z
  .object({
    spaceId: spaceIdSchema.optional(),
    kind: documentKindSchema.optional(),
    trustTier: contentTrustTierSchema.optional(),
    tag: z.string().min(1).optional(),
    pinnedOnly: httpQueryBooleanSchema.optional(),
    includeTrashed: httpQueryBooleanSchema.optional(),
    trashedOnly: httpQueryBooleanSchema.optional(),
    unreadOnly: httpQueryBooleanSchema.optional(),
    captureSource: z.enum(CAPTURE_SOURCES.values).optional(),
    captureOriginGroup: z.enum(CAPTURE_ORIGIN_GROUPS.values).optional(),
    sortBy: z.enum(LIBRARY_PROJECTION_SORT_FIELDS.values).optional(),
    sortDir: sortDirectionSchema.optional(),
    q: z.preprocess(emptyStringToUndefined, z.string().trim().min(1).max(300).optional()),
    cursor: z.string().trim().min(1).max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  })
  .strict();

export const deleteTaskQuerySchema = z.object({
  hard: optionalBooleanQuerySchema,
});

const softDeleteDocumentQuerySchema = z
  .object({
    hard: httpQueryBooleanSchema.pipe(z.literal(false)).optional(),
    expectedTrashGeneration: z.never().optional(),
  })
  .strict();

const hardDeleteDocumentQuerySchema = z
  .object({
    hard: httpQueryBooleanSchema.pipe(z.literal(true)),
    expectedTrashGeneration: trashGenerationSchema,
  })
  .strict();

export const deleteDocumentQuerySchema = z.union([
  softDeleteDocumentQuerySchema,
  hardDeleteDocumentQuerySchema,
]);

export const exportDocumentQuerySchema = z.object({
  format: z.enum(["markdown", "md", "docx"]).default("markdown"),
});

export const listRevisionsQuerySchema = z
  .object({
    cursor: z.string().trim().min(1).max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

export const revisionDiffQuerySchema = z.object({
  from: z.coerce.number().int().positive(),
  to: z.coerce.number().int().positive(),
});

export const listThreadBindingsQuerySchema = z.object({
  targetType: openEntityTypeSchema.optional(),
  targetId: z.string().trim().min(1).max(160).optional(),
  spaceId: spaceIdSchema.optional(),
  status: adeThreadStatusSchema.optional(),
});

export const searchRouteQuerySchema = z.object({
  q: searchQueryInputSchema.shape.q,
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  entityType: openEntityTypeSchema.optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().min(1).optional(),
  allowedTrustTiers: z.preprocess(
    parseHttpQueryCsvItems,
    z.array(contentTrustTierSchema).max(5).optional(),
  ),
  cursor: z.string().trim().min(1).max(1024).optional(),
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
  entityType: openEntityTypeSchema.optional(),
  entityId: z.string().trim().min(1).max(160).optional(),
  role: objectBlobRoleSchema.optional(),
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(160).default("application/octet-stream"),
  contentBase64: z.string().min(1),
  extractedText: z.string().max(200_000).optional(),
});

export const attachmentExtractTextBodySchema = z.object({
  extractedText: z.string().max(200_000),
});

export const listAttachmentsQuerySchema = z
  .object({
    entityType: openEntityTypeSchema.optional(),
    entityId: z.string().trim().min(1).max(160).optional(),
    orphanOnly: optionalBooleanQuerySchema,
  })
  .superRefine((data, ctx) => {
    const hasEntityType = data.entityType !== undefined;
    const hasEntityId = data.entityId !== undefined;
    if (hasEntityType !== hasEntityId) {
      ctx.addIssue({
        code: "custom",
        path: [hasEntityType ? "entityId" : "entityType"],
        message: "entityType and entityId must be provided together",
      });
    }
    if (data.orphanOnly === true && (hasEntityType || hasEntityId)) {
      ctx.addIssue({
        code: "custom",
        path: ["orphanOnly"],
        message: "orphanOnly cannot be combined with entityType/entityId filters",
      });
    }
  });

export const cleanupOrphansBodySchema = z.object({
  attachmentIds: z.array(attachmentIdSchema).max(500).optional(),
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

export const entityPropertySchemaQuerySchema = z.object({
  entityType: openEntityTypeSchema.optional(),
  scopeType: propertySchemaScopeTypeSchema.optional(),
  scopeId: z.string().trim().min(1).max(128).optional(),
});

export const listBridgeSessionsQuerySchema = z.object({
  status: z.enum(BRIDGE_SESSION_STATUSES.values).optional(),
  harnessName: z.string().trim().min(1).max(120).optional(),
  adeKind: adeKindSchema.optional(),
  includeOffline: optionalBooleanQuerySchema,
});

export const waitWakeEventsQuerySchema = z.object({
  adeKind: adeKindSchema.optional(),
  externalThreadId: z.string().trim().min(1).max(300).optional(),
  workspacePath: z.string().trim().min(1).max(1000).optional(),
  bindingId: threadBindingIdSchema.optional(),
  targetType: openEntityTypeSchema.optional(),
  targetId: z.string().trim().min(1).max(160).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  timeoutMs: z.coerce.number().int().min(0).max(30_000).optional(),
  markDelivered: optionalBooleanQuerySchema,
});

export const outlineNodeSearchQuerySchema = z.object({
  q: z.string().default(""),
  cursor: z.string().trim().min(1).max(1024).optional(),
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
  status: z.enum(COMMENT_STATUS_FILTERS.values).default(COMMENT_STATUS_FILTERS.byKey.All),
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
export const taskIdParamSchema = singleIdParamSchema(taskIdSchema);
export const projectIdParamSchema = singleIdParamSchema(projectIdSchema);
export const milestoneIdParamSchema = singleIdParamSchema(projectMilestoneIdSchema);
export const workflowStateIdParamSchema = singleIdParamSchema(workflowStateIdSchema);
export const taskReminderIdParamSchema = singleIdParamSchema(taskReminderIdSchema);
export const focusSessionIdParamSchema = singleIdParamSchema(focusSessionIdSchema);
export const entityLinkIdParamSchema = singleIdParamSchema(linkIdSchema);
export const entityCommentIdParamSchema = singleIdParamSchema(entityCommentIdSchema);
export const entityPropertySchemaIdParamSchema = singleIdParamSchema(entityPropertySchemaIdSchema);
export const outlineNodeIdParamSchema = singleIdParamSchema(outlineNodeIdSchema);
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
