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
import type { ListEntityChunkVectorsFilter } from "@inkade/db";
import { computeRrfFusion } from "../../lib/rag.ts";
import type { Principal } from "../../types.ts";
import { getAllWorkspaceSpaces, hasScopeAccess } from "../scope-guard.ts";
import {
  computeGuardedCosine,
  computeVectorMagnitude,
  formatVectorEntityKey,
  MAX_VECTOR_SEARCH_LIMIT,
  VECTOR_MIN_COSINE_SIMILARITY,
  type CompactVectorIndex,
  type VectorChunkHit,
} from "./compact-vector-index.ts";
import type { FtsChunkEntry } from "./search-helpers.ts";
import type { ChunkSearchHit, SearchChunksInput, SemanticSearchKernel } from "./types.ts";

const FALLBACK_VECTOR_PAGE_SIZE = 512;
const FALLBACK_YIELD_INTERVAL_MS = 12;
const MAX_CONCURRENT_SQLITE_VECTOR_SCANS = 2;
const VECTOR_HYDRATION_BATCH_SIZE = 16;

let activeSqliteVectorScans = 0;
const sqliteVectorScanWaiters: Array<() => void> = [];

async function acquireSqliteVectorScanGate(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (activeSqliteVectorScans < MAX_CONCURRENT_SQLITE_VECTOR_SCANS) {
    activeSqliteVectorScans += 1;
    return true;
  }
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      const idx = sqliteVectorScanWaiters.indexOf(wake);
      if (idx >= 0) sqliteVectorScanWaiters.splice(idx, 1);
      resolve(false);
    };
    const wake = (): void => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        releaseSqliteVectorScanGate();
        resolve(false);
        return;
      }
      resolve(true);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    sqliteVectorScanWaiters.push(wake);
  });
}

function releaseSqliteVectorScanGate(): void {
  const next = sqliteVectorScanWaiters.shift();
  if (next) {
    next();
    return;
  }
  activeSqliteVectorScans = Math.max(0, activeSqliteVectorScans - 1);
}

function compareVectorChunkHits(a: VectorChunkHit, b: VectorChunkHit): number {
  if (b.score !== a.score) return b.score - a.score;
  if (a.chunkId < b.chunkId) return -1;
  if (a.chunkId > b.chunkId) return 1;
  return 0;
}

/**
 * Single-pass keyset-paged SQLite `Float32Array` fallback scan used whenever the in-memory
 * `CompactVectorIndex` bucket is degraded over budget. Enforces concurrency gating, adaptive
 * event-loop yields, `AbortSignal` cancellation, and the SQL `kind` filter.
 */
