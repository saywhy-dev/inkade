import {
  buildEmbeddingModelKey,
  InkadeError,
  isSystemInternalDocument,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type ReindexSearchResult,
  type RelatedDocumentHit,
  type SearchIndexStatus,
  type SemanticSearchInput,
  type SemanticSearchResult,
  type TestEmbeddingInput,
  type TestEmbeddingResult,
  type WorkspaceId,
} from "@inkade/core";
import type { ExecutionContext } from "../application/execution-context.ts";
import { defaultDnsResolver, type DnsResolver, type FetchFn } from "../lib/ssrf-fetch.ts";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { OramaIndexService } from "./orama-index-service.ts";
import { assertAdminPrincipal, assertScope, getAllWorkspaceSpaces } from "./scope-guard.ts";
import {
  CentroidLruCache,
  hydrateDocCentroids,
  MAX_RELATED_CANDIDATES,
  rankRelatedDocuments,
} from "./semantic/centroid-cache.ts";
import {
  createEmbeddingProviderFromEnv,
  embedTextsWithFallback,
  LocalEmbeddingProvider,
  resolveActiveEmbedder,
  testEmbeddingConnectionConfig,
} from "./semantic/embedding-providers.ts";
import {
  ensureHydratedAndIndexed,
  indexSingleDocument,
} from "./semantic/index-helpers.ts";
import {
  collectFtsChunkHits,
  deduplicateChunksToDocHits,
  resolveAuthorizedDocs,
  runSemanticOrHybridChunkSearch,
  searchKeywordWithFallback,
} from "./semantic/search-helpers.ts";
import {
  getWorkspaceSearchIndexStatus,
  reindexWorkspaceDocuments,
} from "./semantic/workspace-ops.ts";
import type {
  ChunkSearchHit,
  EmbeddingFetchFn,
  EmbeddingProvider,
  ReindexProgressState,
  SearchChunksInput,
  SemanticRuntimeTransport,
  SemanticSearchRepos,
  SemanticSearchServiceOptions,
} from "./semantic/types.ts";

export { createEmbeddingProviderFromEnv };
export type {
  ChunkSearchHit,
  EmbeddingFetchFn,
  EmbeddingProvider,
  SearchChunksInput,
  SemanticSearchRepos,
  SemanticSearchServiceOptions,
};

export class SemanticSearchService {
  private readonly injectedProvider: EmbeddingProvider | undefined;
  private readonly envFallbackProvider: EmbeddingProvider;
  private readonly fallbackProvider = new LocalEmbeddingProvider();
  private readonly transport: SemanticRuntimeTransport;
  private readonly auditService: AuditService | undefined;
  private readonly logger: ServerLogger | undefined;
  readonly oramaIndex: OramaIndexService;
  private readonly pendingJobs = new Map<string, Promise<void>>();
  private readonly centroidCache = new CentroidLruCache();
  private readonly reindexProgress = new Map<WorkspaceId, ReindexProgressState>();

  constructor(
    private readonly repos: SemanticSearchRepos,
    options?: SemanticSearchServiceOptions,
  ) {
    this.injectedProvider = options?.embeddingProvider;
    const fetchFn = (options?.fetchFn as FetchFn | undefined) ?? ((input, init) => fetch(input, init));
    this.transport = {
      fetchFn,
      resolveDns: options?.resolveDns ?? defaultDnsResolver,
      allowLocalForTest: options?.allowLocalForTest ?? false,
    };
    this.envFallbackProvider = createEmbeddingProviderFromEnv(fetchFn as EmbeddingFetchFn);
    this.auditService = options?.auditService;
    this.logger = options?.logger;
    this.oramaIndex = options?.oramaIndex ?? new OramaIndexService();
  }

  setTestTransport(transport: {
    readonly fetchFn?: FetchFn | undefined;
    readonly resolveDns?: DnsResolver | undefined;
    readonly allowLocalForTest?: boolean | undefined;
  }): void {
    if (transport.fetchFn !== undefined) this.transport.fetchFn = transport.fetchFn;
    if (transport.resolveDns !== undefined) this.transport.resolveDns = transport.resolveDns;
    if (transport.allowLocalForTest !== undefined) {
      this.transport.allowLocalForTest = transport.allowLocalForTest;
    }
  }

