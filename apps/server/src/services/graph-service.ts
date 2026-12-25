import {
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  CORE_ENTITY_TYPES,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  encodeBoundCursor,
  fnv1a32,
  InkadeError,
  isSystemInternalDocument,
  normalizeTagKey,
  workspaceGraphQuerySchema,
  type BoundCursorSortEntry,
  type DocumentGraph,
  type DocumentGraphEdge,
  type DocumentGraphEdgeDirection,
  type DocumentGraphNode,
  type DocumentId,
  type DocumentRecord,
  type OpenEntityType,
  type SpaceId,
  type UnlinkedMentionItem,
  type WorkspaceGraph,
  type WorkspaceGraphEdge,
  type WorkspaceGraphNode,
  type WorkspaceGraphQuery,
  BOUND_CURSOR_DOMAINS,
  DOCUMENT_GRAPH_EDGE_DIRECTIONS,
  SORT_DIRECTIONS,
  WORKSPACE_GRAPH_EDGE_KINDS,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { BoundedLruCache } from "../lib/bounded-cache.ts";
import { computeLocalTextEmbedding } from "../lib/rag.ts";
import { collectSpaceSubtreeIds } from "../lib/space-tree-utils.ts";
import type { SemanticSearchService } from "./semantic-search-service.ts";
import type { Principal } from "../types.ts";
import {
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedActiveDocument,
  loadAuthorizedProject,
} from "./scope-guard.ts";

export interface GraphServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly semanticSearch?: Pick<SemanticSearchService, "getRelatedDocuments"> | undefined;
}

const WORKSPACE_GRAPH_CACHE_MAX_ENTRIES = 64;
const WORKSPACE_GRAPH_RESULT_CACHE_MAX_ENTRIES = 16;
const SEMANTIC_GRAPH_MAX_CANDIDATES = 400;
const SEMANTIC_GRAPH_MAX_NEIGHBORS_PER_NODE = 12;
const SEMANTIC_GRAPH_MAX_EDGES = 2_000;
const SEMANTIC_DOCUMENT_GRAPH_CANDIDATE_LIMIT = 20;
const SEMANTIC_DOCUMENT_GRAPH_MAX_NEIGHBORS = 6;
const SEMANTIC_DOCUMENT_GRAPH_MIN_SIMILARITY = 0.3;
const MAX_UNLINKED_MENTION_CANDIDATE_DOCS = 100;
const MAX_UNLINKED_MENTION_RESULTS = 50;

function stripCodeAndWikilinks(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\[\[[^[\]]+?\]\]/g, " ");
}

