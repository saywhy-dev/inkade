import { describe, expect, test } from "bun:test";
import { extractMarkdownTasks } from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
  SqliteTransactionRunner,
} from "../../index.ts";
import {
  chunkIdsForInArray,
  IN_ARRAY_CHUNK_SIZE,
  loadTagsForDocumentsSync,
  loadTriageForDocumentsSync,
} from "./helpers.ts";

function setup() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const repos = createSqliteRepositories(sqlite, db);
  return { sqlite, db, repos };
}

function probeCount(sqlite: ReturnType<typeof setup>["sqlite"]): number {
  const row = sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM tx_probe").get();
  return row?.c ?? 0;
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

describe("PR-02 · inArray chunking", () => {
  test("splits 65,000 ids into 500-id batches", () => {
    const ids = Array.from({ length: 65_000 }, (_, i) => `doc_${i}`);
    const chunks = chunkIdsForInArray(ids);
    expect(chunks).toHaveLength(130);
    expect(chunks.every((c) => c.length <= IN_ARRAY_CHUNK_SIZE)).toBe(true);
    expect(chunks.flat()).toHaveLength(65_000);
  });

  test("loadTagsForDocumentsSync / loadTriageForDocumentsSync survive 65,000 ids", async () => {
    const { sqlite, db, repos } = setup();
    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });
      const doc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Chunked tag carrier",
        contentMarkdown: "body",
        tags: ["chunked-tag"],
      });
      sqlite
        .query(
          "INSERT INTO document_triage (document_id, workspace_id, archived, snoozed_until, marked_unread, updated_at) VALUES (?, ?, 1, NULL, 0, ?)",
        )
        .run(doc.id, workspace.id, new Date().toISOString());

      const ids = Array.from({ length: 65_000 }, (_, i) => `doc_missing_${i}`);
      ids[40_000] = doc.id;

      const tags = loadTagsForDocumentsSync(db, ids);
      expect(tags.get(doc.id)).toEqual(["chunked-tag"]);
      const triage = loadTriageForDocumentsSync(db, ids);
      expect(triage.get(doc.id)?.archived).toBe(true);
    } finally {
      sqlite.close();
    }
  });
});

