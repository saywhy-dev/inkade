import type {
  ContentTrustTier,
  DocumentId,
  DocumentKind,
  EmbeddingProviderPreset,
  EntityChunkId,
  OpenEntityType,
  OutlineNodeId,
  ProjectId,
  SemanticSearchInput,
  SemanticSearchMode,
  SpaceId,
} from "@inkade/core";
import type { InkadeDbKernel, WorkspaceAuthStore } from "@inkade/db";
import type { DnsResolver, FetchFn, SafeFetchTransport } from "../../lib/ssrf-fetch.ts";
import type { ServerLogger } from "../../logger.ts";
import type { AuditService } from "../audit-service.ts";
import type { ComputeJobRunner } from "../compute/compute-job-runner.ts";
import type { CompactVectorIndex } from "./compact-vector-index.ts";

export interface EmbeddingProvider {
  readonly providerName: EmbeddingProviderPreset;
  readonly model: string;
  readonly knownSecrets?: readonly string[] | undefined;
  embed(text: string): Promise<readonly number[]>;
  embedMany?(texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}

export type EmbeddingFetchFn = FetchFn;

/**
 * The kernel slice semantic indexing/search needs: RAG chunk + embedding rows, FTS mirrors, source
 * entity text (documents, outline nodes, attachments, tasks, projects, comments), AI settings for
 * embedding providers, and the space tree for scope pushdown.
 */
export type SemanticSearchKernel = Pick<
  InkadeDbKernel,
  | "searchRag"
  | "workspaceAuth"
  | "proseTree"
  | "blob"
  | "work"
  | "object"
  | "getCachedWorkspaceSpaces"
>;

/** AI settings reader used by the embedding provider resolver (workspace-auth store surface). */
export type AiSettingsReader = Pick<WorkspaceAuthStore, "getAiSettingsSecret">;

export interface SemanticSearchServiceOptions {
  readonly embeddingProvider?: EmbeddingProvider | undefined;
  readonly fetchFn?: EmbeddingFetchFn | undefined;
  readonly resolveDns?: DnsResolver | undefined;
  readonly allowLocalForTest?: boolean | undefined;
  readonly auditService?: AuditService | undefined;
  readonly logger?: ServerLogger | undefined;
  readonly vectorIndex?: CompactVectorIndex | undefined;
  readonly vectorIndexBudgetBytes?: number | undefined;
  readonly centroidCacheMaxEntries?: number | undefined;
  readonly computeJobRunner?: ComputeJobRunner | undefined;
}

export interface ChunkSearchHit {
  readonly chunkId: EntityChunkId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: OpenEntityType;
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
  readonly matchSource: SemanticSearchMode;
  readonly updatedAt: string;
}

export interface SearchChunksInput extends SemanticSearchInput {
  readonly entityIds?: readonly string[] | undefined;
  readonly documentIds?: readonly DocumentId[] | undefined;
  readonly signal?: AbortSignal | undefined;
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
