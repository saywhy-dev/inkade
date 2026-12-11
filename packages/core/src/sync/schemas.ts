import { z } from "zod";
import {
  attachmentIdSchema,
  documentAssetIdSchema,
  documentIdSchema,
  highlightCommentIdSchema,
  highlightIdSchema,
  outlineNodeIdSchema,
  pdfAnnotationIdSchema,
  savedViewIdSchema,
  spaceIdSchema,
  spacePropertySchemaIdSchema,
  templateIdSchema,
} from "../ids.ts";
import { userPreferencesPatchSchema } from "../preferences.ts";
import { normalizedTagSchema } from "../normalizers.ts";
import { TASK_SCHEDULE_SLOTS } from "../schedule.ts";
import { taskPrioritySchema, taskRecurrenceRuleSchema } from "../task-schemas.ts";
import { dailyDateSchema } from "../types/common.ts";
import {
  createDocumentInputSchema,
  documentIconSchema,
  documentStatusSchema,
  documentTriagePatchSchema,
} from "../types/document.ts";
import {
  createDocumentHighlightInputSchema,
  updateDocumentHighlightInputSchema,
} from "../types/highlights.ts";
import {
  outlineBatchCreateOpSchema,
  outlineBatchDeleteOpSchema,
  outlineBatchMoveOpSchema,
  outlineBatchUpdateOpSchema,
  outlineOrderKeySchema,
  scheduledStartMinSchema,
  updateTaskInputSchema,
} from "../types/outline.ts";
import {
  createPdfAnnotationInputSchema,
  updatePdfAnnotationInputSchema,
} from "../types/pdf.ts";
import { spacePropertySchemaFieldsArraySchema } from "../types/property-schema.ts";
import {
  createSavedViewInputSchema,
  updateSavedViewInputSchema,
} from "../types/saved-view.ts";
import { createSpaceInputSchema, updateSpaceInputSchema } from "../types/space.ts";
import { upsertWorkspaceTagInputSchema } from "../types/tag.ts";
import {
  SYNC_CHECKSUM_BUCKET_COUNT,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_PULL_MODES,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
} from "../types/sync.ts";
import {
  createDocumentTemplateInputSchema,
  updateDocumentTemplateInputSchema,
} from "../types/template.ts";

export const syncEntityTypeSchema = z.enum(SYNC_ENTITY_TYPES);
export const syncPullModeSchema = z.enum(SYNC_PULL_MODES);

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
  priority: taskPrioritySchema.nullable().optional(),
  scheduledDate: dailyDateSchema.nullable().optional(),
  scheduledSlot: z.enum(TASK_SCHEDULE_SLOTS).nullable().optional(),
  scheduledStartMin: scheduledStartMinSchema.nullable().optional(),
  dueDate: dailyDateSchema.nullable().optional(),
  durationMin: z.number().int().min(1).max(1440).nullable().optional(),
  recurrenceRule: taskRecurrenceRuleSchema.nullable().optional(),
});

export const syncMutationOpSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("document.create"),
    entityId: documentIdSchema,
    dailyDate: dailyDateSchema.optional(),
    singletonKind: z.literal("tasks_inbox").optional(),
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
    kind: z.literal("markdown_task.patch"),
    entityId: documentIdSchema,
    selector: z.object({
      blockKey: z.string().trim().min(1).max(256),
      title: z.string().trim().min(1).max(4000),
      lineIndex: z.number().int().min(0).optional(),
    }),
    patch: updateTaskInputSchema,
  }),
  z.object({
    kind: z.literal("outline.batch"),
    entityId: documentIdSchema,
    dailyDate: dailyDateSchema.optional(),
    operations: z.array(syncOutlineBatchOperationSchema).min(1).max(500),
  }),
  z.object({
    kind: z.literal("daily.append"),
    entityId: z.string().trim().min(1).max(128),
    date: dailyDateSchema,
    nodeId: outlineNodeIdSchema,
    input: syncDailyAppendInputSchema,
  }),
  z.object({
    kind: z.literal("highlight.create"),
    entityId: highlightIdSchema,
    documentId: documentIdSchema,
    baseDocVersion: z.number().int().min(0),
    input: createDocumentHighlightInputSchema,
  }),
  z.object({
    kind: z.literal("highlight.patch"),
    entityId: highlightIdSchema,
    documentId: documentIdSchema,
    patch: updateDocumentHighlightInputSchema,
  }),
  z.object({
    kind: z.literal("highlight.delete"),
    entityId: highlightIdSchema,
    documentId: documentIdSchema,
  }),
  z.object({
    kind: z.literal("highlight_comment.create"),
    entityId: highlightCommentIdSchema,
    highlightId: highlightIdSchema,
    documentId: documentIdSchema,
    bodyMarkdown: z.string().trim().min(1).max(10000),
  }),
  z.object({
    kind: z.literal("highlight_comment.delete"),
    entityId: highlightCommentIdSchema,
    highlightId: highlightIdSchema,
    documentId: documentIdSchema,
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
    kind: z.literal("space_property_schema.upsert"),
    entityId: spacePropertySchemaIdSchema,
    spaceId: spaceIdSchema.optional(),
    templateId: templateIdSchema.optional(),
    fields: spacePropertySchemaFieldsArraySchema,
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
    entityId: z.string().trim().min(1).max(160),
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
  z.object({
    kind: z.literal("attachment.bind_document"),
    entityId: attachmentIdSchema,
    documentId: documentIdSchema,
  }),
]) as unknown as z.ZodType<SyncMutationOp>;

export const syncMutationEnvelopeSchema = z.object({
  mutationId: z.string().trim().min(1).max(128),
  clientId: z.string().trim().min(1).max(128),
  clientSeq: z.number().int().min(1),
  partitionKey: z.string().trim().min(1).max(160),
  derivedFromMutationId: z.string().trim().min(1).max(128).optional(),
  dependsOn: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  createdAt: z.string().trim().min(1).max(64),
  op: syncMutationOpSchema,
}) as unknown as z.ZodType<SyncMutationEnvelope>;

export const syncPushRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  protocolVersion: z.number().int().min(1).max(10).optional(),
  mutations: z.array(syncMutationEnvelopeSchema).min(1).max(SYNC_MAX_PUSH_BATCH_SIZE),
});

export const syncPullRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  minProtocolVersion: z.number().int().min(1).default(1),
  maxProtocolVersion: z.number().int().min(1).default(1),
  mode: syncPullModeSchema.default("delta"),
  lastSyncSeq: z.number().int().min(0).default(0),
  lastSyncEpoch: z.string().trim().min(1).max(128).optional(),
  lastScopeHash: z.string().trim().min(1).max(128).optional(),
  cursor: z.string().trim().max(512).nullable().optional(),
  cvrRoots: z
    .object({
      spaceIds: z.array(spaceIdSchema).max(50_000),
      documentIds: z.array(documentIdSchema).max(200_000),
    })
    .optional(),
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

export const syncChecksumsRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  clientSyncSeq: z.number().int().min(0),
  syncEpoch: z.string().trim().min(1).max(128),
  entityTypes: z.array(syncEntityTypeSchema).min(1).max(SYNC_ENTITY_TYPES.length).optional(),
  manual: z.boolean().optional(),
});

export const syncBlobChunkParamsSchema = z.object({
  sha256: sha256HexSchema,
  index: z.coerce.number().int().min(0).max(4096),
});

export const syncOversizeEntityParamsSchema = z.object({
  entityType: syncEntityTypeSchema,
  entityId: z.string().trim().min(1).max(160),
});
