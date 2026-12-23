import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { CORE_ENTITY_TYPES, type OpenEntityType } from "@inkade/core";
import {
  OUTBOX_ZONE_SCHEMA_SQL,
  REPLICA_ZONE_SCHEMA_SQL,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";
import {
  deleteDocumentFtsInTx,
  deleteEntityRowsInTx,
  LOCAL_VAULT_COMMIT_SEQ_META_KEY,
  LocalVaultCorruptEntityError,
  readExistingVersionInTx,
  readTagsFromData,
  refreshDocumentFtsInTx,
  runInLocalVaultTx,
  upsertLocalEntityRowInTx,
} from "./local-vault-sqlite-ops.ts";

const openDbs: Database[] = [];

function createTestExecutor(opts?: { readonly includeTransaction?: boolean }): {
  readonly db: Database;
  readonly exec: SqliteExecutor;
} {
  const db = new Database(":memory:");
  openDbs.push(db);
  db.exec(OUTBOX_ZONE_SCHEMA_SQL);
  db.exec(REPLICA_ZONE_SCHEMA_SQL);
  const base: SqliteExecutor = {
    exec(sql: string) {
      db.exec(sql);
      return Promise.resolve();
    },
    run(sql: string, params?: readonly unknown[]) {
      const info = db.prepare(sql).run(...((params ?? []) as Parameters<ReturnType<Database["prepare"]>["run"]>));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) });
    },
    get<T>(sql: string, params?: readonly unknown[]) {
      const row = db.prepare(sql).get(...((params ?? []) as Parameters<ReturnType<Database["prepare"]>["get"]>)) as T | null | undefined;
      return Promise.resolve(row ?? null);
    },
    all<T>(sql: string, params?: readonly unknown[]) {
      const rows = db.prepare(sql).all(...((params ?? []) as Parameters<ReturnType<Database["prepare"]>["all"]>)) as T[];
      return Promise.resolve(rows);
    },
  };
  if (opts?.includeTransaction === false) {
    return { db, exec: base };
  }
  const exec: SqliteExecutor = {
    ...base,
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T>) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = await fn(exec);
        db.exec("COMMIT");
        return res;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { db, exec };
}

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
});

