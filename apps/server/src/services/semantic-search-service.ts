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
  buildRelatedDocumentHits,
  CentroidLruCache,
  rankRelatedDocumentCentroids,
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
      const docs = await this.kernel.proseTree.listDocumentSummaries(workspaceId, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      });
      if (docs.length === 0) continue;
      const chunks = await this.kernel.searchRag.listEntityChunks(workspaceId, {
        includeSystem: false,
      });
      const documentChunks = new Map<string, string[]>();
      for (const chunk of chunks) {
        if (chunk.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
        const list = documentChunks.get(chunk.entityId) ?? [];
        list.push(chunk.id);
        documentChunks.set(chunk.entityId, list);
      }

      let docsMissingEmbedding = new Set<string>();
      try {
        const embedder = await this.resolveActiveEmbedder(workspaceId);
        const modelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
        const embeddings = await this.kernel.searchRag.listChunkEmbeddings(workspaceId, modelKey, {
          includeSystem: false,
        });
        const embeddedIds = new Set<string>(
          embeddings.map((embedding) => String(embedding.chunkId)),
        );
        docsMissingEmbedding = new Set(
          [...documentChunks.entries()]
            .filter(([, ids]) => ids.some((id) => !embeddedIds.has(id)))
            .map(([docId]) => docId),
        );
      } catch (err) {
        this.logger?.warn({ err, workspaceId }, "Semantic startup repair could not inspect embeddings");
      }

      for (const doc of docs) {
        if (isSystemInternalDocument(doc)) continue;
        if (!documentChunks.has(doc.id) || docsMissingEmbedding.has(doc.id)) {
          this.scheduleIndexDocument(workspaceId, doc.id);
          scheduled += 1;
        }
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
    const VECTOR_PAGE_SIZE = 512;
    const accumulators = new Map<DocumentId, { sum: Float64Array; count: number }>();
    let afterChunkId: string | undefined;
    for (;;) {
      const page = await this.kernel.searchRag.listEntityChunkVectorsTyped(principal.workspaceId, {
        modelKey,
        entityTypes: ["document"],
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
        const docId = row.entityId as DocumentId;
        let acc = accumulators.get(docId);
        if (!acc) {
          acc = { sum: new Float64Array(row.vector.length), count: 0 };
          accumulators.set(docId, acc);
        }
        if (acc.sum.length !== row.vector.length) continue;
        for (let i = 0; i < row.vector.length; i += 1) {
          acc.sum[i] = (acc.sum[i] ?? 0) + (row.vector[i] ?? 0);
        }
        acc.count += 1;
      }
      if (page.length < VECTOR_PAGE_SIZE) break;
      afterChunkId = page[page.length - 1]?.chunkId;
    }

    const centroids = new Map<DocumentId, readonly number[]>();
    for (const [docId, acc] of accumulators) {
      if (acc.count === 0) continue;
      const avg = new Array<number>(acc.sum.length);
      for (let i = 0; i < acc.sum.length; i += 1) {
        avg[i] = (acc.sum[i] ?? 0) / acc.count;
      }
      centroids.set(docId, avg);
    }

    const { sourceCentroid, scoredDocIds } = rankRelatedDocumentCentroids({
      cache: this.centroidCache,
      workspaceId: principal.workspaceId,
      modelKey,
      centroids,
      sourceDoc: { id: sourceDoc.id, updatedAt: sourceDoc.updatedAt },
      limit,
    });

    if (!sourceCentroid || sourceCentroid.length === 0) {
      this.scheduleIndexDocument(principal.workspaceId, sourceDoc.id);
      return [];
    }

    const docsById = await this.kernel.proseTree.getDocumentSummariesByIds(
      principal.workspaceId,
      scoredDocIds.map((entry) => entry.docId),
    );
    return buildRelatedDocumentHits(scoredDocIds, docsById);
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
