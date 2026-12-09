import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { asAttachmentId } from "@inkade/core";
import {
  seedTestDocument,
  withTestDb,
  type TestSqliteContext,
} from "../../test-helpers/sqlite-harness.ts";

/**
 * Intercepts drizzle's statement preparation (drizzle calls `client.prepare(sql)` and reads rows
 * through `stmt.values()` / `stmt.all()`) so a test can assert how many rows a query actually
 * materialised, independent of machine speed.
 */
interface StatementProbe {
  reset(): void;
  readonly matchingSql: readonly string[];
  readonly rowsRead: number;
  readonly maxRowsPerStatement: number;
}

function probeStatements(
  sqlite: Database,
  matcher: (sql: string) => boolean,
): StatementProbe {
  const matchingSql: string[] = [];
  let rowsRead = 0;
  let maxRowsPerStatement = 0;
  const original = sqlite.prepare.bind(sqlite);
  Object.defineProperty(sqlite, "prepare", {
    configurable: true,
    writable: true,
    value: (sql: string) => {
      const stmt = original(sql);
      if (!matcher(sql)) return stmt;
      matchingSql.push(sql);
      for (const method of ["all", "values"] as const) {
        const bound = (stmt as unknown as Record<string, (...args: unknown[]) => unknown[]>)[method];
        if (typeof bound !== "function") continue;
        Object.defineProperty(stmt, method, {
          configurable: true,
          writable: true,
          value: (...args: unknown[]) => {
            const rows = bound.apply(stmt, args);
            rowsRead += rows.length;
            maxRowsPerStatement = Math.max(maxRowsPerStatement, rows.length);
            return rows;
          },
        });
      }
      return stmt;
    },
  });
  return {
    reset() {
      matchingSql.length = 0;
      rowsRead = 0;
      maxRowsPerStatement = 0;
    },
    get matchingSql() {
      return matchingSql;
    },
    get rowsRead() {
      return rowsRead;
    },
    get maxRowsPerStatement() {
      return maxRowsPerStatement;
    },
  };
}

describe("library search matches document tags server-side (S10-P1-1)", () => {
  test("a tag-only query returns the tagged document from listDocumentSummaries and count", async () => {
    await withTestDb(async (ctx: TestSqliteContext) => {
      const tagged = await seedTestDocument(ctx, {
        title: "Quarterly planning",
        tags: ["roadmap-2026"],
        contentMarkdown: "# Quarterly planning\n\nNo tag text in the body.",
      });
      await seedTestDocument(ctx, {
        title: "Unrelated note",
        tags: ["misc"],
      });

      const rows = await ctx.repos.document.listDocumentSummaries(ctx.workspace.id, {
        query: "roadmap-2026",
      });
      expect(rows.map((row) => row.id)).toEqual([tagged.id]);
      expect(
        await ctx.repos.document.countDocumentSummaries(ctx.workspace.id, {
          query: "roadmap-2026",
        }),
      ).toBe(1);

      // Title matches keep working, and a query with no match stays empty.
      expect(
        (await ctx.repos.document.listDocumentSummaries(ctx.workspace.id, { query: "Quarterly" })).map(
          (row) => row.id,
        ),
      ).toEqual([tagged.id]);
      expect(
        await ctx.repos.document.listDocumentSummaries(ctx.workspace.id, { query: "no-such-tag" }),
      ).toEqual([]);
    });
  });
});

describe("workspace outline search pushes text + limit into SQL (S02-P2-2)", () => {
  test("a no-match query reads at most `limit` rows instead of every workspace node", async () => {
    await withTestDb(async (ctx: TestSqliteContext) => {
      const doc = await seedTestDocument(ctx, {
        kind: "outline",
        title: "Big outline",
        contentMarkdown: "root",
      });
      for (let i = 0; i < 400; i += 1) {
        await ctx.repos.outline.createOutlineNode(
          ctx.workspace.id,
          {
            documentId: doc.id,
            parentNodeId: null,
            contentMarkdown: `node filler ${i} lorem ipsum dolor`,
          },
          { recordRevision: false },
        );
      }
      const needle = await ctx.repos.outline.createOutlineNode(
        ctx.workspace.id,
        {
          documentId: doc.id,
          parentNodeId: null,
          contentMarkdown: "unique-needle-node",
        },
        { recordRevision: false },
      );

      const probe = probeStatements(ctx.sqlite, (sql) =>
        /^\s*select/i.test(sql) && /outline_nodes/i.test(sql) && /documents/i.test(sql),
      );
      const noMatch = await ctx.repos.outline.searchOutlineNodes(ctx.workspace.id, "zzz-absent", {
        limit: 20,
      });
      expect(noMatch).toEqual([]);
      expect(probe.rowsRead).toBe(0);
      expect(probe.matchingSql.some((sql) => /like/i.test(sql) && /limit/i.test(sql))).toBe(true);

      probe.reset();
      const match = await ctx.repos.outline.searchOutlineNodes(ctx.workspace.id, "unique-needle", {
        limit: 20,
      });
      expect(match.map((row) => row.node.id)).toEqual([needle.id]);
      expect(probe.rowsRead).toBeLessThanOrEqual(20);
      expect(probe.maxRowsPerStatement).toBeLessThanOrEqual(20);
    });
  });
});