  get providerName(): string {
    return (this.injectedProvider ?? this.envFallbackProvider).providerName;
  }

  get modelName(): string {
    return (this.injectedProvider ?? this.envFallbackProvider).model;
  }

  private resolveActiveEmbedder(workspaceId: WorkspaceId): Promise<EmbeddingProvider> {
    return resolveActiveEmbedder({
      workspaceId,
      aiConfigRepo: this.repos.aiConfigRepo,
      injectedProvider: this.injectedProvider,
      envFallbackProvider: this.envFallbackProvider,
      fallbackProvider: this.fallbackProvider,
      transport: this.transport,
      logger: this.logger,
    });
  }

  async testEmbeddingConnection(
    principal: Principal,
    input: TestEmbeddingInput = {},
  ): Promise<TestEmbeddingResult> {
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    return testEmbeddingConnectionConfig({
      workspaceId: principal.workspaceId,
      aiConfigRepo: this.repos.aiConfigRepo,
      fallbackProvider: this.fallbackProvider,
      transport: this.transport,
      input,
    });
  }

  async getIndexStatus(principal: Principal): Promise<SearchIndexStatus> {
    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);
    return getWorkspaceSearchIndexStatus({
      repos: this.repos,
      workspaceId: principal.workspaceId,
      embedder,
      pendingJobsCount: this.pendingJobs.size,
      progress: this.reindexProgress.get(principal.workspaceId),
    });
  }

  async indexDocument(
    doc: DocumentRecord,
    outlineNodes?: readonly OutlineNode[],
  ): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
    const embedder = await this.resolveActiveEmbedder(doc.workspaceId);
    return indexSingleDocument({
      repos: this.repos,
      oramaIndex: this.oramaIndex,
      centroidCache: this.centroidCache,
      embedder,
      fallbackProvider: this.fallbackProvider,
      doc,
      outlineNodes,
      logger: this.logger,
    });
  }

  scheduleIndexDocument(workspaceId: WorkspaceId, documentId: DocumentId): void {
    const key = `${workspaceId}:${documentId}`;
    if (this.pendingJobs.has(key)) return;

    const job = (async () => {
      try {
        const doc = await this.repos.documentRepo.getDocumentById(workspaceId, documentId);
        if (!doc) {
          await this.repos.ragIndexRepo.deleteDocumentChunks(workspaceId, documentId);
          await this.oramaIndex.removeDocument(workspaceId, documentId);
          this.centroidCache.evictDocument(workspaceId, documentId);
          return;
        }
        await this.indexDocument(doc);
      } catch (err) {
        this.logger?.warn({ err, workspaceId, documentId }, "Background embedding indexing failed");
      } finally {
        this.pendingJobs.delete(key);
      }
    })();

    this.pendingJobs.set(key, job);
  }

  async reindexWorkspace(principal: Principal): Promise<ReindexSearchResult> {
    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);
    return reindexWorkspaceDocuments({
      repos: this.repos,
      principal,
      embedder,
      reindexProgress: this.reindexProgress,
      indexDoc: (doc) => this.indexDocument(doc),
    });
  }

  async searchChunks(
    principal: Principal,
    input: SearchChunksInput,
  ): Promise<readonly ChunkSearchHit[]> {
    const { searchSpaceIds, authorizedDocs } = await resolveAuthorizedDocs(
      this.repos,
      principal,
      input,
    );
    if (authorizedDocs.length === 0) return [];

    const authorizedDocMap = new Map(authorizedDocs.map((d) => [d.id, d]));
    const authorizedDocIds = authorizedDocs.map((d) => d.id);
    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);

    const { modelKey, dimensions, chunksByDocId } = await ensureHydratedAndIndexed({
      repos: this.repos,
      oramaIndex: this.oramaIndex,
      workspaceId: principal.workspaceId,
      authorizedDocs,
      embedder,
      fallbackProvider: this.fallbackProvider,
      indexDoc: (doc) => this.indexDocument(doc),
    });

    const ftsEntries =
      input.mode === "keyword" || input.mode === "hybrid"
        ? await collectFtsChunkHits({
            repos: this.repos,
            principal,
            input,
            searchSpaceIds,
            authorizedDocMap,
            chunksByDocId,
          })
        : [];

    if (input.mode === "keyword") {
      return searchKeywordWithFallback({
        oramaIndex: this.oramaIndex,
        principal,
        input,
        modelKey,
        dimensions,
        authorizedDocIds,
        searchSpaceIds,
        ftsEntries,
      });
    }

    const queryEmbResult = await embedTextsWithFallback({
      embedder,
      fallbackProvider: this.fallbackProvider,
      texts: [input.q],
      logger: this.logger,
    });
    return runSemanticOrHybridChunkSearch({
      oramaIndex: this.oramaIndex,
      principal,
      input,
      modelKey,
      dimensions,
      authorizedDocIds,
      searchSpaceIds,
      ftsEntries,
      queryVector: queryEmbResult.vectors[0] ?? [],
      queryModelKey: queryEmbResult.modelKey,
    });
  }

  async hybridSearch(
    principal: Principal,
    input: SemanticSearchInput,
    ctx?: ExecutionContext,
  ): Promise<SemanticSearchResult> {
    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);

    if (principal.kind === "token" && this.auditService) {
      await this.auditService
        .recordPrincipalEvent(
          principal,
          {
            transport: ctx?.transport ?? "rest",
            action: "semantic_search",
            resource: "search:semantic",
            spaceId: input.spaceId ?? null,
            decision: "allowed",
            summary: `Semantic search (${input.mode}): ${input.q.slice(0, 80)}`,
          },
          ctx,
        )
        .catch(() => {});
    }

    const chunkHits = await this.searchChunks(principal, {
      ...input,
      limit: Math.min(100, Math.max(input.limit * 4, 40)),
    });

    return {
      hits: deduplicateChunksToDocHits(chunkHits, input.limit),
      mode: input.mode,
      provider: embedder.providerName,
      model: embedder.model,
    };
  }

  async getRelatedDocuments(
    principal: Principal,
    documentId: DocumentId,
    limit = 10,
  ): Promise<readonly RelatedDocumentHit[]> {
    const sourceDoc = await this.repos.documentRepo.getDocumentById(
      principal.workspaceId,
      documentId,
    );
    if (!sourceDoc || sourceDoc.trashedAt !== null || isSystemInternalDocument(sourceDoc)) {
      throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
    }

    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertScope(
      principal.scope,
      "read",
      { spaceId: sourceDoc.spaceId, kind: sourceDoc.kind, tags: sourceDoc.tags },
      allSpaces,
    );

    const { authorizedDocs } = await resolveAuthorizedDocs(this.repos, principal, {});
    if (authorizedDocs.length === 0) {
      return [];
    }

    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);
    const modelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
    const candidateDocs = authorizedDocs.slice(0, MAX_RELATED_CANDIDATES);
    const bucket = await hydrateDocCentroids({
      ragIndexRepo: this.repos.ragIndexRepo,
      cache: this.centroidCache,
      workspaceId: principal.workspaceId,
      modelKey,
      candidateDocs,
      sourceDoc: { id: sourceDoc.id, updatedAt: sourceDoc.updatedAt },
    });

    const sourceCentroid = bucket.get(sourceDoc.id)?.vector ?? null;
    if (!sourceCentroid || sourceCentroid.length === 0) {
      this.scheduleIndexDocument(principal.workspaceId, sourceDoc.id);
      return [];
    }

    return rankRelatedDocuments({
      bucket,
      candidateDocs,
      sourceDocId: sourceDoc.id,
      sourceCentroid,
      limit,
    });
  }
}
