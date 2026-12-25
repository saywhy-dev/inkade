import { describe, expect, test } from "bun:test";
import { asDocumentId, asWorkspaceId, type DocumentSummary } from "@inkade/core";
import {
  accumulateChunkVector,
  buildRelatedDocumentHits,
  CentroidLruCache,
  computeFloat32CosineSimilarity,
  computeFloat32VectorNorm,
  finalizeTypedCentroid,
  rankRelatedDocumentCentroids,
  RelatedTopKCollector,
} from "./centroid-cache.ts";

const WS_A = asWorkspaceId("ws_centroid_a");
const WS_B = asWorkspaceId("ws_centroid_b");
const DOC_1 = asDocumentId("doc_centroid_1");
const DOC_2 = asDocumentId("doc_centroid_2");
const DOC_3 = asDocumentId("doc_centroid_3");
const MODEL_A = "local:v1";
const MODEL_B = "openai:text-embedding-3-small";

describe("CentroidLruCache Float32Array shared byte budget", () => {
  test("stores centroids as Float32Array bytes and enforces one global budget across workspaces and models", () => {
    const dim = 128; // 128 * 4 = 512 bytes payload + 128 bytes overhead = 640 bytes/entry
    const entryBytes = 128 + dim * 4;
    const cache = new CentroidLruCache({ maxEntries: 100, maxTotalBytes: entryBytes * 2 });
    const vec = Array.from({ length: dim }, (_, i) => (i === 0 ? 1 : 0));

    cache.updateEntry(WS_A, MODEL_A, DOC_1, { updatedAt: "t1", vector: vec });
    cache.updateEntry(WS_B, MODEL_B, DOC_2, { updatedAt: "t1", vector: vec });
    expect(cache.size).toBe(2);
    expect(cache.totalBytes).toBe(entryBytes * 2);

    // Touch DOC_1 so DOC_2 becomes LRU across workspaces/models.
    expect(cache.getEntry(WS_A, MODEL_A, DOC_1)?.vector?.[0]).toBeCloseTo(1, 6);

    // Inserting DOC_3 evicts DOC_2 (WS_B/MODEL_B) under the single global byte budget.
    cache.updateEntry(WS_A, MODEL_B, DOC_3, { updatedAt: "t1", vector: vec });
    expect(cache.size).toBe(2);
    expect(cache.totalBytes).toBe(entryBytes * 2);
    expect(cache.getEntry(WS_B, MODEL_B, DOC_2)).toBeUndefined();
    expect(cache.getEntry(WS_A, MODEL_A, DOC_1)).toBeDefined();
    expect(cache.getEntry(WS_A, MODEL_B, DOC_3)).toBeDefined();

    // evictDocument removes DOC_1 across models in WS_A without touching DOC_3.
    cache.evictDocument(WS_A, DOC_1);
    expect(cache.size).toBe(1);
    expect(cache.totalBytes).toBe(entryBytes);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.totalBytes).toBe(0);
  });

  test("rankRelatedDocumentCentroids and buildRelatedDocumentHits preserve similarity ranking with Float32Array cache", () => {
    const cache = new CentroidLruCache();
    cache.updateEntry(WS_A, MODEL_A, DOC_1, {
      updatedAt: "2026-01-01T00:00:00.000Z",
      vector: [1, 0, 0],
    });

    const centroids = new Map([
      [DOC_2, [0.9, 0.1, 0]],
      [DOC_3, [0.2, 0.9, 0]],
    ]);
    const ranked = rankRelatedDocumentCentroids({
      cache,
      workspaceId: WS_A,
      modelKey: MODEL_A,
      centroids,
      sourceDoc: { id: DOC_1, updatedAt: "2026-01-01T00:00:00.000Z" },
      limit: 5,
    });
    expect(ranked.sourceCentroid).toEqual([1, 0, 0]);
    expect(ranked.scoredDocIds.map((item) => item.docId)).toEqual([DOC_2, DOC_3]);
    expect(ranked.scoredDocIds[0]!.similarity).toBeGreaterThan(ranked.scoredDocIds[1]!.similarity);

    // Stale updatedAt falls back to freshly provided centroids map.
    const staleRanked = rankRelatedDocumentCentroids({
      cache,
      workspaceId: WS_A,
      modelKey: MODEL_A,
      centroids: new Map([
        [DOC_1, [0, 1, 0]],
        [DOC_2, [1, 0, 0]],
        [DOC_3, [0, 1, 0]],
      ]),
      sourceDoc: { id: DOC_1, updatedAt: "2026-01-02T00:00:00.000Z" },
      limit: 5,
    });
    expect(staleRanked.scoredDocIds.map((item) => item.docId)).toEqual([DOC_3]);

    const docSummary = (id: typeof DOC_2, title: string): DocumentSummary => ({
      id,
      workspaceId: WS_A,
      spaceId: "spc_1" as DocumentSummary["spaceId"],
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      kind: "article",
      title,
      icon: null,
      docStatus: null,
      slug: title.toLowerCase(),
      dailyDate: null,
      excerpt: "excerpt",
      tags: [],
      sourceUrl: null,
      sourceMeta: null,
      properties: {},
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      trashGeneration: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const hits = buildRelatedDocumentHits(
      ranked.scoredDocIds,
      new Map([
        [DOC_2, docSummary(DOC_2, "Closest")],
        [DOC_3, docSummary(DOC_3, "Further")],
      ]),
    );
    expect(hits.map((h) => h.documentId)).toEqual([DOC_2, DOC_3]);
  });

  test("zero-copy typed vector API preserves Float32Array identity, LRU peek semantics, cached nulls, and oversized rejection cleanup", () => {
    const dim = 4;
    const entryBytes = 128 + dim * 4;
    const cache = new CentroidLruCache({ maxEntries: 2, maxTotalBytes: entryBytes * 2 });
    const vec1 = new Float32Array([1, 0, 0, 0]);
    const vec2 = new Float32Array([0, 1, 0, 0]);
    const vec3 = new Float32Array([0, 0, 1, 0]);

    cache.updateTypedVector(WS_A, MODEL_A, DOC_1, { updatedAt: "t1", vector: vec1 });
    cache.updateTypedVector(WS_A, MODEL_A, DOC_2, { updatedAt: "t1", vector: vec2 });

    // peekTypedVector returns the exact buffer reference without refreshing LRU order.
    const peeked1 = cache.peekTypedVector(WS_A, MODEL_A, DOC_1);
    expect(peeked1?.updatedAt).toBe("t1");
    expect(peeked1?.vector).toBe(vec1);

    // Inserting DOC_3 evicts DOC_1 (still LRU because peek did not touch recency).
    cache.updateTypedVector(WS_A, MODEL_A, DOC_3, { updatedAt: "t1", vector: vec3 });
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_1)).toBeUndefined();
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_2)?.vector).toBe(vec2);

    // getTypedVector refreshes DOC_2 recency so DOC_3 becomes LRU.
    expect(cache.getTypedVector(WS_A, MODEL_A, DOC_2)?.vector).toBe(vec2);
    cache.updateTypedVector(WS_A, MODEL_A, DOC_1, { updatedAt: "t2", vector: null });
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_3)).toBeUndefined();
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_1)).toEqual({ updatedAt: "t2", vector: null });
    expect(cache.getEntry(WS_A, MODEL_A, DOC_1)).toEqual({ updatedAt: "t2", vector: null });

    // Oversized update removes prior entry and untracks its doc key without evicting healthy entries.
    const huge = new Float32Array(dim * 11); // 128 + 176 = 304 > maxTotalBytes (288)
    cache.updateTypedVector(WS_A, MODEL_A, DOC_2, { updatedAt: "t3", vector: huge });
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_2)).toBeUndefined();
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_1)).toEqual({ updatedAt: "t2", vector: null });
    expect(cache.size).toBe(1);
  });

  test("computeFloat32VectorNorm and computeFloat32CosineSimilarity guard empty, zero, non-finite, and mismatched vectors", () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([0, 1, 0]);
    const neg = new Float32Array([-1, 0, 0]);
    const zero = new Float32Array([0, 0, 0]);
    const nanVec = new Float32Array([Number.NaN, 1, 0]);
    const infVec = new Float32Array([Number.POSITIVE_INFINITY, 0, 0]);
    const short = new Float32Array([1, 0]);

    expect(computeFloat32VectorNorm(new Float32Array(0))).toBe(0);
    expect(computeFloat32VectorNorm(zero)).toBe(0);
    expect(computeFloat32VectorNorm(nanVec)).toBe(0);
    expect(computeFloat32VectorNorm(infVec)).toBe(0);
    expect(computeFloat32VectorNorm(new Float32Array([3, 4, 0]))).toBeCloseTo(5, 6);

    const normA = computeFloat32VectorNorm(a);
    expect(computeFloat32CosineSimilarity(a, a, normA)).toBeCloseTo(1, 6);
    expect(computeFloat32CosineSimilarity(a, b, normA)).toBe(0);
    expect(computeFloat32CosineSimilarity(a, neg, normA)).toBeCloseTo(-1, 6);
    expect(computeFloat32CosineSimilarity(a, zero, normA)).toBe(0);
    expect(computeFloat32CosineSimilarity(a, nanVec, normA)).toBe(0);
    expect(computeFloat32CosineSimilarity(a, infVec, normA)).toBe(0);
    expect(computeFloat32CosineSimilarity(a, short, normA)).toBe(0);
    expect(computeFloat32CosineSimilarity(zero, a)).toBe(0);
    expect(computeFloat32CosineSimilarity(nanVec, a)).toBe(0);
  });

  test("accumulateChunkVector and finalizeTypedCentroid ignore corrupt/mismatched chunks and zero centroids", () => {
    const acc = new Map<typeof DOC_1, { readonly sum: Float64Array; count: number }>();
    accumulateChunkVector(acc, DOC_1, new Float32Array([1, 0]));
    accumulateChunkVector(acc, DOC_1, new Float32Array([Number.NaN, 1]));
    accumulateChunkVector(acc, DOC_1, new Float32Array([Number.POSITIVE_INFINITY, 0]));
    accumulateChunkVector(acc, DOC_1, new Float32Array([1, 0, 0]));
    accumulateChunkVector(acc, DOC_1, new Float32Array([0, 1]));
    const centroid = finalizeTypedCentroid(acc.get(DOC_1));
    expect(centroid).not.toBeNull();
    expect(centroid![0]).toBeCloseTo(0.5, 6);
    expect(centroid![1]).toBeCloseTo(0.5, 6);

    accumulateChunkVector(acc, DOC_2, new Float32Array([1, 0]));
    accumulateChunkVector(acc, DOC_2, new Float32Array([-1, 0]));
    expect(finalizeTypedCentroid(acc.get(DOC_2))).toBeNull();
    expect(finalizeTypedCentroid(undefined)).toBeNull();
  });

  test("RelatedTopKCollector and rankRelatedDocumentCentroids scan past 1,500 candidates with deterministic (similarity DESC, docId ASC)", () => {
    const collector = new RelatedTopKCollector(3);
    for (let i = 0; i < 2_200; i += 1) {
      const id = asDocumentId(`doc_k_${String(i).padStart(4, "0")}`);
      const sim = i === 1_800 ? 0.99 : i === 1_900 || i === 1_700 ? 0.9 : 0.1 + (i % 50) * 0.01;
      collector.offer(id, sim);
    }
    collector.offer(asDocumentId("doc_zero"), 0);
    collector.offer(asDocumentId("doc_neg"), -0.5);
    collector.offer(asDocumentId("doc_nan"), Number.NaN);
    collector.offer(asDocumentId("doc_inf"), Number.POSITIVE_INFINITY);

    expect(collector.toSortedArray().map((item) => item.docId)).toEqual([
      asDocumentId("doc_k_1800"),
      asDocumentId("doc_k_1700"),
      asDocumentId("doc_k_1900"),
    ]);

    const cache = new CentroidLruCache();
    const centroids = new Map<typeof DOC_1, readonly number[]>();
    centroids.set(DOC_1, [1, 0, 0]);
    for (let i = 0; i < 2_200; i += 1) {
      const id = asDocumentId(`doc_r_${String(i).padStart(4, "0")}`);
      centroids.set(id, i === 1_800 ? [0.999, 0.04, 0] : [0.2, 0.95, 0]);
    }
    const ranked = rankRelatedDocumentCentroids({
      cache,
      workspaceId: WS_A,
      modelKey: MODEL_A,
      centroids,
      sourceDoc: { id: DOC_1, updatedAt: "2026-01-01T00:00:00.000Z" },
      limit: 5,
    });
    expect(ranked.scoredDocIds[0]?.docId).toBe(asDocumentId("doc_r_1800"));
    expect(ranked.scoredDocIds.map((item) => item.docId)).toEqual([
      asDocumentId("doc_r_1800"),
      asDocumentId("doc_r_0000"),
      asDocumentId("doc_r_0001"),
      asDocumentId("doc_r_0002"),
      asDocumentId("doc_r_0003"),
    ]);
  });

  test("updateTypedVectorIfFresh rejects stale updatedAt overwrites and same-generation non-null to null downgrades", () => {
    const cache = new CentroidLruCache();
    const v1 = new Float32Array([1, 0, 0, 0]);
    const v2 = new Float32Array([0, 1, 0, 0]);

    expect(
      cache.updateTypedVectorIfFresh(WS_A, MODEL_A, DOC_1, {
        updatedAt: "2026-01-02T00:00:00.000Z",
        vector: v2,
      }),
    ).toBe(true);
    // Older updatedAt rejected.
    expect(
      cache.updateTypedVectorIfFresh(WS_A, MODEL_A, DOC_1, {
        updatedAt: "2026-01-01T00:00:00.000Z",
        vector: v1,
      }),
    ).toBe(false);
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_1)?.updatedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_1)?.vector).toBe(v2);

    // Same-generation downgrade to null rejected.
    expect(
      cache.updateTypedVectorIfFresh(WS_A, MODEL_A, DOC_1, {
        updatedAt: "2026-01-02T00:00:00.000Z",
        vector: null,
      }),
    ).toBe(false);
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_1)?.vector).toBe(v2);

    // Same-generation upgrade from null to non-null allowed.
    expect(
      cache.updateTypedVectorIfFresh(WS_A, MODEL_A, DOC_2, {
        updatedAt: "2026-01-01T00:00:00.000Z",
        vector: null,
      }),
    ).toBe(true);
    expect(
      cache.updateTypedVectorIfFresh(WS_A, MODEL_A, DOC_2, {
        updatedAt: "2026-01-01T00:00:00.000Z",
        vector: v1,
      }),
    ).toBe(true);
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_2)?.vector).toBe(v1);

    // Newer updatedAt allowed.
    expect(
      cache.updateTypedVectorIfFresh(WS_A, MODEL_A, DOC_1, {
        updatedAt: "2026-01-03T00:00:00.000Z",
        vector: v1,
      }),
    ).toBe(true);
    expect(cache.peekTypedVector(WS_A, MODEL_A, DOC_1)?.vector).toBe(v1);
  });
});
