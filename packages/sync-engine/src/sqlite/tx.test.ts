import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, asSpaceId } from "@inkade/core";
import type {
  LocalReplicaStore,
  OutboxMutationRecord,
  SqliteExecutor,
  StoredSyncEntity,
  SyncSearchDocInput,
} from "../types/index.ts";
import type { EngineRuntimeContext } from "../core/engine-types.ts";
import { applyHydratedPullBatch } from "../core/engine-pull-apply.ts";
import { SqliteFtsSearchIndex } from "./fts-search.ts";
import { SqliteOutboxStore } from "./outbox-store.ts";
import { SqliteReplicaStore } from "./replica-store.ts";
import { ensureSqliteSyncSchema } from "./schema.ts";
import { runInSqliteTransaction } from "./tx.ts";

const NOW_ISO = "2026-01-01T00:00:00.000Z";
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");

interface ExecutorHooks {
  readonly onSql?: ((sql: string) => void) | undefined;
  readonly failWhen?: ((sql: string) => boolean) | undefined;
  readonly gate?: ((sql: string) => Promise<void> | undefined) | undefined;
}

function makeExecutor(db: Database, hooks: ExecutorHooks = {}): SqliteExecutor {
  const before = (sql: string): void => {
    hooks.onSql?.(sql);
    if (hooks.failWhen?.(sql) === true) {
      throw new Error(`injected failure: ${sql}`);
    }
  };
  const gate = async (sql: string): Promise<void> => {
    await hooks.gate?.(sql);
  };
  return {
    exec(sql) {
      before(sql);
      db.exec(sql);
    },
    async run(sql, params) {
      before(sql);
      await gate(sql);
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    async get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      before(sql);
      await gate(sql);
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    async all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      before(sql);
      await gate(sql);
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
  };
}

function makeMutation(mutationId: string, clientSeq: number): OutboxMutationRecord {
  return {
    mutationId,
    clientId: "cli_tx_test",
    clientSeq,
    partitionKey: "doc:doc_tx_1",
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: asDocumentId("doc_tx_1"),
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentMarkdown: "# body",
      contentSha256: "a".repeat(64),
      referencedAttachmentIds: [],
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function makeDocEntity(entityId: string, syncSeq: number): StoredSyncEntity {
  return {
    key: `document:${entityId}`,
    entityType: "document",
    entityId,
    spaceId: SPC_A,
    scopeRootType: "document",
    scopeRootId: entityId,
    syncSeq,
    version: 1,
    updatedAt: NOW_ISO,
    data: {
      id: entityId,
      spaceId: SPC_A,
      title: `Doc ${entityId}`,
      contentText: `body of ${entityId}`,
      tags: [],
      version: 1,
      updatedAt: NOW_ISO,
    },
  };
}

function makeDocInput(entityId: string): SyncSearchDocInput {
  return {
    id: asDocumentId(entityId),
    spaceId: SPC_A,
    title: `Doc ${entityId}`,
    contentText: `body of ${entityId}`,
    tags: [],
    updatedAt: NOW_ISO,
  };
}

describe("runInSqliteTransaction concurrency isolation", () => {
  test("a concurrent transaction waits for the running one and survives its rollback", async () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE items (id TEXT PRIMARY KEY)");
      const executor = makeExecutor(db);
      const events: string[] = [];
      let signalStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve;
      });

      const first = runInSqliteTransaction(executor, async () => {
        events.push("tx1:start");
        await executor.run("INSERT INTO items (id) VALUES (?)", ["a"]);
        signalStarted();
        await Bun.sleep(20);
        events.push("tx1:throw");
        throw new Error("tx1 boom");
      });
      const firstSettled = first.catch((err: unknown) => err);

      await started;
      const second = runInSqliteTransaction(executor, async () => {
        events.push("tx2:start");
        await executor.run("INSERT INTO items (id) VALUES (?)", ["b"]);
        events.push("tx2:end");
      });

      const firstError = await firstSettled;
      expect(firstError).toBeInstanceOf(Error);
      expect((firstError as Error).message).toBe("tx1 boom");
      await second;

      // tx2 must never auto-join tx1: it starts only after tx1 finished.
      expect(events).toEqual(["tx1:start", "tx1:throw", "tx2:start", "tx2:end"]);
      const rows = db.query<{ readonly id: string }, []>("SELECT id FROM items ORDER BY id").all();
      expect(rows.map((row) => row.id)).toEqual(["b"]);
    } finally {
      db.close();
    }
  });

  test("passing the fallback tx handle into a nested runInSqliteTransaction does not deadlock", async () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE nested_items (id TEXT PRIMARY KEY)");
      const executor = makeExecutor(db);
      await runInSqliteTransaction(executor, async (tx) => {
        await tx.run("INSERT INTO nested_items (id) VALUES (?)", ["outer"]);
        await runInSqliteTransaction(tx, async (innerTx) => {
          await innerTx.run("INSERT INTO nested_items (id) VALUES (?)", ["inner"]);
        });
      });
      const rows = db.query<{ readonly id: string }, []>("SELECT id FROM nested_items ORDER BY id").all();
      expect(rows.map((r) => r.id)).toEqual(["inner", "outer"]);
    } finally {
      db.close();
    }
  });

  test("passing a tx handle from executor.transaction into nested runInSqliteTransaction does not issue a second BEGIN IMMEDIATE", async () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE nested_tx_cap (id TEXT PRIMARY KEY)");
      let beginCount = 0;
      const base = makeExecutor(db);
      const reusableTx: SqliteExecutor = {
        exec: (sql) => {
          if (sql.startsWith("BEGIN")) beginCount += 1;
          return base.exec(sql);
        },
        run: (sql, params) => base.run(sql, params),
        get: (sql, params) => base.get(sql, params),
        all: (sql, params) => base.all(sql, params),
      };
      const txCapable: SqliteExecutor = {
        ...reusableTx,
        async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
          beginCount += 1;
          db.exec("BEGIN IMMEDIATE");
          try {
            const res = await fn(reusableTx);
            db.exec("COMMIT");
            return res;
          } catch (err) {
            db.exec("ROLLBACK");
            throw err;
          }
        },
      };

      await runInSqliteTransaction(txCapable, async (tx) => {
        await tx.run("INSERT INTO nested_tx_cap (id) VALUES (?)", ["outer"]);
        await runInSqliteTransaction(tx, async (innerTx) => {
          await innerTx.run("INSERT INTO nested_tx_cap (id) VALUES (?)", ["inner"]);
        });
      });
      expect(beginCount).toBe(1);

      // Once outer tx finishes, the reused tx handle is removed from activeTxHandles
      await runInSqliteTransaction(reusableTx, async (afterTx) => {
        await afterTx.run("INSERT INTO nested_tx_cap (id) VALUES (?)", ["after"]);
      });
      expect(beginCount).toBe(2);

      const rows = db
        .query<{ readonly id: string }, []>("SELECT id FROM nested_tx_cap ORDER BY id")
        .all();
      expect(rows.map((r) => r.id)).toEqual(["after", "inner", "outer"]);
    } finally {
      db.close();
    }
  });

  test("a replica rollback never discards a concurrently committed outbox write", async () => {
    const db = new Database(":memory:");
    try {
      let signalReplicaStarted!: () => void;
      const replicaStarted = new Promise<void>((resolve) => {
        signalReplicaStarted = resolve;
      });
      const executor = makeExecutor(db, {
        failWhen: (sql) => sql.includes("INSERT INTO local_replica_meta"),
        gate: async (sql) => {
          if (sql.includes("FROM local_replica_entities WHERE entity_key")) {
            signalReplicaStarted();
            await Bun.sleep(30);
          }
        },
      });
      const replica = new SqliteReplicaStore(executor);
      const outbox = new SqliteOutboxStore(executor);
      await outbox.enqueue(makeMutation("mut_acked", 1));

      const apply = replica
        .applyEntriesMonotonic([makeDocEntity("doc_tx_apply", 1)], undefined, { lastSeq: 5 })
        .catch((err: unknown) => err);
      await replicaStarted;

      const outboxWrite = outbox.runAtomicOutboxTx(async (tx) => {
        await tx.putMutation(makeMutation("mut_outbox_commit", 2));
      });

      const applyError = await apply;
      expect(applyError).toBeInstanceOf(Error);
      await outboxWrite;

      // The replica transaction rolled back completely, while the outbox commit survived.
      expect(await replica.getEntity("document", "doc_tx_apply")).toBeNull();
      expect(await outbox.getMutation("mut_outbox_commit")).not.toBeNull();
      expect(await outbox.getMutation("mut_acked")).toEqual(makeMutation("mut_acked", 1));
    } finally {
      db.close();
    }
  });
});

