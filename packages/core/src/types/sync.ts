import type { DocumentId, EntityCommentId, OutlineNodeId, SpaceId } from "../ids.ts";
import type { CustomEntityType, OpenEntityType } from "../open-objects/types.ts";
import type { OutlineBatchConflict } from "./outline.ts";
import {
  PROTOCOL_LITE_CLASS_A_ENTITY_TYPES,
  PROTOCOL_LITE_CLASS_B_ENTITY_TYPES,
  SYNC_CHECKSUM_BUCKET_COUNT,
} from "../protocol-lite.ts";
import type { SyncMutationOp } from "./sync-ops.ts";
import { defineLiteralSet, defineLiteralSubset } from "../domain-literals.ts";
import {
  SYNC_MUTATION_STATUSES,
  type HumanAgentActorType,
  type SyncMutationStatus,
} from "../domain-constants-pure.ts";
import type { SyncRebootstrapReason } from "../sync/protocol.ts";

export * from "./sync-ops.ts";

export type SyncPullRebootstrapReason = SyncRebootstrapReason;

export const SYNC_MIN_PROTOCOL_VERSION = 4 as const;
export const SYNC_MAX_PROTOCOL_VERSION = 4 as const;
/**
 * Wire-only alias kept at the active wire version; local storage, namespace hashing,
 * replica metadata defaults, and D5 storage guards MUST use `LOCAL_SYNC_STORAGE_VERSION`.
 */
export const SYNC_SCHEMA_VERSION = 4 as const;
/** Current wire sync protocol version used by active tests, probes, and transport helpers. */
export const SYNC_WIRE_PROTOCOL_VERSION = SYNC_MAX_PROTOCOL_VERSION;
/** Frozen legacy v3 wire protocol version reserved for historical mismatch fixtures once wire advances to v4. */
export const LEGACY_WIRE_PROTOCOL_VERSION = 3 as const;

export {
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_BLOB_MAX_BLOBS_PER_PRINCIPAL,
  SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL,
  SYNC_BLOB_MAX_CHUNKS,
  SYNC_BLOB_MAX_TOTAL_BYTES,
  SYNC_JSON_BODY_MAX_BYTES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_GROUP_PREPARED_STAGED_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_OVERSIZE_ENTITY_BYTES,
} from "../sync/budgets.ts";
export { SYNC_CHECKSUM_BUCKET_COUNT };
export const SYNC_CVR_MAX_TOTAL_ENTITY_IDS = 50_000 as const;
export const SYNC_CVR_MAX_SERIALIZED_BYTES = 4 * 1024 * 1024;

export const SYNC_CLASS_A_ENTITY_TYPES = PROTOCOL_LITE_CLASS_A_ENTITY_TYPES;
export const SYNC_CLASS_B_ENTITY_TYPES = PROTOCOL_LITE_CLASS_B_ENTITY_TYPES;
export const SYNC_DERIVED_ENTITY_TYPES = ["entity_property_index"] as const;

export const SYNC_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSet([
  ...SYNC_CLASS_A_ENTITY_TYPES.values,
  ...SYNC_CLASS_B_ENTITY_TYPES.values,
]);

export type SyncEntityType = (typeof SYNC_ENTITY_TYPES.values)[number];
export type OpenSyncEntityType = SyncEntityType | CustomEntityType;
export type SyncDerivedEntityType = (typeof SYNC_DERIVED_ENTITY_TYPES)[number];

export const SYNC_CHANGELOG_OPS = /*#__PURE__*/ defineLiteralSet(["put", "del"]);
export type SyncChangelogOp = (typeof SYNC_CHANGELOG_OPS.values)[number];

export { SYNC_MUTATION_STATUSES, type SyncMutationStatus };

export const SYNC_PULL_MODES = /*#__PURE__*/ defineLiteralSet([
  "bootstrap_hot",
  "bootstrap_full",
  "delta",
  "cvr_reconcile",
]);
export type SyncPullMode = (typeof SYNC_PULL_MODES.values)[number];

export const SYNC_BOOTSTRAP_PULL_MODES = /*#__PURE__*/ defineLiteralSubset(SYNC_PULL_MODES, [
  "bootstrap_hot",
  "bootstrap_full",
]);
export type SyncBootstrapPullMode = (typeof SYNC_BOOTSTRAP_PULL_MODES.values)[number];

export const SYNC_INCREMENTAL_PULL_MODES = /*#__PURE__*/ defineLiteralSubset(SYNC_PULL_MODES, [
  "delta",
  "cvr_reconcile",
]);
export type SyncIncrementalPullMode = (typeof SYNC_INCREMENTAL_PULL_MODES.values)[number];

export interface SyncMutationEnvelope {
  readonly mutationId: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly partitionKey: string;
  readonly groupId?: string | undefined;
  readonly derivedFromMutationId?: string | undefined;
  readonly dependsOn?: readonly string[] | undefined;
  readonly createdAt: string;
  readonly op: SyncMutationOp;
}

