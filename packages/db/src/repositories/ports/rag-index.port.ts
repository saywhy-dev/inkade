import type {
  ChunkEmbeddingRecord,
  ContentTrustTier,
  EntityChunkDraft,
  EntityChunkId,
  EntityChunkRecord,
  EntityRef,
  EntityType,
  EntityTypePattern,
  ProjectId,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";

export interface EntityChunkVectorRow {
  readonly chunkId: EntityChunkId;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly scopeRootType: EntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId;
  readonly trustTier: ContentTrustTier;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly vector: readonly number[];
}

export interface ListEntityChunksOptions {
  readonly entityType?: EntityType | undefined;
  readonly entityId?: string | undefined;
  readonly entityIds?: readonly string[] | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeSystem?: boolean | undefined;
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
}

export interface RagIndexRepo {
  replaceEntityChunks(
    workspaceId: WorkspaceId,
    spaceId: SpaceId,
    target: EntityRef,
    chunks: readonly EntityChunkDraft[],
    options?: { readonly trashedAt?: string | null | undefined },
  ): Promise<readonly EntityChunkRecord[]>;
  listEntityChunks(
    workspaceId: WorkspaceId,
    options?: ListEntityChunksOptions,
  ): Promise<readonly EntityChunkRecord[]>;
  deleteEntityChunks(workspaceId: WorkspaceId, target: EntityRef): Promise<void>;

  listChunkEmbeddings(
    workspaceId: WorkspaceId,
    modelKey: string,
    options?: {
      readonly entityType?: EntityType | undefined;
      readonly entityIds?: readonly string[] | undefined;
      readonly includeSystem?: boolean | undefined;
    },
  ): Promise<readonly ChunkEmbeddingRecord[]>;
  listEntityChunkVectors(
    workspaceId: WorkspaceId,
    filter: ListEntityChunkVectorsFilter,
  ): Promise<readonly EntityChunkVectorRow[]>;
  upsertChunkEmbeddings(
    workspaceId: WorkspaceId,
    items: readonly {
      readonly chunkId: EntityChunkId;
      readonly modelKey: string;
      readonly dimensions: number;
      readonly vector: readonly number[];
    }[],
  ): Promise<void>;
  getEmbeddingIndexStats(
    workspaceId: WorkspaceId,
    modelKey: string,
  ): Promise<{
    readonly totalChunks: number;
    readonly indexedChunks: number;
    readonly indexedEntities: number;
    readonly dimensions: number | null;
    readonly lastIndexedAt: string | null;
  }>;
}
