import { z } from "zod";
import {
  attachmentIdSchema,
  documentAssetIdSchema,
  documentIdSchema,
  entityAttachmentIdSchema,
  entityCommentIdSchema,
  entityPropertySchemaIdSchema,
  entityTagIdSchema,
  linkIdSchema,
  outlineNodeIdSchema,
  pdfAnnotationIdSchema,
  projectIdSchema,
  projectMilestoneIdSchema,
  savedViewIdSchema,
  spaceIdSchema,
  taskIdSchema,
  templateIdSchema,
  workflowStateIdSchema,
} from "../ids.ts";
import { normalizedTagSchema } from "../normalizers.ts";
import { userPreferencesPatchSchema } from "../preferences.ts";
import { entityAttachmentRoleSchema } from "../types/attachment.ts";
import { dailyDateSchema, entityRefSchema, entityTypeSchema } from "../types/common.ts";
import {
  createDocumentInputSchema,
  documentIconSchema,
  documentStatusSchema,
  documentTriagePatchSchema,
} from "../types/document.ts";
import {
  createEntityCommentInputSchema,
  updateEntityCommentInputSchema,
} from "../types/entity-comment.ts";
import {
  createEntityLinkInputSchema,
  updateEntityLinkInputSchema,
} from "../types/entity-link.ts";
import {
  outlineBatchCreateOpSchema,
  outlineBatchDeleteOpSchema,
  outlineBatchMoveOpSchema,
  outlineBatchUpdateOpSchema,
  outlineOrderKeySchema,
} from "../types/outline.ts";
import {
  createPdfAnnotationInputSchema,
  updatePdfAnnotationInputSchema,
} from "../types/pdf.ts";
import {
  createMilestoneInputSchema,
  createProjectInputSchema,
  updateMilestoneInputSchema,
  updateProjectInputSchema,
} from "../types/project.ts";
import {
  entityPropertySchemaFieldsArraySchema,
  propertySchemaScopeTypeSchema,
} from "../types/property-schema.ts";
import {
  createSavedViewInputSchema,
  updateSavedViewInputSchema,
} from "../types/saved-view.ts";
import { createSpaceInputSchema, updateSpaceInputSchema } from "../types/space.ts";
import {
  SYNC_CHECKSUM_BUCKET_COUNT,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_MUTATION_STATUSES,
  SYNC_PULL_MODES,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
} from "../types/sync.ts";
import { upsertWorkspaceTagInputSchema } from "../types/tag.ts";
import { createTaskInputSchema, updateTaskInputSchema } from "../types/task.ts";
import {
  createDocumentTemplateInputSchema,
  updateDocumentTemplateInputSchema,
} from "../types/template.ts";
import {
  createWorkflowStateInputSchema,
  updateWorkflowStateInputSchema,
} from "../types/workflow.ts";
import { SYNC_REBOOTSTRAP_REASONS } from "./protocol.ts";

export const syncEntityTypeSchema = z.enum(SYNC_ENTITY_TYPES);
export const syncPullModeSchema = z.enum(SYNC_PULL_MODES);
export const syncMutationStatusSchema = z.enum(SYNC_MUTATION_STATUSES);

const boundedEntityIdSchema = z.string().trim().min(1).max(160);
const sha256HexSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{64}$/i, "Expected 64-character hex SHA-256");

const syncOutlineBatchOperationSchema = z.discriminatedUnion("op", [
  outlineBatchCreateOpSchema.extend({
    id: outlineNodeIdSchema.optional(),
    explicitOrderKey: outlineOrderKeySchema.optional(),
  }),
  outlineBatchUpdateOpSchema,
  outlineBatchMoveOpSchema.extend({
    explicitOrderKey: outlineOrderKeySchema.optional(),
  }),
  outlineBatchDeleteOpSchema,
]) as unknown as z.ZodType<SyncOutlineBatchOperation>;

const syncDailyAppendInputSchema = z.object({
  contentMarkdown: z.string(),
  noteMarkdown: z.string().optional(),
  checked: z.boolean().nullable().optional(),
  collapsed: z.boolean().optional(),
  parentNodeId: outlineNodeIdSchema.nullable().optional(),
  orderKey: outlineOrderKeySchema.optional(),
  embeddedEntity: entityRefSchema.nullable().optional(),
});

