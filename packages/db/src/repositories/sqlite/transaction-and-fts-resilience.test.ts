import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { asSpaceId, asUserId, asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { documents, documentTriage, entityTags, spaces, workspaces } from "../../schema/sqlite.ts";
import { registerEntityRootSync } from "./entity-root.repo.ts";
import {
  chunkIdsForInArray,
  IN_ARRAY_CHUNK_SIZE,
  loadTagsForEntitiesSync,
  loadTriageForDocumentsSync,
} from "./helpers/index.ts";
import { createSqliteSearchFtsRepo } from "./search-fts.repo.ts";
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
      db.insert(documents).values({ id: "doc_carrier", workspaceId: WS_ID, spaceId: SPC_INB, kind: "article", title: "Chunked", slug: "chunked", createdAt: TS, updatedAt: TS }).run();
      registerEntityRootSync(db, { entityType: "document", entityId: "doc_carrier", workspaceId: WS_ID, spaceId: SPC_INB });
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
});

describe("SQLite FTS entity_roots trash guard", () => {
  test("searchFts with includeSystem: true never returns FTS rows whose parent entity_roots is trashed", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const searchFts = createSqliteSearchFtsRepo({ sqlite, db, tx: new SqliteTransactionRunner(sqlite) });
      db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: SPC_INB, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS }).run();
      db.insert(documents).values({ id: "doc_sys_carrier", workspaceId: WS_ID, spaceId: SPC_INB, kind: "article", title: "System carrier", slug: "sys-carrier", visibility: "system_hidden", createdAt: TS, updatedAt: TS }).run();
      registerEntityRootSync(db, { entityType: "document", entityId: "doc_sys_carrier", workspaceId: WS_ID, spaceId: SPC_INB });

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

      // Simulate stale search_index row while entity_roots is marked trashed
      sqlite.query("UPDATE entity_roots SET trashed_at = ? WHERE entity_id = ?").run(TS, "doc_sys_carrier");

      const afterTrash = await searchFts.searchFts(WS_ID, "zombiefragment", { includeSystem: true });
      expect(afterTrash).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });
});
