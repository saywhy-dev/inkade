import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  buildEmbeddingModelKey,
  CORE_ENTITY_TYPES,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  DOCUMENT_VISIBILITIES,
  EMBEDDING_PROVIDER_PRESETS,
  isSystemInternalDocument,
  type ChunkEmbeddingRecord,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type EntityChunkDraft,
  type EntityChunkId,
  type EntityChunkRecord,
  type EntityRef,
  type OutlineNode,
  type ProjectId,
  type WorkspaceId,
} from "@inkade/core";
import { averageVectors } from "../../lib/rag.ts";
import type { ServerLogger } from "../../logger.ts";
import type { ComputeJobRunner } from "../compute/compute-job-runner.ts";
import type { ChunkJsonlDraftRecord } from "../compute/job-protocol.ts";
import {
  estimateVectorEntryBytes,
  type CompactVectorIndex,
  type VectorChunkEntry,
} from "./compact-vector-index.ts";
import { computeFloat32VectorNorm, type CentroidLruCache } from "./centroid-cache.ts";
import { embedTextsWithFallback, type LocalEmbeddingProvider } from "./embedding-providers.ts";
import {
  buildDocumentHydrationPayload,
  buildEntityChunkDrafts,
  loadEntityHydrationPayload,
  toChunkEntityInput,
  type EntityHydrationPayload,
} from "./entity-payload.ts";
import type { EmbeddingProvider, SemanticSearchKernel } from "./types.ts";

function hasPositiveFloat32Norm(vector: readonly number[]): boolean {
  if (vector.length === 0) return false;
  let normSq = 0;
  for (let i = 0; i < vector.length; i += 1) {
    const v = vector[i];
    if (v === undefined || !Number.isFinite(v)) return false;
    const f = Math.fround(v);
    if (!Number.isFinite(f)) return false;
    normSq += f * f;
  }
  if (!Number.isFinite(normSq) || normSq <= 0) return false;
  const norm = Math.sqrt(normSq);
  return Number.isFinite(norm) && norm > 0;
}