function countOccurrences(
  haystack: string,
  needle: string,
): { readonly count: number; readonly firstIndex: number } {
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

function extractMentionSnippet(
  markdown: string,
  terms: readonly string[],
): { readonly snippet: string; readonly matchCount: number } | null {
  const cleaned = stripCodeAndWikilinks(markdown);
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

function entityNodeKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function makeUndirectedPairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function resolveDocumentEdgeDirection(params: {
  readonly centerDocumentId: DocumentId;
  readonly srcDocId: DocumentId;
  readonly dstDocId: DocumentId;
  readonly nodeDepths: ReadonlyMap<DocumentId, number>;
  readonly currentDocId: DocumentId;
}): DocumentGraphEdgeDirection {
  if (params.srcDocId === params.centerDocumentId) return DOCUMENT_GRAPH_EDGE_DIRECTIONS.byKey.Out;
  if (params.dstDocId === params.centerDocumentId) return DOCUMENT_GRAPH_EDGE_DIRECTIONS.byKey.In;
  const srcDepth = params.nodeDepths.get(params.srcDocId);
  const dstDepth = params.nodeDepths.get(params.dstDocId);
  if (srcDepth !== undefined && dstDepth !== undefined && srcDepth !== dstDepth) {
    return srcDepth < dstDepth ? "out" : "in";
  }
  return params.currentDocId === params.srcDocId ? "out" : "in";
}

function normalizeUnitVector(vec: Float64Array | readonly number[]): Float64Array | null {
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

function dotUnitVectors(a: Float64Array, b: Float64Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

type RawWorkspaceGraphNode = Omit<WorkspaceGraphNode, "degree"> & { readonly excerpt?: string | undefined };

interface CachedSemanticGraphEdges {
  readonly edges: readonly WorkspaceGraphEdge[];
  readonly degreeByKey: ReadonlyMap<string, number>;
}

function computeEdgeDegrees(edges: readonly WorkspaceGraphEdge[]): Map<string, number> {
  const degreeByKey = new Map<string, number>();
  for (const edge of edges) {
    const srcKey = entityNodeKey(edge.sourceType, edge.source);
    const dstKey = entityNodeKey(edge.targetType, edge.target);
    degreeByKey.set(srcKey, (degreeByKey.get(srcKey) ?? 0) + 1);
    degreeByKey.set(dstKey, (degreeByKey.get(dstKey) ?? 0) + 1);
  }
  return degreeByKey;
}

function buildSortedWorkspaceGraphNodes(
  rawNodes: ReadonlyMap<string, RawWorkspaceGraphNode>,
  degreeByKey: ReadonlyMap<string, number>,
  includeIsolated: boolean,
): WorkspaceGraphNode[] {
  const nodes: WorkspaceGraphNode[] = [];
  for (const [key, item] of rawNodes.entries()) {
    const degree = degreeByKey.get(key) ?? 0;
    if (!includeIsolated && degree === 0) continue;
    nodes.push({
      id: item.id, entityType: item.entityType, title: item.title,
      ...(item.slug !== undefined ? { slug: item.slug } : {}),
      ...(item.kind !== undefined ? { kind: item.kind } : {}),
      spaceId: item.spaceId, tags: item.tags, updatedAt: item.updatedAt, degree,
    });
  }
  return nodes.sort((a, b) => b.degree - a.degree || b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title));
}

export class GraphService {
  private readonly semanticGraphCache = new BoundedLruCache<
    string,
    CachedSemanticGraphEdges
  >({ maxEntries: WORKSPACE_GRAPH_CACHE_MAX_ENTRIES });
  private readonly workspaceGraphCache = new BoundedLruCache<string, WorkspaceGraph>({
    maxEntries: WORKSPACE_GRAPH_RESULT_CACHE_MAX_ENTRIES,
  });

  constructor(private readonly deps: GraphServiceDeps) {}

  private workspaceGraphDataVersion(): string {
    const changes = this.deps.kernel.sqlite
      .query<{ changes: number }, []>("SELECT total_changes() AS changes")
      .get();
    const dataVersion = this.deps.kernel.sqlite
      .query<{ data_version: number }, []>("PRAGMA data_version")
      .get();
    return `${changes?.changes ?? 0}:${dataVersion?.data_version ?? 0}`;
  }

  private buildWorkspaceGraphCacheKey(
    principal: Principal,
    query: WorkspaceGraphQuery,
  ): string {
    const scope = principal.scope;
    const scopeKey = JSON.stringify({
      permission: scope.permission,
      spaceIds: scope.spaceIds,
      includeDescendants: scope.includeDescendants,
      tagAllowlist: scope.tagAllowlist ?? null,
      allowedEntityTypes: scope.allowedEntityTypes ?? null,
      allowedTrustTiers: scope.allowedTrustTiers ?? null,
      denyHardDelete: scope.denyHardDelete,
      allowGovernanceMutation: scope.allowGovernanceMutation ?? null,
    });
    return `${principal.workspaceId}:${scopeKey}:${JSON.stringify(query)}:${this.workspaceGraphDataVersion()}`;
  }

  async findUnlinkedMentions(
    principal: Principal,
    documentId: DocumentId,
  ): Promise<readonly UnlinkedMentionItem[]> {
    const { doc: targetDoc, allSpaces } = await loadAuthorizedActiveDocument(
      this.deps.kernel,
      principal,
      documentId,
      "read",
    );
    const rawAliases = Array.isArray(targetDoc.properties?.aliases)
      ? targetDoc.properties.aliases.filter((v): v is string => typeof v === "string")
      : [];
    const terms = [...new Set([targetDoc.title, ...rawAliases].map((t) => t.trim()))].filter(
      (t) => t.length >= 2,
    );
    if (terms.length === 0) return [];

    const docPushdown = buildEntityScopePushdown(principal, allSpaces, "document");
    const linkPushdown = buildEntityScopePushdown(principal, allSpaces, "entity_link");
    if (docPushdown.isEmpty) return [];

    const existingBacklinks = await this.deps.kernel.object.listBacklinks(
      principal.workspaceId,
      "document",
      documentId,
      linkPushdown.isEmpty ? undefined : linkPushdown.filter,
    );
    const linkedSourceDocIds = new Set(
      existingBacklinks
        .filter((l) => l.srcType === CORE_ENTITY_TYPES.byKey.Document)
        .map((l) => l.srcId),
    );

    const candidateIds: DocumentId[] = [];
    const seen = new Set<DocumentId>([documentId]);
    for (const term of terms.slice(0, 5)) {
      const hits = await this.deps.kernel.searchRag.searchFts(
        principal.workspaceId,
        term,
        {
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          spaceIds: docPushdown.filter.spaceIds,
          allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
          tagAllowlist: docPushdown.filter.tagAllowlist,
          allowedTrustTiers: docPushdown.filter.allowedTrustTiers,
          includeSystem: docPushdown.filter.includeSystem,
          limit: MAX_UNLINKED_MENTION_CANDIDATE_DOCS,
        },
      );
      for (const hit of hits) {
        if (hit.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
        const docId = hit.entityId as DocumentId;
        if (seen.has(docId) || linkedSourceDocIds.has(docId)) continue;
        seen.add(docId);
        candidateIds.push(docId);
        if (candidateIds.length >= MAX_UNLINKED_MENTION_CANDIDATE_DOCS) break;
      }
    }

    const docs = await Promise.all(
      candidateIds.map((id) =>
        this.deps.kernel.proseTree.getDocumentById(principal.workspaceId, id),
      ),
    );
    const results: UnlinkedMentionItem[] = [];
    for (const doc of docs) {
      if (!doc || doc.trashedAt !== null || isSystemInternalDocument(doc)) continue;
      if (
        !hasScopeAccess(
          principal.scope,
          "read",
          {
            entityType: CORE_ENTITY_TYPES.byKey.Document,
            spaceId: doc.spaceId,
            tags: doc.tags,
          },
          allSpaces,
        )
      ) {
        continue;
      }
      const match = extractMentionSnippet(doc.contentMarkdown, terms);
      if (!match) continue;
      results.push({
        documentId: doc.id,
        documentTitle: doc.title,
        spaceId: doc.spaceId,
        kind: doc.kind,
        nodeId: null,
        snippet: match.snippet,
        matchCount: match.matchCount,
      });
      if (results.length >= MAX_UNLINKED_MENTION_RESULTS) break;
    }

    return results.sort((a, b) => b.matchCount - a.matchCount);
  }

  async getDocumentGraph(
    principal: Principal,
    documentId: DocumentId,
    depthInput = 2,
  ): Promise<DocumentGraph> {
    const maxDepth = Math.min(Math.max(depthInput, 1), 2);
    const { doc: centerDoc, allSpaces } = await loadAuthorizedActiveDocument(
      this.deps.kernel,
      principal,
      documentId,
      "read",
    );
    const linkPushdown = buildEntityScopePushdown(principal, allSpaces, "entity_link");

    const docCache = new Map<DocumentId, DocumentRecord | null>([
      [centerDoc.id, centerDoc],
    ]);
    const loadVisibleDoc = async (docId: DocumentId): Promise<DocumentRecord | null> => {
      if (docCache.has(docId)) return docCache.get(docId) ?? null;
      const doc = await this.deps.kernel.proseTree.getDocumentById(
        principal.workspaceId,
        docId,
      );
      if (
        !doc ||
        doc.trashedAt !== null ||
        isSystemInternalDocument(doc) ||
        !hasScopeAccess(
          principal.scope,
          "read",
          {
            entityType: CORE_ENTITY_TYPES.byKey.Document,
            spaceId: doc.spaceId,
            tags: doc.tags,
            ...(doc.trustTier !== undefined ? { trustTier: doc.trustTier } : {}),
          },
          allSpaces,
        )
      ) {
        docCache.set(docId, null);
        return null;
      }
      docCache.set(docId, doc);
      return doc;
    };

    const nodeDepths = new Map<DocumentId, number>([[centerDoc.id, 0]]);
    const edgeByKey = new Map<string, DocumentGraphEdge>();
    let frontier: DocumentId[] = [centerDoc.id];

    for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
      const nextFrontier: DocumentId[] = [];
      for (const curDocId of frontier) {
        const [outgoing, incoming] = await Promise.all([
          this.deps.kernel.object.listOutgoingLinks(
            principal.workspaceId,
            "document",
            curDocId,
          ),
          this.deps.kernel.object.listBacklinks(
            principal.workspaceId,
            "document",
            curDocId,
            linkPushdown.isEmpty ? undefined : linkPushdown.filter,
          ),
        ]);

        for (const link of [...outgoing, ...incoming]) {
          if (link.srcType !== CORE_ENTITY_TYPES.byKey.Document || link.dstType !== CORE_ENTITY_TYPES.byKey.Document || !link.dstId) {
            continue;
          }
          const srcDocId = link.srcId as DocumentId;
          const dstDocId = link.dstId as DocumentId;
          const [srcVisible, dstVisible] = await Promise.all([
            loadVisibleDoc(srcDocId),
            loadVisibleDoc(dstDocId),
          ]);
          if (!srcVisible || !dstVisible) continue;
          const key = `${srcDocId}->${dstDocId}`;
          if (!edgeByKey.has(key)) {
            edgeByKey.set(key, {
              id: link.id,
              sourceDocumentId: srcDocId,
              targetDocumentId: dstDocId,
              anchorText: link.anchor?.quote ?? link.dstUnresolvedKey ?? null,
              kind: "link",
              relationKind: link.relationKind,
              direction: resolveDocumentEdgeDirection({
                centerDocumentId: centerDoc.id,
                srcDocId,
                dstDocId,
                nodeDepths,
                currentDocId: curDocId,
              }),
              evidenceQuote: link.anchor?.quote ?? null,
            });
          }
          const neighborId = srcDocId === curDocId ? dstDocId : srcDocId;
          if (!nodeDepths.has(neighborId)) {
            nodeDepths.set(neighborId, depth + 1);
            nextFrontier.push(neighborId);
          }
        }
      }
      frontier = nextFrontier;
    }

    if (this.deps.semanticSearch) {
      await this.appendDocumentSemanticEdges({
        principal,
        centerDoc,
        edgeByKey,
        nodeDepths,
        loadVisibleDoc,
      });
    }

    const nodes: DocumentGraphNode[] = [];
    for (const [docId, depth] of nodeDepths.entries()) {
      const doc = docCache.get(docId);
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
      edges: [...edgeByKey.values()],
    };
  }

  private async appendDocumentSemanticEdges(input: {
    readonly principal: Principal;
    readonly centerDoc: DocumentRecord;
    readonly edgeByKey: Map<string, DocumentGraphEdge>;
    readonly nodeDepths: Map<DocumentId, number>;
    readonly loadVisibleDoc: (docId: DocumentId) => Promise<DocumentRecord | null>;
  }): Promise<void> {
    const semanticSearch = this.deps.semanticSearch;
    if (!semanticSearch) return;
    const explicitPairs = new Set<string>();
    for (const edge of input.edgeByKey.values()) {
      explicitPairs.add(makeUndirectedPairKey(edge.sourceDocumentId, edge.targetDocumentId));
    }
    const related = await semanticSearch.getRelatedDocuments(
      input.principal,
      input.centerDoc.id,
      SEMANTIC_DOCUMENT_GRAPH_CANDIDATE_LIMIT,
    );
    let added = 0;
    for (const hit of related) {
      if (added >= SEMANTIC_DOCUMENT_GRAPH_MAX_NEIGHBORS) break;
      if (hit.similarity < SEMANTIC_DOCUMENT_GRAPH_MIN_SIMILARITY) continue;
      if (hit.documentId === input.centerDoc.id) continue;
      if (explicitPairs.has(makeUndirectedPairKey(input.centerDoc.id, hit.documentId))) continue;
      const candidateDoc = await input.loadVisibleDoc(hit.documentId);
      if (!candidateDoc) continue;
      const edgeId = `semantic:${input.centerDoc.id}:${candidateDoc.id}`;
      if (input.edgeByKey.has(edgeId)) continue;
      input.edgeByKey.set(edgeId, {
        id: edgeId,
        sourceDocumentId: input.centerDoc.id,
        targetDocumentId: candidateDoc.id,
        anchorText: null,
        kind: "semantic",
        relationKind: null,
        direction: DOCUMENT_GRAPH_EDGE_DIRECTIONS.byKey.Out,
        evidenceQuote: null,
        weight: Number(hit.similarity.toFixed(3)),
      });
      if (!input.nodeDepths.has(candidateDoc.id)) {
        input.nodeDepths.set(candidateDoc.id, 1);
      }
      added += 1;
    }
  }

  private async resolveWorkspaceGraphScope(
    principal: Principal,
    query: WorkspaceGraphQuery,
    allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][],
  ): Promise<Set<SpaceId> | undefined> {
    let scopedSpaceIds: Set<SpaceId> | undefined;
    if (query.spaceId) {
      if (!allSpaces.some((s) => s.id === query.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
      }
      assertScope(principal.scope, "read", { entityType: query.entityTypes?.[0] ?? "document", spaceId: query.spaceId }, allSpaces);
      scopedSpaceIds = collectSpaceSubtreeIds(query.spaceId, allSpaces);
    }
    if (query.projectId) {
      await loadAuthorizedProject(
        this.deps.kernel,
        principal, query.projectId, "read",
      );
    }
    return scopedSpaceIds;
  }

  private async collectDocumentGraphNodes(
    principal: Principal,
    allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][],
    query: WorkspaceGraphQuery,
    tagFilter: string | undefined,
    scopedSpaceIds: ReadonlySet<SpaceId> | undefined,
    rawNodes: Map<string, RawWorkspaceGraphNode>,
  ): Promise<void> {
    const docPushdown = buildEntityScopePushdown(principal, allSpaces, "document");
    if (docPushdown.isEmpty) return;
    const PAGE_SIZE = 1000;
    const sort: readonly BoundCursorSortEntry[] = [
      { field: "pinned", dir: SORT_DIRECTIONS.byKey.Desc },
      { field: "updated_at", dir: SORT_DIRECTIONS.byKey.Desc },
      { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
    ];
    const scopeHash = computeBoundCursorScopeHash({
      workspaceId: principal.workspaceId,
      spaceIds: docPushdown.filter.spaceIds,
      allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
      tagAllowlist: docPushdown.filter.tagAllowlist,
      allowedTrustTiers: docPushdown.filter.allowedTrustTiers,
    });
    const fingerprint = computeDocumentListFingerprint({
      scopeHash,
      kind: query.kind,
      tag: tagFilter,
      sort,
    });
    let cursor: string | undefined;
    while (true) {
      const docs = await this.deps.kernel.proseTree.listDocumentSummaries(principal.workspaceId, {
        spaceIds: docPushdown.filter.spaceIds,
        allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
        tagAllowlist: docPushdown.filter.tagAllowlist,
        allowedTrustTiers: docPushdown.filter.allowedTrustTiers,
        kind: query.kind,
        tag: tagFilter,
        limit: PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
      for (const doc of docs) {
        if (isSystemInternalDocument(doc)) continue;
        if (scopedSpaceIds && !scopedSpaceIds.has(doc.spaceId)) continue;
        rawNodes.set(entityNodeKey("document", doc.id), {
          id: doc.id, entityType: CORE_ENTITY_TYPES.byKey.Document, title: doc.title, slug: doc.slug, kind: doc.kind,
          spaceId: doc.spaceId, tags: doc.tags, updatedAt: doc.updatedAt, excerpt: doc.excerpt ?? "",
        });
      }
      if (docs.length < PAGE_SIZE) break;
      const last = docs[docs.length - 1];
      if (!last) break;
      cursor = encodeBoundCursor({
        domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
        fingerprint,
        sort,
        key: [last.pinned ? 1 : 0, last.updatedAt, last.id],
      });
    }
  }

  private async collectTaskGraphNodes(
    principal: Principal,
    allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][],
    query: WorkspaceGraphQuery,
    tagFilter: string | undefined,
    scopedSpaceIds: ReadonlySet<SpaceId> | undefined,
    rawNodes: Map<string, RawWorkspaceGraphNode>,
  ): Promise<void> {
    const taskPushdown = buildEntityScopePushdown(principal, allSpaces, "task");
    if (taskPushdown.isEmpty) return;
    const res = await this.deps.kernel.work.listTasks(principal.workspaceId, {
      projectId: query.projectId, tag: tagFilter, limit: 200, scope: taskPushdown.filter,
    });
    for (const task of res.tasks) {
      if (scopedSpaceIds && !scopedSpaceIds.has(task.spaceId)) continue;
      rawNodes.set(entityNodeKey("task", task.id), {
        id: task.id, entityType: CORE_ENTITY_TYPES.byKey.Task, title: task.taskKey ? `${task.taskKey} ${task.title}` : task.title,
        spaceId: task.spaceId, tags: task.tags, updatedAt: task.updatedAt,
      });
    }
  }

  private async collectProjectGraphNodes(
    principal: Principal,
    allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][],
    query: WorkspaceGraphQuery,
    tagFilter: string | undefined,
    scopedSpaceIds: ReadonlySet<SpaceId> | undefined,
    rawNodes: Map<string, RawWorkspaceGraphNode>,
  ): Promise<void> {
    const projPushdown = buildEntityScopePushdown(principal, allSpaces, "project");
    if (projPushdown.isEmpty) return;
    const projects = await this.deps.kernel.work.listProjects(principal.workspaceId, { scope: projPushdown.filter });
    for (const p of projects) {
      if ((query.projectId && p.id !== query.projectId) || (scopedSpaceIds && !scopedSpaceIds.has(p.spaceId))) continue;
      const tags = await this.deps.kernel.object.listTagsForEntity(principal.workspaceId, "project", p.id);
      if (tagFilter && !tags.includes(tagFilter)) continue;
      rawNodes.set(entityNodeKey("project", p.id), {
        id: p.id, entityType: CORE_ENTITY_TYPES.byKey.Project, title: p.name, slug: p.slug, spaceId: p.spaceId, tags, updatedAt: p.updatedAt,
      });
    }
  }

  private async collectWorkspaceGraphEdges(
    principal: Principal,
    allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][],
    rawNodes: ReadonlyMap<string, RawWorkspaceGraphNode>,
  ): Promise<{ readonly edges: WorkspaceGraphEdge[]; readonly explicitPairs: Set<string> }> {
    const edges: WorkspaceGraphEdge[] = [];
    const explicitPairs = new Set<string>();
    const linkPushdown = buildEntityScopePushdown(principal, allSpaces, "entity_link");
    if (!linkPushdown.isEmpty) {
      const rawEdges = await this.deps.kernel.object.listWorkspaceEdges(principal.workspaceId, linkPushdown.filter);
      const explicitEdgeById = new Map<string, WorkspaceGraphEdge>();
      for (const e of rawEdges) {
        const srcKey = entityNodeKey(e.srcType, e.srcId);
        const dstKey = entityNodeKey(e.dstType, e.dstId);
        if (!rawNodes.has(srcKey) || !rawNodes.has(dstKey) || srcKey === dstKey) continue;
        explicitPairs.add(makeUndirectedPairKey(srcKey, dstKey));
        const edgeId = `${srcKey}->${dstKey}:${e.relationKind}`;
        const anchorText = e.anchor?.anchorText ?? e.anchor?.quote ?? null;
        const evidenceQuote = e.anchor?.quote ?? null;
        const existing = explicitEdgeById.get(edgeId);
        if (existing) {
          explicitEdgeById.set(edgeId, {
            ...existing,
            weight: existing.weight + 1,
            ...(existing.anchorText === undefined && anchorText !== null ? { anchorText } : {}),
            ...(existing.evidenceQuote === undefined && evidenceQuote !== null ? { evidenceQuote } : {}),
          });
          continue;
        }
        explicitEdgeById.set(edgeId, {
          id: edgeId, sourceType: e.srcType, source: e.srcId,
          targetType: e.dstType, target: e.dstId, relationKind: e.relationKind, kind: WORKSPACE_GRAPH_EDGE_KINDS.byKey.Explicit, weight: 1,
          ...(anchorText !== null ? { anchorText } : {}),
          ...(evidenceQuote !== null ? { evidenceQuote } : {}),
        });
      }
      edges.push(...explicitEdgeById.values());
    }
    const mirrorPairs = await this.deps.kernel.proseTree.listWorkspaceMirrorNodePairs(principal.workspaceId);
    const seenMirrorPairs = new Set<string>();
    for (const mp of mirrorPairs) {
      const srcKey = entityNodeKey("document", mp.mirrorDocumentId);
      const dstKey = entityNodeKey("document", mp.targetDocumentId);
      if (!rawNodes.has(srcKey) || !rawNodes.has(dstKey) || srcKey === dstKey) continue;
      const pairKey = makeUndirectedPairKey(srcKey, dstKey);
      if (seenMirrorPairs.has(pairKey)) continue;
      seenMirrorPairs.add(pairKey);
      explicitPairs.add(pairKey);
      edges.push({
        id: `mirror:${pairKey}`, sourceType: CORE_ENTITY_TYPES.byKey.Document, source: mp.mirrorDocumentId,
        targetType: CORE_ENTITY_TYPES.byKey.Document, target: mp.targetDocumentId, kind: WORKSPACE_GRAPH_EDGE_KINDS.byKey.Mirror, weight: 0.9,
      });
    }
    return { edges, explicitPairs };
  }

  private async appendSemanticGraphEdges(
    principal: Principal,
    allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][],
    requestedTypes: readonly OpenEntityType[],
    rawNodes: ReadonlyMap<string, RawWorkspaceGraphNode>,
    explicitPairs: ReadonlySet<string>,
    semanticThreshold: number,
  ): Promise<CachedSemanticGraphEdges | null> {
    if (rawNodes.size < 2) return null;
    const pool = [...rawNodes.entries()]
      .sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt))
      .slice(0, SEMANTIC_GRAPH_MAX_CANDIDATES);
    const cacheKey = `${principal.workspaceId}:${pool.length}:${semanticThreshold}:${explicitPairs.size}:${fnv1a32(pool.map(([k, v]) => `${k}:${v.updatedAt}`).join("|"))}`;
    const cached = this.semanticGraphCache.get(cacheKey);
    if (cached) return cached;
    const semanticEdges = await this.computeSemanticEdges(
      principal,
      allSpaces,
      requestedTypes,
      pool,
      explicitPairs,
      semanticThreshold,
    );
    const entry: CachedSemanticGraphEdges = {
      edges: semanticEdges,
      degreeByKey: computeEdgeDegrees(semanticEdges),
    };
    this.semanticGraphCache.set(cacheKey, entry);
    return entry;
  }

  async getWorkspaceGraph(
    principal: Principal,
    rawQuery: Partial<WorkspaceGraphQuery> = {},
  ): Promise<WorkspaceGraph> {
    const query = workspaceGraphQuerySchema.parse(rawQuery);
    // Never reuse a cached graph inside an uncommitted transaction (rollback can leave
    // `total_changes()` incremented, which would otherwise alias a phantom snapshot).
    const cacheKey = this.deps.kernel.tx.isInTransaction()
      ? null
      : this.buildWorkspaceGraphCacheKey(principal, query);
    if (cacheKey !== null) {
      const cached = this.workspaceGraphCache.get(cacheKey);
      if (cached) return cached;
    }
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const scopedSpaceIds = await this.resolveWorkspaceGraphScope(principal, query, allSpaces);
    let requestedTypes: readonly OpenEntityType[];
    if (query.kind) {
      requestedTypes = ["document"];
    } else if (query.entityTypes?.length) {
      requestedTypes = query.entityTypes;
    } else {
      requestedTypes = ["document", "task", "project"];
    }
    const tagFilter = query.tag ? normalizeTagKey(query.tag) || undefined : undefined;
    const rawNodes = new Map<string, RawWorkspaceGraphNode>();

    if (requestedTypes.includes(CORE_ENTITY_TYPES.byKey.Document)) {
      await this.collectDocumentGraphNodes(principal, allSpaces, query, tagFilter, scopedSpaceIds, rawNodes);
    }
    if (requestedTypes.includes(CORE_ENTITY_TYPES.byKey.Task)) {
      await this.collectTaskGraphNodes(principal, allSpaces, query, tagFilter, scopedSpaceIds, rawNodes);
    }
    if (requestedTypes.includes(CORE_ENTITY_TYPES.byKey.Project)) {
      await this.collectProjectGraphNodes(principal, allSpaces, query, tagFilter, scopedSpaceIds, rawNodes);
    }

    const { edges: explicitEdges, explicitPairs } = await this.collectWorkspaceGraphEdges(principal, allSpaces, rawNodes);
    const semanticGraph = query.includeSemantic !== false
      ? await this.appendSemanticGraphEdges(
          principal,
          allSpaces,
          requestedTypes,
          rawNodes,
          explicitPairs,
          query.semanticThreshold ?? 0.32,
        )
      : null;
    const edges = semanticGraph ? explicitEdges.concat(semanticGraph.edges) : explicitEdges;
    const degreeByKey = computeEdgeDegrees(explicitEdges);
    if (semanticGraph) {
      for (const [key, degree] of semanticGraph.degreeByKey) {
        degreeByKey.set(key, (degreeByKey.get(key) ?? 0) + degree);
      }
    }
    const graph: WorkspaceGraph = {
      nodes: buildSortedWorkspaceGraphNodes(rawNodes, degreeByKey, query.includeIsolated !== false),
      edges,
    };
    if (cacheKey !== null) this.workspaceGraphCache.set(cacheKey, graph);
    return graph;
  }

  private async computeSemanticEdges(
    principal: Principal,
    allSpaces: readonly Awaited<ReturnType<typeof getAllWorkspaceSpaces>>[number][],
    requestedTypes: readonly OpenEntityType[],
    pool: readonly [
      string,
      Omit<WorkspaceGraphNode, "degree"> & { readonly excerpt?: string | undefined },
    ][],
    explicitPairs: ReadonlySet<string>,
    semanticThreshold: number,
  ): Promise<WorkspaceGraphEdge[]> {
    const vectorByKey = new Map<string, Float64Array>();
    const scopedEntityTypes = requestedTypes.filter((type) =>
      principal.scope.allowedEntityTypes == null ||
      principal.scope.allowedEntityTypes.includes("*") ||
      principal.scope.allowedEntityTypes.includes(type),
    );
    if (scopedEntityTypes.length === 0) return [];
    const primaryType = scopedEntityTypes[0] ?? "document";
    const pushdown = buildEntityScopePushdown(principal, allSpaces, primaryType);
    const entityIds = pool
      .map(([, node]) => node.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    if (pushdown.isEmpty || entityIds.length === 0) {
      return [];
    }
    const rows = await this.deps.kernel.searchRag.listEntityChunkVectorsTyped(
      principal.workspaceId,
      {
        spaceIds: pushdown.filter.spaceIds,
        entityTypes: scopedEntityTypes,
        entityIds,
        tagAllowlist: pushdown.filter.tagAllowlist,
        allowedTrustTiers: pushdown.filter.allowedTrustTiers,
        includeSystem: pushdown.filter.includeSystem,
        limit: 4000,
      },
    );
    const accumulators = new Map<string, { sum: Float64Array; count: number; modelKey: string }>();
    for (const row of rows) {
      if (row.vector.length === 0) continue;
      const key = entityNodeKey(row.entityType, row.entityId);
      let acc = accumulators.get(key);
      if (!acc) {
        acc = { sum: new Float64Array(row.vector.length), count: 0, modelKey: row.modelKey };
        accumulators.set(key, acc);
      }
      if (acc.modelKey !== row.modelKey || acc.sum.length !== row.vector.length) continue;
      for (let i = 0; i < row.vector.length; i += 1) {
        acc.sum[i] = (acc.sum[i] ?? 0) + (row.vector[i] ?? 0);
      }
      acc.count += 1;
    }
    for (const [key, acc] of accumulators.entries()) {
      if (acc.count === 0) continue;
      const unit = normalizeUnitVector(acc.sum);
      if (unit) vectorByKey.set(key, unit);
    }

    const fallbackVec = (
      key: string,
      node: Omit<WorkspaceGraphNode, "degree"> & { readonly excerpt?: string | undefined },
    ): Float64Array | null => {
      const existing = vectorByKey.get(key);
      if (existing) return existing;
      const computed = normalizeUnitVector(
        computeLocalTextEmbedding(
          `${node.title}\n${node.tags.join(" ")}\n${node.excerpt ?? ""}`,
          DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
        ),
      );
      if (computed) vectorByKey.set(key, computed);
      return computed;
    };

    const candidates: WorkspaceGraphEdge[] = [];
    for (let i = 0; i < pool.length; i++) {
      const entryA = pool[i];
      if (!entryA) continue;
      const [keyA, nodeA] = entryA;
      const vecA = fallbackVec(keyA, nodeA);
      if (!vecA) continue;
      for (let j = i + 1; j < pool.length; j++) {
        const entryB = pool[j];
        if (!entryB) continue;
        const [keyB, nodeB] = entryB;
        if (explicitPairs.has(makeUndirectedPairKey(keyA, keyB))) continue;
        const vecB = fallbackVec(keyB, nodeB);
        if (!vecB) continue;
        const sim = dotUnitVectors(vecA, vecB);
        if (sim >= semanticThreshold) {
          const orderedA = keyA <= keyB ? keyA : keyB;
          const orderedB = keyA <= keyB ? keyB : keyA;
          const sourceNode = orderedA === keyA ? nodeA : nodeB;
          const targetNode = orderedA === keyA ? nodeB : nodeA;
          candidates.push({
            id: `semantic:${orderedA}:${orderedB}`,
            sourceType: sourceNode.entityType,
            source: sourceNode.id,
            targetType: targetNode.entityType,
            target: targetNode.id,
            kind: WORKSPACE_GRAPH_EDGE_KINDS.byKey.Semantic,
            weight: Number(sim.toFixed(3)),
          });
        }
      }
    }
    return selectDegreeBoundedSemanticEdges(candidates);
  }
}