interface RoutingRecorder {
  readonly tx: string[];
  readonly base: string[];
  readonly leaks: string[];
  txOpen: boolean;
}

function createRecorder(): RoutingRecorder {
  return { tx: [], base: [], leaks: [], txOpen: false };
}

function resetRecorder(recorder: RoutingRecorder): void {
  recorder.tx.length = 0;
  recorder.base.length = 0;
  recorder.leaks.length = 0;
}

/** Executor whose `transaction` hook hands out a dedicated `tx` handle (expo-sqlite style). */
function createRoutingExecutor(db: Database, recorder: RoutingRecorder): SqliteExecutor {
  const record = (kind: "base" | "tx", sql: string): void => {
    if (kind === "tx") {
      recorder.tx.push(sql);
      return;
    }
    if (recorder.txOpen) recorder.leaks.push(sql);
    recorder.base.push(sql);
  };
  const wrap = (kind: "base" | "tx"): SqliteExecutor => ({
    exec(sql) {
      record(kind, sql);
      db.exec(sql);
    },
    run(sql, params) {
      record(kind, sql);
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      record(kind, sql);
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      record(kind, sql);
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
  });

  return {
    ...wrap("base"),
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      recorder.txOpen = true;
      try {
        const result = await fn(wrap("tx"));
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      } finally {
        recorder.txOpen = false;
      }
    },
  };
}

