import {
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  evaluateScopeAccess,
  fnv1a32,
  InkadeError,
  isSystemInternalDocument,
  type DocumentGraph,
  type DocumentGraphEdge,
  type DocumentGraphNode,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type LinkId,
  type SpaceId,
  type UnlinkedMentionItem,
  type WorkspaceGraph,
  type WorkspaceGraphEdge,
  type WorkspaceGraphNode,
  type WorkspaceGraphQuery,
} from "@inkade/core";
import type {
  DocumentRepo,
  OutlineRepo,
  RagIndexRepo,
  RevisionLinkRepo,
  SearchFtsRepo,
  SpaceRepo,
} from "@inkade/db";
import { BoundedLruCache } from "../lib/bounded-cache.ts";
import { averageVectors, computeLocalTextEmbedding } from "../lib/rag.ts";
import { collectSpaceSubtreeIds } from "../lib/space-tree-utils.ts";
import type { Principal } from "../types.ts";
import type { DocumentService } from "./document-service.ts";
import { assertScope, buildScopeFilter, getAllWorkspaceSpaces, listAuthorizedSummaries } from "./scope-guard.ts";

function stripCodeAndWikilinks(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\[\[[^[\]]+?\]\]/g, " ");
}

function countOccurrences(haystack: string, needle: string): { count: number; firstIndex: number } {
  const lowerHaystack = haystack.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  if (!lowerNeedle) return { count: 0, firstIndex: -1 };

  let count = 0;
  let firstIndex = -1;
  let pos = 0;
  while (true) {
    const idx = lowerHaystack.indexOf(lowerNeedle, pos);
    if (idx < 0) break;
    if (firstIndex < 0) firstIndex = idx;
    count++;
    pos = idx + lowerNeedle.length;
  }
  return { count, firstIndex };
}

function matchUnlinkedTermsInMarkdown(
  rawMarkdown: string,
  terms: readonly string[],
): { readonly snippet: string; readonly matchCount: number } | null {
  const cleaned = stripCodeAndWikilinks(rawMarkdown);
  let bestCount = 0;
  let bestIdx = -1;
  let matchedLen = 0;
  for (const term of terms) {
    const { count, firstIndex } = countOccurrences(cleaned, term);
    if (count > 0) {
      bestCount += count;
      if (bestIdx < 0 || firstIndex < bestIdx) {
        bestIdx = firstIndex;
        matchedLen = term.length;
      }
    }
  }
  if (bestCount === 0 || bestIdx < 0) return null;
  const start = Math.max(0, bestIdx - 40);
  const end = Math.min(cleaned.length, bestIdx + matchedLen + 40);
  return {
    snippet: cleaned.slice(start, end).replace(/\s+/g, " ").trim(),
    matchCount: bestCount,
  };
}

function makeUndirectedDocumentPairKey(a: DocumentId, b: DocumentId): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export interface GraphServiceRepos {
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly spaceRepo: SpaceRepo;
  readonly searchFtsRepo?: SearchFtsRepo | undefined;
  readonly ragIndexRepo?: RagIndexRepo | undefined;
}

const WORKSPACE_GRAPH_CACHE_MAX_ENTRIES = 64;
const SEMANTIC_GRAPH_MAX_CANDIDATES = 400;
/** Hard bounds for the unlinked-mentions panel: no workspace-wide body scan, no unbounded result. */
const MAX_UNLINKED_MENTION_CANDIDATE_DOCS = 100;
const MAX_UNLINKED_MENTION_RESULTS = 50;
const MAX_UNLINKED_MENTION_FALLBACK_DOCS = 100;

function normalizeUnitVector(vec: readonly number[]): Float64Array | null {
  if (vec.length === 0) return null;
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq === 0) return null;
  const invNorm = 1 / Math.sqrt(normSq);
  const out = new Float64Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = (vec[i] ?? 0) * invNorm;
  }
  return out;
}

function dotNormalized(a: Float64Array, b: Float64Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a.at(i) ?? 0) * (b.at(i) ?? 0);
  }
  if (dot > 1) return 1;
  if (dot < -1) return -1;
  return dot;
}

