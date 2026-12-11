import type {
  ContentTrustTier,
  EntityType,
  EntityTypePattern,
  ProjectId,
  SearchHit,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";

export interface SearchFtsOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: EntityType | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly entitySubtype?: string | undefined;
  readonly entitySubtypes?: readonly string[] | undefined;
  readonly tag?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface SearchFtsPageResult {
  readonly hits: readonly SearchHit[];
  readonly nextCursor: string | null;
}

export interface UpsertSearchIndexFtsInput {
  readonly entityKey: string;
  readonly workspaceId: WorkspaceId;
  readonly entityType: EntityType;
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

export interface SearchFtsRepo {
  searchFts(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<readonly SearchHit[]>;
  searchFtsPaginated(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<SearchFtsPageResult>;
  upsertSearchIndexAndFts(entry: UpsertSearchIndexFtsInput): Promise<void>;
  deleteEntitySearchIndex(entityType: EntityType, entityId: string): Promise<void>;
  deleteSearchIndexByScopeRoot(scopeRootId: string): Promise<void>;
  deleteFtsByEntityKeyPrefix(prefix: string): Promise<void>;
}