async function resolveMissingChunkEmbeddings(params: {
  readonly kernel: SemanticSearchKernel;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
  readonly updatedAt: string;
  readonly persistedChunks: readonly EntityChunkRecord[];
  readonly drafts: readonly EntityChunkDraft[];
  readonly precomputedLocalVectors: readonly (readonly number[])[] | null;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly preferredModelKey: string;
  readonly logger?: ServerLogger | undefined;
}): Promise<{
  readonly effectiveModelKey: string;
  readonly changedEmbeddings: boolean;
  readonly embByChunkId: Map<EntityChunkId, ChunkEmbeddingRecord>;
}> {
  const {
    kernel,
    workspaceId,
    target,
    updatedAt,
    persistedChunks,
    drafts,
    precomputedLocalVectors,
    embedder,
    fallbackProvider,
    preferredModelKey,
    logger,
  } = params;
  const existingChunkEmbeddings = await kernel.searchRag.listChunkEmbeddings(
    workspaceId,
    preferredModelKey,
    { entityType: target.entityType, entityIds: [target.entityId] },
  );
  const embByChunkId = new Map<EntityChunkId, ChunkEmbeddingRecord>(
    existingChunkEmbeddings.map((e) => [e.chunkId, e]),
  );

  const missingChunks = persistedChunks.filter((c) => {
    const existing = embByChunkId.get(c.id);
    return !existing || !hasPositiveFloat32Norm(existing.vector);
  });
  if (missingChunks.length === 0) {
    return { effectiveModelKey: preferredModelKey, changedEmbeddings: false, embByChunkId };
  }

  const canReusePrecomputedLocal =
    embedder.providerName === EMBEDDING_PROVIDER_PRESETS.byKey.Local &&
    precomputedLocalVectors !== null &&
    precomputedLocalVectors.length === drafts.length &&
    missingChunks.every((chunk) => {
      const draft = drafts[chunk.chunkIndex];
      const vec = precomputedLocalVectors[chunk.chunkIndex];
      return (
        draft !== undefined &&
        draft.contentHash === chunk.contentHash &&
        vec !== undefined &&
        hasPositiveFloat32Norm(vec)
      );
    });

  let embedded: { readonly vectors: readonly (readonly number[])[]; readonly modelKey: string };
  if (canReusePrecomputedLocal) {
    const vectors: (readonly number[])[] = [];
    for (const chunk of missingChunks) {
      const vec = precomputedLocalVectors[chunk.chunkIndex];
      if (!vec || vec.length === 0) {
        throw new Error(`Missing precomputed local embedding for chunk index ${chunk.chunkIndex}`);
      }
      vectors.push(vec);
    }
    embedded = { vectors, modelKey: preferredModelKey };
  } else {
    embedded = await embedTextsWithFallback({
      embedder,
      fallbackProvider,
      texts: missingChunks.map((c) => c.contentText),
      logger,
    });
  }
  const effectiveModelKey = embedded.modelKey;

  const toStore = missingChunks.map((chunk, idx) => {
    const vector = embedded.vectors[idx] ?? [];
    return { chunkId: chunk.id, modelKey: effectiveModelKey, dimensions: vector.length, vector };
  });
  await kernel.searchRag.upsertChunkEmbeddings(workspaceId, toStore);

  if (effectiveModelKey === preferredModelKey) {
    for (const item of toStore) {
      embByChunkId.set(item.chunkId, { ...item, workspaceId, updatedAt });
    }
    return { effectiveModelKey, changedEmbeddings: true, embByChunkId };
  }

  const fallbackList = await kernel.searchRag.listChunkEmbeddings(workspaceId, effectiveModelKey, {
    entityType: target.entityType,
    entityIds: [target.entityId],
  });
  embByChunkId.clear();
  for (const item of fallbackList) {
    embByChunkId.set(item.chunkId, item);
  }

  const missingUnderFallback = persistedChunks.filter((c) => {
    const existing = embByChunkId.get(c.id);
    return !existing || !hasPositiveFloat32Norm(existing.vector);
  });
  if (missingUnderFallback.length > 0) {
    const fallbackVecs = await fallbackProvider.embedMany(
      missingUnderFallback.map((c) => c.contentText),
    );
    const extraStore = missingUnderFallback.map((c, idx) => ({
      chunkId: c.id,
      modelKey: effectiveModelKey,
      dimensions: (fallbackVecs[idx] ?? []).length,
      vector: fallbackVecs[idx] ?? [],
    }));
    await kernel.searchRag.upsertChunkEmbeddings(workspaceId, extraStore);
    for (const item of extraStore) {
      embByChunkId.set(item.chunkId, { ...item, workspaceId, updatedAt });
    }
  }

  return { effectiveModelKey, changedEmbeddings: true, embByChunkId };
}

async function reconcileDegradedVectorSlots(
  kernel: SemanticSearchKernel,
  vectorIndex: CompactVectorIndex,
  workspaceId: WorkspaceId,
): Promise<void> {
  const degradedSlots = vectorIndex.getDegradedSlotsForWorkspace(workspaceId);
  for (const slot of degradedSlots) {
    const count = await kernel.searchRag.countEntityChunkVectors(workspaceId, {
      modelKey: slot.modelKey,
      dimensions: slot.dimensions,
      includeSystem: false,
    });
    vectorIndex.reconcileDegradedBudget(
      workspaceId,
      slot.modelKey,
      slot.dimensions,
      count * estimateVectorEntryBytes(slot.dimensions * 4),
    );
  }
}

async function removeEntityFromSearchIndexes(params: {
  readonly kernel: SemanticSearchKernel;
  readonly vectorIndex: CompactVectorIndex;
  readonly centroidCache: CentroidLruCache;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
}): Promise<void> {
  const { kernel, vectorIndex, centroidCache, workspaceId, target } = params;
  await kernel.searchRag.deleteEntityChunks(workspaceId, target);
  await vectorIndex.removeEntity(workspaceId, target);
  await reconcileDegradedVectorSlots(kernel, vectorIndex, workspaceId);
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    centroidCache.evictDocument(workspaceId, asDocumentId(target.entityId));
  }
}

