import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { asDocumentId, asOutlineNodeId, asSpaceId, asUserId, asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { documents, outlineNodes, spaces, workspaces } from "../../schema/sqlite.ts";
import { MAX_RETAINED_REVISIONS_PER_DOCUMENT, MAX_REVISIONS_LIMIT } from "./stores/prose-tree/types.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import { SqliteTransactionRunner, type TxObservabilityMetrics } from "./transaction.ts";

const TS = "2026-12-04T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");
const SPC_PRJ = asSpaceId("spc_projects");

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

function createDeterministicRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("SQLite Transaction Concurrency & Isolation", () => {
  test("P0-1: concurrent write B queues behind transaction A and survives when A rolls back", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const tx = kernel.tx;
      db.insert(workspaces).values({ id: WS_ID, slug: "p", name: "P", ownerUserId: asUserId("u"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: SPC_RES, workspaceId: WS_ID, slug: "r", name: "R", createdAt: TS, updatedAt: TS }).run();

      const aInsideTx = createDeferred();
      const aCanRollback = createDeferred();
      const events: string[] = [];

      const reqAPromise = tx
        .runInTx(async () => {
          upsertObjectRootSync(db, { entityType: "document", entityId: "doc_a_rollback", workspaceId: WS_ID, spaceId: SPC_RES, createdAt: TS, updatedAt: TS });
          db.insert(documents).values({ id: "doc_a_rollback", workspaceId: WS_ID, spaceId: SPC_RES, kind: "article", title: "Doc A", slug: "doc-a", createdAt: TS, updatedAt: TS }).run();
          events.push("a:entered");
          aInsideTx.resolve();
          await aCanRollback.promise;
          events.push("a:throwing");
          throw new Error("boom");
        })
        .catch((err: unknown) => err);

      await aInsideTx.promise;
      let bResolvedBeforeA = false;
      const docBPromise = tx
        .runAtomic(() => {
          upsertObjectRootSync(db, { entityType: "document", entityId: "doc_b_commit", workspaceId: WS_ID, spaceId: SPC_RES, createdAt: TS, updatedAt: TS });
          db.insert(documents).values({ id: "doc_b_commit", workspaceId: WS_ID, spaceId: SPC_RES, kind: "article", title: "Doc B", slug: "doc-b", createdAt: TS, updatedAt: TS }).run();
          return "doc_b_commit";
        })
        .then((id) => {
          bResolvedBeforeA = true;
          events.push("b:resolved");
          return id;
        });

      await flushMicrotasks();
      expect(bResolvedBeforeA).toBe(false);
      aCanRollback.resolve();
      const [errA, docBId] = await Promise.all([reqAPromise, docBPromise]);
      expect(errA).toBeInstanceOf(Error);
      expect(docBId).toBe("doc_b_commit");
      expect(events).toEqual(["a:entered", "a:throwing", "b:resolved"]);

      expect(db.select({ id: documents.id }).from(documents).where(eq(documents.id, "doc_a_rollback")).get()).toBeUndefined();
      expect(db.select({ id: documents.id }).from(documents).where(eq(documents.id, "doc_b_commit")).get()?.id).toBe("doc_b_commit");
    } finally {
      sqlite.close();
    }
  });

  test("runSyncAtomic throws invariant violation when called outside active tx context while another tx is in flight", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const tx = kernel.tx;
      const inFlight = createDeferred();
      const canFinish = createDeferred();
      const txPromise = tx.runInTx(async () => {
        inFlight.resolve();
        await canFinish.promise;
      });
      await inFlight.promise;
      expect(sqlite.inTransaction).toBe(true);
      expect(() => tx.runSyncAtomic(() => 42)).toThrow(/Invariant violation: runSyncAtomic called outside active tx context/);
      canFinish.resolve();
      await txPromise;
    } finally {
      sqlite.close();
    }
  });

  test("runInTx emits observability metrics and slow-tx alerts deterministically", async () => {
    const { sqlite } = createSqliteDatabase(":memory:");
    try {
      const allMetrics: TxObservabilityMetrics[] = [];
      const slowMetrics: TxObservabilityMetrics[] = [];
      const tx = new SqliteTransactionRunner(sqlite, {
        slowThresholdMs: -1,
        onMetrics: (m) => allMetrics.push(m),
        onSlowTx: (m) => slowMetrics.push(m),
      });

      const p1Entered = createDeferred();
      const releaseP1 = createDeferred();
      const order: string[] = [];
      const p1 = tx.runInTx(async () => {
        order.push("p1:enter");
        p1Entered.resolve();
        await releaseP1.promise;
        order.push("p1:exit");
        return "first";
      });
      await p1Entered.promise;
      const p2 = tx.runAtomic(() => {
        order.push("p2:enter");
        return "second";
      });
      await flushMicrotasks();
      expect(order).toEqual(["p1:enter"]);

      releaseP1.resolve();
      expect(await Promise.all([p1, p2])).toEqual(["first", "second"]);
      expect(order).toEqual(["p1:enter", "p1:exit", "p2:enter"]);
      expect(allMetrics).toHaveLength(2);
      expect(slowMetrics).toHaveLength(2);

      const silentSlow: TxObservabilityMetrics[] = [];
      await new SqliteTransactionRunner(sqlite, { slowThresholdMs: Number.POSITIVE_INFINITY, onSlowTx: (m) => silentSlow.push(m) }).runAtomic(() => "fast");
      expect(silentSlow).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });

  test("1,000-round deterministic concurrency fuzz: 0 lost writes, 0 dirty writes, contiguous revision window, PRAGMA integrity_check = ok", async () => {
    const startedAt = performance.now();
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const tx = kernel.tx;
      const revisionRepo = kernel.proseTree;
      db.insert(workspaces).values({ id: WS_ID, slug: "p", name: "P", ownerUserId: asUserId("u"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values([
        { id: SPC_RES, workspaceId: WS_ID, slug: "r", name: "R", createdAt: TS, updatedAt: TS },
        { id: SPC_PRJ, workspaceId: WS_ID, slug: "prj", name: "Prj", createdAt: TS, updatedAt: TS },
      ]).run();

      const seedOutlineId = asDocumentId("doc_fuzz_outline");
      upsertObjectRootSync(db, { entityType: "document", entityId: seedOutlineId, workspaceId: WS_ID, spaceId: SPC_RES });
      db.insert(documents).values({ id: seedOutlineId, workspaceId: WS_ID, spaceId: SPC_RES, kind: "outline", title: "Fuzz Outline", slug: "fuzz-outline", version: 1, createdAt: TS, updatedAt: TS }).run();
      await revisionRepo.createRevision({ documentId: seedOutlineId, version: 1, contentMarkdown: "", actorType: "human" });

      const rng = createDeterministicRng(0x5a082026);
      const committedDocs: string[] = [];
      const abortedDocs: string[] = [];
      const committedNodes: string[] = [];
      const abortedNodes: string[] = [];
      let expectedOutlineVersion = 1;
      let totalOps = 0;

      const insertDocSync = (id: string, spaceId: string, kind: "article" | "clip") => {
        upsertObjectRootSync(db, { entityType: "document", entityId: id, workspaceId: WS_ID, spaceId: asSpaceId(spaceId) });
        db.insert(documents).values({ id, workspaceId: WS_ID, spaceId, kind, title: id, slug: id, createdAt: TS, updatedAt: TS }).run();
      };

      const ROUNDS = 1000;
      for (let round = 0; round < ROUNDS; round += 1) {
        const batchSize = 3 + Math.floor(rng() * 3);
        const batchTasks: Array<Promise<void>> = [];
        for (let opIdx = 0; opIdx < batchSize; opIdx += 1) {
          totalOps += 1;
          const opType = Math.floor(rng() * 5);
          const yieldAsync = rng() < 0.5;

          if (opType === 0) {
            const outerId = `doc_fuzz_c_${round}_${opIdx}`;
            const innerId = `doc_fuzz_sp_a_${round}_${opIdx}`;
            const doNestedAbort = rng() < 0.35;
            batchTasks.push(
              tx.runInTx(async () => {
                insertDocSync(outerId, SPC_RES, "article");
                if (yieldAsync) await Promise.resolve();
                if (doNestedAbort) {
                  try {
                    await tx.runInTx(() => {
                      insertDocSync(innerId, SPC_RES, "article");
                      throw new Error("fuzz-inner-savepoint-abort");
                    });
                  } catch (err) {
                    if (!(err instanceof Error) || err.message !== "fuzz-inner-savepoint-abort") throw err;
                  }
                  abortedDocs.push(innerId);
                }
                committedDocs.push(outerId);
              }),
            );
          } else if (opType === 1) {
            const abortDocId = `doc_fuzz_a_${round}_${opIdx}`;
            const abortNodeId = asOutlineNodeId(`nod_fuzz_a_${round}_${opIdx}`);
            abortedDocs.push(abortDocId);
            abortedNodes.push(abortNodeId);
            batchTasks.push(
              tx
                .runInTx(async () => {
                  insertDocSync(abortDocId, SPC_RES, "article");
                  db.insert(outlineNodes).values({ id: abortNodeId, documentId: seedOutlineId, orderKey: `zz_${round}_${opIdx}`, contentMarkdown: "aborted", createdAt: TS, updatedAt: TS }).run();
                  if (yieldAsync) await Promise.resolve();
                  throw new Error("fuzz-intentional-rollback");
                })
                .catch((err: unknown) => {
                  if (!(err instanceof Error) || err.message !== "fuzz-intentional-rollback") throw err;
                }),
            );
          } else if (opType === 2) {
            const docId = `doc_fuzz_s_${round}_${opIdx}`;
            batchTasks.push(tx.runAtomic(() => insertDocSync(docId, SPC_PRJ, "clip")).then(() => { committedDocs.push(docId); }));
          } else {
            const nodeId = asOutlineNodeId(`nod_fuzz_c_${round}_${opIdx}`);
            batchTasks.push(
              tx
                .runInTx(async () => {
                  const cur = db.select({ version: documents.version }).from(documents).where(eq(documents.id, seedOutlineId)).get()!;
                  db.insert(outlineNodes).values({ id: nodeId, documentId: seedOutlineId, orderKey: `a_${String(round).padStart(4, "0")}_${opIdx}`, contentMarkdown: `Node ${round}-${opIdx}`, createdAt: TS, updatedAt: TS }).run();
                  await revisionRepo.recordOutlinePostMutationRevision({ documentId: seedOutlineId, currentVersion: cur.version, actorType: "human", changeSummary: `fuzz ${round}-${opIdx}` });
                })
                .then(() => {
                  committedNodes.push(nodeId);
                  expectedOutlineVersion += 1;
                }),
            );
          }
        }
        const settled = await Promise.allSettled(batchTasks);
        for (const s of settled) {
          if (s.status === "rejected") throw s.reason;
        }
      }

      const persistedDocs = new Set(sqlite.query<{ id: string }, []>("SELECT id FROM documents").all().map((r) => r.id));
      for (const id of committedDocs) expect(persistedDocs.has(id)).toBe(true);
      for (const id of abortedDocs) expect(persistedDocs.has(id)).toBe(false);

      const persistedNodes = new Set(sqlite.query<{ id: string }, [string]>("SELECT id FROM outline_nodes WHERE document_id = ?").all(seedOutlineId).map((r) => r.id));
      for (const id of committedNodes) expect(persistedNodes.has(id)).toBe(true);
      for (const id of abortedNodes) expect(persistedNodes.has(id)).toBe(false);

      const finalDoc = db.select({ version: documents.version }).from(documents).where(eq(documents.id, seedOutlineId)).get();
      expect(finalDoc?.version).toBe(expectedOutlineVersion);

      const revisions = await revisionRepo.listRevisions(seedOutlineId, { limit: MAX_REVISIONS_LIMIT });
      expect(revisions.length).toBe(Math.min(MAX_RETAINED_REVISIONS_PER_DOCUMENT, expectedOutlineVersion));
      expect(revisions[0]?.version).toBe(expectedOutlineVersion);
      for (let i = 1; i < revisions.length; i += 1) {
        expect(revisions[i - 1]!.version - revisions[i]!.version).toBe(1);
      }

      expect(sqlite.query<{ integrity_check: string }, []>("PRAGMA integrity_check;").get()?.integrity_check).toBe("ok");
      console.info(`[tx-concurrency-fuzz] rounds=${ROUNDS} ops=${totalOps} outlineVersion=${expectedOutlineVersion} elapsedMs=${(performance.now() - startedAt).toFixed(1)}`);
    } finally {
      sqlite.close();
    }
  }, 30_000);
});
