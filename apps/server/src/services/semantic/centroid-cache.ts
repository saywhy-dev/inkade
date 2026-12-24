import type {
  DocumentId,
  DocumentSummary,
  RelatedDocumentHit,
  WorkspaceId,
} from "@inkade/core";
import { BoundedLruCache } from "../../lib/bounded-cache.ts";
import { cosineSimilarity } from "../../lib/rag.ts";
import type { CachedDocCentroid } from "./types.ts";

const DEFAULT_MAX_CENTROID_CACHE_ENTRIES = 16_384;
const DEFAULT_MAX_CENTROID_CACHE_BYTES = 16 * 1024 * 1024;
const CENTROID_ENTRY_OVERHEAD_BYTES = 128;
const MAX_RELATED_CANDIDATES = 1500;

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
    const stored: StoredDocCentroid = {
      workspaceId,
      docId,
      updatedAt: entry.updatedAt,
      vector: entry.vector ? Float32Array.from(entry.vector) : null,
    };
    const cacheKey = buildCentroidCacheKey(workspaceId, modelKey, docId);
    this.entries.set(cacheKey, stored);
    if (this.entries.get(cacheKey, { touchLru: false }) !== undefined) {
      this.trackDocKey(workspaceId, docId, cacheKey);
    } else {
      this.untrackDocKey(workspaceId, docId, cacheKey);
    }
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

export function rankRelatedDocumentCentroids(params: {
  readonly cache: CentroidLruCache;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly centroids: ReadonlyMap<DocumentId, readonly number[]>;
  readonly sourceDoc: { readonly id: DocumentId; readonly updatedAt: string };
  readonly limit: number;
}): {
  readonly sourceCentroid: readonly number[] | null;
  readonly scoredDocIds: readonly { readonly docId: DocumentId; readonly similarity: number }[];
} {
  const { cache, workspaceId, modelKey, centroids, sourceDoc, limit } = params;
  const cachedSource = cache.getEntry(workspaceId, modelKey, sourceDoc.id);
  const sourceCentroid =
    (cachedSource?.updatedAt === sourceDoc.updatedAt ? cachedSource.vector : null) ??
    centroids.get(sourceDoc.id) ??
    null;

  if (!sourceCentroid || sourceCentroid.length === 0) {
    return { sourceCentroid: null, scoredDocIds: [] };
  }

  const scored: Array<{ readonly docId: DocumentId; readonly similarity: number }> = [];
  for (const [docId, centroid] of centroids) {
    if (docId === sourceDoc.id || centroid.length !== sourceCentroid.length) continue;
    if (scored.length >= MAX_RELATED_CANDIDATES) break;
    const similarity = cosineSimilarity(sourceCentroid, centroid);
    if (similarity > 0) {
      scored.push({ docId, similarity });
    }
  }

  scored.sort((a, b) => b.similarity - a.similarity);
  return {
    sourceCentroid,
    scoredDocIds: scored.slice(0, Math.max(1, Math.min(limit, 50))),
  };
}

export function buildRelatedDocumentHits(
  scored: readonly { readonly docId: DocumentId; readonly similarity: number }[],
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
