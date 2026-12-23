import { z } from "zod";
import { defineLiteralSubset } from "../domain-literals.ts";
import {
  documentIdSchema,
  entityCommentIdSchema,
  outlineNodeIdSchema,
  spaceIdSchema,
} from "../ids.ts";
import { HUMAN_AGENT_ACTOR_TYPES } from "../types/common.ts";
import { OUTLINE_CONCURRENT_FIELDS, type OutlineNode } from "../types/outline.ts";
import {
  SYNC_CHANGELOG_OPS,
  SYNC_CHECKSUM_BUCKET_COUNT,
  SYNC_CVR_MAX_SERIALIZED_BYTES,
  SYNC_CVR_MAX_TOTAL_ENTITY_IDS,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_PULL_MODES,
  type SyncMutationEnvelope,
} from "../types/sync.ts";
import { isPlainRecord } from "../utils/object.ts";
import { PROTOCOL_VERSION_MISMATCH, SYNC_REBOOTSTRAP_REASONS } from "./protocol.ts";
import {
  boundedEntityIdSchema,
  sha256HexSchema,
  syncEntityTypeSchema,
  syncMutationOpSchema,
  syncPullModeSchema,
} from "./schemas-ops.ts";
import { isValidSyncGroupId, SYNC_BLOB_MAX_CHUNKS } from "./budgets.ts";
import { encodeUtf8 } from "./utf8.ts";

export {
  syncEntityTypeSchema,
  syncMutationOpSchema,
  syncMutationStatusSchema,
  syncPullModeSchema,
} from "./schemas-ops.ts";
export { PROTOCOL_VERSION_MISMATCH, type ProtocolVersionMismatchCode } from "./protocol.ts";

/**
 * Wire contract for `PROTOCOL_VERSION_MISMATCH` responses. Request protocol-version fields are
 * parsed leniently so incompatible clients reach service-level mismatch handling instead of
 * being rejected as generic schema validation errors.
 */
export const syncProtocolVersionMismatchDetailsSchema = z.object({
  protocolVersion: z.number().int().min(1).optional(),
  minProtocolVersion: z.number().int().min(1).optional(),
  maxProtocolVersion: z.number().int().min(1).optional(),
  supportedMinProtocolVersion: z.number().int().min(1),
  supportedMaxProtocolVersion: z.number().int().min(1),
});
export type SyncProtocolVersionMismatchDetails = z.infer<
  typeof syncProtocolVersionMismatchDetailsSchema
>;

export const syncProtocolVersionMismatchErrorSchema = z.object({
  error: z.object({
    code: z.literal(PROTOCOL_VERSION_MISMATCH),
    message: z.string().trim().min(1),
    details: syncProtocolVersionMismatchDetailsSchema.optional(),
  }),
});
export type SyncProtocolVersionMismatchError = z.infer<
  typeof syncProtocolVersionMismatchErrorSchema
>;

/**
 * Non-strict Stage-3 protocol header schemas inspected before full request validation so legacy
 * envelopes and incompatible versions return `PROTOCOL_VERSION_MISMATCH` ahead of schema errors.
 */
export const syncPushProtocolHeaderSchema = z.object({
  protocolVersion: z.number().int().min(1).optional(),
});

export const syncChecksumsProtocolHeaderSchema = z.object({
  protocolVersion: z.number().int().min(1).optional(),
});

export const syncPullProtocolHeaderSchema = z.object({
  minProtocolVersion: z.number().int().min(1).optional(),
  maxProtocolVersion: z.number().int().min(1).optional(),
});

export const syncMutationEnvelopeSchema = z.object({
  mutationId: z.string().trim().min(1).max(128),
  clientId: z.string().trim().min(1).max(128),
  clientSeq: z.number().int().min(1),
  partitionKey: boundedEntityIdSchema,
  groupId: z.string().refine(isValidSyncGroupId).optional(),
  derivedFromMutationId: z.string().trim().min(1).max(128).optional(),
  dependsOn: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  createdAt: z.string().trim().min(1).max(64),
  op: syncMutationOpSchema,
}) as unknown as z.ZodType<SyncMutationEnvelope>;

export const syncPushRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  // Any positive integer reaches `SyncPushService`, which owns protocol range rejection and
  // returns the structured `PROTOCOL_VERSION_MISMATCH` contract instead of a schema 400.
  protocolVersion: z.number().int().min(1).optional(),
  mutations: z.array(syncMutationEnvelopeSchema).min(1).max(SYNC_MAX_PUSH_BATCH_SIZE).readonly(),
});

const SYNC_BOOTSTRAP_PULL_MODES = /*#__PURE__*/ defineLiteralSubset(SYNC_PULL_MODES, [
  "bootstrap_hot",
  "bootstrap_full",
]);