export const syncMutationOpSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("document.create"),
    entityId: documentIdSchema,
    dailyDate: dailyDateSchema.optional(),
    referencedAttachmentIds: z.array(attachmentIdSchema).max(500).optional(),
    contentBlobSha256: sha256HexSchema.optional(),
    input: createDocumentInputSchema,
  }),
  z.object({
    kind: z.literal("document.update_content"),
    entityId: documentIdSchema,
    baseVersion: z.number().int().min(0),
    contentMarkdown: z.string().optional(),
    contentBlobSha256: sha256HexSchema.optional(),
    contentSha256: sha256HexSchema,
    referencedAttachmentIds: z.array(attachmentIdSchema).max(500).optional(),
  }),
  z.object({
    kind: z.literal("document.patch_meta"),
    entityId: documentIdSchema,
    patch: z.object({
      title: z.string().trim().max(300).optional(),
      icon: documentIconSchema.nullable().optional(),
      docStatus: documentStatusSchema.nullable().optional(),
      spaceId: spaceIdSchema.optional(),
      pinned: z.boolean().optional(),
      addTags: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
      removeTags: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
      propertiesPatch: z.record(z.string(), z.unknown()).optional(),
      triagePatch: documentTriagePatchSchema.optional(),
      syncBacklinks: z.boolean().optional(),
    }),
  }),
  z.object({
    kind: z.literal("document.trash"),
    entityId: documentIdSchema,
  }),
  z.object({
    kind: z.literal("document.restore"),
    entityId: documentIdSchema,
  }),
  z.object({
    kind: z.literal("outline.batch"),
    entityId: documentIdSchema,
    dailyDate: dailyDateSchema.optional(),
    operations: z.array(syncOutlineBatchOperationSchema).min(1).max(500),
  }),
  z.object({
    kind: z.literal("daily.append"),
    entityId: boundedEntityIdSchema,
    date: dailyDateSchema,
    nodeId: outlineNodeIdSchema,
    input: syncDailyAppendInputSchema,
  }),
  z.object({
    kind: z.literal("task.create"),
    entityId: taskIdSchema,
    input: createTaskInputSchema,
  }),
  z.object({
    kind: z.literal("task.update"),
    entityId: taskIdSchema,
    baseVersion: z.number().int().min(0).optional(),
    patch: updateTaskInputSchema,
  }),
  z.object({
    kind: z.literal("task.delete"),
    entityId: taskIdSchema,
    hard: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("project.create"),
    entityId: projectIdSchema,
    input: createProjectInputSchema,
  }),
  z.object({
    kind: z.literal("project.update"),
    entityId: projectIdSchema,
    baseVersion: z.number().int().min(0).optional(),
    patch: updateProjectInputSchema,
  }),
  z.object({
    kind: z.literal("project.delete"),
    entityId: projectIdSchema,
  }),
  z.object({
    kind: z.literal("project_milestone.upsert"),
    entityId: projectMilestoneIdSchema,
    projectId: projectIdSchema,
    input: z.union([createMilestoneInputSchema, updateMilestoneInputSchema]),
  }),
  z.object({
    kind: z.literal("project_milestone.delete"),
    entityId: projectMilestoneIdSchema,
    projectId: projectIdSchema,
  }),
  z.object({
    kind: z.literal("workflow_state.upsert"),
    entityId: workflowStateIdSchema,
    input: z.union([createWorkflowStateInputSchema, updateWorkflowStateInputSchema]),
  }),
  z.object({
    kind: z.literal("workflow_state.delete"),
    entityId: workflowStateIdSchema,
    fallbackStateId: workflowStateIdSchema,
  }),
  z.object({
    kind: z.literal("entity_comment.create"),
    entityId: entityCommentIdSchema,
    targetType: entityTypeSchema,
    targetId: boundedEntityIdSchema,
    spaceId: spaceIdSchema.optional(),
    input: createEntityCommentInputSchema,
  }),
  z.object({
    kind: z.literal("entity_comment.update"),
    entityId: entityCommentIdSchema,
    baseVersion: z.number().int().min(0).optional(),
    patch: updateEntityCommentInputSchema,
  }),
  z.object({
    kind: z.literal("entity_comment.delete"),
    entityId: entityCommentIdSchema,
  }),
  z.object({
    kind: z.literal("entity_link.create"),
    entityId: linkIdSchema,
    input: createEntityLinkInputSchema,
  }),
  z.object({
    kind: z.literal("entity_link.update"),
    entityId: linkIdSchema,
    baseVersion: z.number().int().min(0).optional(),
    patch: updateEntityLinkInputSchema,
  }),
  z.object({
    kind: z.literal("entity_link.delete"),
    entityId: linkIdSchema,
  }),
  z.object({
    kind: z.literal("tag.attach"),
    entityId: entityTagIdSchema,
    spaceId: spaceIdSchema.optional(),
    targetType: entityTypeSchema,
    targetId: boundedEntityIdSchema,
    tagKey: normalizedTagSchema,
  }),
  z.object({
    kind: z.literal("tag.detach"),
    entityId: entityTagIdSchema,
    targetType: entityTypeSchema,
    targetId: boundedEntityIdSchema,
    tagKey: normalizedTagSchema,
  }),
  z.object({
    kind: z.literal("attachment.bind_entity"),
    entityId: entityAttachmentIdSchema,
    attachmentId: attachmentIdSchema,
    targetType: entityTypeSchema,
    targetId: boundedEntityIdSchema,
    role: entityAttachmentRoleSchema,
  }),
  z.object({
    kind: z.literal("attachment.unbind_entity"),
    entityId: entityAttachmentIdSchema,
    attachmentId: attachmentIdSchema,
    targetType: entityTypeSchema,
    targetId: boundedEntityIdSchema,
  }),
  z.object({
    kind: z.literal("entity_property_schema.upsert"),
    entityId: entityPropertySchemaIdSchema,
    entityType: entityTypeSchema,
    scopeType: propertySchemaScopeTypeSchema,
    scopeId: z.string().trim().min(1).max(128).nullable().optional(),
    fields: entityPropertySchemaFieldsArraySchema,
  }),
  z.object({
    kind: z.literal("entity_property_schema.delete"),
    entityId: entityPropertySchemaIdSchema,
  }),
  z.object({
    kind: z.literal("space.upsert"),
    entityId: spaceIdSchema,
    input: z.union([createSpaceInputSchema, updateSpaceInputSchema]),
  }),
  z.object({
    kind: z.literal("space.archive"),
    entityId: spaceIdSchema,
    archived: z.boolean(),
  }),
  z.object({
    kind: z.literal("space.delete"),
    entityId: spaceIdSchema,
  }),
  z.object({
    kind: z.literal("document_template.upsert"),
    entityId: templateIdSchema,
    input: z.union([createDocumentTemplateInputSchema, updateDocumentTemplateInputSchema]),
  }),
  z.object({
    kind: z.literal("document_template.delete"),
    entityId: templateIdSchema,
  }),
  z.object({
    kind: z.literal("saved_view.upsert"),
    entityId: savedViewIdSchema,
    input: z.union([createSavedViewInputSchema, updateSavedViewInputSchema]),
  }),
  z.object({
    kind: z.literal("saved_view.delete"),
    entityId: savedViewIdSchema,
  }),
  z.object({
    kind: z.literal("preferences.patch"),
    entityId: boundedEntityIdSchema,
    patch: userPreferencesPatchSchema,
  }),
  z.object({
    kind: z.literal("pdf_annotation.upsert"),
    entityId: pdfAnnotationIdSchema,
    assetId: documentAssetIdSchema,
    documentId: documentIdSchema,
    noteNodeId: outlineNodeIdSchema.optional(),
    input: z.union([createPdfAnnotationInputSchema, updatePdfAnnotationInputSchema]),
  }),
  z.object({
    kind: z.literal("pdf_annotation.delete"),
    entityId: pdfAnnotationIdSchema,
    assetId: documentAssetIdSchema,
    documentId: documentIdSchema,
  }),
  z.object({
    kind: z.literal("tag.upsert_meta"),
    entityId: normalizedTagSchema,
    input: upsertWorkspaceTagInputSchema,
  }),
]) as unknown as z.ZodType<SyncMutationOp>;

