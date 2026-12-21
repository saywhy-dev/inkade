import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and } from "drizzle-orm";
import { asSpaceId, asWorkspaceId, buildFtsMatchQuery } from "@inkade/core";
import { createSqliteDatabase } from "./client.ts";
import { INLINE_MIGRATION_JOURNAL } from "./migrations-inline.ts";
import { SqliteTransactionRunner } from "./repositories/sqlite/transaction.ts";
import type { SqliteRepoContext } from "./repositories/sqlite/helpers/common.ts";
import {
  addEntityTagsSync,
  buildFtsBm25Sql,
  deleteEntitySearchIndexSync,
  deleteSearchIndexByPrefixSync,
  FTS_BODY_COLUMN_INDEX,
  FTS_COLUMN_NAMES,
  loadTagsForEntitiesSync,
  replaceEntityTagsSync,
  resolveSameSpacePendingLinksSync,
  syncOutgoingEntityLinksSync,
  upsertSearchIndexAndFtsSync,
} from "./repositories/sqlite/helpers/index.ts";
import {
  buildEntityScopeConditions,
  buildSqlEntityScopePushdown,
} from "./repositories/sqlite/scope-pushdown.ts";
import {
  buildSqlVisibilityPushdown,
  buildVisibilityClause,
} from "./repositories/sqlite/visibility-sql.ts";
import { documents } from "./schema/sqlite.ts";