export interface SyncPushRequest {
  readonly clientId: string;
  readonly protocolVersion?: number | undefined;
  readonly mutations: readonly SyncMutationEnvelope[];
}

export interface SyncPushConflictDetail {
  readonly reason: string;
  readonly baseVersion: number;
  readonly serverVersion: number;
  readonly ancestorMarkdown: string | null;
  readonly serverMarkdown: string;
  readonly localMarkdown: string;
  readonly serverUpdatedAt?: string | undefined;
  readonly serverLastEditedByType?: HumanAgentActorType | undefined;
  readonly entityId?: string | undefined;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly outline?: OutlineBatchConflict | undefined;
}

export interface SyncDocumentMergeReviewMeta {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly mergedVersion: number;
  readonly preMergeServerRevisionId?: string | undefined;
  readonly mergedRevisionId?: string | undefined;
  readonly mergedByAgentOrMultiSection: boolean;
  readonly autoMergedSections: number;
  readonly orphanedCommentIds: readonly EntityCommentId[];
  readonly serverLastEditedByType?: HumanAgentActorType | undefined;
  readonly mergedAt: string;
}

interface SyncPushMutationResultEntityFields {
  readonly mutationId: string;
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly canonicalEntityId?: string | undefined;
  readonly newVersion?: number | undefined;
  readonly syncSeq?: number | undefined;
  readonly idempotentReplay?: boolean | undefined;
  readonly entity?: unknown;
  readonly assignedFields?: Readonly<Record<string, unknown>> | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface SyncPushAppliedResult extends SyncPushMutationResultEntityFields {
  readonly status: "applied";
  readonly conflict?: never;
  readonly mergeReview?: never;
  readonly errorCode?: never;
  readonly errorMessage?: never;
}

export interface SyncPushMergedResult extends SyncPushMutationResultEntityFields {
  readonly status: "merged";
  readonly mergeReview?: SyncDocumentMergeReviewMeta | undefined;
  readonly conflict?: never;
  readonly errorCode?: never;
  readonly errorMessage?: never;
}

export interface SyncPushRedirectedResult extends SyncPushMutationResultEntityFields {
  readonly status: "redirected";
  readonly canonicalEntityId: string;
  readonly conflict?: never;
  readonly mergeReview?: never;
  readonly errorCode?: never;
  readonly errorMessage?: never;
}

export interface SyncPushConflictResult {
  readonly mutationId: string;
  readonly status: "conflict";
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly canonicalEntityId?: string | undefined;
  readonly newVersion?: number | undefined;
  readonly syncSeq?: number | undefined;
  readonly entity?: unknown;
  readonly conflict?: SyncPushConflictDetail | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly idempotentReplay?: never;
  readonly mergeReview?: never;
  readonly assignedFields?: never;
  readonly warnings?: never;
}

export interface SyncPushRejectedResult {
  readonly mutationId: string;
  readonly status: "rejected";
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly errorCode: string;
  readonly errorMessage?: string | undefined;
  readonly canonicalEntityId?: never;
  readonly newVersion?: never;
  readonly syncSeq?: never;
  readonly entity?: never;
  readonly idempotentReplay?: never;
  readonly assignedFields?: never;
  readonly conflict?: never;
  readonly mergeReview?: never;
  readonly warnings?: never;
}

export type SyncPushMutationResult =
  | SyncPushAppliedResult
  | SyncPushMergedResult
  | SyncPushRedirectedResult
  | SyncPushConflictResult
  | SyncPushRejectedResult;

export interface SyncPushResponse {
  readonly protocolVersion: number;
  readonly entityTypeManifestHash: string;
  readonly workspaceSchemaVersion: number;
  readonly syncEpoch: string;
  readonly serverCurrentSeq: number;
  readonly results: readonly SyncPushMutationResult[];
}

export interface SyncPullCvrRootSlice {
  readonly entityType: OpenEntityType;
  readonly entityIds: readonly string[];
}

export interface SyncPullCvrRoots {
  readonly roots: readonly SyncPullCvrRootSlice[];
  readonly pageIndex?: number | undefined;
  readonly totalPages?: number | undefined;
  readonly hasMore?: boolean | undefined;
}

export interface SyncPullBucketFilter {
  readonly entityType: OpenEntityType;
  readonly buckets: readonly number[];
}

export type SyncPullCursor =
  | {
      readonly kind: "bootstrap";
      readonly mode: SyncBootstrapPullMode;
      readonly snapshotSeq: number;
      readonly syncEpoch: string;
      readonly offset: number;
      readonly afterTier?: number | undefined;
      readonly afterEntityType?: OpenEntityType | undefined;
      readonly afterEntityId?: string | undefined;
    }
  | {
      readonly kind: "delta";
      readonly syncEpoch: string;
      readonly afterSeq: number;
    }
  | {
      readonly kind: "bucket";
      readonly syncEpoch: string;
      readonly entityType: OpenEntityType;
      readonly offset: number;
      readonly afterEntityId?: string | undefined;
    }
  | {
      readonly kind: "cvr";
      readonly planId: string;
      readonly syncEpoch: string;
      readonly snapshotSeq: number;
      readonly offset: number;
    };

export interface SyncPullRequestInput {
  readonly clientId: string;
  readonly minProtocolVersion?: number | undefined;
  readonly maxProtocolVersion?: number | undefined;
  readonly mode?: SyncPullMode | undefined;
  readonly lastSyncSeq?: number | undefined;
  readonly lastSyncEpoch?: string | undefined;
  readonly lastScopeHash?: string | undefined;
  readonly cursor?: string | null | undefined;
  readonly cvrRoots?: SyncPullCvrRoots | undefined;
  readonly maxBytes?: number | undefined;
  readonly bucketFilter?: SyncPullBucketFilter | undefined;
}

export interface SyncPullRequest extends SyncPullRequestInput {
  readonly minProtocolVersion: number;
  readonly maxProtocolVersion: number;
  readonly mode: SyncPullMode;
  readonly lastSyncSeq: number;
}

export interface SyncPullOversizeMeta {
  readonly title?: string | undefined;
  readonly version?: number | undefined;
  readonly updatedAt?: string | undefined;
  readonly kind?: string | undefined;
}

export interface SyncEntityChecksumMeta {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
}

export type SyncPullEntityRecord =
  | {
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly op: "put";
      readonly syncSeq: number;
      readonly scopeRootType: OpenEntityType;
      readonly scopeRootId: string;
      readonly spaceId: SpaceId | null;
      readonly oversize?: false | undefined;
      readonly data: unknown;
    }
  | {
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly op: "put";
      readonly syncSeq: number;
      readonly scopeRootType: OpenEntityType;
      readonly scopeRootId: string;
      readonly spaceId: SpaceId | null;
      readonly oversize: true;
      readonly contentUrl: string;
      readonly contentSha256: string;
      readonly byteSize: number;
      readonly meta?: SyncPullOversizeMeta | undefined;
    }
  | {
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly op: "del";
      readonly syncSeq: number;
      readonly scopeRootType: OpenEntityType;
      readonly scopeRootId: string;
      readonly spaceId: SpaceId | null;
    };

interface SyncPullResponseBase {
  readonly protocolVersion: number;
  readonly entityTypeManifestHash: string;
  readonly workspaceSchemaVersion: number;
  readonly serverInstanceId: string;
  readonly syncEpoch: string;
  readonly serverCurrentSeq: number;
  readonly bootstrapStartSeq: number | null;
  readonly scopeHash: string;
  readonly entries: readonly SyncPullEntityRecord[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly appliedSeq: number;
}

export type SyncPullResponse =
  | (SyncPullResponseBase & {
      readonly rebootstrapRequired: true;
      readonly rebootstrapReason: SyncPullRebootstrapReason;
    })
  | (SyncPullResponseBase & {
      readonly rebootstrapRequired: false;
      readonly rebootstrapReason: null;
    });

export interface SyncChecksumBucket {
  readonly entityType: OpenEntityType;
  readonly bucket: number;
  readonly count: number;
  readonly hashHiSum: number;
  readonly hashLoSum: number;
}

export interface SyncChecksumsRequest {
  readonly clientId: string;
  readonly protocolVersion?: number | undefined;
  readonly clientSyncSeq: number;
  readonly syncEpoch: string;
  readonly entityTypes?: readonly OpenEntityType[] | undefined;
  readonly manual?: boolean | undefined;
}

export interface SyncChecksumsResponse {
  readonly syncEpoch: string;
  readonly serverCurrentSeq: number;
  readonly stale: boolean;
  readonly buckets: readonly SyncChecksumBucket[];
}

export interface SyncBlobChunkUploadResult {
  readonly sha256: string;
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly receivedChunks: number;
  readonly complete: boolean;
  readonly byteSize: number;
}

export interface MarkdownMergeConflictRegion {
  readonly baseLines: readonly string[];
  readonly localLines: readonly string[];
  readonly serverLines: readonly string[];
}

export const MARKDOWN_MERGE3_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "merged",
  "conflict",
]);

export type MarkdownMerge3Result =
  | {
      readonly status: "merged";
      readonly mergedMarkdown: string;
      readonly autoMergedSections: number;
      readonly changedByLocal: boolean;
      readonly changedByServer: boolean;
    }
  | {
      readonly status: "conflict";
      readonly reason:
        | "frontmatter_both_modified"
        | "typed_fence_both_modified"
        | "overlapping_changes"
        | "ast_integrity_failed";
      readonly ancestorMarkdown: string;
      readonly localMarkdown: string;
      readonly serverMarkdown: string;
      readonly conflictRegions: readonly MarkdownMergeConflictRegion[];
    };