describe("SQLite stores route in-transaction statements through the tx handle", () => {
  test("replica, outbox, and FTS transactions never touch the top-level executor", async () => {
    const db = new Database(":memory:");
    try {
      const recorder = createRecorder();
      const executor = createRoutingExecutor(db, recorder);
      const replica = new SqliteReplicaStore(executor);
      const outbox = new SqliteOutboxStore(executor);
      const fts = new SqliteFtsSearchIndex(executor);

      await ensureSqliteSyncSchema(executor);
      await replica.applyEntriesMonotonic([makeDocEntity("doc_routing_1", 1)]);
      await outbox.enqueue(makeMutation("mut_routing_1", 1));
      await outbox.putPendingBlob({
        attachmentId: asAttachmentId("att_routing_1"),
        documentId: null,
        filename: "a.bin",
        mimeType: "application/octet-stream",
        byteSize: 1,
        sha256: "b".repeat(64),
        bytes: new Uint8Array([1]),
        status: "pending_upload",
        createdAt: NOW_ISO,
        orphanedAt: null,
      });
      await fts.upsertDocuments([makeDocInput("doc_routing_fts_1")]);

      const expectRouted = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
        resetRecorder(recorder);
        await fn();
        expect(recorder.leaks, `${label} leaked to the top-level executor`).toEqual([]);
        expect(recorder.tx.length, `${label} issued no statement on the tx handle`).toBeGreaterThan(0);
      };

      await expectRouted("replica.applyEntriesMonotonic", () =>
        replica.applyEntriesMonotonic([makeDocEntity("doc_routing_2", 2)]),
      );
      await expectRouted("replica.deleteByRoot", () =>
        replica.deleteByRoot("document", "doc_routing_2"),
      );
      await expectRouted("replica.deleteEntity", () =>
        replica.deleteEntity("document", "doc_routing_1"),
      );
      await expectRouted("replica.clearSearchIndex", () => replica.clearSearchIndex());
      await expectRouted("replica.clearAll", () => replica.clearAll());
      await expectRouted("replica.selfHealReset", () => replica.selfHealReset());

      await expectRouted("outbox.updateMutation", () =>
        outbox.updateMutation("mut_routing_1", (prev) => ({ ...prev, retryCount: 3 })),
      );
      await expectRouted("outbox.runAtomicOutboxTx", () =>
        outbox.runAtomicOutboxTx(async (tx) => {
          await tx.putMutation(makeMutation("mut_routing_2", 2));
        }),
      );
      await expectRouted("outbox.updatePendingBlob", () =>
        outbox.updatePendingBlob(asAttachmentId("att_routing_1"), { byteSize: 2 }),
      );
      await expectRouted("outbox.appendDiagnostic", () =>
        outbox.appendDiagnostic({
          id: "diag_routing_1",
          timestamp: NOW_ISO,
          level: "info",
          phase: "push",
          message: "routing probe",
        }),
      );
      await expectRouted("outbox.dismissMergeReview", () =>
        outbox.dismissMergeReview("review_routing_1"),
      );
      await expectRouted("outbox.nextClientSeq", () => outbox.nextClientSeq());
      await expectRouted("outbox.clearAll", () => outbox.clearAll());

      await expectRouted("fts.upsertDocuments", () =>
        fts.upsertDocuments([makeDocInput("doc_routing_fts_2")]),
      );
      await expectRouted("fts.removeDocuments", () =>
        fts.removeDocuments([asDocumentId("doc_routing_fts_2")]),
      );
      await expectRouted("fts.replaceAll", () =>
        fts.replaceAll([makeDocInput("doc_routing_fts_3")]),
      );
    } finally {
      db.close();
    }
  });
});

