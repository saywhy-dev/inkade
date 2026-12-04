import {
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  evaluateScopeAccess,
  fnv1a32,
  InkadeError,
  isSystemInternalDocument,
  resolveAllowedSpaceIds,
  type DocumentGraph,
  type DocumentGraphEdge,
  type DocumentGraphNode,
  type DocumentId,
  type DocumentSummary,
  type LinkId,
  type Space,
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
  SpaceRepo,
} from "@inkade/db";
import { averageVectors, computeLocalTextEmbedding } from "../lib/rag.ts";
import type { Principal } from "../types.ts";
import type { DocumentService } from "./document-service.ts";
import { assertScope, getAllWorkspaceSpaces, listAuthorizedSummaries } from "./scope-guard.ts";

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

function buildScopeFilter(principal: Principal, allSpaces: readonly Space[]) {
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
  const allowedKinds = principal.scope.allowedKinds;
  const tagAllowlist = principal.scope.tagAllowlist;
  const isEmpty =
    (spaceIds !== undefined && spaceIds.length === 0) ||
    (allowedKinds !== undefined && allowedKinds.length === 0);
  return { spaceIds, allowedKinds, tagAllowlist, isEmpty };
}

export interface GraphServiceRepos {
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly spaceRepo: SpaceRepo;
  readonly ragIndexRepo?: RagIndexRepo | undefined;
}

const WORKSPACE_GRAPH_CACHE_MAX_ENTRIES = 64;
const SEMANTIC_GRAPH_MAX_CANDIDATES = 400;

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
    dot += a[i]! * b[i]!;
  }
  if (dot > 1) return 1;
  if (dot < -1) return -1;
  return dot;
}

class WorkspaceGraphCache {
  private readonly entries = new Map<string, readonly WorkspaceGraphEdge[]>();

  constructor(private readonly maxEntries = WORKSPACE_GRAPH_CACHE_MAX_ENTRIES) {}

  get(key: string): readonly WorkspaceGraphEdge[] | undefined {
    const found = this.entries.get(key);
    if (found === undefined) return undefined;
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, found);
    return found;
  }

  set(key: string, edges: readonly WorkspaceGraphEdge[]): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, edges);
  }
}

export class GraphService {
  private readonly semanticGraphCache = new WorkspaceGraphCache();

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

    const { documents: authorizedSummaries } = await listAuthorizedSummaries(
      {
        documentRepo: this.repos.documentRepo,
        spaceRepo: this.repos.spaceRepo,
      },
      principal,
    );

    const visibleDocs = authorizedSummaries.filter((doc) => doc.id !== documentId);
    const mentions: UnlinkedMentionItem[] = [];

    for (const doc of visibleDocs) {
      if (doc.kind !== "outline") {
        const fullDoc = await this.repos.documentRepo.getDocumentById(principal.workspaceId, doc.id);
        if (fullDoc?.contentMarkdown) {
          const cleaned = stripCodeAndWikilinks(fullDoc.contentMarkdown);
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
          if (bestCount > 0 && bestIdx >= 0) {
            const start = Math.max(0, bestIdx - 40);
            const end = Math.min(cleaned.length, bestIdx + matchedLen + 40);
            mentions.push({
              documentId: doc.id,
              documentTitle: doc.title,
              spaceId: doc.spaceId,
              kind: doc.kind,
              nodeId: null,
              snippet: cleaned.slice(start, end).replace(/\s+/g, " ").trim(),
              matchCount: bestCount,
            });
          }
        }
      }

      if (doc.kind === "outline") {
        const nodes = await this.repos.outlineRepo.listOutlineNodes(doc.id);
        for (const node of nodes) {
          const combined = [node.contentMarkdown, node.noteMarkdown].filter(Boolean).join(" ");
          const cleaned = stripCodeAndWikilinks(combined);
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
          if (bestCount > 0 && bestIdx >= 0) {
            const start = Math.max(0, bestIdx - 40);
            const end = Math.min(cleaned.length, bestIdx + matchedLen + 40);
            mentions.push({
              documentId: doc.id,
              documentTitle: doc.title,
              spaceId: doc.spaceId,
              kind: doc.kind,
              nodeId: node.id,
              snippet: cleaned.slice(start, end).replace(/\s+/g, " ").trim(),
              matchCount: bestCount,
            });
          }
        }
      }
    }

