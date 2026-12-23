import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asWorkspaceId,
  compileObjectQueryToSql,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { assertQueryPlan } from "../../test-helpers/consistency-harness.ts";
import { buildFtsBm25Sql, upsertSearchIndexAndFtsSync } from "./helpers/fts.ts";
import { createInkadeDbKernel } from "./index.ts";

const TS = "2026-12-23T00:00:00.000Z";
const WS_1 = asWorkspaceId("ws_qplan_1");
const WS_2 = asWorkspaceId("ws_qplan_2");
const SPC_A = asSpaceId("spc_qp_a");
const SPC_B = asSpaceId("spc_qp_b");
const SPC_OTHER = asSpaceId("spc_qp_other");

function seedQueryPlanDb(): { readonly sqlite: Database; readonly close: () => void } {
  const { sqlite } = createSqliteDatabase(":memory:");
  sqlite.exec("BEGIN IMMEDIATE;");
  const insWs = sqlite.prepare(
    "INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, 'usr_1', ?, ?)",
  );
  insWs.run(WS_1, "ws-qp-1", "QP 1", TS, TS);
  insWs.run(WS_2, "ws-qp-2", "QP 2", TS, TS);

  const insSpc = sqlite.prepare(
    "INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  insSpc.run(SPC_A, WS_1, "spc-a", "Space A", TS, TS);
  insSpc.run(SPC_B, WS_1, "spc-b", "Space B", TS, TS);
  insSpc.run(SPC_OTHER, WS_2, "spc-other", "Space Other", TS, TS);

  for (const ws of [WS_1, WS_2]) {
    for (const typeId of ["document", "outline_node", "task", "project", "custom:book"]) {
      sqlite
        .prepare(
          "INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(ws, typeId, typeId, `${typeId}s`, TS, TS);
    }
    sqlite
      .prepare(
        "INSERT INTO workflow_states (id, workspace_id, scope_type, scope_id, name, category, position, is_default, created_at, updated_at) VALUES (?, ?, 'workspace', NULL, 'Todo', 'todo', 0, 1, ?, ?)",
      )
      .run(`st_${ws}`, ws, TS, TS);
  }

  const insObj = sqlite.prepare(
    "INSERT INTO objects (id, type_id, workspace_id, space_id, title, trust_tier, visibility, data_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'owner_authored', ?, '{}', ?, ?)",
  );
  const insDoc = sqlite.prepare(
    "INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, content_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'owner_authored', ?, ?, ?)",
  );
  const insNode = sqlite.prepare(
    "INSERT INTO outline_nodes (id, document_id, order_key, content_markdown, content_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const insTask = sqlite.prepare(
    "INSERT INTO tasks (id, workspace_id, space_id, order_key, title, status_id, priority, trust_tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'medium', 'owner_authored', ?, ?)",
  );
  const insProj = sqlite.prepare(
    "INSERT INTO projects (id, workspace_id, space_id, slug, key_prefix, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );

  // Exact multi-type fixture: 5 rows matching "multiexact" across document, outline_node, task, project, custom:book
  // Plus fanout fixture: document:d1 + outline_node:n1 + outline_node:n2 all matching "fanoutexact"
  insObj.run("d1", "document", WS_1, SPC_A, "Doc d1", "user", TS, TS);
  insDoc.run("d1", WS_1, SPC_A, "outline", "Doc d1", "d1", "user", "multiexact fanoutexact", TS, TS);
  upsertSearchIndexAndFtsSync(sqlite, {
    entityKey: "doc:d1",
    workspaceId: WS_1,
    entityType: "document",
    entitySubtype: "outline",
    entityId: "d1",
    scopeRootId: "d1",
    spaceId: SPC_A,
    updatedAt: TS,
    title: "Doc d1",
    body: "multiexact fanoutexact",
  });

  insObj.run("n1", "outline_node", WS_1, SPC_A, "Node n1", "user", TS, TS);
  insNode.run("n1", "d1", "a0", "multiexact fanoutexact node 1", "multiexact fanoutexact node 1", TS, TS);
  upsertSearchIndexAndFtsSync(sqlite, {
    entityKey: "on:n1",
    workspaceId: WS_1,
    entityType: "outline_node",
    entitySubtype: "outline",
    entityId: "n1",
    scopeRootId: "d1",
    spaceId: SPC_A,
    updatedAt: TS,
    title: "Node n1",
    body: "multiexact fanoutexact node 1",
  });

  insObj.run("n2", "outline_node", WS_1, SPC_A, "Node n2", "user", TS, TS);
  insNode.run("n2", "d1", "a1", "fanoutexact node 2", "fanoutexact node 2", TS, TS);
  upsertSearchIndexAndFtsSync(sqlite, {
    entityKey: "on:n2",
    workspaceId: WS_1,
    entityType: "outline_node",
    entitySubtype: "outline",
    entityId: "n2",
    scopeRootId: "d1",
    spaceId: SPC_A,
    updatedAt: TS,
    title: "Node n2",
    body: "fanoutexact node 2",
  });

  insObj.run("t1", "task", WS_1, SPC_A, "Task t1", "user", TS, TS);
  insTask.run("t1", WS_1, SPC_A, "a0", "Task t1", `st_${WS_1}`, TS, TS);
  upsertSearchIndexAndFtsSync(sqlite, {
    entityKey: "tsk:t1",
    workspaceId: WS_1,
    entityType: "task",
    entitySubtype: "task",
    entityId: "t1",
    scopeRootId: "t1",
    spaceId: SPC_A,
    updatedAt: TS,
    title: "Task t1",
    body: "multiexact task needle",
  });

  insObj.run("p1", "project", WS_1, SPC_A, "Project p1", "user", TS, TS);
  insProj.run("p1", WS_1, SPC_A, "p1", "P1", "Project p1", TS, TS);
  upsertSearchIndexAndFtsSync(sqlite, {
    entityKey: "prj:p1",
    workspaceId: WS_1,
    entityType: "project",
    entitySubtype: "project",
    entityId: "p1",
    scopeRootId: "p1",
    spaceId: SPC_A,
    updatedAt: TS,
    title: "Project p1",
    body: "multiexact project needle",
  });

  insObj.run("c1", "custom:book", WS_1, SPC_A, "Book c1", "user", TS, TS);
  upsertSearchIndexAndFtsSync(sqlite, {
    entityKey: "obj:c1",
    workspaceId: WS_1,
    entityType: "custom:book",
    entitySubtype: "custom:book",
    entityId: "c1",
    scopeRootId: "c1",
    spaceId: SPC_A,
    updatedAt: TS,
    title: "Book c1",
    body: "multiexact book needle",
  });

  // Cross-workspace decoy rows must never leak into WS_1 queries
  insObj.run("d_other", "document", WS_2, SPC_OTHER, "Other WS Doc", "user", TS, TS);
  insDoc.run("d_other", WS_2, SPC_OTHER, "article", "Other WS Doc", "d-other", "user", "multiexact fanoutexact", TS, TS);
  upsertSearchIndexAndFtsSync(sqlite, {
    entityKey: "doc:d_other",
    workspaceId: WS_2,
    entityType: "document",
    entitySubtype: "article",
    entityId: "d_other",
    scopeRootId: "d_other",
    spaceId: SPC_OTHER,
    updatedAt: TS,
    title: "Other WS Doc",
    body: "multiexact fanoutexact",
  });

  // Filler docs and tasks so SQLite planner sees realistic cardinality rather than a 1-row table
  for (let i = 0; i < 60; i += 1) {
    const id = `doc_fill_${i}`;
    insObj.run(id, "document", WS_1, i % 2 === 0 ? SPC_A : SPC_B, `Filler ${i}`, "user", TS, TS);
    insDoc.run(id, WS_1, i % 2 === 0 ? SPC_A : SPC_B, "article", `Filler ${i}`, id, "user", `filler text ${i}`, TS, TS);
    upsertSearchIndexAndFtsSync(sqlite, {
      entityKey: `doc:${id}`,
      workspaceId: WS_1,
      entityType: "document",
      entitySubtype: "article",
      entityId: id,
      scopeRootId: id,
      spaceId: i % 2 === 0 ? SPC_A : SPC_B,
      updatedAt: TS,
      title: `Filler ${i}`,
      body: `filler text ${i}`,
    });
    const tid = `tsk_fill_${i}`;
    insObj.run(tid, "task", WS_1, i % 2 === 0 ? SPC_A : SPC_B, `Filler Task ${i}`, "user", TS, TS);
    insTask.run(tid, WS_1, i % 2 === 0 ? SPC_A : SPC_B, `b${String(i).padStart(2, "0")}`, `Filler Task ${i}`, `st_${WS_1}`, TS, TS);
    upsertSearchIndexAndFtsSync(sqlite, {
      entityKey: `tsk:${tid}`,
      workspaceId: WS_1,
      entityType: "task",
      entitySubtype: "task",
      entityId: tid,
      scopeRootId: tid,
      spaceId: i % 2 === 0 ? SPC_A : SPC_B,
      updatedAt: TS,
      title: `Filler Task ${i}`,
      body: `filler task text ${i}`,
    });
  }

  // Tag on d1 to verify CTE + entity_tags EXISTS composition
  sqlite
    .prepare(
      "INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at) VALUES ('et_d1', ?, ?, 'document', 'd1', 'eng', ?)",
    )
    .run(WS_1, SPC_A, TS);

  sqlite.exec("COMMIT;");
  sqlite.exec("ANALYZE;");
  return { sqlite, close: () => sqlite.close() };
}

describe("FTS query-plan regression (Slice 1.2c / R2-B1)", () => {
  test("drives documents, tasks, and objects via search_fts materialized CTE and exact indexes", () => {
    const { sqlite, close } = seedQueryPlanDb();
    try {
      const scope: ObjectQueryScopeFilter = { workspaceId: WS_1 };

      // 1) documents single table
      const docsQuery = compileObjectQueryToSql(
        { entityTypes: ["document"], q: "multiexact", tags: ["eng"], limit: 25 },
        scope,
        "server",
      );
      const docsPlan = assertQueryPlan(sqlite, docsQuery.sql, docsQuery.params, {
        mustMatch: [/MATERIALIZE fts_ids/i, /SCAN search_fts VIRTUAL TABLE INDEX/i],
        mustUseIndex: ["sqlite_autoindex_documents_1"],
        mustNotFullScanTables: ["documents", "e"],
        mustNotMatch: [/SCAN search_fts EXISTS/i],
      });
      expect(docsPlan.filter((row) => /search_fts/i.test(row.detail))).toHaveLength(1);
      assertQueryPlan(sqlite, docsQuery.countSql, docsQuery.countParams, {
        mustMatch: [/MATERIALIZE fts_ids/i, /SCAN search_fts VIRTUAL TABLE INDEX/i],
        mustUseIndex: ["sqlite_autoindex_documents_1"],
        mustNotFullScanTables: ["documents", "e"],
      });

      // 2) tasks single table
      const tasksQuery = compileObjectQueryToSql(
        { entityTypes: ["task"], q: "multiexact", limit: 25 },
        scope,
        "server",
      );
      assertQueryPlan(sqlite, tasksQuery.sql, tasksQuery.params, {
        mustMatch: [/MATERIALIZE fts_ids/i, /SCAN search_fts VIRTUAL TABLE INDEX/i],
        mustUseIndex: ["sqlite_autoindex_tasks_1"],
        mustNotFullScanTables: ["tasks", "e"],
        mustNotMatch: [/SCAN search_fts EXISTS/i],
      });
      assertQueryPlan(sqlite, tasksQuery.countSql, tasksQuery.countParams, {
        mustMatch: [/MATERIALIZE fts_ids/i, /SCAN search_fts VIRTUAL TABLE INDEX/i],
        mustUseIndex: ["sqlite_autoindex_tasks_1"],
        mustNotFullScanTables: ["tasks", "e"],
      });

      // 3) objects multi-type (single search_fts scan via fts_raw + zero Bloom filter)
      const objectsQuery = compileObjectQueryToSql(
        { entityTypes: ["*"], q: "multiexact", limit: 25 },
        scope,
        "server",
      );
      const objectsPlan = assertQueryPlan(sqlite, objectsQuery.sql, objectsQuery.params, {
        mustMatch: [/MATERIALIZE fts_raw/i, /MATERIALIZE fts_ids/i, /SCAN search_fts VIRTUAL TABLE INDEX/i],
        mustUseIndex: ["uq_objects_type_id"],
        mustNotFullScanTables: ["objects", "e"],
        mustNotMatch: [/SCAN search_fts EXISTS/i, /BLOOM FILTER/i],
      });
      expect(objectsPlan.filter((row) => /search_fts/i.test(row.detail))).toHaveLength(1);
      assertQueryPlan(sqlite, objectsQuery.countSql, objectsQuery.countParams, {
        mustMatch: [/MATERIALIZE fts_raw/i, /MATERIALIZE fts_ids/i, /SCAN search_fts VIRTUAL TABLE INDEX/i],
        mustUseIndex: ["uq_objects_type_id"],
        mustNotFullScanTables: ["objects", "e"],
      });
    } finally {
      close();
    }
  });

  test("guarantees zero 3x fanout on documents and zero dropped/duplicate rows on objects", () => {
    const { sqlite, close } = seedQueryPlanDb();
    try {
      const scope: ObjectQueryScopeFilter = { workspaceId: WS_1 };

      // d1 + n1 + n2 all match "fanoutexact" -> documents must return EXACTLY 1 row and COUNT(*) === 1
      const docsFanout = compileObjectQueryToSql(
        { entityTypes: ["document"], q: "fanoutexact", limit: 25 },
        scope,
        "server",
      );
      const docRows = sqlite
        .query<{ readonly id: string }, (string | number)[]>(docsFanout.sql)
        .all(...docsFanout.params);
      const docCount = sqlite
        .query<{ readonly total: number }, (string | number)[]>(docsFanout.countSql)
        .get(...docsFanout.countParams);
      expect(docRows.map((r) => r.id)).toEqual(["d1"]);
      expect(docCount?.total).toBe(docRows.length);
      expect(docCount?.total).toBe(1);

      // Multi-type objects matching "multiexact" must return all 5 distinct rows (zero drop, zero dup)
      const objectsMulti = compileObjectQueryToSql(
        { entityTypes: ["*"], q: "multiexact", limit: 25 },
        scope,
        "server",
      );
      const objRows = sqlite
        .query<{ readonly type_id: string; readonly id: string }, (string | number)[]>(objectsMulti.sql)
        .all(...objectsMulti.params);
      const objCount = sqlite
        .query<{ readonly total: number }, (string | number)[]>(objectsMulti.countSql)
        .get(...objectsMulti.countParams);
      expect(objCount?.total).toBe(5);
      expect(objRows.map((r) => `${r.type_id}:${r.id}`).sort()).toEqual([
        "custom:book:c1",
        "document:d1",
        "outline_node:n1",
        "project:p1",
        "task:t1",
      ]);

      // Multi-type objects matching "fanoutexact" must return d1 + n1 + n2 (3 rows, zero duplicate d1)
      const objectsFanout = compileObjectQueryToSql(
        { entityTypes: ["*"], q: "fanoutexact", limit: 25 },
        scope,
        "server",
      );
      const fanoutObjRows = sqlite
        .query<{ readonly type_id: string; readonly id: string }, (string | number)[]>(objectsFanout.sql)
        .all(...objectsFanout.params);
      const fanoutObjCount = sqlite
        .query<{ readonly total: number }, (string | number)[]>(objectsFanout.countSql)
        .get(...objectsFanout.countParams);
      expect(fanoutObjCount?.total).toBe(3);
      expect(fanoutObjRows.map((r) => `${r.type_id}:${r.id}`).sort()).toEqual([
        "document:d1",
        "outline_node:n1",
        "outline_node:n2",
      ]);
    } finally {
      close();
    }
  });

  test("fails closed to 0 rows when server mode runs FTS query without workspaceId and leaves replica untouched", () => {
    const { sqlite, close } = seedQueryPlanDb();
    try {
      const compiled = compileObjectQueryToSql(
        { entityTypes: ["document"], q: "multiexact", limit: 10 },
        {},
        "server",
      );
      expect(compiled.isEmpty).toBe(true);
      expect(compiled.sql).toContain("WHERE 0 = 1");
      expect(compiled.countSql).toContain("WHERE 0 = 1");
      const rows = sqlite.query(compiled.sql).all(...compiled.params);
      const count = sqlite
        .query<{ readonly total: number }, (string | number)[]>(compiled.countSql)
        .get(...compiled.countParams);
      expect(rows).toEqual([]);
      expect(count?.total).toBe(0);
      expect(() =>
        compileObjectQueryToSql(
          { entityTypes: ["document"], q: "multiexact", limit: 10 },
          { workspaceId: "   " },
          "server",
        ),
      ).toThrow();

      const replicaAst: ObjectQueryAST = { entityTypes: ["document"], q: "multiexact", limit: 10 };
      const replicaCompiled = compileObjectQueryToSql(replicaAst, {}, "replica");
      expect(replicaCompiled.isEmpty).toBe(false);
      expect(replicaCompiled.sql).toContain("local_replica_fts MATCH ?");
      expect(replicaCompiled.sql).not.toContain("search_fts");
      expect(replicaCompiled.sql).not.toContain("MATERIALIZED");
    } finally {
      close();
    }
  });

  test("batches snippet probes per chunk while blocking cross-scope leaks and mid-yield trust-tier downgrades", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    const origPerfNow = performance.now.bind(performance);
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      sqlite.exec("BEGIN IMMEDIATE;");
      sqlite
        .prepare("INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at) VALUES (?, 'ws1', 'WS 1', 'u1', ?, ?)")
        .run(WS_1, TS, TS);
      sqlite
        .prepare("INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at) VALUES (?, 'ws2', 'WS 2', 'u2', ?, ?)")
        .run(WS_2, TS, TS);
      sqlite
        .prepare("INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, 'a', 'A', ?, ?)")
        .run(SPC_A, WS_1, TS, TS);
      sqlite
        .prepare("INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, 'b', 'B', ?, ?)")
        .run(SPC_B, WS_1, TS, TS);
      sqlite
        .prepare("INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, 'o', 'O', ?, ?)")
        .run(SPC_OTHER, WS_2, TS, TS);
      for (const ws of [WS_1, WS_2]) {
        sqlite
          .prepare("INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at) VALUES (?, 'document', 'Document', 'Documents', ?, ?)")
          .run(ws, TS, TS);
      }

      const insObj = sqlite.prepare(
        "INSERT INTO objects (id, type_id, workspace_id, space_id, title, trust_tier, visibility, data_json, created_at, updated_at) VALUES (?, 'document', ?, ?, ?, ?, ?, '{}', ?, ?)",
      );
      const insDoc = sqlite.prepare(
        "INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, content_text, created_at, updated_at) VALUES (?, ?, ?, 'article', ?, ?, ?, ?, ?, ?, ?)",
      );

      // 110 authorized short + long docs (20 exceed 4,096 chars with hit in tail to trigger Pass 2 full-body batching)
      for (let i = 0; i < 110; i += 1) {
        const id = `doc_batch_${String(i).padStart(3, "0")}`;
        const body =
          i < 20
            ? `${"fillerword ".repeat(420)} batchneedle doc${i}`
            : `short body batchneedle doc${i}`;
        insObj.run(id, WS_1, SPC_A, `Batch ${i}`, "owner_authored", "user", TS, TS);
        insDoc.run(id, WS_1, SPC_A, `Batch ${i}`, id, "user", "owner_authored", body, TS, TS);
        upsertSearchIndexAndFtsSync(sqlite, {
          entityKey: `doc:${id}`,
          workspaceId: WS_1,
          entityType: "document",
          entitySubtype: "article",
          entityId: id,
          scopeRootId: id,
          spaceId: SPC_A,
          trustTier: "owner_authored",
          updatedAt: TS,
          title: `Batch ${i}`,
          body,
        });
      }
      // Forbidden decoys (wrong workspace, wrong space, system_hidden)
      const decoys: Array<[string, string, string, string, string]> = [
        ["doc_ws2_secret", WS_2, SPC_OTHER, "user", "WS2_SECRET_SNIPPET batchneedle"],
        ["doc_spcb_secret", WS_1, SPC_B, "user", "SPCB_SECRET_SNIPPET batchneedle"],
        ["doc_hidden_secret", WS_1, SPC_A, "system_hidden", "HIDDEN_SECRET_SNIPPET batchneedle"],
      ];
      for (const [id, ws, spc, vis, body] of decoys) {
        insObj.run(id, ws, spc, id, "owner_authored", vis, TS, TS);
        insDoc.run(id, ws, spc, id, id, vis, "owner_authored", body, TS, TS);
        upsertSearchIndexAndFtsSync(sqlite, {
          entityKey: `doc:${id}`,
          workspaceId: asWorkspaceId(ws),
          entityType: "document",
          entitySubtype: "article",
          entityId: id,
          scopeRootId: id,
          spaceId: asSpaceId(spc),
          trustTier: "owner_authored",
          updatedAt: TS,
          title: id,
          body,
        });
      }
      sqlite.exec("COMMIT;");

      let snippetBatchQueries = 0;
      const countingSqlite = new Proxy(sqlite, {
        get(target, prop) {
          if (prop === "query") {
            return (sql: string) => {
              if (sql.includes("WITH expected(fts_rowid")) {
                snippetBatchQueries += 1;
              }
              return target.query(sql);
            };
          }
          const val = Reflect.get(target, prop, target) as unknown;
          return typeof val === "function" ? (val as () => unknown).bind(target) : val;
        },
      });
      const countingKernel = createInkadeDbKernel(countingSqlite, db);

      const hits = await countingKernel.searchRag.searchFts(WS_1, "batchneedle", {
        spaceIds: [SPC_A],
        limit: 100,
      });
      expect(hits).toHaveLength(100);
      expect(snippetBatchQueries).toBeLessThanOrEqual(4);
      expect(snippetBatchQueries).toBeGreaterThanOrEqual(2);
      for (const hit of hits) {
        expect(hit.snippet).not.toContain("WS2_SECRET_SNIPPET");
        expect(hit.snippet).not.toContain("SPCB_SECRET_SNIPPET");
        expect(hit.snippet).not.toContain("HIDDEN_SECRET_SNIPPET");
        expect(hit.snippet.toLowerCase()).toContain("batchneedle");
      }

      // Mid-yield trust_tier downgrade must block snippet leak on the downgraded row
      let fakeNow = 100;
      performance.now = () => {
        fakeNow += 10;
        return fakeNow;
      };
      const targetDocId = "doc_batch_001";
      const downgradeTimer = new Promise<void>((resolve) => {
        setTimeout(() => {
          sqlite
            .prepare("UPDATE search_index SET trust_tier = 'external_ingest' WHERE entity_key = ?")
            .run(`doc:${targetDocId}`);
          resolve();
        }, 0);
      });
      const scopedHits = await kernel.searchRag.searchFts(WS_1, "batchneedle", {
        spaceIds: [SPC_A],
        allowedTrustTiers: ["owner_authored"],
        limit: 3,
      });
      await downgradeTimer;
      expect(scopedHits.some((h) => h.entityId === targetDocId)).toBe(false);
    } finally {
      performance.now = origPerfNow;
      sqlite.close();
    }
  });

  test("aligns searchFts BM25 ranking with buildFtsBm25Sql() single source of truth", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
      sqlite.exec("BEGIN IMMEDIATE;");
      sqlite
        .prepare("INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at) VALUES (?, 'ws-bm25', 'BM25', 'u1', ?, ?)")
        .run(WS_1, TS, TS);
      sqlite
        .prepare("INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, 'a', 'A', ?, ?)")
        .run(SPC_A, WS_1, TS, TS);
      sqlite
        .prepare("INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at) VALUES (?, 'document', 'Document', 'Documents', ?, ?)")
        .run(WS_1, TS, TS);

      const docs: Array<[string, string, string]> = [
        ["doc_title_hit", "bm25alignterm overview", "brief summary"],
        ["doc_body_hit", "unrelated heading", "bm25alignterm bm25alignterm repeated in body text"],
      ];
      for (const [id, title, body] of docs) {
        sqlite
          .prepare("INSERT INTO objects (id, type_id, workspace_id, space_id, title, trust_tier, visibility, data_json, created_at, updated_at) VALUES (?, 'document', ?, ?, ?, 'owner_authored', 'user', '{}', ?, ?)")
          .run(id, WS_1, SPC_A, title, TS, TS);
        sqlite
          .prepare("INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, content_text, created_at, updated_at) VALUES (?, ?, ?, 'article', ?, ?, 'user', 'owner_authored', ?, ?, ?)")
          .run(id, WS_1, SPC_A, title, id, body, TS, TS);
        upsertSearchIndexAndFtsSync(sqlite, {
          entityKey: `doc:${id}`,
          workspaceId: WS_1,
          entityType: "document",
          entitySubtype: "article",
          entityId: id,
          scopeRootId: id,
          spaceId: SPC_A,
          trustTier: "owner_authored",
          updatedAt: TS,
          title,
          body,
        });
      }
      sqlite.exec("COMMIT;");

      const bm25Expr = buildFtsBm25Sql("search_fts");
      expect(bm25Expr).toBe("bm25(search_fts, 0, 0, 0, 0, 0, 0, 0, 10, 1, 4)");
      const rawExpected = sqlite
        .query<{ readonly entity_id: string; readonly score: number }, [string, string]>(
          `SELECT entity_id, ${bm25Expr} AS score FROM search_fts WHERE workspace_id = ? AND search_fts MATCH ? ORDER BY score ASC, entity_key ASC`,
        )
        .all(WS_1, '"bm25alignterm"*');
      const hits = await kernel.searchRag.searchFts(WS_1, "bm25alignterm");
      expect(hits.map((h) => h.entityId)).toEqual(rawExpected.map((r) => r.entity_id));
      expect(hits[0]?.entityId).toBe("doc_title_hit");
    } finally {
      sqlite.close();
    }
  });
});
