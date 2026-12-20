import type {
  DocumentId,
  DocumentRecord,
  RelatedDocumentHit,
  WorkspaceId,
} from "@inkade/core";
import type { EntityChunkVectorRow } from "@inkade/db";
import { BoundedLruCache } from "../../lib/bounded-cache.ts";
import { averageVectors, cosineSimilarity } from "../../lib/rag.ts";
import type { CachedDocCentroid } from "./types.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core";

const MAX_CENTROID_BUCKETS = 32;
const MAX_CENTROID_DOCS_PER_BUCKET = 5000;
const MAX_RELATED_CANDIDATES = 1500;

export class CentroidLruCache {
  private readonly buckets = new BoundedLruCache<
    string,
    BoundedLruCache<DocumentId, CachedDocCentroid>
  >({
    maxEntries: MAX_CENTROID_BUCKETS,
  });

  getOrCreateBucket(
    workspaceId: WorkspaceId,
    modelKey: string,
  ): BoundedLruCache<DocumentId, CachedDocCentroid> {
    const bucketKey = `${workspaceId}:${modelKey}`;
    const existing = this.buckets.get(bucketKey);
    if (existing) {
      return existing;
    }
    const created = new BoundedLruCache<DocumentId, CachedDocCentroid>({
      maxEntries: MAX_CENTROID_DOCS_PER_BUCKET,
    });
    this.buckets.set(bucketKey, created);
    return created;
  }

  updateEntry(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
    entry: CachedDocCentroid,
  ): void {
    this.getOrCreateBucket(workspaceId, modelKey).set(docId, entry);
  }

  evictDocument(workspaceId: WorkspaceId, docId: DocumentId): void {
    const prefix = `${workspaceId}:`;
    for (const [bucketKey, bucket] of this.buckets.entries()) {
      if (bucketKey.startsWith(prefix)) {
        bucket.delete(docId);
      }
    }
  }

  clear(): void {
    this.buckets.clear();
  }
}

export function rankRelatedDocumentVectors(params: {
  readonly cache: CentroidLruCache;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly vectorRows: readonly EntityChunkVectorRow[];
  readonly sourceDoc: { readonly id: DocumentId; readonly updatedAt: string };
  readonly limit: number;
}): {
  readonly sourceCentroid: readonly number[] | null;
  readonly scoredDocIds: readonly { readonly docId: DocumentId; readonly similarity: number }[];
} {
  const { cache, workspaceId, modelKey, vectorRows, sourceDoc, limit } = params;
  const bucket = cache.getOrCreateBucket(workspaceId, modelKey);

  const grouped = new Map<DocumentId, Array<readonly number[]>>();
  for (const row of vectorRows) {
    if (row.entityType !== CORE_ENTITY_TYPES.byKey.Document || row.vector.length === 0) continue;
    const docId = row.entityId as DocumentId;
    const list = grouped.get(docId);
    if (list) list.push(row.vector);
    else grouped.set(docId, [row.vector]);
  }

  const centroids = new Map<DocumentId, readonly number[]>();
  for (const [docId, vecs] of grouped) {
    const centroid = averageVectors(vecs);
    if (centroid.length > 0) {
      centroids.set(docId, centroid);
    }
  }

  const cachedSource = bucket.get(sourceDoc.id);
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
  docsById: ReadonlyMap<DocumentId, DocumentRecord>,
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
