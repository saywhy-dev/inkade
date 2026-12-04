import type {
  DocumentChunkId,
  DocumentChunkRecord,
  DocumentId,
  DocumentKind,
  DocumentSummary,
  SemanticSearchHit,
  SpaceId,
} from "@inkade/core";
import { computeRrfFusion } from "../../lib/rag.ts";
import type { Principal } from "../../types.ts";
import type { OramaIndexService } from "../orama-index-service.ts";
import { assertScope, getAllWorkspaceSpaces, listAuthorizedSummaries } from "../scope-guard.ts";
import type { ChunkSearchHit, SearchChunksInput, SemanticSearchRepos } from "./types.ts";

export interface FtsChunkEntry {
  readonly key: string;
  readonly chunkHit: ChunkSearchHit;
}

export async function resolveAuthorizedDocs(
  repos: SemanticSearchRepos,
  principal: Principal,
  input: {
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly tag?: string | undefined;
    readonly documentIds?: readonly DocumentId[] | undefined;
  },
): Promise<{
  readonly allSpaces: Awaited<ReturnType<typeof getAllWorkspaceSpaces>>;
  readonly searchSpaceIds: readonly SpaceId[] | undefined;
  readonly authorizedDocs: readonly DocumentSummary[];
}> {
  const allSpaces = await getAllWorkspaceSpaces(repos.spaceRepo, principal.workspaceId);

  if (input.spaceId) {
    assertScope(
      principal.scope,
      "read",
      { spaceId: input.spaceId, resourceType: "space" },
      allSpaces,
    );
  }

  const docIdFilterSet =
    input.documentIds !== undefined ? new Set<DocumentId>(input.documentIds) : null;
  if (docIdFilterSet && docIdFilterSet.size === 0) {
    const { spaceIds } = await listAuthorizedSummaries(
      { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
      principal,
      {
        allSpaces,
        ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
        limit: 0,
      },
    );
    return { allSpaces, searchSpaceIds: spaceIds, authorizedDocs: [] };
  }

  const { spaceIds: searchSpaceIds, documents: authorizedSummaries } =
    await listAuthorizedSummaries(
      { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
      principal,
      {
        allSpaces,
        ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.tag !== undefined ? { tag: input.tag } : {}),
      },
    );

  const authorizedDocs = docIdFilterSet
    ? authorizedSummaries.filter((doc) => docIdFilterSet.has(doc.id))
    : authorizedSummaries;

  return { allSpaces, searchSpaceIds, authorizedDocs };
}

export async function collectFtsChunkHits(params: {
  readonly repos: SemanticSearchRepos;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly searchSpaceIds: readonly SpaceId[] | undefined;
  readonly authorizedDocMap: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly chunksByDocId: ReadonlyMap<DocumentId, readonly DocumentChunkRecord[]>;
}): Promise<FtsChunkEntry[]> {
  const { repos, principal, input, searchSpaceIds, authorizedDocMap, chunksByDocId } = params;
  const ftsEntries: FtsChunkEntry[] = [];
  const ftsHits = await repos.searchFtsRepo.searchFts(principal.workspaceId, input.q, {
    spaceIds: searchSpaceIds,
    kind: input.kind,
    allowedKinds: principal.scope.allowedKinds,
    tag: input.tag,
    tagAllowlist: principal.scope.tagAllowlist,
    includeSystem: false,
    limit: Math.min(Math.max(input.limit * 4, 40), 100),
  });

  for (const hit of ftsHits) {
    const doc = authorizedDocMap.get(hit.documentId);
    if (!doc) continue;
    const docChunks = chunksByDocId.get(doc.id) ?? [];
    const matchedChunk =
      (hit.nodeId ? docChunks.find((c) => c.nodeId === hit.nodeId) : undefined) ?? docChunks[0];
    if (!matchedChunk) continue;
    const chunkKey = matchedChunk.id;
    if (ftsEntries.some((e) => e.key === chunkKey)) continue;
    ftsEntries.push({
      key: chunkKey,
      chunkHit: {
        chunkId: matchedChunk.id,
        docId: doc.id,
        spaceId: doc.spaceId,
        kind: doc.kind,
        title: doc.title,
        headingPath: matchedChunk.headingPath,
        nodeId: hit.nodeId ?? matchedChunk.nodeId,
        snippet: hit.snippet || matchedChunk.snippet || doc.excerpt || "",
        contentText: matchedChunk.contentText,
        tags: doc.tags,
        score: hit.score,
        keywordScore: hit.score,
        matchSource: "keyword",
        updatedAt: doc.updatedAt,
      },
    });
  }
  return ftsEntries;
}

export async function searchKeywordWithFallback(params: {
  readonly oramaIndex: OramaIndexService;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly authorizedDocIds: readonly DocumentId[];
  readonly searchSpaceIds: readonly SpaceId[] | undefined;
  readonly ftsEntries: readonly FtsChunkEntry[];
}): Promise<readonly ChunkSearchHit[]> {
  const {
    oramaIndex,
    principal,
    input,
    modelKey,
    dimensions,
    authorizedDocIds,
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
    authorizedDocIds,
    spaceIds: searchSpaceIds,
    kind: input.kind,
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
      docId: oh.docId,
      spaceId: oh.spaceId,
      kind: oh.kind,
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

export function fuseFtsAndOramaHits(
  ftsEntries: readonly FtsChunkEntry[],
  oramaHits: ReadonlyArray<{
    readonly chunkId: DocumentChunkId;
    readonly docId: DocumentId;
    readonly spaceId: SpaceId;
    readonly kind: DocumentKind;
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
          docId: oh.docId,
          spaceId: oh.spaceId,
          kind: oh.kind,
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
    const sem = oramaMap.get(entry.key as DocumentChunkId);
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

export function deduplicateChunksToDocHits(
  chunkHits: readonly ChunkSearchHit[],
  limit: number,
): SemanticSearchHit[] {
  const bestByDoc = new Map<DocumentId, ChunkSearchHit>();
  for (const chunkHit of chunkHits) {
    if (!bestByDoc.has(chunkHit.docId)) {
      bestByDoc.set(chunkHit.docId, chunkHit);
    }
  }

  return [...bestByDoc.values()].slice(0, limit).map((chunkHit) => ({
    documentId: chunkHit.docId,
    spaceId: chunkHit.spaceId,
    kind: chunkHit.kind,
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
  readonly authorizedDocIds: readonly DocumentId[];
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
    authorizedDocIds,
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
    mode: input.mode === "semantic" ? "semantic" : "hybrid",
    queryText: input.q,
    queryVector,
    authorizedDocIds,
    spaceIds: searchSpaceIds,
    kind: input.kind,
    tag: input.tag,
    limit: Math.max(input.limit * 3, 40),
  });

  if (input.mode === "semantic") {
    return oramaHits.slice(0, input.limit).map((oh) => ({
      chunkId: oh.chunkId,
      docId: oh.docId,
      spaceId: oh.spaceId,
      kind: oh.kind,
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