    return mentions;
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
    const filter = buildScopeFilter(principal, allSpaces);
    const allDocs = filter.isEmpty
      ? []
      : await this.repos.documentRepo.listDocumentSummaries(principal.workspaceId, {
          spaceIds: filter.spaceIds,
          allowedKinds: filter.allowedKinds,
          tagAllowlist: filter.tagAllowlist,
          includeTrashed: false,
          limit: null,
        });

    const visibleDocMap = new Map<DocumentId, DocumentSummary>();
    for (const doc of allDocs) {
      if (
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        ).allowed
      ) {
        visibleDocMap.set(doc.id, doc);
      }
    }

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
      const childrenByParent = new Map<SpaceId, SpaceId[]>();
      for (const space of allSpaces) {
        if (!space.parentId) continue;
        const list = childrenByParent.get(space.parentId) ?? [];
        list.push(space.id);
        childrenByParent.set(space.parentId, list);
      }
      spaceFilterSet = new Set<SpaceId>([query.spaceId]);
      const queue: SpaceId[] = [query.spaceId];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur) continue;
        for (const child of childrenByParent.get(cur) ?? []) {
          if (!spaceFilterSet.has(child)) {
            spaceFilterSet.add(child);
            queue.push(child);
          }
        }
      }
    }

    const filter = buildScopeFilter(principal, allSpaces);
    const allDocs = filter.isEmpty
      ? []
      : await this.repos.documentRepo.listDocumentSummaries(principal.workspaceId, {
          spaceIds: filter.spaceIds,
          allowedKinds: filter.allowedKinds,
          tagAllowlist: filter.tagAllowlist,
          includeTrashed: false,
          limit: null,
        });

    const visibleDocs = allDocs.filter((doc) => {
      if (doc.trashedAt !== null || isSystemInternalDocument(doc)) return false;
      if (
        !evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        ).allowed
      ) {
        return false;
      }
      if (spaceFilterSet && !spaceFilterSet.has(doc.spaceId)) return false;
      if (query.kind && doc.kind !== query.kind) return false;
      if (query.tag && !doc.tags.includes(query.tag)) return false;
      return true;
    });

    if (visibleDocs.length === 0) {
      return { nodes: [], edges: [] };
    }

    const visibleIds = new Set(visibleDocs.map((d) => d.id));
    const includeSemantic = query.includeSemantic !== false;

    const [rawLinks, rawMirrors] = await Promise.all([
      this.repos.revisionLinkRepo.listWorkspaceDocumentLinks(principal.workspaceId),
      this.repos.outlineRepo.listWorkspaceMirrorNodePairs(principal.workspaceId),
    ]);

    const edges: WorkspaceGraphEdge[] = [];
    const explicitPairs = new Set<string>();
    const mirrorPairs = new Set<string>();

    const makeUndirectedKey = (a: DocumentId, b: DocumentId): string =>
      a < b ? `${a}|${b}` : `${b}|${a}`;

    for (const link of rawLinks) {
      if (
        !visibleIds.has(link.sourceDocumentId) ||
        !visibleIds.has(link.targetDocumentId) ||
        link.sourceDocumentId === link.targetDocumentId
      ) {
        continue;
      }
      explicitPairs.add(makeUndirectedKey(link.sourceDocumentId, link.targetDocumentId));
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
      const pairKey = makeUndirectedKey(mirror.mirrorDocumentId, mirror.targetDocumentId);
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
      let maxUpdatedAt = "";
      let docsDigest = 0x811c9dc5;
      for (const doc of visibleDocs) {
        if (doc.updatedAt > maxUpdatedAt) {
          maxUpdatedAt = doc.updatedAt;
        }
        docsDigest = (docsDigest ^ fnv1a32(doc.id)) >>> 0;
      }
      let explicitDigest = 0x811c9dc5;
      for (const pairKey of explicitPairs) {
        explicitDigest = (explicitDigest ^ fnv1a32(pairKey)) >>> 0;
      }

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

      const cachedSemanticEdges = this.semanticGraphCache.get(cacheKey);
      if (cachedSemanticEdges) {
        for (const edge of cachedSemanticEdges) {
          edges.push(edge);
        }
      } else {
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
          ? await this.repos.ragIndexRepo.listDocumentChunkVectors(principal.workspaceId, {
              docIds: [...semanticPoolIds],
            })
          : [];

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

        const byModel = new Map<string, Map<DocumentId, readonly number[]>>();
        for (const [modelKey, docVecsMap] of byModelChunks.entries()) {
          const centroids = new Map<DocumentId, readonly number[]>();
          for (const [docId, vecs] of docVecsMap.entries()) {
            const centroid = averageVectors(vecs);
            if (centroid.length > 0) centroids.set(docId, centroid);
          }
          if (centroids.size > 0) byModel.set(modelKey, centroids);
        }

        let primaryStoredMap: Map<DocumentId, readonly number[]> | null = null;
        for (const modelMap of byModel.values()) {
          if (!primaryStoredMap || modelMap.size > primaryStoredMap.size) {
            primaryStoredMap = modelMap;
          }
        }

        const poolStoredVecs = new Array<Float64Array | null>(semanticPool.length);
        const poolFallbackVecs = new Array<Float64Array | null>(semanticPool.length);
        for (let i = 0; i < semanticPool.length; i++) {
          const doc = semanticPool[i]!;
          const stored = primaryStoredMap?.get(doc.id);
          poolStoredVecs[i] = stored ? normalizeUnitVector(stored) : null;
          poolFallbackVecs[i] = null;
        }
        const getPoolFallback = (idx: number): Float64Array | null => {
          const existing = poolFallbackVecs[idx] ?? null;
          if (existing !== null) return existing;
          const doc = semanticPool[idx]!;
          const computed = normalizeUnitVector(
            computeLocalTextEmbedding(
              `${doc.title}\n${doc.tags.join(" ")}\n${doc.excerpt}`,
              DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
            ),
          );
          poolFallbackVecs[idx] = computed;
          return computed;
        };

        const semanticCandidates = new Map<string, WorkspaceGraphEdge>();
        const topNeighborsByDoc = new Map<
          DocumentId,
          Array<{ readonly targetId: DocumentId; readonly score: number }>
        >();

        for (let i = 0; i < semanticPool.length; i++) {
          const a = semanticPool[i]!;
          const storedA = poolStoredVecs[i] ?? null;
          for (let j = i + 1; j < semanticPool.length; j++) {
            const b = semanticPool[j]!;
            const pairKey = makeUndirectedKey(a.id, b.id);
            if (explicitPairs.has(pairKey)) continue;

            const storedB = poolStoredVecs[j] ?? null;
            let similarity = 0;
            if (storedA && storedB && storedA.length === storedB.length) {
              similarity = dotNormalized(storedA, storedB);
            } else {
              const fbA = getPoolFallback(i);
              const fbB = getPoolFallback(j);
              if (fbA && fbB) {
                similarity = dotNormalized(fbA, fbB);
              }
            }

            if (similarity < semanticThreshold) continue;
            const listA = topNeighborsByDoc.get(a.id);
            if (listA) listA.push({ targetId: b.id, score: similarity });
            else topNeighborsByDoc.set(a.id, [{ targetId: b.id, score: similarity }]);

            const listB = topNeighborsByDoc.get(b.id);
            if (listB) listB.push({ targetId: a.id, score: similarity });
            else topNeighborsByDoc.set(b.id, [{ targetId: a.id, score: similarity }]);
          }
        }

        for (const [docId, neighbors] of topNeighborsByDoc.entries()) {
          neighbors.sort((x, y) => y.score - x.score);
          for (const n of neighbors.slice(0, 3)) {
            const pairKey = makeUndirectedKey(docId, n.targetId);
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

        const computedSemanticEdges = [...semanticCandidates.values()];
        this.semanticGraphCache.set(cacheKey, computedSemanticEdges);
        for (const edge of computedSemanticEdges) {
          edges.push(edge);
        }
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
}
