import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  MAX_RETAINED_REVISIONS_PER_DOCUMENT,
  MAX_REVISIONS_LIMIT,
  SqliteTransactionRunner,
  type TxObservabilityMetrics,
} from "../../index.ts";
import { withTestDb } from "../../test-helpers/sqlite-harness.ts";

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
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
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
  test("P0-1: concurrent request B write outside request A runInTx queues safely and survives when A rolls back", async () => {
    await withTestDb(
      async ({ repos, workspace }) => {
        const aInsideTx = createDeferred();
        const aCanRollback = createDeferred();
        const events: string[] = [];

        const reqAPromise = repos.tx
          .runInTx(async () => {
            await repos.document.createDocument(workspace.id, {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Doc A (will rollback)",
              contentMarkdown: "# Doc A",
              tags: [],
              pinned: false,
            });
            events.push("a:entered");
            aInsideTx.resolve();
            await aCanRollback.promise;
            events.push("a:throwing");
            throw new Error("boom");
          })
          .catch((err: unknown) => err);

        await aInsideTx.promise;

        // Request B executes independently outside Request A's AsyncLocalStorage tx context.
        let bResolvedBeforeA = false;
        const docBPromise = repos.document
          .createDocument(workspace.id, {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Doc B (committed independently)",
            contentMarkdown: "# Doc B",
            tags: [],
            pinned: false,
          })
          .then((doc) => {
            bResolvedBeforeA = true;
            events.push("b:resolved");
            return doc;
          });

        // Drain microtasks to prove B remains queued behind A's in-flight mutex.
        await flushMicrotasks();
        expect(bResolvedBeforeA).toBe(false);

        aCanRollback.resolve();
        const [errA, docB] = await Promise.all([reqAPromise, docBPromise]);
        expect(errA).toBeInstanceOf(Error);
        expect(docB.id).toBeTruthy();
        expect(events).toEqual(["a:entered", "a:throwing", "b:resolved"]);

        // Request B succeeded; Request A's rollback must NOT evaporate Request B's row!
        const persistedB = await repos.document.getDocumentById(workspace.id, docB.id);
        expect(persistedB).not.toBeNull();
        expect(persistedB?.title).toBe("Doc B (committed independently)");
      },
      { dailyDate: "2026-12-04" },
    );
  });

  test("runSyncAtomic throws invariant violation when called outside active tx context while another tx is in flight", async () => {
    await withTestDb(
      async ({ sqlite }) => {
        const tx = new SqliteTransactionRunner(sqlite);
        const inFlight = createDeferred();
        const canFinish = createDeferred();

        const txPromise = tx.runInTx(async () => {
          inFlight.resolve();
          await canFinish.promise;
        });

        await inFlight.promise;
        expect(sqlite.inTransaction).toBe(true);
        expect(() => tx.runSyncAtomic(() => 42)).toThrow(
          /Invariant violation: runSyncAtomic called outside active tx context/,
        );

        canFinish.resolve();
        await txPromise;
      },
      { skipSeed: true },
    );
  });

  test("runInTx emits observability metrics and slow-tx alerts deterministically", async () => {
    await withTestDb(
      async ({ sqlite }) => {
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
        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toBe("first");
        expect(r2).toBe("second");
        expect(order).toEqual(["p1:enter", "p1:exit", "p2:enter"]);

        expect(allMetrics).toHaveLength(2);
        expect(allMetrics[0]?.kind).toBe("runInTx");
        expect(allMetrics[0]?.outcome).toBe("committed");
        expect(allMetrics[0]?.txDurationMs).toBeGreaterThanOrEqual(0);
        expect(allMetrics[1]?.kind).toBe("runAtomic");
        expect(allMetrics[1]?.outcome).toBe("committed");
        expect(allMetrics[1]?.queuedMs).toBeGreaterThanOrEqual(0);
        expect(slowMetrics).toHaveLength(2);

        // Verify slow-tx alert does not fire when threshold exceeds measured durations.
        const silentSlowAlerts: TxObservabilityMetrics[] = [];
        const fastTx = new SqliteTransactionRunner(sqlite, {
          slowThresholdMs: Number.POSITIVE_INFINITY,
          onSlowTx: (m) => silentSlowAlerts.push(m),
        });
        await fastTx.runAtomic(() => "fast");
        expect(silentSlowAlerts).toHaveLength(0);
      },
      { skipSeed: true },
    );
  });

  test("1,000-round deterministic concurrency fuzz: 0 lost writes, 0 dirty writes, 0 deadlocks/SQLITE_BUSY/constraint 500, PRAGMA integrity_check = ok", async () => {
    const startedAt = performance.now();
    await withTestDb(
      async ({ sqlite, repos, workspace }) => {
      const seedOutline = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Fuzz Target Outline",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      });
      const seedArticle = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Fuzz Target Article",
        contentMarkdown: "# Seed\n",
        tags: [],
        pinned: false,
      });

      const rng = createDeterministicRng(0x5a082026);
      const expectedCommittedDocIds: string[] = [];
      const expectedAbortedDocIds: string[] = [];
      const expectedCommittedNodeIds: string[] = [];
      const expectedAbortedNodeIds: string[] = [];
      let expectedOutlineVersion = seedOutline.version;
      let totalOps = 0;
      let unexpectedErrors = 0;

      const ROUNDS = 1000;
      for (let round = 0; round < ROUNDS; round++) {
        const batchSize = 3 + Math.floor(rng() * 3); // 3..5 concurrent operations per round
        const tasks: Array<Promise<void>> = [];

        for (let opIdx = 0; opIdx < batchSize; opIdx++) {
          totalOps++;
          const opType = Math.floor(rng() * 6);
          const yieldAsync = rng() < 0.5;

          if (opType === 0) {
            // Delayed runInTx commit (with optional nested savepoint rollback)
            const outerDocId = asDocumentId(`doc_fuzz_c_${round}_${opIdx}`);
            const innerAbortDocId = asDocumentId(`doc_fuzz_sp_a_${round}_${opIdx}`);
            const doNestedAbort = rng() < 0.35;

            tasks.push(
              repos.tx.runInTx(async () => {
                await repos.document.createDocument(
                  workspace.id,
                  {
                    spaceId: DEFAULT_SPACE_IDS.research,
                    kind: "article",
                    title: `Commit ${round}-${opIdx}`,
                    contentMarkdown: `Body ${round}-${opIdx}`,
                    tags: [],
                    pinned: false,
                  },
                  { id: outerDocId },
                );
                if (yieldAsync) {
                  await Promise.resolve();
                }
                if (doNestedAbort) {
                  try {
                    await repos.tx.runInTx(async () => {
                      await repos.document.createDocument(
                        workspace.id,
                        {
                          spaceId: DEFAULT_SPACE_IDS.research,
                          kind: "article",
                          title: `Inner Abort ${round}-${opIdx}`,
                          contentMarkdown: "inner",
                          tags: [],
                          pinned: false,
                        },
                        { id: innerAbortDocId },
                      );
                      throw new Error("fuzz-inner-savepoint-abort");
                    });
                  } catch (err) {
                    if (!(err instanceof Error) || err.message !== "fuzz-inner-savepoint-abort") {
                      throw err;
                    }
                  }
                  expectedAbortedDocIds.push(innerAbortDocId);
                }
                expectedCommittedDocIds.push(outerDocId);
              }),
            );
          } else if (opType === 1) {
            // Delayed runInTx rollback (must not leak doc or node)
            const abortDocId = asDocumentId(`doc_fuzz_a_${round}_${opIdx}`);
            const abortNodeId = asOutlineNodeId(`nod_fuzz_a_${round}_${opIdx}`);
            expectedAbortedDocIds.push(abortDocId);
            expectedAbortedNodeIds.push(abortNodeId);

            tasks.push(
              repos.tx
                .runInTx(async () => {
                  await repos.document.createDocument(
                    workspace.id,
                    {
                      spaceId: DEFAULT_SPACE_IDS.research,
                      kind: "article",
                      title: `Abort ${round}-${opIdx}`,
                      contentMarkdown: "aborted",
                      tags: [],
                      pinned: false,
                    },
                    { id: abortDocId },
                  );
                  await repos.outline.createOutlineNode(
                    workspace.id,
                    {
                      documentId: seedOutline.id,
                      contentMarkdown: `Aborted node ${round}-${opIdx}`,
                    },
                    { id: abortNodeId },
                  );
                  if (yieldAsync) {
                    await Promise.resolve();
                  }
                  throw new Error("fuzz-intentional-rollback");
                })
                .catch((err: unknown) => {
                  if (!(err instanceof Error) || err.message !== "fuzz-intentional-rollback") {
                    unexpectedErrors++;
                    throw err;
                  }
                }),
            );
          } else if (opType === 2) {
            // Standalone documentRepo.createDocument
            const docId = asDocumentId(`doc_fuzz_s_${round}_${opIdx}`);
            tasks.push(
              repos.document
                .createDocument(
                  workspace.id,
                  {
                    spaceId: DEFAULT_SPACE_IDS.projects,
                    kind: "clip",
                    title: `Standalone ${round}-${opIdx}`,
                    contentMarkdown: `Standalone body ${round}-${opIdx}`,
                    tags: [],
                    pinned: false,
                  },
                  { id: docId },
                )
                .then(() => {
                  expectedCommittedDocIds.push(docId);
                }),
            );
          } else if (opType === 3) {
            // Standalone documentRepo.updateDocument on seedArticle
            tasks.push(
              repos.document
                .updateDocument(workspace.id, seedArticle.id, {
                  contentMarkdown: `# Seed\nUpdated round ${round} op ${opIdx}`,
                  changeSummary: `fuzz ${round}-${opIdx}`,
                })
                .then(() => undefined),
            );
          } else if (opType === 4) {
            // Concurrent outline node creation on seedOutline
            const nodeId = asOutlineNodeId(`nod_fuzz_c_${round}_${opIdx}`);
            tasks.push(
              repos.outline
                .createOutlineNode(
                  workspace.id,
                  {
                    documentId: seedOutline.id,
                    contentMarkdown: `Outline item ${round}-${opIdx}`,
                  },
                  { id: nodeId },
                )
                .then(() => {
                  expectedCommittedNodeIds.push(nodeId);
                  expectedOutlineVersion++;
                }),
            );
          } else {
            // Concurrent outline update on an existing committed node (if any)
            const existingNodeId =
              expectedCommittedNodeIds.length > 0
                ? expectedCommittedNodeIds[
                    Math.floor(rng() * expectedCommittedNodeIds.length)
                  ]
                : undefined;
            if (existingNodeId) {
              tasks.push(
                repos.outline
                  .updateOutlineNode(workspace.id, seedOutline.id, asOutlineNodeId(existingNodeId), {
                    contentMarkdown: `Edited at ${round}-${opIdx}`,
                  })
                  .then(() => {
                    expectedOutlineVersion++;
                  }),
              );
            } else {
              const fallbackNodeId = asOutlineNodeId(`nod_fuzz_f_${round}_${opIdx}`);
              tasks.push(
                repos.outline
                  .createOutlineNode(
                    workspace.id,
                    {
                      documentId: seedOutline.id,
                      contentMarkdown: `Fallback item ${round}-${opIdx}`,
                    },
                    { id: fallbackNodeId },
                  )
                  .then(() => {
                    expectedCommittedNodeIds.push(fallbackNodeId);
                    expectedOutlineVersion++;
                  }),
              );
            }
          }
        }

        const settled = await Promise.allSettled(tasks);
        for (const outcome of settled) {
          if (outcome.status === "rejected") {
            unexpectedErrors++;
            throw outcome.reason;
          }
        }
      }

      expect(unexpectedErrors).toBe(0);

      // Verify 100% of committed docs exist (0 lost writes)
      const persistedDocIds = new Set(
        sqlite
          .query<{ id: string }, []>("SELECT id FROM documents")
          .all()
          .map((r) => r.id),
      );
      for (const committedId of expectedCommittedDocIds) {
        expect(persistedDocIds.has(committedId)).toBe(true);
      }
      // Verify 0% of aborted docs exist (0 dirty writes)
      for (const abortedId of expectedAbortedDocIds) {
        expect(persistedDocIds.has(abortedId)).toBe(false);
      }

      // Verify 100% of committed outline nodes exist and 0% of aborted outline nodes exist
      const persistedNodeIds = new Set(
        sqlite
          .query<{ id: string }, [string]>("SELECT id FROM outline_nodes WHERE document_id = ?")
          .all(seedOutline.id)
          .map((r) => r.id),
      );
      for (const nodeId of expectedCommittedNodeIds) {
        expect(persistedNodeIds.has(nodeId)).toBe(true);
      }
      for (const abortedNodeId of expectedAbortedNodeIds) {
        expect(persistedNodeIds.has(abortedNodeId)).toBe(false);
      }

      // Verify outline document version and a contiguous, bounded revision window.
      const finalOutline = await repos.document.getDocumentById(workspace.id, seedOutline.id);
      expect(finalOutline?.version).toBe(expectedOutlineVersion);
      const revisions = await repos.revisionLink.listRevisions(seedOutline.id, {
        limit: MAX_REVISIONS_LIMIT,
      });
      expect(revisions.length).toBe(
        Math.min(MAX_RETAINED_REVISIONS_PER_DOCUMENT, expectedOutlineVersion),
      );
      expect(revisions[0]?.version).toBe(expectedOutlineVersion);
      for (let i = 1; i < revisions.length; i += 1) {
        expect(revisions[i - 1]!.version - revisions[i]!.version).toBe(1);
      }
      expect(revisions[revisions.length - 1]?.version).toBe(
        expectedOutlineVersion - revisions.length + 1,
      );

      const integrity = sqlite
        .query<{ integrity_check: string }, []>("PRAGMA integrity_check;")
        .get();
      expect(integrity?.integrity_check).toBe("ok");

      const elapsedMs = Number((performance.now() - startedAt).toFixed(1));
      console.info(
        `[tx-concurrency-fuzz] rounds=${ROUNDS} ops=${totalOps} committedDocs=${expectedCommittedDocIds.length} abortedDocs=${expectedAbortedDocIds.length} committedNodes=${expectedCommittedNodeIds.length} abortedNodes=${expectedAbortedNodeIds.length} outlineVersion=${expectedOutlineVersion} elapsedMs=${elapsedMs}`,
      );
      },
      { dailyDate: "2026-12-04" },
    );
  }, 30_000);
});