export class GraphService {
  private readonly semanticGraphCache = new BoundedLruCache<
    string,
    readonly WorkspaceGraphEdge[]
  >({ maxEntries: WORKSPACE_GRAPH_CACHE_MAX_ENTRIES });

  constructor(
    private readonly repos: GraphServiceRepos,
    private readonly documentService: DocumentService,
  ) {}

  async findUnlinkedMentions(
    principal: Principal,
    documentId: DocumentId,
  ): Promise<readonly UnlinkedMentionItem[]> {
    const targetDoc = await this.documentService.getDocument(principal, documentId);
    const rawAliases = Array.isArray(targetDoc.properties?.aliases)
      ? targetDoc.properties.aliases.filter((v): v is string => typeof v === "string")
      : [];

    const terms = [...new Set([targetDoc.title, ...rawAliases].map((t) => t.trim()))].filter(
      (t) => t.length >= 2,
    );
    if (terms.length === 0) return [];

    const candidateDocIds = await this.findMentionCandidateDocIds(principal, terms);
    const mentions: UnlinkedMentionItem[] = [];
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);

    for (const candidateId of candidateDocIds) {
      if (candidateId === documentId) continue;
      if (mentions.length >= MAX_UNLINKED_MENTION_RESULTS) break;
      const doc = await this.repos.documentRepo.getDocumentById(principal.workspaceId, candidateId);
      if (!doc || doc.trashedAt !== null || isSystemInternalDocument(doc)) continue;
      if (
        !evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        ).allowed
      ) {
        continue;
      }

      if (doc.kind !== "outline") {
        const docMatch = matchUnlinkedTermsInMarkdown(doc.contentMarkdown, terms);
        if (docMatch) {
          mentions.push({
            documentId: doc.id,
            documentTitle: doc.title,
            spaceId: doc.spaceId,
            kind: doc.kind,
            nodeId: null,
            snippet: docMatch.snippet,
            matchCount: docMatch.matchCount,
          });
        }
        continue;
      }

