import { describe, expect, test } from "bun:test";
import { asDocumentId, asWorkspaceId, type DocumentSummary } from "@inkade/core";
import {
  buildRelatedDocumentHits,
  CentroidLruCache,
  rankRelatedDocumentCentroids,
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
});
