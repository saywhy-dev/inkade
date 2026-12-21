import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { asSpaceId, asUserId, asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { documents, documentTriage, entityTags, spaces, workspaces } from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import {
  chunkIdsForInArray,
  IN_ARRAY_CHUNK_SIZE,
  loadTagsForEntitiesSync,
  loadTriageForDocumentsSync,
} from "./helpers/index.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

const TS = "2026-12-04T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_INB = asSpaceId("spc_inbox");

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

function probeCount(sqlite: Database): number {
  return sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM tx_probe").get()?.c ?? 0;
}

async function withTxProbeDb(fn: (ctx: { sqlite: Database; tx: SqliteTransactionRunner }) => Promise<void>): Promise<void> {
  const { sqlite } = createSqliteDatabase(":memory:");
  try {
    sqlite.exec("CREATE TABLE tx_probe (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT NOT NULL)");
    await fn({ sqlite, tx: new SqliteTransactionRunner(sqlite) });
  } finally {
    sqlite.close();
  }
}

async function captureError(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof Error) return err;
    throw new Error(`Expected an Error rejection, received: ${String(err)}`);
  }
  throw new Error("Expected the promise to reject, but it resolved");
}

describe("SQLite inArray chunking", () => {
  test("splits 65,000 ids into 500-id batches", () => {
    const ids = Array.from({ length: 65_000 }, (_, i) => `doc_${i}`);
    const chunks = chunkIdsForInArray(ids);
    expect(chunks).toHaveLength(130);
    expect(chunks.every((c) => c.length <= IN_ARRAY_CHUNK_SIZE)).toBe(true);
    expect(chunks.flat()).toHaveLength(65_000);
  });

  test("loadTagsForEntitiesSync & loadTriageForDocumentsSync survive 65,000 ids without hitting SQLite variable limit", () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: SPC_INB, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS }).run();
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_carrier", workspaceId: WS_ID, spaceId: SPC_INB });
      db.insert(documents).values({ id: "doc_carrier", workspaceId: WS_ID, spaceId: SPC_INB, kind: "article", title: "Chunked", slug: "chunked", createdAt: TS, updatedAt: TS }).run();
      db.insert(entityTags).values({ id: "etg_chunk", workspaceId: WS_ID, spaceId: SPC_INB, entityType: "document", entityId: "doc_carrier", tagKey: "chunked-tag", createdAt: TS }).run();
      db.insert(documentTriage).values({ documentId: "doc_carrier", workspaceId: WS_ID, archived: true, snoozedUntil: null, markedUnread: false, updatedAt: TS }).run();

      const ids = Array.from({ length: 65_000 }, (_, i) => `doc_missing_${i}`);
      ids[40_000] = "doc_carrier";

      const tags = loadTagsForEntitiesSync(db, WS_ID, "document", ids);
      expect(tags.get("doc_carrier")).toEqual(["chunked-tag"]);
      const triage = loadTriageForDocumentsSync(db, ids);
      expect(triage.get("doc_carrier")?.archived).toBe(true);
    } finally {
      sqlite.close();
    }
  });
});

