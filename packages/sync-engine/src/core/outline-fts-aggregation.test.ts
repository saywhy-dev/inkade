import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  SYNC_SCHEMA_VERSION,
} from "@inkade/core";
import {
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import { applyHydratedPullBatch, hydratePullEntries, MAX_OUTLINE_FTS_BYTES } from "./engine-pull-apply.ts";
import { EngineTimerController } from "./engine-timers.ts";

const SPC_ID = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const DOC_OUTLINE = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FO1");
const NOD_1 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FN1");
const NOD_2 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FN2");
const NOW_ISO = "2026-12-19T00:00:00.000Z";

function createBunExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
  };
}

function makeTestContext(db: Database) {
  const executor = createBunExecutor(db);
  const replicaStore = new SqliteReplicaStore(executor, "ns_outline_fts");
  const outboxStore = new SqliteOutboxStore(executor, "ns_outline_fts");
  const searchIndex = new SqliteFtsSearchIndex(executor);
  const timers = new EngineTimerController();
  const ctx = createEngineContext(
    {
      namespace: "ns_outline_fts",
      replicaStore,
      outboxStore,
      searchIndex,
      namespaceProtocolVersion: SYNC_SCHEMA_VERSION,
      transport: {
        push: () => Promise.reject(new Error("unused")),
        pull: () => Promise.reject(new Error("unused")),
        checksums: () => Promise.reject(new Error("unused")),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
    },
    timers,
    {
      serializeOutboxOp: (fn) => fn(),
      refreshState: () => Promise.resolve(),
      flushLocalDraftsNow: () => Promise.resolve(),
      enqueueMutation: () => Promise.reject(new Error("unused")),
      syncNow: () => Promise.resolve(),
      getLocalDraftCompatibilityInfos: () => [],
    },
  );
  return { ctx, executor, replicaStore, searchIndex };
}

describe("engine-pull-apply offline outline_node FTS5 aggregation", () => {
  test("aggregates outline nodes into FTS5, honors scopeRootId tombstones, ignores stale tombstones, and caps UTF-8 at 64 KiB", async () => {
    const db = new Database(":memory:");
    const { ctx, searchIndex } = makeTestContext(db);
    try {
      // 1) Initial pull: outline doc + two nodes
      const batch1 = await hydratePullEntries(ctx, [
        {
          op: "put",
          entityType: "document",
          entityId: DOC_OUTLINE,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 1,
          data: {
            id: DOC_OUTLINE,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "user",
            title: "Architecture Spec",
            contentMarkdown: "",
            contentText: "",
            tags: ["spec"],
            version: 1,
            updatedAt: NOW_ISO,
          },
        },
        {
          op: "put",
          entityType: "outline_node",
          entityId: NOD_1,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 2,
          data: {
            id: NOD_1,
            documentId: DOC_OUTLINE,
            orderKey: "a0",
            contentMarkdown: "quantum compiler invariant",
            contentText: "quantum compiler invariant",
            noteMarkdown: "alpha footnote",
            noteText: "alpha footnote",
            deletedAt: null,
          },
        },
        {
          op: "put",
          entityType: "outline_node",
          entityId: NOD_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 3,
          data: {
            id: NOD_2,
            documentId: DOC_OUTLINE,
            orderKey: "a1",
            contentMarkdown: "ephemeral obsidian bullet",
            contentText: "ephemeral obsidian bullet",
            deletedAt: null,
          },
        },
      ]);
      await applyHydratedPullBatch(ctx, batch1);

      expect((await searchIndex.searchEnriched("quantum"))[0]?.id).toBe(DOC_OUTLINE);
      expect((await searchIndex.searchEnriched("obsidian"))[0]?.id).toBe(DOC_OUTLINE);

      // 2) Stale tombstone (syncSeq=2 < existing 3) must NOT drop NOD_2 from FTS5
      const staleBatch = await hydratePullEntries(ctx, [
        {
          op: "del",
          entityType: "outline_node",
          entityId: NOD_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 2,
        },
      ]);
      await applyHydratedPullBatch(ctx, staleBatch);
      expect((await searchIndex.searchEnriched("obsidian"))[0]?.id).toBe(DOC_OUTLINE);

      // 3) Current tombstone with scopeRootId removes deleted node text while preserving sibling
      const delBatch = await hydratePullEntries(ctx, [
        {
          op: "del",
          entityType: "outline_node",
          entityId: NOD_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 4,
        },
      ]);
      await applyHydratedPullBatch(ctx, delBatch);
      expect(await searchIndex.searchEnriched("obsidian")).toHaveLength(0);
      expect((await searchIndex.searchEnriched("quantum"))[0]?.id).toBe(DOC_OUTLINE);

      // 4) Large CJK content is truncated safely at <= 64 KiB UTF-8 bytes
      const hugeText = "架".repeat(30_000); // 90,000 UTF-8 bytes
      const hugeBatch = await hydratePullEntries(ctx, [
        {
          op: "put",
          entityType: "outline_node",
          entityId: NOD_1,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 5,
          data: {
            id: NOD_1,
            documentId: DOC_OUTLINE,
            orderKey: "a0",
            contentMarkdown: hugeText,
            contentText: hugeText,
            deletedAt: null,
          },
        },
      ]);
      const aggregated = hugeBatch.searchUpserts.find((d) => d.id === DOC_OUTLINE)?.contentText ?? "";
      expect(new TextEncoder().encode(aggregated).byteLength).toBeLessThanOrEqual(
        MAX_OUTLINE_FTS_BYTES,
      );
      expect(aggregated.length).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });
});
