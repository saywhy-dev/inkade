import type {
  DocumentChunkId,
  DocumentId,
  DocumentKind,
  OutlineNodeId,
  SemanticSearchInput,
  SpaceId,
} from "@inkade/core";
import type {
  AiConfigRepo,
  AttachmentRepo,
  DocumentRepo,
  OutlineRepo,
  RagIndexRepo,
  SearchFtsRepo,
  SpaceRepo,
} from "@inkade/db";
import type { DnsResolver, FetchFn } from "../../lib/ssrf-fetch.ts";
import type { ServerLogger } from "../../logger.ts";
import type { AuditService } from "../audit-service.ts";
import type { OramaIndexService } from "../orama-index-service.ts";

export interface EmbeddingProvider {
  readonly providerName: "local" | "ollama" | "openai" | "openai-compatible";
  readonly model: string;
  embed(text: string): Promise<readonly number[]>;
  embedMany?(texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}

export type EmbeddingFetchFn = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface SemanticSearchRepos {
  readonly ragIndexRepo: RagIndexRepo;
  readonly aiConfigRepo: AiConfigRepo;
  readonly searchFtsRepo: SearchFtsRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly spaceRepo: SpaceRepo;
  readonly attachmentRepo?: AttachmentRepo | undefined;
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
  readonly chunkId: DocumentChunkId;
  readonly docId: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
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
  readonly documentIds?: readonly DocumentId[] | undefined;
}

export interface CachedDocCentroid {
  readonly updatedAt: string;
  readonly vector: readonly number[] | null;
}

export interface SemanticRuntimeTransport {
  fetchFn: FetchFn;
  resolveDns: DnsResolver;
  allowLocalForTest: boolean;
}

export interface ReindexProgressState {
  active: boolean;
  processedDocs: number;
  totalDocs: number;
  processedChunks: number;
}