export const syncMutationEnvelopeSchema = z.object({
  mutationId: z.string().trim().min(1).max(128),
  clientId: z.string().trim().min(1).max(128),
  clientSeq: z.number().int().min(1),
  partitionKey: boundedEntityIdSchema,
  groupId: z.string().trim().min(1).max(128).optional(),
  derivedFromMutationId: z.string().trim().min(1).max(128).optional(),
  dependsOn: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  createdAt: z.string().trim().min(1).max(64),
  op: syncMutationOpSchema,
}) as unknown as z.ZodType<SyncMutationEnvelope>;

export const syncPushRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  protocolVersion: z.literal(SYNC_MAX_PROTOCOL_VERSION).optional(),
  mutations: z.array(syncMutationEnvelopeSchema).min(1).max(SYNC_MAX_PUSH_BATCH_SIZE),
});

export const syncPushConflictDetailSchema = z.object({
  reason: z.string(),
  baseVersion: z.number().int().nonnegative(),
  serverVersion: z.number().int().nonnegative(),
  ancestorMarkdown: z.string().nullable(),
  serverMarkdown: z.string(),
  localMarkdown: z.string(),
  serverUpdatedAt: z.string().optional(),
  serverLastEditedByType: z.enum(["human", "agent"]).optional(),
});

