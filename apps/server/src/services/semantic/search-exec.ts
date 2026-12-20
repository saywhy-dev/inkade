import type {
  ContentTrustTier,
  DocumentKind,
  EntityChunkId,
  OpenEntityType,
  SpaceId,
} from "@inkade/core";
import { asDocumentId, CORE_ENTITY_TYPES, SEMANTIC_SEARCH_MODES, type SemanticSearchHit } from "@inkade/core";
import { computeRrfFusion } from "../../lib/rag.ts";
import type { Principal } from "../../types.ts";
import type { OramaIndexService } from "../orama-index-service.ts";
import { formatOramaEntityKey } from "./orama-schema.ts";
import type { FtsChunkEntry } from "./search-helpers.ts";
import type { ChunkSearchHit, SearchChunksInput } from "./types.ts";

export async function searchKeywordWithFallback(params: {
  readonly oramaIndex: OramaIndexService;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly authorizedEntityKeys: readonly string[];
  readonly searchSpaceIds: readonly SpaceId[] | undefined;
  readonly ftsEntries: readonly FtsChunkEntry[];
}): Promise<readonly ChunkSearchHit[]> {
  const {
    oramaIndex,
    principal,
    input,
    modelKey,
    dimensions,
    authorizedEntityKeys,
    searchSpaceIds,
    ftsEntries,
  } = params;
  if (ftsEntries.length >= input.limit) {
    return ftsEntries.slice(0, input.limit).map((e) => e.chunkHit);
  }
  const oramaTextHits = await oramaIndex.searchChunks({
    workspaceId: principal.workspaceId,
    modelKey,
    dimensions,
    mode: "keyword",
    queryText: input.q,
    queryVector: [],
    authorizedEntityKeys,
    spaceIds: searchSpaceIds,
    projectId: input.projectId,
    entityType: input.entityType,
    kind: input.kind,
    allowedTrustTiers: input.allowedTrustTiers,
    tag: input.tag,
    limit: input.limit,
  });
  const seen = new Set(ftsEntries.map((e) => e.key));
  const merged = ftsEntries.map((e) => e.chunkHit);
  for (const oh of oramaTextHits) {
    if (seen.has(oh.chunkId)) continue;
    seen.add(oh.chunkId);
    merged.push({
      chunkId: oh.chunkId,
      entityType: oh.entityType,
      entityId: oh.entityId,
      scopeRootType: oh.scopeRootType,
      scopeRootId: oh.scopeRootId,
      documentId: oh.entityType === CORE_ENTITY_TYPES.byKey.Document ? asDocumentId(oh.entityId) : null,
      projectId: oh.projectId,
      spaceId: oh.spaceId,
      kind: oh.kind,
      trustTier: oh.trustTier,
      title: oh.title,
      headingPath: oh.headingPath,
      nodeId: oh.nodeId,
      snippet: oh.snippet,
      contentText: oh.contentText,
      tags: oh.tags,
      score: oh.score,
      keywordScore: oh.score,
      matchSource: "keyword",
      updatedAt: oh.updatedAt,
    });
  }
  return merged.slice(0, input.limit);
}

function fuseFtsAndOramaHits(
  ftsEntries: readonly FtsChunkEntry[],
  oramaHits: ReadonlyArray<{
    readonly chunkId: EntityChunkId;
    readonly entityType: OpenEntityType;
    readonly entityId: string;
    readonly scopeRootType: OpenEntityType;
    readonly scopeRootId: string;
    readonly spaceId: SpaceId;
    readonly projectId: SearchChunksInput["projectId"] | null;
    readonly kind: DocumentKind | null;
    readonly trustTier: ContentTrustTier;
    readonly title: string;
    readonly headingPath: string | null;
    readonly nodeId: ChunkSearchHit["nodeId"];
    readonly snippet: string;
    readonly contentText: string;
    readonly tags: readonly string[];
    readonly score: number;
    readonly updatedAt: string;
  }>,
  limit: number,
): readonly ChunkSearchHit[] {
  const ftsMap = new Map(ftsEntries.map((e) => [e.key, e.chunkHit]));
  const oramaMap = new Map(oramaHits.map((oh) => [oh.chunkId, oh]));

  const fused = computeRrfFusion<ChunkSearchHit>(
    [
      ftsEntries.map((e) => ({ key: e.key, item: e.chunkHit })),
      oramaHits.map((oh) => ({
        key: oh.chunkId,
        item: {
          chunkId: oh.chunkId,
          entityType: oh.entityType,
          entityId: oh.entityId,
          scopeRootType: oh.scopeRootType,
          scopeRootId: oh.scopeRootId,
          documentId: oh.entityType === CORE_ENTITY_TYPES.byKey.Document ? asDocumentId(oh.entityId) : null,
          projectId: oh.projectId ?? null,
          spaceId: oh.spaceId,
          kind: oh.kind,
          trustTier: oh.trustTier,
          title: oh.title,
          headingPath: oh.headingPath,
          nodeId: oh.nodeId,
          snippet: oh.snippet,
          contentText: oh.contentText,
          tags: oh.tags,
          score: oh.score,
          semanticScore: oh.score,
          matchSource: "semantic",
          updatedAt: oh.updatedAt,
        },
      })),
    ],
    { k: 60 },
  );

  return fused.slice(0, limit).map((entry) => {
    const kw = ftsMap.get(entry.key);
    const sem = oramaMap.get(entry.key as EntityChunkId);
    const matchSource: SemanticSearchHit["matchSource"] =
      kw && sem ? "hybrid" : sem ? "semantic" : "keyword";

    return {
      ...entry.item,
      score: entry.score,
      ...(kw ? { keywordScore: kw.score, snippet: kw.snippet } : {}),
      ...(sem ? { semanticScore: sem.score } : {}),
      matchSource,
    };
  });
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
    mode: input.mode === SEMANTIC_SEARCH_MODES.byKey.Semantic ? "semantic" : "hybrid",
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
    return oramaHits.slice(0, input.limit).map((oh) => ({
      chunkId: oh.chunkId,
      entityType: oh.entityType,
      entityId: oh.entityId,
      scopeRootType: oh.scopeRootType,
      scopeRootId: oh.scopeRootId,
      documentId: oh.entityType === CORE_ENTITY_TYPES.byKey.Document ? asDocumentId(oh.entityId) : null,
      projectId: oh.projectId,
      spaceId: oh.spaceId,
      kind: oh.kind,
      trustTier: oh.trustTier,
      title: oh.title,
      headingPath: oh.headingPath,
      nodeId: oh.nodeId,
      snippet: oh.snippet,
      contentText: oh.contentText,
      tags: oh.tags,
      score: oh.score,
      semanticScore: oh.score,
      matchSource: "semantic",
      updatedAt: oh.updatedAt,
    }));
  }

  return fuseFtsAndOramaHits(ftsEntries, oramaHits, input.limit);
}