describe("local-vault-sqlite-ops", () => {
  test("readTagsFromData skips non-arrays, non-strings, and empty tags while normalizing and deduplicating", () => {
    expect(readTagsFromData({})).toEqual([]);
    expect(readTagsFromData({ tags: "not-array" })).toEqual([]);
    expect(readTagsFromData({ tags: [123, null, "", "   ", "#", "#Alpha", "alpha", "  Beta  "] })).toEqual([
      "alpha",
      "beta",
    ]);
  });

  test("runInLocalVaultTx uses executor.transaction when present and falls back to BEGIN/COMMIT/ROLLBACK otherwise", async () => {
    let txCallbackUsed = false;
    const withTx = createTestExecutor({ includeTransaction: true });
    withTx.exec.transaction = async <T,>(fn: (tx: SqliteExecutor) => Promise<T>) => {
      txCallbackUsed = true;
      return fn(withTx.exec);
    };
    expect(await runInLocalVaultTx(withTx.exec, () => Promise.resolve("ok"))).toBe("ok");
    expect(txCallbackUsed).toBe(true);

    const noTx = createTestExecutor({ includeTransaction: false });
    const events: string[] = [];
    const origExec = noTx.exec.exec.bind(noTx.exec);
    noTx.exec.exec = async (sql: string) => {
      events.push(sql);
      await origExec(sql);
    };
    expect(await runInLocalVaultTx(noTx.exec, () => Promise.resolve(42))).toBe(42);
    expect(events).toEqual(["BEGIN IMMEDIATE", "COMMIT"]);

    events.length = 0;
    let txErr: unknown = null;
    try {
      await runInLocalVaultTx(noTx.exec, () => Promise.reject(new Error("tx fail")));
    } catch (err) {
      txErr = err;
    }
    expect(txErr).toBeInstanceOf(Error);
    expect((txErr as Error).message).toBe("tx fail");
    expect(events).toEqual(["BEGIN IMMEDIATE", "ROLLBACK"]);
  });

  test("upsertLocalEntityRowInTx increments commit seq from 0/positive and resets negative or invalid seq values", async () => {
    const { exec } = createTestExecutor();
    const put = (id: string, entityType: OpenEntityType, data: Record<string, unknown>) =>
      upsertLocalEntityRowInTx(exec, {
        entityType,
        entityId: id,
        spaceId: "spc_1",
        scopeRootType: entityType,
        scopeRootId: id,
        version: 1,
        updatedAt: "2026-12-23T00:00:00.000Z",
        data,
      });

    // Missing row starts at 1
    expect(await put("doc_seq_1", CORE_ENTITY_TYPES.byKey.Document, { title: "One" })).toBe(1);
    // Exact 0 advances to 1
    await exec.run("UPDATE local_outbox_meta SET value_text = '0' WHERE key = ?", [
      LOCAL_VAULT_COMMIT_SEQ_META_KEY,
    ]);
    expect(await put("doc_seq_2", CORE_ENTITY_TYPES.byKey.Document, { title: "Two" })).toBe(1);
    // Positive advances by 1
    expect(await put("doc_seq_3", CORE_ENTITY_TYPES.byKey.Document, { title: "Three" })).toBe(2);
    // Negative resets to 1
    await exec.run("UPDATE local_outbox_meta SET value_text = '-3' WHERE key = ?", [
      LOCAL_VAULT_COMMIT_SEQ_META_KEY,
    ]);
    expect(await put("doc_seq_4", CORE_ENTITY_TYPES.byKey.Document, { title: "Four" })).toBe(1);
    // Non-finite resets to 1
    await exec.run(
      `INSERT INTO local_replica_entities (
        entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
        sync_seq, version, updated_at, data_json, oversize
      ) VALUES ('document:doc_ver_7', 'document', 'doc_ver_7', 'spc_1', 'document', 'doc_ver_7', 1, 7, '2026-12-23T00:00:00.000Z', '{"title":"seven"}', 0)`,
    );
    expect(await readExistingVersionInTx(exec, CORE_ENTITY_TYPES.byKey.Document, "doc_ver_7")).toEqual({
      version: 7,
      data: { title: "seven" },
    });

    await exec.run("UPDATE local_outbox_meta SET value_text = 'not-a-number' WHERE key = ?", [
      LOCAL_VAULT_COMMIT_SEQ_META_KEY,
    ]);
    expect(await put("doc_seq_5", CORE_ENTITY_TYPES.byKey.Document, { title: "Five" })).toBe(1);
  });

  test("upsertLocalEntityRowInTx indexes properties for built-in and custom:* objects across all value types", async () => {
    const { exec } = createTestExecutor();
    await upsertLocalEntityRowInTx(exec, {
      entityType: "custom:book",
      entityId: "obj_book_1",
      spaceId: "spc_1",
      scopeRootType: "custom:book",
      scopeRootId: "obj_book_1",
      version: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      data: {
        title: "Book",
        tags: ["Reading"],
        data: {
          flagTrue: true,
          flagFalse: false,
          pages: 320.7,
          infNum: Number.POSITIVE_INFINITY,
          published: "2026-12-23",
          author: "Ada",
          empty: null,
          missing: undefined,
          meta: { nested: 1 },
          labels: ["a", null, "2026-01-02"],
        },
      },
    });
    const customRows = await exec.all<{
      readonly field_key: string;
      readonly value_index: number;
      readonly value_text: string | null;
      readonly value_num_int: number | null;
      readonly value_date: string | null;
      readonly value_bool: number | null;
    }>(
      "SELECT field_key, value_index, value_text, value_num_int, value_date, value_bool FROM local_replica_property_index WHERE entity_key = ? ORDER BY field_key, value_index",
      ["custom:book:obj_book_1"],
    );
    const byField = (field: string) => customRows.filter((r) => r.field_key === field);
    expect(byField("flagTrue")).toHaveLength(1);
    expect(byField("flagTrue")[0]).toMatchObject({ value_bool: 1, value_text: null, value_num_int: null });
    expect(byField("flagFalse")).toHaveLength(1);
    expect(byField("flagFalse")[0]).toMatchObject({ value_bool: 0, value_text: null });
    expect(byField("pages")).toHaveLength(1);
    expect(byField("pages")[0]).toMatchObject({ value_num_int: 320, value_text: "320.7", value_bool: null });
    expect(byField("infNum")).toHaveLength(1);
    expect(byField("infNum")[0]).toMatchObject({ value_num_int: null, value_text: "null" });
    expect(byField("published")).toHaveLength(1);
    expect(byField("published")[0]).toMatchObject({ value_text: "2026-12-23", value_date: "2026-12-23" });
    expect(byField("author")).toHaveLength(1);
    expect(byField("author")[0]).toMatchObject({ value_text: "Ada", value_date: null });
    expect(byField("empty")).toEqual([]);
    expect(byField("missing")).toEqual([]);
    expect(byField("meta")).toHaveLength(1);
    expect(byField("meta")[0]).toMatchObject({ value_text: '{"nested":1}', value_num_int: null });
    expect(byField("labels")).toHaveLength(2);

    // Non-custom entity with `data` but no `properties` must NOT index `data`.
    await upsertLocalEntityRowInTx(exec, {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: "doc_no_props",
      spaceId: "spc_1",
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: "doc_no_props",
      version: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      data: { title: "Doc", data: { shouldNotIndex: "secret" } },
    });
    expect(
      await exec.all("SELECT * FROM local_replica_property_index WHERE entity_key = ?", [
        "document:doc_no_props",
      ]),
    ).toEqual([]);

    // Custom entity with non-object `data` also skips indexing cleanly.
    await upsertLocalEntityRowInTx(exec, {
      entityType: "custom:note",
      entityId: "obj_bad_data",
      spaceId: "spc_1",
      scopeRootType: "custom:note",
      scopeRootId: "obj_bad_data",
      version: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      data: { title: "Bad", data: "raw" },
    });
    expect(
      await exec.all("SELECT * FROM local_replica_property_index WHERE entity_key = ?", [
        "custom:note:obj_bad_data",
      ]),
    ).toEqual([]);

    // Built-in entity with `properties` indexes cleanly.
    await upsertLocalEntityRowInTx(exec, {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: "doc_with_props",
      spaceId: "spc_1",
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: "doc_with_props",
      version: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      data: { title: "Doc", properties: { status: "open" }, tags: ["alpha"] },
    });
    expect(
      await exec.all("SELECT * FROM local_replica_property_index WHERE entity_key = ?", [
        "document:doc_with_props",
      ]),
    ).toHaveLength(1);
    expect(
      await exec.all("SELECT * FROM local_replica_tags WHERE source_entity_key = ?", [
        "document:doc_with_props",
      ]),
    ).toHaveLength(1);

    await deleteEntityRowsInTx(exec, CORE_ENTITY_TYPES.byKey.Document, "doc_with_props");
    expect(
      await exec.all("SELECT * FROM local_replica_property_index WHERE entity_key = ?", [
        "document:doc_with_props",
      ]),
    ).toEqual([]);
    expect(
      await exec.all("SELECT * FROM local_replica_tags WHERE source_entity_key = ?", [
        "document:doc_with_props",
      ]),
    ).toEqual([]);
    expect(
      await exec.get("SELECT * FROM local_replica_entities WHERE entity_key = ?", [
        "document:doc_with_props",
      ]),
    ).toBeNull();
  });

  test("refreshDocumentFtsInTx collects active outline text, excludes deleted/corrupt/blank nodes, and removes trashed or system_hidden docs", async () => {
    const { exec } = createTestExecutor();
    const insertRawNode = (id: string, json: string) =>
      exec.run(
        `INSERT INTO local_replica_entities (
          entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
          sync_seq, version, updated_at, data_json, oversize
        ) VALUES (?, 'outline_node', ?, 'spc_1', 'document', 'doc_out_1', 1, 1, '2026-12-23T00:00:00.000Z', ?, 0)`,
        [`outline_node:${id}`, id, json],
      );

    await insertRawNode(
      "nod_active",
      JSON.stringify({ contentMarkdown: "ActiveMarkdown", noteMarkdown: "ActiveNote", deletedAt: null }),
    );
    await insertRawNode(
      "nod_text_only",
      JSON.stringify({ contentText: "FallbackText", noteMarkdown: "   " }),
    );
    await insertRawNode(
      "nod_blank",
      JSON.stringify({ contentMarkdown: "   ", noteMarkdown: "" }),
    );
    await insertRawNode(
      "nod_deleted",
      JSON.stringify({ contentMarkdown: "DeletedToken", deletedAt: "2026-12-23T00:00:00.000Z" }),
    );
    await insertRawNode("nod_non_obj", JSON.stringify(["array-noise"]));
    await insertRawNode("nod_corrupt", "{bad-json");

    await refreshDocumentFtsInTx(
      exec,
      "doc_out_1",
      { kind: "outline", title: "OutlineTitle", contentMarkdown: "BaseBody", tags: ["t1"] },
      "spc_1",
      "2026-12-23T00:00:00.000Z",
    );
    const ftsRow = await exec.get<{ readonly body: string }>(
      "SELECT body FROM local_replica_fts WHERE doc_id = ?",
      ["doc_out_1"],
    );
    expect(ftsRow?.body).toContain("basebody");
    expect(ftsRow?.body).toContain("activemarkdown");
    expect(ftsRow?.body).toContain("activenote");
    expect(ftsRow?.body).toContain("fallbacktext");
    expect(ftsRow?.body).not.toContain("deletedtoken");
    expect(ftsRow?.body).not.toContain("\n\n");
    expect(ftsRow?.body.trim()).toBe(ftsRow?.body);

    // Non-outline doc must NOT include outline node text even if scope_root_id matches.
    await refreshDocumentFtsInTx(
      exec,
      "doc_out_1",
      { kind: "article", title: "ArticleTitle", contentText: "OnlyArticle" },
      "spc_1",
      "2026-12-23T00:00:00.000Z",
    );
    const articleFts = await exec.get<{ readonly body: string }>(
      "SELECT body FROM local_replica_fts WHERE doc_id = ?",
      ["doc_out_1"],
    );
    expect(articleFts?.body).toContain("onlyarticle");
    expect(articleFts?.body).not.toContain("activemarkdown");

    // system_hidden removes FTS row.
    await refreshDocumentFtsInTx(
      exec,
      "doc_out_1",
      { kind: "article", title: "Hidden", visibility: "system_hidden" },
      "spc_1",
      "2026-12-23T00:00:00.000Z",
    );
    expect(
      await exec.get("SELECT * FROM local_replica_fts WHERE doc_id = ?", ["doc_out_1"]),
    ).toBeNull();

    // Restore then remove via trashedAt.
    await refreshDocumentFtsInTx(
      exec,
      "doc_out_1",
      { kind: "article", title: "Visible", visibility: "user" },
      "spc_1",
      "2026-12-23T00:00:00.000Z",
    );
    expect(
      await exec.get("SELECT * FROM local_replica_fts WHERE doc_id = ?", ["doc_out_1"]),
    ).not.toBeNull();
    await refreshDocumentFtsInTx(
      exec,
      "doc_out_1",
      { kind: "article", title: "Trashed", trashedAt: "2026-12-23T00:00:00.000Z", visibility: "user" },
      "spc_1",
      "2026-12-23T00:00:00.000Z",
    );
    expect(
      await exec.get("SELECT * FROM local_replica_fts WHERE doc_id = ?", ["doc_out_1"]),
    ).toBeNull();
    // Deleting absent doc FTS row is a safe no-op.
    await deleteDocumentFtsInTx(exec, "doc_absent");
  });

  test("readExistingVersionInTx returns null for missing, 0 for null version, numeric version, and throws typed corrupt errors", async () => {
    const { exec } = createTestExecutor();
    expect(await readExistingVersionInTx(exec, CORE_ENTITY_TYPES.byKey.Document, "doc_missing")).toBeNull();

    await exec.run(
      `INSERT INTO local_replica_entities (
        entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
        sync_seq, version, updated_at, data_json, oversize
      ) VALUES ('document:doc_ver_7', 'document', 'doc_ver_7', 'spc_1', 'document', 'doc_ver_7', 1, 7, '2026-12-23T00:00:00.000Z', '{"title":"seven"}', 0)`,
    );
    expect(await readExistingVersionInTx(exec, CORE_ENTITY_TYPES.byKey.Document, "doc_ver_7")).toEqual({
      version: 7,
      data: { title: "seven" },
    });

    await exec.run(
      `INSERT INTO local_replica_entities (
        entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
        sync_seq, version, updated_at, data_json, oversize
      ) VALUES ('document:doc_null_ver', 'document', 'doc_null_ver', 'spc_1', 'document', 'doc_null_ver', 1, NULL, '2026-12-23T00:00:00.000Z', '{"title":"ok"}', 0)`,
    );
    expect(await readExistingVersionInTx(exec, CORE_ENTITY_TYPES.byKey.Document, "doc_null_ver")).toEqual({
      version: 0,
      data: { title: "ok" },
    });

    await exec.run(
      `INSERT INTO local_replica_entities (
        entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
        sync_seq, version, updated_at, data_json, oversize
      ) VALUES ('document:doc_bad_json', 'document', 'doc_bad_json', 'spc_1', 'document', 'doc_bad_json', 1, 2, '2026-12-23T00:00:00.000Z', '{bad', 0)`,
    );
    let corruptErr: unknown = null;
    try {
      await readExistingVersionInTx(exec, CORE_ENTITY_TYPES.byKey.Document, "doc_bad_json");
    } catch (err) {
      corruptErr = err;
    }
    expect(corruptErr).toBeInstanceOf(LocalVaultCorruptEntityError);
  });
});
