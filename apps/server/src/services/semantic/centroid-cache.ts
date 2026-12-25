import type {
  DocumentId,
  DocumentSummary,
  RelatedDocumentHit,
  WorkspaceId,
} from "@inkade/core";
import { BoundedLruCache } from "../../lib/bounded-cache.ts";
import type { CachedDocCentroid } from "./types.ts";

const DEFAULT_MAX_CENTROID_CACHE_ENTRIES = 16_384;
const DEFAULT_MAX_CENTROID_CACHE_BYTES = 16 * 1024 * 1024;
const CENTROID_ENTRY_OVERHEAD_BYTES = 128;
const DEFAULT_RELATED_LIMIT = 10;
const MAX_RELATED_LIMIT = 50;

export interface CachedTypedDocCentroid {
  readonly updatedAt: string;
  readonly vector: Float32Array | null;
}

export interface ScoredRelatedDocument {
  readonly docId: DocumentId;
  readonly similarity: number;
}

export interface TypedCentroidAccumulator {
  readonly sum: Float64Array;
  count: number;
}

interface StoredDocCentroid {
  readonly workspaceId: WorkspaceId;
  readonly docId: DocumentId;
  readonly updatedAt: string;
  readonly vector: Float32Array | null;
}

export interface CentroidLruCacheOptions {
  readonly maxEntries?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
}

function buildCentroidCacheKey(
  workspaceId: WorkspaceId,
  modelKey: string,
  docId: DocumentId,
): string {
  return `${workspaceId}\0${modelKey}\0${docId}`;
}

function buildDocIndexKey(workspaceId: WorkspaceId, docId: DocumentId): string {
  return `${workspaceId}\0${docId}`;
}

function measureCentroidEntryBytes(entry: StoredDocCentroid): number {
  return CENTROID_ENTRY_OVERHEAD_BYTES + (entry.vector ? entry.vector.byteLength : 0);
}

/**
 * Shared byte-weighted LRU cache for document centroids stored as compact `Float32Array` buffers.
 * Keeps the public `CachedDocCentroid` contract unchanged while capping total memory across all
 * workspaces and models under one global byte budget.
 */
export class CentroidLruCache {
  private readonly entries: BoundedLruCache<string, StoredDocCentroid>;
  /** Secondary index (`workspaceId\0docId -> Set<cacheKey>`) keeps `evictDocument` O(models_for_doc). */
  private readonly docKeys = new Map<string, Set<string>>();

  constructor(options?: CentroidLruCacheOptions) {
    this.entries = new BoundedLruCache<string, StoredDocCentroid>({
      maxEntries: options?.maxEntries ?? DEFAULT_MAX_CENTROID_CACHE_ENTRIES,
      maxTotalWeight: options?.maxTotalBytes ?? DEFAULT_MAX_CENTROID_CACHE_BYTES,
      measureWeight: (entry) => measureCentroidEntryBytes(entry),
      onEvict: (key, entry) => {
        this.untrackDocKey(entry.workspaceId, entry.docId, key);
      },
    });
  }

  private trackDocKey(workspaceId: WorkspaceId, docId: DocumentId, cacheKey: string): void {
    const idxKey = buildDocIndexKey(workspaceId, docId);
    const existing = this.docKeys.get(idxKey);
    if (existing) {
      existing.add(cacheKey);
      return;
    }
    this.docKeys.set(idxKey, new Set([cacheKey]));
  }