describe("SQLite transaction thenable and mutex safety", () => {
  test("nested runAtomic rejects a thenable callback and rolls back the savepoint", async () => {
    await withTxProbeDb(async ({ sqlite, tx }) => {
      const err = await captureError(
        tx.runInTx(async () => {
          sqlite.exec("INSERT INTO tx_probe (v) VALUES ('outer')");
          await tx.runAtomic(() => Promise.resolve("detached") as unknown as string);
        }),
      );
      expect(err.message).toMatch(/thenable/);
      expect(probeCount(sqlite)).toBe(0);
      expect(sqlite.inTransaction).toBe(false);
    });
  });

  test("top-level runAtomic rejects a thenable callback and rolls back", async () => {
    await withTxProbeDb(async ({ sqlite, tx }) => {
      const err = await captureError(
        tx.runAtomic(() => {
          sqlite.exec("INSERT INTO tx_probe (v) VALUES ('atomic')");
          return Promise.resolve(1) as unknown as number;
        }),
      );
      expect(err.message).toMatch(/thenable/);
      expect(probeCount(sqlite)).toBe(0);
      expect(sqlite.inTransaction).toBe(false);
    });
  });

  test("runSyncAtomic rejects a thenable callback (top-level and nested) and rolls back", async () => {
    await withTxProbeDb(async ({ sqlite, tx }) => {
      expect(() =>
        tx.runSyncAtomic(() => {
          sqlite.exec("INSERT INTO tx_probe (v) VALUES ('sync')");
          return Promise.resolve(1) as unknown as number;
        }),
      ).toThrow(/thenable/);
      expect(probeCount(sqlite)).toBe(0);
      expect(sqlite.inTransaction).toBe(false);

      const err = await captureError(
        tx.runInTx(() => {
          sqlite.exec("INSERT INTO tx_probe (v) VALUES ('sync-nested')");
          tx.runSyncAtomic(() => Promise.resolve(1) as unknown as number);
          return Promise.resolve();
        }),
      );
      expect(err.message).toMatch(/thenable/);
      expect(probeCount(sqlite)).toBe(0);
      expect(sqlite.inTransaction).toBe(false);
    });
  });

  test("a top-level runInTx queued behind an in-flight transaction completes instead of throwing", async () => {
    await withTxProbeDb(async ({ sqlite, tx }) => {
      const started = createDeferred();
      const gate = createDeferred();
      const events: string[] = [];

      const first = tx.runInTx(async () => {
        sqlite.exec("INSERT INTO tx_probe (v) VALUES ('a')");
        events.push("first:entered");
        started.resolve();
        await gate.promise;
        events.push("first:releasing");
      });
      await started.promise;
      expect(sqlite.inTransaction).toBe(true);

      const second = tx.runInTx(() => {
        events.push("second:entered");
        sqlite.exec("INSERT INTO tx_probe (v) VALUES ('b')");
        return Promise.resolve("b");
      });

      await flushMicrotasks();
      expect(probeCount(sqlite)).toBe(1);
      expect(events).toEqual(["first:entered"]);

      gate.resolve();
      const [firstResult, secondResult] = await Promise.all([first, second]);
      expect(firstResult).toBeUndefined();
      expect(secondResult).toBe("b");
      expect(events).toEqual(["first:entered", "first:releasing", "second:entered"]);
      expect(probeCount(sqlite)).toBe(2);
      expect(sqlite.inTransaction).toBe(false);
    });
  });

  test("concurrent runInTx / runAtomic calls serialize without deadlock and a failure does not poison the mutex", async () => {
    await withTxProbeDb(async ({ sqlite, tx }) => {
      let active = 0;
      let maxActive = 0;
      const barriers = new Map<number, { entered: Deferred; release: Deferred }>();
      for (let i = 0; i < 10; i += 1) {
        if (i % 3 !== 0) barriers.set(i, { entered: createDeferred(), release: createDeferred() });
      }

      const jobs = Array.from({ length: 10 }, (_, i) =>
        i % 3 === 0
          ? tx.runAtomic(() => {
              active += 1;
              maxActive = Math.max(maxActive, active);
              sqlite.exec(`INSERT INTO tx_probe (v) VALUES ('atomic-${i}')`);
              active -= 1;
              return i;
            })
          : tx.runInTx(async () => {
              active += 1;
              maxActive = Math.max(maxActive, active);
              const barrier = barriers.get(i)!;
              barrier.entered.resolve();
              await barrier.release.promise;
              sqlite.exec(`INSERT INTO tx_probe (v) VALUES ('tx-${i}')`);
              active -= 1;
              return i;
            }),
      );

      for (const [, barrier] of barriers) {
        await barrier.entered.promise;
        await flushMicrotasks(4);
        expect(active).toBe(1);
        barrier.release.resolve();
      }

      expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(maxActive).toBe(1);
      expect(probeCount(sqlite)).toBe(10);

      const boom = await captureError(tx.runInTx(() => Promise.reject(new Error("boom"))));
      expect(boom.message).toBe("boom");
      const recovered = await tx.runInTx(() => {
        sqlite.exec("INSERT INTO tx_probe (v) VALUES ('after-boom')");
        return Promise.resolve("recovered");
      });
      expect(recovered).toBe("recovered");
      expect(probeCount(sqlite)).toBe(11);
    });
  });

  test("a leaked foreign transaction fails fast instead of being rolled back by the next writer", async () => {
    await withTxProbeDb(async ({ sqlite, tx }) => {
      sqlite.exec("BEGIN");
      sqlite.exec("INSERT INTO tx_probe (v) VALUES ('foreign')");
      const err = await captureError(tx.runInTx(() => Promise.resolve("never")));
      expect(err.message).toMatch(/still open/);
      expect(sqlite.inTransaction).toBe(true);
      expect(probeCount(sqlite)).toBe(1);
      sqlite.exec("ROLLBACK");
      expect(probeCount(sqlite)).toBe(0);
    });
  });

  test("waitForActiveTransactionToSettle waits through queued T1 -> T2 rollback and breaks out on unmanaged BEGIN", async () => {
    await withTxProbeDb(async ({ sqlite, tx }) => {
      const t1Entered = createDeferred();
      const t1Release = createDeferred();
      const t2Entered = createDeferred();
      const t2Release = createDeferred();

      const t1 = tx.runInTx(async () => {
        t1Entered.resolve();
        await t1Release.promise;
      });
      await t1Entered.promise;
      expect(sqlite.inTransaction).toBe(true);

      // Queue T2 behind T1, then start reader barrier while T1 is still open
      const t2 = tx
        .runInTx(async () => {
          sqlite.exec("INSERT INTO tx_probe (v) VALUES ('t2-uncommitted')");
          t2Entered.resolve();
          await t2Release.promise;
          throw new Error("t2-rollback");
        })
        .catch((err: unknown) => err);

      let waiterResolved = false;
      const waiter = tx.waitForActiveTransactionToSettle().then(() => {
        waiterResolved = true;
        return { inTx: sqlite.inTransaction, count: probeCount(sqlite) };
      });

      t1Release.resolve();
      await t1;
      await t2Entered.promise;
      await flushMicrotasks(2);
      // T2 holds an uncommitted write right now; waiter MUST NOT have resolved into T2
      expect(waiterResolved).toBe(false);
      expect(sqlite.inTransaction).toBe(true);

      t2Release.resolve();
      const t2Err = await t2;
      expect(t2Err).toBeInstanceOf(Error);
      const stateWhenWaiterResolved = await waiter;
      expect(waiterResolved).toBe(true);
      expect(stateWhenWaiterResolved).toEqual({ inTx: false, count: 0 });

      // Waiter started before T2 queues must still never observe T2's uncommitted state
      const t3Entered = createDeferred();
      const t3Release = createDeferred();
      const t4Entered = createDeferred();
      const t4Release = createDeferred();
      const t3 = tx.runInTx(async () => {
        t3Entered.resolve();
        await t3Release.promise;
      });
      await t3Entered.promise;
      const earlyWaiter = tx.waitForActiveTransactionToSettle().then(() => ({
        inTx: sqlite.inTransaction,
        count: probeCount(sqlite),
      }));
      const t4 = tx
        .runInTx(async () => {
          sqlite.exec("INSERT INTO tx_probe (v) VALUES ('t4-uncommitted')");
          t4Entered.resolve();
          await t4Release.promise;
          throw new Error("t4-rollback");
        })
        .catch((err: unknown) => err);
      t3Release.resolve();
      await t3;
      await t4Entered.promise;
      t4Release.resolve();
      await t4;
      const earlyState = await earlyWaiter;
      expect(earlyState).toEqual({ inTx: false, count: 0 });

      // Raw unmanaged BEGIN (outside runner mutex) must exit immediately without looping forever
      sqlite.exec("BEGIN");
      await tx.waitForActiveTransactionToSettle();
      expect(sqlite.inTransaction).toBe(true);
      sqlite.exec("ROLLBACK");
      expect(sqlite.inTransaction).toBe(false);
    });
  });
});

