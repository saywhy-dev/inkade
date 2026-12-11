import type {
  ContentTrustTier,
  DocumentId,
  DocumentKind,
  EntityChunkId,
  EntityType,
  OutlineNodeId,
  ProjectId,
  SemanticSearchInput,
  SpaceId,
} from "@inkade/core";
import type {
  AiConfigRepo,
  AttachmentRepo,
  DocumentRepo,
  EntityCommentRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  RagIndexRepo,
  SearchFtsRepo,
  SpaceRepo,
  TaskRepo,
} from "@inkade/db";
import type { DnsResolver, FetchFn, SafeFetchTransport } from "../../lib/ssrf-fetch.ts";
import type { ServerLogger } from "../../logger.ts";
import type { AuditService } from "../audit-service.ts";
import type { OramaIndexService } from "../orama-index-service.ts";

export interface EmbeddingProvider {
  readonly providerName: "local" | "ollama" | "openai" | "openai-compatible";
  readonly model: string;
  readonly knownSecrets?: readonly string[] | undefined;
  embed(text: string): Promise<readonly number[]>;
  embedMany?(texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}

export type EmbeddingFetchFn = FetchFn;

export interface SemanticSearchRepos {
  readonly ragIndexRepo: RagIndexRepo;
  readonly aiConfigRepo: AiConfigRepo;
  readonly searchFtsRepo: SearchFtsRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly spaceRepo: SpaceRepo;
  readonly attachmentRepo?: AttachmentRepo | undefined;
  readonly taskRepo?: TaskRepo | undefined;
  readonly projectRepo?: ProjectRepo | undefined;
  readonly entityCommentRepo?: EntityCommentRepo | undefined;
  readonly entityTagRepo?: EntityTagRepo | undefined;
}

export interface SemanticSearchServiceOptions {
  readonly embeddingProvider?: EmbeddingProvider | undefined;
  readonly fetchFn?: EmbeddingFetchFn | undefined;
  readonly resolveDns?: DnsResolver | undefined;
  readonly allowLocalForTest?: boolean | undefined;
  readonly auditService?: AuditService | undefined;
  readonly logger?: ServerLogger | undefined;
  readonly oramaIndex?: OramaIndexService | undefined;
}

export interface ChunkSearchHit {
  readonly chunkId: EntityChunkId;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly scopeRootType: EntityType;
  readonly scopeRootId: string;
  readonly documentId: DocumentId | null;
  readonly projectId: ProjectId | null;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind | null;
  readonly trustTier: ContentTrustTier;
  readonly title: string;
  readonly headingPath: string | null;
  readonly nodeId: OutlineNodeId | null;
  readonly snippet: string;
  readonly contentText: string;
  readonly tags: readonly string[];
  readonly score: number;
  readonly keywordScore?: number | undefined;
  readonly semanticScore?: number | undefined;
  readonly matchSource: "hybrid" | "semantic" | "keyword";
  readonly updatedAt: string;
}

export interface SearchChunksInput extends SemanticSearchInput {
  readonly entityIds?: readonly string[] | undefined;
  readonly documentIds?: readonly DocumentId[] | undefined;
}

export interface CachedDocCentroid {
  readonly updatedAt: string;
  readonly vector: readonly number[] | null;
}

export type SemanticRuntimeTransport = SafeFetchTransport;

export interface ReindexProgressState {
  active: boolean;
  processedEntities: number;
  totalEntities: number;
  processedChunks: number;
}
