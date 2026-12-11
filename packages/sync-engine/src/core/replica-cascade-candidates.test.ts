import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asDocumentId, asEntityTagId, asSpaceId } from "@inkade/core";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { DexieReplicaStore } from "../idb/replica-db.ts";
import { SqliteReplicaStore } from "../sqlite/replica-store.ts";
import { initializeSqliteSyncSchema } from "../sqlite/schema.ts";
import type { SqliteExecutor, StoredSyncEntity } from "../types/index.ts";

const DOCS = 200;
const DOCS_PER_SPACE = 100;

function makeDoc(spaceId: string, index: number): StoredSyncEntity[] {
  const documentId = asDocumentId(`doc_${spaceId}_${index}`);
  const updatedAt = "2026-01-01T00:00:00.000Z";
  return [
    {
      key: `document:${documentId}`,
      entityType: "document",
      entityId: documentId,
      spaceId: asSpaceId(spaceId),
      scopeRootType: "document",
      scopeRootId: documentId,
      syncSeq: index * 4 + 1,
      version: 1,
      updatedAt,
      data: { id: documentId, spaceId, title: `Doc ${index}` },
    },
    ...["a", "b", "c"].map((suffix, childIndex): StoredSyncEntity => ({
      key: `outline_node:ond_${spaceId}_${index}_${suffix}`,
      entityType: "outline_node",
      entityId: `ond_${spaceId}_${index}_${suffix}`,
      spaceId: asSpaceId(spaceId),
      scopeRootType: "document",
      scopeRootId: documentId,
      syncSeq: index * 4 + childIndex + 2,
      version: 1,
      updatedAt,
      data: { id: `ond_${spaceId}_${index}_${suffix}`, documentId },
    })),
  ];
}

function seedEntities(): StoredSyncEntity[] {
  const entities: StoredSyncEntity[] = [];
  for (let i = 0; i < DOCS_PER_SPACE; i += 1) {
    entities.push(...makeDoc("spc_a", i));
    entities.push(...makeDoc("spc_b", i));
  }
  return entities;
}

interface CountingExecutor {
  readonly executor: SqliteExecutor;
  reset(): void;
  readonly replicaRowsRead: number;
  readonly maxReplicaRowsPerStatement: number;
  readonly fullTableSelects: readonly string[];
}

