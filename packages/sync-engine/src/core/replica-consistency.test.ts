import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { SYNC_ENTITY_TYPES, type SyncEntityType } from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "../types/index.ts";
import { DexieReplicaStore } from "../idb/replica-db.ts";
import { SqliteReplicaStore } from "../sqlite/replica-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { isReplicaEntrySupersededByPullWatermark } from "./replica-consistency.ts";

interface StoreBundle {
  readonly name: string;
  readonly store: LocalReplicaStore;
  close(): Promise<void>;
}

const openBundles: StoreBundle[] = [];

function makeEntity(
  entityType: SyncEntityType,
  entityId: string,
  syncSeq: number,
  version: number | null,
  data: Record<string, unknown> = {},
  documentId: string | null = null,
  spaceId: string | null = null,
): StoredSyncEntity {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: spaceId as never,
    documentId: documentId as never,
    syncSeq,
    version,
    updatedAt: "2026-01-01T00:00:00.000Z",
    data,
  };
}

async function createBundles(namespace: string): Promise<StoreBundle[]> {
  const db = new Database(":memory:");
  const executor = {
    exec: (sql: string) => {
      db.exec(sql);
    },
    run: (sql: string, params?: readonly unknown[]) => {
      const stmt = db.query(sql);
      const result = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
    },
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
  } as never;

  const dexie = new DexieReplicaStore(namespace, {
    indexedDB: new IDBFactory(),
    IDBKeyRange,
  });
  await dexie.open();

  const bundles: StoreBundle[] = [
    { name: "Memory", store: new MemoryReplicaStore(namespace), close: () => Promise.resolve() },
    {
      name: "Sqlite",
      store: new SqliteReplicaStore(executor, namespace),
      close: () => {
        db.close();
        return Promise.resolve();
      },
    },
    {
      name: "IndexedDb",
      store: dexie,
      close: () => dexie.close(),
    },
  ];
  openBundles.push(...bundles);
  return bundles;
}

function seedEntities(): StoredSyncEntity[] {
  const entities: StoredSyncEntity[] = [
    makeEntity("space", "spc_contract", 1, null, { spaceId: "spc_contract" }, null, "spc_contract"),
    makeEntity(
      "document",
      "doc_contract",
      2,
      null,
      { spaceId: "spc_contract" },
      "doc_contract",
      "spc_contract",
    ),
    makeEntity(
      "document_highlight",
      "hl_contract",
      3,
      null,
      { highlightId: "hl_contract" },
      "doc_contract",
      "spc_contract",
    ),
  ];
  // Every remaining sync entity type as a document child in the space.
  for (const entityType of SYNC_ENTITY_TYPES) {
    if (entityType === "space" || entityType === "document" || entityType === "document_highlight") {
      continue;
    }
    entities.push(
      makeEntity(
        entityType,
        `e_${entityType}`,
        10,
        null,
        { highlightId: "hl_contract" },
        "doc_contract",
        "spc_contract",
      ),
    );
  }
  // A comment carrying only `documentId` (spaceId = null): exercises the space second hop.
  entities.push(
    makeEntity(
      "highlight_comment",
      "cmt_doc_only",
      40,
      null,
      { highlightId: "hl_contract" },
      "doc_contract",
      null,
    ),
  );
  return entities;
}

async function keySet(store: LocalReplicaStore): Promise<string[]> {
  return (await store.listAllEntities()).map((entity) => entity.key).sort();
}