export async function runSqliteVectorFallbackScan(params: {
  readonly kernel: SemanticSearchKernel;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly vectorFilter?: ListEntityChunkVectorsFilter | undefined;
  readonly input: SearchChunksInput;
  readonly authorizedEntityKeys: readonly string[];
  readonly searchSpaceIds: readonly SpaceId[] | undefined;
  readonly queryVector: readonly number[];
  readonly limit: number;
}): Promise<readonly VectorChunkHit[]> {
  const {
    kernel,
    workspaceId,
    modelKey,
    vectorFilter,
    input,
    authorizedEntityKeys,
    searchSpaceIds,
    queryVector,
    limit,
  } = params;
  if (authorizedEntityKeys.length === 0 || input.signal?.aborted) return [];
  const queryMag = computeVectorMagnitude(queryVector);
  if (queryMag <= 0) return [];

  const acquired = await acquireSqliteVectorScanGate(input.signal);
  if (!acquired) return [];

  try {
    const authSet = new Set(authorizedEntityKeys);
    const boundedLimit = Math.max(1, Math.min(Math.floor(limit), MAX_VECTOR_SEARCH_LIMIT));
    const scored: VectorChunkHit[] = [];
    let afterChunkId: string | undefined;
    let sliceStart = performance.now();

    for (;;) {
      if (input.signal?.aborted) return [];
      const page = await kernel.searchRag.listEntityChunkVectorsTyped(workspaceId, {
        ...vectorFilter,
        modelKey,
        ...(searchSpaceIds !== undefined ? { spaceIds: searchSpaceIds } : {}),
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        ...(input.entityType !== undefined ? { entityTypes: [input.entityType] } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.allowedTrustTiers !== undefined
          ? { allowedTrustTiers: input.allowedTrustTiers }
          : {}),
        ...(input.tag !== undefined ? { tag: input.tag } : {}),
        includeSystem: false,
        limit: FALLBACK_VECTOR_PAGE_SIZE,
        ...(afterChunkId !== undefined ? { afterChunkId } : {}),
      });
      if (page.length === 0) break;

      for (const row of page) {
        if (row.vector.length !== queryVector.length) continue;
        const entityKey = formatVectorEntityKey(row.entityType, row.entityId);
        if (!authSet.has(entityKey)) continue;
        const mag = computeVectorMagnitude(row.vector);
        const score = computeGuardedCosine(queryVector, queryMag, row.vector, mag);
        if (score < VECTOR_MIN_COSINE_SIMILARITY) continue;
        scored.push({
          chunkId: row.chunkId,
          entityType: row.entityType,
          entityId: row.entityId,
          scopeRootType: row.scopeRootType,
          scopeRootId: row.scopeRootId,
          spaceId: row.spaceId,
          projectId: input.projectId ?? null,
          kind: row.kind,
          trustTier: row.trustTier,
          nodeId:
            row.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode
              ? (row.entityId as ChunkSearchHit["nodeId"])
              : null,
          tags: input.tag ? [input.tag] : [],
          updatedAt: row.updatedAt,
          score,
        });
      }

      if (scored.length > boundedLimit * 4) {
        scored.sort(compareVectorChunkHits);
        scored.length = boundedLimit;
      }

      if (page.length < FALLBACK_VECTOR_PAGE_SIZE) break;
      afterChunkId = page[page.length - 1]?.chunkId;
      if (performance.now() - sliceStart >= FALLBACK_YIELD_INTERVAL_MS) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        sliceStart = performance.now();
      }
    }

    scored.sort(compareVectorChunkHits);
    return scored.slice(0, boundedLimit);
  } finally {
    releaseSqliteVectorScanGate();
  }
}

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