describe("workspace summary aggregates stay workspace-scoped (S02-P2-4)", () => {
  test("only this workspace's outline nodes are aggregated, and another tenant sees its own", async () => {
    await withTestDb(async (ctx: TestSqliteContext) => {
      const outline = await seedTestDocument(ctx, {
        kind: "outline",
        title: "Workspace A outline",
      });
      for (let i = 0; i < 5; i += 1) {
        await ctx.repos.outline.createOutlineNode(
          ctx.workspace.id,
          {
            documentId: outline.id,
            parentNodeId: null,
            contentMarkdown: `a${i}`,
            checked: false,
          },
          { recordRevision: false },
        );
      }

      const otherWorkspace = await ctx.repos.workspace.createWorkspace({
        slug: "tenant-b",
        name: "Tenant B",
        ownerUserId: "user_tenant_b",
      });
      const otherSpace = await ctx.repos.space.createSpace(otherWorkspace.id, { name: "B Space" });
      const otherDoc = await ctx.repos.document.createDocument(otherWorkspace.id, {
        spaceId: otherSpace.id,
        kind: "outline",
        title: "Workspace B outline",
        contentMarkdown: "root",
      });
      for (let i = 0; i < 9; i += 1) {
        await ctx.repos.outline.createOutlineNode(
          otherWorkspace.id,
          {
            documentId: otherDoc.id,
            parentNodeId: null,
            contentMarkdown: `b${i}`,
            checked: false,
          },
          { recordRevision: false },
        );
      }

      const probe = probeStatements(ctx.sqlite, (sql) =>
        /outline_nodes/i.test(sql) && /documents/i.test(sql),
      );
      const summaries = await ctx.repos.storageStats.getWorkspaceSummaryDocuments(ctx.workspace.id);
      const outlineRow = summaries.find((row) => row.id === outline.id);
      expect(outlineRow?.nodeCount).toBe(5);
      expect(outlineRow?.openTaskCount).toBe(5);
      // The global `GROUP BY document_id` derived table is gone: node counts come from
      // document-scoped correlated subqueries.
      expect(probe.matchingSql.some((sql) => /group by/i.test(sql))).toBe(false);

      const otherSummaries = await ctx.repos.storageStats.getWorkspaceSummaryDocuments(
        otherWorkspace.id,
      );
      expect(otherSummaries.find((row) => row.id === otherDoc.id)?.nodeCount).toBe(9);
      expect(otherSummaries.some((row) => row.id === outline.id)).toBe(false);
    });
  });
});

describe("orphan attachment GC checks references in SQL (S02-P2-6)", () => {
  test("never materialises the whole document markdown corpus in JS", async () => {
    await withTestDb(async (ctx: TestSqliteContext) => {
      const filler = "lorem ipsum ".repeat(200);
      for (let i = 0; i < 200; i += 1) {
        await seedTestDocument(ctx, {
          title: `Doc ${i}`,
          contentMarkdown: `# Doc ${i}\n\n${filler}`,
        });
      }
      const referencedDoc = await seedTestDocument(ctx, {
        title: "Referencing doc",
        contentMarkdown: `Body ${filler} /api/v1/attachments/att_referenced/download`,
      });
      expect(referencedDoc.id).toBeDefined();

      const attachments = ["att_referenced", "att_orphan_1", "att_orphan_2"];
      for (const id of attachments) {
        await ctx.repos.attachment.createAttachment(ctx.workspace.id, {
          id: asAttachmentId(id),
          documentId: null,
          mimeType: "image/png",
          byteSize: 1024,
          sha256: `sha_${id}`,
          storageKey: `blobs/${id}.png`,
          filename: `${id}.png`,
        });
      }

      const probe = probeStatements(ctx.sqlite, (sql) =>
        /content_markdown/i.test(sql) && /documents/i.test(sql) && /^\s*select/i.test(sql),
      );
      const orphans = await ctx.repos.attachment.findOrphanAttachments(ctx.workspace.id);
      expect(orphans.map((row) => row.id).sort()).toEqual([
        asAttachmentId("att_orphan_1"),
        asAttachmentId("att_orphan_2"),
      ]);
      expect(probe.maxRowsPerStatement).toBeLessThanOrEqual(1);
      expect(probe.matchingSql.every((sql) => /instr\s*\(/i.test(sql))).toBe(true);
    });
  });
});
