import { describe, expect, test } from "bun:test";
import { asDocumentId, asEntityChunkId, asProjectId, asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../../app.ts";
import { resolveMemoryProfile } from "../../lib/memory-profile.ts";
import {
  CompactVectorIndex,
  computeGuardedCosine,
  computeVectorMagnitude,
  DEGRADED_RECOVERY_RATIO,
  estimateVectorEntryBytes,
  formatVectorEntityKey,
  VECTOR_INDEX_FIXED_OVERHEAD_BYTES,
  VECTOR_MIN_COSINE_SIMILARITY,
  type VectorChunkEntry,
} from "./compact-vector-index.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

interface TestBucketView {
  readonly entriesByChunkId: Map<string, object>;
  readonly entityChunkIds: Map<string, string[]>;
  readonly chunkIdToEntityKey: Map<string, string>;
  readonly epoch: number;
  readonly estBytes: number;
  readonly hydrated: boolean;
}

interface TestSlotView {
  liveBucket: TestBucketView | null;
  opTail: Promise<void>;
  lastUsedAt: number;
  stagingBytes: number;
}

function getInternalSlots(index: CompactVectorIndex): Map<string, TestSlotView> {
  const raw: unknown = Reflect.get(index, "slots");
  if (!(raw instanceof Map)) {
    throw new Error("Expected CompactVectorIndex.slots to be a Map");
  }
  return raw as Map<string, TestSlotView>;
}

function makeEntry(params: {
  readonly chunkId: string;
  readonly entityId: string;
  readonly vector?: Float32Array | readonly number[] | undefined;
  readonly kind?: "article" | "outline" | undefined;
  readonly projectId?: string | null | undefined;
  readonly spaceId?: string | undefined;
  readonly trustTier?: "owner_authored" | "external_clip" | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly updatedAt?: string | undefined;
}): VectorChunkEntry {
  return {
    chunk: {
      id: asEntityChunkId(params.chunkId),
      spaceId: asSpaceId(params.spaceId ?? DEFAULT_SPACE_IDS.research),
      scopeRootType: "document",
      scopeRootId: params.entityId,
      entityType: "document",
      entityId: params.entityId,
      trustTier: params.trustTier ?? "owner_authored",
      updatedAt: params.updatedAt ?? "2026-12-20T00:00:00.000Z",
    },
    projectId: params.projectId ? asProjectId(params.projectId) : null,
    kind: params.kind ?? "article",
    tags: params.tags ?? ["vector-test"],
    vector: params.vector ?? [1, 0, 0, 0],
  };
}

function referenceCosineFloat64(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

describe("CompactVectorIndex ported concurrency, recovery & LRU budget guarantees", () => {
  const modelKey = "local:test";
  const dim = 4;

  test("1) deduplicates repeated chunk IDs inside upsertEntityEntries and replaceWorkspaceIndex", async () => {
    const index = new CompactVectorIndex();
    const docId = asDocumentId("doc_dup_1");
    const first = makeEntry({ chunkId: "chk_same", entityId: docId, vector: [0, 1, 0, 0] });
    const latest = makeEntry({ chunkId: "chk_same", entityId: docId, vector: [1, 0, 0, 0] });

    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docId, [first, latest]);
    const hitsAfterUpsert = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docId)],
      limit: 5,
    });
    expect(hitsAfterUpsert).toHaveLength(1);
    expect(hitsAfterUpsert[0]?.score).toBeGreaterThan(0.99);

    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, dim, [first, latest]);
    const hitsAfterReplace = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docId)],
      limit: 5,
    });
    expect(hitsAfterReplace).toHaveLength(1);
    expect(hitsAfterReplace[0]?.score).toBeGreaterThan(0.99);
  });

  test("2) detaches colliding chunk IDs moved across entities without duplicate errors", async () => {
    const index = new CompactVectorIndex();
    const docA = asDocumentId("doc_owner_a");
    const docB = asDocumentId("doc_owner_b");
    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docA, [
      makeEntry({ chunkId: "chk_shared", entityId: docA }),
    ]);
    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docB, [
      makeEntry({ chunkId: "chk_shared", entityId: docB }),
    ]);

    const hitsA = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docA)],
      limit: 5,
    });
    const hitsB = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docB)],
      limit: 5,
    });
    expect(hitsA).toHaveLength(0);
    expect(hitsB.map((h) => h.entityId)).toEqual([docB]);

    await index.removeDocument(DEFAULT_WORKSPACE_ID, docA);
    const hitsBAfterRemoveA = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docB)],
      limit: 5,
    });
    expect(hitsBAfterRemoveA.map((h) => h.entityId)).toEqual([docB]);

    const ownerSlot = [...getInternalSlots(index).values()][0]!;
    ownerSlot.liveBucket!.entityChunkIds.set(formatVectorEntityKey("document", docA), ["chk_shared"]);
    await index.removeDocument(DEFAULT_WORKSPACE_ID, docA);
    expect(ownerSlot.liveBucket!.chunkIdToEntityKey.get("chk_shared")).toBe(
      formatVectorEntityKey("document", docB),
    );
  });

  test("3) recovers from pre-existing untracked orphaned chunk IDs cleanly", async () => {
    const index = new CompactVectorIndex();
    const docId = asDocumentId("doc_orphan_recover");
    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docId, [
      makeEntry({ chunkId: "chk_orphan_1", entityId: docId, vector: [0, 1, 0, 0] }),
    ]);

    const slot = [...getInternalSlots(index).values()][0]!;
    const bytesBeforeOrphan = slot.liveBucket!.estBytes;
    slot.liveBucket!.entityChunkIds.clear();
    slot.liveBucket!.chunkIdToEntityKey.clear();

    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docId, [
      makeEntry({ chunkId: "chk_orphan_1", entityId: docId, vector: [1, 0, 0, 0] }),
    ]);
    expect(slot.liveBucket!.estBytes).toBe(bytesBeforeOrphan);
    const hits = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docId)],
      limit: 5,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.score).toBeGreaterThan(0.99);

    const bigEntries = Array.from({ length: 120 }, (_, i) =>
      makeEntry({ chunkId: `chk_big_${i}`, entityId: "doc_big_vector" }),
    );
    await index.upsertDocumentEntries(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      dim,
      asDocumentId("doc_big_vector"),
      bigEntries,
    );
    await index.removeDocument(DEFAULT_WORKSPACE_ID, asDocumentId("doc_big_vector"));
    const afterRemove = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", "doc_big_vector")],
      limit: 5,
    });
    expect(afterRemove).toHaveLength(0);
  });

  test("4) tracks hydration state, retains sibling chunks on cross-owner detach, evicts stale dims & enforces 16-slot LRU", async () => {
    const index = new CompactVectorIndex();
    const docA = asDocumentId("doc_keep_sibling");
    const docB = asDocumentId("doc_take_one");
    expect(index.hasAnyHydratedForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBe(false);
    expect(index.getActiveDimensionsForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBeNull();

    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, dim, [
      makeEntry({ chunkId: "chk_keep_1", entityId: docA }),
      makeEntry({ chunkId: "chk_move_2", entityId: docA }),
    ]);
    expect(index.hasAnyHydratedForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBe(true);
    expect(index.hasAnyHydratedForModel(DEFAULT_WORKSPACE_ID, "local:other")).toBe(false);
    expect(index.getActiveDimensionsForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBe(dim);

    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docB, [
      makeEntry({ chunkId: "chk_move_2", entityId: docB }),
    ]);
    const docAHits = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docA)],
      limit: 5,
    });
    expect(docAHits.map((h) => h.chunkId)).toEqual([asEntityChunkId("chk_keep_1")]);

    await index.removeDocument(DEFAULT_WORKSPACE_ID, docA);
    const docAAfterRemove = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docA)],
      limit: 5,
    });
    expect(docAAfterRemove).toHaveLength(0);

    // Replacing model in one workspace must not evict another workspace's slot.
    const otherWs = "ws_other_isolation" as typeof DEFAULT_WORKSPACE_ID;
    await index.replaceWorkspaceIndex(otherWs, "local:keep", dim, [
      makeEntry({ chunkId: "chk_other_ws", entityId: docA }),
    ]);
    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:new", dim, []);
    expect(index.hasAnyHydratedForModel(otherWs, "local:keep")).toBe(true);
    expect(index.getActiveDimensionsForModel(otherWs, "local:keep")).toBe(dim);
    expect(index.getActiveDimensionsForModel(otherWs, "local:missing")).toBeNull();
    expect(index.hasAnyHydratedForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBe(false);

    // Changing vector dimensions removes the entity from the stale slot without crashing.
    const docC = asDocumentId("doc_dim_switch");
    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, 4, docC, [
      makeEntry({ chunkId: "chk_dim_4", entityId: docC, vector: [1, 0, 0, 0] }),
    ]);
    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, 6, docC, [
      makeEntry({ chunkId: "chk_dim_6", entityId: docC, vector: [1, 0, 0, 0, 0, 0] }),
    ]);
    expect(
      await index.searchChunks({
        workspaceId: DEFAULT_WORKSPACE_ID,
        modelKey,
        dimensions: 4,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", docC)],
        limit: 5,
      }),
    ).toHaveLength(0);
    expect(
      (
        await index.searchChunks({
          workspaceId: DEFAULT_WORKSPACE_ID,
          modelKey,
          dimensions: 6,
          mode: "semantic",
          queryText: "",
          queryVector: [1, 0, 0, 0, 0, 0],
          authorizedEntityKeys: [formatVectorEntityKey("document", docC)],
          limit: 5,
        })
      ).map((h) => h.chunkId),
    ).toEqual([asEntityChunkId("chk_dim_6")]);

    // Invalid field types propagate and leave entityChunkIds empty (not stale).
    const badChunk = { ...makeEntry({ chunkId: "chk_bad", entityId: docC }).chunk };
    Reflect.set(badChunk, "updatedAt", 123);
    let caughtBadUpdatedAt: unknown = null;
    try {
      await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, "local:err", 4, docC, [
        { chunk: badChunk, kind: "article", tags: [], vector: [1, 0, 0, 0] },
      ]);
    } catch (err) {
      caughtBadUpdatedAt = err;
    }
    expect(caughtBadUpdatedAt).toBeInstanceOf(Error);
    const errSlot = getInternalSlots(index).get(`${DEFAULT_WORKSPACE_ID}::local:err::4`);
    expect(errSlot?.liveBucket?.entityChunkIds.has(formatVectorEntityKey("document", docC))).toBe(
      false,
    );

    // Same modelKey + same docId in a different workspace must NOT be evicted on dimension switch.
    const sameIdOtherWs = "ws_same_id_other" as typeof DEFAULT_WORKSPACE_ID;
    await index.upsertDocumentEntries(sameIdOtherWs, modelKey, 4, docC, [
      makeEntry({ chunkId: "chk_ws_same", entityId: docC, vector: [1, 0, 0, 0] }),
    ]);
    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, 8, docC, [
      makeEntry({ chunkId: "chk_ws_main_8", entityId: docC, vector: [1, 0, 0, 0, 0, 0, 0, 0] }),
    ]);
    expect(
      (
        await index.searchChunks({
          workspaceId: sameIdOtherWs,
          modelKey,
          dimensions: 4,
          mode: "semantic",
          queryText: "",
          queryVector: [1, 0, 0, 0],
          authorizedEntityKeys: [formatVectorEntityKey("document", docC)],
          limit: 5,
        })
      ).map((h) => h.chunkId),
    ).toEqual([asEntityChunkId("chk_ws_same")]);

    // Cold slot eviction caps total slots at 16 and breaks ties by earliest insertion.
    index.clearAll();
    const tieSlots = getInternalSlots(index);
    for (let i = 0; i < 16; i += 1) {
      const ws = `ws_tie_${i}` as typeof DEFAULT_WORKSPACE_ID;
      await index.replaceWorkspaceIndex(ws, "local:tie", 4, []);
      const slot = tieSlots.get(`${ws}::local:tie::4`);
      if (slot) slot.lastUsedAt = i <= 1 ? 10 : 100;
    }
    const wsTie16 = "ws_tie_16" as typeof DEFAULT_WORKSPACE_ID;
    await index.replaceWorkspaceIndex(wsTie16, "local:tie", 4, []);
    expect(
      index.hasAnyHydratedForModel("ws_tie_0" as typeof DEFAULT_WORKSPACE_ID, "local:tie"),
    ).toBe(false);
    expect(
      index.hasAnyHydratedForModel("ws_tie_1" as typeof DEFAULT_WORKSPACE_ID, "local:tie"),
    ).toBe(true);
    expect(index.hasAnyHydratedForModel(wsTie16, "local:tie")).toBe(true);

    for (let i = 0; i < 16; i += 1) {
      const slot = [...tieSlots.values()][i];
      if (slot) slot.lastUsedAt = Date.now() + 60_000;
    }
    const oldestWs = "ws_oldest_keep" as typeof DEFAULT_WORKSPACE_ID;
    await index.replaceWorkspaceIndex(oldestWs, "local:old_new", 4, []);
    expect(index.hasAnyHydratedForModel(oldestWs, "local:old_new")).toBe(true);
    expect(tieSlots.size).toBe(16);
  });

  test("5) upsertEntityEntriesIfActive skips unhydrated buckets, writes hydrated ones, and evicts stale dims", async () => {
    const index = new CompactVectorIndex();
    const docId = asDocumentId("doc_lazy_skip");
    const entry = makeEntry({ chunkId: "chk_lazy", entityId: docId });

    expect(
      await index.upsertEntityEntriesIfActive(
        DEFAULT_WORKSPACE_ID,
        modelKey,
        dim,
        { entityType: "document", entityId: docId },
        [entry],
      ),
    ).toBe(false);
    expect(getInternalSlots(index).size).toBe(0);

    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, 4, [entry]);
    expect(
      await index.upsertEntityEntriesIfActive(
        DEFAULT_WORKSPACE_ID,
        modelKey,
        6,
        { entityType: "document", entityId: docId },
        [makeEntry({ chunkId: "chk_lazy_6", entityId: docId, vector: [1, 0, 0, 0, 0, 0] })],
      ),
    ).toBe(false);
    expect(index.isBucketHydrated(DEFAULT_WORKSPACE_ID, modelKey, 6)).toBe(false);
    expect(
      await index.searchChunks({
        workspaceId: DEFAULT_WORKSPACE_ID,
        modelKey,
        dimensions: 4,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", docId)],
        limit: 5,
      }),
    ).toHaveLength(0);

    expect(
      await index.upsertEntityEntriesIfActive(
        DEFAULT_WORKSPACE_ID,
        modelKey,
        4,
        { entityType: "document", entityId: docId },
        [entry],
      ),
    ).toBe(true);
    expect(
      await index.searchChunks({
        workspaceId: DEFAULT_WORKSPACE_ID,
        modelKey,
        dimensions: 4,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", docId)],
        limit: 5,
      }),
    ).toHaveLength(1);
  });

  test("6) searchChunks reads liveBucket immediately without blocking behind stalled opTail writes", async () => {
    const index = new CompactVectorIndex();
    const docId = asDocumentId("doc_read_fast");
    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, dim, [
      makeEntry({ chunkId: "chk_fast", entityId: docId }),
    ]);
    const slot = getInternalSlots(index).get(`${DEFAULT_WORKSPACE_ID}::${modelKey}::${dim}`)!;
    let releaseTail!: () => void;
    slot.opTail = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    try {
      const searchResult = await Promise.race([
        index.searchChunks({
          workspaceId: DEFAULT_WORKSPACE_ID,
          modelKey,
          dimensions: dim,
          mode: "semantic",
          queryText: "",
          queryVector: [1, 0, 0, 0],
          authorizedEntityKeys: [formatVectorEntityKey("document", docId)],
          limit: 5,
        }),
        Bun.sleep(100).then(() => "TIMED_OUT" as const),
      ]);
      expect(searchResult).not.toBe("TIMED_OUT");
      expect(Array.isArray(searchResult) && searchResult.length === 1).toBe(true);
    } finally {
      releaseTail();
    }
  });

  test("7) enforceGlobalBudget evicts coldest other slot before touching the active slot", async () => {
    const index = new CompactVectorIndex({ maxTotalChunks: 3 });
    const wsA = "ws_budget_a" as typeof DEFAULT_WORKSPACE_ID;
    const wsB = "ws_budget_b" as typeof DEFAULT_WORKSPACE_ID;
    await index.replaceWorkspaceIndex(wsA, modelKey, dim, [
      makeEntry({ chunkId: "chk_a1", entityId: "doc_a1" }),
      makeEntry({ chunkId: "chk_a2", entityId: "doc_a2" }),
    ]);
    await index.replaceWorkspaceIndex(wsB, modelKey, dim, [
      makeEntry({ chunkId: "chk_b1", entityId: "doc_b1" }),
      makeEntry({ chunkId: "chk_b2", entityId: "doc_b2" }),
    ]);
    expect(index.getTotalIndexedChunks()).toBe(2);
    expect(index.hasAnyHydratedForModel(wsA, modelKey)).toBe(false);
    expect(index.hasAnyHydratedForModel(wsB, modelKey)).toBe(true);

    const wsEmpty = "ws_budget_empty" as typeof DEFAULT_WORKSPACE_ID;
    await index.replaceWorkspaceIndex(wsEmpty, modelKey, dim, []);
    const wsSolo = "ws_budget_solo" as typeof DEFAULT_WORKSPACE_ID;
    await index.replaceWorkspaceIndex(wsSolo, modelKey, dim, [
      makeEntry({ chunkId: "chk_s1", entityId: "doc_s1" }),
      makeEntry({ chunkId: "chk_s2", entityId: "doc_s2" }),
      makeEntry({ chunkId: "chk_s3", entityId: "doc_s3" }),
      makeEntry({ chunkId: "chk_s4", entityId: "doc_s4" }),
    ]);
    expect(index.getTotalIndexedChunks()).toBeLessThanOrEqual(3);
    expect(
      await index.searchChunks({
        workspaceId: wsSolo,
        modelKey,
        dimensions: dim,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", "doc_s1")],
        limit: 5,
      }),
    ).toHaveLength(0);
    expect(
      await index.searchChunks({
        workspaceId: wsSolo,
        modelKey,
        dimensions: dim,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", "doc_s4")],
        limit: 5,
      }),
    ).toHaveLength(1);
  });

  test("8) upsertEntityEntriesIfActive buffers writes while a rebuild is in progress on an unhydrated slot", async () => {
    const index = new CompactVectorIndex();
    const docId = asDocumentId("doc_rebuilding_buffer");
    const entry = makeEntry({ chunkId: "chk_reb_1", entityId: docId, vector: [1, 0, 0, 0] });
    const replacePromise = index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, dim, [
      makeEntry({ chunkId: "chk_seed_0", entityId: "doc_seed_0", vector: [0, 1, 0, 0] }),
    ]);
    const wroteDuringRebuild = await index.upsertEntityEntriesIfActive(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      dim,
      { entityType: "document", entityId: docId },
      [entry],
    );
    await replacePromise;
    expect(wroteDuringRebuild).toBe(true);
    const hits = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", docId)],
      limit: 5,
    });
    expect(hits.map((h) => h.chunkId)).toEqual([asEntityChunkId("chk_reb_1")]);
  });

  test("9) concurrent upsert never exposes a transient empty or partial read window in searchChunks", async () => {
    const index = new CompactVectorIndex();
    const docId = asDocumentId("doc_atomic_upsert");
    const entityKey = formatVectorEntityKey("document", docId);
    const chunkCount = 25;
    const v1Entries = Array.from({ length: chunkCount }, (_, i) =>
      makeEntry({ chunkId: `chk_atomic_${i}`, entityId: docId, vector: [1, 0, 0, 0] }),
    );
    const v2Entries = Array.from({ length: chunkCount }, (_, i) =>
      makeEntry({ chunkId: `chk_atomic_${i}`, entityId: docId, vector: [0.99, 0.1, 0, 0] }),
    );

    await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docId, v1Entries);

    const observedCounts: number[] = [];
    let upsertDone = false;
    const upsertPromise = index
      .upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docId, v2Entries)
      .finally(() => {
        upsertDone = true;
      });

    while (!upsertDone) {
      const hits = await index.searchChunks({
        workspaceId: DEFAULT_WORKSPACE_ID,
        modelKey,
        dimensions: dim,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [entityKey],
        limit: chunkCount + 5,
      });
      observedCounts.push(hits.length);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    await upsertPromise;
    expect(observedCounts.length).toBeGreaterThan(0);
    expect(observedCounts.filter((count) => count !== chunkCount)).toEqual([]);
    expect(
      await index.searchChunks({
        workspaceId: DEFAULT_WORKSPACE_ID,
        modelKey,
        dimensions: dim,
        mode: "semantic",
        queryText: "",
        queryVector: [0.99, 0.1, 0, 0],
        authorizedEntityKeys: [entityKey],
        limit: chunkCount + 5,
      }),
    ).toHaveLength(chunkCount);
  });

  test("10) concurrent rebuilds across workspaces project final generations without cross-slot double-counting", async () => {
    const perChunkBytes = estimateVectorEntryBytes(dim * 4);
    const index = new CompactVectorIndex({ maxBudgetBytes: perChunkBytes * 100 });
    const wsA = "ws_concurrent_rebuild_a" as typeof DEFAULT_WORKSPACE_ID;
    const wsB = "ws_concurrent_rebuild_b" as typeof DEFAULT_WORKSPACE_ID;
    const entriesFor = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, i) =>
        makeEntry({ chunkId: `chk_${prefix}_${i}`, entityId: `doc_${prefix}_${i}` }),
      );

    expect(
      await index.replaceWorkspaceIndex(wsA, modelKey, dim, entriesFor(60, "a_old")),
    ).toBe(true);
    expect(
      await index.replaceWorkspaceIndex(wsB, modelKey, dim, entriesFor(30, "b_old")),
    ).toBe(true);

    const [rA, rB] = await Promise.all([
      index.replaceWorkspaceIndex(wsA, modelKey, dim, entriesFor(60, "a_new")),
      index.replaceWorkspaceIndex(wsB, modelKey, dim, entriesFor(30, "b_new")),
    ]);

    expect(rA).toBe(true);
    expect(rB).toBe(true);
    expect(index.isOverBudgetDegraded(wsA, modelKey, dim)).toBe(false);
    expect(index.isOverBudgetDegraded(wsB, modelKey, dim)).toBe(false);
    expect(index.getStats()).toMatchObject({ slots: 2, chunks: 90, degradedCount: 0 });
    expect(index.hasAnyHydratedForModel(wsA, modelKey)).toBe(true);
    expect(index.hasAnyHydratedForModel(wsB, modelKey)).toBe(true);
  });

  test("11) concurrent upserts during a rebuild do not double-count live+staging, degrade the slot, or evict healthy peers", async () => {
    const perChunkBytes = estimateVectorEntryBytes(dim * 4);
    const index = new CompactVectorIndex({ maxBudgetBytes: perChunkBytes * 100 });
    const wsA = "ws_rebuild_upsert_a" as typeof DEFAULT_WORKSPACE_ID;
    const wsB = "ws_rebuild_upsert_b" as typeof DEFAULT_WORKSPACE_ID;
    const entriesFor = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, i) =>
        makeEntry({ chunkId: `chk_${prefix}_${i}`, entityId: `doc_${prefix}_${i}` }),
      );

    expect(
      await index.replaceWorkspaceIndex(wsA, modelKey, dim, entriesFor(60, "a_old")),
    ).toBe(true);
    expect(
      await index.replaceWorkspaceIndex(wsB, modelKey, dim, entriesFor(20, "b_seed")),
    ).toBe(true);

    const replacePromise = index.replaceWorkspaceIndex(
      wsA,
      modelKey,
      dim,
      entriesFor(60, "a_new"),
    );
    const slotA = getInternalSlots(index).get(`${wsA}::${modelKey}::${dim}`)!;
    while (slotA.stagingBytes === 0) await Bun.sleep(0);

    const activeEntries = Array.from({ length: 10 }, (_, i) =>
      makeEntry({ chunkId: `chk_a_extra_if_active_${i}`, entityId: "doc_a_extra_if_active" }),
    );
    const activeWrite = await index.upsertEntityEntriesIfActive(
      wsA,
      modelKey,
      dim,
      { entityType: "document", entityId: "doc_a_extra_if_active" },
      activeEntries,
    );
    expect(activeWrite).toBe(true);
    await index.upsertEntityEntries(
      wsA,
      modelKey,
      dim,
      { entityType: "document", entityId: "doc_a_extra_always_0" },
      entriesFor(10, "a_extra_always"),
    );

    expect(await replacePromise).toBe(true);
    expect(index.isOverBudgetDegraded(wsA, modelKey, dim)).toBe(false);
    expect(index.isOverBudgetDegraded(wsB, modelKey, dim)).toBe(false);
    expect(index.hasAnyHydratedForModel(wsA, modelKey)).toBe(true);
    expect(index.hasAnyHydratedForModel(wsB, modelKey)).toBe(true);
    expect(index.getStats()).toMatchObject({ slots: 2, chunks: 100, degradedCount: 0 });
  });

  test("12) replaying buffered writes over budget degrades the rebuilding slot instead of evicting healthy peers", async () => {
    const perChunkBytes = estimateVectorEntryBytes(dim * 4);
    const index = new CompactVectorIndex({ maxBudgetBytes: perChunkBytes * 100 });
    const wsA = "ws_replay_over_budget_a" as typeof DEFAULT_WORKSPACE_ID;
    const wsB = "ws_replay_over_budget_b" as typeof DEFAULT_WORKSPACE_ID;
    const entriesFor = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, i) =>
        makeEntry({ chunkId: `chk_${prefix}_${i}`, entityId: `doc_${prefix}_${i}` }),
      );

    expect(
      await index.replaceWorkspaceIndex(wsB, modelKey, dim, entriesFor(20, "b_healthy")),
    ).toBe(true);

    const replacePromise = index.replaceWorkspaceIndex(
      wsA,
      modelKey,
      dim,
      entriesFor(60, "a_staging"),
    );
    const slotA = getInternalSlots(index).get(`${wsA}::${modelKey}::${dim}`)!;
    while (slotA.stagingBytes === 0) await Bun.sleep(0);

    const buffered = entriesFor(30, "a_buffered");
    for (const entry of buffered) {
      await index.upsertEntityEntriesIfActive(
        wsA,
        modelKey,
        dim,
        { entityType: "document", entityId: entry.chunk.entityId },
        [entry],
      );
    }

    expect(await replacePromise).toBe(false);
    expect(index.isOverBudgetDegraded(wsA, modelKey, dim)).toBe(true);
    expect(
      index
        .getDegradedSlotsForWorkspace(wsA)
        .some((slot) => slot.reason === "rebuild_over_budget"),
    ).toBe(true);
    expect(index.isOverBudgetDegraded(wsB, modelKey, dim)).toBe(false);
    expect(index.hasAnyHydratedForModel(wsB, modelKey)).toBe(true);
    expect(index.getStats()).toMatchObject({ slots: 2, chunks: 20, degradedCount: 1 });
  });
});

