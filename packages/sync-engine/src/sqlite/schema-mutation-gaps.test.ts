import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { FTS_TOKENIZER_VERSION } from "@inkade/core/worker-safe";
import type { SqliteExecutor } from "../types/index.ts";
import {
  applySqlitePragmas,
  ensureReplicaFtsTokenizerVersion,
  initializeSqliteSyncSchema,
  OUTBOX_ZONE_SCHEMA_SQL,
  readSqlitePragmaSnapshot,
  REPLICA_ZONE_SCHEMA_SQL,
  runIncrementalVacuum,
} from "./schema.ts";

function createExecutor(db: Database): SqliteExecutor & {
  readonly transaction: NonNullable<SqliteExecutor["transaction"]>;
} {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      const res = stmt.run(...args);
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.get(...args) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.all(...args);
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

describe("sqlite schema FTS tokenizer upgrade mutation gaps", () => {
  test("handles exact 64KiB outline text, empty outline nodes, documentId-only node refs, malformed node JSON, and null visibility", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await initializeSqliteSyncSchema(executor);

      const exact64kBody = "a".repeat(65_535) + "Z";

      await executor.run(
        `INSERT INTO local_replica_entities (
           entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
           sync_seq, version, updated_at, title, kind, visibility, trashed_at, data_json
         ) VALUES
           ('document:doc_exact64k', 'document', 'doc_exact64k', 'spc_1', 'document', 'doc_exact64k', 1, 1, '2026-12-01T00:00:00.000Z', 'Exact64k', 'outline', NULL, NULL, ?),
           ('document:doc_empty_ol', 'document', 'doc_empty_ol', 'spc_1', 'document', 'doc_empty_ol', 2, 1, '2026-12-01T00:00:00.000Z', 'EmptyOutline', 'outline', NULL, NULL, ?),
           ('document:doc_data_ref', 'document', 'doc_data_ref', 'spc_1', 'document', 'doc_data_ref', 3, 1, '2026-12-01T00:00:00.000Z', 'DataRefOutline', 'outline', NULL, NULL, ?),
           ('outline_node:nod_64k', 'outline_node', 'nod_64k', 'spc_1', 'document', 'doc_exact64k', 4, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:nod_data_only', 'outline_node', 'nod_data_only', 'spc_1', 'space', 'spc_1', 5, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:nod_bad_json', 'outline_node', 'nod_bad_json', 'spc_1', 'document', 'doc_data_ref', 6, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, '{not-json')`,
        [
          JSON.stringify({ id: "doc_exact64k", kind: "outline", title: "Exact64k" }),
          JSON.stringify({ id: "doc_empty_ol", kind: "outline", title: "EmptyOutline" }),
          JSON.stringify({ id: "doc_data_ref", kind: "outline", title: "DataRefOutline" }),
          JSON.stringify({ id: "nod_64k", documentId: "doc_exact64k", contentText: exact64kBody, orderKey: "a0" }),
          JSON.stringify({ id: "nod_data_only", documentId: "doc_data_ref", contentText: "FallbackDocRefToken", orderKey: "a0" }),
        ],
      );

      await executor.run("DELETE FROM local_replica_meta WHERE key = 'fts_tokenizer_version'");
      const rebuilt = await ensureReplicaFtsTokenizerVersion(executor);
      expect(rebuilt).toBe(3);

      const exactRow = await executor.get<{ readonly body: string }>(
        "SELECT body FROM local_replica_fts WHERE doc_id = 'doc_exact64k'",
      );
      expect(exactRow?.body.length).toBe(65_536);
      expect(exactRow?.body.endsWith("z") || exactRow?.body.endsWith("Z")).toBe(true);

      const emptyRow = await executor.get<{ readonly body: string }>(
        "SELECT body FROM local_replica_fts WHERE doc_id = 'doc_empty_ol'",
      );
      expect(emptyRow?.body).toBe("");

      const dataRefHit = await executor.get<{ readonly doc_id: string }>(
        "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'fallbackdocreftoken'",
      );
      expect(dataRefHit).toEqual({ doc_id: "doc_data_ref" });
    } finally {
      db.close();
    }
  });

  test("covers UTF-8 byte boundary truncation across 1-byte, 2-byte, surrogate pairs, and lone high surrogates", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await initializeSqliteSyncSchema(executor);

      const max1Byte = `a${"\x7f".repeat(65_534)}z`;
      const max2Byte = `a${"\u07ff".repeat(32_767)}b`;
      const minSurrogate = `a${"\uD800\uDC00".repeat(16_383)}bbb`;
      const maxSurrogate = `a${"\uDBFF\uDFFF".repeat(16_383)}bbb`;
      const loneHighAtEdge = `${"\uD800\uD800".repeat(10_922)}endmark`;

      await executor.run(
        `INSERT INTO local_replica_entities (
           entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
           sync_seq, version, updated_at, title, kind, visibility, trashed_at, data_json
         ) VALUES
           ('document:doc_u1', 'document', 'doc_u1', 'spc_1', 'document', 'doc_u1', 1, 1, '2026-12-01T00:00:00.000Z', 'U1', 'outline', 'user', NULL, ?),
           ('document:doc_u2', 'document', 'doc_u2', 'spc_1', 'document', 'doc_u2', 2, 1, '2026-12-01T00:00:00.000Z', 'U2', 'outline', 'user', NULL, ?),
           ('document:doc_smin', 'document', 'doc_smin', 'spc_1', 'document', 'doc_smin', 3, 1, '2026-12-01T00:00:00.000Z', 'SMin', 'outline', 'user', NULL, ?),
           ('document:doc_smax', 'document', 'doc_smax', 'spc_1', 'document', 'doc_smax', 4, 1, '2026-12-01T00:00:00.000Z', 'SMax', 'outline', 'user', NULL, ?),
           ('document:doc_lone', 'document', 'doc_lone', 'spc_1', 'document', 'doc_lone', 5, 1, '2026-12-01T00:00:00.000Z', 'Lone', 'outline', 'user', NULL, ?),
           ('outline_node:n_u1', 'outline_node', 'n_u1', 'spc_1', 'document', 'doc_u1', 6, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:n_u2', 'outline_node', 'n_u2', 'spc_1', 'document', 'doc_u2', 7, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:n_smin', 'outline_node', 'n_smin', 'spc_1', 'document', 'doc_smin', 8, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:n_smax', 'outline_node', 'n_smax', 'spc_1', 'document', 'doc_smax', 9, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:n_lone', 'outline_node', 'n_lone', 'spc_1', 'document', 'doc_lone', 10, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?)`,
        [
          JSON.stringify({ id: "doc_u1", kind: "outline" }),
          JSON.stringify({ id: "doc_u2", kind: "outline" }),
          JSON.stringify({ id: "doc_smin", kind: "outline" }),
          JSON.stringify({ id: "doc_smax", kind: "outline" }),
          JSON.stringify({ id: "doc_lone", kind: "outline" }),
          JSON.stringify({ id: "n_u1", documentId: "doc_u1", contentText: max1Byte, orderKey: "a0" }),
          JSON.stringify({ id: "n_u2", documentId: "doc_u2", contentText: max2Byte, orderKey: "a0" }),
          JSON.stringify({ id: "n_smin", documentId: "doc_smin", contentText: minSurrogate, orderKey: "a0" }),
          JSON.stringify({ id: "n_smax", documentId: "doc_smax", contentText: maxSurrogate, orderKey: "a0" }),
          JSON.stringify({ id: "n_lone", documentId: "doc_lone", contentText: loneHighAtEdge, orderKey: "a0" }),
        ],
      );

      await executor.run("DELETE FROM local_replica_meta WHERE key = 'fts_tokenizer_version'");
      await ensureReplicaFtsTokenizerVersion(executor);

      const getBody = async (id: string) =>
        (await executor.get<{ readonly body: string }>("SELECT body FROM local_replica_fts WHERE doc_id = ?", [id]))?.body ?? "";

      expect((await getBody("doc_u1")).endsWith("z")).toBe(true);
      expect((await getBody("doc_u2")).endsWith("b")).toBe(true);
      expect((await getBody("doc_smin")).includes("bbb")).toBe(true);
      expect((await getBody("doc_smax")).includes("bbb")).toBe(true);
      const loneBody = await getBody("doc_lone");
      expect(loneBody).toContain("endm");
      expect(loneBody).not.toContain("endmark");
    } finally {
      db.close();
    }
  });

  test("covers visibility guards, empty string dates, malformed doc JSON, tie ordering, body/tag fallbacks, and exact tokenizer version", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await initializeSqliteSyncSchema(executor);

      await executor.run(
        `INSERT INTO local_replica_entities (
           entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
           sync_seq, version, updated_at, title, kind, visibility, trashed_at, data_json
         ) VALUES
           ('document:doc_json_hidden', 'document', 'doc_json_hidden', 'spc_1', 'document', 'doc_json_hidden', 1, 1, '2026-12-01T00:00:00.000Z', 'JsonHidden', 'article', 'user', NULL, ?),
           ('document:doc_col_hidden', 'document', 'doc_col_hidden', 'spc_1', 'document', 'doc_col_hidden', 2, 1, '2026-12-01T00:00:00.000Z', 'ColHidden', 'article', 'system_hidden', NULL, ?),
           ('document:doc_empty_trash', 'document', 'doc_empty_trash', 'spc_1', 'document', 'doc_empty_trash', 3, 1, '2026-12-01T00:00:00.000Z', 'EmptyTrash', 'article', 'user', NULL, ?),
           ('document:doc_malformed_ol', 'document', 'doc_malformed_ol', 'spc_1', 'document', 'doc_malformed_ol', 4, 1, '2026-12-01T00:00:00.000Z', 'MalformedOl', 'outline', 'user', NULL, '{bad-json'),
           ('document:doc_null_json', 'document', 'doc_null_json', 'spc_1', 'document', 'doc_null_json', 5, 1, '2026-12-01T00:00:00.000Z', 'NullJson', 'article', 'user', NULL, 'null'),
           ('document:doc_empty_text', 'document', 'doc_empty_text', 'spc_1', 'document', 'doc_empty_text', 6, 1, '2026-12-01T00:00:00.000Z', 'EmptyText', 'article', 'user', NULL, ?),
           ('document:doc_md_fallback', 'document', 'doc_md_fallback', 'spc_1', 'document', 'doc_md_fallback', 7, 1, '2026-12-01T00:00:00.000Z', 'MdFallback', 'article', 'user', NULL, ?),
           ('document:doc_tie_ol', 'document', 'doc_tie_ol', 'spc_1', 'document', 'doc_tie_ol', 8, 1, '2026-12-01T00:00:00.000Z', 'TieOl', 'outline', 'user', NULL, ?),
           ('outline_node:nod_mal_ol', 'outline_node', 'nod_mal_ol', 'spc_1', 'document', 'doc_malformed_ol', 9, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:nod_empty_sr', 'outline_node', 'nod_empty_sr', 'spc_1', 'document', '', 10, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:nod_tie_z', 'outline_node', 'nod_tie_z', 'spc_1', 'document', 'doc_tie_ol', 11, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:nod_tie_a', 'outline_node', 'nod_tie_a', 'spc_1', 'document', 'doc_tie_ol', 12, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:nod_md_fb', 'outline_node', 'nod_md_fb', 'spc_1', 'document', 'doc_tie_ol', 13, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?),
           ('outline_node:nod_scope_only', 'outline_node', 'nod_scope_only', 'spc_1', 'document', 'doc_tie_ol', 14, 1, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL, NULL, ?)`,
        [
          JSON.stringify({ id: "doc_json_hidden", visibility: "system_hidden", trashedAt: null, contentText: "SECRET_JSON" }),
          JSON.stringify({ id: "doc_col_hidden", visibility: "user", trashedAt: null, contentText: "SECRET_COL" }),
          JSON.stringify({ id: "doc_empty_trash", visibility: "user", trashedAt: "", contentText: "AliveEmptyTrash", tags: ["validtag", 123, null] }),
          JSON.stringify({ id: "doc_empty_text", visibility: "user", contentText: "", contentMarkdown: "ShouldNotAppear" }),
          JSON.stringify({ id: "doc_md_fallback", visibility: "user", contentMarkdown: "MdFallbackBody" }),
          JSON.stringify({ id: "doc_tie_ol", kind: "outline", visibility: "user" }),
          JSON.stringify({ id: "nod_mal_ol", contentText: "MalformedDocNodeToken", orderKey: "a0", deletedAt: "" }),
          JSON.stringify({ id: "nod_empty_sr", documentId: "doc_malformed_ol", contentText: "EmptyScopeRootFallback", orderKey: "a1", deletedAt: null }),
          JSON.stringify({ id: "nod_tie_z", documentId: "doc_tie_ol", contentText: "ZzzSecond", orderKey: "a0", deletedAt: null }),
          JSON.stringify({ id: "nod_tie_a", documentId: "doc_tie_ol", contentText: "AaaFirst", orderKey: "a0", deletedAt: null }),
          JSON.stringify({ id: "nod_md_fb", documentId: "doc_tie_ol", contentText: "", contentMarkdown: "NodeMdFallback", orderKey: "a1", deletedAt: null }),
          JSON.stringify({ id: "nod_scope_only", contentText: "ScopeOnlyNode", orderKey: "a2", deletedAt: null }),
        ],
      );

      await executor.run("DELETE FROM local_replica_meta WHERE key = 'fts_tokenizer_version'");
      const rebuilt = await ensureReplicaFtsTokenizerVersion(executor);
      expect(rebuilt).toBe(6);

      expect(await executor.get("SELECT doc_id FROM local_replica_fts WHERE doc_id = 'doc_json_hidden'")).toBeNull();
      expect(await executor.get("SELECT doc_id FROM local_replica_fts WHERE doc_id = 'doc_col_hidden'")).toBeNull();

      const emptyTrashRow = await executor.get<{ readonly tags: string; readonly body: string }>(
        "SELECT tags, body FROM local_replica_fts WHERE doc_id = 'doc_empty_trash'",
      );
      expect(emptyTrashRow?.tags).toContain("validtag");
      expect(emptyTrashRow?.tags).not.toContain("123");
      expect(emptyTrashRow?.body).toContain("aliveemptytrash");

      const malOl = await executor.get<{ readonly body: string }>(
        "SELECT body FROM local_replica_fts WHERE doc_id = 'doc_malformed_ol'",
      );
      expect(malOl?.body).toContain("malformeddocnodetoken");
      expect(malOl?.body).toContain("emptyscoperootfallback");

      const emptyText = await executor.get<{ readonly body: string }>(
        "SELECT body FROM local_replica_fts WHERE doc_id = 'doc_empty_text'",
      );
      expect(emptyText?.body).toBe("");

      const mdFb = await executor.get<{ readonly body: string }>(
        "SELECT body FROM local_replica_fts WHERE doc_id = 'doc_md_fallback'",
      );
      expect(mdFb?.body).toContain("mdfallbackbody");

      const tieOl = await executor.get<{ readonly body: string }>(
        "SELECT body FROM local_replica_fts WHERE doc_id = 'doc_tie_ol'",
      );
      expect(tieOl?.body.indexOf("aaafirst")).toBeGreaterThanOrEqual(0);
      expect(tieOl?.body.indexOf("aaafirst")).toBeLessThan(tieOl?.body.indexOf("zzzsecond") ?? -1);
      expect(tieOl?.body).toContain("nodemdfallback");
      expect(tieOl?.body).toContain("scopeonlynode");

      // Exact version === FTS_TOKENIZER_VERSION must NOT rebuild
      await executor.run(
        "INSERT OR REPLACE INTO local_replica_meta (key, meta_json) VALUES ('fts_tokenizer_version', ?)",
        [JSON.stringify({ version: FTS_TOKENIZER_VERSION })],
      );
      expect(await ensureReplicaFtsTokenizerVersion(executor)).toBe(0);
    } finally {
      db.close();
    }
  });

  test("backfills local_replica_fts_rowid_map when local_replica_fts already has rows", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await executor.exec(OUTBOX_ZONE_SCHEMA_SQL);
      await executor.exec(REPLICA_ZONE_SCHEMA_SQL);
      await executor.run(
        "INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body) VALUES ('doc_bf', 'spc_1', '2026-12-01T00:00:00.000Z', 'title', '', 'body')",
      );
      await executor.run(
        "INSERT OR REPLACE INTO local_replica_meta (key, meta_json) VALUES ('fts_tokenizer_version', ?)",
        [JSON.stringify({ version: FTS_TOKENIZER_VERSION })],
      );
      await initializeSqliteSyncSchema(executor);
      const mapRow = await executor.get<{ readonly doc_id: string }>(
        "SELECT doc_id FROM local_replica_fts_rowid_map WHERE doc_id = 'doc_bf'",
      );
      expect(mapRow).toEqual({ doc_id: "doc_bf" });
    } finally {
      db.close();
    }
  });

  test("covers applySqlitePragmas vacuum flags, readPragmaNumber/String guards, and runIncrementalVacuum modes", async () => {
    const executedSql: string[] = [];
    let autoVacuumReturn = 0;
    const mockExecutor: SqliteExecutor = {
      exec(sql) {
        executedSql.push(sql.trim());
      },
      run() {
        return { changes: 0, lastInsertRowid: 0 };
      },
      get<T = Record<string, unknown>>(sql: string) {
        if (sql.includes("foreign_keys")) return { foreign_keys: Number.NaN } as T;
        if (sql.includes("auto_vacuum")) return { auto_vacuum: autoVacuumReturn } as T;
        if (sql.includes("journal_mode")) return { journal_mode: 123 } as T;
        return null;
      },
      all() {
        return [];
      },
    };

    const snapNaN = await readSqlitePragmaSnapshot(mockExecutor);
    expect(snapNaN.foreignKeys).toBe(0);
    expect(snapNaN.journalMode).toBe("");

    executedSql.length = 0;
    autoVacuumReturn = 0;
    await applySqlitePragmas(mockExecutor, { ensureIncrementalVacuumViaVacuum: false });
    expect(executedSql.some((s) => s === "VACUUM;")).toBe(false);

    executedSql.length = 0;
    autoVacuumReturn = 2;
    await applySqlitePragmas(mockExecutor, { ensureIncrementalVacuumViaVacuum: true });
    expect(executedSql.some((s) => s === "VACUUM;")).toBe(false);

    executedSql.length = 0;
    autoVacuumReturn = 0;
    await applySqlitePragmas(mockExecutor, { ensureIncrementalVacuumViaVacuum: true });
    expect(executedSql.some((s) => s === "VACUUM;")).toBe(true);

    executedSql.length = 0;
    await runIncrementalVacuum(mockExecutor, 0);
    expect(executedSql).toEqual(["PRAGMA incremental_vacuum;"]);

    executedSql.length = 0;
    await runIncrementalVacuum(mockExecutor, 50);
    expect(executedSql).toEqual(["PRAGMA incremental_vacuum(50);"]);
  });
});