const MAX_INDEX_STALE_RETRIES = 2;

function haveSameTagSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  if (leftSet.size !== rightSet.size) return false;
  for (const tag of leftSet) {
    if (!rightSet.has(tag)) return false;
  }
  return true;
}

function hasSameIndexedMetadata(
  before: Pick<EntityHydrationPayload, "updatedAt" | "spaceId" | "trustTier" | "tags">,
  after: Pick<EntityHydrationPayload, "updatedAt" | "spaceId" | "trustTier" | "tags">,
): boolean {
  return (
    before.updatedAt === after.updatedAt &&
    before.spaceId === after.spaceId &&
    before.trustTier === after.trustTier &&
    haveSameTagSet(before.tags, after.tags)
  );
}

type FreshEntityGuardResult =
  | { readonly action: "proceed" }
  | { readonly action: "retry"; readonly payload: EntityHydrationPayload }
  | { readonly action: "aborted" };

async function recheckEntityFreshness(params: {
  readonly kernel: SemanticSearchKernel;
  readonly vectorIndex: CompactVectorIndex;
  readonly centroidCache: CentroidLruCache;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
  readonly expected: EntityHydrationPayload;
  readonly canRetry: boolean;
}): Promise<FreshEntityGuardResult> {
  if (params.target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const freshMeta = await params.kernel.proseTree.getDocumentIndexFreshnessMeta(
      params.workspaceId,
      asDocumentId(params.target.entityId),
    );
    if (
      !freshMeta ||
      freshMeta.trashedAt !== null ||
      freshMeta.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden
    ) {
      await removeEntityFromSearchIndexes(params);
      return { action: "aborted" };
    }
    if (hasSameIndexedMetadata(params.expected, freshMeta)) {
      return { action: "proceed" };
    }
    if (params.canRetry) {
      const fullPayload = await loadEntityHydrationPayload(
        params.kernel,
        params.workspaceId,
        params.target,
      );
      if (!fullPayload || fullPayload.trashedAt !== null) {
        await removeEntityFromSearchIndexes(params);
        return { action: "aborted" };
      }
      return { action: "retry", payload: fullPayload };
    }
    await removeEntityFromSearchIndexes(params);
    return { action: "aborted" };
  }
  const fresh = await loadEntityHydrationPayload(params.kernel, params.workspaceId, params.target);
  if (!fresh || fresh.trashedAt !== null) {
    await removeEntityFromSearchIndexes(params);
    return { action: "aborted" };
  }
  if (hasSameIndexedMetadata(params.expected, fresh)) {
    return { action: "proceed" };
  }
  if (params.canRetry) {
    return { action: "retry", payload: fresh };
  }
  await removeEntityFromSearchIndexes(params);
  return { action: "aborted" };
}

function toEntityChunkDrafts(drafts: readonly ChunkJsonlDraftRecord[]): EntityChunkDraft[] {
  return drafts.map((draft) => ({
    entityType: draft.entityType,
    entityId: draft.entityId,
    scopeRootType: draft.scopeRootType,
    scopeRootId: draft.scopeRootId,
    trustTier: draft.trustTier,
    chunkIndex: draft.chunkIndex,
    headingPath: draft.headingPath,
    nodeId: draft.nodeId === null ? null : asOutlineNodeId(draft.nodeId),
    tokenCount: draft.tokenCount,
    snippet: draft.snippet,
    contentText: draft.contentText,
    contentHash: draft.contentHash,
  }));
}

