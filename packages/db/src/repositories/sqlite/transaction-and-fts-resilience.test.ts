import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { extractMarkdownTasks } from "@inkade/core";
import { DEFAULT_SPACE_IDS, SqliteTransactionRunner } from "../../index.ts";
import { seedTestDocument, withTestDb } from "../../test-helpers/sqlite-harness.ts";
import {
  chunkIdsForInArray,
  IN_ARRAY_CHUNK_SIZE,
  loadTagsForDocumentsSync,
  loadTriageForDocumentsSync,
} from "./helpers.ts";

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

function probeCount(sqlite: Database): number {
  const row = sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM tx_probe").get();
  return row?.c ?? 0;
}

async function withTxProbeDb(
  fn: (ctx: { sqlite: Database; tx: SqliteTransactionRunner }) => Promise<void>,
): Promise<void> {
  await withTestDb(
    async ({ sqlite }) => {
      sqlite.exec("CREATE TABLE tx_probe (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT NOT NULL)");
      await fn({ sqlite, tx: new SqliteTransactionRunner(sqlite) });
    },
    { skipSeed: true },
  );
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

  test("loadTagsForDocumentsSync / loadTriageForDocumentsSync survive 65,000 ids", async () => {
    await withTestDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          title: "Chunked tag carrier",
          contentMarkdown: "body",
          tags: ["chunked-tag"],
        });
        ctx.sqlite
          .query(
            "INSERT INTO document_triage (document_id, workspace_id, archived, snoozed_until, marked_unread, updated_at) VALUES (?, ?, 1, NULL, 0, ?)",
          )
          .run(doc.id, ctx.workspace.id, new Date().toISOString());

        const ids = Array.from({ length: 65_000 }, (_, i) => `doc_missing_${i}`);
        ids[40_000] = doc.id;

        const tags = loadTagsForDocumentsSync(ctx.db, ids);
        expect(tags.get(doc.id)).toEqual(["chunked-tag"]);
        const triage = loadTriageForDocumentsSync(ctx.db, ids);
        expect(triage.get(doc.id)?.archived).toBe(true);
      },
      { dailyDate: "2026-12-04" },
    );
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
        if (i % 3 !== 0) {
          barriers.set(i, { entered: createDeferred(), release: createDeferred() });
        }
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

      // Step through each async transaction barrier deterministically while all 10 jobs are queued.
      for (const [, barrier] of barriers) {
        await barrier.entered.promise;
        await flushMicrotasks(4);
        expect(active).toBe(1);
        barrier.release.resolve();
      }

      const results = await Promise.all(jobs);
      expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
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
      // The foreign transaction must survive: the runner never owns it.
      expect(sqlite.inTransaction).toBe(true);
      expect(probeCount(sqlite)).toBe(1);

      sqlite.exec("ROLLBACK");
      expect(probeCount(sqlite)).toBe(0);
    });
  });
});

