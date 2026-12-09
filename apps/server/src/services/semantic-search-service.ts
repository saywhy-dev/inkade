import {
  buildEmbeddingModelKey,
  cleanDisplaySnippet,
  type ContextualRelatedHit,
  type ContextualRelatedResponse,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type ParsedContextualRelatedInput,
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
import {
  applySafeFetchTransport,
  createSafeFetchTransport,
  type SafeFetchTestTransport,
} from "../lib/ssrf-fetch.ts";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { OramaIndexService } from "./orama-index-service.ts";
import {
  assertAdminPrincipal,
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  type LoadAuthorizedDocumentDeps,
} from "./scope-guard.ts";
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
} from "./semantic/types.ts";export type {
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
  private readonly dirtyDocsByWorkspace = new Map<WorkspaceId, Set<DocumentId>>();
  private readonly docOpTails = new Map<string, Promise<void>>();
  private readonly dirtyWorkspaces = new Set<WorkspaceId>();
  private readonly postReindexDirtyDocs = new Map<WorkspaceId, Set<DocumentId>>();
  private readonly inFlightReindex = new Map<WorkspaceId, Promise<ReindexSearchResult>>();
  private readonly centroidCache = new CentroidLruCache();
  private readonly reindexProgress = new Map<WorkspaceId, ReindexProgressState>();

  constructor(
    private readonly repos: SemanticSearchRepos,
    options?: SemanticSearchServiceOptions,
  ) {
    this.injectedProvider = options?.embeddingProvider;
    this.transport = createSafeFetchTransport(options);
    const fetchFn = this.transport.fetchFn;
    this.envFallbackProvider = createEmbeddingProviderFromEnv(fetchFn);
    this.auditService = options?.auditService;
    this.logger = options?.logger;
    this.oramaIndex = options?.oramaIndex ?? new OramaIndexService();
  }

  setTestTransport(transport: SafeFetchTestTransport): void {
    applySafeFetchTransport(this.transport, transport);
  }

  private get authDeps(): LoadAuthorizedDocumentDeps {
    return { documentRepo: this.repos.documentRepo, spaceRepo: this.repos.spaceRepo };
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

  private markDocDirty(workspaceId: WorkspaceId, documentId: DocumentId): void {
    let dirtySet = this.dirtyDocsByWorkspace.get(workspaceId);
    if (!dirtySet) {
      dirtySet = new Set<DocumentId>();
      this.dirtyDocsByWorkspace.set(workspaceId, dirtySet);
    }
    dirtySet.add(documentId);
  }

  private clearDocDirty(workspaceId: WorkspaceId, documentId: DocumentId): void {
    const dirtySet = this.dirtyDocsByWorkspace.get(workspaceId);
    if (!dirtySet) return;
    dirtySet.delete(documentId);
    if (dirtySet.size === 0) {
      this.dirtyDocsByWorkspace.delete(workspaceId);
    }
  }

  private isDocDirty(workspaceId: WorkspaceId, documentId: DocumentId): boolean {
    return this.dirtyDocsByWorkspace.get(workspaceId)?.has(documentId) ?? false;
  }

  private runSerializedDocOp<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.docOpTails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const cleanup = next.then(
      () => undefined,
      () => undefined,
    );
    this.docOpTails.set(key, cleanup);
    void cleanup
      .then(() => {
        if (this.docOpTails.get(key) === cleanup) {
          this.docOpTails.delete(key);
        }
      })
      .catch((err) => {
        this.logger?.warn({ err, key }, "Failed to release serialized document op tail");
      });
    return next;
  }

  private async indexDocumentUnlocked(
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

  async indexDocument(
    doc: DocumentRecord,
    outlineNodes?: readonly OutlineNode[],
  ): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
    const key = `${doc.workspaceId}:${doc.id}`;
    return this.runSerializedDocOp(key, () => this.indexDocumentUnlocked(doc, outlineNodes));
  }

  scheduleIndexDocument(workspaceId: WorkspaceId, documentId: DocumentId): void {
    if (this.inFlightReindex.has(workspaceId)) {
      let postDirty = this.postReindexDirtyDocs.get(workspaceId);
      if (!postDirty) {
        postDirty = new Set<DocumentId>();
        this.postReindexDirtyDocs.set(workspaceId, postDirty);
      }
      postDirty.add(documentId);
    }

    const key = `${workspaceId}:${documentId}`;
    if (this.pendingJobs.has(key)) {
      this.markDocDirty(workspaceId, documentId);
      return;
    }

    const job = (async () => {
      try {
        let shouldRun = true;
        while (shouldRun) {
          this.clearDocDirty(workspaceId, documentId);
          try {
            await this.runSerializedDocOp(key, async () => {
              const doc = await this.repos.documentRepo.getDocumentById(workspaceId, documentId);
              if (!doc) {
                await this.repos.ragIndexRepo.deleteDocumentChunks(workspaceId, documentId);
                await this.oramaIndex.removeDocument(workspaceId, documentId);
                this.centroidCache.evictDocument(workspaceId, documentId);
                return;
              }
              await this.indexDocumentUnlocked(doc);
            });
          } catch (err) {
            this.logger?.warn({ err, workspaceId, documentId }, "Background embedding indexing failed");
          }
          shouldRun = this.isDocDirty(workspaceId, documentId);
        }
      } finally {
        this.clearDocDirty(workspaceId, documentId);
        this.pendingJobs.delete(key);
      }
    })();

    this.pendingJobs.set(key, job);
  }

  async reindexWorkspace(principal: Principal): Promise<ReindexSearchResult> {
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);

    const existing = this.inFlightReindex.get(principal.workspaceId);
    if (existing) {
      this.dirtyWorkspaces.add(principal.workspaceId);
      return existing;
    }

    const run = (async (): Promise<ReindexSearchResult> => {
      try {
        let lastResult!: ReindexSearchResult;
        do {
          this.dirtyWorkspaces.delete(principal.workspaceId);
          const embedder = await this.resolveActiveEmbedder(principal.workspaceId);
          lastResult = await reindexWorkspaceDocuments({
            repos: this.repos,
            principal,
            embedder,
            reindexProgress: this.reindexProgress,
            indexDoc: (doc) => this.indexDocument(doc),
          });
          const postDirty = this.postReindexDirtyDocs.get(principal.workspaceId);
          if (postDirty && postDirty.size > 0) {
            const dirtyIds = [...postDirty];
            postDirty.clear();
            for (const docId of dirtyIds) {
              await this.runSerializedDocOp(`${principal.workspaceId}:${docId}`, async () => {
                const freshDoc = await this.repos.documentRepo.getDocumentById(
                  principal.workspaceId,
                  docId,
                );
                if (!freshDoc) {
                  await this.repos.ragIndexRepo.deleteDocumentChunks(principal.workspaceId, docId);
                  await this.oramaIndex.removeDocument(principal.workspaceId, docId);
                  this.centroidCache.evictDocument(principal.workspaceId, docId);
                  return;
                }
                await this.indexDocumentUnlocked(freshDoc);
              });
            }
          }
        } while (this.dirtyWorkspaces.has(principal.workspaceId));
        return lastResult;
      } finally {
        this.dirtyWorkspaces.delete(principal.workspaceId);
        this.postReindexDirtyDocs.delete(principal.workspaceId);
        this.inFlightReindex.delete(principal.workspaceId);
      }
    })();

    this.inFlightReindex.set(principal.workspaceId, run);
    return run;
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
      scheduleIndex: (documentId) =>
        this.scheduleIndexDocument(principal.workspaceId, documentId),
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
        .catch((err) => {
          this.logger?.warn({ err }, "Failed to record semantic search audit entry");
        });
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
    const { doc: sourceDoc } = await loadAuthorizedActiveDocument(
      this.authDeps,
      principal,
      documentId,
      "read",
      { excludeSystemInternal: true },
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

  async findContextualRelated(
    principal: Principal,
    input: ParsedContextualRelatedInput,
  ): Promise<ContextualRelatedResponse> {
    const cleanText = input.text.trim();
    if (cleanText.length < 10) {
      return { hits: [] };
    }
    const querySeed = [
      input.title?.trim() ?? "",
      cleanText.length > 800
        ? `${cleanText.slice(0, 360)} ${cleanText.slice(-360)}`
        : cleanText,
    ]
      .filter(Boolean)
      .join(" ")
      .slice(0, 480);

    const excludedIds = new Set<string>([
      ...(input.excludeDocumentId ? [input.excludeDocumentId] : []),
      ...(input.excludeLinkedIds ?? []),
    ]);

    const chunkHits = await this.searchChunks(principal, {
      q: querySeed,
      mode: "hybrid",
      limit: 24,
    });

    const docHits = deduplicateChunksToDocHits(chunkHits, 12);
    const byDocId = new Map<string, ContextualRelatedHit>();

    const recordHits = (hits: readonly ReturnType<typeof deduplicateChunksToDocHits>[number][]) => {
      for (const hit of hits) {
        if (excludedIds.has(hit.documentId)) continue;
        if (hit.score < input.minScore) continue;
        const existing = byDocId.get(hit.documentId);
        if (existing && existing.score >= hit.score) continue;
        const excerpt =
          cleanDisplaySnippet(hit.snippet, {
            title: hit.title,
            headingPath: hit.headingPath,
            maxLength: 180,
          }) || hit.title;
        byDocId.set(hit.documentId, {
          documentId: hit.documentId,
          title: hit.title,
          spaceId: hit.spaceId,
          kind: hit.kind,
          matchedExcerpt: excerpt,
          matchReason:
            hit.matchSource === "semantic"
              ? "semantic"
              : hit.matchSource === "keyword"
                ? "keyword"
                : (hit.semanticScore ?? 0) >= (hit.keywordScore ?? 0)
                  ? "semantic"
                  : "keyword",
          score: hit.score,
          updatedAt: hit.updatedAt,
        });
      }
    };

    recordHits(docHits);

    // Fallback for long natural-language drafts when local FTS5 AND-query on the full paragraph
    // misses notes that share specific key terms or headings.
    if (byDocId.size < input.limit) {
      const terms = extractDistinctiveContextualTerms(querySeed, 5);
      for (const term of terms) {
        if (byDocId.size >= input.limit * 2) break;
        const termChunks = await this.searchChunks(principal, {
          q: term,
          mode: "keyword",
          limit: 8,
        });
        recordHits(deduplicateChunksToDocHits(termChunks, 6));
      }
    }

    const results = [...byDocId.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, input.limit);

    return { hits: results };
  }

  dispose(): void {
    this.pendingJobs.clear();
    this.dirtyDocsByWorkspace.clear();
    this.docOpTails.clear();
    this.dirtyWorkspaces.clear();
    this.postReindexDirtyDocs.clear();
    this.inFlightReindex.clear();
    this.reindexProgress.clear();
    this.centroidCache.clear();
    this.oramaIndex.clearAll();
  }
}

const CONTEXTUAL_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "will", "into",
  "about", "your", "their", "what", "when", "where", "which", "while", "then",
  "http", "https", "www", "com", "org", "true", "false", "null", "undefined",
]);