  private untrackDocKey(workspaceId: WorkspaceId, docId: DocumentId, cacheKey: string): void {
    const idxKey = buildDocIndexKey(workspaceId, docId);
    const existing = this.docKeys.get(idxKey);
    if (!existing) return;
    existing.delete(cacheKey);
    if (existing.size === 0) {
      this.docKeys.delete(idxKey);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get totalBytes(): number {
    return this.entries.totalWeight;
  }

  private readTypedEntry(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
    touchLru: boolean,
  ): CachedTypedDocCentroid | undefined {
    const stored = this.entries.get(buildCentroidCacheKey(workspaceId, modelKey, docId), {
      touchLru,
    });
    if (!stored) return undefined;
    return {
      updatedAt: stored.updatedAt,
      vector: stored.vector,
    };
  }

  /**
   * Returns the internal `Float32Array | null` centroid without copying and refreshes LRU recency.
   * Callers must treat the returned buffer as read-only.
   */
  getTypedVector(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
  ): CachedTypedDocCentroid | undefined {
    return this.readTypedEntry(workspaceId, modelKey, docId, true);
  }

  /**
   * Returns the internal `Float32Array | null` centroid without copying or mutating LRU order.
   * Callers must treat the returned buffer as read-only.
   */
  peekTypedVector(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
  ): CachedTypedDocCentroid | undefined {
    return this.readTypedEntry(workspaceId, modelKey, docId, false);
  }

  /**
   * Stores a caller-owned `Float32Array | null` centroid without copying under the shared byte budget.
   */
  updateTypedVector(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
    entry: CachedTypedDocCentroid,
  ): void {
    const stored: StoredDocCentroid = {
      workspaceId,
      docId,
      updatedAt: entry.updatedAt,
      vector: entry.vector,
    };
    const cacheKey = buildCentroidCacheKey(workspaceId, modelKey, docId);
    this.entries.set(cacheKey, stored);
    if (this.entries.get(cacheKey, { touchLru: false }) !== undefined) {
      this.trackDocKey(workspaceId, docId, cacheKey);
    } else {
      this.untrackDocKey(workspaceId, docId, cacheKey);
    }
  }

  /**
   * Monotonically stores a centroid without overwriting a newer `updatedAt` generation or
   * downgrading a non-null vector of the same generation to `null`.
   */
  updateTypedVectorIfFresh(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
    entry: CachedTypedDocCentroid,
  ): boolean {
    const cacheKey = buildCentroidCacheKey(workspaceId, modelKey, docId);
    const existing = this.entries.get(cacheKey, { touchLru: false });
    if (existing !== undefined) {
      if (existing.updatedAt > entry.updatedAt) {
        return false;
      }
      if (
        existing.updatedAt === entry.updatedAt &&
        existing.vector !== null &&
        entry.vector === null
      ) {
        return false;
      }
    }
    this.updateTypedVector(workspaceId, modelKey, docId, entry);
    return true;
  }

  getEntry(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
  ): CachedDocCentroid | undefined {
    const stored = this.entries.get(buildCentroidCacheKey(workspaceId, modelKey, docId));
    if (!stored) return undefined;
    return {
      updatedAt: stored.updatedAt,
      vector: stored.vector ? Array.from(stored.vector) : null,
    };
  }

  updateEntry(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
    entry: CachedDocCentroid,
  ): void {
    this.updateTypedVector(workspaceId, modelKey, docId, {
      updatedAt: entry.updatedAt,
      vector: entry.vector ? Float32Array.from(entry.vector) : null,
    });
  }

  evictDocument(workspaceId: WorkspaceId, docId: DocumentId): void {
    const idxKey = buildDocIndexKey(workspaceId, docId);
    const keys = this.docKeys.get(idxKey);
    if (!keys) return;
    this.docKeys.delete(idxKey);
    for (const cacheKey of keys) {
      this.entries.delete(cacheKey);
    }
  }

  clear(): void {
    this.entries.clear();
    this.docKeys.clear();
  }
}

function normalizeRelatedLimit(limit: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_RELATED_LIMIT;
  return Math.max(1, Math.min(Math.floor(limit), MAX_RELATED_LIMIT));
}

function compareScoredDocumentsValues(
  aDocId: DocumentId,
  aSimilarity: number,
  b: ScoredRelatedDocument,
): number {
  if (b.similarity !== aSimilarity) {
    return b.similarity - aSimilarity;
  }
  if (aDocId < b.docId) return -1;
  if (aDocId > b.docId) return 1;
  return 0;
}

function compareScoredDocuments(a: ScoredRelatedDocument, b: ScoredRelatedDocument): number {
  return compareScoredDocumentsValues(a.docId, a.similarity, b);
}

/** Returns the Euclidean L2 norm of `vec`, or `0` for empty, zero-norm, or non-finite vectors. */
export function computeFloat32VectorNorm(vec: Float32Array): number {
  if (vec.length === 0) return 0;
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = vec[i];
    if (v === undefined || !Number.isFinite(v)) return 0;
    normSq += v * v;
  }
  if (!Number.isFinite(normSq) || normSq <= 0) return 0;
  const norm = Math.sqrt(normSq);
  return Number.isFinite(norm) && norm > 0 ? norm : 0;
}

/**
 * Pure `Float32Array` cosine similarity in `[-1, 1]`.
 * Returns `0` for empty, dimension-mismatched, zero-norm, or non-finite inputs.
 */
export function computeFloat32CosineSimilarity(
  a: Float32Array,
  b: Float32Array,
  precomputedNormA?: number,
): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  const normA = precomputedNormA ?? computeFloat32VectorNorm(a);
  if (!Number.isFinite(normA) || normA <= 0) return 0;
  let dot = 0;
  let normBSq = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (va === undefined || vb === undefined || !Number.isFinite(va) || !Number.isFinite(vb)) {
      return 0;
    }
    dot += va * vb;
    normBSq += vb * vb;
  }
  if (!Number.isFinite(dot) || !Number.isFinite(normBSq) || normBSq <= 0) return 0;
  const normB = Math.sqrt(normBSq);
  if (!Number.isFinite(normB) || normB <= 0) return 0;
  const sim = dot / (normA * normB);
  if (!Number.isFinite(sim)) return 0;
  if (sim > 1) return 1;
  if (sim < -1) return -1;
  return sim;
}