describe("V2 Single-Baseline Schema, CJK FTS5, & Entity Scope Pushdown", () => {
  test("applies single-source Drizzle V2 migrations idempotently and enforces V2 column/constraint contracts", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-drizzle-v2-"));
    const dbFile = join(dir, "inkade.db");
    try {
      const bundle1 = createSqliteDatabase(dbFile);
      
      const migrations1 = bundle1.sqlite
        .query<{ hash: string; created_at: number }, []>(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
        )
        .all();
      expect(migrations1).toHaveLength(INLINE_MIGRATION_JOURNAL.entries.length);

      const getCols = (table: string): string[] =>
        bundle1.sqlite
          .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
          .all()
          .map((c) => c.name);

      const docCols = getCols("documents");
      expect(docCols).toContain("owner_attested_at");
      expect(docCols).toContain("owner_attested_by");
      expect(docCols).toContain("owner_attested_hash");

      const nodeCols = getCols("outline_nodes");
      expect(nodeCols.some((c) => c.startsWith("task_"))).toBe(false);
      expect(nodeCols).not.toContain("source_doc_id");
      expect(nodeCols).not.toContain("source_highlight_id");
      expect(nodeCols).toContain("embedded_entity_type");
      expect(nodeCols).toContain("embedded_entity_id");

      const blobCols = getCols("blobs");
      expect(blobCols).not.toContain("document_id");
      expect(blobCols).not.toContain("extracted_text");
      expect(blobCols).not.toContain("extraction_status");
      expect(blobCols).not.toContain("ref_count");
      expect(blobCols).toContain("lifecycle");
      expect(blobCols).toContain("storage_key");
      const derivativeCols = getCols("blob_derivatives");
      expect(derivativeCols).toEqual([
        "id", "blob_id", "workspace_id", "kind", "payload_json", "byte_size",
        "error_code", "created_at", "updated_at",
      ]);

      const packCols = getCols("context_packs");
      expect(packCols).not.toContain("summary_only_doc_ids_json");
      expect(packCols).not.toContain("excluded_doc_ids_json");

      const syncLogCols = getCols("sync_changelog");
      expect(syncLogCols).not.toContain("document_id");
      expect(syncLogCols).not.toContain("prev_kind");
      expect(syncLogCols).toContain("scope_root_type");
      expect(syncLogCols).toContain("scope_root_id");
      expect(syncLogCols).toContain("entity_subtype");
      expect(syncLogCols).toContain("prev_subtypes_json");

      const syncChecksumCols = getCols("sync_entity_checksums");
      expect(syncChecksumCols).not.toContain("document_id");
      expect(syncChecksumCols).toContain("scope_root_type");
      expect(syncChecksumCols).toContain("scope_root_id");
      expect(syncChecksumCols).toContain("entity_subtype");

      const taskCols = getCols("tasks");
      expect(taskCols).toContain("delegated_binding_id");
      expect(taskCols).toContain("cancel_revert_status_id");
      expect(taskCols).toContain("task_key");
      expect(taskCols).toContain("sequence_number");

      const now = "2026-12-11T00:00:00.000Z";
      bundle1.sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES ('ws_chk', 'ws-chk', 'Check WS', 'usr_1', '${now}', '${now}');
        INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
          VALUES ('spc_chk', 'ws_chk', 'spc-chk', 'Check Space', 0, '${now}', '${now}');
        INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
          VALUES ('ws_chk', 'document', 'Document', 'Documents', '${now}', '${now}');
        INSERT INTO objects (id, type_id, workspace_id, created_at, updated_at)
          VALUES ('doc_bad_vis', 'document', 'ws_chk', '${now}', '${now}');
      `);
      // Reject invalid visibility values on CHECK constraint
      expect(() =>
        bundle1.sqlite
          .query(
            `INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, created_at, updated_at)
             VALUES ('doc_bad_vis', 'ws_chk', 'spc_chk', 'outline', 'Invalid', 'invalid', 'invalid_visibility', '${now}', '${now}')`,
          )
          .run(),
      ).toThrow();
      // Reject oversized audit undo_payload_json (> 65536 bytes)
      expect(() =>
        bundle1.sqlite
          .query(
            `INSERT INTO audit_logs (id, workspace_id, principal_kind, transport, action, resource, decision, undo_payload_json, created_at)
             VALUES ('aud_big', 'ws_chk', 'user', 'rest', 'task.update', 'tsk_1', 'allowed', ?, '${now}')`,
          )
          .run("x".repeat(65_537)),
      ).toThrow();

      bundle1.sqlite.close();

      // Re-opening applies zero duplicate migrations
      const bundle2 = createSqliteDatabase(dbFile);
      
      const migrations2 = bundle2.sqlite
        .query<{ hash: string; created_at: number }, []>(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
        )
        .all();
      expect(migrations2).toEqual(migrations1);
      bundle2.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("FTS5 + search_index rank CJK title hits above body hits and enforce fail-closed SQL entity scope + tag pushdown", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-fts-v2-"));
    try {
      const bundle = createSqliteDatabase(join(dir, "fts.db"), { useInlineMigrations: true });
      
      const { sqlite, db } = bundle;
      const ctx: SqliteRepoContext = {
        sqlite,
        db,
        tx: new SqliteTransactionRunner(sqlite),
      };
      const wsId = asWorkspaceId("ws_fts");
      const spcA = asSpaceId("spc_a");
      const spcB = asSpaceId("spc_b");
      const now = "2026-12-11T00:00:00.000Z";

      sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES ('${wsId}', 'ws-fts', 'FTS WS', 'usr_1', '${now}', '${now}');
        INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
          VALUES
            ('${spcA}', '${wsId}', 'spc-a', 'Space A', 0, '${now}', '${now}'),
            ('${spcB}', '${wsId}', 'spc-b', 'Space B', 1, '${now}', '${now}');
        INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
          VALUES ('${wsId}', 'document', 'Document', 'Documents', '${now}', '${now}');
        INSERT INTO objects (id, type_id, workspace_id, space_id, title, visibility, trust_tier, created_at, updated_at)
          VALUES
            ('doc_body', 'document', '${wsId}', '${spcA}', '工程实践笔记', 'user', 'owner_authored', '${now}', '${now}'),
            ('doc_title', 'document', '${wsId}', '${spcA}', '架构演进指南', 'user', 'collaborator_input', '${now}', '${now}'),
            ('doc_hidden', 'document', '${wsId}', '${spcA}', '系统内部架构配置', 'system_hidden', 'owner_authored', '${now}', '${now}'),
            ('doc_spc_b', 'document', '${wsId}', '${spcB}', '架构边界隔离文档', 'user', 'owner_authored', '${now}', '${now}');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, created_at, updated_at)
          VALUES
            ('doc_body', '${wsId}', '${spcA}', 'article', '工程实践笔记', 'eng-notes', 'user', 'owner_authored', '${now}', '${now}'),
            ('doc_title', '${wsId}', '${spcA}', 'article', '架构演进指南', 'arch-guide', 'user', 'collaborator_input', '${now}', '${now}'),
            ('doc_hidden', '${wsId}', '${spcA}', 'article', '系统内部架构配置', 'sys-arch', 'system_hidden', 'owner_authored', '${now}', '${now}'),
            ('doc_spc_b', '${wsId}', '${spcB}', 'article', '架构边界隔离文档', 'spc-b-arch', 'user', 'owner_authored', '${now}', '${now}');
      `);

      replaceEntityTagsSync(ctx, {
        workspaceId: wsId,
        spaceId: spcA,
        entityType: "document",
        entityId: "doc_body",
        tags: ["eng"],
      });
      const mergedTags = addEntityTagsSync(ctx, {
        workspaceId: wsId,
        spaceId: spcA,
        entityType: "document",
        entityId: "doc_title",
        tags: ["arch", "#Eng"],
      });
      expect(mergedTags).toEqual(["arch", "Eng"]);
      expect(
        loadTagsForEntitiesSync(db, wsId, "document", ["doc_title"]).get("doc_title"),
      ).toEqual(["arch", "Eng"]);

      upsertSearchIndexAndFtsSync(sqlite, {
        entityKey: "doc:doc_body",
        workspaceId: wsId,
        entityType: "document",
        entitySubtype: "article",
        entityId: "doc_body",
        scopeRootId: "doc_body",
        spaceId: spcA,
        trustTier: "owner_authored",
        updatedAt: now,
        title: "工程实践笔记",
        body: "我们在本地持久化场景采用了架构方案。",
      });
      upsertSearchIndexAndFtsSync(sqlite, {
        entityKey: "doc:doc_title",
        workspaceId: wsId,
        entityType: "document",
        entitySubtype: "article",
        entityId: "doc_title",
        scopeRootId: "doc_title",
        spaceId: spcA,
        trustTier: "collaborator_input",
        updatedAt: now,
        title: "架构演进指南",
        body: "包含核心模块说明。",
      });

      expect(FTS_COLUMN_NAMES).toHaveLength(10);
      expect(FTS_COLUMN_NAMES[FTS_BODY_COLUMN_INDEX]).toBe("body");

      const matchQuery = buildFtsMatchQuery("架构");
      expect(matchQuery).not.toBeNull();
      const bm25Expr = buildFtsBm25Sql("search_fts");

      const where: string[] = [
        "si.workspace_id = ?",
        "si.trashed_at IS NULL",
        "search_fts MATCH ?",
      ];
      const params: Array<string | number> = [wsId, matchQuery!];
      const ok = buildSqlEntityScopePushdown(
        where,
        params,
        ["document"],
        { spaceIds: [spcA], tagAllowlist: ["arch"] },
        {
          workspaceIdExpr: "si.workspace_id",
          entityIdExpr: "si.entity_id",
          spaceIdCol: "si.space_id",
          entityTypeCol: "si.entity_type",
          entitySubtypeCol: "si.entity_subtype",
          trustTierCol: "si.trust_tier",
        },
      );
      expect(ok).toBe(true);

      const hits = sqlite
        .query<{ entity_id: string; score: number }, Array<string | number>>(
          `SELECT si.entity_id, ${bm25Expr} AS score
           FROM search_fts
           INNER JOIN search_index si ON si.entity_key = search_fts.entity_key
           WHERE ${where.join(" AND ")}
           ORDER BY score ASC`,
        )
        .all(...params);
      expect(hits.map((h) => h.entity_id)).toEqual(["doc_title"]);

      // Fail-closed contracts on scope pushdown & visibility helpers
      expect(buildEntityScopeConditions(wsId, [])).toBeNull();
      expect(
        buildEntityScopeConditions(wsId, ["document"], { allowedEntityTypes: ["task"] }),
      ).toBeNull();
      expect(buildEntityScopeConditions(wsId, ["document"], { spaceIds: [] })).toBeNull();
      expect(buildEntityScopeConditions(wsId, ["document"], { tagAllowlist: [] })).toBeNull();
      expect(buildEntityScopeConditions(wsId, ["document"], { allowedTrustTiers: [] })).toBeNull();
      expect(
        buildVisibilityClause(documents.visibility, { allowedVisibilities: [] }),
      ).toBeNull();
      expect(buildSqlVisibilityPushdown([], [], "d.visibility", { allowedVisibilities: [] })).toBe(
        false,
      );

      // Verify Drizzle pushdown on documents respects visibility + space + entity_tags
      const docConds = buildEntityScopeConditions(wsId, ["document"], {
        spaceIds: [spcA],
        tag: "arch",
      });
      expect(docConds).not.toBeNull();
      const matchedDocs = db
        .select({ id: documents.id })
        .from(documents)
        .where(and(...docConds!))
        .all();
      expect(matchedDocs.map((d) => d.id)).toEqual(["doc_title"]);

      const allVisible = db
        .select({ id: documents.id })
        .from(documents)
        .where(and(...buildEntityScopeConditions(wsId, ["document"], { spaceIds: [spcA] })!))
        .all();
      expect(allVisible.map((d) => d.id).sort()).toEqual(["doc_body", "doc_title"]);

      // Same-space-only link resolution (cross-space never leaks)
      syncOutgoingEntityLinksSync(sqlite, db, {
        workspaceId: wsId,
        srcType: "document",
        srcId: "doc_body",
        srcSpaceId: spcA,
        markdown: "Link to [[spc-b-arch]] and [[pending-same-space]]",
      });
      const unresolvedLinks = sqlite
        .query<{ dst_id: string | null; dst_unresolved_key: string | null }, []>(
          "SELECT dst_id, dst_unresolved_key FROM entity_links ORDER BY dst_unresolved_key",
        )
        .all();
      expect(unresolvedLinks).toEqual([
        { dst_id: null, dst_unresolved_key: "pending-same-space" },
        { dst_id: null, dst_unresolved_key: "spc-b-arch" },
      ]);
      // Cross-space rename/create cannot resolve spcA link when target is in spcB
      expect(
        resolveSameSpacePendingLinksSync(sqlite, wsId, {
          id: "doc_spc_b",
          spaceId: spcB,
          slug: "pending-same-space",
          title: "pending-same-space",
        }),
      ).toHaveLength(0);
      // Same-space doc creation resolves link & bumps version
      sqlite.exec(`
        INSERT INTO objects (id, type_id, workspace_id, space_id, title, created_at, updated_at)
          VALUES ('doc_target_a', 'document', '${wsId}', '${spcA}', 'Pending Same Space', '${now}', '${now}');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, created_at, updated_at)
          VALUES ('doc_target_a', '${wsId}', '${spcA}', 'article', 'Pending Same Space', 'pending-same-space', '${now}', '${now}');
      `);
      const resolvedRows = resolveSameSpacePendingLinksSync(sqlite, wsId, {
        id: "doc_target_a",
        spaceId: spcA,
        slug: "pending-same-space",
        title: "Pending Same Space",
      });
      expect(resolvedRows).toHaveLength(1);
      expect(resolvedRows[0]?.version).toBe(2);

      // Cleanup helpers clear both search_fts and search_index via search_fts_rowid_map (zero unindexed FTS delete scans)
      const mapBeforeDelete = sqlite
        .query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM search_fts_rowid_map")
        .get()?.cnt;
      expect(mapBeforeDelete).toBe(2);

      deleteEntitySearchIndexSync(sqlite, "document", "doc_body");
      deleteSearchIndexByPrefixSync(sqlite, "doc:doc_title");
      expect(sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM search_fts").get()?.cnt).toBe(
        0,
      );
      expect(
        sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM search_index").get()?.cnt,
      ).toBe(0);
      expect(
        sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM search_fts_rowid_map").get()?.cnt,
      ).toBe(0);

      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R7 deletes search_fts strictly via search_fts_rowid_map rowid and #16 returns bounded tail snippets on 2 MiB docs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-fts-16-"));
    try {
      const bundle = createSqliteDatabase(join(dir, "fts16.db"), { useInlineMigrations: true });
      const { sqlite, db } = bundle;
      const { createInkadeDbKernel } = await import("./repositories/sqlite/index.ts");
      const kernel = createInkadeDbKernel(sqlite, db);
      const wsId = asWorkspaceId("ws_fts16");
      const spcId = asSpaceId("spc_fts16");
      const now = "2026-12-20T00:00:00.000Z";

      sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES ('${wsId}', 'ws-fts16', 'FTS16 WS', 'usr_1', '${now}', '${now}');
        INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
          VALUES ('${spcId}', '${wsId}', 'spc-fts16', 'Space 16', 0, '${now}', '${now}');
        INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
          VALUES ('${wsId}', 'document', 'Document', 'Documents', '${now}', '${now}');
        INSERT INTO objects (id, type_id, workspace_id, space_id, title, visibility, trust_tier, created_at, updated_at)
          VALUES
            ('doc_every', 'document', '${wsId}', '${spcId}', 'Every Line 2MB', 'user', 'owner_authored', '${now}', '${now}'),
            ('doc_tail', 'document', '${wsId}', '${spcId}', 'Tail Line 2MB', 'user', 'owner_authored', '${now}', '${now}'),
            ('doc_nospace', 'document', '${wsId}', '${spcId}', 'NoSpace 2MB', 'user', 'owner_authored', '${now}', '${now}');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, created_at, updated_at)
          VALUES
            ('doc_every', '${wsId}', '${spcId}', 'article', 'Every Line 2MB', 'every-2mb', 'user', 'owner_authored', '${now}', '${now}'),
            ('doc_tail', '${wsId}', '${spcId}', 'article', 'Tail Line 2MB', 'tail-2mb', 'user', 'owner_authored', '${now}', '${now}'),
            ('doc_nospace', '${wsId}', '${spcId}', 'article', 'NoSpace 2MB', 'nospace-2mb', 'user', 'owner_authored', '${now}', '${now}');
      `);

      const everyLineBody = Array.from(
        { length: 16_384 },
        (_, i) => `frequentneedle filler ${String(i).padStart(5, "0")} ${"x".repeat(99)}\n`,
      ).join("");
      const tailLineBody = `${Array.from(
        { length: 16_383 },
        (_, i) => `ordinaryfiller item ${String(i).padStart(5, "0")} ${"y".repeat(101)}\n`,
      ).join("")}tailonlyuniquetoken endmarker ${"z".repeat(97)}\n`;
      const noSpaceBody = "q".repeat(2_097_152);

      for (const [id, title, body] of [
        ["doc_every", "Every Line 2MB", everyLineBody],
        ["doc_tail", "Tail Line 2MB", tailLineBody],
        ["doc_nospace", "NoSpace 2MB", noSpaceBody],
      ] as const) {
        upsertSearchIndexAndFtsSync(sqlite, {
          entityKey: `doc:${id}`,
          workspaceId: wsId,
          entityType: "document",
          entitySubtype: "article",
          entityId: id,
          scopeRootId: id,
          spaceId: spcId,
          trustTier: "owner_authored",
          updatedAt: now,
          title,
          body,
        });
      }

      const eqpStmt = sqlite.prepare<{ detail: string }, [number]>(
        "EXPLAIN QUERY PLAN DELETE FROM search_fts WHERE rowid = ?",
      );
      const eqp = eqpStmt.all(1);
      eqpStmt.finalize();
      expect(eqp.some((row) => row.detail.includes("INDEX 0:="))).toBe(true);

      const t0 = performance.now();
      const freqHits = await kernel.searchRag.searchFts(wsId, "frequentneedle", { limit: 10 });
      const freqMs = performance.now() - t0;
      expect(freqHits.map((h) => h.entityId)).toEqual(["doc_every"]);
      expect(freqHits[0]!.snippet.length).toBeLessThanOrEqual(400);
      expect(freqHits[0]!.snippet.toLowerCase()).toContain("frequentneedle");
      expect(freqMs).toBeLessThan(500);

      const tailHits = await kernel.searchRag.searchFts(wsId, "tailonlyuniquetoken", { limit: 10 });
      expect(tailHits.map((h) => h.entityId)).toEqual(["doc_tail"]);
      expect(tailHits[0]!.snippet.length).toBeLessThanOrEqual(400);
      expect(tailHits[0]!.snippet).toContain("tailonlyuniquetoken");

      const t1 = performance.now();
      const nsHits = await kernel.searchRag.searchFts(wsId, "q".repeat(500), { limit: 10 });
      const nsMs = performance.now() - t1;
      expect(nsHits.map((h) => h.entityId)).toEqual(["doc_nospace"]);
      expect(nsHits[0]!.snippet.length).toBeLessThanOrEqual(400);
      expect(nsMs).toBeLessThan(500);

      // Delete by rowid removes map + FTS row cleanly
      await kernel.searchRag.deleteSearchIndexByScopeRoot("doc_every");
      expect(await kernel.searchRag.searchFts(wsId, "frequentneedle")).toHaveLength(0);
      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("FTS snippet fast head window falls back cleanly across 65,536 boundary and preserves true trailing ellipsis", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-fts-boundary-"));
    try {
      const bundle = createSqliteDatabase(join(dir, "boundary.db"), { useInlineMigrations: true });
      const { sqlite, db } = bundle;
      const { createInkadeDbKernel } = await import("./repositories/sqlite/index.ts");
      const kernel = createInkadeDbKernel(sqlite, db);
      const wsId = asWorkspaceId("ws_fts_bound");
      const spcId = asSpaceId("spc_fts_bound");
      const now = "2026-12-20T00:00:00.000Z";

      sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES ('${wsId}', 'ws-fts-bound', 'FTS Bound WS', 'usr_1', '${now}', '${now}');
        INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
          VALUES ('${spcId}', '${wsId}', 'spc-fts-bound', 'Space Bound', 0, '${now}', '${now}');
        INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
          VALUES ('${wsId}', 'document', 'Document', 'Documents', '${now}', '${now}');
        INSERT INTO objects (id, type_id, workspace_id, space_id, title, visibility, trust_tier, created_at, updated_at)
          VALUES ('doc_bound', 'document', '${wsId}', '${spcId}', 'Boundary 64K', 'user', 'owner_authored', '${now}', '${now}');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, created_at, updated_at)
          VALUES ('doc_bound', '${wsId}', '${spcId}', 'article', 'Boundary 64K', 'boundary-64k', 'user', 'owner_authored', '${now}', '${now}');
      `);

      const headToken = "earlyheadneedle";
      const boundaryToken = "edge64ktoken";
      const pastBoundaryMarker = "AFTER64KTAIL";
      const headPad = "a".repeat(120);
      const midPad = "b".repeat(65_500 - headPad.length - headToken.length - 3);
      const tailPad = "c".repeat(10_000);
      const body = `${headPad} ${headToken} ${midPad} ${boundaryToken} ${pastBoundaryMarker} ${tailPad}`;

      upsertSearchIndexAndFtsSync(sqlite, {
        entityKey: "doc:doc_bound",
        workspaceId: wsId,
        entityType: "document",
        entitySubtype: "article",
        entityId: "doc_bound",
        scopeRootId: "doc_bound",
        spaceId: spcId,
        trustTier: "owner_authored",
        updatedAt: now,
        title: "Boundary 64K",
        body,
      });

      const edgeHits = await kernel.searchRag.searchFts(wsId, boundaryToken, { limit: 5 });
      expect(edgeHits).toHaveLength(1);
      expect(edgeHits[0]!.snippet).toContain(boundaryToken);
      expect(edgeHits[0]!.snippet).toContain(pastBoundaryMarker);
      expect(edgeHits[0]!.snippet.startsWith("…")).toBe(true);
      expect(edgeHits[0]!.snippet.endsWith("…")).toBe(true);

      const earlyHits = await kernel.searchRag.searchFts(wsId, headToken, { limit: 5 });
      expect(earlyHits).toHaveLength(1);
      expect(earlyHits[0]!.snippet).toContain(headToken);
      expect(earlyHits[0]!.snippet.endsWith("…")).toBe(true);
      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("deleteWorkspace clears search_fts, search_fts_rowid_map, and search_index via workspace_id index without full-table FTS scans", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-fts-ws-del-"));
    try {
      const bundle = createSqliteDatabase(join(dir, "wsdel.db"), { useInlineMigrations: true });
      const { sqlite, db } = bundle;
      const { createInkadeDbKernel } = await import("./repositories/sqlite/index.ts");
      const kernel = createInkadeDbKernel(sqlite, db);
      const now = "2026-12-20T00:00:00.000Z";
      const wsDel = asWorkspaceId("ws_del_fts");
      const wsKeep = asWorkspaceId("ws_keep_fts");
      const spcDel = asSpaceId("spc_del_fts");
      const spcKeep = asSpaceId("spc_keep_fts");

      sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES
            ('${wsDel}', 'ws-del-fts', 'Delete WS', 'usr_1', '${now}', '${now}'),
            ('${wsKeep}', 'ws-keep-fts', 'Keep WS', 'usr_1', '${now}', '${now}');
        INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
          VALUES
            ('${spcDel}', '${wsDel}', 'spc-del', 'Del Space', 0, '${now}', '${now}'),
            ('${spcKeep}', '${wsKeep}', 'spc-keep', 'Keep Space', 0, '${now}', '${now}');
        INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
          VALUES
            ('${wsDel}', 'document', 'Document', 'Documents', '${now}', '${now}'),
            ('${wsKeep}', 'document', 'Document', 'Documents', '${now}', '${now}');
        INSERT INTO objects (id, type_id, workspace_id, space_id, title, visibility, trust_tier, created_at, updated_at)
          VALUES
            ('doc_del_1', 'document', '${wsDel}', '${spcDel}', 'Del Doc', 'user', 'owner_authored', '${now}', '${now}'),
            ('doc_keep_1', 'document', '${wsKeep}', '${spcKeep}', 'Keep Doc', 'user', 'owner_authored', '${now}', '${now}');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, created_at, updated_at)
          VALUES
            ('doc_del_1', '${wsDel}', '${spcDel}', 'article', 'Del Doc', 'del-doc', 'user', 'owner_authored', '${now}', '${now}'),
            ('doc_keep_1', '${wsKeep}', '${spcKeep}', 'article', 'Keep Doc', 'keep-doc', 'user', 'owner_authored', '${now}', '${now}');
      `);

      upsertSearchIndexAndFtsSync(sqlite, {
        entityKey: "doc:doc_del_1",
        workspaceId: wsDel,
        entityType: "document",
        entitySubtype: "article",
        entityId: "doc_del_1",
        scopeRootId: "doc_del_1",
        spaceId: spcDel,
        trustTier: "owner_authored",
        updatedAt: now,
        title: "Delete Me",
        body: "to be purged",
      });
      upsertSearchIndexAndFtsSync(sqlite, {
        entityKey: "doc:doc_keep_1",
        workspaceId: wsKeep,
        entityType: "document",
        entitySubtype: "article",
        entityId: "doc_keep_1",
        scopeRootId: "doc_keep_1",
        spaceId: spcKeep,
        trustTier: "owner_authored",
        updatedAt: now,
        title: "Keep Me",
        body: "still present",
      });

      const cols = sqlite
        .query<{ name: string }, []>(`PRAGMA table_info("search_fts_rowid_map")`)
        .all()
        .map((c) => c.name);
      expect(cols).toContain("workspace_id");

      const eqp = sqlite
        .query<{ detail: string }, [string]>(
          "EXPLAIN QUERY PLAN SELECT entity_key, fts_rowid FROM search_fts_rowid_map WHERE workspace_id = ?",
        )
        .all(wsDel);
      expect(eqp.some((row) => row.detail.includes("idx_search_fts_rowid_map_workspace"))).toBe(true);

      const executedSql: string[] = [];
      const origQuery = sqlite.query.bind(sqlite);
      sqlite.query = (sql: string) => {
        executedSql.push(sql);
        return origQuery(sql);
      };
      try {
        await kernel.workspaceAuth.deleteWorkspace(wsDel);
      } finally {
        sqlite.query = origQuery;
      }

      expect(
        executedSql.some((sql) => /DELETE\s+FROM\s+search_fts\s+WHERE\s+workspace_id/i.test(sql)),
      ).toBe(false);
      expect(
        executedSql.some((sql) => /search_fts_rowid_map\s+WHERE\s+workspace_id/i.test(sql)),
      ).toBe(true);

      expect(
        sqlite
          .query<{ cnt: number }, [string]>("SELECT COUNT(*) AS cnt FROM search_fts WHERE workspace_id = ?")
          .get(wsDel)?.cnt,
      ).toBe(0);
      expect(
        sqlite
          .query<{ cnt: number }, [string]>(
            "SELECT COUNT(*) AS cnt FROM search_fts_rowid_map WHERE entity_key = ?",
          )
          .get("doc:doc_del_1")?.cnt,
      ).toBe(0);
      expect(
        sqlite
          .query<{ cnt: number }, [string]>("SELECT COUNT(*) AS cnt FROM search_index WHERE workspace_id = ?")
          .get(wsDel)?.cnt,
      ).toBe(0);
      expect(
        sqlite
          .query<{ cnt: number }, [string]>("SELECT COUNT(*) AS cnt FROM search_fts WHERE workspace_id = ?")
          .get(wsKeep)?.cnt,
      ).toBe(1);
      expect(
        sqlite
          .query<{ cnt: number }, [string]>(
            "SELECT COUNT(*) AS cnt FROM search_fts_rowid_map WHERE entity_key = ?",
          )
          .get("doc:doc_keep_1")?.cnt,
      ).toBe(1);
      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