      const nodes = await this.repos.outlineRepo.listOutlineNodes(doc.id);
      for (const node of nodes) {
        if (mentions.length >= MAX_UNLINKED_MENTION_RESULTS) break;
        const combined = [node.contentMarkdown, node.noteMarkdown].filter(Boolean).join(" ");
        const nodeMatch = matchUnlinkedTermsInMarkdown(combined, terms);
        if (nodeMatch) {
          mentions.push({
            documentId: doc.id,
            documentTitle: doc.title,
            spaceId: doc.spaceId,
            kind: doc.kind,
            nodeId: node.id,
            snippet: nodeMatch.snippet,
            matchCount: nodeMatch.matchCount,
          });
        }
      }
    }

    return mentions;
  }

  /**
   * Narrows the mention scan to documents the FTS index already matched for the title/aliases,
   * instead of loading every document body and every outline node in the workspace. Falls back to
   * the authorized summary scan only when no FTS repository is wired (e.g. a unit-test harness).
   */
  private async findMentionCandidateDocIds(
    principal: Principal,
    terms: readonly string[],
  ): Promise<DocumentId[]> {
    const ftsRepo = this.repos.searchFtsRepo;
    if (!ftsRepo) {
      const { documents } = await listAuthorizedSummaries(
        { documentRepo: this.repos.documentRepo, spaceRepo: this.repos.spaceRepo },
        principal,
        { maxDocuments: MAX_UNLINKED_MENTION_FALLBACK_DOCS },
      );
      return documents.map((d) => d.id);
    }

    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    const scopeFilter = buildScopeFilter(principal, allSpaces);
    if (scopeFilter.isEmpty) return [];

    const candidateIds: DocumentId[] = [];
    const seen = new Set<DocumentId>();
    for (const term of terms) {
      if (candidateIds.length >= MAX_UNLINKED_MENTION_CANDIDATE_DOCS) break;
      const hits = await ftsRepo.searchFts(principal.workspaceId, term, {
        ...(scopeFilter.spaceIds ? { spaceIds: scopeFilter.spaceIds } : {}),
        ...(scopeFilter.allowedKinds ? { allowedKinds: scopeFilter.allowedKinds } : {}),
        ...(scopeFilter.tagAllowlist ? { tagAllowlist: scopeFilter.tagAllowlist } : {}),
        includeSystem: false,
        limit: MAX_UNLINKED_MENTION_CANDIDATE_DOCS,
      });
      for (const hit of hits) {
        if (seen.has(hit.documentId)) continue;
        seen.add(hit.documentId);
        candidateIds.push(hit.documentId);
        if (candidateIds.length >= MAX_UNLINKED_MENTION_CANDIDATE_DOCS) break;
      }
    }
    return candidateIds;
  }

  async getDocumentGraph(
    principal: Principal,
    documentId: DocumentId,
    depthInput = 2,
  ): Promise<DocumentGraph> {
    const maxDepth = Math.min(Math.max(depthInput, 1), 2);
    const centerDoc = await this.documentService.getDocument(principal, documentId);
    if (centerDoc.trashedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
    }

    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    const visibleDocMap = new Map<DocumentId, DocumentRecord>();
    visibleDocMap.set(centerDoc.id, centerDoc);

    const checkedCache = new Map<DocumentId, DocumentRecord | null>();
    checkedCache.set(centerDoc.id, centerDoc);

    const loadVisibleDoc = async (docId: DocumentId): Promise<DocumentRecord | null> => {
      if (checkedCache.has(docId)) {
        return checkedCache.get(docId) ?? null;
      }
      const loaded = await this.repos.documentRepo.getDocumentById(principal.workspaceId, docId);
      if (
        !loaded ||
        loaded.trashedAt !== null ||
        isSystemInternalDocument(loaded) ||
        !evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: loaded.spaceId, kind: loaded.kind, tags: loaded.tags },
          allSpaces,
        ).allowed
      ) {
        checkedCache.set(docId, null);
        return null;
      }
      checkedCache.set(docId, loaded);
      visibleDocMap.set(loaded.id, loaded);
      return loaded;
    };

    const depthById = new Map<DocumentId, number>([[centerDoc.id, 0]]);
    const frontier: Array<{ id: DocumentId; depth: number }> = [{ id: centerDoc.id, depth: 0 }];
    const edgeMap = new Map<LinkId, DocumentGraphEdge>();

    while (frontier.length > 0) {
      const current = frontier.shift();
      if (!current || current.depth >= maxDepth) continue;

      const [outgoing, incoming] = await Promise.all([
        this.repos.revisionLinkRepo.listOutgoingLinks(principal.workspaceId, current.id),
        this.repos.revisionLinkRepo.listBacklinks(principal.workspaceId, current.id),
      ]);

      const referencedIds = new Set<DocumentId>();
      for (const link of [...outgoing, ...incoming]) {
        if (!link.targetDocumentId) continue;
        referencedIds.add(link.sourceDocumentId);
        referencedIds.add(link.targetDocumentId);
      }
      await Promise.all([...referencedIds].map((id) => loadVisibleDoc(id)));

      for (const link of [...outgoing, ...incoming]) {
        if (!link.targetDocumentId) continue;
        if (!visibleDocMap.has(link.sourceDocumentId) || !visibleDocMap.has(link.targetDocumentId)) {
          continue;
        }

        edgeMap.set(link.id, {
          id: link.id,
          sourceDocumentId: link.sourceDocumentId,
          targetDocumentId: link.targetDocumentId,
          anchorText: link.anchorText,
        });

        const neighborId =
          link.sourceDocumentId === current.id ? link.targetDocumentId : link.sourceDocumentId;
        if (!depthById.has(neighborId)) {
          const nextDepth = current.depth + 1;
          depthById.set(neighborId, nextDepth);
          frontier.push({ id: neighborId, depth: nextDepth });
        }
      }
    }

    const nodes: DocumentGraphNode[] = [];
    for (const [docId, depth] of depthById.entries()) {
      const doc = visibleDocMap.get(docId);
      if (!doc) continue;
      nodes.push({
        id: doc.id,
        title: doc.title,
        slug: doc.slug,
        spaceId: doc.spaceId,
        kind: doc.kind,
        tags: doc.tags,
        depth,
      });
    }

    return {
      centerDocumentId: centerDoc.id,
      nodes,
      edges: [...edgeMap.values()],
    };
  }

  async getWorkspaceGraph(
    principal: Principal,
    query: WorkspaceGraphQuery = {},
  ): Promise<WorkspaceGraph> {
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);

    let spaceFilterSet: Set<SpaceId> | null = null;
    if (query.spaceId) {
      const targetExists = allSpaces.some((s) => s.id === query.spaceId);
      if (!targetExists) {
        return { nodes: [], edges: [] };
      }
      assertScope(
        principal.scope,
        "read",
        { spaceId: query.spaceId, resourceType: "space" },
        allSpaces,
      );
      spaceFilterSet = collectSpaceSubtreeIds(query.spaceId, allSpaces);
    }

    const { documents: authorizedDocs } = await listAuthorizedSummaries(
      {
        documentRepo: this.repos.documentRepo,
        spaceRepo: this.repos.spaceRepo,
      },
      principal,
      {
        allSpaces,
        ...(spaceFilterSet ? { spaceIds: [...spaceFilterSet] } : {}),
        ...(query.kind !== undefined ? { kind: query.kind } : {}),
        ...(query.tag !== undefined ? { tag: query.tag } : {}),
        includeTrashed: false,
        includeSystem: false,
        batchSize: 500,
      },
    );

    const visibleDocs = authorizedDocs.filter((doc) => {
      if (doc.trashedAt !== null || isSystemInternalDocument(doc)) return false;
      if (spaceFilterSet && !spaceFilterSet.has(doc.spaceId)) return false;
      if (query.kind && doc.kind !== query.kind) return false;
      if (query.tag && !doc.tags.includes(query.tag)) return false;
      return true;
    });

    if (visibleDocs.length === 0) {
      return { nodes: [], edges: [] };
    }

    const visibleIds = new Set<DocumentId>();
    let maxUpdatedAt = "";
    let docsDigest = 0x811c9dc5;
    for (const doc of visibleDocs) {
      visibleIds.add(doc.id);
      if (doc.updatedAt > maxUpdatedAt) {
        maxUpdatedAt = doc.updatedAt;
      }
      docsDigest = (docsDigest ^ fnv1a32(doc.id)) >>> 0;
    }
    const includeSemantic = query.includeSemantic !== false;

    const [rawLinks, rawMirrors] = await Promise.all([
      this.repos.revisionLinkRepo.listWorkspaceDocumentLinks(principal.workspaceId),
      this.repos.outlineRepo.listWorkspaceMirrorNodePairs(principal.workspaceId),
    ]);

    const edges: WorkspaceGraphEdge[] = [];
    const explicitPairs = new Set<string>();
    const mirrorPairs = new Set<string>();

    let explicitDigest = 0x811c9dc5;
    for (const link of rawLinks) {
      if (
        !visibleIds.has(link.sourceDocumentId) ||
        !visibleIds.has(link.targetDocumentId) ||
        link.sourceDocumentId === link.targetDocumentId
      ) {
        continue;
      }
      const pairKey = makeUndirectedDocumentPairKey(link.sourceDocumentId, link.targetDocumentId);
      if (!explicitPairs.has(pairKey)) {
        explicitPairs.add(pairKey);
        explicitDigest = (explicitDigest ^ fnv1a32(pairKey)) >>> 0;
      }
      edges.push({
        id: `explicit:${link.sourceDocumentId}:${link.targetDocumentId}`,
        source: link.sourceDocumentId,
        target: link.targetDocumentId,
        kind: "explicit",
        weight: 1,
      });
    }

    for (const mirror of rawMirrors) {
      if (
        !visibleIds.has(mirror.mirrorDocumentId) ||
        !visibleIds.has(mirror.targetDocumentId) ||
        mirror.mirrorDocumentId === mirror.targetDocumentId
      ) {
        continue;
      }
      const pairKey = makeUndirectedDocumentPairKey(mirror.mirrorDocumentId, mirror.targetDocumentId);
      if (mirrorPairs.has(pairKey)) continue;
      mirrorPairs.add(pairKey);
      edges.push({
        id: `mirror:${pairKey}`,
        source: mirror.mirrorDocumentId,
        target: mirror.targetDocumentId,
        kind: "mirror",
        weight: 0.95,
      });
    }

    if (includeSemantic && visibleDocs.length >= 2) {
      const semanticThreshold = query.semanticThreshold ?? 0.45;
      const cacheKey = [
        principal.workspaceId,
        visibleDocs.length,
        maxUpdatedAt,
        semanticThreshold,
        includeSemantic ? "1" : "0",
        docsDigest.toString(36),
        explicitPairs.size,
        explicitDigest.toString(36),
      ].join("|");

      let semanticEdges = this.semanticGraphCache.get(cacheKey);
      if (!semanticEdges) {
        semanticEdges = await this.computeSemanticEdges({
          workspaceId: principal.workspaceId,
          visibleDocs,
          explicitPairs,
          semanticThreshold,
        });
        this.semanticGraphCache.set(cacheKey, semanticEdges);
      }
      for (const edge of semanticEdges) {
        edges.push(edge);
      }
    }

    const degreeById = new Map<DocumentId, number>();
    for (const edge of edges) {
      degreeById.set(edge.source, (degreeById.get(edge.source) ?? 0) + 1);
      degreeById.set(edge.target, (degreeById.get(edge.target) ?? 0) + 1);
    }

    const includeIsolated = query.includeIsolated !== false;
    const nodes: WorkspaceGraphNode[] = [];
    for (const doc of visibleDocs) {
      const degree = degreeById.get(doc.id) ?? 0;
      if (!includeIsolated && degree === 0) continue;
      nodes.push({
        id: doc.id,
        title: doc.title,
        slug: doc.slug,
        kind: doc.kind,
        spaceId: doc.spaceId,
        tags: doc.tags,
        updatedAt: doc.updatedAt,
        degree,
      });
    }

    nodes.sort(
      (a, b) =>
        b.degree - a.degree ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.title.localeCompare(b.title),
    );

    return { nodes, edges };
  }

  private async computeSemanticEdges(params: {
    readonly workspaceId: Principal["workspaceId"];
    readonly visibleDocs: readonly DocumentSummary[];
    readonly explicitPairs: ReadonlySet<string>;
    readonly semanticThreshold: number;
  }): Promise<WorkspaceGraphEdge[]> {
    const { workspaceId, visibleDocs, explicitPairs, semanticThreshold } = params;
    const semanticPool =
      visibleDocs.length > SEMANTIC_GRAPH_MAX_CANDIDATES
        ? [...visibleDocs]
            .sort(
              (a, b) =>
                b.updatedAt.localeCompare(a.updatedAt) ||
                (a.pinned === b.pinned ? 0 : b.pinned ? 1 : -1) ||
                a.id.localeCompare(b.id),
            )
            .slice(0, SEMANTIC_GRAPH_MAX_CANDIDATES)
        : visibleDocs;

    const semanticPoolIds = new Set(semanticPool.map((d) => d.id));
    const rawChunkVectors = this.repos.ragIndexRepo
      ? await this.repos.ragIndexRepo.listDocumentChunkVectors(workspaceId, {
          docIds: [...semanticPoolIds],
        })
      : [];

    const primaryStoredMap = buildPrimaryDocVectorMap(rawChunkVectors, semanticPoolIds);
    const poolStoredVecs = new Array<Float64Array | null>(semanticPool.length);
    const poolFallbackVecs = new Array<Float64Array | null>(semanticPool.length);
    for (let i = 0; i < semanticPool.length; i++) {
      const doc = semanticPool[i];
      if (!doc) continue;
      const stored = primaryStoredMap?.get(doc.id);
      poolStoredVecs[i] = stored ? normalizeUnitVector(stored) : null;
      poolFallbackVecs[i] = null;
    }

    const getPoolFallback = (idx: number): Float64Array | null => {
      const existing = poolFallbackVecs[idx] ?? null;
      if (existing !== null) return existing;
      const doc = semanticPool[idx];
      if (!doc) return null;
      const computed = normalizeUnitVector(
        computeLocalTextEmbedding(
          `${doc.title}\n${doc.tags.join(" ")}\n${doc.excerpt}`,
          DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
        ),
      );
      poolFallbackVecs[idx] = computed;
      return computed;
    };

    const topNeighborsByDoc = new Map<
      DocumentId,
      Array<{ readonly targetId: DocumentId; readonly score: number }>
    >();

    for (let i = 0; i < semanticPool.length; i++) {
      const a = semanticPool[i];
      if (!a) continue;
      const storedA = poolStoredVecs[i] ?? null;
      for (let j = i + 1; j < semanticPool.length; j++) {
        const b = semanticPool[j];
        if (!b) continue;
        const pairKey = makeUndirectedDocumentPairKey(a.id, b.id);
        if (explicitPairs.has(pairKey)) continue;

        const storedB = poolStoredVecs[j] ?? null;
        let similarity = 0;
        if (storedA && storedB && storedA.length === storedB.length) {
          similarity = dotNormalized(storedA, storedB);
        } else {
          const fbA = getPoolFallback(i);
          const fbB = getPoolFallback(j);
          if (fbA && fbB) similarity = dotNormalized(fbA, fbB);
        }
        if (similarity < semanticThreshold) continue;

        appendTopNeighbor(topNeighborsByDoc, a.id, b.id, similarity);
        appendTopNeighbor(topNeighborsByDoc, b.id, a.id, similarity);
      }
    }

    const semanticCandidates = new Map<string, WorkspaceGraphEdge>();
    for (const [docId, neighbors] of topNeighborsByDoc.entries()) {
      neighbors.sort((x, y) => y.score - x.score);
      for (const n of neighbors.slice(0, 3)) {
        const pairKey = makeUndirectedDocumentPairKey(docId, n.targetId);
        if (semanticCandidates.has(pairKey)) continue;
        const [source, target] = docId < n.targetId ? [docId, n.targetId] : [n.targetId, docId];
        semanticCandidates.set(pairKey, {
          id: `semantic:${pairKey}`,
          source,
          target,
          kind: "semantic",
          weight: Number(n.score.toFixed(4)),
        });
      }
    }

    return [...semanticCandidates.values()];
  }
}