/** Accumulates one finite chunk vector into a per-document `Float64Array` sum. */
export function accumulateChunkVector(
  accumulators: Map<DocumentId, TypedCentroidAccumulator>,
  docId: DocumentId,
  vector: Float32Array,
): void {
  if (vector.length === 0) return;
  for (let i = 0; i < vector.length; i += 1) {
    const v = vector[i];
    if (v === undefined || !Number.isFinite(v)) return;
  }
  let acc = accumulators.get(docId);
  if (!acc) {
    acc = { sum: new Float64Array(vector.length), count: 0 };
    accumulators.set(docId, acc);
  }
  if (acc.sum.length !== vector.length) return;
  for (let i = 0; i < vector.length; i += 1) {
    const prev = acc.sum[i];
    const v = vector[i];
    if (prev === undefined || v === undefined) return;
    acc.sum[i] = prev + v;
  }
  acc.count += 1;
}

/** Materializes a finite, non-zero-norm `Float32Array` centroid, or `null` if none is valid. */
export function finalizeTypedCentroid(
  acc: TypedCentroidAccumulator | undefined,
): Float32Array | null {
  if (!acc || acc.count <= 0 || acc.sum.length === 0) return null;
  const avg = new Float32Array(acc.sum.length);
  for (let i = 0; i < acc.sum.length; i += 1) {
    const sumVal = acc.sum[i];
    if (sumVal === undefined) return null;
    const mean = sumVal / acc.count;
    if (!Number.isFinite(mean)) return null;
    avg[i] = mean;
  }
  return computeFloat32VectorNorm(avg) > 0 ? avg : null;
}

/**
 * Bounded `O(k)` Top-K selector with deterministic `(similarity DESC, docId ASC)` ordering.
 * Prunes to `k` whenever the buffer reaches `2 * k` and skips non-qualifying items without allocating.
 */
export class RelatedTopKCollector {
  private readonly k: number;
  private readonly pruneThreshold: number;
  private readonly items: ScoredRelatedDocument[] = [];
  private cutoff: ScoredRelatedDocument | null = null;

  constructor(limit: number) {
    this.k = normalizeRelatedLimit(limit);
    this.pruneThreshold = this.k * 2;
  }

  offer(docId: DocumentId, similarity: number): void {
    if (!Number.isFinite(similarity) || similarity <= 0) return;
    if (this.cutoff !== null && compareScoredDocumentsValues(docId, similarity, this.cutoff) >= 0) {
      return;
    }
    this.items.push({ docId, similarity });
    if (this.items.length >= this.pruneThreshold) {
      this.items.sort(compareScoredDocuments);
      this.items.length = this.k;
      this.cutoff = this.items[this.k - 1] ?? null;
    }
  }

  toSortedArray(): readonly ScoredRelatedDocument[] {
    this.items.sort(compareScoredDocuments);
    if (this.items.length > this.k) {
      this.items.length = this.k;
      this.cutoff = this.items[this.k - 1] ?? null;
    }
    return this.items.slice();
  }
}

export function rankRelatedDocumentCentroids(params: {
  readonly cache: CentroidLruCache;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly centroids: ReadonlyMap<DocumentId, readonly number[]>;
  readonly sourceDoc: { readonly id: DocumentId; readonly updatedAt: string };
  readonly limit: number;
}): {
  readonly sourceCentroid: readonly number[] | null;
  readonly scoredDocIds: readonly ScoredRelatedDocument[];
} {
  const { cache, workspaceId, modelKey, centroids, sourceDoc, limit } = params;
  const cachedSource = cache.getTypedVector(workspaceId, modelKey, sourceDoc.id);
  const fallbackSource = centroids.get(sourceDoc.id);
  let sourceVector: Float32Array | null = null;
  if (cachedSource?.updatedAt === sourceDoc.updatedAt && cachedSource.vector !== null) {
    sourceVector = cachedSource.vector;
  } else if (fallbackSource && fallbackSource.length > 0) {
    sourceVector = Float32Array.from(fallbackSource);
  }

  if (!sourceVector || sourceVector.length === 0) {
    return { sourceCentroid: null, scoredDocIds: [] };
  }
  const sourceNorm = computeFloat32VectorNorm(sourceVector);
  if (sourceNorm <= 0) {
    return { sourceCentroid: null, scoredDocIds: [] };
  }

  const topK = new RelatedTopKCollector(limit);
  for (const [docId, centroid] of centroids) {
    if (docId === sourceDoc.id || centroid.length !== sourceVector.length) continue;
    const candidateVector = Float32Array.from(centroid);
    const similarity = computeFloat32CosineSimilarity(sourceVector, candidateVector, sourceNorm);
    topK.offer(docId, similarity);
  }

  return {
    sourceCentroid: Array.from(sourceVector),
    scoredDocIds: topK.toSortedArray(),
  };
}

export function buildRelatedDocumentHits(
  scored: readonly ScoredRelatedDocument[],
  docsById: ReadonlyMap<DocumentId, DocumentSummary>,
): readonly RelatedDocumentHit[] {
  const hits: RelatedDocumentHit[] = [];
  for (const item of scored) {
    const doc = docsById.get(item.docId);
    if (!doc || doc.trashedAt !== null) continue;
    hits.push({
      documentId: doc.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      title: doc.title,
      excerpt: doc.excerpt,
      tags: doc.tags,
      similarity: item.similarity,
      updatedAt: doc.updatedAt,
    });
  }
  return hits;
}