function createCountingExecutor(db: Database): CountingExecutor {
  let replicaRowsRead = 0;
  let maxPerStatement = 0;
  const fullTableSelects: string[] = [];
  const isReplicaSelect = (sql: string): boolean =>
    /SELECT[\s\S]*FROM local_replica_entities/i.test(sql);

  const executor: SqliteExecutor = {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      const row =
        (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
      if (isReplicaSelect(sql)) {
        const count = row === null ? 0 : 1;
        replicaRowsRead += count;
        maxPerStatement = Math.max(maxPerStatement, count);
        if (!/WHERE/i.test(sql)) fullTableSelects.push(sql);
      }
      return row;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      const rows = params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
      if (isReplicaSelect(sql)) {
        replicaRowsRead += rows.length;
        maxPerStatement = Math.max(maxPerStatement, rows.length);
        if (!/WHERE/i.test(sql)) fullTableSelects.push(sql);
      }
      return rows;
    },
    async transaction<T>(fn: () => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };

  return {
    executor,
    reset() {
      replicaRowsRead = 0;
      maxPerStatement = 0;
      fullTableSelects.length = 0;
    },
    get replicaRowsRead() {
      return replicaRowsRead;
    },
    get maxReplicaRowsPerStatement() {
      return maxPerStatement;
    },
    get fullTableSelects() {
      return fullTableSelects;
    },
  };
}

describe("tombstone cascade candidate lookups (S02-P1-2)", () => {
  test("SQLite: one page of 100 document tombstones reads only indexed candidates", async () => {
    const db = new Database(":memory:");
    const counting = createCountingExecutor(db);
    await initializeSqliteSyncSchema(counting.executor);
    const replica = new SqliteReplicaStore(counting.executor, "ns_cascade_bench");
    const entities = seedEntities();
    for (let offset = 0; offset < entities.length; offset += 200) {
      await replica.applyEntriesMonotonic(entities.slice(offset, offset + 200));
    }

    const deletes = Array.from({ length: 100 }, (_, i) => ({
      entityType: "document" as const,
      entityId: `doc_spc_a_${i}`,
    }));
    counting.reset();
    await replica.applyEntriesMonotonic([], deletes);

    // Exactly 5 rows per tombstone are read: the PK root probe (1) plus the document_id index
    // hit (document row + its 3 children). The old code read the whole 800-entity table per delete.
    expect(counting.replicaRowsRead).toBe(100 * 5);
    expect(counting.maxReplicaRowsPerStatement).toBeLessThanOrEqual(4);
    expect(counting.fullTableSelects).toEqual([]);

    const remaining = await replica.listAllEntities();
    expect(remaining).toHaveLength((DOCS - 100) * 4);
    expect(remaining.some((row) => row.entityId === "doc_spc_a_0")).toBe(false);
    expect(remaining.some((row) => row.entityId === "doc_spc_b_99")).toBe(true);
    db.close();
  });

  test("SQLite: space tombstone still resolves the scopeRootId second hop", async () => {
    const db = new Database(":memory:");
    const counting = createCountingExecutor(db);
    await initializeSqliteSyncSchema(counting.executor);
    const replica = new SqliteReplicaStore(counting.executor, "ns_cascade_space");
    await replica.applyEntriesMonotonic([
      {
        key: "space:spc_a",
        entityType: "space",
        entityId: "spc_a",
        spaceId: asSpaceId("spc_a"),
        scopeRootType: "space",
        scopeRootId: "spc_a",
        syncSeq: 1,
        version: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { id: "spc_a" },
      },
      {
        key: "document:doc_spc_a_0",
        entityType: "document",
        entityId: "doc_spc_a_0",
        spaceId: asSpaceId("spc_a"),
        scopeRootType: "document",
        scopeRootId: "doc_spc_a_0",
        syncSeq: 2,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { id: "doc_spc_a_0" },
      },
      {
        key: "entity_comment:cmt_0",
        entityType: "entity_comment",
        entityId: "cmt_0",
        // Carries only `scopeRootType`/`scopeRootId` (spaceId = null): reachable via space hop 2.
        spaceId: null,
        scopeRootType: "document",
        scopeRootId: "doc_spc_a_0",
        syncSeq: 3,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { id: "cmt_0", targetType: "document", targetId: "doc_spc_a_0" },
      },
      {
        key: "document:doc_spc_b_0",
        entityType: "document",
        entityId: "doc_spc_b_0",
        spaceId: asSpaceId("spc_b"),
        scopeRootType: "document",
        scopeRootId: "doc_spc_b_0",
        syncSeq: 4,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { id: "doc_spc_b_0" },
      },
    ]);

    await replica.applyEntriesMonotonic([], [{ entityType: "space", entityId: "spc_a" }]);
    const remainingKeys = (await replica.listAllEntities()).map((row) => row.key);
    expect(remainingKeys).toEqual(["document:doc_spc_b_0"]);
    db.close();
  });

  test("IndexedDB: tombstones never call the full-table `toArray()` reader", async () => {
    class EntityTypeGuard {
      static fullTableReads = 0;
    }
    const store = new DexieReplicaStore("ns_cascade_idb", {
      indexedDB: new IDBFactory(),
      IDBKeyRange,
    });
    await store.open();
    try {
      const entities = seedEntities();
      for (let offset = 0; offset < entities.length; offset += 200) {
        await store.applyEntriesMonotonic(entities.slice(offset, offset + 200));
      }
      const internal = store as unknown as {
        db: { entities: { toArray: () => Promise<StoredSyncEntity[]> } };
      };
      const original = internal.db.entities.toArray.bind(internal.db.entities);
      internal.db.entities.toArray = () => {
        EntityTypeGuard.fullTableReads += 1;
        return original();
      };

      const deletes = Array.from({ length: 100 }, (_, i) => ({
        entityType: "document" as const,
        entityId: `doc_spc_a_${i}`,
      }));
      await store.applyEntriesMonotonic([], deletes);

      expect(EntityTypeGuard.fullTableReads).toBe(0);
      const remaining = await store.listAllEntities();
      expect(remaining).toHaveLength((DOCS - 100) * 4);
      expect(remaining.some((row) => row.entityId === "doc_spc_b_99")).toBe(true);
    } finally {
      await store.close();
    }
  });

  test("leaf non-cascading tombstone types resolve without any candidate query", async () => {
    const db = new Database(":memory:");
    const counting = createCountingExecutor(db);
    await initializeSqliteSyncSchema(counting.executor);
    const replica = new SqliteReplicaStore(counting.executor, "ns_cascade_leaf");
    const leafTagId = asEntityTagId("etg_leaf_0");
    await replica.applyEntriesMonotonic([
      {
        key: `entity_tag:${leafTagId}`,
        entityType: "entity_tag",
        entityId: leafTagId,
        spaceId: asSpaceId("spc_a"),
        scopeRootType: "document",
        scopeRootId: "doc_spc_a_0",
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { id: leafTagId, entityType: "document", entityId: "doc_spc_a_0", tagKey: "t1" },
      },
    ]);
    counting.reset();
    await replica.applyEntriesMonotonic([], [{ entityType: "entity_tag", entityId: leafTagId }]);
    expect(counting.replicaRowsRead).toBe(0);
    expect((await replica.listAllEntities()).some((row) => row.entityId === leafTagId)).toBe(false);
    db.close();
  });
});