function uniqueNamespace(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

afterEach(async () => {
  while (openBundles.length > 0) {
    const bundle = openBundles.pop();
    await bundle?.close();
  }
});

describe("shared replica consistency core", () => {
  test("all three stores cascade the same way for document / space / document_highlight tombstones", async () => {
    const seededTypes = new Set(seedEntities().map((entity) => entity.entityType));
    expect([...SYNC_ENTITY_TYPES].every((type) => seededTypes.has(type))).toBe(true);

    const roots: Array<{ entityType: SyncEntityType; entityId: string; removedPrefixes: string[] }> = [
      { entityType: "document", entityId: "doc_contract", removedPrefixes: [] },
      { entityType: "space", entityId: "spc_contract", removedPrefixes: [] },
      { entityType: "document_highlight", entityId: "hl_contract", removedPrefixes: ["hl_contract"] },
    ];

    for (const [index, root] of roots.entries()) {
      const bundles = await createBundles(uniqueNamespace(`cascade_${index}`));
      const results: Record<string, string[]> = {};
      for (const bundle of bundles) {
        await bundle.store.applyEntriesMonotonic(seedEntities());
        await bundle.store.applyEntriesMonotonic([], [
          { entityType: root.entityType, entityId: root.entityId },
        ]);
        results[bundle.name] = await keySet(bundle.store);
      }
      const signatures = Object.values(results).map((keys) => JSON.stringify(keys));
      expect(new Set(signatures).size).toBe(1);
    }
  });

  test("document tombstone removes every documentId child but keeps the space", async () => {
    const bundles = await createBundles(uniqueNamespace("cascade_doc"));
    const expected = ["space:spc_contract"];
    for (const bundle of bundles) {
      await bundle.store.applyEntriesMonotonic(seedEntities());
      await bundle.store.applyEntriesMonotonic([], [
        { entityType: "document", entityId: "doc_contract" },
      ]);
      expect(await keySet(bundle.store)).toEqual(expected);
    }
  });

  test("space tombstone removes the space, its documents and documentId-only children", async () => {
    const bundles = await createBundles(uniqueNamespace("cascade_space"));
    for (const bundle of bundles) {
      await bundle.store.applyEntriesMonotonic(seedEntities());
      await bundle.store.applyEntriesMonotonic([], [
        { entityType: "space", entityId: "spc_contract" },
      ]);
      expect(await keySet(bundle.store)).toEqual([]);
    }
  });

  test("highlight tombstone cascades its comments on every store", async () => {
    const bundles = await createBundles(uniqueNamespace("cascade_hl"));
    for (const bundle of bundles) {
      await bundle.store.applyEntriesMonotonic(seedEntities());
      await bundle.store.applyEntriesMonotonic([], [
        { entityType: "document_highlight", entityId: "hl_contract" },
      ]);
      const keys = await keySet(bundle.store);
      expect(keys).not.toContain("document_highlight:hl_contract");
      expect(keys).not.toContain("highlight_comment:e_highlight_comment");
      expect(keys).not.toContain("highlight_comment:cmt_doc_only");
      expect(keys).toContain("document:doc_contract");
    }
  });

  test("monotonic admission and syncSeq=0 normalization are identical on all stores", async () => {
    const variants: Array<{
      readonly label: string;
      readonly current: StoredSyncEntity;
      readonly incoming: StoredSyncEntity;
    }> = [
      {
        label: "equal-version-older-seq",
        current: makeEntity("calendar_event", "mono", 10, 2, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 5, 2, { v: "new" }),
      },
      {
        label: "lower-version-higher-seq",
        current: makeEntity("calendar_event", "mono", 10, 2, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 99, 1, { v: "new" }),
      },
      {
        label: "null-version-older-positive-seq",
        current: makeEntity("calendar_event", "mono", 10, null, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 5, null, { v: "new" }),
      },
      {
        label: "null-version-seq-zero",
        current: makeEntity("calendar_event", "mono", 10, null, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 0, null, { v: "new" }),
      },
      {
        label: "equal-version-seq-zero",
        current: makeEntity("calendar_event", "mono", 10, 2, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 0, 2, { v: "new" }),
      },
      {
        label: "null-version-equal-seq",
        current: makeEntity("calendar_event", "mono", 5, null, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 5, null, { v: "new" }),
      },
    ];

    for (const [index, variant] of variants.entries()) {
      const bundles = await createBundles(uniqueNamespace(`mono_${index}`));
      const results: Record<string, unknown> = {};
      for (const bundle of bundles) {
        await bundle.store.applyEntriesMonotonic([variant.current]);
        const applied = await bundle.store.applyEntriesMonotonic([variant.incoming]);
        const stored = await bundle.store.getEntity("calendar_event", "mono");
        results[bundle.name] = {
          applied: applied.appliedCount,
          skipped: applied.skippedStaleCount,
          seq: stored?.syncSeq,
          version: stored?.version,
          data: (stored?.data as { v?: string } | undefined)?.v,
        };
      }
      const signatures = Object.values(results).map((result) => JSON.stringify(result));
      expect(new Set(signatures).size, variant.label).toBe(1);
    }
  });

  test("syncSeq=0 optimistic writes overwrite pulled data and keep the server seq", async () => {
    const bundles = await createBundles(uniqueNamespace("optimistic"));
    for (const bundle of bundles) {
      await bundle.store.applyEntriesMonotonic([
        makeEntity("document", "doc_optimistic", 10, 3, { title: "server" }),
      ]);
      await bundle.store.applyEntriesMonotonic([
        makeEntity("document", "doc_optimistic", 0, 3, { title: "local" }),
      ]);
      const stored = await bundle.store.getEntity("document", "doc_optimistic");
      expect((stored?.data as { title?: string }).title).toBe("local");
      expect(stored?.syncSeq).toBe(10);
    }
  });
});

describe("pull watermark admission guard", () => {
  test("rejects entries at or below the durable watermark and admits newer or optimistic ones", () => {
    // Already consumed: the entity was deleted/superseded at a strictly higher sequence.
    expect(isReplicaEntrySupersededByPullWatermark(5, 6)).toBe(true);
    expect(isReplicaEntrySupersededByPullWatermark(6, 6)).toBe(true);
    // Fresh incremental change.
    expect(isReplicaEntrySupersededByPullWatermark(7, 6)).toBe(false);
    // Optimistic local writes (syncSeq = 0) and a missing watermark are never filtered.
    expect(isReplicaEntrySupersededByPullWatermark(0, 6)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(5, 0)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(5, null)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(5, undefined)).toBe(false);
  });
});
