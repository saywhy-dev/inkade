import {
  asDocumentId,
  asProjectId,
  asTaskId,
  buildEmbeddingModelKey,
  CORE_ENTITY_TYPES,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  EMBEDDING_PROVIDER_PRESETS,
  isSystemInternalDocument,
  type ChunkEmbeddingRecord,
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
import type { LargeDocWorkerService } from "../large-doc-worker.ts";
import type { OramaChunkEntry, OramaIndexService } from "../orama-index-service.ts";
import type { CentroidLruCache } from "./centroid-cache.ts";
import { embedTextsWithFallback, type LocalEmbeddingProvider } from "./embedding-providers.ts";
import {
  buildDocumentHydrationPayload,
  buildEntityChunkDrafts,
  loadEntityHydrationPayload,
  toChunkEntityInput,
  type EntityHydrationPayload,
} from "./entity-payload.ts";
import type { EmbeddingProvider, SemanticSearchKernel } from "./types.ts";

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
    return !existing || existing.vector.length === 0;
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
      return draft !== undefined && draft.contentHash === chunk.contentHash && vec !== undefined && vec.length > 0;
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

  const missingUnderFallback = persistedChunks.filter((c) => !embByChunkId.has(c.id));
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

async function removeEntityFromSearchIndexes(params: {
  readonly kernel: SemanticSearchKernel;
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
}): Promise<void> {
  const { kernel, oramaIndex, centroidCache, workspaceId, target } = params;
  await kernel.searchRag.deleteEntityChunks(workspaceId, target);
  await oramaIndex.removeEntity(workspaceId, target);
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
  before: EntityHydrationPayload,
  after: EntityHydrationPayload,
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
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
  readonly expected: EntityHydrationPayload;
  readonly canRetry: boolean;
}): Promise<FreshEntityGuardResult> {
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

async function indexEntityPayload(params: {
  readonly kernel: SemanticSearchKernel;
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly workspaceId: WorkspaceId;
  readonly payload: EntityHydrationPayload;
  readonly largeDocWorker?: LargeDocWorkerService | undefined;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const {
    kernel,
    oramaIndex,
    centroidCache,
    embedder,
    fallbackProvider,
    workspaceId,
    largeDocWorker,
    logger,
  } = params;
  const { target } = params.payload;
  const preferredModelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  let currentPayload = params.payload;

  for (let attempt = 0; attempt <= MAX_INDEX_STALE_RETRIES; attempt += 1) {
    if (currentPayload.trashedAt !== null) {
      await removeEntityFromSearchIndexes({ kernel, oramaIndex, centroidCache, workspaceId, target });
      return { skipped: true, chunksCount: 0 };
    }

    let drafts: readonly EntityChunkDraft[];
    let precomputedLocalVectors: readonly (readonly number[])[] | null = null;
    let ranAsync = false;
    if (largeDocWorker) {
      const workerResult = await largeDocWorker.chunkAndEmbedEntity(toChunkEntityInput(currentPayload), {
        embedLocal: embedder.providerName === EMBEDDING_PROVIDER_PRESETS.byKey.Local,
        dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
      });
      drafts = workerResult.drafts;
      precomputedLocalVectors = workerResult.localVectors;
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
        oramaIndex,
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
      oramaIndex,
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

    const oramaEntries: OramaChunkEntry[] = [];
    for (const chunk of persistedChunks) {
      const emb = embByChunkId.get(chunk.id);
      if (!emb || emb.vector.length === 0) continue;
      oramaEntries.push({
        chunk,
        title: currentPayload.title,
        projectId: currentPayload.projectId ?? null,
        kind: currentPayload.kind ?? null,
        tags: currentPayload.tags,
        vector: emb.vector,
      });
    }

    const dimensions = oramaEntries[0]?.vector.length ?? DEFAULT_LOCAL_EMBEDDING_DIMENSIONS;
    if (oramaEntries.length > 0) {
      await oramaIndex.upsertEntityEntriesIfActive(
        workspaceId,
        effectiveModelKey,
        dimensions,
        target,
        oramaEntries,
      );
      if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        const centroid = averageVectors(oramaEntries.map((entry) => entry.vector));
        centroidCache.updateEntry(workspaceId, effectiveModelKey, asDocumentId(target.entityId), {
          updatedAt: currentPayload.updatedAt,
          vector: centroid.length > 0 ? centroid : null,
        });
      }
    } else {
      await oramaIndex.removeEntity(workspaceId, target);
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
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly doc: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly largeDocWorker?: LargeDocWorkerService | undefined;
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
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
  readonly largeDocWorker?: LargeDocWorkerService | undefined;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const { kernel, oramaIndex, centroidCache, workspaceId, target } = params;
  const payload = await loadEntityHydrationPayload(kernel, workspaceId, target);
  if (!payload) {
    await removeEntityFromSearchIndexes({ kernel, oramaIndex, centroidCache, workspaceId, target });
    return { skipped: true, chunksCount: 0 };
  }
  return indexEntityPayload({ ...params, payload });
}

interface HydratedEntityMeta {
  readonly title: string;
  readonly kind: DocumentKind | null;
  readonly projectId: ProjectId | null;
  readonly tags: readonly string[];
}

export async function hydrateOramaFromEntityChunks(params: {
  readonly kernel: SemanticSearchKernel;
  readonly oramaIndex: OramaIndexService;
  readonly workspaceId: WorkspaceId;
  readonly effectiveModelKey: string;
  readonly activeDimensions: number;
}): Promise<void> {
  const { kernel, oramaIndex, workspaceId, effectiveModelKey, activeDimensions } = params;
  const allChunks = await kernel.searchRag.listEntityChunks(workspaceId, { includeSystem: false });
  if (allChunks.length === 0) {
    await oramaIndex.replaceWorkspaceIndex(workspaceId, effectiveModelKey, activeDimensions, []);
    return;
  }

  const allEmbs = await kernel.searchRag.listChunkEmbeddings(workspaceId, effectiveModelKey, {
    includeSystem: false,
  });
  const embMap = new Map(allEmbs.map((e) => [e.chunkId, e]));
  const metaByKey = new Map<string, HydratedEntityMeta>();

  const uniqueKeys = new Map<string, EntityRef>();
  for (const c of allChunks) {
    const key = `${c.entityType}:${c.entityId}`;
    if (!uniqueKeys.has(key)) uniqueKeys.set(key, { entityType: c.entityType, entityId: c.entityId });
  }

  const uniqueEntries = [...uniqueKeys.entries()];
  const META_HYDRATE_BATCH_SIZE = 64;
  for (let offset = 0; offset < uniqueEntries.length; offset += META_HYDRATE_BATCH_SIZE) {
    const batch = uniqueEntries.slice(offset, offset + META_HYDRATE_BATCH_SIZE);
    await Promise.all(
      batch.map(async ([key, ref]) => {
        if (ref.entityType === CORE_ENTITY_TYPES.byKey.Document) {
          const doc = await kernel.proseTree.getDocumentById(workspaceId, asDocumentId(ref.entityId));
          if (doc && doc.trashedAt === null && !isSystemInternalDocument(doc)) {
            metaByKey.set(key, { title: doc.title, kind: doc.kind, projectId: null, tags: doc.tags });
          }
        } else if (ref.entityType === CORE_ENTITY_TYPES.byKey.Task && kernel.work) {
          const task = await kernel.work.getTaskById(workspaceId, asTaskId(ref.entityId));
          if (task && task.trashedAt === null) {
            metaByKey.set(key, {
              title: task.taskKey ? `${task.taskKey} ${task.title}` : task.title,
              kind: null,
              projectId: task.projectId,
              tags: task.tags,
            });
          }
        } else if (ref.entityType === CORE_ENTITY_TYPES.byKey.Project && kernel.work) {
          const project = await kernel.work.getProjectById(workspaceId, asProjectId(ref.entityId));
          if (project && project.archivedAt === null) {
            metaByKey.set(key, {
              title: `${project.keyPrefix}: ${project.name}`,
              kind: null,
              projectId: project.id,
              tags: [],
            });
          }
        }
      }),
    );
    if (offset + META_HYDRATE_BATCH_SIZE < uniqueEntries.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  const entries: OramaChunkEntry[] = [];
  for (const c of allChunks) {
    const emb = embMap.get(c.id);
    if (!emb || emb.vector.length !== activeDimensions) continue;
    const key = `${c.entityType}:${c.entityId}`;
    const meta = metaByKey.get(key);
    if (c.entityType === CORE_ENTITY_TYPES.byKey.Document && !meta) continue;
    entries.push({
      chunk: c,
      title: meta?.title ?? c.entityId,
      projectId: meta?.projectId ?? null,
      kind: meta?.kind ?? null,
      tags: meta?.tags ?? [],
      vector: emb.vector,
    });
  }
  await oramaIndex.replaceWorkspaceIndex(workspaceId, effectiveModelKey, activeDimensions, entries);
}
