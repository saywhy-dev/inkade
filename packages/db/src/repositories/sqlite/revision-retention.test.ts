import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { asDocumentId, asSpaceId, asUserId, asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { documents, outlineNodes, spaces, workspaces } from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import {
  DEFAULT_REVISIONS_LIMIT,
  MAX_RETAINED_REVISIONS_PER_DOCUMENT,
} from "./stores/prose-tree/types.ts";
import {
  pruneDocumentRevisionsSync,
  resolveMaxRetainedRevisionsPerDocument,
} from "./stores/prose-tree/revision-helpers.ts";

const TS = "2026-12-10T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");

function setupRevisionDb(kind: "article" | "outline" = "article") {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
  db.insert(spaces).values({ id: SPC_RES, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS }).run();
  upsertObjectRootSync(db, { entityType: "document", entityId: "doc_rev", workspaceId: WS_ID, spaceId: SPC_RES, title: "Revision Target", createdAt: TS, updatedAt: TS });
  db.insert(documents).values({ id: "doc_rev", workspaceId: WS_ID, spaceId: SPC_RES, kind, title: "Revision Target", slug: "rev-target", contentMarkdown: "v1", version: 1, createdAt: TS, updatedAt: TS }).run();
  return { sqlite, db, revision: kernel.proseTree };
}

