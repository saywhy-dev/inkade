import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  computeBoundCursorScopeHash,
  computeSearchFtsFingerprint,
  encodeBoundCursor,
  InkadeError,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import {
  documents,
  outlineNodes,
  spaces,
  tasks,
  workflowStates,
  workspaces,
} from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import { createInkadeDbKernel } from "./index.ts";
import { listRevisionSummariesPage, RevisionOps } from "./stores/prose-tree/revision-ops.ts";

const TS = "2026-12-20T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_A = asSpaceId("spc_a");
const SPC_B = asSpaceId("spc_b");

function setupDb() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  db.insert(workspaces)
    .values({
      id: WS_ID,
      slug: "personal",
      name: "Personal",
      ownerUserId: asUserId("usr_owner"),
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
  db.insert(spaces)
    .values([
      { id: SPC_A, workspaceId: WS_ID, slug: "space-a", name: "Space A", createdAt: TS, updatedAt: TS },
      { id: SPC_B, workspaceId: WS_ID, slug: "space-b", name: "Space B", createdAt: TS, updatedAt: TS },
    ])
    .run();
  db.insert(workflowStates)
    .values({
      id: asWorkflowStateId("wst_open"),
      workspaceId: WS_ID,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
  db.insert(workflowStates)
    .values({
      id: asWorkflowStateId("wst_done"),
      workspaceId: WS_ID,
      scopeType: "workspace",
      scopeId: null,
      name: "Done",
      category: "completed",
      color: "green",
      position: 1,
      isDefault: false,
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
  return { sqlite, db, kernel };
}

async function expectValidationError(fn: () => unknown): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(InkadeError);
  expect((caught as InkadeError).code).toBe("VALIDATION_ERROR");
}

describe("B7a DB bound keyset pagination, summaries, and scheduledState", () => {
  test("searchFtsPaginated traverses 12 hits by page size 5 and rejects cross-query/scope/tampered cursors", async () => {
    const { sqlite, db, kernel } = setupDb();
    try {
      const seededIds: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const id = asDocumentId(`doc_s_${String(i).padStart(2, "0")}`);
        seededIds.push(id);
        const updatedAt = new Date(Date.UTC(2026, 11, 20, 0, i)).toISOString();
        upsertObjectRootSync(db, {
          entityType: "document",
          entityId: id,
          workspaceId: WS_ID,
          spaceId: SPC_A,
          title: `Search Item ${i}`,
          createdAt: updatedAt,
          updatedAt,
        });
        db.insert(documents)
          .values({
            id,
            workspaceId: WS_ID,
            spaceId: SPC_A,
            kind: "article",
            title: `Search Item ${i}`,
            slug: `search-item-${i}`,
            contentMarkdown: `b7aftsneedle entry ${i}`,
            contentText: `b7aftsneedle entry ${i}`,
            version: 1,
            createdAt: updatedAt,
            updatedAt,
          })
          .run();
        await kernel.searchRag.upsertSearchIndexAndFts({
          entityKey: `doc:${id}`,
          workspaceId: WS_ID,
          entityType: "document",
          entitySubtype: "article",
          entityId: id,
          scopeRootId: id,
          spaceId: SPC_A,
          updatedAt,
          title: `Search Item ${i}`,
          body: `b7aftsneedle entry ${i}`,
        });
      }

      const collected: string[] = [];
      let cursor: string | undefined;
      const pageSizes: number[] = [];
      let firstCursor: string | null = null;
      while (true) {
        const page = await kernel.searchRag.searchFtsPaginated(WS_ID, "b7aftsneedle", {
          spaceIds: [SPC_A],
          limit: 5,
          ...(cursor ? { cursor } : {}),
        });
        pageSizes.push(page.hits.length);
        collected.push(...page.hits.map((h) => h.entityId));
        if (!firstCursor && page.nextCursor) firstCursor = page.nextCursor;
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }

      expect(pageSizes).toEqual([5, 5, 2]);
      expect(new Set(collected).size).toBe(12);
      expect([...collected].sort()).toEqual([...seededIds].sort());

      await expectValidationError(() =>
        kernel.searchRag.searchFtsPaginated(WS_ID, "otherquery", {
          spaceIds: [SPC_A],
          limit: 5,
          cursor: firstCursor!,
        }),
      );
      await expectValidationError(() =>
        kernel.searchRag.searchFtsPaginated(WS_ID, "b7aftsneedle", {
          spaceIds: [SPC_A, SPC_B],
          limit: 5,
          cursor: firstCursor!,
        }),
      );
      await expectValidationError(() =>
        kernel.searchRag.searchFtsPaginated(WS_ID, "b7aftsneedle", {
          spaceIds: [SPC_A],
          limit: 5,
          cursor: `${firstCursor!}tampered`,
        }),
      );

      const matchingFingerprint = computeSearchFtsFingerprint({
        query: "b7aftsneedle",
        scopeHash: computeBoundCursorScopeHash({ workspaceId: WS_ID, spaceIds: [SPC_A] }),
      });
      const badRankCursor = encodeBoundCursor({
        domain: "search_fts",
        fingerprint: matchingFingerprint,
        sort: [{ field: "rank", dir: "asc" }, { field: "entity_key", dir: "asc" }],
        key: ["not-a-number", "doc:1"],
      });
      const emptyKeyCursor = encodeBoundCursor({
        domain: "search_fts",
        fingerprint: matchingFingerprint,
        sort: [{ field: "rank", dir: "asc" }, { field: "entity_key", dir: "asc" }],
        key: [-1, ""],
      });
      await expectValidationError(() =>
        kernel.searchRag.searchFtsPaginated(WS_ID, "b7aftsneedle", {
          spaceIds: [SPC_A],
          limit: 5,
          cursor: badRankCursor,
        }),
      );
      await expectValidationError(() =>
        kernel.searchRag.searchFtsPaginated(WS_ID, "b7aftsneedle", {
          spaceIds: [SPC_A],
          limit: 5,
          cursor: emptyKeyCursor,
        }),
      );
    } finally {
      sqlite.close();
    }
  });

  test("listDocumentSummaries allows standalone offset >= 0, rejects cursor+offset, and paginates regular & trashedOnly modes", async () => {
    const { sqlite, db, kernel } = setupDb();
    try {
      for (let i = 0; i < 8; i += 1) {
        const id = asDocumentId(`doc_r_${String(i).padStart(2, "0")}`);
        const updatedAt = new Date(Date.UTC(2026, 11, 20, 0, i)).toISOString();
        upsertObjectRootSync(db, {
          entityType: "document",
          entityId: id,
          workspaceId: WS_ID,
          spaceId: SPC_A,
          title: `Regular ${i}`,
          createdAt: updatedAt,
          updatedAt,
        });
        db.insert(documents)
          .values({
            id,
            workspaceId: WS_ID,
            spaceId: SPC_A,
            kind: "article",
            title: `Regular ${i}`,
            slug: `reg-${i}`,
            pinned: i === 7,
            version: 1,
            createdAt: updatedAt,
            updatedAt,
          })
          .run();
      }
      for (let i = 0; i < 6; i += 1) {
        const id = asDocumentId(`doc_t_${String(i).padStart(2, "0")}`);
        const trashedAt = new Date(Date.UTC(2026, 11, 20, 1, i)).toISOString();
        upsertObjectRootSync(db, {
          entityType: "document",
          entityId: id,
          workspaceId: WS_ID,
          spaceId: SPC_A,
          trashedAt,
          title: `Trashed ${i}`,
          createdAt: TS,
          updatedAt: TS,
        });
        db.insert(documents)
          .values({
            id,
            workspaceId: WS_ID,
            spaceId: SPC_A,
            kind: "article",
            title: `Trashed ${i}`,
            slug: `trash-${i}`,
            version: 1,
            trashedAt,
            createdAt: TS,
            updatedAt: TS,
          })
          .run();
      }

      const regPage = await kernel.proseTree.listDocumentSummaries(WS_ID, {
        spaceIds: [SPC_A],
        limit: 4,
      });
      expect(regPage.map((d) => d.id)).toEqual([
        asDocumentId("doc_r_07"),
        asDocumentId("doc_r_06"),
        asDocumentId("doc_r_05"),
        asDocumentId("doc_r_04"),
      ]);
      expect(regPage[0]?.pinned).toBe(true);

      const regOffsetPage = await kernel.proseTree.listDocumentSummaries(WS_ID, {
        spaceIds: [SPC_A],
        limit: 4,
        offset: 4,
      });
      expect(regOffsetPage.map((d) => d.id)).toEqual([
        asDocumentId("doc_r_03"),
        asDocumentId("doc_r_02"),
        asDocumentId("doc_r_01"),
        asDocumentId("doc_r_00"),
      ]);
      await expectValidationError(() =>
        kernel.proseTree.listDocumentSummaries(WS_ID, {
          spaceIds: [SPC_A],
          limit: 4,
          offset: 4,
          cursor: "stale_cursor",
        }),
      );

      // Trash mode sorted by trashedAt DESC, id ASC
      const trashPage = await kernel.proseTree.listDocumentSummaries(WS_ID, {
        spaceIds: [SPC_A],
        trashedOnly: true,
        limit: 3,
      });
      expect(trashPage.map((d) => d.id)).toEqual([
        asDocumentId("doc_t_05"),
        asDocumentId("doc_t_04"),
        asDocumentId("doc_t_03"),
      ]);
    } finally {
      sqlite.close();
    }
  });

  test("RevisionOps.listRevisionSummariesPage omits contentMarkdown and supports limit > 50 + keyset cursor", async () => {
    const { sqlite, db } = setupDb();
    try {
      const docId = asDocumentId("doc_revs");
      upsertObjectRootSync(db, {
        entityType: "document",
        entityId: docId,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        title: "Rev Doc",
        createdAt: TS,
        updatedAt: TS,
      });
      db.insert(documents)
        .values({
          id: docId,
          workspaceId: WS_ID,
          spaceId: SPC_A,
          kind: "article",
          title: "Rev Doc",
          slug: "rev-doc",
          version: 70,
          createdAt: TS,
          updatedAt: TS,
        })
        .run();

      const txCtx = {
        sqlite,
        db,
        tx: createInkadeDbKernel(sqlite, db).tx,
      };
      const revOps = new RevisionOps(txCtx);
      for (let v = 1; v <= 70; v += 1) {
        await revOps.createRevision({
          documentId: docId,
          version: v,
          contentMarkdown: `Revision body ${v} ${"x".repeat(300)}`,
          actorType: "human",
          createdAt: new Date(Date.UTC(2026, 11, 20, 0, 0, v)).toISOString(),
        });
      }

      const page1 = await listRevisionSummariesPage(txCtx, docId, {
        limit: 65,
        scopeHash: "scope_a",
      });
      expect(page1.revisions).toHaveLength(65);
      expect(page1.total).toBe(70);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).not.toBeNull();
      expect(page1.revisions[0]).not.toHaveProperty("contentMarkdown");
      expect(page1.revisions[0]?.contentChars).toBeGreaterThan(300);

      const page2 = await listRevisionSummariesPage(txCtx, docId, {
        limit: 65,
        cursor: page1.nextCursor!,
        scopeHash: "scope_a",
      });
      expect(page2.revisions.map((r) => r.version)).toEqual([5, 4, 3, 2, 1]);
      expect(page2.hasMore).toBe(false);
      expect(page2.nextCursor).toBeNull();

      await expectValidationError(() =>
        listRevisionSummariesPage(txCtx, docId, {
          limit: 65,
          cursor: page1.nextCursor!,
          scopeHash: "scope_other",
        }),
      );
    } finally {
      sqlite.close();
    }
  });

  test("searchOutlineNodesPage is deterministically ordered, paginated, and rejects cross-query/scope cursors", async () => {
    const { sqlite, db, kernel } = setupDb();
    try {
      const docId = asDocumentId("doc_out_sum");
      upsertObjectRootSync(db, {
        entityType: "document",
        entityId: docId,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        title: "Outline Summary Doc",
        createdAt: TS,
        updatedAt: TS,
      });
      db.insert(documents)
        .values({
          id: docId,
          workspaceId: WS_ID,
          spaceId: SPC_A,
          kind: "outline",
          title: "Outline Summary Doc",
          slug: "outline-sum",
          version: 1,
          createdAt: TS,
          updatedAt: TS,
        })
        .run();
      for (let i = 0; i < 6; i += 1) {
        const longBody = `outlinesumneedle node ${i} ${"z".repeat(400)}`;
        db.insert(outlineNodes)
          .values({
            id: `nod_sum_${String(i).padStart(2, "0")}`,
            documentId: docId,
            orderKey: `a${String(i).padStart(2, "0")}`,
            contentMarkdown: longBody,
            contentText: longBody,
            noteMarkdown: `note ${"n".repeat(400)}`,
            noteText: `note ${"n".repeat(400)}`,
            createdAt: TS,
            updatedAt: TS,
          })
          .run();
      }

      const p1 = await kernel.proseTree.searchOutlineNodesPage(WS_ID, "outlinesumneedle", {
        spaceIds: [SPC_A],
        limit: 4,
        scopeHash: "s1",
      });
      expect(p1.matches.map((m) => m.node.id)).toEqual([
        asOutlineNodeId("nod_sum_00"),
        asOutlineNodeId("nod_sum_01"),
        asOutlineNodeId("nod_sum_02"),
        asOutlineNodeId("nod_sum_03"),
      ]);
      expect(p1.hasMore).toBe(true);
      expect(p1.nextCursor).not.toBeNull();

      const p2 = await kernel.proseTree.searchOutlineNodesPage(WS_ID, "outlinesumneedle", {
        spaceIds: [SPC_A],
        limit: 4,
        cursor: p1.nextCursor!,
        scopeHash: "s1",
      });
      expect(p2.matches.map((m) => m.node.id)).toEqual([
        asOutlineNodeId("nod_sum_04"),
        asOutlineNodeId("nod_sum_05"),
      ]);
      expect(p2.hasMore).toBe(false);
      expect(p2.nextCursor).toBeNull();

      await expectValidationError(() =>
        kernel.proseTree.searchOutlineNodesPage(WS_ID, "otherquery", {
          spaceIds: [SPC_A],
          limit: 4,
          cursor: p1.nextCursor!,
          scopeHash: "s1",
        }),
      );
      await expectValidationError(() =>
        kernel.proseTree.searchOutlineNodesPage(WS_ID, "outlinesumneedle", {
          spaceIds: [SPC_A],
          limit: 4,
          cursor: p1.nextCursor!,
          scopeHash: "s2",
        }),
      );
    } finally {
      sqlite.close();
    }
  });

  test("listTasks scheduledState='unscheduled' matches scheduled_date IS NULL regardless of due_date and enforces scope", async () => {
    const { sqlite, db, kernel } = setupDb();
    try {
      // 300 authorized unscheduled (50 with dueDate set!)
      for (let i = 0; i < 300; i += 1) {
        const id = `tsk_u_${String(i).padStart(3, "0")}`;
        upsertObjectRootSync(db, {
          entityType: "task",
          entityId: id,
          workspaceId: WS_ID,
          spaceId: SPC_A,
          title: `Unscheduled ${i}`,
          createdAt: TS,
          updatedAt: TS,
        });
        db.insert(tasks)
          .values({
            id,
            workspaceId: WS_ID,
            spaceId: SPC_A,
            orderKey: `a${String(i).padStart(4, "0")}`,
            title: `Unscheduled ${i}`,
            statusId: "wst_open",
            scheduledDate: null,
            dueDate: i < 50 ? "2026-12-31" : null,
            createdAt: TS,
            updatedAt: TS,
          })
          .run();
      }
      // 10 scheduled in SPC_A, 5 completed unscheduled in SPC_A, 25 unscheduled in unauthorized SPC_B
      for (let i = 0; i < 10; i += 1) {
        const id = `tsk_s_${i}`;
        upsertObjectRootSync(db, { entityType: "task", entityId: id, workspaceId: WS_ID, spaceId: SPC_A });
        db.insert(tasks).values({ id, workspaceId: WS_ID, spaceId: SPC_A, orderKey: `b${i}`, title: `Scheduled ${i}`, statusId: "wst_open", scheduledDate: "2026-12-25", createdAt: TS, updatedAt: TS }).run();
      }
      for (let i = 0; i < 5; i += 1) {
        const id = `tsk_d_${i}`;
        upsertObjectRootSync(db, { entityType: "task", entityId: id, workspaceId: WS_ID, spaceId: SPC_A });
        db.insert(tasks).values({ id, workspaceId: WS_ID, spaceId: SPC_A, orderKey: `c${i}`, title: `Done ${i}`, statusId: "wst_done", completedAt: TS, scheduledDate: null, createdAt: TS, updatedAt: TS }).run();
      }
      for (let i = 0; i < 25; i += 1) {
        const id = `tsk_b_${i}`;
        upsertObjectRootSync(db, { entityType: "task", entityId: id, workspaceId: WS_ID, spaceId: SPC_B });
        db.insert(tasks).values({ id, workspaceId: WS_ID, spaceId: SPC_B, orderKey: `d${i}`, title: `OtherSpace ${i}`, statusId: "wst_open", scheduledDate: null, createdAt: TS, updatedAt: TS }).run();
      }

      const page = await kernel.work.listTasks(WS_ID, {
        scheduledState: "unscheduled",
        includeCompleted: false,
        includeTrashed: false,
        limit: 1,
        scope: { spaceIds: [SPC_A] },
      });
      expect(page.total).toBe(300);
      expect(page.tasks).toHaveLength(1);
      expect(page.hasMore).toBe(true);

      const schedPage = await kernel.work.listTasks(WS_ID, {
        scheduledState: "scheduled",
        includeCompleted: false,
        limit: 50,
        scope: { spaceIds: [SPC_A] },
      });
      expect(schedPage.total).toBe(10);
      expect(schedPage.tasks).toHaveLength(10);
    } finally {
      sqlite.close();
    }
  });
});
