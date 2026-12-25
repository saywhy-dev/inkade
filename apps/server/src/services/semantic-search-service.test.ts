import { describe, expect, test } from "bun:test";
import {
  buildEmbeddingModelKey,
  type DocumentId,
  type EntityChunkId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import type { CentroidLruCache } from "./semantic/centroid-cache.ts";
import type { EmbeddingProvider } from "./semantic-search-service.ts";

registerAutoCleanup();

const TEST_PROVIDER = "openai" as const;
const TEST_MODEL = "mock-lane-2c-4d";
const TEST_MODEL_KEY = buildEmbeddingModelKey(TEST_PROVIDER, TEST_MODEL);

function makeStaticEmbedder(counter: { embedManyCalls: number }): EmbeddingProvider {
  return {
    providerName: TEST_PROVIDER,
    model: TEST_MODEL,
    embed(): Promise<readonly number[]> {
      return Promise.resolve([0, 0, 0, 1]);
    },
    embedMany(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
      counter.embedManyCalls += 1;
      return Promise.resolve(texts.map(() => [0, 0, 0, 1]));
    },
  };
}

async function resetSeededEmbeddings(
  app: Awaited<ReturnType<typeof createTestApp>>["instance"],
  embedCounter: { embedManyCalls: number },
): Promise<void> {
  await app.services.semanticSearch.drainPendingJobs();
  app.sqlite.query("DELETE FROM chunk_embeddings").run();
  getCentroidCache(app).clear();
  embedCounter.embedManyCalls = 0;
}

async function seedIndexedDoc(params: {
  readonly app: Awaited<ReturnType<typeof createTestApp>>["instance"];
  readonly spaceId: (typeof DEFAULT_SPACE_IDS)[keyof typeof DEFAULT_SPACE_IDS];
  readonly title: string;
  readonly vector: readonly number[];
  readonly updatedAt?: string | undefined;
}): Promise<{ readonly id: DocumentId; readonly chunkId: EntityChunkId; readonly updatedAt: string }> {
  const doc = await params.app.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
    spaceId: params.spaceId,
    kind: "article",
    title: params.title,
    contentMarkdown: params.title,
    tags: ["lane2c"],
  });
  if (params.updatedAt !== undefined) {
    await params.app.kernel.proseTree.restoreDocumentUpdatedAt(
      DEFAULT_WORKSPACE_ID,
      doc.id,
      params.updatedAt,
    );
  }
  const chunks = await params.app.kernel.searchRag.replaceEntityChunks(
    DEFAULT_WORKSPACE_ID,
    doc.spaceId,
    { entityType: "document", entityId: doc.id },
    [
      {
        entityType: "document",
        entityId: doc.id,
        scopeRootType: "document",
        scopeRootId: doc.id,
        trustTier: doc.trustTier,
        chunkIndex: 0,
        headingPath: null,
        nodeId: null,
        tokenCount: 1,
        snippet: params.title,
        contentText: params.title,
        contentHash: `hash-${doc.id}`,
      },
    ],
    { trashedAt: null },
  );
  const chunk = chunks[0]!;
  await params.app.kernel.searchRag.upsertChunkEmbeddings(DEFAULT_WORKSPACE_ID, [
    {
      chunkId: chunk.id,
      modelKey: TEST_MODEL_KEY,
      dimensions: params.vector.length,
      vector: params.vector,
    },
  ]);
  return { id: doc.id, chunkId: chunk.id, updatedAt: params.updatedAt ?? doc.updatedAt };
}

function getCentroidCache(
  app: Awaited<ReturnType<typeof createTestApp>>["instance"],
): CentroidLruCache {
  return Reflect.get(app.services.semanticSearch, "centroidCache") as CentroidLruCache;
}