function extractDistinctiveContextualTerms(seed: string, maxTerms: number): string[] {
  const cleaned = seed
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`#*>\[\]()_~]/g, " ");
  const freq = new Map<string, { raw: string; count: number; weight: number }>();

  const latinMatches = cleaned.match(/[A-Za-z][A-Za-z0-9_-]{3,40}/g) ?? [];
  for (const token of latinMatches) {
    const key = token.toLowerCase();
    if (CONTEXTUAL_STOP_WORDS.has(key)) continue;
    const isSpecificIdentifier = /[A-Z].*[A-Z]|\d|[_-]/.test(token);
    const weight = (isSpecificIdentifier ? 3 : 1) + Math.min(token.length, 16) / 8;
    const cur = freq.get(key);
    if (cur) {
      cur.count += 1;
    } else {
      freq.set(key, { raw: token, count: 1, weight });
    }
  }

  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]{2,12}/g) ?? [];
  for (const run of cjkRuns) {
    const token = run.length > 6 ? run.slice(0, 6) : run;
    const cur = freq.get(token);
    if (cur) {
      cur.count += 1;
    } else {
      freq.set(token, { raw: token, count: 1, weight: 1 + token.length / 6 });
    }
  }

  return [...freq.values()]
    .sort((a, b) => b.weight * Math.log2(b.count + 1) - a.weight * Math.log2(a.count + 1))
    .slice(0, maxTerms)
    .map((entry) => entry.raw);
}
