import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asSpaceId, asWorkspaceId } from "@inkade/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  createSqliteDatabase,
  resolveSqliteMigrationsFolder,
  runStartupForeignKeyDiagnostic,
  type ForeignKeyViolationRow,
} from "../../client.ts";
import { entityPropertyIndex, entityTags, workspaceTags } from "../../schema/sqlite.ts";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, seedDefaultWorkspace } from "../../seed.ts";
import { assertQueryPlan } from "../../test-helpers/consistency-harness.ts";
import {
  LOWER_TAG_KEY_EXPR,
  LOWER_VALUE_TEXT_EXPR,
  lowerTagKeyExpr,
  lowerTagKeySql,
  lowerValueTextExpr,
  lowerValueTextSql,
} from "./helpers/query-index-expressions.ts";
import { createInkadeDbKernel } from "./kernel.ts";
import { buildSqlEntityScopePushdown } from "./scope-pushdown.ts";

describe("0004_query_indexes DDL, shared expression constants, and EQP assertions", () => {
  test("0004_query_indexes.sql is strictly 3 DDL indexes and matches exported expression constants byte-for-byte", async () => {
    const sqlPath = join(resolveSqliteMigrationsFolder(), "0004_query_indexes.sql");
    const ddl = await readFile(sqlPath, "utf8");
    const statements = ddl
      .split("--> statement-breakpoint")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    expect(statements).toHaveLength(3);
    expect(/\bUPDATE\b/i.test(ddl)).toBe(false);
    expect(/\bDELETE\b/i.test(ddl)).toBe(false);
    expect(/\bINSERT\b/i.test(ddl)).toBe(false);

    expect(statements[0]).toBe(
      `CREATE INDEX IF NOT EXISTS idx_entity_tags_ws_lower ON entity_tags(workspace_id, ${LOWER_TAG_KEY_EXPR}) WHERE deleted_at IS NULL;`,
    );
    expect(statements[1]).toBe(
      `CREATE INDEX IF NOT EXISTS idx_workspace_tags_ws_lower ON workspace_tags(workspace_id, ${LOWER_TAG_KEY_EXPR});`,
    );
    expect(statements[2]).toBe(
      `CREATE INDEX IF NOT EXISTS idx_epi_ws_lower_text ON entity_property_index(workspace_id, ${LOWER_VALUE_TEXT_EXPR});`,
    );

    expect(lowerTagKeyExpr()).toBe(LOWER_TAG_KEY_EXPR);
    expect(lowerTagKeyExpr("et")).toBe("LOWER(et.tag_key)");
    expect(lowerValueTextExpr()).toBe(LOWER_VALUE_TEXT_EXPR);
    expect(lowerValueTextExpr("epi")).toBe("LOWER(epi.value_text)");
    expect(() => lowerTagKeyExpr("et; DROP TABLE objects")).toThrow(/Invalid SQL table alias/);
    expect(() => lowerValueTextExpr("epi--comment")).toThrow(/Invalid SQL table alias/);

    const clauses: string[] = [];
    const params: Array<string | number> = [];
    const ok = buildSqlEntityScopePushdown(
      clauses,
      params,
      ["document"],
      { tagAllowlist: ["#Design"] },
      {
        workspaceIdExpr: "d.workspace_id",
        entityIdExpr: "d.id",
        spaceIdCol: "d.space_id",
        fixedEntityType: "document",
      },
    );
    expect(ok).toBe(true);
    const joined = clauses.join(" ");
    expect(joined).toContain("et.deleted_at IS NULL");
    expect(joined).toContain(`${lowerTagKeyExpr("et")} IN (?)`);
  });

  test("raw and Drizzle queries hit idx_entity_tags_ws_lower, idx_workspace_tags_ws_lower, and idx_epi_ws_lower_text without full scans", () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const wsId = DEFAULT_WORKSPACE_ID;

      assertQueryPlan(
        sqlite,
        `SELECT et.id FROM entity_tags et WHERE et.workspace_id = ? AND ${lowerTagKeyExpr("et")} = ? AND et.deleted_at IS NULL`,
        [wsId, "design"],
        {
          mustUseIndex: ["idx_entity_tags_ws_lower"],
          mustNotFullScanTables: ["et", "entity_tags"],
        },
      );

      assertQueryPlan(
        sqlite,
        `SELECT tag_key, display_name FROM workspace_tags WHERE workspace_id = ? AND ${lowerTagKeyExpr()} = ?`,
        [wsId, "design"],
        {
          mustUseIndex: ["idx_workspace_tags_ws_lower"],
          mustNotFullScanTables: ["workspace_tags"],
        },
      );

      assertQueryPlan(
        sqlite,
        `SELECT entity_id FROM entity_property_index WHERE workspace_id = ? AND ${lowerValueTextExpr()} = ?`,
        [wsId, "design"],
        {
          mustUseIndex: ["idx_epi_ws_lower_text"],
          mustNotFullScanTables: ["entity_property_index"],
        },
      );

      const entityTagQuery = db
        .select({ id: entityTags.id })
        .from(entityTags)
        .where(
          and(
            eq(entityTags.workspaceId, wsId),
            sql`${lowerTagKeySql()} = ${"design"}`,
            isNull(entityTags.deletedAt),
          ),
        )
        .toSQL();
      expect(entityTagQuery.sql).toContain(LOWER_TAG_KEY_EXPR);
      assertQueryPlan(sqlite, entityTagQuery.sql, entityTagQuery.params as Array<string | number>, {
        mustUseIndex: ["idx_entity_tags_ws_lower"],
        mustNotFullScanTables: ["entity_tags"],
      });

      const workspaceTagQuery = db
        .select()
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, wsId), sql`${lowerTagKeySql()} = ${"design"}`))
        .toSQL();
      expect(workspaceTagQuery.sql).toContain(LOWER_TAG_KEY_EXPR);
      assertQueryPlan(sqlite, workspaceTagQuery.sql, workspaceTagQuery.params as Array<string | number>, {
        mustUseIndex: ["idx_workspace_tags_ws_lower"],
        mustNotFullScanTables: ["workspace_tags"],
      });

      const epiQuery = db
        .select({ entityId: entityPropertyIndex.entityId })
        .from(entityPropertyIndex)
        .where(
          and(
            eq(entityPropertyIndex.workspaceId, wsId),
            sql`${lowerValueTextSql()} = ${"design"}`,
          ),
        )
        .toSQL();
      expect(epiQuery.sql).toContain(LOWER_VALUE_TEXT_EXPR);
      assertQueryPlan(sqlite, epiQuery.sql, epiQuery.params as Array<string | number>, {
        mustUseIndex: ["idx_epi_ws_lower_text"],
        mustNotFullScanTables: ["entity_property_index"],
      });
    } finally {
      sqlite.close();
    }
  });
});