describe("applyHydratedPullBatch vs outbox writes", () => {
  test("pull apply and outbox writes are strictly serialized and a pull failure keeps the outbox commit", async () => {
    const db = new Database(":memory:");
    try {
      const statements: string[] = [];
      let signalPullTxOpen!: () => void;
      const pullTxOpen = new Promise<void>((resolve) => {
        signalPullTxOpen = resolve;
      });
      const executor = makeExecutor(db, {
        onSql: (sql) => {
          statements.push(sql);
          if (sql.includes("BEGIN IMMEDIATE")) signalPullTxOpen();
        },
        gate: async (sql) => {
          if (sql.includes("INSERT INTO local_replica_entities")) {
            await Bun.sleep(30);
            throw new Error("pull apply failed");
          }
        },
      });
      const replica = new SqliteReplicaStore(executor);
      const outbox = new SqliteOutboxStore(executor);
      await outbox.enqueue(makeMutation("mut_pull_acked", 1));
      statements.length = 0;

      let outboxTail: Promise<void> = Promise.resolve();
      const serializeOutboxOp = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = outboxTail.then(fn, fn);
        outboxTail = next.then(
          () => undefined,
          () => undefined,
        );
        return next;
      };
      const diagnostics: string[] = [];
      const ctx = {
        replicaStore: replica as LocalReplicaStore,
        searchIndex: undefined,
        state: { quotaDegradedLevel: 0, phase: "syncing", lastError: null },
        serializeOutboxOp,
        recordDiagnostic: (_level: string, _phase: string, message: string) => {
          diagnostics.push(message);
          return Promise.resolve();
        },
      } as unknown as EngineRuntimeContext;

      const pull = applyHydratedPullBatch(ctx, {
        puts: [makeDocEntity("doc_pull_1", 1)],
        deletes: [],
        searchUpserts: [],
        searchDeletes: [],
      });
      const pullSettled = pull.catch((err: unknown) => err);
      await pullTxOpen;

      const outboxWrite = serializeOutboxOp(() =>
        outbox.updateMutation("mut_pull_acked", (prev) => ({ ...prev, retryCount: 7 })),
      );

      const pullError = await pullSettled;
      expect(pullError).toBeInstanceOf(Error);
      expect((pullError as Error).message).toBe("pull apply failed");
      await outboxWrite;

      // The acknowledged outbox write is intact and strictly after the pull rollback.
      const updated = await outbox.getMutation("mut_pull_acked");
      expect(updated?.retryCount).toBe(7);
      const rollbackIndex = statements.findIndex((sql) => sql.includes("ROLLBACK"));
      const outboxIndex = statements.findIndex((sql) => sql.includes("local_outbox_mutations"));
      expect(rollbackIndex).toBeGreaterThan(-1);
      expect(outboxIndex).toBeGreaterThan(rollbackIndex);
      expect(diagnostics).toEqual([]);
    } finally {
      db.close();
    }
  });
});
