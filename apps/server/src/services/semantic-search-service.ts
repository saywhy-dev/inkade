import {
  asDocumentId,
  AUDIT_PRINCIPAL_KINDS,
  buildEmbeddingModelKey,
  CORE_ENTITY_TYPES,
  isSystemInternalDocument,
  type ContextualRelatedResponse,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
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
  AUDIT_DECISIONS,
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
import type { ComputeJobRunner } from "./compute/compute-job-runner.ts";
import {
  CompactVectorIndex,
  estimateVectorEntryBytes,
  formatVectorEntityKey,
} from "./semantic/compact-vector-index.ts";
import {
  assertAdminPrincipal,
  buildEntityScopePushdown,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  type LoadAuthorizedDocumentDeps,
} from "./scope-guard.ts";
import {
  accumulateChunkVector,
  buildRelatedDocumentHits,
  CentroidLruCache,
  computeFloat32CosineSimilarity,
  computeFloat32VectorNorm,
  finalizeTypedCentroid,
  RelatedTopKCollector,
  type TypedCentroidAccumulator,
} from "./semantic/centroid-cache.ts";
import { findContextualRelatedOp } from "./semantic/contextual-related.ts";
import {
  deduplicateChunksToEntityHits,
  executeSqlPushdownChunkSearch,
} from "./semantic/chunk-query.ts";
import {
  createEmbeddingProviderFromEnv,
  LocalEmbeddingProvider,
  resolveActiveEmbedder,
  testEmbeddingConnectionConfig,
} from "./semantic/embedding-providers.ts";
import { indexSingleDocument, loadAndIndexSingleEntity } from "./semantic/index-helpers.ts";
import {
  getWorkspaceSearchIndexStatus,
  reindexWorkspaceEntities,
} from "./semantic/workspace-ops.ts";
import type {
  ChunkSearchHit,
  EmbeddingFetchFn,
  EmbeddingProvider,
  ReindexProgressState,
  SearchChunksInput,
  SemanticRuntimeTransport,
  SemanticSearchKernel,
  SemanticSearchServiceOptions,
} from "./semantic/types.ts";

export type {
  ChunkSearchHit,
  EmbeddingFetchFn,
  EmbeddingProvider,
  SearchChunksInput,
  SemanticSearchKernel,
  SemanticSearchServiceOptions,
};

export class SemanticSearchService {
  private readonly injectedProvider: EmbeddingProvider | undefined;
  private readonly envFallbackProvider: EmbeddingProvider;
  private readonly fallbackProvider = new LocalEmbeddingProvider();
  private readonly transport: SemanticRuntimeTransport;
  private readonly auditService: AuditService | undefined;
  private readonly logger: ServerLogger | undefined;
  private readonly computeJobRunner: ComputeJobRunner | undefined;
  readonly vectorIndex: CompactVectorIndex;
  private readonly bgQueue = new Map<string, { readonly workspaceId: WorkspaceId; readonly target: EntityRef }>();
  private activeBgJobKey: string | null = null;
  private activeBgPump: Promise<void> | null = null;
  private readonly dirtyEntitiesByWorkspace = new Map<WorkspaceId, Set<string>>();
  private readonly opTails = new Map<string, Promise<void>>();
  private readonly dirtyWorkspaces = new Set<WorkspaceId>();
  private readonly postReindexDirtyKeys = new Map<WorkspaceId, Set<string>>();
  private readonly inFlightReindex = new Map<WorkspaceId, Promise<ReindexSearchResult>>();
  private readonly centroidCache: CentroidLruCache;
  private readonly reindexProgress = new Map<WorkspaceId, ReindexProgressState>();
  private disposing = false;

  constructor(
    private readonly kernel: SemanticSearchKernel,
    options?: SemanticSearchServiceOptions,
  ) {
    this.injectedProvider = options?.embeddingProvider;
    this.transport = createSafeFetchTransport(options);
    this.envFallbackProvider = createEmbeddingProviderFromEnv(this.transport.fetchFn);
    this.auditService = options?.auditService;
    this.logger = options?.logger;
    this.computeJobRunner = options?.computeJobRunner;
    this.centroidCache = new CentroidLruCache(
      options?.centroidCacheMaxEntries !== undefined
        ? { maxEntries: options.centroidCacheMaxEntries }
        : undefined,
    );
    this.vectorIndex =
      options?.vectorIndex ??
      new CompactVectorIndex(
        options?.vectorIndexBudgetBytes !== undefined
          ? { maxBudgetBytes: options.vectorIndexBudgetBytes }
          : undefined,
      );
  }

  setTestTransport(transport: SafeFetchTestTransport): void {
    applySafeFetchTransport(this.transport, transport);
  }

  private get authDeps(): LoadAuthorizedDocumentDeps {
    return this.kernel;
  }

  get providerName(): string {
    return (this.injectedProvider ?? this.envFallbackProvider).providerName;
  }

  get modelName(): string {
    return (this.injectedProvider ?? this.envFallbackProvider).model;
  }

  /** Returns an O(1) snapshot of centroid cache occupancy without scanning entries. */
  getCacheDiagnostics(): {
    readonly centroidCacheEntries: number;
    readonly centroidCacheBytes: number;
  } {
    return {
      centroidCacheEntries: this.centroidCache.size,
      centroidCacheBytes: this.centroidCache.totalBytes,
    };
  }

  private resolveActiveEmbedder(workspaceId: WorkspaceId): Promise<EmbeddingProvider> {
    return resolveActiveEmbedder({
      workspaceId,
      workspaceAuth: this.kernel.workspaceAuth,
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
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    return testEmbeddingConnectionConfig({
      workspaceId: principal.workspaceId,
      workspaceAuth: this.kernel.workspaceAuth,
      fallbackProvider: this.fallbackProvider,
      transport: this.transport,
      input,
    });
  }

  private get pendingJobsCount(): number {
    return this.bgQueue.size + (this.activeBgJobKey !== null ? 1 : 0);
  }

  async getIndexStatus(principal: Principal): Promise<SearchIndexStatus> {
    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);
    return getWorkspaceSearchIndexStatus({
      kernel: this.kernel,
      workspaceId: principal.workspaceId,
      embedder,
      pendingJobsCount: this.pendingJobsCount,
      progress: this.reindexProgress.get(principal.workspaceId),
    });
  }

  private runSerializedEntityOp<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.opTails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const cleanup = next.then(
      () => undefined,
      () => undefined,
    );
    this.opTails.set(key, cleanup);
    void cleanup
      .then(() => {
        if (this.opTails.get(key) === cleanup) this.opTails.delete(key);
      })
      .catch((err) => {
        this.logger?.warn({ err, key }, "Failed to release serialized entity op tail");
      });
    return next;
  }

  async indexDocument(
    doc: DocumentRecord,
    outlineNodes?: readonly OutlineNode[],
  ): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
    const key = `${doc.workspaceId}:document:${doc.id}`;
    return this.runSerializedEntityOp(key, async () => {
      const embedder = await this.resolveActiveEmbedder(doc.workspaceId);
      return indexSingleDocument({
        kernel: this.kernel,
        vectorIndex: this.vectorIndex,
        centroidCache: this.centroidCache,
        embedder,
        fallbackProvider: this.fallbackProvider,
        doc,
        outlineNodes,
        computeJobRunner: this.computeJobRunner,
        logger: this.logger,
      });
    });
  }

  async indexEntity(
    workspaceId: WorkspaceId,
    target: EntityRef,
  ): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
    const key = `${workspaceId}:${formatVectorEntityKey(target.entityType, target.entityId)}`;
    return this.runSerializedEntityOp(key, async () => {
      const embedder = await this.resolveActiveEmbedder(workspaceId);
      return loadAndIndexSingleEntity({
        kernel: this.kernel,
        vectorIndex: this.vectorIndex,
        centroidCache: this.centroidCache,
        embedder,
        fallbackProvider: this.fallbackProvider,
        workspaceId,
        target,
        computeJobRunner: this.computeJobRunner,
        logger: this.logger,
      });
    });
  }

  private async reconcileDegradedSlotsAfterDelete(workspaceId: WorkspaceId): Promise<void> {
    const degradedSlots = this.vectorIndex.getDegradedSlotsForWorkspace(workspaceId);
    for (const slot of degradedSlots) {
      const count = await this.kernel.searchRag.countEntityChunkVectors(workspaceId, {
        modelKey: slot.modelKey,
        dimensions: slot.dimensions,
        includeSystem: false,
      });
      this.vectorIndex.reconcileDegradedBudget(
        workspaceId,
        slot.modelKey,
        slot.dimensions,
        count * estimateVectorEntryBytes(slot.dimensions * 4),
      );
    }
  }

  /** Serializes entity eviction with in-flight indexing so deletes can never resurrect entries. */
  async removeEntity(workspaceId: WorkspaceId, target: EntityRef): Promise<void> {
    const key = `${workspaceId}:${formatVectorEntityKey(target.entityType, target.entityId)}`;
    await this.runSerializedEntityOp(key, async () => {
      await this.vectorIndex.removeEntity(workspaceId, target);
      await this.reconcileDegradedSlotsAfterDelete(workspaceId);
      if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        this.centroidCache.evictDocument(workspaceId, asDocumentId(target.entityId));
      }
    });
  }

  /** Serializes document eviction with in-flight indexing while preserving `vectorIndex.removeDocument` calls. */
  removeDocument(workspaceId: WorkspaceId, documentId: DocumentId): Promise<void> {
    const key = `${workspaceId}:document:${documentId}`;
    return this.runSerializedEntityOp(key, async () => {
      await this.vectorIndex.removeDocument(workspaceId, documentId);
      await this.reconcileDegradedSlotsAfterDelete(workspaceId);
      this.centroidCache.evictDocument(workspaceId, documentId);
    });
  }

  private startBgPump(): void {
    if (this.activeBgPump !== null || this.disposing) return;
    let currentPump: Promise<void> | null = null;
    const pump = (async () => {
      try {
        while (this.bgQueue.size > 0) {
          const first = this.bgQueue.entries().next();
          if (first.done) break;
          const [jobKey, item] = first.value;
          this.bgQueue.delete(jobKey);
          this.activeBgJobKey = jobKey;
          const entityKey = formatVectorEntityKey(item.target.entityType, item.target.entityId);
          this.dirtyEntitiesByWorkspace.get(item.workspaceId)?.delete(entityKey);
          try {
            await this.indexEntity(item.workspaceId, item.target);
          } catch (err) {
            this.logger?.warn(
              { err, workspaceId: item.workspaceId, target: item.target },
              "Background embedding indexing failed",
            );
          } finally {
            const needsRerun =
              !this.disposing &&
              (this.dirtyEntitiesByWorkspace.get(item.workspaceId)?.delete(entityKey) ?? false);
            if (needsRerun && !this.bgQueue.has(jobKey)) {
              this.bgQueue.set(jobKey, item);
            }
            this.activeBgJobKey = null;
          }
          if (this.bgQueue.size > 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
        }
      } finally {
        this.activeBgJobKey = null;
        if (this.activeBgPump === currentPump) {
          this.activeBgPump = null;
        }
      }
    })();
    currentPump = pump;
    this.activeBgPump = pump;
  }

  scheduleIndexEntity(workspaceId: WorkspaceId, target: EntityRef): void {
    if (this.disposing) return;
    const entityKey = formatVectorEntityKey(target.entityType, target.entityId);
    if (this.inFlightReindex.has(workspaceId)) {
      let postDirty = this.postReindexDirtyKeys.get(workspaceId);
      if (!postDirty) {
        postDirty = new Set<string>();
        this.postReindexDirtyKeys.set(workspaceId, postDirty);
      }
      postDirty.add(entityKey);
    }

    const jobKey = `${workspaceId}:${entityKey}`;
    if (this.activeBgJobKey === jobKey) {
      let dirtySet = this.dirtyEntitiesByWorkspace.get(workspaceId);
      if (!dirtySet) {
        dirtySet = new Set<string>();
        this.dirtyEntitiesByWorkspace.set(workspaceId, dirtySet);
      }
      dirtySet.add(entityKey);
      return;
    }
    if (!this.bgQueue.has(jobKey)) {
      this.bgQueue.set(jobKey, { workspaceId, target });
    }
    this.startBgPump();
  }

  scheduleIndexDocument(workspaceId: WorkspaceId, documentId: DocumentId): void {
    this.scheduleIndexEntity(workspaceId, { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: documentId });
  }

  /**
   * Crash self-heal: schedules re-indexing for active documents whose persisted semantic chunks
   * are missing (or have no embedding under the active model). In-flight jobs stay tracked by
   * `drainPendingJobs`, so graceful shutdown waits for them within its grace window.
   */
  async scheduleMissingChunkRepair(workspaceIds: readonly WorkspaceId[]): Promise<number> {
    let scheduled = 0;
    for (const workspaceId of workspaceIds) {
      let missingDocumentIds: readonly DocumentId[];
      try {
        const embedder = await this.resolveActiveEmbedder(workspaceId);
        const modelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
        missingDocumentIds = await this.kernel.searchRag.listDocumentIdsMissingChunksOrEmbeddings(
          workspaceId,
          modelKey,
        );
      } catch (err) {
        this.logger?.warn(
          { err, workspaceId },
          "Semantic startup repair could not inspect active embedding model",
        );
        try {
          missingDocumentIds = await this.kernel.searchRag.listDocumentIdsMissingChunksOrEmbeddings(
            workspaceId,
            null,
          );
        } catch (fallbackErr) {
          this.logger?.warn(
            { err: fallbackErr, workspaceId },
            "Semantic startup repair could not inspect missing chunks",
          );
          continue;
        }
      }
      for (const documentId of missingDocumentIds) {
        this.scheduleIndexDocument(workspaceId, documentId);
        scheduled += 1;
      }
    }
    return scheduled;
  }

  /** Stops accepting new background jobs while graceful shutdown drains existing work. */
  beginShutdown(): void {
    this.disposing = true;
  }

  /** Awaits every scheduled/indexing operation currently tracked by the service. */
  async drainPendingJobs(): Promise<void> {
    for (;;) {
      const tasks = new Set<Promise<unknown>>([
        ...(this.activeBgPump ? [this.activeBgPump] : []),
        ...this.inFlightReindex.values(),
        ...this.opTails.values(),
      ]);
      if (tasks.size === 0) return;
      await Promise.allSettled([...tasks]);
    }
  }

  async reindexWorkspace(principal: Principal): Promise<ReindexSearchResult> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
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
          this.vectorIndex.resetDegradedForReindex(principal.workspaceId);
          const embedder = await this.resolveActiveEmbedder(principal.workspaceId);
          lastResult = await reindexWorkspaceEntities({
            kernel: this.kernel,
            principal,
            embedder,
            reindexProgress: this.reindexProgress,
            indexDoc: (doc) => this.indexDocument(doc),
            indexEntity: (wsId, target) => this.indexEntity(wsId, target),
          });
          const postDirty = this.postReindexDirtyKeys.get(principal.workspaceId);
          if (postDirty && postDirty.size > 0) {
            const dirtyKeys = [...postDirty];
            postDirty.clear();
            for (const key of dirtyKeys) {
              const idx = key.indexOf(":");
              if (idx <= 0) continue;
              const entityType = key.slice(0, idx) as EntityRef["entityType"];
              const entityId = key.slice(idx + 1);
              await this.indexEntity(principal.workspaceId, { entityType, entityId });
            }
          }
        } while (this.dirtyWorkspaces.has(principal.workspaceId));
        return lastResult;
      } finally {
        this.dirtyWorkspaces.delete(principal.workspaceId);
        this.postReindexDirtyKeys.delete(principal.workspaceId);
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
    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);
    return executeSqlPushdownChunkSearch({
      kernel: this.kernel,
      vectorIndex: this.vectorIndex,
      embedder,
      fallbackProvider: this.fallbackProvider,
      principal,
      input,
      indexEntity: (wsId, target) => this.indexEntity(wsId, target),
      logger: this.logger,
    });
  }

  async hybridSearch(
    principal: Principal,
    input: SemanticSearchInput,
    ctx?: ExecutionContext,
  ): Promise<SemanticSearchResult> {
    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);

    if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token && this.auditService) {
      await this.auditService
        .recordPrincipalEvent(
          principal,
          {
            transport: ctx?.transport ?? "rest",
            action: "semantic_search",
            resource: "search:semantic",
            spaceId: input.spaceId ?? null,
            decision: AUDIT_DECISIONS.byKey.Allowed,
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
      hits: deduplicateChunksToEntityHits(chunkHits, input.limit),
      mode: input.mode,
      provider: embedder.providerName,
      model: embedder.model,
    };
  }

  private async fetchAndCacheCentroidBatch(params: {
    readonly workspaceId: WorkspaceId;
    readonly modelKey: string;
    readonly scopeFilter: ReturnType<typeof buildScopeFilter>;
    readonly docIds: readonly DocumentId[];
    readonly updatedAtByDocId: ReadonlyMap<DocumentId, string>;
    readonly onCentroid: (docId: DocumentId, vector: Float32Array | null) => void;
  }): Promise<void> {
    const { workspaceId, modelKey, scopeFilter, docIds, updatedAtByDocId, onCentroid } = params;
    if (docIds.length === 0) return;

    const VECTOR_PAGE_SIZE = 512;
    const accumulators = new Map<DocumentId, TypedCentroidAccumulator>();
    let afterChunkId: string | undefined;
    for (;;) {
      const page = await this.kernel.searchRag.listEntityChunkVectorsTyped(workspaceId, {
        modelKey,
        entityTypes: ["document"],
        entityIds: docIds,
        spaceIds: scopeFilter.spaceIds,
        allowedEntityTypes: scopeFilter.allowedEntityTypes,
        tagAllowlist: scopeFilter.tagAllowlist,
        allowedTrustTiers: scopeFilter.allowedTrustTiers,
        includeSystem: false,
        limit: VECTOR_PAGE_SIZE,
        ...(afterChunkId !== undefined ? { afterChunkId } : {}),
      });
      if (page.length === 0) break;
      for (const row of page) {
        if (row.entityType !== CORE_ENTITY_TYPES.byKey.Document || row.vector.length === 0) continue;
        accumulateChunkVector(accumulators, row.entityId as DocumentId, row.vector);
      }
      if (page.length < VECTOR_PAGE_SIZE) break;
      const lastChunkId = page[page.length - 1]?.chunkId;
      if (!lastChunkId || lastChunkId === afterChunkId) break;
      afterChunkId = lastChunkId;
    }

    for (const docId of docIds) {
      const updatedAt = updatedAtByDocId.get(docId);
      if (updatedAt === undefined) continue;
      const centroid = finalizeTypedCentroid(accumulators.get(docId));
      if (centroid !== null) {
        this.centroidCache.updateTypedVectorIfFresh(workspaceId, modelKey, docId, {
          updatedAt,
          vector: centroid,
        });
      }
      onCentroid(docId, centroid);
    }
  }

  private async resolveSourceCentroid(params: {
    readonly workspaceId: WorkspaceId;
    readonly modelKey: string;
    readonly scopeFilter: ReturnType<typeof buildScopeFilter>;
    readonly sourceDocId: DocumentId;
    readonly sourceUpdatedAt: string;
  }): Promise<{ readonly vector: Float32Array; readonly norm: number } | null> {
    const { workspaceId, modelKey, scopeFilter, sourceDocId, sourceUpdatedAt } = params;
    const cached = this.centroidCache.getTypedVector(workspaceId, modelKey, sourceDocId);
    if (cached && cached.updatedAt === sourceUpdatedAt && cached.vector !== null) {
      const norm = computeFloat32VectorNorm(cached.vector);
      if (norm > 0) return { vector: cached.vector, norm };
    }

    let resolved: Float32Array | null = null;
    await this.fetchAndCacheCentroidBatch({
      workspaceId,
      modelKey,
      scopeFilter,
      docIds: [sourceDocId],
      updatedAtByDocId: new Map([[sourceDocId, sourceUpdatedAt]]),
      onCentroid: (_docId, vector) => {
        resolved = vector;
      },
    });
    if (!resolved) return null;
    const norm = computeFloat32VectorNorm(resolved);
    return norm > 0 ? { vector: resolved, norm } : null;
  }

  async getRelatedDocuments(
    principal: Principal,
    documentId: DocumentId,
    limit = 10,
  ): Promise<readonly RelatedDocumentHit[]> {
    const { doc: sourceDoc, allSpaces } = await loadAuthorizedActiveDocument(
      this.authDeps,
      principal,
      documentId,
      "read",
      { excludeSystemInternal: true },
    );

    const pushdown = buildEntityScopePushdown(principal, allSpaces, "document");
    if (pushdown.isEmpty) return [];
    const scopeFilter = buildScopeFilter(principal, allSpaces);

    const embedder = await this.resolveActiveEmbedder(principal.workspaceId);
    const modelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);

    const authorizedKeys = await this.kernel.searchRag.listAuthorizedVectorEntityKeys(
      principal.workspaceId,
      {
        modelKey,
        entityTypes: ["document"],
        spaceIds: scopeFilter.spaceIds,
        allowedEntityTypes: scopeFilter.allowedEntityTypes,
        tagAllowlist: scopeFilter.tagAllowlist,
        allowedTrustTiers: scopeFilter.allowedTrustTiers,
        includeSystem: false,
      },
    );

    const docPrefix = `${CORE_ENTITY_TYPES.byKey.Document}:`;
    const candidateDocIds: DocumentId[] = [];
    let sourceIndexed = false;
    for (const key of authorizedKeys.entityKeys) {
      if (!key.startsWith(docPrefix)) continue;
      const docId = asDocumentId(key.slice(docPrefix.length));
      if (docId === sourceDoc.id) {
        sourceIndexed = true;
      } else {
        candidateDocIds.push(docId);
      }
    }

    if (!sourceIndexed) {
      this.scheduleIndexDocument(principal.workspaceId, sourceDoc.id);
      return [];
    }

    const source = await this.resolveSourceCentroid({
      workspaceId: principal.workspaceId,
      modelKey,
      scopeFilter,
      sourceDocId: sourceDoc.id,
      sourceUpdatedAt: sourceDoc.updatedAt,
    });
    if (!source) {
      this.scheduleIndexDocument(principal.workspaceId, sourceDoc.id);
      return [];
    }
    if (candidateDocIds.length === 0) return [];

    const docsById = await this.kernel.proseTree.getDocumentSummariesByIds(
      principal.workspaceId,
      candidateDocIds,
    );

    const topK = new RelatedTopKCollector(limit);
    const staleOrMissingDocIds: DocumentId[] = [];
    const updatedAtByDocId = new Map<DocumentId, string>();
    for (const docId of candidateDocIds) {
      const doc = docsById.get(docId);
      if (!doc || doc.trashedAt !== null || isSystemInternalDocument(doc)) {
        this.centroidCache.evictDocument(principal.workspaceId, docId);
        continue;
      }
      const cached = this.centroidCache.peekTypedVector(principal.workspaceId, modelKey, docId);
      if (cached && cached.updatedAt === doc.updatedAt && cached.vector !== null) {
        topK.offer(
          docId,
          computeFloat32CosineSimilarity(source.vector, cached.vector, source.norm),
        );
        continue;
      }
      staleOrMissingDocIds.push(docId);
      updatedAtByDocId.set(docId, doc.updatedAt);
    }

    const CENTROID_FETCH_DOC_BATCH_SIZE = 200;
    for (let offset = 0; offset < staleOrMissingDocIds.length; offset += CENTROID_FETCH_DOC_BATCH_SIZE) {
      const batchIds = staleOrMissingDocIds.slice(offset, offset + CENTROID_FETCH_DOC_BATCH_SIZE);
      await this.fetchAndCacheCentroidBatch({
        workspaceId: principal.workspaceId,
        modelKey,
        scopeFilter,
        docIds: batchIds,
        updatedAtByDocId,
        onCentroid: (docId, vector) => {
          if (vector === null) return;
          topK.offer(docId, computeFloat32CosineSimilarity(source.vector, vector, source.norm));
        },
      });
    }

    return buildRelatedDocumentHits(topK.toSortedArray(), docsById);
  }

  findContextualRelated(
    principal: Principal,
    input: ParsedContextualRelatedInput,
  ): Promise<ContextualRelatedResponse> {
    return findContextualRelatedOp({
      principal,
      input,
      searchChunks: (p, q) => this.searchChunks(p, q),
    });
  }

  dispose(): void {
    this.disposing = true;
    this.bgQueue.clear();
    this.activeBgJobKey = null;
    this.activeBgPump = null;
    this.dirtyEntitiesByWorkspace.clear();
    this.opTails.clear();
    this.dirtyWorkspaces.clear();
    this.postReindexDirtyKeys.clear();
    this.inFlightReindex.clear();
    this.reindexProgress.clear();
    this.centroidCache.clear();
    this.vectorIndex.clearAll();
  }
}
