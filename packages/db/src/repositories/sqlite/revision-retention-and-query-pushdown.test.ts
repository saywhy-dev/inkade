import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { asAttachmentId, asSpaceId, asUserId, asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { documents, outlineNodes, spaces, workspaces } from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";

const TS = "2026-12-10T00:00:00.000Z";
const WS_A = asWorkspaceId("ws_tenant_a");
const WS_B = asWorkspaceId("ws_tenant_b");
const SPC_A = asSpaceId("spc_a");
const SPC_B = asSpaceId("spc_b");

interface StatementProbe {
  reset(): void;
  readonly matchingSql: readonly string[];
  readonly rowsRead: number;
  readonly maxRowsPerStatement: number;
}

function probeStatements(sqlite: Database, matcher: (sql: string) => boolean): StatementProbe {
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

describe("FTS pushdown, workspace summary scoping & SQL orphan attachment probes", () => {
  test("SearchFtsRepo pushes MATCH and LIMIT into SQL without reading full corpus", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const searchFts = kernel.searchRag;
      db.insert(workspaces).values({ id: WS_A, slug: "a", name: "A", ownerUserId: asUserId("u1"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: SPC_A, workspaceId: WS_A, slug: "a", name: "A", createdAt: TS, updatedAt: TS }).run();

      for (let i = 0; i < 150; i += 1) {
        const id = `doc_f_${i}`;
        upsertObjectRootSync(db, { entityType: "document", entityId: id, workspaceId: WS_A, spaceId: SPC_A });
        db.insert(documents).values({ id, workspaceId: WS_A, spaceId: SPC_A, kind: "article", title: `Filler ${i}`, slug: id, createdAt: TS, updatedAt: TS }).run();
        await searchFts.upsertSearchIndexAndFts({ entityKey: `doc:${id}`, workspaceId: WS_A, entityType: "document", entitySubtype: "article", entityId: id, scopeRootId: id, spaceId: SPC_A, title: `Filler ${i}`, body: "lorem ipsum dolor", updatedAt: TS });
      }
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_needle", workspaceId: WS_A, spaceId: SPC_A });
      db.insert(documents).values({ id: "doc_needle", workspaceId: WS_A, spaceId: SPC_A, kind: "article", title: "Needle", slug: "needle", createdAt: TS, updatedAt: TS }).run();
      await searchFts.upsertSearchIndexAndFts({ entityKey: "doc:doc_needle", workspaceId: WS_A, entityType: "document", entitySubtype: "article", entityId: "doc_needle", scopeRootId: "doc_needle", spaceId: SPC_A, title: "UniqueNeedleTarget", body: "UniqueNeedleTarget", updatedAt: TS });

      const probe = probeStatements(sqlite, (sql) => /search_fts/i.test(sql) && /match/i.test(sql));
      expect(await searchFts.searchFts(WS_A, "zzzabsenttoken", { limit: 10 })).toEqual([]);
      expect(probe.rowsRead).toBe(0);

      probe.reset();
      const hits = await searchFts.searchFts(WS_A, "UniqueNeedleTarget", { limit: 10 });
      expect(hits.map((h) => h.entityId)).toEqual(["doc_needle"]);
      expect(probe.maxRowsPerStatement).toBeLessThanOrEqual(11);
    } finally {
      sqlite.close();
    }
  });

  test("getWorkspaceSummaryDocuments uses correlated subqueries and isolates multi-tenant aggregates", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const storageStats = kernel.syncAudit;
      db.insert(workspaces).values([
        { id: WS_A, slug: "a", name: "A", ownerUserId: asUserId("ua"), createdAt: TS, updatedAt: TS },
        { id: WS_B, slug: "b", name: "B", ownerUserId: asUserId("ub"), createdAt: TS, updatedAt: TS },
      ]).run();
      db.insert(spaces).values([
        { id: SPC_A, workspaceId: WS_A, slug: "sa", name: "SA", createdAt: TS, updatedAt: TS },
        { id: SPC_B, workspaceId: WS_B, slug: "sb", name: "SB", createdAt: TS, updatedAt: TS },
      ]).run();
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_out_a", workspaceId: WS_A, spaceId: SPC_A, createdAt: TS, updatedAt: TS });
      upsertObjectRootSync(db, { entityType: "document", entityId: "doc_out_b", workspaceId: WS_B, spaceId: SPC_B, createdAt: TS, updatedAt: TS });
      db.insert(documents).values([
        { id: "doc_out_a", workspaceId: WS_A, spaceId: SPC_A, kind: "outline", title: "A", slug: "a", createdAt: TS, updatedAt: TS },
        { id: "doc_out_b", workspaceId: WS_B, spaceId: SPC_B, kind: "outline", title: "B", slug: "b", createdAt: TS, updatedAt: TS },
      ]).run();
      for (let i = 0; i < 5; i += 1) {
        db.insert(outlineNodes).values({ id: `na_${i}`, documentId: "doc_out_a", orderKey: `a${i}`, contentMarkdown: `a${i}`, createdAt: TS, updatedAt: TS }).run();
      }
      for (let i = 0; i < 9; i += 1) {
        db.insert(outlineNodes).values({ id: `nb_${i}`, documentId: "doc_out_b", orderKey: `b${i}`, contentMarkdown: `b${i}`, createdAt: TS, updatedAt: TS }).run();
      }

      const probe = probeStatements(sqlite, (sql) => /outline_nodes/i.test(sql) && /documents/i.test(sql));
      const summariesA = await storageStats.getWorkspaceSummaryDocuments(WS_A);
      expect(summariesA.find((row) => row.id === "doc_out_a" as never)?.nodeCount).toBe(5);
      expect(probe.matchingSql.some((sql) => /group by/i.test(sql))).toBe(false);

      const summariesB = await storageStats.getWorkspaceSummaryDocuments(WS_B);
      expect(summariesB.find((row) => row.id === "doc_out_b" as never)?.nodeCount).toBe(9);
      expect(summariesB.some((row) => row.id === "doc_out_a" as never)).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  test("orphan attachment GC uses authorized inline_ref bindings without scanning document markdown", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      const attachment = kernel.blob;
      db.insert(workspaces).values({ id: WS_A, slug: "a", name: "A", ownerUserId: asUserId("ua"), createdAt: TS, updatedAt: TS }).run();
      db.insert(spaces).values({ id: SPC_A, workspaceId: WS_A, slug: "sa", name: "SA", createdAt: TS, updatedAt: TS }).run();

      const filler = "lorem ipsum ".repeat(200);
      sqlite.transaction(() => {
        const stmt = sqlite.prepare(`INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, content_markdown, created_at, updated_at) VALUES (?, ?, ?, 'article', ?, ?, ?, ?, ?)`);
        for (let i = 0; i < 200; i += 1) {
          upsertObjectRootSync(db, { entityType: "document", entityId: `doc_${i}`, workspaceId: WS_A, spaceId: SPC_A, createdAt: TS, updatedAt: TS });
          stmt.run(`doc_${i}`, WS_A, SPC_A, `Doc ${i}`, `doc-${i}`, filler, TS, TS);
        }
        upsertObjectRootSync(db, { entityType: "document", entityId: "doc_ref", workspaceId: WS_A, spaceId: SPC_A, createdAt: TS, updatedAt: TS });
        stmt.run("doc_ref", WS_A, SPC_A, "Referencing", "doc-ref", `Body ${filler} /api/v1/attachments/att_referenced/download`, TS, TS);
      })();

      for (const id of ["att_referenced", "att_orphan_1", "att_orphan_2"]) {
        await attachment.createAttachment(WS_A, { id: asAttachmentId(id), mimeType: "image/png", byteSize: 1024, sha256: `sha_${id}`, storageKey: `blobs/${id}.png`, filename: `${id}.png` });
      }

      // Authorized inline refs are registered by the prepare phase, not discovered by prose scans.
      await attachment.bindObjectBlob(WS_A, {
        objectType: "document", objectId: "doc_ref", blobId: asAttachmentId("att_referenced"),
        role: "inline", source: "inline_ref",
      });
      const probe = probeStatements(sqlite, (sql) => /content_markdown/i.test(sql) && /documents/i.test(sql) && /^\s*select/i.test(sql));
      const orphans = await attachment.findOrphanCandidates(WS_A, new Date().toISOString());
      expect(orphans.map((r) => r.id).sort()).toEqual([asAttachmentId("att_orphan_1"), asAttachmentId("att_orphan_2")]);
      expect(probe.maxRowsPerStatement).toBeLessThanOrEqual(1);
      expect(probe.matchingSql).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });
});
