import {
  CORE_ENTITY_TYPES,
  type ContentTrustTier,
  type DocumentKind,
  type EntityChunkId,
  type OpenEntityType,
  type OutlineNodeId,
  type ProjectId,
  type SemanticSearchMode,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";

/**
 * Calibrated fixed per-chunk overhead budget from Gate S0 dual-platform benchmarks:
 * Linux `50k` measured `+1,196–1,365 B`, Darwin `50k` measured `+1,584–1,622 B`.
 * Using `+2048 B` leaves headroom on both platforms while still catching oversized tag/string payloads.
 */
export const VECTOR_INDEX_FIXED_OVERHEAD_BYTES = 2048;
export const DEFAULT_MAX_VECTOR_SLOTS = 16;
export const DEFAULT_VECTOR_INDEX_BUDGET_BYTES = 256 * 1024 * 1024;
export const DEGRADED_RECOVERY_RATIO = 0.75;
export const VECTOR_MIN_COSINE_SIMILARITY = 0.01;
export const MAX_VECTOR_SEARCH_LIMIT = 100;

export const REBUILD_BATCH_SIZE = 25;
export const REMOVE_BATCH_SIZE = 20;
export const SEARCH_YIELD_INTERVAL = 4096;
const DEFAULT_NORMAL_META_UTF16_BYTES = 256;

export interface VectorChunkMeta {
  readonly id: EntityChunkId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId;
  readonly trustTier: ContentTrustTier;
  readonly updatedAt: string;
}

export interface VectorChunkEntry {
  readonly chunk: VectorChunkMeta;
  readonly projectId?: ProjectId | null | undefined;
  readonly kind?: DocumentKind | null | undefined;
  readonly tags: readonly string[];
  readonly vector: Float32Array | readonly number[];
}

export interface VectorChunkHit {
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

export interface ExecuteVectorSearchParams {
  readonly mode: SemanticSearchMode;
  readonly queryText: string;
  readonly queryVector: Float32Array | readonly number[];
  readonly authorizedEntityKeys: readonly string[];
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly tag?: string | undefined;
  readonly limit: number;
}

export interface CompactVectorIndexOptions {
  readonly maxBudgetBytes?: number | undefined;
  readonly maxTotalChunks?: number | undefined;
  readonly maxSlots?: number | undefined;
  readonly recoveryRatio?: number | undefined;
}

export interface DegradedVectorSlotInfo {
  readonly key: string;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly reason: string;
  readonly estimatedBytes: number;
}

export interface VectorIndexStats {
  readonly slots: number;
  readonly chunks: number;
  readonly estBytes: number;
  readonly maxBytes: number;
  readonly degradedCount: number;
  readonly degradedReasons: readonly string[];
}

export interface StoredVectorEntry {
  readonly id: EntityChunkId;
  readonly entityKey: string;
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
  readonly vector: Float32Array;
  readonly magnitude: number;
  readonly estBytes: number;
}

export interface CompactVectorBucket {
  readonly key: string;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly entriesByChunkId: Map<string, StoredVectorEntry>;
  readonly entityChunkIds: Map<string, string[]>;
  readonly chunkIdToEntityKey: Map<string, string>;
  estBytes: number;
  epoch: number;
  /** Immutable point-in-time read snapshot; replaced with `null` on write, never mutated in place. */
  snapshot: readonly StoredVectorEntry[] | null;
  hydrated: boolean;
}

export interface CompiledSearchFilters {
  readonly authSet: ReadonlySet<string>;
  readonly spaceSet: ReadonlySet<SpaceId> | null;
  readonly trustSet: ReadonlySet<ContentTrustTier> | null;
  readonly projectId: ProjectId | undefined;
  readonly entityType: OpenEntityType | undefined;
  readonly kind: DocumentKind | undefined;
  readonly tag: string | undefined;
}

export function formatVectorEntityKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export function extractVectorEntityIdFromKey(entityKey: string): string {
  const sepIdx = entityKey.indexOf(":");
  return sepIdx >= 0 ? entityKey.slice(sepIdx + 1) : entityKey;
}

export function estimateVectorEntryBytes(vectorByteLength: number, extraBytes = 0): number {
  return Math.max(0, vectorByteLength) + VECTOR_INDEX_FIXED_OVERHEAD_BYTES + Math.max(0, extraBytes);
}

function measureExtraMetaBytes(
  chunkId: string,
  entityKey: string,
  scopeRootId: string,
  tags: readonly string[],
): number {
  let utf16Bytes = (chunkId.length + entityKey.length + scopeRootId.length) * 2;
  for (let i = 0; i < tags.length; i += 1) {
    utf16Bytes += (tags[i]?.length ?? 0) * 2;
  }
  return utf16Bytes > DEFAULT_NORMAL_META_UTF16_BYTES
    ? utf16Bytes - DEFAULT_NORMAL_META_UTF16_BYTES
    : 0;
}

function toStandaloneFloat32(vector: Float32Array | readonly number[]): Float32Array {
  const out = new Float32Array(new ArrayBuffer(vector.length * 4));
  for (let i = 0; i < vector.length; i += 1) {
    out[i] = vector[i] ?? 0;
  }
  return out;
}

/** Returns `0` for empty, zero-norm, or non-finite (`NaN`/`Infinity`) vectors so scoring stays safe. */
export function computeVectorMagnitude(vec: Float32Array | readonly number[]): number {
  if (vec.length === 0) return 0;
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = vec[i] ?? 0;
    if (!Number.isFinite(v)) return 0;
    normSq += v * v;
  }
  if (!Number.isFinite(normSq) || normSq <= 0) return 0;
  const mag = Math.sqrt(normSq);
  return Number.isFinite(mag) && mag > 0 ? mag : 0;
}

/** Computes guarded cosine similarity against a precomputed magnitude; returns `0` on invalid input. */
export function computeGuardedCosine(
  queryVec: Float32Array | readonly number[],
  queryMag: number,
  targetVec: Float32Array | readonly number[],
  targetMag: number,
): number {
  if (
    queryMag <= 0 ||
    targetMag <= 0 ||
    !Number.isFinite(queryMag) ||
    !Number.isFinite(targetMag) ||
    queryVec.length === 0 ||
    queryVec.length !== targetVec.length
  ) {
    return 0;
  }
  let dot = 0;
  for (let i = 0; i < queryVec.length; i += 1) {
    dot += (queryVec[i] ?? 0) * (targetVec[i] ?? 0);
  }
  if (!Number.isFinite(dot)) return 0;
  const sim = dot / (queryMag * targetMag);
  if (!Number.isFinite(sim)) return 0;
  if (sim > 1) return 1;
  if (sim < -1) return -1;
  return sim;
}

function assertStringField(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid vector chunk entry field "${label}": expected string`);
  }
  return value;
}

export function toStoredVectorEntry(entry: VectorChunkEntry): StoredVectorEntry {
  const chunkId = assertStringField(entry.chunk.id, "id") as EntityChunkId;
  const entityType = assertStringField(entry.chunk.entityType, "entityType") as OpenEntityType;
  const entityId = assertStringField(entry.chunk.entityId, "entityId");
  const scopeRootType = assertStringField(
    entry.chunk.scopeRootType,
    "scopeRootType",
  ) as OpenEntityType;
  const scopeRootId = assertStringField(entry.chunk.scopeRootId, "scopeRootId");
  const spaceId = assertStringField(entry.chunk.spaceId, "spaceId") as SpaceId;
  const trustTier = assertStringField(entry.chunk.trustTier, "trustTier") as ContentTrustTier;
  const updatedAt = assertStringField(entry.chunk.updatedAt, "updatedAt");
  const entityKey = formatVectorEntityKey(entityType, entityId);
  const tags = Object.freeze([...entry.tags]);
  const vector = toStandaloneFloat32(entry.vector);
  const extraBytes = measureExtraMetaBytes(chunkId, entityKey, scopeRootId, tags);
  return Object.freeze({
    id: chunkId,
    entityKey,
    entityType,
    entityId,
    scopeRootType,
    scopeRootId,
    spaceId,
    projectId: entry.projectId ?? null,
    kind: entry.kind ?? null,
    trustTier,
    nodeId: entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? (entityId as OutlineNodeId) : null,
    tags,
    updatedAt,
    vector,
    magnitude: computeVectorMagnitude(vector),
    estBytes: estimateVectorEntryBytes(vector.byteLength, extraBytes),
  });
}

export function deduplicateValidEntries(
  entries: readonly VectorChunkEntry[],
  dimensions: number,
): VectorChunkEntry[] {
  const byId = new Map<string, VectorChunkEntry>();
  for (const entry of entries) {
    if (entry.vector.length !== dimensions) continue;
    byId.set(entry.chunk.id, entry);
  }
  return [...byId.values()];
}

export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export function invalidateBucketSnapshot(bucket: CompactVectorBucket): void {
  bucket.snapshot = null;
  bucket.epoch += 1;
}

export function getOrBuildBucketSnapshot(
  bucket: CompactVectorBucket,
): readonly StoredVectorEntry[] {
  if (bucket.snapshot !== null) return bucket.snapshot;
  const built = Object.freeze([...bucket.entriesByChunkId.values()]);
  bucket.snapshot = built;
  return built;
}

export function setEntryInBucket(bucket: CompactVectorBucket, stored: StoredVectorEntry): void {
  const existing = bucket.entriesByChunkId.get(stored.id);
  if (existing) {
    bucket.estBytes = Math.max(0, bucket.estBytes - existing.estBytes);
  }
  bucket.entriesByChunkId.set(stored.id, stored);
  bucket.estBytes += stored.estBytes;
}

export function deleteEntryFromBucket(bucket: CompactVectorBucket, chunkId: string): void {
  const existing = bucket.entriesByChunkId.get(chunkId);
  if (!existing) return;
  bucket.entriesByChunkId.delete(chunkId);
  bucket.estBytes = Math.max(0, bucket.estBytes - existing.estBytes);
}

/**
 * Compiles scope/attribute filters fail-closed: explicit empty `spaceIds: []` or
 * `allowedTrustTiers: []` returns `null` so callers immediately yield `[]`.
 */
export function compileSearchFilters(
  params: ExecuteVectorSearchParams,
): CompiledSearchFilters | null {
  if (params.authorizedEntityKeys.length === 0) return null;
  if (params.spaceIds !== undefined && params.spaceIds.length === 0) return null;
  if (params.allowedTrustTiers !== undefined && params.allowedTrustTiers.length === 0) return null;
  return {
    authSet: new Set(params.authorizedEntityKeys),
    spaceSet: params.spaceIds !== undefined ? new Set(params.spaceIds) : null,
    trustSet: params.allowedTrustTiers !== undefined ? new Set(params.allowedTrustTiers) : null,
    projectId: params.projectId,
    entityType: params.entityType,
    kind: params.kind,
    tag: params.tag,
  };
}

export function matchesCompiledFilters(
  entry: StoredVectorEntry,
  filters: CompiledSearchFilters,
): boolean {
  if (!filters.authSet.has(entry.entityKey)) return false;
  if (filters.spaceSet && !filters.spaceSet.has(entry.spaceId)) return false;
  if (filters.projectId && entry.projectId !== filters.projectId) return false;
  if (filters.entityType && entry.entityType !== filters.entityType) return false;
  if (filters.kind && entry.kind !== filters.kind) return false;
  if (filters.trustSet && !filters.trustSet.has(entry.trustTier)) return false;
  if (filters.tag && !entry.tags.includes(filters.tag)) return false;
  return true;
}

export function toVectorChunkHit(entry: StoredVectorEntry, score: number): VectorChunkHit {
  return {
    chunkId: entry.id,
    entityType: entry.entityType,
    entityId: entry.entityId,
    scopeRootType: entry.scopeRootType,
    scopeRootId: entry.scopeRootId,
    spaceId: entry.spaceId,
    projectId: entry.projectId,
    kind: entry.kind,
    trustTier: entry.trustTier,
    nodeId: entry.nodeId,
    tags: entry.tags,
    updatedAt: entry.updatedAt,
    score,
  };
}

export function compareScoredEntries(
  a: { readonly entry: StoredVectorEntry; readonly score: number },
  b: { readonly entry: StoredVectorEntry; readonly score: number },
): number {
  if (b.score !== a.score) return b.score - a.score;
  if (a.entry.id < b.entry.id) return -1;
  if (a.entry.id > b.entry.id) return 1;
  return 0;
}
