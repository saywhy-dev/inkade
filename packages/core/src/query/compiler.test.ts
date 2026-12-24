import { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { InkadeError } from "../errors.ts";
import {
  ALL_QUERY_MATRIX_OPERATORS,
  OPERATOR_INDEX_MATRIX,
  compileObjectQueryToSql,
  decodeObjectQueryCursor,
  encodeObjectQueryCursor,
  getOperatorIndexSpec,
  isIndexedOperator,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
} from "./index.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");

async function loadServerSchemaIntoMemoryDb(): Promise<Database> {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  const ddlPath = resolve(REPO_ROOT, "packages/db/drizzle/0000_enterprise_kernel.sql");
  const ftsPath = resolve(REPO_ROOT, "packages/db/drizzle/0001_fts5.sql");
  const ddl = await Bun.file(ddlPath).text();
  for (const stmt of ddl.split("--> statement-breakpoint")) {
    const clean = stmt.trim();
    if (clean.length > 0) db.exec(clean);
  }
  db.exec(await Bun.file(ftsPath).text());
  return db;
}

function seedPopulatedServerDb(db: Database): void {
  const now = "2026-12-10T10:00:00.000Z";
  db.prepare(
    `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, 'usr_owner', ?, ?)`,
  ).run("ws_1", "main", "Main", now, now);
  db.prepare(
    `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, 'usr_owner', ?, ?)`,
  ).run("ws_2", "other", "Other", now, now);

  db.prepare(
    `INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("spc_1", "ws_1", "general", "General", now, now);
  db.prepare(
    `INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("spc_2", "ws_1", "private", "Private", now, now);

  for (const typeId of ["document", "task", "custom:asset"]) {
    db.prepare(
      `INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run("ws_1", typeId, typeId, `${typeId}s`, now, now);
  }

  db.prepare(
    `INSERT INTO workflow_states (id, workspace_id, scope_type, scope_id, name, category, position, is_default, created_at, updated_at)
     VALUES (?, ?, 'workspace', NULL, 'Todo', 'todo', 0, 1, ?, ?)`,
  ).run("st_todo", "ws_1", now, now);

  for (let i = 1; i <= 60; i += 1) {
    const padded = String(i).padStart(3, "0");
    const ts = `2026-12-10T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
    const spaceId = i % 2 === 0 ? "spc_1" : "spc_2";

    db.prepare(
      `INSERT INTO objects (id, type_id, workspace_id, space_id, title, summary, trust_tier, visibility, data_json, created_at, updated_at)
       VALUES (?, ?, 'ws_1', ?, ?, ?, ?, 'user', '{}', ?, ?)`,
    ).run(`obj_asset_${padded}`, "custom:asset", spaceId, `Asset ${padded}`, `Summary ${padded}`, i % 3 === 0 ? "agent_authored" : "owner_authored", ts, ts);

    db.prepare(
      `INSERT INTO objects (id, type_id, workspace_id, space_id, title, trust_tier, visibility, data_json, created_at, updated_at)
       VALUES (?, 'document', 'ws_1', ?, ?, 'owner_authored', 'user', '{}', ?, ?)`,
    ).run(`doc_${padded}`, spaceId, `Doc ${padded}`, ts, ts);
    db.prepare(
      `INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, pinned, created_at, updated_at)
       VALUES (?, 'ws_1', ?, 'article', ?, ?, 'user', 'owner_authored', ?, ?, ?)`,
    ).run(`doc_${padded}`, spaceId, `Doc ${padded}`, `doc-${padded}`, i <= 3 ? 1 : 0, ts, ts);

    db.prepare(
      `INSERT INTO objects (id, type_id, workspace_id, space_id, title, trust_tier, visibility, data_json, created_at, updated_at)
       VALUES (?, 'task', 'ws_1', ?, ?, 'owner_authored', 'user', '{}', ?, ?)`,
    ).run(`tsk_${padded}`, spaceId, `Task ${padded}`, ts, ts);
    db.prepare(
      `INSERT INTO tasks (id, workspace_id, space_id, order_key, title, status_id, priority, trust_tier, created_at, updated_at)
       VALUES (?, 'ws_1', ?, ?, ?, 'st_todo', 'medium', 'owner_authored', ?, ?)`,
    ).run(`tsk_${padded}`, spaceId, `a${padded}`, `Task ${padded}`, ts, ts);
  }
  db.exec("ANALYZE;");
}

function explainDetails(db: Database, sql: string, params: readonly (string | number)[]): string[] {
  const rows = db
    .query<{ readonly detail: string }, (string | number)[]>(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params);
  return rows.map((r) => r.detail);
}

describe("Query Operator Index Matrix", () => {
  test("strictly separates O(log N) index operators from bounded scans", () => {
    for (const op of ALL_QUERY_MATRIX_OPERATORS.values) {
      const spec = getOperatorIndexSpec(op);
      expect(spec.operator).toBe(op);
      expect(OPERATOR_INDEX_MATRIX[op]).toEqual(spec);
      if (op === "contains") {
        expect(isIndexedOperator(op)).toBe(false);
        expect(spec.complexityClass).toBe("bounded_scan");
        expect(spec.requiresLeadingScope).toBe(true);
      } else {
        expect(isIndexedOperator(op)).toBe(true);
        expect(spec.complexityClass).toBe("index");
        expect(spec.asymptoticCost).toBe("O(log N)");
      }
    }
    expect(OPERATOR_INDEX_MATRIX.in.maxBindParams).toBe(500);
    expect(OPERATOR_INDEX_MATRIX.custom_prefix.sqlTemplate).toContain(">= 'custom:'");
    expect(OPERATOR_INDEX_MATRIX.custom_prefix.sqlTemplate).toContain("< 'custom;'");
  });
});

describe("Unified Query Compiler — Fail-Closed Validation & Security", () => {
  const baseScope: ObjectQueryScopeFilter = {
    workspaceId: "ws_1",
  };

  test("rejects unknown columns, unknown sort fields, illegal property keys, and any offset key", () => {
    expect(() =>
      compileObjectQueryToSql(
        {
          entityTypes: ["custom:asset"],
          filters: [{ field: "password_hash" as never, op: "eq", value: "x" }],
          limit: 10,
        },
        baseScope,
        "server",
      ),
    ).toThrow(InkadeError);

    expect(() =>
      compileObjectQueryToSql(
        {
          entityTypes: ["custom:asset"],
          sort: [{ field: "nonexistent_col" as never, dir: "asc" }],
          limit: 10,
        },
        baseScope,
        "server",
      ),
    ).toThrow(InkadeError);

    expect(() =>
      compileObjectQueryToSql(
        {
          entityTypes: ["custom:asset"],
          filters: [{ field: "property:a' OR '1'='1", op: "eq", value: "boom" }],
          limit: 10,
        },
        baseScope,
        "server",
      ),
    ).toThrow(InkadeError);

    expect(() =>
      compileObjectQueryToSql(
        {
          entityTypes: ["custom:asset"],
          offset: 20,
          limit: 10,
        } as unknown as ObjectQueryAST,
        baseScope,
        "server",
      ),
    ).toThrow(/OFFSET pagination is forbidden/i);
  });

  test("rejects missing scopeFilter, missing workspaceId on server, >500 IN params, and unsupported FTS", () => {
    expect(() =>
      compileObjectQueryToSql(
        { entityTypes: ["document"], limit: 10 },
        undefined as unknown as ObjectQueryScopeFilter,
        "server",
      ),
    ).toThrow(InkadeError);

    expect(() =>
      compileObjectQueryToSql({ entityTypes: ["document"], limit: 10 }, {}, "server"),
    ).toThrow(InkadeError);

    const exactlyMax = Array.from({ length: 500 }, (_, i) => `id_${i}`);
    const compiledMax = compileObjectQueryToSql(
      {
        entityTypes: ["document"],
        filters: [{ field: "id", op: "in", value: exactlyMax }],
        limit: 10,
      },
      baseScope,
      "server",
    );
    expect(compiledMax.params.length).toBeGreaterThanOrEqual(500);

    const tooMany = Array.from({ length: 501 }, (_, i) => `id_${i}`);
    expect(() =>
      compileObjectQueryToSql(
        {
          entityTypes: ["document"],
          filters: [{ field: "id", op: "in", value: tooMany }],
          limit: 10,
        },
        baseScope,
        "server",
      ),
    ).toThrow(/500/);

    expect(() =>
      compileObjectQueryToSql(
        { entityTypes: ["document"], q: "sync", limit: 10 },
        baseScope,
        "replica",
        { supportsFts: false },
      ),
    ).toThrow(InkadeError);
  });

  test("binds all user values and property keys cleanly as ? parameters", () => {
    const compiled = compileObjectQueryToSql(
      {
        entityTypes: ["custom:asset"],
        filters: [
          { field: "title", op: "contains", value: "O'Reilly 100%" },
          { field: "property:vendor_code", op: "eq", value: "v'; DROP TABLE objects;--" },
        ],
        limit: 20,
      },
      baseScope,
      "server",
    );

    expect(compiled.sql).not.toContain("O'Reilly");
    expect(compiled.sql).not.toContain("DROP TABLE");
    expect(compiled.sql).not.toContain("vendor_code");
    expect(compiled.sql).toContain("LIKE ? ESCAPE '\\'");
    expect(compiled.params).toContain("%o'reilly 100\\%%");
    expect(compiled.params).toContain("vendor_code");
    expect(compiled.params).toContain("v'; DROP TABLE objects;--");
  });

  test("compiles empty scopeFilter allow-slices fail-closed to WHERE 0 = 1", () => {
    const emptyCases: ObjectQueryScopeFilter[] = [
      { workspaceId: "ws_1", spaceIds: [] },
      { workspaceId: "ws_1", allowedEntityTypes: [] },
      { workspaceId: "ws_1", allowedTrustTiers: [] },
      { workspaceId: "ws_1", tagAllowlist: [] },
      { workspaceId: "ws_1", allowedVisibilities: [] },
      { workspaceId: "ws_1", allowedEntityTypes: ["document"] },
    ];
    for (const scope of emptyCases) {
      const compiled = compileObjectQueryToSql(
        { entityTypes: ["custom:asset"], limit: 10 },
        scope,
        "server",
      );
      expect(compiled.isEmpty).toBe(true);
      expect(compiled.sql).toContain("WHERE 0 = 1");
    }
  });

  test("uses B-Tree range predicate for custom:* and preserves keyset cursor roundtrip", () => {
    const compiled = compileObjectQueryToSql(
      { entityTypes: ["custom:*"], limit: 10 },
      { workspaceId: "ws_1", allowedTrustTiers: ["owner_authored"] },
      "server",
    );
    expect(compiled.sql).toContain("e.type_id >= 'custom:' AND e.type_id < 'custom;'");
    expect(compiled.sql).not.toContain("LIKE 'custom:%'");

    const cursor = encodeObjectQueryCursor({
      v: 1,
      sort: [{ field: "updated_at", dir: "desc" }],
      values: ["2026-12-10T10:00:00.000Z"],
      id: "obj_asset_010",
    });
    const decoded = decodeObjectQueryCursor(cursor);
    expect(decoded.id).toBe("obj_asset_010");
    expect(() =>
      compileObjectQueryToSql(
        {
          entityTypes: ["custom:*"],
          sort: [{ field: "title", dir: "asc" }],
          cursor,
          limit: 10,
        },
        baseScope,
        "server",
      ),
    ).toThrow(InkadeError);
  });
});

describe("Server Profile EXPLAIN QUERY PLAN & Real Execution", () => {
  test("primary objects, wildcard *, and documents lists avoid full-table SCAN and TEMP B-TREE", async () => {
    const db = await loadServerSchemaIntoMemoryDb();
    try {
      seedPopulatedServerDb(db);
      const scope: ObjectQueryScopeFilter = { workspaceId: "ws_1" };

      const assetCompiled = compileObjectQueryToSql(
        {
          entityTypes: ["custom:asset"],
          sort: [{ field: "updated_at", dir: "desc" }],
          limit: 20,
        },
        scope,
        "server",
      );
      const assetPlan = explainDetails(db, assetCompiled.sql, assetCompiled.params);
      expect(assetPlan.join(" | ")).toContain("idx_objects_ws_type_trashed_updated");
      for (const line of assetPlan) {
        expect(line).not.toMatch(/\bSCAN\b/i);
        expect(line).not.toMatch(/USE TEMP B-TREE/i);
      }

      const wildcardCompiled = compileObjectQueryToSql(
        {
          entityTypes: ["*"],
          sort: [{ field: "updated_at", dir: "desc" }],
          limit: 20,
        },
        scope,
        "server",
      );
      const wildcardPlan = explainDetails(db, wildcardCompiled.sql, wildcardCompiled.params);
      expect(wildcardPlan.join(" | ")).toContain("idx_objects_ws_trashed_updated");
      for (const line of wildcardPlan) {
        expect(line).not.toMatch(/\bSCAN\b/i);
        expect(line).not.toMatch(/USE TEMP B-TREE/i);
      }

      const docsCompiled = compileObjectQueryToSql(
        {
          entityTypes: ["document"],
          sort: [
            { field: "pinned", dir: "desc" },
            { field: "updated_at", dir: "desc" },
          ],
          limit: 20,
        },
        scope,
        "server",
      );
      const docsPlan = explainDetails(db, docsCompiled.sql, docsCompiled.params);
      expect(docsPlan.join(" | ")).toContain("idx_documents_ws_trashed_pinned_updated");
      for (const line of docsPlan) {
        expect(line).not.toMatch(/\bSCAN\b/i);
        expect(line).not.toMatch(/USE TEMP B-TREE/i);
      }

      const taskSpaceCompiled = compileObjectQueryToSql(
        {
          entityTypes: ["task"],
          filters: [
            { field: "space_id", op: "eq", value: "spc_1" },
            { field: "status_id", op: "eq", value: "st_todo" },
          ],
          sort: [{ field: "order_key", dir: "asc" }],
          limit: 20,
        },
        scope,
        "server",
      );
      const taskPlan = explainDetails(db, taskSpaceCompiled.sql, taskSpaceCompiled.params);
      expect(taskPlan.join(" | ")).toContain("idx_tasks_ws_space_status");
      for (const line of taskPlan) {
        expect(line).not.toMatch(/\bSCAN\b/i);
      }

      // Verify keyset pagination fetches exact non-overlapping slices across all 60 assets
      const collectedIds: string[] = [];
      let cursor: string | undefined;
      while (true) {
        const pageQuery = compileObjectQueryToSql(
          {
            entityTypes: ["custom:asset"],
            sort: [{ field: "updated_at", dir: "desc" }],
            limit: 17,
            ...(cursor ? { cursor } : {}),
          },
          scope,
          "server",
        );
        const rows = db
          .query<{ readonly id: string; readonly updated_at: string }, (string | number)[]>(
            pageQuery.sql,
          )
          .all(...pageQuery.params);
        if (rows.length === 0) break;
        for (const r of rows) collectedIds.push(r.id);
        const last = rows[rows.length - 1];
        if (!last || rows.length < 17) break;
        cursor = encodeObjectQueryCursor({
          v: 1,
          sort: [{ field: "updated_at", dir: "desc" }],
          values: [last.updated_at],
          id: last.id,
        });
      }
      expect(collectedIds).toHaveLength(60);
      expect(new Set(collectedIds).size).toBe(60);
    } finally {
      db.close();
    }
  });

  test("[W3D P1-6] compiles tagPrefixes for exact and slash-descendant tags while excluding non-slash siblings", async () => {
    const baseScope: ObjectQueryScopeFilter = {
      workspaceId: "ws_1",
    };
    const db = await loadServerSchemaIntoMemoryDb();
    try {
      seedPopulatedServerDb(db);
      const ts = "2026-12-10T10:00:00.000Z";
      const insertTag = db.prepare(
        `INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at)
         VALUES (?, 'ws_1', ?, 'document', ?, ?, ?)`,
      );
      insertTag.run("et_1", "spc_2", "doc_001", "ops", ts);
      insertTag.run("et_2", "spc_1", "doc_002", "ops/k8s", ts);
      insertTag.run("et_3", "spc_1", "doc_002", "team/core", ts);
      insertTag.run("et_4", "spc_2", "doc_003", "ops/db/pg", ts);
      insertTag.run("et_5", "spc_1", "doc_004", "ops2", ts);
      insertTag.run("et_6", "spc_2", "doc_005", "ml", ts);

      const prefixQuery = compileObjectQueryToSql(
        {
          entityTypes: ["document"],
          tagPrefixes: ["  #Ops  "],
          sort: [{ field: "id", dir: "asc" }],
          limit: 20,
        },
        baseScope,
        "server",
      );
      const prefixIds = db
        .query<{ readonly id: string }, (string | number)[]>(prefixQuery.sql)
        .all(...prefixQuery.params)
        .map((r) => r.id);
      expect(prefixIds).toEqual(["doc_001", "doc_002", "doc_003"]);

      const allModeQuery = compileObjectQueryToSql(
        {
          entityTypes: ["document"],
          tagPrefixes: ["ops", "team"],
          tagMode: "all",
          sort: [{ field: "id", dir: "asc" }],
          limit: 20,
        },
        baseScope,
        "server",
      );
      const allModeIds = db
        .query<{ readonly id: string }, (string | number)[]>(allModeQuery.sql)
        .all(...allModeQuery.params)
        .map((r) => r.id);
      expect(allModeIds).toEqual(["doc_002"]);

      const bareHashQuery = compileObjectQueryToSql(
        {
          entityTypes: ["document"],
          tagPrefixes: ["#"],
          limit: 20,
        },
        baseScope,
        "server",
      );
      const bareHashIds = db
        .query<{ readonly id: string }, (string | number)[]>(bareHashQuery.sql)
        .all(...bareHashQuery.params);
      expect(bareHashIds).toEqual([]);
    } finally {
      db.close();
    }
  });

  test("emits structured materialized FTS CTE recipes consistently across sql and countSql with workspace fail-closed", () => {
    const scope: ObjectQueryScopeFilter = { workspaceId: "ws_1" };

    // Single-table documents (with satellite LEFT JOIN objects o_sat preserved after ON)
    const docsFts = compileObjectQueryToSql(
      { entityTypes: ["document"], q: "alpha", parentId: null, limit: 15 },
      scope,
      "server",
    );
    expect(docsFts.sql).toContain(
      "WITH fts_ids AS MATERIALIZED (SELECT DISTINCT CASE WHEN entity_type = 'outline_node' THEN scope_root_id ELSE entity_id END AS target_id FROM search_fts WHERE workspace_id = ? AND entity_type IN ('document', 'outline_node') AND search_fts MATCH ?) ",
    );
    expect(docsFts.sql).toContain(
      "FROM fts_ids f CROSS JOIN documents e ON e.id = f.target_id LEFT JOIN objects o_sat",
    );
    expect(docsFts.countSql).toContain(
      "FROM fts_ids f CROSS JOIN documents e ON e.id = f.target_id LEFT JOIN objects o_sat",
    );
    expect(docsFts.countParams.slice(0, 2)).toEqual(["ws_1", docsFts.params[1]!]);
    expect(docsFts.params.slice(0, 2)).toEqual(["ws_1", docsFts.countParams[1]!]);

    // Single-table tasks (with satellite LEFT JOIN objects o_sat preserved after ON)
    const tasksFts = compileObjectQueryToSql(
      { entityTypes: ["task"], q: "alpha", parentId: "obj_p", limit: 15 },
      scope,
      "server",
    );
    expect(tasksFts.sql).toContain(
      "WITH fts_ids AS MATERIALIZED (SELECT DISTINCT entity_id AS target_id FROM search_fts WHERE workspace_id = ? AND entity_type = 'task' AND search_fts MATCH ?) ",
    );
    expect(tasksFts.sql).toContain(
      "FROM fts_ids f CROSS JOIN tasks e ON e.id = f.target_id LEFT JOIN objects o_sat",
    );
    expect(tasksFts.countSql).toContain(
      "FROM fts_ids f CROSS JOIN tasks e ON e.id = f.target_id LEFT JOIN objects o_sat",
    );
    expect(tasksFts.countParams[0]).toBe("ws_1");
    expect(tasksFts.params[0]).toBe("ws_1");

    // Multi-type objects (single fts_raw scan + UNION preserving outline_node and zero fanout)
    const objectsFts = compileObjectQueryToSql(
      { entityTypes: ["*"], q: "alpha", limit: 15 },
      scope,
      "server",
    );
    expect(objectsFts.sql).toContain(
      "WITH fts_raw AS MATERIALIZED (SELECT entity_type, entity_id, scope_root_id FROM search_fts WHERE workspace_id = ? AND search_fts MATCH ?), fts_ids AS MATERIALIZED (SELECT entity_type AS target_type, entity_id AS target_id FROM fts_raw UNION SELECT 'document' AS target_type, scope_root_id AS target_id FROM fts_raw WHERE entity_type = 'outline_node') ",
    );
    expect(objectsFts.sql).toContain(
      "FROM fts_ids f CROSS JOIN objects e ON e.type_id = f.target_type AND e.id = f.target_id",
    );
    expect(objectsFts.countSql).toContain(
      "WITH fts_raw AS MATERIALIZED (",
    );
    expect(objectsFts.countSql).toContain(
      "FROM fts_ids f CROSS JOIN objects e ON e.type_id = f.target_type AND e.id = f.target_id",
    );
    expect(objectsFts.countParams[0]).toBe("ws_1");
    expect(objectsFts.params[0]).toBe("ws_1");

    // Server mode with q and missing workspaceId fails closed to WHERE 0 = 1; blank workspaceId fails validation
    const closed = compileObjectQueryToSql(
      { entityTypes: ["document"], q: "alpha", limit: 10 },
      {},
      "server",
    );
    expect(closed.isEmpty).toBe(true);
    expect(closed.sql).toContain("WHERE 0 = 1");
    expect(closed.countSql).toContain("WHERE 0 = 1");
    expect(() =>
      compileObjectQueryToSql(
        { entityTypes: ["document"], q: "alpha", limit: 10 },
        { workspaceId: "   " },
        "server",
      ),
    ).toThrow(InkadeError);

    // Replica mode continues to use local_replica_fts without server CTE
    const replicaFts = compileObjectQueryToSql(
      { entityTypes: ["document"], q: "alpha", limit: 10 },
      {},
      "replica",
    );
    expect(replicaFts.sql).toContain("local_replica_fts MATCH ?");
    expect(replicaFts.sql).not.toContain("MATERIALIZED");
    expect(replicaFts.sql).not.toContain("search_fts");
  });

  test("F-P1-07 compiles tagGroups (OR within group, AND across groups) and OR search subquery clauses", async () => {
    const db = await loadServerSchemaIntoMemoryDb();
    try {
      seedPopulatedServerDb(db);
      const ts = "2026-12-10T10:00:00.000Z";
      db.prepare(
        `INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
         VALUES ('ws_1', 'project', 'project', 'projects', ?, ?)`,
      ).run(ts, ts);
      db.prepare(
        `INSERT INTO objects (id, type_id, workspace_id, space_id, title, trust_tier, visibility, data_json, created_at, updated_at)
         VALUES ('prj_q1', 'project', 'ws_1', 'spc_1', 'Apollo', 'owner_authored', 'user', '{}', ?, ?)`,
      ).run(ts, ts);
      db.prepare(
        `INSERT INTO projects (id, workspace_id, space_id, slug, key_prefix, name, created_at, updated_at)
         VALUES ('prj_q1', 'ws_1', 'spc_1', 'apollo', 'APL', 'Apollo', ?, ?)`,
      ).run(ts, ts);
      db.prepare("UPDATE tasks SET project_id = 'prj_q1' WHERE id = 'tsk_001'").run();
      db.prepare("UPDATE tasks SET description_markdown = 'hidden-md-needle' WHERE id = 'tsk_002'").run();
      const insertTag = db.prepare(
        `INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at)
         VALUES (?, 'ws_1', 'spc_1', 'task', ?, ?, ?)`,
      );
      insertTag.run("et_t1", "tsk_003", "alpha", ts);
      insertTag.run("et_t2", "tsk_003", "team/core", ts);
      insertTag.run("et_t3", "tsk_004", "beta", ts);
      insertTag.run("et_t4", "tsk_004", "team/core", ts);
      insertTag.run("et_t5", "tsk_005", "alpha", ts);

      const groupCompiled = compileObjectQueryToSql(
        {
          entityTypes: ["task"],
          tagGroups: [["alpha", "beta"], ["team/core"]],
          sort: [{ field: "id", dir: "asc" }],
          limit: 20,
        },
        { workspaceId: "ws_1" },
        "server",
      );
      const groupIds = db
        .query<{ readonly id: string }, (string | number)[]>(groupCompiled.sql)
        .all(...groupCompiled.params)
        .map((r) => r.id);
      expect(groupIds).toEqual(["tsk_003", "tsk_004"]);

      const orSearchCompiled = compileObjectQueryToSql(
        {
          entityTypes: ["task"],
          filters: [
            {
              or: [
                { field: "title", op: "contains", value: "Task 006" },
                { field: "project_name", op: "contains", value: "apollo" },
                { field: "description_markdown", op: "contains", value: "hidden-md-needle" },
                { field: "tag_key", op: "contains", value: "beta" },
              ],
            },
          ],
          sort: [{ field: "id", dir: "asc" }],
          limit: 20,
        },
        { workspaceId: "ws_1" },
        "server",
      );
      const orIds = db
        .query<{ readonly id: string }, (string | number)[]>(orSearchCompiled.sql)
        .all(...orSearchCompiled.params)
        .map((r) => r.id);
      expect(orIds).toEqual(["tsk_001", "tsk_002", "tsk_004", "tsk_006"]);
    } finally {
      db.close();
    }
  });
});
