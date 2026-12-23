import {
  asDocumentId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  isSystemInternalDocument,
  SEMANTIC_SEARCH_MODES,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type EntityChunkId,
  type ProjectId,
  type SemanticSearchHit,
  type SemanticSearchMode,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { computeRrfFusion } from "../../lib/rag.ts";
import type { Principal } from "../../types.ts";
import type { OramaChunkHit, OramaIndexService } from "../orama-index-service.ts";
import { formatOramaEntityKey } from "./orama-schema.ts";
import type { FtsChunkEntry } from "./search-helpers.ts";
import type { ChunkSearchHit, SearchChunksInput, SemanticSearchKernel } from "./types.ts";

export function searchKeywordWithFallback(params: {
  readonly input: SearchChunksInput;
  readonly ftsEntries: readonly FtsChunkEntry[];
}): readonly ChunkSearchHit[] {
  return params.ftsEntries.slice(0, params.input.limit).map((e) => e.chunkHit);
}

interface HydratedHitMeta {
  readonly title: string;
  readonly kind: DocumentKind | null;
  readonly projectId: ProjectId | null;
  readonly tags: readonly string[];
}

async function loadMetadataForOramaHits(
  kernel: SemanticSearchKernel,
  workspaceId: WorkspaceId,
  oramaHits: readonly OramaChunkHit[],
): Promise<ReadonlyMap<string, HydratedHitMeta>> {
  const metaByKey = new Map<string, HydratedHitMeta>();
  const docIds = new Set<DocumentId>();
  const taskIds = new Set<string>();
  const projectIds = new Set<string>();

  for (const hit of oramaHits) {
    if (hit.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      docIds.add(asDocumentId(hit.entityId));
    } else if (hit.scopeRootType === CORE_ENTITY_TYPES.byKey.Document) {
      docIds.add(asDocumentId(hit.scopeRootId));
    } else if (hit.entityType === CORE_ENTITY_TYPES.byKey.Task) {
      taskIds.add(hit.entityId);
    } else if (hit.entityType === CORE_ENTITY_TYPES.byKey.Project) {
      projectIds.add(hit.entityId);
    }
  }

  if (docIds.size > 0) {
    const summaries: ReadonlyMap<DocumentId, DocumentSummary> =
      await kernel.proseTree.getDocumentSummariesByIds(workspaceId, [...docIds]);
    for (const [id, doc] of summaries) {
      if (doc.trashedAt !== null || isSystemInternalDocument(doc)) continue;
      metaByKey.set(formatOramaEntityKey("document", id), {
        title: doc.title,
        kind: doc.kind,
        projectId: null,
        tags: doc.tags,
      });
    }
  }

  if (taskIds.size > 0 && kernel.work) {
    await Promise.all(
      [...taskIds].map(async (taskId) => {
        const task = await kernel.work.getTaskById(workspaceId, asTaskId(taskId));
        if (task && task.trashedAt === null) {
          metaByKey.set(formatOramaEntityKey("task", taskId), {
            title: task.taskKey ? `${task.taskKey} ${task.title}` : task.title,
            kind: null,
            projectId: task.projectId,
            tags: task.tags,
          });
        }
      }),
    );
  }

  if (projectIds.size > 0 && kernel.work) {
    await Promise.all(
      [...projectIds].map(async (projectId) => {
        const project = await kernel.work.getProjectById(workspaceId, asProjectId(projectId));
        if (project && project.archivedAt === null) {
          metaByKey.set(formatOramaEntityKey("project", projectId), {
            title: `${project.keyPrefix}: ${project.name}`,
            kind: null,
            projectId: project.id,
            tags: [],
          });
        }
      }),
    );
  }

  return metaByKey;
}

async function hydrateOramaHitsFromSqlite(params: {
  readonly kernel: SemanticSearchKernel;
  readonly workspaceId: WorkspaceId;
  readonly oramaHits: readonly OramaChunkHit[];
  readonly matchSource: Exclude<SemanticSearchMode, "keyword">;
}): Promise<Map<EntityChunkId, ChunkSearchHit>> {
  const { kernel, workspaceId, oramaHits, matchSource } = params;
  const hydrated = new Map<EntityChunkId, ChunkSearchHit>();
  if (oramaHits.length === 0) return hydrated;

  const chunkIds = oramaHits.map((h) => h.chunkId);
  const [chunksById, metaByKey] = await Promise.all([
    kernel.searchRag.getEntityChunksByIds(workspaceId, chunkIds),
    loadMetadataForOramaHits(kernel, workspaceId, oramaHits),
  ]);

  for (const oh of oramaHits) {
    const chunk = chunksById.get(oh.chunkId);
    if (!chunk) continue;
    const entityKey = formatOramaEntityKey(oh.entityType, oh.entityId);
    const meta =
      metaByKey.get(entityKey) ??
      (oh.scopeRootType === CORE_ENTITY_TYPES.byKey.Document
        ? metaByKey.get(formatOramaEntityKey("document", oh.scopeRootId))
        : undefined);
    const requiresHydratedMeta =
      oh.entityType === CORE_ENTITY_TYPES.byKey.Document ||
      oh.scopeRootType === CORE_ENTITY_TYPES.byKey.Document ||
      (Boolean(kernel.work) &&
        (oh.entityType === CORE_ENTITY_TYPES.byKey.Task ||
          oh.entityType === CORE_ENTITY_TYPES.byKey.Project));
    if (requiresHydratedMeta && !meta) {
      continue;
    }
    hydrated.set(oh.chunkId, {
      chunkId: chunk.id,
      entityType: chunk.entityType,
      entityId: chunk.entityId,
      scopeRootType: chunk.scopeRootType,
      scopeRootId: chunk.scopeRootId,
      documentId:
        chunk.entityType === CORE_ENTITY_TYPES.byKey.Document
          ? asDocumentId(chunk.entityId)
          : oh.scopeRootType === CORE_ENTITY_TYPES.byKey.Document
            ? asDocumentId(oh.scopeRootId)
            : null,
      projectId: meta?.projectId ?? oh.projectId,
      spaceId: chunk.spaceId,
      kind: meta?.kind ?? oh.kind,
      trustTier: chunk.trustTier,
      title: meta?.title ?? chunk.entityId,
      headingPath: chunk.headingPath,
      nodeId: oh.nodeId,
      snippet: chunk.snippet,
      contentText: chunk.contentText,
      tags: meta?.tags ?? oh.tags,
      score: oh.score,
      semanticScore: oh.score,
      matchSource,
      updatedAt: chunk.updatedAt,
    });
  }
  return hydrated;
}

async function fuseFtsAndOramaHits(params: {
  readonly kernel: SemanticSearchKernel;
  readonly workspaceId: WorkspaceId;
  readonly ftsEntries: readonly FtsChunkEntry[];
  readonly oramaHits: readonly OramaChunkHit[];
  readonly limit: number;
}): Promise<readonly ChunkSearchHit[]> {
  const { kernel, workspaceId, ftsEntries, oramaHits, limit } = params;
  const ftsMap = new Map(ftsEntries.map((e) => [e.key, e.chunkHit]));
  const oramaMap = new Map(oramaHits.map((oh) => [oh.chunkId, oh]));

  const fused = computeRrfFusion<{ readonly key: string }>(
    [
      ftsEntries.map((e) => ({ key: e.key, item: { key: e.key } })),
      oramaHits.map((oh) => ({ key: oh.chunkId, item: { key: oh.chunkId } })),
    ],
    { k: 60 },
  );

  const winners = fused.slice(0, limit);
  const missingOramaHits = winners
    .filter((entry) => !ftsMap.has(entry.key))
    .map((entry) => oramaMap.get(entry.key as EntityChunkId))
    .filter((oh): oh is OramaChunkHit => oh !== undefined);

  const hydratedOrama = await hydrateOramaHitsFromSqlite({
    kernel,
    workspaceId,
    oramaHits: missingOramaHits,
    matchSource: SEMANTIC_SEARCH_MODES.byKey.Semantic,
  });

  const results: ChunkSearchHit[] = [];
  for (const entry of winners) {
    const kw = ftsMap.get(entry.key);
    const sem = oramaMap.get(entry.key as EntityChunkId);
    const base = kw ?? hydratedOrama.get(entry.key as EntityChunkId);
    if (!base) continue;
    const matchSource: SemanticSearchHit["matchSource"] =
      kw && sem ? "hybrid" : sem ? "semantic" : "keyword";
    results.push({
      ...base,
      score: entry.score,
      ...(kw ? { keywordScore: kw.score, snippet: kw.snippet } : {}),
      ...(sem ? { semanticScore: sem.score } : {}),
      matchSource,
    });
  }
  return results;
}

export function deduplicateChunksToEntityHits(
  chunkHits: readonly ChunkSearchHit[],
  limit: number,
): SemanticSearchHit[] {
  const bestByEntity = new Map<string, ChunkSearchHit>();
  for (const chunkHit of chunkHits) {
    const key = formatOramaEntityKey(chunkHit.entityType, chunkHit.entityId);
    if (!bestByEntity.has(key)) {
      bestByEntity.set(key, chunkHit);
    }
  }

  return [...bestByEntity.values()].slice(0, limit).map((chunkHit) => ({
    entityType: chunkHit.entityType,
    entityId: chunkHit.entityId,
    documentId: chunkHit.documentId,
    ...(chunkHit.projectId ? { projectId: chunkHit.projectId } : {}),
    spaceId: chunkHit.spaceId,
    kind: chunkHit.kind,
    trustTier: chunkHit.trustTier,
    title: chunkHit.title,
    snippet: chunkHit.snippet,
    tags: chunkHit.tags,
    score: chunkHit.score,
    ...(chunkHit.keywordScore !== undefined ? { keywordScore: chunkHit.keywordScore } : {}),
    ...(chunkHit.semanticScore !== undefined ? { semanticScore: chunkHit.semanticScore } : {}),
    matchSource: chunkHit.matchSource,
    headingPath: chunkHit.headingPath,
    nodeId: chunkHit.nodeId,
    chunkId: chunkHit.chunkId,
    updatedAt: chunkHit.updatedAt,
  }));
}

export async function runSemanticOrHybridChunkSearch(params: {
  readonly kernel: SemanticSearchKernel;
  readonly oramaIndex: OramaIndexService;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly authorizedEntityKeys: readonly string[];
  readonly searchSpaceIds: readonly SpaceId[] | undefined;
  readonly ftsEntries: readonly FtsChunkEntry[];
  readonly queryVector: readonly number[];
  readonly queryModelKey: string;
}): Promise<readonly ChunkSearchHit[]> {
  const {
    kernel,
    oramaIndex,
    principal,
    input,
    modelKey,
    dimensions,
    authorizedEntityKeys,
    searchSpaceIds,
    ftsEntries,
    queryVector,
    queryModelKey,
  } = params;
  const effectiveModelKey =
    queryModelKey === modelKey || queryVector.length === dimensions ? modelKey : queryModelKey;

  const oramaHits = await oramaIndex.searchChunks({
    workspaceId: principal.workspaceId,
    modelKey: effectiveModelKey,
    dimensions: queryVector.length || dimensions,
    mode: SEMANTIC_SEARCH_MODES.byKey.Semantic,
    queryText: input.q,
    queryVector,
    authorizedEntityKeys,
    spaceIds: searchSpaceIds,
    projectId: input.projectId,
    entityType: input.entityType,
    kind: input.kind,
    allowedTrustTiers: input.allowedTrustTiers,
    tag: input.tag,
    limit: Math.max(input.limit * 3, 40),
  });

  if (input.mode === SEMANTIC_SEARCH_MODES.byKey.Semantic) {
    const sliced = oramaHits.slice(0, input.limit);
    const hydrated = await hydrateOramaHitsFromSqlite({
      kernel,
      workspaceId: principal.workspaceId,
      oramaHits: sliced,
      matchSource: SEMANTIC_SEARCH_MODES.byKey.Semantic,
    });
    const ordered: ChunkSearchHit[] = [];
    for (const oh of sliced) {
      const hit = hydrated.get(oh.chunkId);
      if (hit) ordered.push(hit);
    }
    return ordered;
  }

  return fuseFtsAndOramaHits({
    kernel,
    workspaceId: principal.workspaceId,
    ftsEntries,
    oramaHits,
    limit: input.limit,
  });
}
