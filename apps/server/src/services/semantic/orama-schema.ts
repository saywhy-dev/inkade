import { create, search, type WhereCondition } from "@orama/orama";
import {
  CORE_ENTITY_TYPES,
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
  readonly nodeId: OutlineNodeId | null;
  readonly tags: readonly string[];
  readonly updatedAt: string;
  readonly score: number;
}

/**
 * Vector-only Orama index: stores dense embeddings plus minimal scope/filter keys.
 * Fulltext search lives solely in SQLite FTS5; winning hits hydrate text from SQLite on demand.
 */
export function createChunkOramaDb(dimensions: number) {
  const vectorType: `vector[${number}]` = `vector[${dimensions}]`;
  return create({
    schema: {
      chunkId: "string",
      entityKey: "enum",
      entityType: "enum",
      scopeRootType: "enum",
      scopeRootId: "string",
      spaceId: "enum",
      projectId: "enum",
      kind: "enum",
      trustTier: "enum",
      tags: "enum[]",
      updatedAt: "string",
      embedding: vectorType,
    } as const,
  });
}

export type OramaChunkDb = ReturnType<typeof createChunkOramaDb>;
export type OramaChunkSchema = OramaChunkDb["schema"];

export interface OramaDocShape {
  readonly id: string;
  readonly chunkId: string;
  readonly entityKey: string;
  readonly entityType: string;
  readonly scopeRootType: string;
  readonly scopeRootId: string;
  readonly spaceId: string;
  readonly projectId: string;
  readonly kind: string;
  readonly trustTier: string;
  readonly tags: string[];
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

function extractEntityIdFromKey(entityKey: string): string {
  const sepIdx = entityKey.indexOf(":");
  return sepIdx >= 0 ? entityKey.slice(sepIdx + 1) : entityKey;
}

export function toOramaDocShape(entry: OramaChunkEntry): OramaDocShape {
  return {
    id: entry.chunk.id,
    chunkId: entry.chunk.id,
    entityKey: formatOramaEntityKey(entry.chunk.entityType, entry.chunk.entityId),
    entityType: entry.chunk.entityType,
    scopeRootType: entry.chunk.scopeRootType,
    scopeRootId: entry.chunk.scopeRootId,
    spaceId: entry.chunk.spaceId,
    projectId: entry.projectId ?? "",
    kind: entry.kind ?? "",
    trustTier: entry.chunk.trustTier,
    tags: [...entry.tags],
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
  if (
    params.authorizedEntityKeys.length === 0 ||
    bucket.entityChunkIds.size === 0 ||
    params.queryVector.length !== bucket.dimensions
  ) {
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

  const limit = Math.max(1, Math.min(params.limit, 100));
  const result = await search(bucket.db, {
    mode: "vector",
    vector: { value: [...params.queryVector], property: "embedding" },
    where,
    limit,
    similarity: 0.01,
  });

  return result.hits.map((hit) => {
    const doc = hit.document as unknown as OramaDocShape;
    const entityType = doc.entityType as OpenEntityType;
    const entityId = extractEntityIdFromKey(doc.entityKey);
    return {
      chunkId: doc.chunkId as EntityChunkId,
      entityType,
      entityId,
      scopeRootType: doc.scopeRootType as OpenEntityType,
      scopeRootId: doc.scopeRootId,
      spaceId: doc.spaceId as SpaceId,
      projectId: (doc.projectId || null) as ProjectId | null,
      kind: (doc.kind || null) as DocumentKind | null,
      trustTier: doc.trustTier as ContentTrustTier,
      nodeId: entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? (entityId as OutlineNodeId) : null,
      tags: Array.isArray(doc.tags) ? doc.tags : [],
      updatedAt: doc.updatedAt,
      score: hit.score,
    };
  });
}