async function indexEntityPayload(params: {
  readonly kernel: SemanticSearchKernel;
  readonly vectorIndex: CompactVectorIndex;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly workspaceId: WorkspaceId;
  readonly payload: EntityHydrationPayload;
  readonly computeJobRunner?: ComputeJobRunner | undefined;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const {
    kernel,
    vectorIndex,
    centroidCache,
    embedder,
    fallbackProvider,
    workspaceId,
    computeJobRunner,
    logger,
  } = params;
  const { target } = params.payload;
  const preferredModelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  let currentPayload = params.payload;

  for (let attempt = 0; attempt <= MAX_INDEX_STALE_RETRIES; attempt += 1) {
    if (currentPayload.trashedAt !== null) {
      await removeEntityFromSearchIndexes({ kernel, vectorIndex, centroidCache, workspaceId, target });
      return { skipped: true, chunksCount: 0 };
    }

    let drafts: readonly EntityChunkDraft[];
    let precomputedLocalVectors: readonly (readonly number[])[] | null = null;
    let ranAsync = false;
    if (computeJobRunner) {
      const workerResult = await computeJobRunner.chunkAndEmbedEntity(toChunkEntityInput(currentPayload), {
        // Vector chunking is approximate window splitting and intentionally always uses
        // `estimate` (zero BPE codec load in compute-lite/parse subprocesses); `bpe` applies only
        // to context pack / guidance / Ask RAG assembly and truncation.
        chunkingOptions: { tokenCounter: "estimate" },
        embedLocal: embedder.providerName === EMBEDDING_PROVIDER_PRESETS.byKey.Local,
        dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
      });
      drafts = toEntityChunkDrafts(workerResult.drafts);
      precomputedLocalVectors =
        workerResult.localVectors === null
          ? null
          : workerResult.localVectors.map((vec) => Array.from(vec));
      ranAsync = workerResult.ranAsync;
    } else {
      drafts = buildEntityChunkDrafts(currentPayload);
    }

    const canRetry = attempt < MAX_INDEX_STALE_RETRIES;
    // C1 stale-write guard #1: after yielding across an async worker call, verify freshness
    // (including tags/spaceId/trustTier) before persisting chunks into SQLite.
    if (ranAsync) {
      const guard = await recheckEntityFreshness({
        kernel,
        vectorIndex,
        centroidCache,
        workspaceId,
        target,
        expected: currentPayload,
        canRetry,
      });
      if (guard.action === "aborted") return { skipped: true, chunksCount: 0 };
      if (guard.action === "retry") {
        currentPayload = guard.payload;
        continue;
      }
    }

    const persistedChunks = await kernel.searchRag.replaceEntityChunks(
      workspaceId,
      currentPayload.spaceId,
      target,
      drafts,
      { trashedAt: null },
    );
    if (persistedChunks.length >= 64) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const postYieldGuard = await recheckEntityFreshness({
        kernel,
        vectorIndex,
        centroidCache,
        workspaceId,
        target,
        expected: currentPayload,
        canRetry,
      });
      if (postYieldGuard.action === "aborted") return { skipped: true, chunksCount: 0 };
      if (postYieldGuard.action === "retry") {
        currentPayload = postYieldGuard.payload;
        continue;
      }
    }

    const { effectiveModelKey, changedEmbeddings, embByChunkId } =
      await resolveMissingChunkEmbeddings({
        kernel,
        workspaceId,
        target,
        updatedAt: currentPayload.updatedAt,
        persistedChunks,
        drafts,
        precomputedLocalVectors,
        embedder,
        fallbackProvider,
        preferredModelKey,
        logger,
      });

    // C1 stale-write guard #2: re-check after embedding resolution (covers remote HTTP waits and
    // reused-embedding paths) so hard deletes never resurrect and same-ms scope/tag edits retry.
    const postEmbedGuard = await recheckEntityFreshness({
      kernel,
      vectorIndex,
      centroidCache,
      workspaceId,
      target,
      expected: currentPayload,
      canRetry,
    });
    if (postEmbedGuard.action === "aborted") return { skipped: true, chunksCount: 0 };
    if (postEmbedGuard.action === "retry") {
      currentPayload = postEmbedGuard.payload;
      continue;
    }

    const vectorEntries: VectorChunkEntry[] = [];
    const centroidVectors: (readonly number[])[] = [];
    for (const chunk of persistedChunks) {
      const emb = embByChunkId.get(chunk.id);
      if (!emb || !hasPositiveFloat32Norm(emb.vector)) continue;
      vectorEntries.push({
        chunk,
        projectId: currentPayload.projectId ?? null,
        kind: currentPayload.kind ?? null,
        tags: currentPayload.tags,
        vector: emb.vector,
      });
      centroidVectors.push(emb.vector);
    }

    const dimensions = vectorEntries[0]?.vector.length ?? DEFAULT_LOCAL_EMBEDDING_DIMENSIONS;
    if (vectorEntries.length > 0) {
      await vectorIndex.upsertEntityEntriesIfActive(
        workspaceId,
        effectiveModelKey,
        dimensions,
        target,
        vectorEntries,
      );
      if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        const centroid = Float32Array.from(averageVectors(centroidVectors));
        if (computeFloat32VectorNorm(centroid) > 0) {
          centroidCache.updateTypedVectorIfFresh(
            workspaceId,
            effectiveModelKey,
            asDocumentId(target.entityId),
            {
              updatedAt: currentPayload.updatedAt,
              vector: centroid,
            },
          );
        } else {
          centroidCache.evictDocument(workspaceId, asDocumentId(target.entityId));
        }
      }
    } else {
      await vectorIndex.removeEntity(workspaceId, target);
      await reconcileDegradedVectorSlots(kernel, vectorIndex, workspaceId);
      if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        centroidCache.evictDocument(workspaceId, asDocumentId(target.entityId));
      }
    }

    return {
      skipped: !changedEmbeddings && persistedChunks.length > 0,
      chunksCount: persistedChunks.length,
    };
  }
  return { skipped: true, chunksCount: 0 };
}