async function loadMetadataForVectorHits(
  kernel: SemanticSearchKernel,
  workspaceId: WorkspaceId,
  vectorHits: readonly VectorChunkHit[],
): Promise<ReadonlyMap<string, HydratedHitMeta>> {
  const metaByKey = new Map<string, HydratedHitMeta>();
  const docIds = new Set<DocumentId>();
  const taskIds = new Set<string>();
  const projectIds = new Set<string>();

  for (const hit of vectorHits) {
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
      metaByKey.set(formatVectorEntityKey("document", id), {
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
          metaByKey.set(formatVectorEntityKey("task", taskId), {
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
          metaByKey.set(formatVectorEntityKey("project", projectId), {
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

async function hydrateVectorHitsFromSqlite(params: {
  readonly kernel: SemanticSearchKernel;
  readonly principal: Principal;
  readonly workspaceId: WorkspaceId;
  readonly vectorHits: readonly VectorChunkHit[];
  readonly matchSource: Exclude<SemanticSearchMode, "keyword">;
}): Promise<Map<EntityChunkId, ChunkSearchHit>> {
  const { kernel, principal, workspaceId, vectorHits, matchSource } = params;
  const hydrated = new Map<EntityChunkId, ChunkSearchHit>();
  if (vectorHits.length === 0) return hydrated;

  const chunkIds = vectorHits.map((h) => h.chunkId);
  const [chunksById, metaByKey, allSpaces] = await Promise.all([
    kernel.searchRag.getEntityChunksByIds(workspaceId, chunkIds),
    loadMetadataForVectorHits(kernel, workspaceId, vectorHits),
    getAllWorkspaceSpaces(kernel, workspaceId),
  ]);

  for (const vh of vectorHits) {
    const chunk = chunksById.get(vh.chunkId);
    if (!chunk) continue;
    const entityKey = formatVectorEntityKey(vh.entityType, vh.entityId);
    const meta =
      metaByKey.get(entityKey) ??
      (vh.scopeRootType === CORE_ENTITY_TYPES.byKey.Document
        ? metaByKey.get(formatVectorEntityKey("document", vh.scopeRootId))
        : undefined);
    const requiresHydratedMeta =
      vh.entityType === CORE_ENTITY_TYPES.byKey.Document ||
      vh.scopeRootType === CORE_ENTITY_TYPES.byKey.Document ||
      (Boolean(kernel.work) &&
        (vh.entityType === CORE_ENTITY_TYPES.byKey.Task ||
          vh.entityType === CORE_ENTITY_TYPES.byKey.Project));
    if (requiresHydratedMeta && !meta) {
      continue;
    }
    const effectiveTags = meta?.tags ?? vh.tags;
    // Re-check read scope against fresh DB rows/spaces after async embedding/hydration awaits.
    if (
      !hasScopeAccess(
        principal.scope,
        "read",
        {
          entityType: chunk.entityType,
          spaceId: chunk.spaceId,
          tags: effectiveTags,
          trustTier: chunk.trustTier,
        },
        allSpaces,
      )
    ) {
      continue;
    }
    let documentId: DocumentId | null = null;
    if (chunk.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      documentId = asDocumentId(chunk.entityId);
    } else if (vh.scopeRootType === CORE_ENTITY_TYPES.byKey.Document) {
      documentId = asDocumentId(vh.scopeRootId);
    }
    hydrated.set(vh.chunkId, {
      chunkId: chunk.id,
      entityType: chunk.entityType,
      entityId: chunk.entityId,
      scopeRootType: chunk.scopeRootType,
      scopeRootId: chunk.scopeRootId,
      documentId,
      projectId: meta?.projectId ?? vh.projectId,
      spaceId: chunk.spaceId,
      kind: meta?.kind ?? vh.kind,
      trustTier: chunk.trustTier,
      title: meta?.title ?? chunk.entityId,
      headingPath: chunk.headingPath,
      nodeId: vh.nodeId,
      snippet: chunk.snippet,
      contentText: chunk.contentText,
      tags: effectiveTags,
      score: vh.score,
      semanticScore: vh.score,
      matchSource,
      updatedAt: chunk.updatedAt,
    });
  }
  return hydrated;
}

/**
 * Hydrates vector candidates in score order in bounded batches until `limit` live, authorized
 * hits are collected or candidates are exhausted. Prevents stale/trashed/out-of-scope top hits
 * from shrinking the final result count below `limit` despite oversampled candidates.
 */
async function hydrateTopKVectorCandidates(params: {
  readonly kernel: SemanticSearchKernel;
  readonly principal: Principal;
  readonly workspaceId: WorkspaceId;
  readonly vectorHits: readonly VectorChunkHit[];
  readonly matchSource: Exclude<SemanticSearchMode, "keyword">;
  readonly limit: number;
}): Promise<readonly ChunkSearchHit[]> {
  const { kernel, principal, workspaceId, vectorHits, matchSource, limit } = params;
  const target = Math.max(0, Math.floor(limit));
  if (target === 0 || vectorHits.length === 0) return [];
  const ordered: ChunkSearchHit[] = [];
  const batchSize = Math.max(target, VECTOR_HYDRATION_BATCH_SIZE);
  for (let offset = 0; offset < vectorHits.length && ordered.length < target; offset += batchSize) {
    const batch = vectorHits.slice(offset, offset + batchSize);
    const hydrated = await hydrateVectorHitsFromSqlite({
      kernel,
      principal,
      workspaceId,
      vectorHits: batch,
      matchSource,
    });
    for (const vh of batch) {
      const hit = hydrated.get(vh.chunkId);
      if (!hit) continue;
      ordered.push(hit);
      if (ordered.length >= target) break;
    }
  }
  return ordered;
}

async function fuseFtsAndVectorHits(params: {
  readonly kernel: SemanticSearchKernel;
  readonly principal: Principal;
  readonly workspaceId: WorkspaceId;
  readonly ftsEntries: readonly FtsChunkEntry[];
  readonly vectorHits: readonly VectorChunkHit[];
  readonly limit: number;
}): Promise<readonly ChunkSearchHit[]> {
  const { kernel, principal, workspaceId, ftsEntries, vectorHits, limit } = params;
  const ftsMap = new Map(ftsEntries.map((e) => [e.key, e.chunkHit]));
  const vectorMap = new Map(vectorHits.map((vh) => [vh.chunkId, vh]));

  const fused = computeRrfFusion<{ readonly key: string }>(
    [
      ftsEntries.map((e) => ({ key: e.key, item: { key: e.key } })),
      vectorHits.map((vh) => ({ key: vh.chunkId, item: { key: vh.chunkId } })),
    ],
    { k: 60 },
  );

  const results: ChunkSearchHit[] = [];
  const batchSize = Math.max(limit, VECTOR_HYDRATION_BATCH_SIZE);
  for (let offset = 0; offset < fused.length && results.length < limit; offset += batchSize) {
    const window = fused.slice(offset, offset + batchSize);
    const missingVectorHits = window
      .filter((entry) => !ftsMap.has(entry.key))
      .map((entry) => vectorMap.get(entry.key as EntityChunkId))
      .filter((vh): vh is VectorChunkHit => vh !== undefined);

    const hydratedVector = await hydrateVectorHitsFromSqlite({
      kernel,
      principal,
      workspaceId,
      vectorHits: missingVectorHits,
      matchSource: SEMANTIC_SEARCH_MODES.byKey.Semantic,
    });

    for (const entry of window) {
      const kw = ftsMap.get(entry.key);
      const sem = vectorMap.get(entry.key as EntityChunkId);
      const base = kw ?? hydratedVector.get(entry.key as EntityChunkId);
      if (!base) continue;
      let matchSource: SemanticSearchHit["matchSource"] = SEMANTIC_SEARCH_MODES.byKey.Keyword;
      if (kw && sem) {
        matchSource = SEMANTIC_SEARCH_MODES.byKey.Hybrid;
      } else if (sem) {
        matchSource = SEMANTIC_SEARCH_MODES.byKey.Semantic;
      }
      results.push({
        ...base,
        score: entry.score,
        ...(kw ? { keywordScore: kw.score, snippet: kw.snippet } : {}),
        ...(sem ? { semanticScore: sem.score } : {}),
        matchSource,
      });
      if (results.length >= limit) break;
    }
  }
  return results;
}

export function deduplicateChunksToEntityHits(
  chunkHits: readonly ChunkSearchHit[],
  limit: number,
): SemanticSearchHit[] {
  const bestByEntity = new Map<string, ChunkSearchHit>();
  for (const chunkHit of chunkHits) {
    const key = formatVectorEntityKey(chunkHit.entityType, chunkHit.entityId);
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
  readonly vectorIndex: CompactVectorIndex;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly authorizedEntityKeys: readonly string[];
  readonly searchSpaceIds: readonly SpaceId[] | undefined;
  readonly vectorFilter?: ListEntityChunkVectorsFilter | undefined;
  readonly ftsEntries: readonly FtsChunkEntry[];
  readonly queryVector: readonly number[];
  readonly queryModelKey: string;
  readonly useSqliteFallback?: boolean | undefined;
}): Promise<readonly ChunkSearchHit[]> {
  const {
    kernel,
    vectorIndex,
    principal,
    input,
    modelKey,
    dimensions,
    authorizedEntityKeys,
    searchSpaceIds,
    vectorFilter,
    ftsEntries,
    queryVector,
    queryModelKey,
    useSqliteFallback,
  } = params;
  const effectiveModelKey =
    queryModelKey === modelKey || queryVector.length === dimensions ? modelKey : queryModelKey;
  const effectiveDimensions = queryVector.length || dimensions;
  const searchLimit = Math.max(input.limit * 3, 40);

  const shouldFallbackToSqlite =
    useSqliteFallback === true ||
    vectorIndex.isOverBudgetDegraded(
      principal.workspaceId,
      effectiveModelKey,
      effectiveDimensions,
    );

  const vectorHits = shouldFallbackToSqlite
    ? await runSqliteVectorFallbackScan({
        kernel,
        workspaceId: principal.workspaceId,
        modelKey: effectiveModelKey,
        vectorFilter,
        input,
        authorizedEntityKeys,
        searchSpaceIds,
        queryVector,
        limit: searchLimit,
      })
    : await vectorIndex.searchChunks({
        workspaceId: principal.workspaceId,
        modelKey: effectiveModelKey,
        dimensions: effectiveDimensions,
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
        limit: searchLimit,
      });

  if (input.mode === SEMANTIC_SEARCH_MODES.byKey.Semantic) {
    return hydrateTopKVectorCandidates({
      kernel,
      principal,
      workspaceId: principal.workspaceId,
      vectorHits,
      matchSource: SEMANTIC_SEARCH_MODES.byKey.Semantic,
      limit: input.limit,
    });
  }

  return fuseFtsAndVectorHits({
    kernel,
    principal,
    workspaceId: principal.workspaceId,
    ftsEntries,
    vectorHits,
    limit: input.limit,
  });
}
