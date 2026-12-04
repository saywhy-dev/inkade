import type {
  DocumentId,
  DocumentSummary,
  RelatedDocumentHit,
  WorkspaceId,
} from "@inkade/core";
import type { RagIndexRepo } from "@inkade/db";
import { averageVectors, cosineSimilarity } from "../../lib/rag.ts";
import type { CachedDocCentroid } from "./types.ts";

export const MAX_CENTROID_BUCKETS = 32;
export const MAX_CENTROID_DOCS_PER_BUCKET = 5000;
export const MAX_RELATED_CANDIDATES = 1500;
const DOC_VECTOR_QUERY_BATCH_SIZE = 500;

export class CentroidLruCache {
  private readonly buckets = new Map<string, Map<DocumentId, CachedDocCentroid>>();

  getOrCreateBucket(
    workspaceId: WorkspaceId,
    modelKey: string,
  ): Map<DocumentId, CachedDocCentroid> {
    const bucketKey = `${workspaceId}:${modelKey}`;
    const existing = this.buckets.get(bucketKey);
    if (existing) {
      this.buckets.delete(bucketKey);
      this.buckets.set(bucketKey, existing);
      return existing;
    }
    if (this.buckets.size >= MAX_CENTROID_BUCKETS) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) {
        this.buckets.delete(oldestKey);
      }
    }
    const created = new Map<DocumentId, CachedDocCentroid>();
    this.buckets.set(bucketKey, created);
    return created;
  }

  updateEntry(
    workspaceId: WorkspaceId,
    modelKey: string,
    docId: DocumentId,
    entry: CachedDocCentroid,
  ): void {
    const bucket = this.getOrCreateBucket(workspaceId, modelKey);
    if (bucket.has(docId)) {
      bucket.delete(docId);
    } else if (bucket.size >= MAX_CENTROID_DOCS_PER_BUCKET) {
      const oldestDocId = bucket.keys().next().value;
      if (oldestDocId !== undefined) {
        bucket.delete(oldestDocId);
      }
    }
    bucket.set(docId, entry);
  }

  evictDocument(workspaceId: WorkspaceId, docId: DocumentId): void {
    const prefix = `${workspaceId}:`;
    for (const [bucketKey, bucket] of this.buckets.entries()) {
      if (bucketKey.startsWith(prefix)) {
        bucket.delete(docId);
      }
    }
  }
}

export async function hydrateDocCentroids(params: {
  readonly ragIndexRepo: RagIndexRepo;
  readonly cache: CentroidLruCache;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly candidateDocs: readonly DocumentSummary[];
  readonly sourceDoc: { readonly id: DocumentId; readonly updatedAt: string };
}): Promise<Map<DocumentId, CachedDocCentroid>> {
  const { ragIndexRepo, cache, workspaceId, modelKey, candidateDocs, sourceDoc } = params;
  const bucket = cache.getOrCreateBucket(workspaceId, modelKey);
  const docsToHydrate: Array<{ readonly id: DocumentId; readonly updatedAt: string }> = [];
  let sourceInWindow = false;

  for (const doc of candidateDocs) {
    if (doc.id === sourceDoc.id) sourceInWindow = true;
    const cached = bucket.get(doc.id);
    if (!cached || cached.updatedAt !== doc.updatedAt) {
      docsToHydrate.push({ id: doc.id, updatedAt: doc.updatedAt });
    }
  }
  if (!sourceInWindow) {
    const cachedSource = bucket.get(sourceDoc.id);
    if (!cachedSource || cachedSource.updatedAt !== sourceDoc.updatedAt) {
      docsToHydrate.push({ id: sourceDoc.id, updatedAt: sourceDoc.updatedAt });
    }
  }

  if (docsToHydrate.length === 0) {
    return bucket;
  }

  const vectorsByDocId = new Map<DocumentId, Array<readonly number[]>>();
  for (let i = 0; i < docsToHydrate.length; i += DOC_VECTOR_QUERY_BATCH_SIZE) {
    const batchIds = docsToHydrate.slice(i, i + DOC_VECTOR_QUERY_BATCH_SIZE).map((d) => d.id);
    const chunkVectors = await ragIndexRepo.listDocumentChunkVectors(workspaceId, {
      modelKey,
      docIds: batchIds,
    });
    for (const row of chunkVectors) {
      if (row.vector.length === 0) continue;
      const list = vectorsByDocId.get(row.docId);
      if (list) list.push(row.vector);
      else vectorsByDocId.set(row.docId, [row.vector]);
    }
  }

  for (const item of docsToHydrate) {
    const vecs = vectorsByDocId.get(item.id);
    const centroid = vecs && vecs.length > 0 ? averageVectors(vecs) : [];
    cache.updateEntry(workspaceId, modelKey, item.id, {
      updatedAt: item.updatedAt,
      vector: centroid.length > 0 ? centroid : null,
    });
  }

  return bucket;
}

export function rankRelatedDocuments(params: {
  readonly bucket: ReadonlyMap<DocumentId, CachedDocCentroid>;
  readonly candidateDocs: readonly DocumentSummary[];
  readonly sourceDocId: DocumentId;
  readonly sourceCentroid: readonly number[];
  readonly limit: number;
}): readonly RelatedDocumentHit[] {
  const { bucket, candidateDocs, sourceDocId, sourceCentroid, limit } = params;
  const candidates: RelatedDocumentHit[] = [];

  for (const doc of candidateDocs) {
    if (doc.id === sourceDocId) continue;
    const emb = bucket.get(doc.id)?.vector ?? null;
    if (!emb || emb.length !== sourceCentroid.length) {
      continue;
    }
    const similarity = cosineSimilarity(sourceCentroid, emb);
    if (similarity <= 0) continue;
    candidates.push({
      documentId: doc.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      title: doc.title,
      excerpt: doc.excerpt,
      tags: doc.tags,
      similarity,
      updatedAt: doc.updatedAt,
    });
  }

  candidates.sort((a, b) => b.similarity - a.similarity);
  return candidates.slice(0, Math.max(1, Math.min(limit, 50)));
}
