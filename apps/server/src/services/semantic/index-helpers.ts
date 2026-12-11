import {
  asDocumentId,
  asProjectId,
  asTaskId,
  buildEmbeddingModelKey,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  isSystemInternalDocument,
  type ChunkEmbeddingRecord,
  type DocumentKind,
  type DocumentRecord,
  type EntityChunkId,
  type EntityChunkRecord,
  type EntityRef,
  type OutlineNode,
  type ProjectId,
  type WorkspaceId,
} from "@inkade/core";
import { averageVectors } from "../../lib/rag.ts";
import type { ServerLogger } from "../../logger.ts";
import type { OramaChunkEntry, OramaIndexService } from "../orama-index-service.ts";
import type { CentroidLruCache } from "./centroid-cache.ts";
import { embedTextsWithFallback, type LocalEmbeddingProvider } from "./embedding-providers.ts";
import {
  buildDocumentHydrationPayload,
  buildEntityChunkDrafts,
  loadEntityHydrationPayload,
  type EntityHydrationPayload,
} from "./entity-payload.ts";
import type { EmbeddingProvider, SemanticSearchRepos } from "./types.ts";

async function resolveMissingChunkEmbeddings(params: {
  readonly repos: SemanticSearchRepos;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
  readonly updatedAt: string;
  readonly persistedChunks: readonly EntityChunkRecord[];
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
    repos,
    workspaceId,
    target,
    updatedAt,
    persistedChunks,
    embedder,
    fallbackProvider,
    preferredModelKey,
    logger,
  } = params;
  const existingChunkEmbeddings = await repos.ragIndexRepo.listChunkEmbeddings(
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

  const embedded = await embedTextsWithFallback({
    embedder,
    fallbackProvider,
    texts: missingChunks.map((c) => c.contentText),
    logger,
  });
  const effectiveModelKey = embedded.modelKey;

  const toStore = missingChunks.map((chunk, idx) => {
    const vector = embedded.vectors[idx] ?? [];
    return { chunkId: chunk.id, modelKey: effectiveModelKey, dimensions: vector.length, vector };
  });
  await repos.ragIndexRepo.upsertChunkEmbeddings(workspaceId, toStore);

  if (effectiveModelKey === preferredModelKey) {
    for (const item of toStore) {
      embByChunkId.set(item.chunkId, { ...item, workspaceId, updatedAt });
    }
    return { effectiveModelKey, changedEmbeddings: true, embByChunkId };
  }

  const fallbackList = await repos.ragIndexRepo.listChunkEmbeddings(workspaceId, effectiveModelKey, {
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
    await repos.ragIndexRepo.upsertChunkEmbeddings(workspaceId, extraStore);
    for (const item of extraStore) {
      embByChunkId.set(item.chunkId, { ...item, workspaceId, updatedAt });
    }
  }

  return { effectiveModelKey, changedEmbeddings: true, embByChunkId };
}

async function indexEntityPayload(params: {
  readonly repos: SemanticSearchRepos;
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly workspaceId: WorkspaceId;
  readonly payload: EntityHydrationPayload;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const {
    repos,
    oramaIndex,
    centroidCache,
    embedder,
    fallbackProvider,
    workspaceId,
    payload,
    logger,
  } = params;
  const { target, spaceId } = payload;

  if (payload.trashedAt !== null) {
    await repos.ragIndexRepo.deleteEntityChunks(workspaceId, target);
    await oramaIndex.removeEntity(workspaceId, target);
    if (target.entityType === "document") {
      centroidCache.evictDocument(workspaceId, asDocumentId(target.entityId));
    }
    return { skipped: true, chunksCount: 0 };
  }

  const preferredModelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  const drafts = buildEntityChunkDrafts(payload);
  const persistedChunks = await repos.ragIndexRepo.replaceEntityChunks(
    workspaceId,
    spaceId,
    target,
    drafts,
    { trashedAt: null },
  );

  const { effectiveModelKey, changedEmbeddings, embByChunkId } =
    await resolveMissingChunkEmbeddings({
      repos,
      workspaceId,
      target,
      updatedAt: payload.updatedAt,
      persistedChunks,
      embedder,
      fallbackProvider,
      preferredModelKey,
      logger,
    });

  const oramaEntries: OramaChunkEntry[] = [];
  for (const chunk of persistedChunks) {
    const emb = embByChunkId.get(chunk.id);
    if (!emb || emb.vector.length === 0) continue;
    oramaEntries.push({
      chunk,
      title: payload.title,
      projectId: payload.projectId ?? null,
      kind: payload.kind ?? null,
      tags: payload.tags,
      vector: emb.vector,
    });
  }

  const dimensions = oramaEntries[0]?.vector.length ?? DEFAULT_LOCAL_EMBEDDING_DIMENSIONS;
  if (oramaEntries.length > 0) {
    await oramaIndex.upsertEntityEntries(
      workspaceId,
      effectiveModelKey,
      dimensions,
      target,
      oramaEntries,
    );
    if (target.entityType === "document") {
      const centroid = averageVectors(oramaEntries.map((entry) => entry.vector));
      centroidCache.updateEntry(workspaceId, effectiveModelKey, asDocumentId(target.entityId), {
        updatedAt: payload.updatedAt,
        vector: centroid.length > 0 ? centroid : null,
      });
    }
  } else {
    await oramaIndex.removeEntity(workspaceId, target);
    if (target.entityType === "document") {
      centroidCache.evictDocument(workspaceId, asDocumentId(target.entityId));
    }
  }

  return {
    skipped: !changedEmbeddings && persistedChunks.length > 0,
    chunksCount: persistedChunks.length,
  };
}

export async function indexSingleDocument(params: {
  readonly repos: SemanticSearchRepos;
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly doc: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const payload = await buildDocumentHydrationPayload(params.repos, params.doc, params.outlineNodes);
  return indexEntityPayload({
    ...params,
    workspaceId: params.doc.workspaceId,
    payload,
  });
}

export async function loadAndIndexSingleEntity(params: {
  readonly repos: SemanticSearchRepos;
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly workspaceId: WorkspaceId;
  readonly target: EntityRef;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const { repos, oramaIndex, centroidCache, workspaceId, target } = params;
  const payload = await loadEntityHydrationPayload(repos, workspaceId, target);
  if (!payload) {
    await repos.ragIndexRepo.deleteEntityChunks(workspaceId, target);
    await oramaIndex.removeEntity(workspaceId, target);
    if (target.entityType === "document") {
      centroidCache.evictDocument(workspaceId, asDocumentId(target.entityId));
    }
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
  readonly repos: SemanticSearchRepos;
  readonly oramaIndex: OramaIndexService;
  readonly workspaceId: WorkspaceId;
  readonly effectiveModelKey: string;
  readonly activeDimensions: number;
}): Promise<void> {
  const { repos, oramaIndex, workspaceId, effectiveModelKey, activeDimensions } = params;
  const allChunks = await repos.ragIndexRepo.listEntityChunks(workspaceId, { includeSystem: false });
  if (allChunks.length === 0) {
    await oramaIndex.replaceWorkspaceIndex(workspaceId, effectiveModelKey, activeDimensions, []);
    return;
  }

  const allEmbs = await repos.ragIndexRepo.listChunkEmbeddings(workspaceId, effectiveModelKey, {
    includeSystem: false,
  });
  const embMap = new Map(allEmbs.map((e) => [e.chunkId, e]));
  const metaByKey = new Map<string, HydratedEntityMeta>();

  const uniqueKeys = new Map<string, EntityRef>();
  for (const c of allChunks) {
    const key = `${c.entityType}:${c.entityId}`;
    if (!uniqueKeys.has(key)) uniqueKeys.set(key, { entityType: c.entityType, entityId: c.entityId });
  }

  await Promise.all(
    [...uniqueKeys.entries()].map(async ([key, ref]) => {
      if (ref.entityType === "document") {
        const doc = await repos.documentRepo.getDocumentById(workspaceId, asDocumentId(ref.entityId));
        if (doc && doc.trashedAt === null && !isSystemInternalDocument(doc)) {
          metaByKey.set(key, { title: doc.title, kind: doc.kind, projectId: null, tags: doc.tags });
        }
      } else if (ref.entityType === "task" && repos.taskRepo) {
        const task = await repos.taskRepo.getTaskById(workspaceId, asTaskId(ref.entityId));
        if (task && task.trashedAt === null) {
          metaByKey.set(key, {
            title: task.taskKey ? `${task.taskKey} ${task.title}` : task.title,
            kind: null,
            projectId: task.projectId,
            tags: task.tags,
          });
        }
      } else if (ref.entityType === "project" && repos.projectRepo) {
        const project = await repos.projectRepo.getProjectById(workspaceId, asProjectId(ref.entityId));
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

  const entries: OramaChunkEntry[] = [];
  for (const c of allChunks) {
    const emb = embMap.get(c.id);
    if (!emb || emb.vector.length !== activeDimensions) continue;
    const key = `${c.entityType}:${c.entityId}`;
    const meta = metaByKey.get(key);
    if (c.entityType === "document" && !meta) continue;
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
