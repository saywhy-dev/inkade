import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  LOCAL_SYNC_STORAGE_VERSION,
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
import {
  applySettledEntityToReplica,
  pruneDiscardedDailyAppendOptimistic,
} from "./rebase-replica.ts";

const SPC_ID = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const DOC_OUTLINE = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FO1");
const DOC_OUTLINE_2 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FO2");
const DOC_DAILY_CANON = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD1");
const DOC_DAILY_PLACEHOLDER = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FP1");
const NOD_1 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FN1");
const NOD_2 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FN2");
const NOD_3 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FN3");
const NOD_4 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FN4");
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
      namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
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

  test("hydratePullEntries emits searchDeletes for trashed/system_hidden outline parents, prevents same-page resurrection, and batches parent doc lookups", async () => {
    const db = new Database(":memory:");
    const { ctx, replicaStore, searchIndex } = makeTestContext(db);
    try {
      const seed = await hydratePullEntries(ctx, [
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
            title: "Alpha Outline",
            contentMarkdown: "",
            contentText: "",
            tags: [],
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
            contentText: "alpha_live_token",
            deletedAt: null,
          },
        },
        {
          op: "put",
          entityType: "document",
          entityId: DOC_OUTLINE_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE_2,
          syncSeq: 3,
          data: {
            id: DOC_OUTLINE_2,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "user",
            title: "Beta Outline",
            contentMarkdown: "",
            contentText: "",
            tags: [],
            version: 1,
            updatedAt: NOW_ISO,
          },
        },
        {
          op: "put",
          entityType: "outline_node",
          entityId: NOD_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE_2,
          syncSeq: 4,
          data: {
            id: NOD_2,
            documentId: DOC_OUTLINE_2,
            orderKey: "a0",
            contentText: "beta_live_token",
            deletedAt: null,
          },
        },
      ]);
      await applyHydratedPullBatch(ctx, seed);
      expect((await searchIndex.searchEnriched("alpha_live_token"))[0]?.id).toBe(DOC_OUTLINE);
      expect((await searchIndex.searchEnriched("beta_live_token"))[0]?.id).toBe(DOC_OUTLINE_2);

      // Multiple missing parent docs are fetched in a single batched getEntitiesByKeys call.
      const batchReadSpy = spyOn(replicaStore, "getEntitiesByKeys");
      const getEntitySpy = spyOn(replicaStore, "getEntity");
      const nodeUpdateBatch = await hydratePullEntries(ctx, [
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
            contentText: "alpha_batched_token",
            deletedAt: null,
          },
        },
        {
          op: "put",
          entityType: "outline_node",
          entityId: NOD_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE_2,
          syncSeq: 6,
          data: {
            id: NOD_2,
            documentId: DOC_OUTLINE_2,
            orderKey: "a0",
            contentText: "beta_batched_token",
            deletedAt: null,
          },
        },
      ]);
      expect(batchReadSpy).toHaveBeenCalledTimes(1);
      expect(getEntitySpy).toHaveBeenCalledTimes(0);
      batchReadSpy.mockRestore();
      getEntitySpy.mockRestore();
      await applyHydratedPullBatch(ctx, nodeUpdateBatch);
      expect((await searchIndex.searchEnriched("alpha_batched_token"))[0]?.id).toBe(DOC_OUTLINE);
      expect((await searchIndex.searchEnriched("beta_batched_token"))[0]?.id).toBe(DOC_OUTLINE_2);

      // Parent outline doc transitioning to trashedAt or system_hidden emits searchDeletes and omits searchUpserts.
      const hideBatch = await hydratePullEntries(ctx, [
        {
          op: "put",
          entityType: "document",
          entityId: DOC_OUTLINE,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 7,
          data: {
            id: DOC_OUTLINE,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "user",
            trashedAt: NOW_ISO,
            title: "Alpha Outline",
            contentMarkdown: "",
            contentText: "",
            tags: [],
            version: 2,
            updatedAt: NOW_ISO,
          },
        },
        {
          op: "put",
          entityType: "document",
          entityId: DOC_OUTLINE_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE_2,
          syncSeq: 8,
          data: {
            id: DOC_OUTLINE_2,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "system_hidden",
            title: "Beta Outline",
            contentMarkdown: "",
            contentText: "",
            tags: [],
            version: 2,
            updatedAt: NOW_ISO,
          },
        },
      ]);
      expect(hideBatch.searchDeletes).toContain(DOC_OUTLINE);
      expect(hideBatch.searchDeletes).toContain(DOC_OUTLINE_2);
      expect(hideBatch.searchUpserts.some((d) => d.id === DOC_OUTLINE)).toBe(false);
      expect(hideBatch.searchUpserts.some((d) => d.id === DOC_OUTLINE_2)).toBe(false);
      await applyHydratedPullBatch(ctx, hideBatch);
      expect(await searchIndex.searchEnriched("alpha_batched_token")).toHaveLength(0);
      expect(await searchIndex.searchEnriched("beta_batched_token")).toHaveLength(0);

      // Node put + live-then-delete on same page never resurrects deleted parent or trashed parent.
      const resurrectBatch = await hydratePullEntries(ctx, [
        {
          op: "put",
          entityType: "outline_node",
          entityId: NOD_1,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 9,
          data: {
            id: NOD_1,
            documentId: DOC_OUTLINE,
            orderKey: "a0",
            contentText: "never_resurrect_trashed",
            deletedAt: null,
          },
        },
        {
          op: "put",
          entityType: "document",
          entityId: DOC_DAILY_CANON,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_DAILY_CANON,
          syncSeq: 10,
          data: {
            id: DOC_DAILY_CANON,
            spaceId: SPC_ID,
            kind: "article",
            visibility: "user",
            title: "Ephemeral",
            contentMarkdown: "never_resurrect_deleted",
            contentText: "never_resurrect_deleted",
            tags: [],
            version: 1,
            updatedAt: NOW_ISO,
          },
        },
        {
          op: "del",
          entityType: "document",
          entityId: DOC_DAILY_CANON,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_DAILY_CANON,
          syncSeq: 11,
        },
      ]);
      expect(resurrectBatch.searchDeletes).toContain(DOC_OUTLINE);
      expect(resurrectBatch.searchDeletes).toContain(DOC_DAILY_CANON);
      expect(resurrectBatch.searchUpserts.some((d) => d.id === DOC_OUTLINE)).toBe(false);
      expect(resurrectBatch.searchUpserts.some((d) => d.id === DOC_DAILY_CANON)).toBe(false);
    } finally {
      db.close();
    }
  });

  test("replicaStore keeps outline FTS consistent in-tx with zero split-brain across optimistic writes, pagination orders, reparents, and hide transitions", async () => {
    const db = new Database(":memory:");
    const { replicaStore, searchIndex } = makeTestContext(db);
    try {
      // 1) Node-first write before parent exists -> no crash, indexed immediately once parent lands.
      await replicaStore.applyEntriesMonotonic([
        {
          key: `outline_node:${NOD_1}`,
          entityType: "outline_node",
          entityId: NOD_1,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 0,
          version: null,
          updatedAt: NOW_ISO,
          data: {
            id: NOD_1,
            documentId: DOC_OUTLINE,
            orderKey: "a0",
            contentText: "node_first_optimistic_token",
            deletedAt: null,
          },
        },
      ]);
      expect(await searchIndex.searchEnriched("node_first_optimistic_token")).toHaveLength(0);

      // Landing parent doc directly via replicaStore (NO searchIndex.upsertDocuments call!) indexes node immediately.
      await replicaStore.applyEntriesMonotonic([
        {
          key: `document:${DOC_OUTLINE}`,
          entityType: "document",
          entityId: DOC_OUTLINE,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 1,
          version: 1,
          updatedAt: NOW_ISO,
          data: {
            id: DOC_OUTLINE,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "user",
            title: "Optimistic Parent",
            contentMarkdown: "",
            contentText: "",
            tags: ["local"],
            version: 1,
            updatedAt: NOW_ISO,
          },
        },
      ]);
      expect((await searchIndex.searchEnriched("node_first_optimistic_token"))[0]?.id).toBe(
        DOC_OUTLINE,
      );

      // 2) Updating the parent outline doc alone (empty body) must NOT wipe existing node FTS text in-tx.
      await replicaStore.applyEntriesMonotonic([
        {
          key: `document:${DOC_OUTLINE}`,
          entityType: "document",
          entityId: DOC_OUTLINE,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 2,
          version: 2,
          updatedAt: NOW_ISO,
          data: {
            id: DOC_OUTLINE,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "user",
            title: "Renamed Parent",
            contentMarkdown: "",
            contentText: "",
            tags: ["local"],
            version: 2,
            updatedAt: NOW_ISO,
          },
        },
      ]);
      expect((await searchIndex.searchEnriched("node_first_optimistic_token"))[0]?.id).toBe(
        DOC_OUTLINE,
      );

      // 3) Local optimistic outline node edit updates parent FTS immediately without searchIndex call.
      await replicaStore.applyEntriesMonotonic([
        {
          key: `outline_node:${NOD_2}`,
          entityType: "outline_node",
          entityId: NOD_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE,
          syncSeq: 0,
          version: null,
          updatedAt: NOW_ISO,
          data: {
            id: NOD_2,
            documentId: DOC_OUTLINE,
            orderKey: "a1",
            contentText: "second_local_optimistic_token",
            deletedAt: null,
          },
        },
      ]);
      expect((await searchIndex.searchEnriched("second_local_optimistic_token"))[0]?.id).toBe(
        DOC_OUTLINE,
      );

      // 4) Reparenting NOD_2 to DOC_OUTLINE_2 updates both old and new parents atomically in-tx.
      await replicaStore.applyEntriesMonotonic([
        {
          key: `document:${DOC_OUTLINE_2}`,
          entityType: "document",
          entityId: DOC_OUTLINE_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE_2,
          syncSeq: 3,
          version: 1,
          updatedAt: NOW_ISO,
          data: {
            id: DOC_OUTLINE_2,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "user",
            title: "Second Parent",
            contentMarkdown: "",
            contentText: "",
            tags: [],
            version: 1,
            updatedAt: NOW_ISO,
          },
        },
        {
          key: `outline_node:${NOD_2}`,
          entityType: "outline_node",
          entityId: NOD_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE_2,
          syncSeq: 4,
          version: null,
          updatedAt: NOW_ISO,
          data: {
            id: NOD_2,
            documentId: DOC_OUTLINE_2,
            orderKey: "a0",
            contentText: "reparented_target_token",
            deletedAt: null,
          },
        },
      ]);
      expect(await searchIndex.searchEnriched("second_local_optimistic_token")).toHaveLength(0);
      expect((await searchIndex.searchEnriched("reparented_target_token"))[0]?.id).toBe(
        DOC_OUTLINE_2,
      );
      expect((await searchIndex.searchEnriched("node_first_optimistic_token"))[0]?.id).toBe(
        DOC_OUTLINE,
      );

      // 5) Transitioning parent outline doc to system_hidden removes its FTS row atomically in-tx.
      await replicaStore.applyEntriesMonotonic([
        {
          key: `document:${DOC_OUTLINE_2}`,
          entityType: "document",
          entityId: DOC_OUTLINE_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_OUTLINE_2,
          syncSeq: 5,
          version: 2,
          updatedAt: NOW_ISO,
          data: {
            id: DOC_OUTLINE_2,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "system_hidden",
            title: "Second Parent",
            contentMarkdown: "",
            contentText: "",
            tags: [],
            version: 2,
            updatedAt: NOW_ISO,
          },
        },
      ]);
      expect(await searchIndex.searchEnriched("reparented_target_token")).toHaveLength(0);
      const mapRow = db
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map WHERE doc_id = ?",
        )
        .get(DOC_OUTLINE_2);
      expect(mapRow?.cnt).toBe(0);

      // 6) Settling an outline document via applySettledEntityToReplica preserves aggregated node text in searchUpsertDoc.
      const settled = await applySettledEntityToReplica(
        replicaStore,
        {
          op: "object.upsert",
          entityType: "document",
          entityId: DOC_OUTLINE,
          payload: {
            kind: "outline",
            spaceId: SPC_ID,
            title: "Renamed Parent",
            contentMarkdown: "",
          },
        },
        {
          mutationId: "mut_outline_settle",
          status: "applied",
          syncSeq: 6,
          newVersion: 3,
          entityType: "document",
          entityId: DOC_OUTLINE,
          entity: {
            id: DOC_OUTLINE,
            spaceId: SPC_ID,
            kind: "outline",
            visibility: "user",
            title: "Settled Parent",
            contentMarkdown: "",
            contentText: "",
            tags: ["local"],
            version: 3,
            updatedAt: NOW_ISO,
          },
        },
        NOW_ISO,
      );
      expect(settled.searchUpsertDoc?.contentText).toContain("node_first_optimistic_token");
      expect((await searchIndex.searchEnriched("node_first_optimistic_token"))[0]?.id).toBe(
        DOC_OUTLINE,
      );
    } finally {
      db.close();
    }
  });

  test("deleteEntity, deleteByRoot, and pruneDiscardedDailyAppendOptimistic rebuild or remove parent outline FTS", async () => {
    const db = new Database(":memory:");
    const { replicaStore, searchIndex } = makeTestContext(db);
    try {
      await replicaStore.applyEntriesMonotonic([
        {
          key: `document:${DOC_DAILY_CANON}`,
          entityType: "document",
          entityId: DOC_DAILY_CANON,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_DAILY_CANON,
          syncSeq: 1,
          version: 1,
          updatedAt: NOW_ISO,
          data: {
            id: DOC_DAILY_CANON,
            spaceId: SPC_ID,
            kind: "outline",
            dailyDate: "2026-12-19",
            visibility: "user",
            title: "Daily 2026-12-19",
            contentMarkdown: "",
            contentText: "",
            tags: [],
            version: 1,
            updatedAt: NOW_ISO,
          },
        },
        {
          key: `outline_node:${NOD_1}`,
          entityType: "outline_node",
          entityId: NOD_1,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_DAILY_CANON,
          syncSeq: 2,
          version: null,
          updatedAt: NOW_ISO,
          data: {
            id: NOD_1,
            documentId: DOC_DAILY_CANON,
            orderKey: "a0",
            contentText: "synced_daily_keep",
            deletedAt: null,
          },
        },
        {
          key: `outline_node:${NOD_2}`,
          entityType: "outline_node",
          entityId: NOD_2,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_DAILY_CANON,
          syncSeq: 0,
          version: null,
          updatedAt: NOW_ISO,
          data: {
            id: NOD_2,
            documentId: DOC_DAILY_CANON,
            orderKey: "a1",
            contentText: "discarded_daily_append_token",
            deletedAt: null,
          },
        },
        {
          key: `document:${DOC_DAILY_PLACEHOLDER}`,
          entityType: "document",
          entityId: DOC_DAILY_PLACEHOLDER,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_DAILY_PLACEHOLDER,
          syncSeq: 0,
          version: null,
          updatedAt: NOW_ISO,
          data: {
            id: DOC_DAILY_PLACEHOLDER,
            spaceId: SPC_ID,
            kind: "outline",
            dailyDate: "2026-12-20",
            visibility: "user",
            title: "Zeta Placeholder",
            contentMarkdown: "",
            contentText: "",
            tags: [],
            updatedAt: NOW_ISO,
          },
        },
        {
          key: `outline_node:${NOD_3}`,
          entityType: "outline_node",
          entityId: NOD_3,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_DAILY_PLACEHOLDER,
          syncSeq: 0,
          version: null,
          updatedAt: NOW_ISO,
          data: {
            id: NOD_3,
            documentId: DOC_DAILY_PLACEHOLDER,
            orderKey: "a0",
            contentText: "placeholder_sibling_keep",
            deletedAt: null,
          },
        },
        {
          key: `outline_node:${NOD_4}`,
          entityType: "outline_node",
          entityId: NOD_4,
          spaceId: SPC_ID,
          scopeRootType: "document",
          scopeRootId: DOC_DAILY_PLACEHOLDER,
          syncSeq: 0,
          version: null,
          updatedAt: NOW_ISO,
          data: {
            id: NOD_4,
            documentId: DOC_DAILY_PLACEHOLDER,
            orderKey: "a1",
            contentText: "placeholder_drop_token",
            deletedAt: null,
          },
        },
      ]);

      // 1) pruneDiscardedDailyAppendOptimistic on canonical daily doc removes discarded node text, keeps synced sibling.
      const canonPrune = await pruneDiscardedDailyAppendOptimistic(replicaStore, {
        op: "daily.append",
        entityId: "daily:2026-12-19",
        date: "2026-12-19",
        nodeId: NOD_2,
        input: { contentMarkdown: "discarded_daily_append_token" },
      });
      expect(canonPrune.pruned).toBe(true);
      expect(await searchIndex.searchEnriched("discarded_daily_append_token")).toHaveLength(0);
      expect((await searchIndex.searchEnriched("synced_daily_keep"))[0]?.id).toBe(DOC_DAILY_CANON);

      // 2) deleteByRoot on surviving outline_node removes its text while keeping parent title searchable.
      await replicaStore.deleteByRoot("outline_node", NOD_1);
      expect(await searchIndex.searchEnriched("synced_daily_keep")).toHaveLength(0);
      expect((await searchIndex.searchEnriched("Daily 2026-12-19"))[0]?.id).toBe(DOC_DAILY_CANON);

      // 3) deleteEntity on one placeholder node removes only that node's text; sibling stays searchable.
      await replicaStore.deleteEntity("outline_node", NOD_4);
      expect(await searchIndex.searchEnriched("placeholder_drop_token")).toHaveLength(0);
      expect((await searchIndex.searchEnriched("placeholder_sibling_keep"))[0]?.id).toBe(
        DOC_DAILY_PLACEHOLDER,
      );

      // 4) pruneDiscardedDailyAppendOptimistic on last remaining placeholder node deletes placeholder + FTS row.
      const placeholderPrune = await pruneDiscardedDailyAppendOptimistic(replicaStore, {
        op: "daily.append",
        entityId: "daily:2026-12-20",
        date: "2026-12-20",
        nodeId: NOD_3,
        input: { contentMarkdown: "placeholder_sibling_keep" },
      });
      expect(placeholderPrune.pruned).toBe(true);
      expect(placeholderPrune.deletedDocIds).toContain(DOC_DAILY_PLACEHOLDER);
      expect(await searchIndex.searchEnriched("placeholder_sibling_keep")).toHaveLength(0);
      expect(await searchIndex.searchEnriched("Zeta Placeholder")).toHaveLength(0);
      const placeholderMapRow = db
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map WHERE doc_id = ?",
        )
        .get(DOC_DAILY_PLACEHOLDER);
      expect(placeholderMapRow?.cnt).toBe(0);
    } finally {
      db.close();
    }
  });
});