describe("SQLite FTS objects trash guard", () => {
  test("searchFts with includeSystem: true never returns FTS rows whose parent objects is trashed", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const searchFts = kernel.searchRag;
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: SPC_INB, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS }).run();
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_sys_carrier", workspaceId: WS_ID, spaceId: SPC_INB });
      db.insert(documents).values({ id: "doc_sys_carrier", workspaceId: WS_ID, spaceId: SPC_INB, kind: "article", title: "System carrier", slug: "sys-carrier", visibility: "system_hidden", createdAt: TS, updatedAt: TS }).run();

      await searchFts.upsertSearchIndexAndFts({
        entityKey: "doc:doc_sys_carrier",
        workspaceId: WS_ID,
        entityType: "document",
        entitySubtype: "article",
        entityId: "doc_sys_carrier",
        scopeRootId: "doc_sys_carrier",
        spaceId: SPC_INB,
        title: "System carrier",
        body: "zombiefragment unique token",
        updatedAt: TS,
      });

      const beforeTrash = await searchFts.searchFts(WS_ID, "zombiefragment", { includeSystem: true });
      expect(beforeTrash.map((hit) => hit.documentId)).toContain("doc_sys_carrier" as never);

      // Simulate stale search_index row while objects is marked trashed
      sqlite.query("UPDATE objects SET trashed_at = ? WHERE id = ?").run(TS, "doc_sys_carrier");

      const afterTrash = await searchFts.searchFts(WS_ID, "zombiefragment", { includeSystem: true });
      expect(afterTrash).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });
});
