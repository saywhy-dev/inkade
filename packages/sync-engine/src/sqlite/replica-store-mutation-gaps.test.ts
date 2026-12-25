import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asTaskId, asWorkspaceId } from "@inkade/core";
import type { SqliteExecutor } from "../types/index.ts";
import { SqliteReplicaStore } from "./replica-store.ts";
import { initializeSqliteSyncSchema } from "./schema.ts";

function createExecutor(db: Database): SqliteExecutor & {
  readonly transaction: NonNullable<SqliteExecutor["transaction"]>;
} {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      const res = stmt.run(...args);
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.get(...args) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.all(...args);
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

const WS_ID = asWorkspaceId("ws_rs_gaps");
const SPC_A = asSpaceId("spc_rs_gaps_a");
const DOC_1 = asDocumentId("doc_rs_gaps_1");
const DOC_2 = asDocumentId("doc_rs_gaps_2");
const TASK_1 = asTaskId("tsk_rs_gaps_1");

describe("SqliteReplicaStore mutation gaps", () => {
  test("queryEntityIdsByAst encodes pinned sort cursor accurately so page 2 returns unpinned row", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await initializeSqliteSyncSchema(executor);
      const replica = new SqliteReplicaStore(executor, "ns_rs_pinned");

      await replica.applyEntriesMonotonic([
        {
          key: `document:${DOC_1}`,
          entityType: "document",
          entityId: DOC_1,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_1,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: {
            id: DOC_1,
            workspaceId: WS_ID,
            spaceId: SPC_A,
            kind: "article",
            title: "Pinned",
            pinned: true,
            trashedAt: null,
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        },
        {
          key: `document:${DOC_2}`,
          entityType: "document",
          entityId: DOC_2,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_2,
          syncSeq: 2,
          version: 1,
          updatedAt: "2026-12-02T00:00:00.000Z",
          data: {
            id: DOC_2,
            workspaceId: WS_ID,
            spaceId: SPC_A,
            kind: "article",
            title: "Unpinned",
            pinned: false,
            trashedAt: null,
            updatedAt: "2026-12-02T00:00:00.000Z",
          },
        },
      ]);

      const page1 = await replica.queryEntityIdsByAst(
        {
          entityTypes: ["document"],
          includeSystem: true,
          includeTrashed: true,
          sort: [{ field: "pinned", dir: "desc" }],
          limit: 1,
        },
        {},
      );
      expect(page1.entityKeys).toEqual([`document:${DOC_1}`]);
      expect(page1.hasMore).toBe(true);

      const page2 = await replica.queryEntityIdsByAst(
        {
          entityTypes: ["document"],
          includeSystem: true,
          includeTrashed: true,
          sort: [{ field: "pinned", dir: "desc" }],
          limit: 1,
          cursor: page1.nextCursor ?? undefined,
        },
        {},
      );
      expect(page2.entityKeys).toEqual([`document:${DOC_2}`]);
      expect(page2.hasMore).toBe(false);
    } finally {
      db.close();
    }
  });

  test("moving and deleting outline_node updates both old and new outline FTS indexes; deleting non-outline leaves FTS intact", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await initializeSqliteSyncSchema(executor);
      const replica = new SqliteReplicaStore(executor, "ns_rs_outline_fts");

      await replica.applyEntriesMonotonic([
        {
          key: `document:${DOC_1}`,
          entityType: "document",
          entityId: DOC_1,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_1,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: DOC_1, spaceId: SPC_A, kind: "outline", title: "Outline 1", tags: [], trashedAt: null },
        },
        {
          key: `document:${DOC_2}`,
          entityType: "document",
          entityId: DOC_2,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_2,
          syncSeq: 2,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: DOC_2, spaceId: SPC_A, kind: "outline", title: "Outline 2", tags: [], trashedAt: null },
        },
        {
          key: "outline_node:nod_move",
          entityType: "outline_node",
          entityId: "nod_move",
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_1,
          syncSeq: 3,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: "nod_move", documentId: DOC_1, contentText: "MovableBulletToken", orderKey: "a0", deletedAt: null },
        },
        {
          key: `task:${TASK_1}`,
          entityType: "task",
          entityId: TASK_1,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_1,
          syncSeq: 4,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: TASK_1, spaceId: SPC_A, title: "TaskNotOutline", contentText: "TaskLeakCanary" },
        },
      ]);

      expect(
        await executor.get<{ doc_id: string }>(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'movablebullettoken'",
        ),
      ).toEqual({ doc_id: DOC_1 });
      expect(
        await executor.get(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'taskleakcanary'",
        ),
      ).toBeNull();

      // Move outline node from DOC_1 -> DOC_2
      await replica.applyEntriesMonotonic([
        {
          key: "outline_node:nod_move",
          entityType: "outline_node",
          entityId: "nod_move",
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_2,
          syncSeq: 5,
          version: 2,
          updatedAt: "2026-12-02T00:00:00.000Z",
          data: { id: "nod_move", documentId: DOC_2, contentText: "MovableBulletToken", orderKey: "a0", deletedAt: null },
        },
      ]);
      expect(
        await executor.all<{ doc_id: string }>(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'movablebullettoken'",
        ),
      ).toEqual([{ doc_id: DOC_2 }]);

      // Deleting task leaves outline FTS intact
      await replica.deleteByRoot("task", TASK_1);
      expect(
        await executor.all<{ doc_id: string }>(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'movablebullettoken'",
        ),
      ).toEqual([{ doc_id: DOC_2 }]);

      // Deleting outline_node directly via deleteByRoot removes its text from DOC_2 FTS
      await replica.deleteByRoot("outline_node", "nod_move");
      expect(
        await executor.get(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'movablebullettoken'",
        ),
      ).toBeNull();

      // Deleting a document removes its FTS row
      await replica.deleteByRoot("document", DOC_1);
      expect(
        await executor.get("SELECT doc_id FROM local_replica_fts WHERE doc_id = ?", [DOC_1]),
      ).toBeNull();
    } finally {
      db.close();
    }
  });

  test("reconciles space drift on deleteByRoot and applyEntriesMonotonic deletes and skips stale doc without dropping outline node", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await initializeSqliteSyncSchema(executor);
      const replica = new SqliteReplicaStore(executor, "ns_rs_space_drift");

      await replica.applyEntriesMonotonic([
        {
          key: `space:${SPC_A}`,
          entityType: "space",
          entityId: SPC_A,
          spaceId: SPC_A,
          scopeRootType: "space",
          scopeRootId: SPC_A,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: SPC_A, workspaceId: WS_ID, name: "Space A" },
        },
        {
          key: `document:${DOC_1}`,
          entityType: "document",
          entityId: DOC_1,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_1,
          syncSeq: 10,
          version: 2,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: DOC_1, spaceId: SPC_A, kind: "outline", title: "Live Title", tags: [], trashedAt: null },
        },
      ]);

      // Stale doc put + fresh outline node in same batch: stale doc is skipped, node still indexes under live doc
      const res = await replica.applyEntriesMonotonic([
        {
          key: `document:${DOC_1}`,
          entityType: "document",
          entityId: DOC_1,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_1,
          syncSeq: 2,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: DOC_1, spaceId: SPC_A, kind: "outline", title: "Stale Title", tags: [], trashedAt: null },
        },
        {
          key: "outline_node:nod_after_stale",
          entityType: "outline_node",
          entityId: "nod_after_stale",
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DOC_1,
          syncSeq: 11,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: "nod_after_stale", documentId: DOC_1, contentText: "FreshNodeText", orderKey: "a0", deletedAt: null },
        },
      ]);
      expect(res.skippedStaleCount).toBe(1);
      expect(
        await executor.get<{ title: string }>(
          "SELECT title FROM local_replica_fts WHERE doc_id = ?",
          [DOC_1],
        ),
      ).toEqual({ title: "live title" });

      // computeLocalBucketChecksums distinguishes empty array vs undefined vs specific type
      expect(await replica.computeLocalBucketChecksums([])).toEqual([]);
      expect((await replica.computeLocalBucketChecksums()).reduce((s, b) => s + b.count, 0)).toBe(3);
      expect(
        (await replica.computeLocalBucketChecksums(["space"])).every((b) => b.entityType === "space"),
      ).toBe(true);

      // Delete space via applyEntriesMonotonic cascades children
      await replica.applyEntriesMonotonic([], [{ entityType: "space", entityId: SPC_A }]);
      expect(await replica.getEntity("space", SPC_A)).toBeNull();
      expect(await replica.getEntity("document", DOC_1)).toBeNull();
      expect(await replica.getEntity("outline_node", "nod_after_stale")).toBeNull();
    } finally {
      db.close();
    }
  });
});
