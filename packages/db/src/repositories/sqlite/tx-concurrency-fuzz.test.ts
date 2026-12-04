import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
  SqliteTransactionRunner,
  type TxObservabilityMetrics,
} from "../../index.ts";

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
    const { sqlite, db } = createSqliteDatabase(":memory:");
    const repos = createSqliteRepositories(sqlite, db);
    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });

      let markAInsideTx!: () => void;
      const aInsideTx = new Promise<void>((resolve) => {
        markAInsideTx = resolve;
      });
      let allowARollback!: () => void;
      const aCanRollback = new Promise<void>((resolve) => {
        allowARollback = resolve;
      });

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
          markAInsideTx();
          await aCanRollback;
          throw new Error("boom");
        })
        .catch((err: unknown) => err);

      await aInsideTx;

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
          return doc;
        });

      // Give event loop a chance to prove B does NOT steal A's in-flight transaction.
      await Bun.sleep(10);
      expect(bResolvedBeforeA).toBe(false);

      allowARollback();
      const [errA, docB] = await Promise.all([reqAPromise, docBPromise]);
      expect(errA).toBeInstanceOf(Error);
      expect(docB.id).toBeTruthy();

      // Request B succeeded; Request A's rollback must NOT evaporate Request B's row!
      const persistedB = await repos.document.getDocumentById(workspace.id, docB.id);
      expect(persistedB).not.toBeNull();
      expect(persistedB?.title).toBe("Doc B (committed independently)");
    } finally {
      sqlite.close();
    }
  });

  test("runSyncAtomic throws invariant violation when called outside active tx context while another tx is in flight", async () => {
    const { sqlite } = createSqliteDatabase(":memory:");
    const tx = new SqliteTransactionRunner(sqlite);
    try {
      let markInFlight!: () => void;
      const inFlight = new Promise<void>((resolve) => {
        markInFlight = resolve;
      });
      let releaseTx!: () => void;
      const canFinish = new Promise<void>((resolve) => {
        releaseTx = resolve;
      });

      const txPromise = tx.runInTx(async () => {
        markInFlight();
        await canFinish;
      });

      await inFlight;
      expect(sqlite.inTransaction).toBe(true);
      expect(() => tx.runSyncAtomic(() => 42)).toThrow(
        /Invariant violation: runSyncAtomic called outside active tx context/,
      );

      releaseTx();
      await txPromise;
    } finally {
      sqlite.close();
    }
  });

  test("runInTx emits observability metrics and slow-tx alerts for queuedMs/txDurationMs over threshold", async () => {
    const { sqlite } = createSqliteDatabase(":memory:");
    const allMetrics: TxObservabilityMetrics[] = [];
    const slowMetrics: TxObservabilityMetrics[] = [];
    const tx = new SqliteTransactionRunner(sqlite, {
      slowThresholdMs: 12,
      onMetrics: (m) => allMetrics.push(m),
      onSlowTx: (m) => slowMetrics.push(m),
    });
    try {
      const p1 = tx.runInTx(async () => {
        await Bun.sleep(20);
        return "first";
      });
      const p2 = tx.runAtomic(() => "second");
      await Promise.all([p1, p2]);

      expect(allMetrics.length).toBe(2);
      expect(allMetrics[0]?.kind).toBe("runInTx");
      expect(allMetrics[0]?.outcome).toBe("committed");
      expect(allMetrics[0]?.txDurationMs).toBeGreaterThan(12);
      expect(allMetrics[1]?.kind).toBe("runAtomic");
      expect(allMetrics[1]?.queuedMs).toBeGreaterThan(10);
      expect(slowMetrics.length).toBe(2);
    } finally {
      sqlite.close();
    }
  });

  test("1,000-round deterministic concurrency fuzz: 0 lost writes, 0 dirty writes, 0 deadlocks/SQLITE_BUSY/constraint 500, PRAGMA integrity_check = ok", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    const repos = createSqliteRepositories(sqlite, db);
    const startedAt = performance.now();

    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });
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
                  .updateOutlineNode(workspace.id, seedOutline.id, existingNodeId, {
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

      // Verify outline document version and contiguous revisions
      const finalOutline = await repos.document.getDocumentById(workspace.id, seedOutline.id);
      expect(finalOutline?.version).toBe(expectedOutlineVersion);
      const revisions = await repos.revisionLink.listRevisions(seedOutline.id);
      expect(revisions.length).toBe(expectedOutlineVersion);

      const integrity = sqlite
        .query<{ integrity_check: string }, []>("PRAGMA integrity_check;")
        .get();
      expect(integrity?.integrity_check).toBe("ok");

      const elapsedMs = Number((performance.now() - startedAt).toFixed(1));
      console.info(
        `[tx-concurrency-fuzz] rounds=${ROUNDS} ops=${totalOps} committedDocs=${expectedCommittedDocIds.length} abortedDocs=${expectedAbortedDocIds.length} committedNodes=${expectedCommittedNodeIds.length} abortedNodes=${expectedAbortedNodeIds.length} outlineVersion=${expectedOutlineVersion} elapsedMs=${elapsedMs}`,
      );
    } finally {
      sqlite.close();
    }
  }, 30_000);
});
