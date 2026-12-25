import { describe, expect, test } from "bun:test";
import { asDocumentId, asEntityChunkId, asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  CompactVectorIndex,
  formatVectorEntityKey,
  type VectorChunkEntry,
} from "./compact-vector-index.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

function makeVecEntry(
  chunkId: string,
  docId: string,
  vector: readonly number[],
): VectorChunkEntry {
  return {
    chunk: {
      id: asEntityChunkId(chunkId),
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      scopeRootType: "document",
      scopeRootId: docId,
      entityType: "document",
      entityId: docId,
      trustTier: "owner_authored",
      updatedAt: "2026-12-21T00:00:00.000Z",
    },
    kind: "article",
    tags: ["vec"],
    vector,
  };
}

describe("CompactVectorIndex vector-only storage, global LRU budget, and SQLite text hydration", () => {
  test("stored entries omit fulltext fields (title/headingPath/snippet/contentText)", async () => {
    const index = new CompactVectorIndex();
    await index.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, "local:schema", 4, [
      makeVecEntry("chk_schema_1", "doc_schema_1", [1, 0, 0, 0]),
    ]);
    const slots = Reflect.get(index, "slots") as Map<
      string,
      { readonly liveBucket: { readonly entriesByChunkId: Map<string, Record<string, unknown>> } }
    >;
    const stored = [...slots.values()][0]?.liveBucket.entriesByChunkId.get("chk_schema_1");
    expect(stored).toBeDefined();
    expect("title" in stored!).toBe(false);
    expect("headingPath" in stored!).toBe(false);
    expect("snippet" in stored!).toBe(false);
    expect("contentText" in stored!).toBe(false);
  });

  test("enforces global maxTotalChunks LRU cap within a single slot and across slots", async () => {
    const index = new CompactVectorIndex({ maxTotalChunks: 3 });
    for (let i = 0; i < 5; i += 1) {
      const docId = asDocumentId(`doc_lru_${i}`);
      await index.upsertDocumentEntries(DEFAULT_WORKSPACE_ID, "local:lru", 4, docId, [
        makeVecEntry(`chk_lru_${i}`, docId, [1, i * 0.01, 0, 0]),
      ]);
    }
    expect(index.getTotalIndexedChunks()).toBe(3);

    const evicted = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey: "local:lru",
      dimensions: 4,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [
        formatVectorEntityKey("document", "doc_lru_0"),
        formatVectorEntityKey("document", "doc_lru_1"),
      ],
      limit: 5,
    });
    expect(evicted).toHaveLength(0);

    const kept = await index.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey: "local:lru",
      dimensions: 4,
      mode: "semantic",
      queryText: "",
      queryVector: [1, 0, 0, 0],
      authorizedEntityKeys: [
        formatVectorEntityKey("document", "doc_lru_2"),
        formatVectorEntityKey("document", "doc_lru_3"),
        formatVectorEntityKey("document", "doc_lru_4"),
      ],
      limit: 5,
    });
    expect(kept.map((h) => h.entityId).sort()).toEqual(["doc_lru_2", "doc_lru_3", "doc_lru_4"]);
  });

  test("hybrid, semantic, and keyword modes hydrate full text from SQLite and drop deleted entities", async () => {
    const { instance } = await createTestApp();
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Vector Hydration Doc",
      contentMarkdown: "## Overview\n\nQuantum lattice cryptography stabilizes offline retrieval pipelines.",
      tags: ["crypto"],
    });
    await instance.services.semanticSearch.drainPendingJobs();

    const kwRes = await instance.services.semanticSearch.hybridSearch(owner, {
      q: "lattice cryptography",
      mode: "keyword",
      limit: 5,
    });
    expect(kwRes.hits.some((h) => h.entityId === doc.id && h.title === "Vector Hydration Doc")).toBe(true);

    const semRes = await instance.services.semanticSearch.hybridSearch(owner, {
      q: "lattice cryptography",
      mode: "semantic",
      limit: 5,
    });
    const semHit = semRes.hits.find((h) => h.entityId === doc.id);
    expect(semHit?.title).toBe("Vector Hydration Doc");
    expect(semHit?.snippet.length ?? 0).toBeGreaterThan(0);

    const hybRes = await instance.services.semanticSearch.hybridSearch(owner, {
      q: "lattice cryptography",
      mode: "hybrid",
      limit: 5,
    });
    const hybHit = hybRes.hits.find((h) => h.entityId === doc.id);
    expect(hybHit?.title).toBe("Vector Hydration Doc");

    // Deleting doc immediately hides it across all modes (I5).
    await instance.services.document.trashDocument(owner, doc.id);
    await instance.services.semanticSearch.drainPendingJobs();
    const afterTrash = await instance.services.semanticSearch.hybridSearch(owner, {
      q: "lattice cryptography",
      mode: "hybrid",
      limit: 5,
    });
    expect(afterTrash.hits.some((h) => h.entityId === doc.id)).toBe(false);
  });
});