const outlineBatchConflictSchema = z.object({
  documentId: documentIdSchema,
  nodeId: outlineNodeIdSchema,
  kind: z.enum(["field_diverged", "edit_after_delete", "delete_after_edit"]),
  fields: z.array(
    z.object({
      field: z.enum([...OUTLINE_CONCURRENT_FIELDS, "deletedAt"]),
      baseValue: z.unknown(),
      serverValue: z.unknown(),
      localValue: z.unknown(),
    }),
  ),
  baseVersion: z.number().int().nonnegative(),
  serverVersion: z.number().int().nonnegative(),
  serverUpdatedAt: z.string().optional(),
  serverNode: z.custom<OutlineNode>((val) => isPlainRecord(val)),
  baseContentMarkdown: z.string(),
  serverContentMarkdown: z.string(),
  localContentMarkdown: z.string(),
});

export const syncPushConflictDetailSchema = z.object({
  reason: z.string(),
  baseVersion: z.number().int().nonnegative(),
  serverVersion: z.number().int().nonnegative(),
  ancestorMarkdown: z.string().nullable(),
  serverMarkdown: z.string(),
  localMarkdown: z.string(),
  serverUpdatedAt: z.string().optional(),
  serverLastEditedByType: z.enum(HUMAN_AGENT_ACTOR_TYPES.values).optional(),
  entityId: boundedEntityIdSchema.optional(),
  nodeId: outlineNodeIdSchema.optional(),
  outline: outlineBatchConflictSchema.optional(),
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
  serverLastEditedByType: z.enum(HUMAN_AGENT_ACTOR_TYPES.values).optional(),
  mergedAt: z.string(),
});

const syncPushMutationResultEntityFieldsShape = {
  mutationId: z.string().trim().min(1).max(128),
  entityType: syncEntityTypeSchema.optional(),
  entityId: boundedEntityIdSchema.optional(),
  canonicalEntityId: boundedEntityIdSchema.optional(),
  newVersion: z.number().int().positive().optional(),
  syncSeq: z.number().int().nonnegative().optional(),
  idempotentReplay: z.boolean().optional(),
  entity: z.unknown().optional(),
  assignedFields: z.record(z.string(), z.unknown()).optional(),
  warnings: z.array(z.string()).optional(),
};

export const syncPushMutationResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      ...syncPushMutationResultEntityFieldsShape,
      status: z.literal("applied"),
    })
    .strict(),
  z
    .object({
      ...syncPushMutationResultEntityFieldsShape,
      status: z.literal("merged"),
      mergeReview: syncDocumentMergeReviewMetaSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...syncPushMutationResultEntityFieldsShape,
      status: z.literal("redirected"),
      canonicalEntityId: boundedEntityIdSchema,
    })
    .strict(),
  z
    .object({
      mutationId: z.string().trim().min(1).max(128),
      status: z.literal("conflict"),
      entityType: syncEntityTypeSchema.optional(),
      entityId: boundedEntityIdSchema.optional(),
      canonicalEntityId: boundedEntityIdSchema.optional(),
      newVersion: z.number().int().positive().optional(),
      syncSeq: z.number().int().nonnegative().optional(),
      entity: z.unknown().optional(),
      conflict: syncPushConflictDetailSchema.optional(),
      errorCode: z.string().optional(),
      errorMessage: z.string().optional(),
    })
    .strict(),
  z
    .object({
      mutationId: z.string().trim().min(1).max(128),
      status: z.literal("rejected"),
      entityType: syncEntityTypeSchema.optional(),
      entityId: boundedEntityIdSchema.optional(),
      errorCode: z.string(),
      errorMessage: z.string().optional(),
    })
    .strict(),
]);

export const syncPushResponseSchema = z.object({
  protocolVersion: z.literal(SYNC_MAX_PROTOCOL_VERSION),
  entityTypeManifestHash: z.string().trim().min(1).max(128),
  workspaceSchemaVersion: z.number().int().nonnegative(),
  syncEpoch: z.string().trim().min(1).max(128),
  serverCurrentSeq: z.number().int().nonnegative(),
  results: z.array(syncPushMutationResultSchema),
});