function selectDegreeBoundedSemanticEdges(
  candidates: readonly WorkspaceGraphEdge[],
): WorkspaceGraphEdge[] {
  if (candidates.length === 0) return [];
  const sorted = [...candidates].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    const keyAA = `${a.sourceType}:${a.source}`;
    const keyBA = `${b.sourceType}:${b.source}`;
    if (keyAA !== keyBA) return keyAA < keyBA ? -1 : 1;
    const keyAB = `${a.targetType}:${a.target}`;
    const keyBB = `${b.targetType}:${b.target}`;
    if (keyAB !== keyBB) return keyAB < keyBB ? -1 : 1;
    return 0;
  });
  const degreeByNode = new Map<string, number>();
  const selected: WorkspaceGraphEdge[] = [];
  for (const edge of sorted) {
    if (selected.length >= SEMANTIC_GRAPH_MAX_EDGES) break;
    const keyA = `${edge.sourceType}:${edge.source}`;
    const keyB = `${edge.targetType}:${edge.target}`;
    const degA = degreeByNode.get(keyA) ?? 0;
    const degB = degreeByNode.get(keyB) ?? 0;
    if (
      degA >= SEMANTIC_GRAPH_MAX_NEIGHBORS_PER_NODE ||
      degB >= SEMANTIC_GRAPH_MAX_NEIGHBORS_PER_NODE
    ) {
      continue;
    }
    degreeByNode.set(keyA, degA + 1);
    degreeByNode.set(keyB, degB + 1);
    selected.push(edge);
  }
  return selected;
}
