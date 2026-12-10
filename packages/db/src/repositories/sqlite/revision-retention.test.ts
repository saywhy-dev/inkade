import { describe, expect, test } from "bun:test";
import {
  DEFAULT_REVISIONS_LIMIT,
  MAX_RETAINED_REVISIONS_PER_DOCUMENT,
} from "../../index.ts";
import { resolveMaxRetainedRevisionsPerDocument } from "./revision-helpers.ts";
import { seedTestDocument, withTestDb, type TestSqliteContext } from "../../test-helpers/sqlite-harness.ts";

describe("bounded revision history (S02-P1-3)", () => {
  test("listRevisions applies a default LIMIT and honours explicit limits/offsets", async () => {
    await withTestDb(async (ctx: TestSqliteContext) => {
      const doc = await seedTestDocument(ctx);
      const total = DEFAULT_REVISIONS_LIMIT + 10;
      for (let i = 1; i <= total; i += 1) {
        await ctx.repos.document.updateDocument(ctx.workspace.id, doc.id, {
          contentMarkdown: `# Revision ${i}`,
        });
      }

      const all = await ctx.repos.revisionLink.listRevisions(doc.id);
      expect(all).toHaveLength(DEFAULT_REVISIONS_LIMIT);
      // Newest-first ordering is preserved.
      expect(all[0]?.version).toBe(total + 1);
      expect(all[DEFAULT_REVISIONS_LIMIT - 1]?.version).toBe(total + 1 - (DEFAULT_REVISIONS_LIMIT - 1));

      const narrow = await ctx.repos.revisionLink.listRevisions(doc.id, { limit: 3 });
      expect(narrow.map((rev) => rev.version)).toEqual([total + 1, total, total - 1]);

      const paged = await ctx.repos.revisionLink.listRevisions(doc.id, { limit: 2, offset: 2 });
      expect(paged.map((rev) => rev.version)).toEqual([total - 1, total - 2]);

      // The clamp keeps the response bounded even for an absurd caller limit.
      const clamped = await ctx.repos.revisionLink.listRevisions(doc.id, { limit: 100_000 });
      expect(clamped).toHaveLength(total + 1);
    });
  });

  test("retention prunes snapshots beyond the per-document cap on every write", async () => {
    await withTestDb(async (ctx: TestSqliteContext) => {
      const doc = await seedTestDocument(ctx, { kind: "outline", contentMarkdown: "root" });
      const writes = MAX_RETAINED_REVISIONS_PER_DOCUMENT + 20;
      for (let i = 0; i < writes; i += 1) {
        await ctx.repos.outline.createOutlineNode(
          ctx.workspace.id,
          {
            documentId: doc.id,
            parentNodeId: null,
            contentMarkdown: `node ${i}`,
          },
          { recordRevision: false },
        );
        await ctx.repos.revisionLink.recordOutlinePostMutationRevision({
          documentId: doc.id,
          currentVersion: 1,
          actorType: "human",
          actorId: null,
          changeSummary: `mutation ${i}`,
          ts: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        });
      }

      const countRow = ctx.sqlite
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM document_revisions WHERE document_id = ?",
        )
        .get(doc.id);
      expect(Number(countRow?.cnt ?? 0)).toBe(MAX_RETAINED_REVISIONS_PER_DOCUMENT);

      const retained = await ctx.repos.revisionLink.listRevisions(doc.id, { limit: 200 });
      expect(retained).toHaveLength(MAX_RETAINED_REVISIONS_PER_DOCUMENT);
      expect(retained[0]?.changeSummary).toBe(`mutation ${writes - 1}`);
      const oldestKept = retained[retained.length - 1]!.version;
      expect(await ctx.repos.revisionLink.getRevision(doc.id, oldestKept)).not.toBeNull();
      expect(await ctx.repos.revisionLink.getRevision(doc.id, oldestKept - 1)).toBeNull();
    });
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
      await withTestDb(async (ctx: TestSqliteContext) => {
        const doc = await seedTestDocument(ctx);
        for (let i = 1; i <= 20; i += 1) {
          await ctx.repos.document.updateDocument(ctx.workspace.id, doc.id, {
            contentMarkdown: `Configured cap ${i}`,
          });
        }
        const row = ctx.sqlite
          .query<{ cnt: number }, [string]>(
            "SELECT COUNT(*) AS cnt FROM document_revisions WHERE document_id = ?",
          )
          .get(doc.id);
        expect(Number(row?.cnt ?? 0)).toBe(12);
      });

      process.env.INKADE_MAX_RETAINED_REVISIONS = "0";
      await withTestDb(async (ctx: TestSqliteContext) => {
        const doc = await seedTestDocument(ctx);
        for (let i = 1; i <= 20; i += 1) {
          await ctx.repos.document.updateDocument(ctx.workspace.id, doc.id, {
            contentMarkdown: `Unlimited ${i}`,
          });
        }
        const row = ctx.sqlite
          .query<{ cnt: number }, [string]>(
            "SELECT COUNT(*) AS cnt FROM document_revisions WHERE document_id = ?",
          )
          .get(doc.id);
        expect(Number(row?.cnt ?? 0)).toBe(21);
      });
    } finally {
      if (prevEnv === undefined) delete process.env.INKADE_MAX_RETAINED_REVISIONS;
      else process.env.INKADE_MAX_RETAINED_REVISIONS = prevEnv;
    }
  });
});