export async function indexSingleDocument(params: {
  readonly kernel: SemanticSearchKernel;
  readonly vectorIndex: CompactVectorIndex;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly doc: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly computeJobRunner?: ComputeJobRunner | undefined;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const payload = await buildDocumentHydrationPayload(params.kernel, params.doc, params.outlineNodes);
  return indexEntityPayload({
    ...params,
    workspaceId: params.doc.workspaceId,
    payload,
  });
}

export async function loadAndIndexSingleEntity(params: {
  readonly kernel: SemanticSearchKernel;
  readonly vectorIndex: CompactVectorIndex;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
  readonly computeJobRunner?: ComputeJobRunner | undefined;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const { kernel, vectorIndex, centroidCache, workspaceId, target } = params;
  const payload = await loadEntityHydrationPayload(kernel, workspaceId, target);
  if (!payload) {
    await removeEntityFromSearchIndexes({ kernel, vectorIndex, centroidCache, workspaceId, target });
    return { skipped: true, chunksCount: 0 };
  }
  return indexEntityPayload({ ...params, payload });
}

interface HydratedEntityMeta {
  readonly kind: DocumentKind | null;
  readonly projectId: ProjectId | null;
  readonly tags: readonly string[];
}

const HYDRATE_CHUNK_PAGE_SIZE = 512;

export async function hydrateVectorIndexFromEntityChunks(params: {
  readonly kernel: SemanticSearchKernel;
  readonly vectorIndex: CompactVectorIndex;
  readonly workspaceId: WorkspaceId;
  readonly effectiveModelKey: string;
  readonly activeDimensions: number;
}): Promise<boolean> {
  const { kernel, vectorIndex, workspaceId, effectiveModelKey, activeDimensions } = params;
  if (vectorIndex.isOverBudgetDegraded(workspaceId, effectiveModelKey, activeDimensions)) {
    return false;
  }

  // Pre-hydration COUNT(*) strictly mirrors hydration filters so oversized corpora degrade
  // straight to SQLite scan without materializing vectors in RAM.
  const hydratableCount = await kernel.searchRag.countEntityChunkVectors(workspaceId, {
    modelKey: effectiveModelKey,
    dimensions: activeDimensions,
    includeSystem: false,
  });
  const preHydrateEstBytes = hydratableCount * estimateVectorEntryBytes(activeDimensions * 4);
  if (preHydrateEstBytes > vectorIndex.maxBudgetBytes) {
    vectorIndex.markOverBudgetDegraded(
      workspaceId,
      effectiveModelKey,
      activeDimensions,
      "pre_hydrate_over_budget",
      preHydrateEstBytes,
    );
    return false;
  }

  const metaByKey = new Map<string, HydratedEntityMeta | null>();
  const entries: VectorChunkEntry[] = [];
  let afterChunkId: string | undefined;

  for (;;) {
    const vectorPage = await kernel.searchRag.listEntityChunkVectorsTyped(workspaceId, {
      modelKey: effectiveModelKey,
      dimensions: activeDimensions,
      includeSystem: false,
      limit: HYDRATE_CHUNK_PAGE_SIZE,
      ...(afterChunkId !== undefined ? { afterChunkId } : {}),
    });
    if (vectorPage.length === 0) break;

    const missingDocIds: DocumentId[] = [];
    const missingTaskIds: string[] = [];
    const missingProjectIds: string[] = [];
    const seenMissing = new Set<string>();
    for (const row of vectorPage) {
      const key = `${row.entityType}:${row.entityId}`;
      if (metaByKey.has(key) || seenMissing.has(key)) continue;
      seenMissing.add(key);
      if (row.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        missingDocIds.push(asDocumentId(row.entityId));
      } else if (row.entityType === CORE_ENTITY_TYPES.byKey.Task) {
        missingTaskIds.push(row.entityId);
      } else if (row.entityType === CORE_ENTITY_TYPES.byKey.Project) {
        missingProjectIds.push(row.entityId);
      }
    }

    if (missingDocIds.length > 0) {
      const summaries = await kernel.proseTree.getDocumentSummariesByIds(workspaceId, missingDocIds);
      for (const docId of missingDocIds) {
        const doc = summaries.get(docId);
        metaByKey.set(
          `document:${docId}`,
          doc && doc.trashedAt === null && !isSystemInternalDocument(doc)
            ? { kind: doc.kind, projectId: null, tags: doc.tags }
            : null,
        );
      }
    }
    if (missingTaskIds.length > 0 && kernel.work) {
      await Promise.all(
        missingTaskIds.map(async (taskId) => {
          const task = await kernel.work.getTaskById(workspaceId, asTaskId(taskId));
          metaByKey.set(
            `task:${taskId}`,
            task && task.trashedAt === null
              ? { kind: null, projectId: task.projectId, tags: task.tags }
              : null,
          );
        }),
      );
    }
    if (missingProjectIds.length > 0 && kernel.work) {
      await Promise.all(
        missingProjectIds.map(async (projectId) => {
          const project = await kernel.work.getProjectById(workspaceId, asProjectId(projectId));
          metaByKey.set(
            `project:${projectId}`,
            project && project.archivedAt === null
              ? { kind: null, projectId: project.id, tags: [] }
              : null,
          );
        }),
      );
    }

    for (const row of vectorPage) {
      if (row.dimensions !== activeDimensions || row.vector.length !== activeDimensions) continue;
      const meta = metaByKey.get(`${row.entityType}:${row.entityId}`) ?? null;
      const requiresHydratedMeta =
        row.entityType === CORE_ENTITY_TYPES.byKey.Document ||
        (Boolean(kernel.work) &&
          (row.entityType === CORE_ENTITY_TYPES.byKey.Task ||
            row.entityType === CORE_ENTITY_TYPES.byKey.Project));
      if (requiresHydratedMeta && !meta) continue;
      entries.push({
        chunk: {
          id: row.chunkId,
          entityType: row.entityType,
          entityId: row.entityId,
          scopeRootType: row.scopeRootType,
          scopeRootId: row.scopeRootId,
          spaceId: row.spaceId,
          trustTier: row.trustTier,
          updatedAt: row.updatedAt,
        },
        projectId: meta?.projectId ?? null,
        kind: meta?.kind ?? row.kind ?? null,
        tags: meta?.tags ?? [],
        vector: row.vector,
      });
    }

    if (vectorPage.length < HYDRATE_CHUNK_PAGE_SIZE) break;
    afterChunkId = vectorPage[vectorPage.length - 1]?.chunkId;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  return vectorIndex.replaceWorkspaceIndex(workspaceId, effectiveModelKey, activeDimensions, entries);
}