describe("Startup PRAGMA foreign_key_check read-only diagnostic", () => {
  test("reports violations via callback and default warn without deleting rows or blocking startup, and hardDeleteObject skips full-DB FK scan", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-startup-fk-diag-"));
    const dbPath = join(dir, "diag.db");
    try {
      const cleanReported: Array<readonly ForeignKeyViolationRow[]> = [];
      const first = createSqliteDatabase(dbPath, {
        onForeignKeyViolations: (rows) => cleanReported.push(rows),
      });
      expect(cleanReported).toHaveLength(0);

      const kernel = createInkadeDbKernel(first.sqlite, first.db);
      await seedDefaultWorkspace(kernel, { mode: "structure_only" });
      const wsId = asWorkspaceId(DEFAULT_WORKSPACE_ID);
      const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
      await kernel.object.createObjectType(wsId, {
        typeId: "custom:fk_probe",
        name: "FK Probe",
        pluralName: "FK Probes",
        capabilities: ["search"],
      });
      const liveObj = await kernel.object.createObject(wsId, {
        typeId: "custom:fk_probe",
        spaceId,
        title: "Deletable",
      });

      // Inject an orphan entity_tags row with FK enforcement temporarily disabled.
      first.sqlite.exec("PRAGMA foreign_keys = OFF;");
      first.sqlite
        .query(
          `INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at)
           VALUES ('etag_orphan_1', ?, ?, 'document', 'doc_missing_parent', 'orphan-tag', '2026-12-23T00:00:00.000Z')`,
        )
        .run(wsId, spaceId);
      first.sqlite.exec("PRAGMA foreign_keys = ON;");

      // hardDeleteObject must no longer run a full-DB PRAGMA foreign_key_check in its hot write tx.
      expect(await kernel.object.hardDeleteObject(wsId, liveObj.id)).toBe(true);
      first.sqlite.close();

      let callbackDbPath = "";
      let callbackViolations: readonly ForeignKeyViolationRow[] = [];
      const reopened = createSqliteDatabase(dbPath, {
        onForeignKeyViolations: (rows, path) => {
          callbackViolations = rows;
          callbackDbPath = path;
        },
      });
      try {
        expect(callbackDbPath).toBe(dbPath);
        expect(callbackViolations.length).toBeGreaterThanOrEqual(1);
        expect(callbackViolations.some((v) => v.table === "entity_tags" && v.parent === "objects")).toBe(true);

        // Diagnostic must never auto-delete user data.
        const orphanCount = reopened.sqlite
          .query<{ cnt: number }, []>(
            "SELECT COUNT(*) AS cnt FROM entity_tags WHERE id = 'etag_orphan_1'",
          )
          .get();
        expect(orphanCount?.cnt).toBe(1);

        const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
        try {
          const detected = runStartupForeignKeyDiagnostic(reopened.sqlite, dbPath);
          expect(detected.some((v) => v.table === "entity_tags" && v.parent === "objects")).toBe(true);
          expect(warnSpy).toHaveBeenCalledTimes(1);
          expect(String(warnSpy.mock.calls[0]?.[0] ?? "")).toContain("entity_tags");
          expect(String(warnSpy.mock.calls[0]?.[0] ?? "")).toContain("No rows were modified");
        } finally {
          warnSpy.mockRestore();
        }
      } finally {
        reopened.sqlite.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