export const syncPullCvrRootsSchema = z
  .object({
    roots: z
      .array(
        z.object({
          entityType: syncEntityTypeSchema,
          entityIds: z.array(boundedEntityIdSchema).max(SYNC_CVR_MAX_TOTAL_ENTITY_IDS).readonly(),
        }),
      )
      .readonly(),
    pageIndex: z.number().int().min(0).optional(),
    totalPages: z.number().int().min(1).optional(),
    hasMore: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    let totalIds = 0;
    for (const slice of val.roots) {
      totalIds += slice.entityIds.length;
      if (totalIds > SYNC_CVR_MAX_TOTAL_ENTITY_IDS) {
        ctx.addIssue({
          code: "custom",
          path: ["roots"],
          message: `CVR roots exceed total entity ID cap (${SYNC_CVR_MAX_TOTAL_ENTITY_IDS})`,
        });
        return;
      }
    }
    const bytes = encodeUtf8(JSON.stringify(val)).byteLength;
    if (bytes > SYNC_CVR_MAX_SERIALIZED_BYTES) {
      ctx.addIssue({
        code: "custom",
        path: ["roots"],
        message: `CVR roots payload (${bytes} bytes) exceeds ${SYNC_CVR_MAX_SERIALIZED_BYTES} byte limit`,
      });
    }
  });

export const syncPullCursorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bootstrap"),
    mode: z.enum(SYNC_BOOTSTRAP_PULL_MODES.values),
    snapshotSeq: z.number().int().min(0),
    syncEpoch: z.string().min(1),
    offset: z.number().int().min(0),
    afterTier: z.number().int().min(0).max(6).optional(),
    afterEntityType: syncEntityTypeSchema.optional(),
    afterEntityId: z.string().min(1).max(200).optional(),
  }),
  z.object({
    kind: z.literal("delta"),
    syncEpoch: z.string().min(1),
    afterSeq: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("bucket"),
    syncEpoch: z.string().min(1),
    entityType: syncEntityTypeSchema,
    offset: z.number().int().min(0),
    afterEntityId: z.string().min(1).max(200).optional(),
  }),
  z.object({
    kind: z.literal("cvr"),
    planId: z.string().min(1),
    syncEpoch: z.string().min(1),
    snapshotSeq: z.number().int().min(0),
    offset: z.number().int().min(0),
    afterPhase: z.enum(SYNC_CHANGELOG_OPS.values).optional(),
    afterTier: z.number().int().min(0).max(6).optional(),
    afterEntityType: syncEntityTypeSchema.optional(),
    afterEntityId: z.string().min(1).max(200).optional(),
  }),
]);

export const syncPullRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  // Range overlap is negotiated in `SyncPullService`, so non-overlapping but well-formed ranges
  // must parse here and surface as `PROTOCOL_VERSION_MISMATCH`.
  minProtocolVersion: z.number().int().min(1).default(SYNC_MIN_PROTOCOL_VERSION),
  maxProtocolVersion: z.number().int().min(1).default(SYNC_MAX_PROTOCOL_VERSION),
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
        .max(SYNC_CHECKSUM_BUCKET_COUNT)
        .readonly(),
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
    spaceId: spaceIdSchema.nullable(),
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
    spaceId: spaceIdSchema.nullable(),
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
    spaceId: spaceIdSchema.nullable(),
  }),
]);

const syncPullResponseBaseSchema = z.object({
  protocolVersion: z.literal(SYNC_MAX_PROTOCOL_VERSION),
  entityTypeManifestHash: z.string().trim().min(1).max(128),
  workspaceSchemaVersion: z.number().int().nonnegative(),
  serverInstanceId: z.string().trim().min(1).max(128),
  syncEpoch: z.string().trim().min(1).max(128),
  serverCurrentSeq: z.number().int().nonnegative(),
  bootstrapStartSeq: z.number().int().nonnegative().nullable(),
  scopeHash: z.string().trim().min(1).max(128),
  entries: z.array(syncPullEntityRecordSchema),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
  appliedSeq: z.number().int().nonnegative(),
});

export const syncPullResponseSchema = z.discriminatedUnion("rebootstrapRequired", [
  syncPullResponseBaseSchema.extend({
    rebootstrapRequired: z.literal(true),
    rebootstrapReason: z.enum(SYNC_REBOOTSTRAP_REASONS.values),
  }),
  syncPullResponseBaseSchema.extend({
    rebootstrapRequired: z.literal(false),
    rebootstrapReason: z.null(),
  }),
]);

export const syncChecksumsRequestSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  protocolVersion: z.number().int().min(1).optional(),
  clientSyncSeq: z.number().int().min(0),
  syncEpoch: z.string().trim().min(1).max(128),
  entityTypes: z.array(syncEntityTypeSchema).min(1).max(5000).readonly().optional(),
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
  index: z.coerce.number().int().min(0).max(SYNC_BLOB_MAX_CHUNKS),
});

export const syncOversizeEntityParamsSchema = z.object({
  entityType: syncEntityTypeSchema,
  entityId: boundedEntityIdSchema,
});