describe("SemanticSearchService.getRelatedDocuments (Lane 2C)", () => {
  test("ranks doc #1800 out of 2,200 candidates as Top-1 without 1,500 truncation", async () => {
    const embedCounter = { embedManyCalls: 0 };
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-lane2c-2200-",
      embeddingProvider: makeStaticEmbedder(embedCounter),
    });
    await resetSeededEmbeddings(instance, embedCounter);
    const principal = makeOwnerPrincipal();
    const TOTAL_CANDIDATES = 2_200;
    const BEST_INDEX = 1_800;

    let sourceDocId!: DocumentId;
    let bestDocId!: DocumentId;
    await instance.kernel.tx.runInTx(async () => {
      const source = await seedIndexedDoc({
        app: instance,
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Source Anchor",
        vector: [1, 0, 0, 0],
      });
      sourceDocId = source.id;

      for (let i = 0; i < TOTAL_CANDIDATES; i += 1) {
        const isBest = i === BEST_INDEX;
        const vec = isBest
          ? [0.999, 0.04, 0, 0]
          : [0.1 + ((i % 20) * 0.01), 0.95, 0, 0];
        const seeded = await seedIndexedDoc({
          app: instance,
          spaceId: DEFAULT_SPACE_IDS.research,
          title: `Candidate ${i}`,
          vector: vec,
        });
        if (isBest) bestDocId = seeded.id;
      }
    });

    const related = await instance.services.semanticSearch.getRelatedDocuments(
      principal,
      sourceDocId,
      10,
    );
    expect(embedCounter.embedManyCalls).toBe(0);
    expect(related.length).toBe(10);
    expect(related[0]?.documentId).toBe(bestDocId);
    expect(related[0]?.similarity).toBeGreaterThan(0.99);
    expect(related.some((hit) => hit.documentId === sourceDocId)).toBe(false);
  }, 20_000);

  test("backfills CentroidLruCache on cold call, hits cache on warm call, refreshes on updatedAt change, and evicts on removeDocument", async () => {
    const embedCounter = { embedManyCalls: 0 };
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-lane2c-cache-",
      embeddingProvider: makeStaticEmbedder(embedCounter),
    });
    await resetSeededEmbeddings(instance, embedCounter);
    const principal = makeOwnerPrincipal();
    const cache = getCentroidCache(instance);

    const source = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Cache Source",
      vector: [1, 0, 0, 0],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const docClose = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Initially Closest",
      vector: [0.95, 0.1, 0, 0],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const docFlip = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Initially Weak",
      vector: [0.2, 0.98, 0, 0],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const docCorrupt = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Corrupt Blob",
      vector: [1, 0, 0, 0],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    // Corrupt vector_blob so decodeFloat32TypedVector yields an empty Float32Array.
    instance.sqlite
      .query("UPDATE chunk_embeddings SET vector_blob = X'0102' WHERE chunk_id = ?")
      .run(docCorrupt.chunkId);

    const queriedEntityBatches: string[][] = [];
    const origListVectors = instance.kernel.searchRag.listEntityChunkVectorsTyped.bind(
      instance.kernel.searchRag,
    );
    instance.kernel.searchRag.listEntityChunkVectorsTyped = (wsId, filter) => {
      if (filter.entityIds) {
        queriedEntityBatches.push([...filter.entityIds]);
      }
      return origListVectors(wsId, filter);
    };

    try {
      // Cold call populates valid entries and intentionally does NOT cache null for docCorrupt.
      const coldHits = await instance.services.semanticSearch.getRelatedDocuments(
        principal,
        source.id,
        10,
      );
      expect(embedCounter.embedManyCalls).toBe(0);
      expect(queriedEntityBatches.length).toBeGreaterThan(0);
      expect(coldHits.map((h) => h.documentId)).toEqual([docClose.id, docFlip.id]);
      expect(cache.size).toBe(3);
      expect(cache.peekTypedVector(DEFAULT_WORKSPACE_ID, TEST_MODEL_KEY, docCorrupt.id)).toBeUndefined();

      // Warm call hits CentroidLruCache for all valid docs and re-checks only uncached docCorrupt.
      queriedEntityBatches.length = 0;
      const warmHits = await instance.services.semanticSearch.getRelatedDocuments(
        principal,
        source.id,
        10,
      );
      expect(queriedEntityBatches).toEqual([[docCorrupt.id]]);
      expect(embedCounter.embedManyCalls).toBe(0);
      expect(warmHits.map((h) => h.documentId)).toEqual([docClose.id, docFlip.id]);

      // Out-of-band chunk repair without bumping updatedAt becomes visible immediately.
      await instance.kernel.searchRag.upsertChunkEmbeddings(DEFAULT_WORKSPACE_ID, [
        {
          chunkId: docCorrupt.chunkId,
          modelKey: TEST_MODEL_KEY,
          dimensions: 4,
          vector: [0.99, 0.05, 0, 0],
        },
      ]);
      const repairedHits = await instance.services.semanticSearch.getRelatedDocuments(
        principal,
        source.id,
        10,
      );
      expect(repairedHits[0]?.documentId).toBe(docCorrupt.id);
      expect(cache.size).toBe(4);

      // Updating docFlip's updatedAt and embedding refreshes only docFlip.
      await instance.kernel.proseTree.restoreDocumentUpdatedAt(
        DEFAULT_WORKSPACE_ID,
        docFlip.id,
        "2026-01-02T00:00:00.000Z",
      );
      await instance.kernel.searchRag.upsertChunkEmbeddings(DEFAULT_WORKSPACE_ID, [
        {
          chunkId: docFlip.chunkId,
          modelKey: TEST_MODEL_KEY,
          dimensions: 4,
          vector: [1, 0, 0, 0],
        },
      ]);
      queriedEntityBatches.length = 0;
      const refreshedHits = await instance.services.semanticSearch.getRelatedDocuments(
        principal,
        source.id,
        10,
      );
      expect(queriedEntityBatches).toEqual([[docFlip.id]]);
      expect(refreshedHits.map((h) => h.documentId)).toEqual([
        docFlip.id,
        docCorrupt.id,
        docClose.id,
      ]);
      expect(cache.peekTypedVector(DEFAULT_WORKSPACE_ID, TEST_MODEL_KEY, docFlip.id)?.updatedAt).toBe(
        "2026-01-02T00:00:00.000Z",
      );

      // removeDocument evicts docFlip from CentroidLruCache.
      await instance.services.semanticSearch.removeDocument(DEFAULT_WORKSPACE_ID, docFlip.id);
      expect(cache.peekTypedVector(DEFAULT_WORKSPACE_ID, TEST_MODEL_KEY, docFlip.id)).toBeUndefined();
    } finally {
      instance.kernel.searchRag.listEntityChunkVectorsTyped = origListVectors;
    }
  });

  test("filters zero-norm, non-finite, dimension-mismatched, trashed, and unauthorized docs with deterministic tie-breaking", async () => {
    const embedCounter = { embedManyCalls: 0 };
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-lane2c-guards-",
      embeddingProvider: makeStaticEmbedder(embedCounter),
    });
    await resetSeededEmbeddings(instance, embedCounter);
    const owner = makeOwnerPrincipal();
    const researchOnly = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
    });
    const emptyScope = makeScopedPrincipal({
      permission: "read",
      spaceIds: [],
      includeDescendants: false,
    });
    const cache = getCentroidCache(instance);

    const source = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Guard Source",
      vector: [1, 0, 0, 0],
    });
    const tieA = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Tie A",
      vector: [0.8, 0.2, 0, 0],
    });
    const tieB = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Tie B",
      vector: [0.8, 0.2, 0, 0],
    });
    const expectedTieOrder = [tieA.id, tieB.id].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const zeroDoc = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Zero Vector",
      vector: [0, 0, 0, 0],
    });
    const dimMismatchDoc = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Dim 3 Vector",
      vector: [1, 0, 0],
    });
    const nanDoc = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "NaN Vector",
      vector: [1, 0, 0, 0],
    });
    const infDoc = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Infinity Vector",
      vector: [1, 0, 0, 0],
    });
    const nanBlob = Buffer.from(new Float32Array([Number.NaN, 1, 0, 0]).buffer);
    const infBlob = Buffer.from(new Float32Array([Number.POSITIVE_INFINITY, 0, 0, 0]).buffer);
    instance.sqlite
      .query("UPDATE chunk_embeddings SET vector_blob = ? WHERE chunk_id = ?")
      .run(nanBlob, nanDoc.chunkId);
    instance.sqlite
      .query("UPDATE chunk_embeddings SET vector_blob = ? WHERE chunk_id = ?")
      .run(infBlob, infDoc.chunkId);

    const trashedDoc = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Trashed Later",
      vector: [1, 0, 0, 0],
    });
    const secretProjectDoc = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Secret Project Match",
      vector: [1, 0, 0, 0],
    });
    const unindexedDoc = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Unindexed Source",
      contentMarkdown: "no embeddings yet",
    });

    // Owner sees secretProjectDoc and trashedDoc before trashing, excludes invalid vectors, deterministic tie order.
    const ownerInitial = await instance.services.semanticSearch.getRelatedDocuments(
      owner,
      source.id,
      10,
    );
    expect(ownerInitial.map((h) => h.documentId)).toEqual([
      ...[secretProjectDoc.id, trashedDoc.id].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      ...expectedTieOrder,
    ]);
    expect(ownerInitial.some((h) => h.documentId === zeroDoc.id)).toBe(false);
    expect(ownerInitial.some((h) => h.documentId === dimMismatchDoc.id)).toBe(false);
    expect(ownerInitial.some((h) => h.documentId === nanDoc.id)).toBe(false);
    expect(ownerInitial.some((h) => h.documentId === infDoc.id)).toBe(false);
    expect(cache.peekTypedVector(DEFAULT_WORKSPACE_ID, TEST_MODEL_KEY, zeroDoc.id)).toBeUndefined();
    expect(cache.peekTypedVector(DEFAULT_WORKSPACE_ID, TEST_MODEL_KEY, nanDoc.id)).toBeUndefined();
    expect(cache.peekTypedVector(DEFAULT_WORKSPACE_ID, TEST_MODEL_KEY, infDoc.id)).toBeUndefined();

    // Trash trashedDoc after it was already cached; it must disappear from results.
    await instance.kernel.proseTree.trashDocument(DEFAULT_WORKSPACE_ID, trashedDoc.id);
    const afterTrash = await instance.services.semanticSearch.getRelatedDocuments(
      owner,
      source.id,
      10,
    );
    expect(afterTrash.some((h) => h.documentId === trashedDoc.id)).toBe(false);

    // Scoped token cannot see secretProjectDoc even though owner already warmed it in CentroidLruCache.
    const scopedHits = await instance.services.semanticSearch.getRelatedDocuments(
      researchOnly,
      source.id,
      10,
    );
    expect(scopedHits.map((h) => h.documentId)).toEqual(expectedTieOrder);

    // Fail-closed empty scope denies source access before scanning any candidates.
    let emptyScopeError: unknown = null;
    try {
      await instance.services.semanticSearch.getRelatedDocuments(emptyScope, source.id, 10);
    } catch (err) {
      emptyScopeError = err;
    }
    expect(emptyScopeError).not.toBeNull();

    // Unindexed source returns [] without synchronous embedMany.
    expect(
      await instance.services.semanticSearch.getRelatedDocuments(owner, unindexedDoc.id, 10),
    ).toEqual([]);
    expect(embedCounter.embedManyCalls).toBe(0);

    // Wait for background indexing triggered by unindexedDoc before test cleanup closes SQLite.
    await instance.services.semanticSearch.drainPendingJobs();
  });

  test("preserves exact Top-1 even when centroidCacheMaxEntries is smaller than candidate count", async () => {
    const embedCounter = { embedManyCalls: 0 };
    const instance = createInkadeApp({
      dbPath: ":memory:",
      localAutoAuth: true,
      useInlineMigrations: true,
      centroidCacheMaxEntries: 4,
      embeddingProvider: makeStaticEmbedder(embedCounter),
    });
    try {
      await instance.ready;
      await resetSeededEmbeddings(instance, embedCounter);
      const owner = makeOwnerPrincipal();

      const source = await seedIndexedDoc({
        app: instance,
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Tiny Cache Source",
        vector: [1, 0, 0, 0],
      });
      const bestEarly = await seedIndexedDoc({
        app: instance,
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Best Early Doc",
        vector: [1, 0, 0, 0],
      });
      for (let i = 0; i < 15; i += 1) {
        await seedIndexedDoc({
          app: instance,
          spaceId: DEFAULT_SPACE_IDS.research,
          title: `Later Weak ${i}`,
          vector: [0.3, 0.9, 0, 0],
        });
      }

      const hits = await instance.services.semanticSearch.getRelatedDocuments(owner, source.id, 3);
      expect(hits[0]?.documentId).toBe(bestEarly.id);
      expect(getCentroidCache(instance).size).toBeLessThanOrEqual(4);
      expect(embedCounter.embedManyCalls).toBe(0);
    } finally {
      instance.close();
    }
  });

  test("does not overwrite newer T2 centroid during concurrent T1 getRelatedDocuments read", async () => {
    const embedCounter = { embedManyCalls: 0 };
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-lane2c-race-",
      embeddingProvider: makeStaticEmbedder(embedCounter),
    });
    await resetSeededEmbeddings(instance, embedCounter);
    const owner = makeOwnerPrincipal();
    const cache = getCentroidCache(instance);

    const source = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Race Source",
      vector: [1, 0, 0, 0],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const candidate = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Race Candidate",
      vector: [0.8, 0.2, 0, 0],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const t2Vector = new Float32Array([0, 1, 0, 0]);
    let injected = false;
    const origListVectors = instance.kernel.searchRag.listEntityChunkVectorsTyped.bind(
      instance.kernel.searchRag,
    );
    instance.kernel.searchRag.listEntityChunkVectorsTyped = async (wsId, filter) => {
      const rows = await origListVectors(wsId, filter);
      if (!injected && filter.entityIds?.includes(candidate.id)) {
        injected = true;
        cache.updateTypedVectorIfFresh(DEFAULT_WORKSPACE_ID, TEST_MODEL_KEY, candidate.id, {
          updatedAt: "2026-01-02T00:00:00.000Z",
          vector: t2Vector,
        });
      }
      return rows;
    };
    try {
      await instance.services.semanticSearch.getRelatedDocuments(owner, source.id, 10);
      expect(injected).toBe(true);
      const cached = cache.peekTypedVector(DEFAULT_WORKSPACE_ID, TEST_MODEL_KEY, candidate.id);
      expect(cached?.updatedAt).toBe("2026-01-02T00:00:00.000Z");
      expect(cached?.vector).toBe(t2Vector);
    } finally {
      instance.kernel.searchRag.listEntityChunkVectorsTyped = origListVectors;
    }
  });

  test("recomputes zero-norm existing chunks instead of endlessly re-scheduling indexDocument", async () => {
    const embedCounter = { embedManyCalls: 0 };
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-lane2c-zeronorm-",
      embeddingProvider: makeStaticEmbedder(embedCounter),
    });
    await resetSeededEmbeddings(instance, embedCounter);
    const owner = makeOwnerPrincipal();

    const zeroSource = await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Zero Source",
      vector: [0, 0, 0, 0],
    });
    await seedIndexedDoc({
      app: instance,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Healthy Target",
      vector: [0, 0, 0, 1],
    });

    let scheduledCount = 0;
    const origSchedule = instance.services.semanticSearch.scheduleIndexDocument.bind(
      instance.services.semanticSearch,
    );
    instance.services.semanticSearch.scheduleIndexDocument = (wsId, docId) => {
      scheduledCount += 1;
      origSchedule(wsId, docId);
    };
    try {
      expect(
        await instance.services.semanticSearch.getRelatedDocuments(owner, zeroSource.id, 10),
      ).toEqual([]);
      expect(scheduledCount).toBe(1);
      await instance.services.semanticSearch.drainPendingJobs();

      // After self-heal, zero-norm chunk was recomputed to [0,0,0,1] and no loop occurs.
      const healedHits = await instance.services.semanticSearch.getRelatedDocuments(
        owner,
        zeroSource.id,
        10,
      );
      expect(healedHits.length).toBe(1);
      expect(scheduledCount).toBe(1);
      expect(embedCounter.embedManyCalls).toBe(1);
    } finally {
      instance.services.semanticSearch.scheduleIndexDocument = origSchedule;
    }
  });
});