describe("SQLite repository and FTS resilience invariants", () => {
  test("deleteSpaceIfEmpty refuses to delete a space that still has child spaces", async () => {
    await withTestDb(
      async ({ repos, workspace }) => {
        const parent = await repos.space.createSpace(workspace.id, { name: "Parent" });
        const child = await repos.space.createSpace(workspace.id, {
          name: "Child",
          parentId: parent.id,
        });

        expect(await repos.space.deleteSpaceIfEmpty(workspace.id, parent.id)).toBe(false);
        expect(await repos.space.getSpaceById(workspace.id, parent.id)).not.toBeNull();

        expect(await repos.space.deleteSpaceIfEmpty(workspace.id, child.id)).toBe(true);
        expect(await repos.space.deleteSpaceIfEmpty(workspace.id, parent.id)).toBe(true);
      },
      { dailyDate: "2026-12-04" },
    );
  });

  test("updateOutlineNode clears the stale scheduledSlot when scheduledStartMin becomes null", async () => {
    await withTestDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          kind: "outline",
          title: "Slot reset",
          contentMarkdown: "",
        });
        const node = await ctx.repos.outline.createOutlineNode(ctx.workspace.id, {
          documentId: doc.id,
          contentMarkdown: "Timed task",
          checked: false,
          scheduledDate: "2026-12-05",
          scheduledStartMin: 540,
        });
        expect(node.scheduledStartMin).toBe(540);
        expect(node.scheduledSlot).not.toBeNull();

        const updated = await ctx.repos.outline.updateOutlineNode(
          ctx.workspace.id,
          doc.id,
          node.id,
          {
            scheduledStartMin: null,
          },
        );
        expect(updated.scheduledStartMin).toBeUndefined();
        expect(updated.scheduledSlot).toBeUndefined();
      },
      { dailyDate: "2026-12-04" },
    );
  });

  test("createOutlineNode rejects an explicit orderKey that is not a valid fractional index", async () => {
    await withTestDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          kind: "outline",
          title: "Order key guard",
          contentMarkdown: "",
        });

        const err = await captureError(
          ctx.repos.outline.createOutlineNode(ctx.workspace.id, {
            documentId: doc.id,
            contentMarkdown: "bad key",
            orderKey: "not a valid key!",
          }),
        );
        expect(err).toMatchObject({ code: "VALIDATION_ERROR" });

        const valid = await ctx.repos.outline.createOutlineNode(ctx.workspace.id, {
          documentId: doc.id,
          contentMarkdown: "good key",
          orderKey: "a1",
        });
        expect(valid.orderKey).toBe("a1");
      },
      { dailyDate: "2026-12-04" },
    );
  });

  test("softDeleteOutlineNode unbinds live mirror nodes pointing into the deleted subtree", async () => {
    await withTestDb(
      async (ctx) => {
        const sourceDoc = await seedTestDocument(ctx, {
          kind: "outline",
          title: "Mirror source",
          contentMarkdown: "",
        });
        const mirrorDoc = await seedTestDocument(ctx, {
          spaceId: DEFAULT_SPACE_IDS.projects,
          kind: "outline",
          title: "Mirror host",
          contentMarkdown: "",
        });
        const canonical = await ctx.repos.outline.createOutlineNode(ctx.workspace.id, {
          documentId: sourceDoc.id,
          contentMarkdown: "Canonical task",
          checked: false,
        });
        const mirror = await ctx.repos.outline.createOutlineNode(ctx.workspace.id, {
          documentId: mirrorDoc.id,
          contentMarkdown: "Canonical task",
          checked: false,
          mirrorOfNodeId: canonical.id,
        });
        expect(mirror.mirrorOfNodeId).toBe(canonical.id);

        await ctx.repos.outline.softDeleteOutlineNode(ctx.workspace.id, sourceDoc.id, canonical.id);

        const afterDelete = await ctx.repos.outline.getOutlineNodeById(mirrorDoc.id, mirror.id);
        expect(afterDelete).not.toBeNull();
        expect(afterDelete?.deletedAt).toBeNull();
        expect(afterDelete?.mirrorOfNodeId).toBeNull();

        // Revision restore soft-deletes roots and resurrects the same node id; the mirror re-attaches.
        await ctx.repos.outline.upsertOutlineNodeFromSnapshot(sourceDoc.id, canonical, {
          contentText: canonical.contentText,
          noteMarkdown: canonical.noteMarkdown ?? "",
          noteText: canonical.noteText ?? "",
          updatedAt: new Date().toISOString(),
        });
        const afterRestore = await ctx.repos.outline.getOutlineNodeById(mirrorDoc.id, mirror.id);
        expect(afterRestore?.mirrorOfNodeId).toBe(canonical.id);
      },
      { dailyDate: "2026-12-04" },
    );
  });

  test("softDeleteOutlineNode unbinds thread bindings pointing into the deleted subtree", async () => {
    await withTestDb(
      async (ctx) => {
        const doc = await seedTestDocument(ctx, {
          kind: "outline",
          title: "Binding host",
          contentMarkdown: "",
        });
        const root = await ctx.repos.outline.createOutlineNode(ctx.workspace.id, {
          documentId: doc.id,
          contentMarkdown: "Root",
          checked: false,
        });
        const child = await ctx.repos.outline.createOutlineNode(ctx.workspace.id, {
          documentId: doc.id,
          parentNodeId: root.id,
          contentMarkdown: "Child",
          checked: false,
        });
        const binding = await ctx.repos.threadBinding.upsertThreadBinding(ctx.workspace.id, {
          documentId: doc.id,
          nodeId: child.id,
          adeKind: "bb",
          externalThreadId: "thr_binding_soft_delete_1",
          title: "bound",
          status: "running",
          unreadResult: false,
        });

        await ctx.repos.outline.softDeleteOutlineNode(ctx.workspace.id, doc.id, root.id);

        const after = await ctx.repos.threadBinding.listThreadBindings(ctx.workspace.id, {
          documentId: doc.id,
        });
        expect(after).toHaveLength(1);
        expect(after[0]?.id).toBe(binding.id);
        expect(after[0]?.nodeId).toBeNull();

        // The unbound binding is synced so replicas observe the detach.
        const changelog = ctx.sqlite
          .query<{ op: string }, [string]>(
            `SELECT op FROM sync_changelog WHERE entity_type = 'thread_binding' AND entity_id = ?`,
          )
          .get(binding.id);
        expect(changelog?.op).toBe("put");

        // Binding onto a soft-deleted node must fail closed instead of dangling again.
        let danglingError: unknown = null;
        try {
          await ctx.repos.threadBinding.upsertThreadBinding(ctx.workspace.id, {
            documentId: doc.id,
            nodeId: child.id,
            adeKind: "bb",
            externalThreadId: "thr_binding_soft_delete_2",
            title: "dangling",
            status: "queued",
            unreadResult: false,
          });
        } catch (error) {
          danglingError = error;
        }
        expect(danglingError).toMatchObject({ code: "NOT_FOUND" });
      },
      { dailyDate: "2026-12-04" },
    );
  });

  test("markdown task sync consumes duplicate lineIndex rows at most once instead of recreating ids", async () => {
    await withTestDb(
      async (ctx) => {
        const markdown = "- [ ] First\n- [ ] Second";
        const doc = await seedTestDocument(ctx, {
          title: "Line index churn",
          contentMarkdown: markdown,
        });

        const secondBlockKey = extractMarkdownTasks(markdown)[1]!.blockKey;
        const ts = new Date().toISOString();
        ctx.sqlite.query("DELETE FROM document_tasks WHERE doc_id = ?").run(doc.id);
        // Two live rows share lineIndex 0: one is the blockKey match for "Second" (now at line 1),
        // the other is the only candidate left for "First" (at line 0).
        ctx.sqlite
          .query(
            "INSERT INTO document_tasks (id, workspace_id, source_engine, doc_id, block_key, line_index, title, completed, space_id, tags_json, updated_at) VALUES (?, ?, 'markdown', ?, ?, 0, 'Second', 0, ?, '[]', ?)",
          )
          .run("task_aaaa", ctx.workspace.id, doc.id, secondBlockKey, doc.spaceId, ts);
        ctx.sqlite
          .query(
            "INSERT INTO document_tasks (id, workspace_id, source_engine, doc_id, block_key, line_index, title, completed, space_id, tags_json, updated_at) VALUES (?, ?, 'markdown', ?, 'md_legacy_0', 0, 'First', 0, ?, '[]', ?)",
          )
          .run("task_bbbb", ctx.workspace.id, doc.id, doc.spaceId, ts);

        await ctx.repos.document.updateDocument(ctx.workspace.id, doc.id, {
          contentMarkdown: `${markdown}\n`,
        });

        const rows = ctx.sqlite
          .query<{ id: string; title: string; line_index: number }, [string]>(
            "SELECT id, title, line_index FROM document_tasks WHERE doc_id = ? ORDER BY line_index",
          )
          .all(doc.id);
        expect(rows).toHaveLength(2);
        expect(rows.map((r) => r.id).sort()).toEqual(["task_aaaa", "task_bbbb"]);
        expect(rows.find((r) => r.id === "task_bbbb")?.title).toBe("First");
      },
      { dailyDate: "2026-12-04" },
    );
  });

  test("searchFts with includeSystem: true never returns FTS rows whose document was trashed", async () => {
    await withTestDb(
      async ({ sqlite, repos, workspace }) => {
        const systemDoc = await repos.document.createDocument(
          workspace.id,
          {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "System carrier",
            contentMarkdown: "",
            tags: [],
          },
          { visibility: "tasks_inbox" },
        );
        await repos.searchFts.upsertFtsEntry({
          entityKey: `doc:${systemDoc.id}`,
          workspaceId: workspace.id,
          entityType: "document",
          documentId: systemDoc.id,
          nodeId: null,
          spaceId: systemDoc.spaceId,
          kind: systemDoc.kind,
          title: systemDoc.title,
          body: "zombiefragment unique token",
        });

        const beforeTrash = await repos.searchFts.searchFts(workspace.id, "zombiefragment", {
          includeSystem: true,
        });
        expect(beforeTrash.map((hit) => hit.documentId)).toContain(systemDoc.id);

        // Simulate a stale/orphaned FTS row: the parent document is trashed without FTS cleanup.
        sqlite
          .query("UPDATE documents SET trashed_at = ? WHERE id = ?")
          .run(new Date().toISOString(), systemDoc.id);

        const afterTrash = await repos.searchFts.searchFts(workspace.id, "zombiefragment", {
          includeSystem: true,
        });
        expect(afterTrash).toHaveLength(0);
      },
      { dailyDate: "2026-12-04" },
    );
  });
});
