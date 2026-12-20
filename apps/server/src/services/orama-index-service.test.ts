import { describe, expect, test } from "bun:test";
import { insertMultiple } from "@orama/orama";
import { asDocumentId, asEntityChunkId, asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { OramaIndexService, type OramaChunkEntry } from "./orama-index-service.ts";
import {
  createChunkOramaDb,
  formatOramaEntityKey,
  toOramaDocShape,
} from "./semantic/orama-schema.ts";

function makeEntry(params: {
  readonly chunkId: string;
  readonly entityId: string;
  readonly title: string;
  readonly contentText: string;
  readonly vector?: readonly number[] | undefined;
}): OramaChunkEntry {
  return {
    chunk: {
      id: asEntityChunkId(params.chunkId),
      workspaceId: DEFAULT_WORKSPACE_ID,
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      scopeRootType: "document",
      scopeRootId: params.entityId,
      entityType: "document",
      entityId: params.entityId,
      chunkIndex: 0,
      headingPath: null,
      contentText: params.contentText,
      snippet: params.contentText.slice(0, 80),
      tokenCount: 10,
      contentHash: `hash_${params.chunkId}`,
      trustTier: "owner_authored",
      trashedAt: null,
      updatedAt: "2026-12-20T00:00:00.000Z",
    },
    title: params.title,
    kind: "article",
    tags: ["orama-test"],
    vector: params.vector ?? [1, 0, 0, 0],
  };
}

describe("OramaIndexService duplicate & recovery guarantees", () => {
  const modelKey = "local:test";
  const dim = 4;

  test("deduplicates repeated chunk IDs inside upsertEntityEntries and replaceWorkspaceIndex", async () => {
    const orama = new OramaIndexService();
    const docId = asDocumentId("doc_dup_1");
    const first = makeEntry({ chunkId: "chk_same", entityId: docId, title: "Old Title", contentText: "stale alpha" });
    const latest = makeEntry({ chunkId: "chk_same", entityId: docId, title: "New Title", contentText: "fresh omega" });

    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docId, [first, latest]);
    const hitsAfterUpsert = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "omega",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docId)],
      limit: 5,
    });
    expect(hitsAfterUpsert).toHaveLength(1);
    expect(hitsAfterUpsert[0]?.title).toBe("New Title");

    await orama.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, dim, [first, latest]);
    const hitsAfterReplace = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "omega",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docId)],
      limit: 5,
    });
    expect(hitsAfterReplace).toHaveLength(1);
    expect(hitsAfterReplace[0]?.title).toBe("New Title");
  });

  test("detaches colliding chunk IDs moved across entities without DOCUMENT_ALREADY_EXISTS", async () => {
    const orama = new OramaIndexService();
    const docA = asDocumentId("doc_owner_a");
    const docB = asDocumentId("doc_owner_b");
    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docA, [
      makeEntry({ chunkId: "chk_shared", entityId: docA, title: "Owner A", contentText: "sharedtoken a" }),
    ]);
    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docB, [
      makeEntry({ chunkId: "chk_shared", entityId: docB, title: "Owner B", contentText: "sharedtoken b" }),
    ]);

    const hitsA = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "sharedtoken",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docA)],
      limit: 5,
    });
    const hitsB = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "sharedtoken",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docB)],
      limit: 5,
    });
    expect(hitsA).toHaveLength(0);
    expect(hitsB.map((h) => h.entityId)).toEqual([docB]);

    // Removing the previous owner must not drop the chunk reassigned to docB.
    await orama.removeDocument(DEFAULT_WORKSPACE_ID, docA);
    const hitsBAfterRemoveA = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "sharedtoken",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docB)],
      limit: 5,
    });
    expect(hitsBAfterRemoveA.map((h) => h.entityId)).toEqual([docB]);

    // Removing docA when chunkIdToEntityKey points to docB must preserve docB's ownership mapping.
    const ownerSlots = (orama as unknown as {
      slots: Map<string, { liveBucket: { entityChunkIds: Map<string, string[]>; chunkIdToEntityKey: Map<string, string> } }>;
    }).slots;
    const ownerSlot = [...ownerSlots.values()][0]!;
    ownerSlot.liveBucket.entityChunkIds.set(formatOramaEntityKey("document", docA), ["chk_shared"]);
    await orama.removeDocument(DEFAULT_WORKSPACE_ID, docA);
    expect(ownerSlot.liveBucket.chunkIdToEntityKey.get("chk_shared")).toBe(
      formatOramaEntityKey("document", docB),
    );
  });

  test("recovers from pre-existing untracked orphaned chunk IDs in Orama db", async () => {
    const orama = new OramaIndexService();
    const docId = asDocumentId("doc_orphan_recover");
    const entry = makeEntry({
      chunkId: "chk_orphan_1",
      entityId: docId,
      title: "Recovered",
      contentText: "orphanrecovertoken",
    });
    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docId, [entry]);

    // Simulate a prior half-failed insert where Orama holds the chunk ID but entityChunkIds dropped it.
    const internalSlots = (orama as unknown as {
      slots: Map<string, { liveBucket: { db: Parameters<typeof insertMultiple>[0]; entityChunkIds: Map<string, string[]>; chunkIdToEntityKey: Map<string, string> } }>;
    }).slots;
    const slot = [...internalSlots.values()][0]!;
    slot.liveBucket.entityChunkIds.clear();
    slot.liveBucket.chunkIdToEntityKey.clear();

    const updated = makeEntry({
      chunkId: "chk_orphan_1",
      entityId: docId,
      title: "Recovered V2",
      contentText: "orphanrecovertoken v2",
    });
    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docId, [updated]);
    const hits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "orphanrecovertoken",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docId)],
      limit: 5,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.title).toBe("Recovered V2");

    // Also test direct orphan injection inside Orama DB followed by batched insert (> 50 chunks)
    const bigEntries = Array.from({ length: 120 }, (_, i) =>
      makeEntry({
        chunkId: `chk_big_${i}`,
        entityId: "doc_big_orama",
        title: `Big ${i}`,
        contentText: `bigoramatoken item${i}`,
      }),
    );
    await insertMultiple(slot.liveBucket.db, [toOramaDocShape(bigEntries[55]!)], 1);
    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, asDocumentId("doc_big_orama"), bigEntries);
    await orama.removeDocument(DEFAULT_WORKSPACE_ID, asDocumentId("doc_big_orama"));
    const afterRemove = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "bigoramatoken",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", "doc_big_orama")],
      limit: 5,
    });
    expect(afterRemove).toHaveLength(0);
  });

  test("tracks hydration state, retains sibling chunks on cross-owner detach, and evicts stale dimension slots", async () => {
    const orama = new OramaIndexService();
    const docA = asDocumentId("doc_keep_sibling");
    const docB = asDocumentId("doc_take_one");
    expect(orama.hasAnyHydratedForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBe(false);
    expect(orama.getActiveDimensionsForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBeNull();

    await orama.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, dim, [
      makeEntry({ chunkId: "chk_keep_1", entityId: docA, title: "Keep 1", contentText: "keepone alpha" }),
      makeEntry({ chunkId: "chk_move_2", entityId: docA, title: "Move 2", contentText: "movetwo beta" }),
    ]);
    expect(orama.hasAnyHydratedForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBe(true);
    expect(orama.hasAnyHydratedForModel(DEFAULT_WORKSPACE_ID, "local:other")).toBe(false);
    expect(orama.getActiveDimensionsForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBe(dim);

    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, dim, docB, [
      makeEntry({ chunkId: "chk_move_2", entityId: docB, title: "Moved to B", contentText: "movetwo gamma" }),
    ]);
    const docAHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "keepone",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docA)],
      limit: 5,
    });
    expect(docAHits.map((h) => h.chunkId)).toEqual([asEntityChunkId("chk_keep_1")]);
    // Removing docA must purge its remaining sibling chunk (catches inverted detach filter).
    await orama.removeDocument(DEFAULT_WORKSPACE_ID, docA);
    const docAAfterRemove = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "keepone",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docA)],
      limit: 5,
    });
    expect(docAAfterRemove).toHaveLength(0);

    // Replacing model in one workspace must not evict another workspace's slot.
    const otherWs = "ws_other_isolation" as typeof DEFAULT_WORKSPACE_ID;
    await orama.replaceWorkspaceIndex(otherWs, "local:keep", dim, [
      { ...makeEntry({ chunkId: "chk_other_ws", entityId: docA, title: "OtherWS", contentText: "otherws" }), chunk: { ...makeEntry({ chunkId: "chk_other_ws", entityId: docA, title: "OtherWS", contentText: "otherws" }).chunk, workspaceId: otherWs } },
    ]);
    await orama.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:new", dim, []);
    expect(orama.hasAnyHydratedForModel(otherWs, "local:keep")).toBe(true);
    expect(orama.getActiveDimensionsForModel(otherWs, "local:keep")).toBe(dim);
    expect(orama.getActiveDimensionsForModel(otherWs, "local:missing")).toBeNull();
    expect(orama.hasAnyHydratedForModel(DEFAULT_WORKSPACE_ID, modelKey)).toBe(false);

    // Changing vector dimensions removes the entity from the stale slot without crashing.
    const docC = asDocumentId("doc_dim_switch");
    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, 4, docC, [
      makeEntry({ chunkId: "chk_dim_4", entityId: docC, title: "Dim4", contentText: "dimswitchtoken old", vector: [1, 0, 0, 0] }),
    ]);
    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, 6, docC, [
      makeEntry({ chunkId: "chk_dim_6", entityId: docC, title: "Dim6", contentText: "dimswitchtoken new", vector: [1, 0, 0, 0, 0, 0] }),
    ]);
    const staleDimHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: 4,
      mode: "keyword",
      queryText: "dimswitchtoken",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docC)],
      limit: 5,
    });
    expect(staleDimHits).toHaveLength(0);
    const freshDimHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: 6,
      mode: "keyword",
      queryText: "dimswitchtoken",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docC)],
      limit: 5,
    });
    expect(freshDimHits.map((h) => h.chunkId)).toEqual([asEntityChunkId("chk_dim_6")]);

    // Non-duplicate Orama errors must propagate and leave entityChunkIds empty (not stale).
    let caughtBadTitle: unknown = null;
    try {
      await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, "local:err", 4, docC, [
        { ...makeEntry({ chunkId: "chk_bad", entityId: docC, title: "Bad", contentText: "bad" }), title: 123 as unknown as string },
      ]);
    } catch (err) {
      caughtBadTitle = err;
    }
    expect(caughtBadTitle).toBeInstanceOf(Error);
    const errSlots = (orama as unknown as {
      slots: Map<string, { liveBucket: { entityChunkIds: Map<string, string[]>; lastUsedAt?: number }; lastUsedAt: number }>;
    }).slots;
    const errSlot = errSlots.get(`${DEFAULT_WORKSPACE_ID}::local:err::4`);
    expect(errSlot?.liveBucket.entityChunkIds.has(formatOramaEntityKey("document", docC))).toBe(false);

    // Same modelKey + same docId in a different workspace must NOT be evicted on dimension switch.
    const sameIdOtherWs = "ws_same_id_other" as typeof DEFAULT_WORKSPACE_ID;
    const baseOtherEntry = makeEntry({ chunkId: "chk_ws_same", entityId: docC, title: "KeepWS", contentText: "keepwsmatch", vector: [1, 0, 0, 0] });
    await orama.upsertDocumentEntries(sameIdOtherWs, modelKey, 4, docC, [
      { ...baseOtherEntry, chunk: { ...baseOtherEntry.chunk, workspaceId: sameIdOtherWs } },
    ]);
    await orama.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, modelKey, 8, docC, [
      makeEntry({ chunkId: "chk_ws_main_8", entityId: docC, title: "Main8", contentText: "keepwsmatch", vector: [1, 0, 0, 0, 0, 0, 0, 0] }),
    ]);
    const keptOtherWsHits = await orama.searchChunks({
      workspaceId: sameIdOtherWs,
      modelKey,
      dimensions: 4,
      mode: "keyword",
      queryText: "keepwsmatch",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docC)],
      limit: 5,
    });
    expect(keptOtherWsHits.map((h) => h.chunkId)).toEqual([asEntityChunkId("chk_ws_same")]);

    // Cold slot eviction caps total slots at 16 and breaks ties by picking the earliest-inserted slot.
    orama.clearAll();
    const tieSlots = (orama as unknown as {
      slots: Map<string, { liveBucket: { entityChunkIds: Map<string, string[]>; lastUsedAt?: number }; lastUsedAt: number }>;
    }).slots;
    for (let i = 0; i < 16; i += 1) {
      const ws = `ws_tie_${i}` as typeof DEFAULT_WORKSPACE_ID;
      await orama.replaceWorkspaceIndex(ws, "local:tie", 4, []);
      const slot = tieSlots.get(`${ws}::local:tie::4`);
      if (slot) slot.lastUsedAt = i <= 1 ? 10 : 100;
    }
    const wsTie16 = "ws_tie_16" as typeof DEFAULT_WORKSPACE_ID;
    await orama.replaceWorkspaceIndex(wsTie16, "local:tie", 4, []);
    expect(orama.hasAnyHydratedForModel("ws_tie_0" as typeof DEFAULT_WORKSPACE_ID, "local:tie")).toBe(false);
    expect(orama.hasAnyHydratedForModel("ws_tie_1" as typeof DEFAULT_WORKSPACE_ID, "local:tie")).toBe(true);
    expect(orama.hasAnyHydratedForModel(wsTie16, "local:tie")).toBe(true);

    // Inserting a brand-new 17th slot whose lastUsedAt is earlier than all existing slots must NOT evict itself.
    for (let i = 0; i < 16; i += 1) {
      const slot = [...tieSlots.values()][i];
      if (slot) slot.lastUsedAt = Date.now() + 60_000;
    }
    const oldestWs = "ws_oldest_keep" as typeof DEFAULT_WORKSPACE_ID;
    await orama.replaceWorkspaceIndex(oldestWs, "local:old_new", 4, []);
    expect(orama.hasAnyHydratedForModel(oldestWs, "local:old_new")).toBe(true);
    expect(tieSlots.size).toBe(16);
  });

  test("upsertEntityEntriesIfActive skips unhydrated buckets, writes hydrated ones, and evicts stale dims", async () => {
    const orama = new OramaIndexService();
    const docId = asDocumentId("doc_lazy_skip");
    const entry = makeEntry({ chunkId: "chk_lazy", entityId: docId, title: "Lazy", contentText: "lazyskip" });

    const wroteUnhydrated = await orama.upsertEntityEntriesIfActive(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      dim,
      { entityType: "document", entityId: docId },
      [entry],
    );
    expect(wroteUnhydrated).toBe(false);
    const slotsMap = (orama as unknown as {
      slots: Map<string, { liveBucket: unknown; activeRebuildBuffers: Set<unknown> }>;
    }).slots;
    expect(slotsMap.size).toBe(0);

    // Hydrate a 4-dim bucket, then update on 6-dim via IfActive -> stale 4-dim entry is evicted, 6-dim stays unallocated.
    await orama.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, 4, [entry]);
    const wroteOtherDim = await orama.upsertEntityEntriesIfActive(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      6,
      { entityType: "document", entityId: docId },
      [makeEntry({ chunkId: "chk_lazy_6", entityId: docId, title: "Lazy6", contentText: "lazyskip6", vector: [1, 0, 0, 0, 0, 0] })],
    );
    expect(wroteOtherDim).toBe(false);
    expect(orama.isBucketHydrated(DEFAULT_WORKSPACE_ID, modelKey, 6)).toBe(false);
    const oldDimHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: 4,
      mode: "keyword",
      queryText: "lazyskip",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docId)],
      limit: 5,
    });
    expect(oldDimHits).toHaveLength(0);

    // Active hydrated bucket accepts IfActive upserts.
    const wroteHydrated = await orama.upsertEntityEntriesIfActive(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      4,
      { entityType: "document", entityId: docId },
      [entry],
    );
    expect(wroteHydrated).toBe(true);
    const hydratedHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: 4,
      mode: "keyword",
      queryText: "lazyskip",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", docId)],
      limit: 5,
    });
    expect(hydratedHits).toHaveLength(1);
  });

  test("searchChunks reads liveBucket immediately without blocking behind stalled opTail writes", async () => {
    const orama = new OramaIndexService();
    const docId = asDocumentId("doc_read_fast");
    await orama.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, dim, [
      makeEntry({ chunkId: "chk_fast", entityId: docId, title: "Fast Read", contentText: "fastreadneedle" }),
    ]);
    const internalSlots = (orama as unknown as {
      slots: Map<string, { opTail: Promise<void> }>;
    }).slots;
    const slot = internalSlots.get(`${DEFAULT_WORKSPACE_ID}::${modelKey}::${dim}`)!;
    let releaseTail!: () => void;
    slot.opTail = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    try {
      const searchResult = await Promise.race([
        orama.searchChunks({
          workspaceId: DEFAULT_WORKSPACE_ID,
          modelKey,
          dimensions: dim,
          mode: "keyword",
          queryText: "fastreadneedle",
          queryVector: [],
          authorizedEntityKeys: [formatOramaEntityKey("document", docId)],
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

  test("Orama CJK tokenizer normalizationCache is bounded", () => {
    const db = createChunkOramaDb(dim) as unknown as {
      tokenizer: { normalizationCache: Map<string, string> };
    };
    const cache = db.tokenizer.normalizationCache;
    for (let i = 0; i < 12_000; i += 1) {
      cache.set(`tok_${i}`, `norm_${i}`);
    }
    expect(cache.size).toBeLessThanOrEqual(8_192);
  });
});