export const syncDocumentMergeReviewMetaSchema = z.object({
  documentId: documentIdSchema,
  baseVersion: z.number().int().nonnegative(),
  mergedVersion: z.number().int().positive(),
  preMergeServerRevisionId: z.string().optional(),
  mergedRevisionId: z.string().optional(),
  mergedByAgentOrMultiSection: z.boolean(),
  autoMergedSections: z.number().int().nonnegative(),
  orphanedCommentIds: z.array(entityCommentIdSchema),
  serverLastEditedByType: z.enum(["human", "agent"]).optional(),
  mergedAt: z.string(),
});

export const syncPushMutationResultSchema = z.object({
  mutationId: z.string().trim().min(1).max(128),
  status: syncMutationStatusSchema,
  entityType: syncEntityTypeSchema.optional(),
  entityId: boundedEntityIdSchema.optional(),
  canonicalEntityId: boundedEntityIdSchema.optional(),
  newVersion: z.number().int().positive().optional(),
  syncSeq: z.number().int().nonnegative().optional(),
  idempotentReplay: z.boolean().optional(),
  entity: z.unknown().optional(),
  assignedFields: z.record(z.string(), z.unknown()).optional(),
  conflict: syncPushConflictDetailSchema.optional(),
  mergeReview: syncDocumentMergeReviewMetaSchema.optional(),
  warnings: z.array(z.string()).optional(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
});

export const syncPushResponseSchema = z.object({
  protocolVersion: z.literal(SYNC_MAX_PROTOCOL_VERSION),
  entityTypeManifestHash: z.string().trim().min(1).max(128),
  syncEpoch: z.string().trim().min(1).max(128),
  serverCurrentSeq: z.number().int().nonnegative(),
  results: z.array(syncPushMutationResultSchema),
});

export const syncPullCvrRootsSchema = z.object({
  roots: z
    .array(
      z.object({
        entityType: syncEntityTypeSchema,
        entityIds: z.array(boundedEntityIdSchema).max(200_000),
      }),
    )
    .max(50),
});

export const syncPullRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  minProtocolVersion: z.literal(SYNC_MIN_PROTOCOL_VERSION).default(SYNC_MIN_PROTOCOL_VERSION),
  maxProtocolVersion: z.literal(SYNC_MAX_PROTOCOL_VERSION).default(SYNC_MAX_PROTOCOL_VERSION),
  mode: syncPullModeSchema.default("delta"),
  lastSyncSeq: z.number().int().min(0).default(0),
  lastSyncEpoch: z.string().trim().min(1).max(128).optional(),
  lastScopeHash: z.string().trim().min(1).max(128).optional(),
  cursor: z.string().trim().max(512).nullable().optional(),
  cvrRoots: syncPullCvrRootsSchema.optional(),
  maxBytes: z.number().int().min(16 * 1024).max(SYNC_MAX_BATCH_BYTES).optional(),
  bucketFilter: z
    .object({
      entityType: syncEntityTypeSchema,
      buckets: z
        .array(z.number().int().min(0).max(SYNC_CHECKSUM_BUCKET_COUNT - 1))
        .min(1)
        .max(SYNC_CHECKSUM_BUCKET_COUNT),
    })
    .optional(),
});

