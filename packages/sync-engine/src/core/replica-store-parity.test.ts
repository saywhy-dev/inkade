import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  type OpenEntityType,
} from "@inkade/core";
import { initializeSqliteSyncSchema, SqliteReplicaStore } from "../sqlite-adapter.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import type { LocalReplicaStore, SqliteExecutor, StoredSyncEntity } from "../types/index.ts";

/**
 * P2-28 dual real-store contract: the same event sequence MUST yield byte-for-byte identical
 * entities, versions and `syncSeq` values on `MemoryReplicaStore` and real SQLite (`bun:sqlite`).
 * Both stores consume the single shared guard
 * `shouldApplyIncomingReplicaEntity` / `resolveAppliedReplicaSyncSeq`.
 */

interface RealStoreBundle {
  readonly label: string;
  readonly store: LocalReplicaStore;
}

interface ReplicaSnapshotEntry {
  readonly key: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly spaceId: string | null;
  readonly scopeRootType: OpenEntityType | null;
  readonly scopeRootId: string | null;
  readonly syncSeq: number;
  readonly version: number | null;
  readonly data: unknown;
}

const openBundles: Array<{ readonly close: () => Promise<void> }> = [];

afterEach(async () => {
  while (openBundles.length > 0) {
    await openBundles.pop()?.close();
  }
});

function createBunSqliteExecutor(db: Database): SqliteExecutor {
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
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(executor);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return executor;
}

function uniqueNamespace(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

async function createRealStores(namespace: string): Promise<RealStoreBundle[]> {
  const db = new Database(":memory:");
  const executor = createBunSqliteExecutor(db);
  await initializeSqliteSyncSchema(executor);
  const memory = new MemoryReplicaStore(namespace);
  openBundles.push({
    close: () => {
      db.close();
      return Promise.resolve();
    },
  });
  return [
    { label: "Memory", store: memory },
    { label: "SQLite", store: new SqliteReplicaStore(executor, namespace) },
  ];
}

function makeEntity(
  entityType: OpenEntityType,
  entityId: string,
  syncSeq: number,
  version: number | null,
  data: Record<string, unknown>,
  scopeRootType: OpenEntityType | null = null,
  scopeRootId: string | null = null,
  spaceId: string | null = null,
): StoredSyncEntity {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: spaceId as never,
    scopeRootType,
    scopeRootId,
    syncSeq,
    version,
    updatedAt: "2026-01-01T00:00:00.000Z",
    data,
  };
}

async function snapshotEntities(store: LocalReplicaStore): Promise<ReplicaSnapshotEntry[]> {
  const entities = await store.listAllEntities();
  const snapshot = entities.map((entity) => ({
    key: entity.key,
    entityType: entity.entityType,
    entityId: entity.entityId,
    spaceId: entity.spaceId ?? null,
    scopeRootType: entity.scopeRootType,
    scopeRootId: entity.scopeRootId,
    syncSeq: entity.syncSeq,
    version: entity.version,
    data: entity.data,
  }));
  snapshot.sort((a, b) => a.key.localeCompare(b.key));
  return snapshot;
}

async function expectStoreParity(bundles: readonly RealStoreBundle[], label: string): Promise<void> {
  const snapshots: ReplicaSnapshotEntry[][] = [];
  for (const bundle of bundles) {
    snapshots.push(await snapshotEntities(bundle.store));
  }
  expect(snapshots.length).toBe(2);
  expect(snapshots[0], `${label}: Memory vs SQLite snapshot parity`).toEqual(snapshots[1]);
}

async function seedDocument(
  store: LocalReplicaStore,
  entityId: string,
  syncSeq: number,
  version: number | null,
  title: string,
): Promise<void> {
  await store.applyEntriesMonotonic([
    makeEntity("document", entityId, syncSeq, version, { title }),
  ]);
}

