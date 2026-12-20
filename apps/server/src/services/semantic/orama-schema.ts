import { create, search, type Tokenizer, type WhereCondition } from "@orama/orama";
import {
  CORE_ENTITY_TYPES,
  MAX_FTS_QUERY_INPUT_CHARS,
  SEMANTIC_SEARCH_MODES,
  tokenizeForFtsIndex,
  type ContentTrustTier,
  type DocumentKind,
  type EntityChunkId,
  type EntityChunkRecord,
  type OpenEntityType,
  type OutlineNodeId,
  type ProjectId,
  type SemanticSearchMode,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";

export interface OramaChunkEntry {
  readonly chunk: EntityChunkRecord;
  readonly title: string;
  readonly projectId?: ProjectId | null | undefined;
  readonly kind?: DocumentKind | null | undefined;
  readonly tags: readonly string[];
  readonly vector: readonly number[];
}

export interface OramaChunkHit {
  readonly chunkId: EntityChunkId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId;
  readonly projectId: ProjectId | null;
  readonly kind: DocumentKind | null;
  readonly trustTier: ContentTrustTier;
  readonly title: string;
  readonly headingPath: string | null;
  readonly nodeId: OutlineNodeId | null;
  readonly snippet: string;
  readonly contentText: string;
  readonly tags: readonly string[];
  readonly updatedAt: string;
  readonly score: number;
}

const MAX_ORAMA_NORMALIZATION_CACHE_SIZE = 8_192;

class BoundedNormalizationCache extends Map<string, string> {
  override set(key: string, value: string): this {
    if (!this.has(key) && this.size >= MAX_ORAMA_NORMALIZATION_CACHE_SIZE) {
      const oldest = this.keys().next();
      if (!oldest.done) this.delete(oldest.value);
    }
    return super.set(key, value);
  }
}

function createCjkTokenizer(): Tokenizer {
  return {
    language: "english",
    normalizationCache: new BoundedNormalizationCache(),
    tokenize(raw: string): string[] {
      if (!raw || typeof raw !== "string") return [];
      const tokenized = tokenizeForFtsIndex(raw);
      return tokenized ? tokenized.split(/\s+/).filter(Boolean) : [];
    },
  };
}

export function createChunkOramaDb(dimensions: number) {
  const vectorType: `vector[${number}]` = `vector[${dimensions}]`;
  return create({
    schema: {
      chunkId: "string",
      entityKey: "enum",
      entityType: "enum",
      entityId: "string",
      scopeRootType: "enum",
      scopeRootId: "string",
      spaceId: "enum",
      projectId: "enum",
      kind: "enum",
      trustTier: "enum",
      tags: "enum[]",
      title: "string",
      headingPath: "string",
      nodeId: "string",
      snippet: "string",
      contentText: "string",
      updatedAt: "string",
      embedding: vectorType,
    } as const,
    components: {
      tokenizer: createCjkTokenizer(),
    },
  });
}

export type OramaChunkDb = ReturnType<typeof createChunkOramaDb>;
export type OramaChunkSchema = OramaChunkDb["schema"];

export interface OramaDocShape {
  readonly id: string;
  readonly chunkId: string;
  readonly entityKey: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly scopeRootType: string;
  readonly scopeRootId: string;
  readonly spaceId: string;
  readonly projectId: string;
  readonly kind: string;
  readonly trustTier: string;
  readonly tags: string[];
  readonly title: string;
  readonly headingPath: string;
  readonly nodeId: string;
  readonly snippet: string;
  readonly contentText: string;
  readonly updatedAt: string;
  readonly embedding: number[];
}

export interface OramaBucket {
  readonly key: string;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly db: OramaChunkDb;
  readonly entityChunkIds: Map<string, string[]>;
  readonly chunkIdToEntityKey: Map<string, string>;
  hydrated: boolean;
}

export interface BufferedOramaWrite {
  readonly type: "upsert" | "remove";
  readonly entityKey: string;
  readonly entries?: readonly OramaChunkEntry[] | undefined;
}

export interface OramaBucketSlot {
  readonly key: string;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly dimensions: number;
  liveBucket: OramaBucket | null;
  opTail: Promise<void>;
  rebuildTail: Promise<void>;
  readonly activeRebuildBuffers: Set<BufferedOramaWrite[]>;
  lastUsedAt: number;
}

export function formatOramaEntityKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export function toOramaDocShape(entry: OramaChunkEntry): OramaDocShape {
  return {
    id: entry.chunk.id,
    chunkId: entry.chunk.id,
    entityKey: formatOramaEntityKey(entry.chunk.entityType, entry.chunk.entityId),
    entityType: entry.chunk.entityType,
    entityId: entry.chunk.entityId,
    scopeRootType: entry.chunk.scopeRootType,
    scopeRootId: entry.chunk.scopeRootId,
    spaceId: entry.chunk.spaceId,
    projectId: entry.projectId ?? "",
    kind: entry.kind ?? "",
    trustTier: entry.chunk.trustTier,
    tags: [...entry.tags],
    title: entry.title,
    headingPath: entry.chunk.headingPath ?? "",
    nodeId: entry.chunk.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? entry.chunk.entityId : "",
    snippet: entry.chunk.snippet,
    contentText: entry.chunk.contentText,
    updatedAt: entry.chunk.updatedAt,
    embedding: [...entry.vector],
  };
}

export interface ExecuteOramaSearchParams {
  readonly mode: SemanticSearchMode;
  readonly queryText: string;
  readonly queryVector: readonly number[];
  readonly authorizedEntityKeys: readonly string[];
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly tag?: string | undefined;
  readonly limit: number;
}

export async function executeOramaChunkSearch(
  bucket: OramaBucket,
  params: ExecuteOramaSearchParams,
): Promise<readonly OramaChunkHit[]> {
  if (params.authorizedEntityKeys.length === 0 || bucket.entityChunkIds.size === 0) {
    return [];
  }
  const where: WhereCondition<OramaChunkSchema> = {
    entityKey: { in: [...params.authorizedEntityKeys] },
    ...(params.spaceIds && params.spaceIds.length > 0
      ? { spaceId: { in: [...params.spaceIds] } }
      : {}),
    ...(params.projectId ? { projectId: { eq: params.projectId } } : {}),
    ...(params.entityType ? { entityType: { eq: params.entityType } } : {}),
    ...(params.kind ? { kind: { eq: params.kind } } : {}),
    ...(params.allowedTrustTiers && params.allowedTrustTiers.length > 0
      ? { trustTier: { in: [...params.allowedTrustTiers] } }
      : {}),
    ...(params.tag ? { tags: { containsAny: [params.tag] } } : {}),
  };

  const boundedQuery = params.queryText.trim().slice(0, MAX_FTS_QUERY_INPUT_CHARS);
  const hasTokens = tokenizeForFtsIndex(boundedQuery).length > 0;
  const effectiveMode: SemanticSearchMode =
    params.mode === SEMANTIC_SEARCH_MODES.byKey.Hybrid && !hasTokens ? "semantic" : params.mode;
  if (effectiveMode === SEMANTIC_SEARCH_MODES.byKey.Keyword && !hasTokens) {
    return [];
  }

  const limit = Math.max(1, Math.min(params.limit, 100));
  const fulltextProperties = ["title", "headingPath", "contentText", "snippet"] as const;
  const result =
    effectiveMode === SEMANTIC_SEARCH_MODES.byKey.Hybrid
      ? await search(bucket.db, {
          mode: "hybrid",
          term: boundedQuery,
          properties: [...fulltextProperties],
          vector: { value: [...params.queryVector], property: "embedding" },
          where,
          limit,
          similarity: 0.01,
          threshold: 0,
          hybridWeights: { text: 0.45, vector: 0.55 },
          boost: { title: 2, headingPath: 1.5 },
        })
      : effectiveMode === SEMANTIC_SEARCH_MODES.byKey.Semantic
        ? await search(bucket.db, {
            mode: "vector",
            vector: { value: [...params.queryVector], property: "embedding" },
            where,
            limit,
            similarity: 0.01,
          })
        : await search(bucket.db, {
            mode: "fulltext",
            term: boundedQuery,
            properties: [...fulltextProperties],
            where,
            limit,
            threshold: 0,
            boost: { title: 2, headingPath: 1.5 },
          });

  return result.hits.map((hit) => {
    const doc = hit.document as unknown as OramaDocShape;
    return {
      chunkId: doc.chunkId as EntityChunkId,
      entityType: doc.entityType as OpenEntityType,
      entityId: doc.entityId,
      scopeRootType: doc.scopeRootType as OpenEntityType,
      scopeRootId: doc.scopeRootId,
      spaceId: doc.spaceId as SpaceId,
      projectId: (doc.projectId || null) as ProjectId | null,
      kind: (doc.kind || null) as DocumentKind | null,
      trustTier: doc.trustTier as ContentTrustTier,
      title: doc.title,
      headingPath: doc.headingPath || null,
      nodeId: (doc.nodeId || null) as OutlineNodeId | null,
      snippet: doc.snippet,
      contentText: doc.contentText,
      tags: Array.isArray(doc.tags) ? doc.tags : [],
      updatedAt: doc.updatedAt,
      score: hit.score,
    };
  });
}