export const syncPullOversizeMetaSchema = z.object({
  title: z.string().optional(),
  version: z.number().int().optional(),
  updatedAt: z.string().optional(),
  kind: z.string().optional(),
});

export const syncPullEntityRecordSchema = z.union([
  z.object({
    entityType: syncEntityTypeSchema,
    entityId: boundedEntityIdSchema,
    op: z.literal("put"),
    syncSeq: z.number().int().nonnegative(),
    scopeRootType: syncEntityTypeSchema,
    scopeRootId: boundedEntityIdSchema,
    spaceId: spaceIdSchema.nullable().optional(),
    oversize: z.literal(false).optional(),
    data: z.unknown(),
  }),
  z.object({
    entityType: syncEntityTypeSchema,
    entityId: boundedEntityIdSchema,
    op: z.literal("put"),
    syncSeq: z.number().int().nonnegative(),
    scopeRootType: syncEntityTypeSchema,
    scopeRootId: boundedEntityIdSchema,
    spaceId: spaceIdSchema.nullable().optional(),
    oversize: z.literal(true),
    contentUrl: z.string().min(1),
    contentSha256: sha256HexSchema,
    byteSize: z.number().int().nonnegative(),
    meta: syncPullOversizeMetaSchema.optional(),
  }),
  z.object({
    entityType: syncEntityTypeSchema,
    entityId: boundedEntityIdSchema,
    op: z.literal("del"),
    syncSeq: z.number().int().nonnegative(),
    scopeRootType: syncEntityTypeSchema,
    scopeRootId: boundedEntityIdSchema,
    spaceId: spaceIdSchema.nullable().optional(),
  }),
]);

export const syncPullResponseSchema = z.object({
  protocolVersion: z.literal(SYNC_MAX_PROTOCOL_VERSION),
  entityTypeManifestHash: z.string().trim().min(1).max(128),
  serverInstanceId: z.string().trim().min(1).max(128),
  syncEpoch: z.string().trim().min(1).max(128),
  serverCurrentSeq: z.number().int().nonnegative(),
  bootstrapStartSeq: z.number().int().nonnegative().optional(),
  scopeHash: z.string().trim().min(1).max(128),
  rebootstrapRequired: z.boolean().optional(),
  rebootstrapReason: z.enum(SYNC_REBOOTSTRAP_REASONS).optional(),
  entries: z.array(syncPullEntityRecordSchema),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
  appliedSeq: z.number().int().nonnegative(),
});

export const syncChecksumsRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  clientSyncSeq: z.number().int().min(0),
  syncEpoch: z.string().trim().min(1).max(128),
  entityTypes: z.array(syncEntityTypeSchema).min(1).max(SYNC_ENTITY_TYPES.length).optional(),
  manual: z.boolean().optional(),
});

export const syncChecksumBucketSchema = z.object({
  entityType: syncEntityTypeSchema,
  bucket: z.number().int().min(0).max(SYNC_CHECKSUM_BUCKET_COUNT - 1),
  count: z.number().int().nonnegative(),
  hashHiSum: z.number(),
  hashLoSum: z.number(),
});

export const syncChecksumsResponseSchema = z.object({
  syncEpoch: z.string().trim().min(1).max(128),
  serverCurrentSeq: z.number().int().nonnegative(),
  stale: z.boolean(),
  buckets: z.array(syncChecksumBucketSchema),
});

export const syncBlobChunkParamsSchema = z.object({
  sha256: sha256HexSchema,
  index: z.coerce.number().int().min(0).max(4096),
});

export const syncOversizeEntityParamsSchema = z.object({
  entityType: syncEntityTypeSchema,
  entityId: boundedEntityIdSchema,
});