describe("bounded revision history (S02-P1-3)", () => {
  test("listRevisions applies a default LIMIT and honours explicit limits and keyset cursor", async () => {
    const { sqlite, revision } = setupRevisionDb("article");
    try {
      const total = DEFAULT_REVISIONS_LIMIT + 10;
      const docId = asDocumentId("doc_rev");
      for (let i = 1; i <= total + 1; i += 1) {
        await revision.createRevision({
          documentId: docId,
          version: i,
          contentMarkdown: `# Revision ${i}`,
          actorType: "human",
          createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        });
      }

      const all = await revision.listRevisions(docId);
      expect(all).toHaveLength(DEFAULT_REVISIONS_LIMIT);
      expect(all[0]?.version).toBe(total + 1);
      expect(all[DEFAULT_REVISIONS_LIMIT - 1]?.version).toBe(total + 1 - (DEFAULT_REVISIONS_LIMIT - 1));

      const narrow = await revision.listRevisionsPage(docId, { limit: 2 });
      expect(narrow.revisions.map((rev) => rev.version)).toEqual([total + 1, total]);
      expect(narrow.hasMore).toBe(true);
      expect(typeof narrow.nextCursor).toBe("string");

      const paged = await revision.listRevisions(docId, {
        limit: 2,
        cursor: narrow.nextCursor ?? undefined,
      });
      expect(paged.map((rev) => rev.version)).toEqual([total - 1, total - 2]);

      const clamped = await revision.listRevisions(docId, { limit: 100_000 });
      expect(clamped).toHaveLength(total + 1);
    } finally {
      sqlite.close();
    }
  });

  test("retention prunes snapshots beyond the per-document cap on recordOutlinePostMutationRevision", async () => {
    const { sqlite, db, revision } = setupRevisionDb("outline");
    try {
      const docId = asDocumentId("doc_rev");
      const writes = MAX_RETAINED_REVISIONS_PER_DOCUMENT + 20;
      for (let i = 0; i < writes; i += 1) {
        db.insert(outlineNodes).values({ id: `nod_${i}`, documentId: docId, orderKey: `a${String(i).padStart(4, "0")}`, contentMarkdown: `node ${i}`, createdAt: TS, updatedAt: TS }).run();
        await revision.recordOutlinePostMutationRevision({
          documentId: docId,
          currentVersion: 1,
          actorType: "human",
          actorId: null,
          changeSummary: `mutation ${i}`,
          ts: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        });
      }

      const countRow = sqlite.query<{ cnt: number }, [string]>("SELECT COUNT(*) AS cnt FROM document_revisions WHERE document_id = ?").get(docId);
      expect(Number(countRow?.cnt ?? 0)).toBe(MAX_RETAINED_REVISIONS_PER_DOCUMENT);

      const retained = await revision.listRevisions(docId, { limit: 200 });
      expect(retained).toHaveLength(MAX_RETAINED_REVISIONS_PER_DOCUMENT);
      expect(retained[0]?.changeSummary).toBe(`mutation ${writes - 1}`);
      const oldestKept = retained[retained.length - 1]!.version;
      expect(await revision.getRevision(docId, oldestKept)).not.toBeNull();
      expect(await revision.getRevision(docId, oldestKept - 1)).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("INKADE_MAX_RETAINED_REVISIONS configures retention, clamps extremes and supports 0 for unlimited", async () => {
    expect(resolveMaxRetainedRevisionsPerDocument(undefined)).toBe(MAX_RETAINED_REVISIONS_PER_DOCUMENT);
    expect(resolveMaxRetainedRevisionsPerDocument("")).toBe(MAX_RETAINED_REVISIONS_PER_DOCUMENT);
    expect(resolveMaxRetainedRevisionsPerDocument("not-a-number")).toBe(MAX_RETAINED_REVISIONS_PER_DOCUMENT);
    expect(resolveMaxRetainedRevisionsPerDocument("-5")).toBe(MAX_RETAINED_REVISIONS_PER_DOCUMENT);
    expect(resolveMaxRetainedRevisionsPerDocument("0")).toBe(0);
    expect(resolveMaxRetainedRevisionsPerDocument("3")).toBe(10);
    expect(resolveMaxRetainedRevisionsPerDocument("42")).toBe(42);
    expect(resolveMaxRetainedRevisionsPerDocument("99999")).toBe(10_000);

    const prevEnv = process.env.INKADE_MAX_RETAINED_REVISIONS;
    try {
      process.env.INKADE_MAX_RETAINED_REVISIONS = "12";
      const capped = setupRevisionDb("outline");
      try {
        const docId = asDocumentId("doc_rev");
        for (let i = 1; i <= 20; i += 1) {
          capped.db.update(documents).set({ version: i }).where(eq(documents.id, docId)).run();
          await capped.revision.recordOutlinePostMutationRevision({ documentId: docId, currentVersion: i, actorType: "human", changeSummary: `cap ${i}` });
        }
        const row = capped.sqlite.query<{ cnt: number }, [string]>("SELECT COUNT(*) AS cnt FROM document_revisions WHERE document_id = ?").get(docId);
        expect(Number(row?.cnt ?? 0)).toBe(12);
      } finally {
        capped.sqlite.close();
      }

      process.env.INKADE_MAX_RETAINED_REVISIONS = "0";
      const unlimited = setupRevisionDb("outline");
      try {
        const docId = asDocumentId("doc_rev");
        for (let i = 1; i <= 20; i += 1) {
          await unlimited.revision.createRevision({ documentId: docId, version: i, contentMarkdown: `v${i}`, actorType: "human" });
          pruneDocumentRevisionsSync(unlimited.db, docId);
        }
        const row = unlimited.sqlite.query<{ cnt: number }, [string]>("SELECT COUNT(*) AS cnt FROM document_revisions WHERE document_id = ?").get(docId);
        expect(Number(row?.cnt ?? 0)).toBe(20);
      } finally {
        unlimited.sqlite.close();
      }
    } finally {
      if (prevEnv === undefined) delete process.env.INKADE_MAX_RETAINED_REVISIONS;
      else process.env.INKADE_MAX_RETAINED_REVISIONS = prevEnv;
    }
  });

  test("getRevisionId and getLatestRevisionId match full revision lookups and return null when missing", async () => {
    const { sqlite, revision } = setupRevisionDb("article");
    try {
      const docId = asDocumentId("doc_rev");
      const missingDocId = asDocumentId("doc_missing");

      expect(await revision.getRevisionId(docId, 1)).toBeNull();
      expect(await revision.getLatestRevisionId(docId)).toBeNull();
      expect(await revision.getLatestRevisionId(missingDocId)).toBeNull();

      const r1 = await revision.createRevision({
        documentId: docId,
        version: 1,
        contentMarkdown: "alpha ".repeat(200),
        actorType: "human",
        createdAt: "2026-12-10T00:00:01.000Z",
      });
      const r2 = await revision.createRevision({
        documentId: docId,
        version: 2,
        contentMarkdown: "beta ".repeat(400),
        actorType: "human",
        createdAt: "2026-12-10T00:00:02.000Z",
      });

      const full1 = await revision.getRevision(docId, 1);
      const full2 = await revision.getRevision(docId, 2);
      const latest = await revision.getLatestRevision(docId);

      expect(await revision.getRevisionId(docId, 1)).toBe(r1.id);
      expect(await revision.getRevisionId(docId, 1)).toBe(full1?.id ?? null);
      expect(await revision.getRevisionId(docId, 2)).toBe(r2.id);
      expect(await revision.getRevisionId(docId, 2)).toBe(full2?.id ?? null);
      expect(await revision.getRevisionId(docId, 999)).toBeNull();
      expect(await revision.getLatestRevisionId(docId)).toBe(r2.id);
      expect(await revision.getLatestRevisionId(docId)).toBe(latest?.id ?? null);
    } finally {
      sqlite.close();
    }
  });
});
