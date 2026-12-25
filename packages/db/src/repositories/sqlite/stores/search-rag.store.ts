import type {
  ContentTrustTier,
  DocumentId,
  EntityChunkId,
  OpenEntityType,
  EntityTypePattern,
  ProjectId,
  SearchHit,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";
import type { SqliteRepoContext } from "../helpers/common.ts";
import { createIndexJobsOps } from "./search-rag/index-jobs-ops.ts";
import { createRagIndexOps } from "./search-rag/rag-index-ops.ts";
import { createSearchFtsOps } from "./search-rag/search-fts-ops.ts";

export type {
  ClaimDuePendingIndexJobsInput,
  CompletePendingIndexJobLeaseInput,
  CompletePendingIndexJobOutcome,
  FailPendingIndexJobLeaseInput,
  MarkPendingIndexJobFailedOutcome,
  PendingIndexJobDocumentPayload,
  PendingIndexJobRow,
  PendingRyowDocumentRow,
  ReleaseUnstartedFtsJobLeaseInput,
} from "./search-rag/index-jobs-ops.ts";

/**
 * Search & retrieval persistence: the FTS5 `search_fts` index (cursor-paginated ranked search)
 * and the RAG chunk/embedding index. Every query still passes the six-mouth SQL scope pushdown.
 *
 * Options and row contracts live here beside the store that owns them so no file in this
 * domain is a type-only module that LCOV cannot instrument.
 */
export function createSearchRagStore(ctx: SqliteRepoContext) {
  return {
    ...createSearchFtsOps(ctx),
    ...createRagIndexOps(ctx),
    ...createIndexJobsOps(ctx),
  };
}

export type SearchRagStore = ReturnType<typeof createSearchRagStore>;

export interface SearchFtsOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly entitySubtype?: string | undefined;
  readonly entitySubtypes?: readonly string[] | undefined;
  readonly tag?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly includeSystem?: boolean | undefined;
  /** Caller-supplied effective authorization boundary hash (never narrowed by request `spaceId`). */
  readonly scopeHash?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface SearchFtsPageResult {
  readonly hits: readonly SearchHit[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface UpsertSearchIndexFtsInput {
  readonly entityKey: string;
  readonly workspaceId: WorkspaceId;
  readonly entityType: OpenEntityType;
  readonly entitySubtype?: string | null | undefined;
  readonly entityId: string;
  readonly scopeRootId: string;
  readonly projectId?: ProjectId | null | undefined;
  readonly spaceId: SpaceId;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly updatedAt: string;
  readonly title: string;
  readonly body: string;
}

export interface EntityChunkVectorRow {
  readonly chunkId: EntityChunkId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId;
  readonly trustTier: ContentTrustTier;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly vector: readonly number[];
}

export interface ListEntityChunksOptions {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly entityIds?: readonly string[] | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly afterChunkId?: string | undefined;
}

export interface ListDocumentIdsMissingChunksOrEmbeddingsOptions {
  readonly limit?: number | undefined;
  readonly afterDocumentId?: DocumentId | undefined;
}

export interface ListEntityChunkVectorsFilter {
  readonly modelKey?: string | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityTypes?: readonly EntityTypePattern[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly tag?: string | undefined;
  readonly entityIds?: readonly string[] | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly afterChunkId?: string | undefined;
}