describe("CompactVectorIndex budget calibration, hysteresis, snapshot, NaN & golden parity", () => {
  test("budget formula uses vec.byteLength + 2048 B/chunk plus excess tag/string bytes and staging bytes", async () => {
    const dim = 16;
    const perChunkBytes = dim * 4 + VECTOR_INDEX_FIXED_OVERHEAD_BYTES;
    expect(estimateVectorEntryBytes(dim * 4)).toBe(perChunkBytes);

    const index = new CompactVectorIndex({ maxBudgetBytes: perChunkBytes * 4 });
    const entries = [
      makeEntry({ chunkId: "c1", entityId: "d1", vector: new Float32Array(dim).fill(1) }),
      makeEntry({ chunkId: "c2", entityId: "d2", vector: new Float32Array(dim).fill(1) }),
    ];
    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:cal", dim, entries);
    expect(index.getTotalEstimatedBytes()).toBe(perChunkBytes * 2);

    // Oversized tags exceed the 256B normal metadata headroom and are billed explicitly.
    await index.upsertEntityEntries(
      DEFAULT_WORKSPACE_ID,
      "local:cal",
      dim,
      { entityType: "document", entityId: "d3" },
      [
        makeEntry({
          chunkId: "c3",
          entityId: "d3",
          tags: ["t".repeat(512)],
          vector: new Float32Array(dim).fill(1),
        }),
      ],
    );
    expect(index.getTotalEstimatedBytes()).toBeGreaterThan(perChunkBytes * 3);
  });

  test("replaceWorkspaceIndex judges projected post-swap budget without double-counting the replaced slot", async () => {
    const dim = 4;
    const perChunkBytes = estimateVectorEntryBytes(dim * 4);
    const maxBudgetBytes = perChunkBytes * 100;
    const index = new CompactVectorIndex({ maxBudgetBytes });
    const entriesFor = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, i) =>
        makeEntry({ chunkId: `${prefix}_${i}`, entityId: `${prefix}_d${i}` }),
      );

    expect(
      await index.replaceWorkspaceIndex(
        DEFAULT_WORKSPACE_ID,
        "local:rebuild",
        dim,
        entriesFor(65, "old"),
      ),
    ).toBe(true);
    expect(index.getTotalEstimatedBytes()).toBe(Math.floor(maxBudgetBytes * 0.65));

    // 70% replacement must succeed even though old 65% + new 70% would exceed budget if double-counted.
    expect(
      await index.replaceWorkspaceIndex(
        DEFAULT_WORKSPACE_ID,
        "local:rebuild",
        dim,
        entriesFor(70, "new"),
      ),
    ).toBe(true);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:rebuild", dim)).toBe(false);
    expect(index.getTotalEstimatedBytes()).toBe(Math.floor(maxBudgetBytes * 0.7));

    // A replacement exceeding the whole budget still degrades with rebuild_over_budget.
    expect(
      await index.replaceWorkspaceIndex(
        DEFAULT_WORKSPACE_ID,
        "local:rebuild",
        dim,
        entriesFor(110, "big"),
      ),
    ).toBe(false);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:rebuild", dim)).toBe(true);
    expect(
      index
        .getDegradedSlotsForWorkspace(DEFAULT_WORKSPACE_ID)
        .some((slot) => slot.reason === "rebuild_over_budget"),
    ).toBe(true);
  });

  test("overBudgetDegraded is bound to (ws, model, dim) and obeys 75% hysteresis & explicit reset rules", async () => {
    const dim = 4;
    const entryBytes = estimateVectorEntryBytes(dim * 4);
    const maxBudgetBytes = entryBytes * 4;
    const index = new CompactVectorIndex({ maxBudgetBytes });
    const otherWs = "ws_other_ok" as typeof DEFAULT_WORKSPACE_ID;

    // Seed another workspace that must stay healthy when DEFAULT_WORKSPACE_ID degrades.
    await index.replaceWorkspaceIndex(otherWs, "local:m1", dim, [
      makeEntry({ chunkId: "chk_ok", entityId: "doc_ok" }),
    ]);

    const fiveEntries = Array.from({ length: 5 }, (_, i) =>
      makeEntry({ chunkId: `chk_deg_${i}`, entityId: `doc_deg_${i}` }),
    );
    const hydrated = await index.replaceWorkspaceIndex(
      DEFAULT_WORKSPACE_ID,
      "local:m1",
      dim,
      fiveEntries,
    );
    expect(hydrated).toBe(false);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", dim)).toBe(true);
    expect(index.isOverBudgetDegraded(otherWs, "local:m1", dim)).toBe(false);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m2", dim)).toBe(false);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", 8)).toBe(false);
    expect(index.getStats().degradedCount).toBe(1);

    // While degraded, writes and rebuilds stay off RAM (SQLite only).
    expect(
      await index.upsertEntityEntriesIfActive(
        DEFAULT_WORKSPACE_ID,
        "local:m1",
        dim,
        { entityType: "document", entityId: "doc_deg_0" },
        [fiveEntries[0]!],
      ),
    ).toBe(false);
    expect(
      await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:m1", dim, [fiveEntries[0]!]),
    ).toBe(false);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", dim)).toBe(true);

    // Above 75% hysteresis watermark stays degraded.
    const aboveThreshold = Math.floor(maxBudgetBytes * DEGRADED_RECOVERY_RATIO) + 1;
    expect(
      index.reconcileDegradedBudget(DEFAULT_WORKSPACE_ID, "local:m1", dim, aboveThreshold),
    ).toBe(false);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", dim)).toBe(true);

    // Dropping to <= 75% resets degraded.
    const atThreshold = Math.floor(maxBudgetBytes * DEGRADED_RECOVERY_RATIO);
    expect(
      index.reconcileDegradedBudget(DEFAULT_WORKSPACE_ID, "local:m1", dim, atThreshold),
    ).toBe(true);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", dim)).toBe(false);

    // Re-degrade, then verify reset via explicit reindex, model switch, and clearAll.
    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:m1", dim, fiveEntries);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", dim)).toBe(true);
    index.resetDegradedForReindex(DEFAULT_WORKSPACE_ID);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", dim)).toBe(false);

    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:m1", dim, fiveEntries);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", dim)).toBe(true);
    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:m2", dim, [fiveEntries[0]!]);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m1", dim)).toBe(false);

    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:m2", dim, fiveEntries);
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m2", dim)).toBe(true);
    index.clearAll();
    expect(index.isOverBudgetDegraded(DEFAULT_WORKSPACE_ID, "local:m2", dim)).toBe(false);
  });

  test("yielding search over immutable snapshot never observes half-updated entity writes", async () => {
    const index = new CompactVectorIndex();
    const totalChunks = 5000;
    const entries = Array.from({ length: totalChunks }, (_, i) =>
      makeEntry({
        chunkId: `chk_snap_${String(i).padStart(5, "0")}`,
        entityId: "doc_snap",
        vector: [1, 0, 0, 0],
      }),
    );
    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:snap", 4, entries);
    const slot = getInternalSlots(index).get(`${DEFAULT_WORKSPACE_ID}::local:snap::4`)!;
    const initialEpoch = slot.liveBucket!.epoch;

    const searchPromise = index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey: "local:snap",
      dimensions: 4,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [formatVectorEntityKey("document", "doc_snap")],
      limit: 100,
    });
    // Mutate mid-search (search yields at index 4096).
    await index.removeDocument(DEFAULT_WORKSPACE_ID, asDocumentId("doc_snap"));
    const hits = await searchPromise;

    expect(slot.liveBucket!.epoch).toBeGreaterThan(initialEpoch);
    expect(hits).toHaveLength(100);
    expect(
      await index.searchChunks({
        workspaceId: DEFAULT_WORKSPACE_ID,
        modelKey: "local:snap",
        dimensions: 4,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", "doc_snap")],
        limit: 100,
      }),
    ).toHaveLength(0);
  });

  test("guards zero/NaN/Infinity magnitudes, clamps limit [1,100], enforces threshold >= 0.01, and matches golden float64 parity", async () => {
    expect(computeVectorMagnitude([0, 0, 0, 0])).toBe(0);
    expect(computeVectorMagnitude([Number.NaN, 1, 0, 0])).toBe(0);
    expect(computeVectorMagnitude([Number.POSITIVE_INFINITY, 0, 0, 0])).toBe(0);
    expect(computeGuardedCosine([1, 0], 1, [Number.NaN, 0], 0)).toBe(0);

    const index = new CompactVectorIndex();
    const q = [1, 0, 0, 0];
    const dataset = [
      { id: "c_nan", doc: "d_nan", vec: [Number.NaN, 0, 0, 0], kind: "article" as const, tag: "a", space: DEFAULT_SPACE_IDS.research, proj: null, trust: "owner_authored" as const },
      { id: "c_zero", doc: "d_zero", vec: [0, 0, 0, 0], kind: "article" as const, tag: "a", space: DEFAULT_SPACE_IDS.research, proj: null, trust: "owner_authored" as const },
      { id: "c_low", doc: "d_low", vec: [0.005, 1, 0, 0], kind: "article" as const, tag: "a", space: DEFAULT_SPACE_IDS.research, proj: null, trust: "owner_authored" as const },
      { id: "c_tie_b", doc: "d_tie_b", vec: [0.8, 0.6, 0, 0], kind: "article" as const, tag: "a", space: DEFAULT_SPACE_IDS.research, proj: "prj_1", trust: "owner_authored" as const },
      { id: "c_tie_a", doc: "d_tie_a", vec: [0.8, 0.6, 0, 0], kind: "article" as const, tag: "a", space: DEFAULT_SPACE_IDS.research, proj: "prj_1", trust: "owner_authored" as const },
      { id: "c_outline", doc: "d_outline", vec: [0.95, 0.1, 0, 0], kind: "outline" as const, tag: "b", space: DEFAULT_SPACE_IDS.inbox, proj: null, trust: "external_clip" as const },
    ];
    await index.replaceWorkspaceIndex(
      DEFAULT_WORKSPACE_ID,
      "local:golden",
      4,
      dataset.map((row) =>
        makeEntry({
          chunkId: row.id,
          entityId: row.doc,
          vector: row.vec,
          kind: row.kind,
          projectId: row.proj,
          spaceId: row.space,
          trustTier: row.trust,
          tags: [row.tag],
        }),
      ),
    );
    const allKeys = dataset.map((r) => formatVectorEntityKey("document", r.doc));

    // Empty authorizedEntityKeys fails closed.
    expect(
      await index.searchChunks({
        workspaceId: DEFAULT_WORKSPACE_ID,
        modelKey: "local:golden",
        dimensions: 4,
        mode: "semantic",
        queryText: "",
        queryVector: q,
        authorizedEntityKeys: [],
        limit: 10,
      }),
    ).toEqual([]);

    // Zero / NaN query vector returns empty.
    for (const badQ of [[0, 0, 0, 0], [Number.NaN, 1, 0, 0], [Number.POSITIVE_INFINITY, 0, 0, 0]]) {
      expect(
        await index.searchChunks({
          workspaceId: DEFAULT_WORKSPACE_ID,
          modelKey: "local:golden",
          dimensions: 4,
          mode: "semantic",
          queryText: "",
          queryVector: badQ,
          authorizedEntityKeys: allKeys,
          limit: 10,
        }),
      ).toEqual([]);
    }

    // Golden parity ranking + stable tie-break (`c_tie_a` before `c_tie_b`) + threshold >= 0.01.
    const hits = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey: "local:golden",
      dimensions: 4,
      mode: "semantic",
      queryText: "",
      queryVector: q,
      authorizedEntityKeys: allKeys,
      limit: 500,
    });
    expect(hits.map((h) => h.chunkId)).toEqual([
      asEntityChunkId("c_outline"),
      asEntityChunkId("c_tie_a"),
      asEntityChunkId("c_tie_b"),
    ]);
    for (const hit of hits) {
      const refRow = dataset.find((r) => r.id === hit.chunkId)!;
      const expected = referenceCosineFloat64(q, refRow.vec);
      expect(hit.score).toBeGreaterThanOrEqual(VECTOR_MIN_COSINE_SIMILARITY);
      expect(hit.score).toBeCloseTo(expected, 5);
    }

    // Filter parity: kind, spaceIds, projectId, allowedTrustTiers, tag, limit clamping.
    const filtered = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey: "local:golden",
      dimensions: 4,
      mode: "semantic",
      queryText: "",
      queryVector: q,
      authorizedEntityKeys: allKeys,
      kind: "article",
      projectId: asProjectId("prj_1"),
      spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      allowedTrustTiers: ["owner_authored"],
      tag: "a",
      limit: 1,
    });
    expect(filtered.map((h) => h.chunkId)).toEqual([asEntityChunkId("c_tie_a")]);
  });

  test("degraded mode falls back to SQLite Float32Array scan honoring kind filter and recovers after delete <= 75%", async () => {
    const dim = 8;
    const perChunkBytes = estimateVectorEntryBytes(dim * 4);
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-degraded-fallback-",
      embeddingProvider: {
        providerName: "openai",
        model: "deg-8d",
        embed: () => Promise.resolve([1, 0, 0, 0, 0, 0, 0, 0]),
        embedMany: (texts) => Promise.resolve(texts.map(() => [1, 0, 0, 0, 0, 0, 0, 0])),
      },
    });
    const owner = makeOwnerPrincipal();
    const docArticle = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Fallback Article",
      contentMarkdown: "quantum fallback article body",
    });
    const docOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Fallback Outline",
      contentMarkdown: "",
    });
    await instance.services.semanticSearch.indexDocument(docArticle);
    await instance.services.semanticSearch.indexDocument(docOutline, []);
    await instance.services.semanticSearch.drainPendingJobs();

    // Force degraded slot on a tight budget index.
    const smallIndex = new CompactVectorIndex({ maxBudgetBytes: perChunkBytes });
    const count = await instance.kernel.searchRag.countEntityChunkVectors(owner.workspaceId, {
      modelKey: "openai:deg-8d",
      dimensions: dim,
      includeSystem: false,
    });
    expect(count).toBeGreaterThanOrEqual(2);
    smallIndex.markOverBudgetDegraded(
      owner.workspaceId,
      "openai:deg-8d",
      dim,
      "pre_hydrate_over_budget",
      count * perChunkBytes,
    );

    const { executeSqlPushdownChunkSearch } = await import("./chunk-query.ts");
    const { LocalEmbeddingProvider } = await import("./embedding-providers.ts");
    const articleHits = await executeSqlPushdownChunkSearch({
      kernel: instance.kernel,
      vectorIndex: smallIndex,
      embedder: {
        providerName: "openai",
        model: "deg-8d",
        embed: () => Promise.resolve([1, 0, 0, 0, 0, 0, 0, 0]),
      },
      fallbackProvider: new LocalEmbeddingProvider(),
      principal: owner,
      input: { q: "quantum fallback", mode: "hybrid", kind: "article", limit: 10 },
      indexEntity: (ws, target) => instance.services.semanticSearch.indexEntity(ws, target),
    });
    expect(articleHits.some((h) => h.entityId === docArticle.id)).toBe(true);
    expect(articleHits.some((h) => h.entityId === docOutline.id)).toBe(false);

    // Pre-cancelled AbortSignal stops degraded SQLite scan cleanly.
    const ac = new AbortController();
    ac.abort();
    const abortedHits = await executeSqlPushdownChunkSearch({
      kernel: instance.kernel,
      vectorIndex: smallIndex,
      embedder: {
        providerName: "openai",
        model: "deg-8d",
        embed: () => Promise.resolve([1, 0, 0, 0, 0, 0, 0, 0]),
      },
      fallbackProvider: new LocalEmbeddingProvider(),
      principal: owner,
      input: { q: "quantum fallback", mode: "semantic", limit: 10, signal: ac.signal },
      indexEntity: (ws, target) => instance.services.semanticSearch.indexEntity(ws, target),
    });
    expect(abortedHits).toEqual([]);

    // Explicit empty allow-slices must fail closed even on a healthy, populated index.
    const healthyIndex = new CompactVectorIndex({ maxBudgetBytes: perChunkBytes * 10 });
    await healthyIndex.upsertDocumentEntries(
      owner.workspaceId,
      "openai:deg-8d",
      dim,
      docArticle.id,
      [
        {
          chunk: {
            id: asEntityChunkId("chk_healthy_1"),
            entityType: "document",
            entityId: docArticle.id,
            scopeRootType: "document",
            scopeRootId: docArticle.id,
            spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
            trustTier: "owner_authored",
            updatedAt: new Date().toISOString(),
          },
          kind: "article",
          tags: [],
          vector: [1, 0, 0, 0, 0, 0, 0, 0],
        },
      ],
    );
    const baselineHits = await healthyIndex.searchChunks({
      workspaceId: owner.workspaceId,
      modelKey: "openai:deg-8d",
      dimensions: dim,
      mode: "semantic",
      queryText: "quantum",
      queryVector: [1, 0, 0, 0, 0, 0, 0, 0],
      authorizedEntityKeys: [`document:${docArticle.id}`],
      limit: 10,
    });
    expect(baselineHits).toHaveLength(1);
    const emptySpaceHits = await healthyIndex.searchChunks({
      workspaceId: owner.workspaceId,
      modelKey: "openai:deg-8d",
      dimensions: dim,
      mode: "semantic",
      queryText: "quantum",
      queryVector: [1, 0, 0, 0, 0, 0, 0, 0],
      authorizedEntityKeys: [`document:${docArticle.id}`],
      spaceIds: [],
      limit: 10,
    });
    expect(emptySpaceHits).toEqual([]);
    const emptyTrustHits = await healthyIndex.searchChunks({
      workspaceId: owner.workspaceId,
      modelKey: "openai:deg-8d",
      dimensions: dim,
      mode: "semantic",
      queryText: "quantum",
      queryVector: [1, 0, 0, 0, 0, 0, 0, 0],
      authorizedEntityKeys: [`document:${docArticle.id}`],
      allowedTrustTiers: [],
      limit: 10,
    });
    expect(emptyTrustHits).toEqual([]);

    // Deleting chunks down to <= 75% of budget clears degraded mode.
    const recovered = smallIndex.reconcileDegradedBudget(
      owner.workspaceId,
      "openai:deg-8d",
      dim,
      0,
    );
    expect(recovered).toBe(true);
    expect(smallIndex.isOverBudgetDegraded(owner.workspaceId, "openai:deg-8d", dim)).toBe(false);
  });

  test("createInkadeApp wires memoryProfile defaults into CompactVectorIndex and CentroidLruCache with explicit overrides", () => {
    const micro = resolveMemoryProfile({ profile: "micro" });
    const appFromProfile = createInkadeApp({
      dbPath: ":memory:",
      localAutoAuth: true,
      useInlineMigrations: true,
      memoryProfile: micro,
    });
    try {
      expect(appFromProfile.services.vectorIndex.maxBudgetBytes).toBe(
        micro.vectorIndexBudgetBytes,
      );
      const cache: unknown = Reflect.get(appFromProfile.services.semanticSearch, "centroidCache");
      const updateEntry = Reflect.get(cache as object, "updateEntry") as (
        ws: typeof DEFAULT_WORKSPACE_ID,
        model: string,
        docId: ReturnType<typeof asDocumentId>,
        entry: { updatedAt: string; vector: number[] },
      ) => void;
      for (let i = 0; i < micro.centroidCacheMaxEntries + 5; i += 1) {
        updateEntry.call(cache, DEFAULT_WORKSPACE_ID, "local:p", asDocumentId(`doc_mc_${i}`), {
          updatedAt: "t1",
          vector: [1, 0],
        });
      }
      expect(Reflect.get(cache as object, "size")).toBe(micro.centroidCacheMaxEntries);
    } finally {
      appFromProfile.close();
    }

    const appOverride = createInkadeApp({
      dbPath: ":memory:",
      localAutoAuth: true,
      useInlineMigrations: true,
      memoryProfile: micro,
      vectorIndexBudgetBytes: 12_345_678,
      centroidCacheMaxEntries: 7,
    });
    try {
      expect(appOverride.services.vectorIndex.maxBudgetBytes).toBe(12_345_678);
      const cache: unknown = Reflect.get(appOverride.services.semanticSearch, "centroidCache");
      const updateEntry = Reflect.get(cache as object, "updateEntry") as (
        ws: typeof DEFAULT_WORKSPACE_ID,
        model: string,
        docId: ReturnType<typeof asDocumentId>,
        entry: { updatedAt: string; vector: number[] },
      ) => void;
      for (let i = 0; i < 12; i += 1) {
        updateEntry.call(cache, DEFAULT_WORKSPACE_ID, "local:ov", asDocumentId(`doc_ov_${i}`), {
          updatedAt: "t1",
          vector: [1, 0],
        });
      }
      expect(Reflect.get(cache as object, "size")).toBe(7);
    } finally {
      appOverride.close();
    }
  });

  test("enforces exact byte boundaries, missing/healthy reconcile guards, mid-rebuild eviction/degrade, and searchChunks slot guards", async () => {
    const dim = 4;
    const perChunkBytes = estimateVectorEntryBytes(dim * 4);
    const exactIndex = new CompactVectorIndex({ maxBudgetBytes: perChunkBytes * 2, maxTotalChunks: 1 });
    const ws = "ws_mut_exact" as typeof DEFAULT_WORKSPACE_ID;

    // L315: missing slot and healthy (non-degraded) slot must both return false without throwing.
    expect(exactIndex.reconcileDegradedBudget(ws, "local:missing", dim, 0)).toBe(false);
    expect(
      await exactIndex.replaceWorkspaceIndex(ws, "local:m", dim, [
        makeEntry({ chunkId: "chk_e1", entityId: "doc_e1" }),
      ]),
    ).toBe(true);
    expect(exactIndex.reconcileDegradedBudget(ws, "local:m", dim, 0)).toBe(false);

    // L355: totalBytes === maxBudgetBytes with maxTotalChunks=1 must NOT degrade; it evicts oldest entity.
    await exactIndex.upsertEntityEntries(
      ws,
      "local:m",
      dim,
      { entityType: "document", entityId: "doc_e2" },
      [makeEntry({ chunkId: "chk_e2", entityId: "doc_e2" })],
    );
    expect(exactIndex.isOverBudgetDegraded(ws, "local:m", dim)).toBe(false);
    expect(exactIndex.getTotalIndexedChunks()).toBe(1);

    // L564: stagingBucket.estBytes === maxBudgetBytes must succeed (strict `>`, not `>=`).
    const exactReplace = new CompactVectorIndex({ maxBudgetBytes: perChunkBytes * 2 });
    expect(
      await exactReplace.replaceWorkspaceIndex(ws, "local:m", dim, [
        makeEntry({ chunkId: "chk_x1", entityId: "doc_x1" }),
        makeEntry({ chunkId: "chk_x2", entityId: "doc_x2" }),
      ]),
    ).toBe(true);
    expect(exactReplace.isOverBudgetDegraded(ws, "local:m", dim)).toBe(false);

    // L530: slot cleared while a second rebuild waits on rebuildTail must return false and stay cleared.
    const rebuildIndex = new CompactVectorIndex();
    const p1 = rebuildIndex.replaceWorkspaceIndex(ws, "local:reb", dim, [
      makeEntry({ chunkId: "chk_r1", entityId: "doc_r1" }),
    ]);
    const p2 = rebuildIndex.replaceWorkspaceIndex(ws, "local:reb", dim, [
      makeEntry({ chunkId: "chk_r2", entityId: "doc_r2" }),
    ]);
    rebuildIndex.clearAll();
    const [, r2] = await Promise.all([p1, p2]);
    expect(r2).toBe(false);
    expect(rebuildIndex.hasAnyHydratedForModel(ws, "local:reb")).toBe(false);

    // L579: slot degraded after staging finishes but before opTail commits must return false.
    const opTailIndex = new CompactVectorIndex();
    await opTailIndex.replaceWorkspaceIndex(ws, "local:tail", dim, [
      makeEntry({ chunkId: "chk_t0", entityId: "doc_t0" }),
    ]);
    const tailSlot = getInternalSlots(opTailIndex).get(`${ws}::local:tail::${dim}`)!;
    let releaseOpTail!: () => void;
    tailSlot.opTail = new Promise<void>((resolve) => {
      releaseOpTail = resolve;
    });
    const rebuildWaitingOnOp = opTailIndex.replaceWorkspaceIndex(ws, "local:tail", dim, [
      makeEntry({ chunkId: "chk_t1", entityId: "doc_t1" }),
    ]);
    try {
      for (let i = 0; i < 50 && tailSlot.stagingBytes === 0; i += 1) {
        await Bun.sleep(1);
      }
      expect(tailSlot.stagingBytes).toBeGreaterThan(0);
      opTailIndex.markOverBudgetDegraded(ws, "local:tail", dim, "write_over_budget", 999);
    } finally {
      releaseOpTail();
    }
    expect(await rebuildWaitingOnOp).toBe(false);
    expect(opTailIndex.isOverBudgetDegraded(ws, "local:tail", dim)).toBe(true);

    // L781: missing slot, degraded slot, and mismatched query dimension must all return [].
    expect(
      await opTailIndex.searchChunks({
        workspaceId: ws,
        modelKey: "local:nonexistent",
        dimensions: dim,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", "doc_t0")],
        limit: 5,
      }),
    ).toEqual([]);
    expect(
      await opTailIndex.searchChunks({
        workspaceId: ws,
        modelKey: "local:tail",
        dimensions: dim,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0, 0, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", "doc_t0")],
        limit: 5,
      }),
    ).toEqual([]);
    expect(
      await exactReplace.searchChunks({
        workspaceId: ws,
        modelKey: "local:m",
        dimensions: dim,
        mode: "semantic",
        queryText: "",
        queryVector: [1, 0],
        authorizedEntityKeys: [formatVectorEntityKey("document", "doc_x1")],
        limit: 5,
      }),
    ).toEqual([]);
  });
});