describe("PR-02 · transaction thenable and mutex safety", () => {
  function txSetup() {
    const { sqlite } = createSqliteDatabase(":memory:");
    sqlite.exec("CREATE TABLE tx_probe (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT NOT NULL)");
    return { sqlite, tx: new SqliteTransactionRunner(sqlite) };
  }

  test("nested runAtomic rejects a thenable callback and rolls back the savepoint", async () => {
    const { sqlite, tx } = txSetup();
    try {
      const err = await captureError(
        tx.runInTx(async () => {
          sqlite.exec("INSERT INTO tx_probe (v) VALUES ('outer')");
          await tx.runAtomic(() => Promise.resolve("detached") as unknown as string);
        }),
      );
      expect(err.message).toMatch(/thenable/);
      expect(probeCount(sqlite)).toBe(0);
      expect(sqlite.inTransaction).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  test("top-level runAtomic rejects a thenable callback and rolls back", async () => {
    const { sqlite, tx } = txSetup();
    try {
      const err = await captureError(
        tx.runAtomic(() => {
          sqlite.exec("INSERT INTO tx_probe (v) VALUES ('atomic')");
          return Promise.resolve(1) as unknown as number;
        }),
      );
      expect(err.message).toMatch(/thenable/);
      expect(probeCount(sqlite)).toBe(0);
      expect(sqlite.inTransaction).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  test("runSyncAtomic rejects a thenable callback (top-level and nested) and rolls back", async () => {
    const { sqlite, tx } = txSetup();
    try {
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
    } finally {
      sqlite.close();
    }
  });

  test("a top-level runInTx queued behind an in-flight transaction completes instead of throwing", async () => {
    const { sqlite, tx } = txSetup();
    try {
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      const first = tx.runInTx(async () => {
        sqlite.exec("INSERT INTO tx_probe (v) VALUES ('a')");
        markStarted();
        await gate;
      });
      await started;
      expect(sqlite.inTransaction).toBe(true);

      const second = tx.runInTx(() => {
        sqlite.exec("INSERT INTO tx_probe (v) VALUES ('b')");
        return Promise.resolve("b");
      });

      await Bun.sleep(5);
      expect(probeCount(sqlite)).toBe(1);

      release();
      const [firstResult, secondResult] = await Promise.all([first, second]);
      expect(firstResult).toBeUndefined();
      expect(secondResult).toBe("b");
      expect(probeCount(sqlite)).toBe(2);
      expect(sqlite.inTransaction).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  test("concurrent runInTx / runAtomic calls serialize without deadlock and a failure does not poison the mutex", async () => {
    const { sqlite, tx } = txSetup();
    try {
      let active = 0;
      let maxActive = 0;
      const jobs = Array.from({ length: 10 }, (_, i) =>
        (i % 3 === 0
          ? tx.runAtomic(() => {
              sqlite.exec(`INSERT INTO tx_probe (v) VALUES ('atomic-${i}')`);
              return i;
            })
          : tx.runInTx(async () => {
              active++;
              maxActive = Math.max(maxActive, active);
              await Bun.sleep(2);
              sqlite.exec(`INSERT INTO tx_probe (v) VALUES ('tx-${i}')`);
              active--;
              return i;
            })),
      );

      const results = await Promise.all(jobs);
      expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(maxActive).toBe(1);
      expect(probeCount(sqlite)).toBe(10);

      const boom = await captureError(
        tx.runInTx(() => Promise.reject(new Error("boom"))),
      );
      expect(boom.message).toBe("boom");

      const recovered = await tx.runInTx(() => {
        sqlite.exec("INSERT INTO tx_probe (v) VALUES ('after-boom')");
        return Promise.resolve("recovered");
      });
      expect(recovered).toBe("recovered");
      expect(probeCount(sqlite)).toBe(11);
    } finally {
      sqlite.close();
    }
  });

  test("a leaked foreign transaction fails fast instead of being rolled back by the next writer", async () => {
    const { sqlite, tx } = txSetup();
    try {
      sqlite.exec("BEGIN");
      sqlite.exec("INSERT INTO tx_probe (v) VALUES ('foreign')");

      const err = await captureError(tx.runInTx(() => Promise.resolve("never")));
      expect(err.message).toMatch(/still open/);
      // The foreign transaction must survive: the runner never owns it.
      expect(sqlite.inTransaction).toBe(true);
      expect(probeCount(sqlite)).toBe(1);

      sqlite.exec("ROLLBACK");
      expect(probeCount(sqlite)).toBe(0);
    } finally {
      sqlite.close();
    }
  });
});

describe("PR-02 · repository invariants", () => {
  test("deleteSpaceIfEmpty refuses to delete a space that still has child spaces", async () => {
    const { sqlite, repos } = setup();
    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });
      const parent = await repos.space.createSpace(workspace.id, { name: "Parent" });
      const child = await repos.space.createSpace(workspace.id, {
        name: "Child",
        parentId: parent.id,
      });

      expect(await repos.space.deleteSpaceIfEmpty(workspace.id, parent.id)).toBe(false);
      expect(await repos.space.getSpaceById(workspace.id, parent.id)).not.toBeNull();

      expect(await repos.space.deleteSpaceIfEmpty(workspace.id, child.id)).toBe(true);
      expect(await repos.space.deleteSpaceIfEmpty(workspace.id, parent.id)).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  test("updateOutlineNode clears the stale scheduledSlot when scheduledStartMin becomes null", async () => {
    const { sqlite, repos } = setup();
    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });
      const doc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Slot reset",
        contentMarkdown: "",
        tags: [],
      });
      const node = await repos.outline.createOutlineNode(workspace.id, {
        documentId: doc.id,
        contentMarkdown: "Timed task",
        checked: false,
        scheduledDate: "2026-12-05",
        scheduledStartMin: 540,
      });
      expect(node.scheduledStartMin).toBe(540);
      expect(node.scheduledSlot).not.toBeNull();

      const updated = await repos.outline.updateOutlineNode(workspace.id, doc.id, node.id, {
        scheduledStartMin: null,
      });
      expect(updated.scheduledStartMin).toBeUndefined();
      expect(updated.scheduledSlot).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });

  test("createOutlineNode rejects an explicit orderKey that is not a valid fractional index", async () => {
    const { sqlite, repos } = setup();
    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });
      const doc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Order key guard",
        contentMarkdown: "",
        tags: [],
      });

      const err = await captureError(
        repos.outline.createOutlineNode(workspace.id, {
          documentId: doc.id,
          contentMarkdown: "bad key",
          orderKey: "not a valid key!",
        }),
      );
      expect(err).toMatchObject({ code: "VALIDATION_ERROR" });

      const valid = await repos.outline.createOutlineNode(workspace.id, {
        documentId: doc.id,
        contentMarkdown: "good key",
        orderKey: "a1",
      });
      expect(valid.orderKey).toBe("a1");
    } finally {
      sqlite.close();
    }
  });

  test("softDeleteOutlineNode unbinds live mirror nodes pointing into the deleted subtree", async () => {
    const { sqlite, repos } = setup();
    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });
      const sourceDoc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Mirror source",
        contentMarkdown: "",
        tags: [],
      });
      const mirrorDoc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.projects,
        kind: "outline",
        title: "Mirror host",
        contentMarkdown: "",
        tags: [],
      });
      const canonical = await repos.outline.createOutlineNode(workspace.id, {
        documentId: sourceDoc.id,
        contentMarkdown: "Canonical task",
        checked: false,
      });
      const mirror = await repos.outline.createOutlineNode(workspace.id, {
        documentId: mirrorDoc.id,
        contentMarkdown: "Canonical task",
        checked: false,
        mirrorOfNodeId: canonical.id,
      });
      expect(mirror.mirrorOfNodeId).toBe(canonical.id);

      await repos.outline.softDeleteOutlineNode(workspace.id, sourceDoc.id, canonical.id);

      const afterDelete = await repos.outline.getOutlineNodeById(mirrorDoc.id, mirror.id);
      expect(afterDelete).not.toBeNull();
      expect(afterDelete?.deletedAt).toBeNull();
      expect(afterDelete?.mirrorOfNodeId).toBeNull();

      // Revision restore soft-deletes roots and resurrects the same node id; the mirror re-attaches.
      await repos.outline.upsertOutlineNodeFromSnapshot(sourceDoc.id, canonical, {
        contentText: canonical.contentText,
        noteMarkdown: canonical.noteMarkdown ?? "",
        noteText: canonical.noteText ?? "",
        updatedAt: new Date().toISOString(),
      });
      const afterRestore = await repos.outline.getOutlineNodeById(mirrorDoc.id, mirror.id);
      expect(afterRestore?.mirrorOfNodeId).toBe(canonical.id);
    } finally {
      sqlite.close();
    }
  });

  test("markdown task sync consumes duplicate lineIndex rows at most once instead of recreating ids", async () => {
    const { sqlite, repos } = setup();
    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });
      const markdown = "- [ ] First\n- [ ] Second";
      const doc = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Line index churn",
        contentMarkdown: markdown,
        tags: [],
      });

      const secondBlockKey = extractMarkdownTasks(markdown)[1]!.blockKey;
      const ts = new Date().toISOString();
      sqlite.query("DELETE FROM document_tasks WHERE doc_id = ?").run(doc.id);
      // Two live rows share lineIndex 0: one is the blockKey match for "Second" (now at line 1),
      // the other is the only candidate left for "First" (at line 0).
      sqlite
        .query(
          "INSERT INTO document_tasks (id, workspace_id, source_engine, doc_id, block_key, line_index, title, completed, space_id, tags_json, updated_at) VALUES (?, ?, 'markdown', ?, ?, 0, 'Second', 0, ?, '[]', ?)",
        )
        .run("task_aaaa", workspace.id, doc.id, secondBlockKey, doc.spaceId, ts);
      sqlite
        .query(
          "INSERT INTO document_tasks (id, workspace_id, source_engine, doc_id, block_key, line_index, title, completed, space_id, tags_json, updated_at) VALUES (?, ?, 'markdown', ?, 'md_legacy_0', 0, 'First', 0, ?, '[]', ?)",
        )
        .run("task_bbbb", workspace.id, doc.id, doc.spaceId, ts);

      await repos.document.updateDocument(workspace.id, doc.id, {
        contentMarkdown: `${markdown}\n`,
      });

      const rows = sqlite
        .query<{ id: string; title: string; line_index: number }, [string]>(
          "SELECT id, title, line_index FROM document_tasks WHERE doc_id = ? ORDER BY line_index",
        )
        .all(doc.id);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.id).sort()).toEqual(["task_aaaa", "task_bbbb"]);
      expect(rows.find((r) => r.id === "task_bbbb")?.title).toBe("First");
    } finally {
      sqlite.close();
    }
  });

  test("searchFts with includeSystem: true never returns FTS rows whose document was trashed", async () => {
    const { sqlite, repos } = setup();
    try {
      const { workspace } = await seedDefaultWorkspace(repos, { dailyDate: "2026-12-04" });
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
    } finally {
      sqlite.close();
    }
  });
});