describe("P2-28 Memory and real SQLite replica admission parity", () => {
  test("fixed regression: version=4, existing syncSeq=28, optimistic incoming syncSeq=0 is admitted and re-sequenced identically", async () => {
    const bundles = await createRealStores(uniqueNamespace("p2_28_regression"));

    for (const bundle of bundles) {
      await seedDocument(bundle.store, "doc_p2_28_regression", 28, 4, "server-v4-28");

      const result = await bundle.store.applyEntriesMonotonic([
        makeEntity("document", "doc_p2_28_regression", 0, 4, { title: "local-optimistic" }),
      ]);

      expect(result.appliedCount, bundle.label).toBe(1);
      expect(result.skippedStaleCount, bundle.label).toBe(0);

      const stored = await bundle.store.getEntity("document", "doc_p2_28_regression");
      expect(stored?.version, bundle.label).toBe(4);
      expect(stored?.syncSeq, bundle.label).toBe(28);
      expect((stored?.data as { readonly title?: string }).title, bundle.label).toBe(
        "local-optimistic",
      );
    }

    await expectStoreParity(bundles, "fixed regression");
  });

  test("version and syncSeq admission matrix resolves identically on both real stores", async () => {
    interface AdmissionCase {
      readonly label: string;
      readonly existingVersion: number | null;
      readonly existingSeq: number;
      readonly incomingVersion: number | null;
      readonly incomingSeq: number;
      readonly admitted: boolean;
      readonly expectedVersion: number | null;
      readonly expectedSeq: number;
      readonly expectedTitle: string;
    }

    const cases: readonly AdmissionCase[] = [
      {
        label: "higher-version",
        existingVersion: 4,
        existingSeq: 28,
        incomingVersion: 5,
        incomingSeq: 31,
        admitted: true,
        expectedVersion: 5,
        expectedSeq: 31,
        expectedTitle: "incoming",
      },
      {
        label: "lower-version-rejected",
        existingVersion: 4,
        existingSeq: 28,
        incomingVersion: 3,
        incomingSeq: 40,
        admitted: false,
        expectedVersion: 4,
        expectedSeq: 28,
        expectedTitle: "existing",
      },
      {
        label: "higher-version-lower-seq-admitted",
        existingVersion: 4,
        existingSeq: 28,
        incomingVersion: 5,
        incomingSeq: 20,
        admitted: true,
        expectedVersion: 5,
        expectedSeq: 20,
        expectedTitle: "incoming",
      },
      {
        label: "equal-version-higher-seq",
        existingVersion: 4,
        existingSeq: 28,
        incomingVersion: 4,
        incomingSeq: 29,
        admitted: true,
        expectedVersion: 4,
        expectedSeq: 29,
        expectedTitle: "incoming",
      },
      {
        label: "equal-version-equal-seq",
        existingVersion: 4,
        existingSeq: 28,
        incomingVersion: 4,
        incomingSeq: 28,
        admitted: true,
        expectedVersion: 4,
        expectedSeq: 28,
        expectedTitle: "incoming",
      },
      {
        label: "equal-version-lower-nonzero-seq-rejected",
        existingVersion: 4,
        existingSeq: 28,
        incomingVersion: 4,
        incomingSeq: 20,
        admitted: false,
        expectedVersion: 4,
        expectedSeq: 28,
        expectedTitle: "existing",
      },
      {
        label: "null-version-lower-seq-rejected",
        existingVersion: null,
        existingSeq: 9,
        incomingVersion: null,
        incomingSeq: 8,
        admitted: false,
        expectedVersion: null,
        expectedSeq: 9,
        expectedTitle: "existing",
      },
      {
        label: "null-version-equal-seq-admitted",
        existingVersion: null,
        existingSeq: 9,
        incomingVersion: null,
        incomingSeq: 9,
        admitted: true,
        expectedVersion: null,
        expectedSeq: 9,
        expectedTitle: "incoming",
      },
      {
        label: "null-existing-version-to-versioned",
        existingVersion: null,
        existingSeq: 9,
        incomingVersion: 4,
        incomingSeq: 9,
        admitted: true,
        expectedVersion: 4,
        expectedSeq: 9,
        expectedTitle: "incoming",
      },
      {
        label: "versioned-existing-null-incoming",
        existingVersion: 4,
        existingSeq: 28,
        incomingVersion: null,
        incomingSeq: 28,
        admitted: true,
        expectedVersion: null,
        expectedSeq: 28,
        expectedTitle: "incoming",
      },
    ];

    for (const [index, admissionCase] of cases.entries()) {
      const bundles = await createRealStores(uniqueNamespace(`p2_28_matrix_${index}`));
      for (const bundle of bundles) {
        await bundle.store.applyEntriesMonotonic([
          makeEntity(
            "document",
            `doc_p2_28_matrix_${index}`,
            admissionCase.existingSeq,
            admissionCase.existingVersion,
            { title: "existing" },
          ),
        ]);
        const result = await bundle.store.applyEntriesMonotonic([
          makeEntity(
            "document",
            `doc_p2_28_matrix_${index}`,
            admissionCase.incomingSeq,
            admissionCase.incomingVersion,
            { title: "incoming" },
          ),
        ]);
        expect(result.appliedCount, `${bundle.label} ${admissionCase.label}`).toBe(
          admissionCase.admitted ? 1 : 0,
        );
        expect(result.skippedStaleCount, `${bundle.label} ${admissionCase.label}`).toBe(
          admissionCase.admitted ? 0 : 1,
        );

        const stored = await bundle.store.getEntity(
          "document",
          `doc_p2_28_matrix_${index}`,
        );
        expect(stored?.version, `${bundle.label} ${admissionCase.label} version`).toBe(
          admissionCase.expectedVersion,
        );
        expect(stored?.syncSeq, `${bundle.label} ${admissionCase.label} syncSeq`).toBe(
          admissionCase.expectedSeq,
        );
        expect(
          (stored?.data as { readonly title?: string }).title,
          `${bundle.label} ${admissionCase.label} title`,
        ).toBe(admissionCase.expectedTitle);
      }
      await expectStoreParity(bundles, admissionCase.label);
    }
  });

  test("intra-batch replay order converges to the same final state on both real stores", async () => {
    const older = (store: LocalReplicaStore) =>
      store.applyEntriesMonotonic([
        makeEntity("document", "doc_p2_28_order", 20, 4, { title: "seq-20" }),
      ]);
    const newer = (store: LocalReplicaStore) =>
      store.applyEntriesMonotonic([
        makeEntity("document", "doc_p2_28_order", 28, 4, { title: "seq-28" }),
      ]);

    for (const order of ["older-then-newer", "newer-then-older"] as const) {
      const bundles = await createRealStores(uniqueNamespace(`p2_28_order_${order}`));
      for (const bundle of bundles) {
        if (order === "older-then-newer") {
          await older(bundle.store);
          await newer(bundle.store);
        } else {
          await newer(bundle.store);
          await older(bundle.store);
        }
        const stored = await bundle.store.getEntity("document", "doc_p2_28_order");
        expect(stored?.syncSeq, `${bundle.label} ${order}`).toBe(28);
        expect((stored?.data as { readonly title?: string }).title, `${bundle.label} ${order}`).toBe(
          "seq-28",
        );
      }
      await expectStoreParity(bundles, `order ${order}`);
    }
  });

  test("tombstone cascade, deleteByRoot and replay sequences stay identical on both real stores", async () => {
    const spcId = asSpaceId("spc_p2_28");
    const docCascadeId = asDocumentId("doc_p2_28_cascade");
    const docKeepId = asDocumentId("doc_p2_28_keep");
    const nodParentId = asOutlineNodeId("nod_p2_28_parent");
    const nodChildId = asOutlineNodeId("nod_p2_28_child");
    const commentId = asEntityCommentId("cmt_p2_28");

    const seed: StoredSyncEntity[] = [
      makeEntity("space", spcId, 1, 1, { id: spcId, spaceId: spcId }, "space", spcId, spcId),
      makeEntity(
        "document",
        docCascadeId,
        2,
        1,
        { id: docCascadeId, spaceId: spcId, title: "cascade" },
        "document",
        docCascadeId,
        spcId,
      ),
      makeEntity(
        "outline_node",
        nodParentId,
        3,
        1,
        { id: nodParentId, documentId: docCascadeId, parentNodeId: null },
        "document",
        docCascadeId,
        null,
      ),
      makeEntity(
        "outline_node",
        nodChildId,
        4,
        1,
        { id: nodChildId, documentId: docCascadeId, parentNodeId: nodParentId },
        "document",
        docCascadeId,
        null,
      ),
      makeEntity(
        "entity_comment",
        commentId,
        5,
        1,
        { id: commentId, targetType: "outline_node", targetId: nodChildId, parentId: null },
        "document",
        docCascadeId,
        null,
      ),
      makeEntity(
        "document",
        docKeepId,
        6,
        1,
        { id: docKeepId, spaceId: spcId, title: "keep" },
        "document",
        docKeepId,
        spcId,
      ),
    ];

    const cascadeKeys = [
      `document:${docCascadeId}`,
      `outline_node:${nodParentId}`,
      `outline_node:${nodChildId}`,
      `entity_comment:${commentId}`,
    ];

    const bundles = await createRealStores(uniqueNamespace("p2_28_tombstone"));
    for (const bundle of bundles) {
      await bundle.store.applyEntriesMonotonic(seed);
      expect((await snapshotEntities(bundle.store)).length, bundle.label).toBe(seed.length);

      await bundle.store.applyEntriesMonotonic([], [
        { entityType: "document", entityId: docCascadeId },
      ]);
      const afterTombstone = new Set((await snapshotEntities(bundle.store)).map((e) => e.key));
      for (const key of cascadeKeys) {
        expect(afterTombstone.has(key), `${bundle.label} tombstone removed ${key}`).toBe(false);
      }
      expect(afterTombstone.has(`document:${docKeepId}`), bundle.label).toBe(true);
      expect(afterTombstone.has(`space:${spcId}`), bundle.label).toBe(true);
    }
    await expectStoreParity(bundles, "after tombstone cascade");

    for (const bundle of bundles) {
      // Replay the pre-tombstone batch in its original order: both real stores resurrect the same
      // exact rows with the same versions and sequences (no store-specific replay divergence).
      await bundle.store.applyEntriesMonotonic(seed);
      const replayed = await bundle.store.getEntity("document", docCascadeId);
      expect(replayed?.version, bundle.label).toBe(1);
      expect(replayed?.syncSeq, bundle.label).toBe(2);
      expect((replayed?.data as { readonly title?: string }).title, bundle.label).toBe("cascade");
    }
    await expectStoreParity(bundles, "after replayed seed");

    for (const bundle of bundles) {
      const deleted = await bundle.store.deleteByRoot("outline_node", nodParentId);
      expect(deleted, bundle.label).toBe(3);
      const remaining = new Set((await snapshotEntities(bundle.store)).map((e) => e.key));
      expect(remaining.has(`outline_node:${nodParentId}`), bundle.label).toBe(false);
      expect(remaining.has(`outline_node:${nodChildId}`), bundle.label).toBe(false);
      expect(remaining.has(`entity_comment:${commentId}`), bundle.label).toBe(false);
      expect(remaining.has(`document:${docCascadeId}`), bundle.label).toBe(true);
    }
    await expectStoreParity(bundles, "after deleteByRoot outline subtree");

    for (const bundle of bundles) {
      const result = await bundle.store.applyEntriesMonotonic([
        makeEntity(
          "document",
          docCascadeId,
          7,
          2,
          { id: docCascadeId, spaceId: spcId, title: "revived" },
          "document",
          docCascadeId,
          spcId,
        ),
      ]);
      expect(result.appliedCount, bundle.label).toBe(1);
      const revived = await bundle.store.getEntity("document", docCascadeId);
      expect(revived?.version, bundle.label).toBe(2);
      expect(revived?.syncSeq, bundle.label).toBe(7);
    }
    await expectStoreParity(bundles, "after revived higher version");

    for (const bundle of bundles) {
      const stale = await bundle.store.applyEntriesMonotonic([
        makeEntity("document", docCascadeId, 99, 1, { title: "stale-tombstone-replay" }),
      ]);
      expect(stale.skippedStaleCount, bundle.label).toBe(1);
      const stored = await bundle.store.getEntity("document", docCascadeId);
      expect(stored?.version, bundle.label).toBe(2);
      expect(stored?.syncSeq, bundle.label).toBe(7);
    }
    await expectStoreParity(bundles, "after stale replay");
  });

  test("appliedEntities, deletedEntities (with cascade closure), and hasAnyEntities stay identical on both real stores", async () => {
    const bundles = await createRealStores(uniqueNamespace("delta_parity"));
    const docId = asDocumentId("doc_delta_root");
    const nodeId = asOutlineNodeId("nod_delta_child");
    const commentId = asEntityCommentId("cmt_delta_child");
    const taskId = "tsk_delta_1";

    const sortRefs = (refs: readonly { readonly entityType: string; readonly entityId: string }[]) =>
      [...refs].sort((a, b) =>
        `${a.entityType}:${a.entityId}`.localeCompare(`${b.entityType}:${b.entityId}`),
      );

    for (const bundle of bundles) {
      expect(await bundle.store.hasAnyEntities?.(), bundle.label).toBe(false);
      expect(await bundle.store.hasAnyEntities?.([]), bundle.label).toBe(false);

      const upsertRes = await bundle.store.applyEntriesMonotonic([
        makeEntity("document", docId, 1, 1, { title: "Root V1" }),
        makeEntity("document", docId, 2, 2, { title: "Root V2" }), // intra-batch newer
        makeEntity("document", docId, 1, 1, { title: "Stale V1" }), // intra-batch stale skip
        makeEntity(
          "outline_node",
          nodeId,
          3,
          1,
          {
            parentId: null,
            documentId: docId,
            contentMarkdown: "Child",
          },
          "document",
          docId,
        ),
        makeEntity(
          "entity_comment",
          commentId,
          4,
          1,
          {
            targetType: "document",
            targetId: docId,
            body: "Comment",
          },
          "document",
          docId,
        ),
        makeEntity("task", taskId, 5, 1, { title: "Transient Task" }),
      ]);
      expect(upsertRes.appliedCount, bundle.label).toBe(5);
      expect(upsertRes.skippedStaleCount, bundle.label).toBe(1);
      expect(upsertRes.deletedEntities, bundle.label).toEqual([]);
      expect(sortRefs(upsertRes.appliedEntities), bundle.label).toEqual(
        sortRefs([
          { entityType: "document", entityId: docId },
          { entityType: "outline_node", entityId: nodeId },
          { entityType: "entity_comment", entityId: commentId },
          { entityType: "task", entityId: taskId },
        ]),
      );

      expect(await bundle.store.hasAnyEntities?.(["document"]), bundle.label).toBe(true);
      expect(await bundle.store.hasAnyEntities?.(["space"]), bundle.label).toBe(false);

      // Cascade delete root document + same-batch missing delete + same-batch insert-then-delete net delta
      const cascadeRes = await bundle.store.applyEntriesMonotonic(
        [makeEntity("task", "tsk_same_batch_del", 6, 1, { title: "Ephemeral" })],
        [
          { entityType: "document", entityId: docId },
          { entityType: "document", entityId: "doc_missing" },
          { entityType: "task", entityId: "tsk_same_batch_del" },
        ],
      );
      expect(cascadeRes.appliedEntities, bundle.label).toEqual([]);
      expect(sortRefs(cascadeRes.deletedEntities), bundle.label).toEqual(
        sortRefs([
          { entityType: "document", entityId: docId },
          { entityType: "outline_node", entityId: nodeId },
          { entityType: "entity_comment", entityId: commentId },
          { entityType: "task", entityId: "tsk_same_batch_del" },
        ]),
      );
    }

    await expectStoreParity(bundles, "after delta parity sequence");
  });
});