function buildPrimaryDocVectorMap(
  rawChunkVectors: readonly { readonly modelKey: string; readonly docId: DocumentId; readonly vector: readonly number[] }[],
  semanticPoolIds: ReadonlySet<DocumentId>,
): Map<DocumentId, readonly number[]> | null {
  const byModelChunks = new Map<string, Map<DocumentId, Array<readonly number[]>>>();
  for (const row of rawChunkVectors) {
    if (!semanticPoolIds.has(row.docId) || row.vector.length === 0) continue;
    let modelMap = byModelChunks.get(row.modelKey);
    if (!modelMap) {
      modelMap = new Map();
      byModelChunks.set(row.modelKey, modelMap);
    }
    const vecs = modelMap.get(row.docId);
    if (vecs) vecs.push(row.vector);
    else modelMap.set(row.docId, [row.vector]);
  }

  let primaryStoredMap: Map<DocumentId, readonly number[]> | null = null;
  for (const docVecsMap of byModelChunks.values()) {
    const centroids = new Map<DocumentId, readonly number[]>();
    for (const [docId, vecs] of docVecsMap.entries()) {
      const centroid = averageVectors(vecs);
      if (centroid.length > 0) centroids.set(docId, centroid);
    }
    if (centroids.size > (primaryStoredMap?.size ?? 0)) {
      primaryStoredMap = centroids;
    }
  }
  return primaryStoredMap;
}

function appendTopNeighbor(
  map: Map<DocumentId, Array<{ readonly targetId: DocumentId; readonly score: number }>>,
  fromId: DocumentId,
  toId: DocumentId,
  score: number,
): void {
  const list = map.get(fromId);
  if (list) list.push({ targetId: toId, score });
  else map.set(fromId, [{ targetId: toId, score }]);
}
