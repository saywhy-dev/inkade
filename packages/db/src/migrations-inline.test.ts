import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { asSpaceId, asWorkspaceId } from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteHotBackup,
  resolveSqliteMigrationsFolder,
  restoreSqliteFromBackupSafe,
  sqliteSchema,
} from "./client.ts";
import {
  applyInlineSqliteMigrations,
  hasPendingInlineMigrations,
  INLINE_MIGRATION_JOURNAL,
  INLINE_MIGRATIONS,
} from "./migrations-inline.ts";
import {
  createSqliteEntityRootRepo,
} from "./repositories/sqlite/entity-root.repo.ts";
import { SqliteTransactionRunner } from "./repositories/sqlite/transaction.ts";

function getUserTables(sqlite: Database): string[] {
  return sqlite
    .query<{ name: string }, []>(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND name NOT LIKE 'search_fts_%'
         AND name != '__drizzle_migrations'
       ORDER BY name ASC`,
    )
    .all()
    .map((r) => r.name);
}

const V2_POLYMORPHIC_TABLES = [
  "entity_tags",
  "entity_links",
  "entity_comments",
  "entity_attachments",
  "entity_property_index",
  "entity_chunks",
  "ade_thread_bindings",
  "thread_wake_events",
  "search_index",
] as const;

const V2_EXPECTED_BASE_TABLES = [
  "accounts",
  "ade_thread_bindings",
  "agent_briefing_jobs",
  "agent_briefing_runs",
  "ai_settings",
  "api_tokens",
  "attachments",
  "audit_logs",
  "bridge_sessions",
  "calendar_events_cache",
  "calendar_subscriptions",
  "chunk_embeddings",
  "context_packs",
  "document_artifacts",
  "document_assets",
  "document_revisions",
  "document_seed_identities",
  "document_templates",
  "document_triage",
  "document_yjs_states",
  "documents",
  "entity_attachments",
  "entity_chunks",
  "entity_comments",
  "entity_links",
  "entity_property_index",
  "entity_property_schemas",
  "entity_roots",
  "entity_tags",
  "focus_sessions",
  "idempotency_keys",
  "ingest_webhooks",
  "mutation_batches",
  "outline_nodes",
  "project_milestones",
  "project_scope_rules",
  "projects",
  "public_sites",
  "rss_feeds",
  "saved_views",
  "search_index",
  "sessions",
  "share_links",
  "spaces",
  "sync_applied_mutations",
  "sync_changelog",
  "sync_client_id_aliases",
  "sync_entity_checksums",
  "sync_workspace_state",
  "task_assignments",
  "task_reminders",
  "task_sequence_counters",
  "tasks",
  "thread_wake_events",
  "user_preferences",
  "users",
  "verifications",
  "workflow_states",
  "workspace_invitations",
  "workspace_members",
  "workspace_tags",
  "workspaces",
] as const;

const V2_NEW_TABLES = [
  "entity_roots",
  "workflow_states",
  "task_sequence_counters",
  "projects",
  "project_milestones",
  "tasks",
  "task_reminders",
  "focus_sessions",
  "task_assignments",
  "entity_tags",
  "entity_links",
  "entity_comments",
  "entity_attachments",
  "entity_property_schemas",
  "entity_property_index",
  "entity_chunks",
  "search_index",
] as const;

interface TableColMeta {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
}

function insertProbeRow(
  sqlite: Database,
  table: string,
  overrides: Readonly<Record<string, string | number | null>>,
): void {
  const cols = sqlite.query<TableColMeta, []>(`PRAGMA table_info("${table}");`).all();
  const names: string[] = [];
  const vals: Array<string | number | null> = [];
  for (const col of cols) {
    if (col.name in overrides) {
      names.push(`"${col.name}"`);
      vals.push(overrides[col.name] ?? null);
    } else if (col.notnull === 1 && col.dflt_value === null) {
      names.push(`"${col.name}"`);
      if (/int|real|num/i.test(col.type)) vals.push(1);
      else if (col.name.includes("date")) vals.push("2026-01-01");
      else vals.push(`probe_${table}_${col.name}`);
    }
  }
  sqlite
    .query(`INSERT INTO "${table}" (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
    .run(...vals);
}

describe("Compile-Time Inline Drizzle Migrations, V2 Triggers, & Cascade Integrity", () => {
  test("INLINE_MIGRATIONS stays 100% byte-for-byte identical to packages/db/drizzle/*.sql and _journal.json", async () => {
    const drizzleDir = resolveSqliteMigrationsFolder();
    const diskJournalRaw = await readFile(join(drizzleDir, "meta/_journal.json"), "utf8");
    const diskJournal = JSON.parse(diskJournalRaw) as {
      version: string;
      dialect: string;
      entries: Array<{
        idx: number;
        version: string;
        when: number;
        tag: string;
        breakpoints: boolean;
      }>;
    };

    expect(INLINE_MIGRATION_JOURNAL).toEqual(diskJournal);
    expect(INLINE_MIGRATIONS).toHaveLength(2);
    expect(INLINE_MIGRATIONS.map((m) => m.tag)).toEqual(["0000_enterprise_kernel", "0001_fts5"]);

    for (const [idx, entry] of diskJournal.entries.entries()) {
      const inline = INLINE_MIGRATIONS[idx]!;
      const diskSql = await readFile(join(drizzleDir, `${entry.tag}.sql`), "utf8");
      const expectedHash = createHash("sha256").update(diskSql).digest("hex");

      expect(inline.tag).toBe(entry.tag);
      expect(inline.idx).toBe(entry.idx);
      expect(inline.when).toBe(entry.when);
      expect(inline.sql).toBe(diskSql);
      expect(inline.hash).toBe(expectedHash);
    }
  });

  test("single baseline creates all 62 base tables + search_fts identically to Drizzle migrate() with zero legacy tables", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-inline-v2-"));
    try {
      const inlineDbPath = join(dir, "inline.db");
      const drizzleDbPath = join(dir, "drizzle.db");

      const inlineBundle = createSqliteDatabase(inlineDbPath, { useInlineMigrations: true });
      const drizzleBundle = createSqliteDatabase(drizzleDbPath, {
        migrationsFolder: resolveSqliteMigrationsFolder(),
      });

      const busyTimeout = inlineBundle.sqlite
        .query<{ timeout: number }, []>("PRAGMA busy_timeout")
        .get();
      expect(busyTimeout?.timeout).toBe(5000);

      const inlineTables = getUserTables(inlineBundle.sqlite);
      const drizzleTables = getUserTables(drizzleBundle.sqlite);
      expect(inlineTables).toEqual(drizzleTables);
      expect(inlineTables).toContain("search_fts");
      expect(inlineTables).toContain("sync_workspace_state");
      expect(inlineTables.filter((t) => t !== "search_fts")).toHaveLength(62);

      expect(inlineTables.filter((t) => t !== "search_fts")).toEqual([...V2_EXPECTED_BASE_TABLES]);
      for (const added of V2_NEW_TABLES) {
        expect(inlineTables).toContain(added);
      }

      const inlineMigs = inlineBundle.sqlite
        .query<{ hash: string; created_at: number }, []>(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
        )
        .all();
      const drizzleMigs = drizzleBundle.sqlite
        .query<{ hash: string; created_at: number }, []>(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
        )
        .all();
      expect(inlineMigs).toEqual(drizzleMigs);
      expect(inlineMigs).toHaveLength(2);

      expect(hasPendingInlineMigrations(drizzleBundle.sqlite)).toBe(false);
      expect(applyInlineSqliteMigrations(drizzleBundle.sqlite)).toEqual({
        appliedTags: [],
        totalTags: 2,
      });

      migrate(inlineBundle.db, { migrationsFolder: resolveSqliteMigrationsFolder() });
      const afterDrizzleMigs = inlineBundle.sqlite
        .query<{ hash: string; created_at: number }, []>(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
        )
        .all();
      expect(afterDrizzleMigs).toEqual(inlineMigs);

      // Verify V2 FTS5 schema with scope_root_id & entity_subtype
      inlineBundle.sqlite.exec(
        `INSERT INTO search_fts (entity_key, workspace_id, entity_type, entity_id, scope_root_id, space_id, entity_subtype, title, body, tokens)
         VALUES ('doc:doc_1', 'ws_1', 'document', 'doc_1', 'doc_1', 'spc_1', 'article', 'Sidecar Runtime', 'Offline sync engine works', 'sidecar runtime')`,
      );
      const hits = inlineBundle.sqlite
        .query<{ entity_id: string }, [string]>(
          "SELECT entity_id FROM search_fts WHERE search_fts MATCH ?",
        )
        .all("Sidecar");
      expect(hits).toEqual([{ entity_id: "doc_1" }]);

      inlineBundle.sqlite.close();
      drizzleBundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("entity_roots composite FKs cascade-delete all 9 polymorphic tables and EntityRootRepo works cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-roots-cascade-"));
    try {
      const dbPath = join(dir, "cascade.db");
      const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      const sqlite = bundle.sqlite;
      const now = "2026-12-11T00:00:00.000Z";

      insertProbeRow(sqlite, "workspaces", {
        id: "ws_probe",
        slug: "ws-probe",
        name: "Probe WS",
        owner_user_id: "usr_probe",
        created_at: now,
        updated_at: now,
      });
      insertProbeRow(sqlite, "spaces", {
        id: "spc_probe",
        workspace_id: "ws_probe",
        slug: "spc-probe",
        name: "Probe Space",
        sort_order: 0,
        created_at: now,
        updated_at: now,
      });
      insertProbeRow(sqlite, "attachments", {
        id: "att_probe",
        workspace_id: "ws_probe",
        mime_type: "text/plain",
        byte_size: 12,
        sha256: "a".repeat(64),
        storage_key: "probe/key",
        filename: "probe.txt",
        created_at: now,
      });
      insertProbeRow(sqlite, "documents", {
        id: "doc_probe",
        workspace_id: "ws_probe",
        space_id: "spc_probe",
        kind: "article",
        title: "Probe Doc",
        slug: "probe-doc",
        created_at: now,
        updated_at: now,
      });

      const rootRepo = createSqliteEntityRootRepo({
        sqlite,
        db: bundle.db,
        tx: new SqliteTransactionRunner(sqlite),
      });
      await rootRepo.register({
        entityType: "document",
        entityId: "doc_probe",
        workspaceId: asWorkspaceId("ws_probe"),
        spaceId: asSpaceId("spc_probe"),
        trashedAt: null,
      });
      await rootRepo.markTrashed(asWorkspaceId("ws_probe"), "document", "doc_probe", now);
      const loadedRoot = await rootRepo.get(asWorkspaceId("ws_probe"), "document", "doc_probe");
      expect(loadedRoot?.trashedAt).toBe(now);

      for (const table of V2_POLYMORPHIC_TABLES) {
        insertProbeRow(sqlite, table, {
          id: `probe_${table}`,
          entity_key: "doc:doc_probe",
          workspace_id: "ws_probe",
          space_id: "spc_probe",
          src_space_id: "spc_probe",
          dst_space_id: "spc_probe",
          src_type: "document",
          src_id: "doc_probe",
          dst_type: "document",
          dst_id: "doc_probe",
          target_type: "document",
          target_id: "doc_probe",
          entity_type: "document",
          entity_id: "doc_probe",
          attachment_id: "att_probe",
          created_at: now,
          updated_at: now,
        });
        const beforeCount = sqlite.query<{ cnt: number }, []>(`SELECT COUNT(*) AS cnt FROM "${table}"`).get();
        expect(beforeCount?.cnt).toBe(1);
      }

      await rootRepo.delete(asWorkspaceId("ws_probe"), "document", "doc_probe");

      const fkErrors = sqlite.query<Record<string, unknown>, []>("PRAGMA foreign_key_check;").all();
      expect(fkErrors).toHaveLength(0);

      for (const table of V2_POLYMORPHIC_TABLES) {
        const afterCount = sqlite.query<{ cnt: number }, []>(`SELECT COUNT(*) AS cnt FROM "${table}"`).get();
        expect(afterCount?.cnt).toBe(0);
      }
      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DB triggers enforce GUIDANCE_UNATTESTED on spaces/projects and invalidate owner attestation on edits or trust drop", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-triggers-"));
    try {
      const bundle = createSqliteDatabase(join(dir, "triggers.db"), { useInlineMigrations: true });
      const sqlite = bundle.sqlite;
      const now = "2026-12-11T00:00:00.000Z";

      const validHash1 = "a".repeat(64);
      const validHash2 = "b".repeat(64);
      const validHash3 = "c".repeat(64);
      sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES
            ('ws_t', 'ws-t', 'Trigger WS', 'usr_owner', '${now}', '${now}'),
            ('ws_other', 'ws-other', 'Other WS', 'usr_owner', '${now}', '${now}');
        INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
          VALUES ('spc_t', 'ws_t', 'spc-t', 'Space T', 0, '${now}', '${now}');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, trust_tier, content_markdown, created_at, updated_at)
          VALUES
            ('doc_unattested', 'ws_t', 'spc_t', 'article', 'Unattested', 'unattested', 'owner_authored', '# Rule', '${now}', '${now}'),
            ('doc_collab', 'ws_t', 'spc_t', 'article', 'Collab', 'collab', 'collaborator_input', '# Collab', '${now}', '${now}'),
            ('doc_attested', 'ws_t', 'spc_t', 'article', 'Attested', 'attested', 'owner_authored', '# Attested Rule', '${now}', '${now}'),
            ('doc_outline', 'ws_t', 'spc_t', 'outline', 'Outline', 'outline-doc', 'owner_authored', '', '${now}', '${now}'),
            ('doc_bad_hash', 'ws_t', 'spc_t', 'article', 'BadHash', 'bad-hash', 'owner_authored', '# Bad Hash', '${now}', '${now}'),
            ('doc_trashed', 'ws_t', 'spc_t', 'article', 'Trashed', 'trashed', 'owner_authored', '# Trashed Rule', '${now}', '${now}');
        UPDATE documents
          SET owner_attested_at = '${now}', owner_attested_by = 'usr_owner', owner_attested_hash = '${validHash1}'
          WHERE id IN ('doc_attested', 'doc_outline', 'doc_trashed');
        UPDATE documents
          SET owner_attested_at = '${now}', owner_attested_by = 'usr_owner', owner_attested_hash = 'not-64-hex'
          WHERE id = 'doc_bad_hash';
        UPDATE documents SET trashed_at = '${now}' WHERE id = 'doc_trashed';
      `);

      // Negative 1: unattested / collaborator / trashed / outline / invalid-hash docs rejected on spaces INSERT & UPDATE
      expect(() =>
        sqlite
          .query(
            `INSERT INTO spaces (id, workspace_id, slug, name, guidance_doc_id, sort_order, created_at, updated_at)
             VALUES ('spc_bad', 'ws_t', 'spc-bad', 'Bad Space', 'doc_unattested', 1, '${now}', '${now}')`,
          )
          .run(),
      ).toThrow(/GUIDANCE_UNATTESTED/);

      expect(() =>
        sqlite
          .query(`UPDATE spaces SET guidance_doc_id = 'doc_collab' WHERE id = 'spc_t'`)
          .run(),
      ).toThrow(/GUIDANCE_UNATTESTED/);

      expect(() =>
        sqlite
          .query(`UPDATE spaces SET guidance_doc_id = 'doc_trashed' WHERE id = 'spc_t'`)
          .run(),
      ).toThrow(/GUIDANCE_UNATTESTED/);

      expect(() =>
        sqlite
          .query(`UPDATE spaces SET guidance_doc_id = 'doc_outline' WHERE id = 'spc_t'`)
          .run(),
      ).toThrow(/GUIDANCE_UNATTESTED/);

      expect(() =>
        sqlite
          .query(`UPDATE spaces SET guidance_doc_id = 'doc_bad_hash' WHERE id = 'spc_t'`)
          .run(),
      ).toThrow(/GUIDANCE_UNATTESTED/);

      // Negative 2: unattested / collaborator / outline doc rejected on projects INSERT & UPDATE
      expect(() =>
        sqlite
          .query(
            `INSERT INTO projects (id, workspace_id, space_id, slug, key_prefix, name, guidance_doc_id, created_at, updated_at)
             VALUES ('prj_bad', 'ws_t', 'spc_t', 'prj-bad', 'BAD', 'Bad Proj', 'doc_unattested', '${now}', '${now}')`,
          )
          .run(),
      ).toThrow(/GUIDANCE_UNATTESTED/);

      // Positive: attested doc accepted on both spaces and projects
      sqlite
        .query(`UPDATE spaces SET guidance_doc_id = 'doc_attested' WHERE id = 'spc_t'`)
        .run();
      sqlite
        .query(
          `INSERT INTO projects (id, workspace_id, space_id, slug, key_prefix, name, guidance_doc_id, created_at, updated_at)
           VALUES ('prj_ok', 'ws_t', 'spc_t', 'prj-ok', 'INK', 'OK Proj', 'doc_attested', '${now}', '${now}')`,
        )
        .run();
      expect(() =>
        sqlite
          .query(`UPDATE projects SET guidance_doc_id = 'doc_collab' WHERE id = 'prj_ok'`)
          .run(),
      ).toThrow(/GUIDANCE_UNATTESTED/);

      // Trigger test A: Even same-SQL content edit + forged owner_attested_hash clears attestation & unbinds references
      sqlite.exec(`
        UPDATE documents
        SET content_markdown = '# Attested Rule v2',
            owner_attested_at = '${now}',
            owner_attested_by = 'usr_owner',
            owner_attested_hash = '${validHash2}'
        WHERE id = 'doc_attested';
      `);
      const afterSameSqlForge = sqlite
        .query<{ owner_attested_at: string | null; owner_attested_by: string | null; owner_attested_hash: string | null }, []>(
          "SELECT owner_attested_at, owner_attested_by, owner_attested_hash FROM documents WHERE id = 'doc_attested'",
        )
        .get();
      expect(afterSameSqlForge).toEqual({
        owner_attested_at: null,
        owner_attested_by: null,
        owner_attested_hash: null,
      });
      expect(
        sqlite.query<{ guidance_doc_id: string | null }, []>("SELECT guidance_doc_id FROM spaces WHERE id = 'spc_t'").get()
          ?.guidance_doc_id,
      ).toBeNull();
      expect(
        sqlite.query<{ guidance_doc_id: string | null }, []>("SELECT guidance_doc_id FROM projects WHERE id = 'prj_ok'").get()
          ?.guidance_doc_id,
      ).toBeNull();

      // Re-attest cleanly via owner_attested_* only, then verify title tamper + trust drop + cross-tenant/trash auto-unbind
      sqlite.exec(`
        UPDATE documents
        SET owner_attested_at = '${now}', owner_attested_by = 'usr_owner', owner_attested_hash = '${validHash2}'
        WHERE id = 'doc_attested';
        UPDATE spaces SET guidance_doc_id = 'doc_attested' WHERE id = 'spc_t';
        UPDATE documents SET title = 'Tampered Prompt Title', owner_attested_hash = '${validHash3}' WHERE id = 'doc_attested';
      `);
      expect(
        sqlite
          .query<{ owner_attested_hash: string | null }, []>(
            "SELECT owner_attested_hash FROM documents WHERE id = 'doc_attested'",
          )
          .get()?.owner_attested_hash,
      ).toBeNull();
      expect(
        sqlite.query<{ guidance_doc_id: string | null }, []>("SELECT guidance_doc_id FROM spaces WHERE id = 'spc_t'").get()
          ?.guidance_doc_id,
      ).toBeNull();

      // Re-attest cleanly, then test C: trust_tier downgrade wipes owner_attested_* even if caller tries to pass hash
      sqlite.exec(`
        UPDATE documents
        SET trust_tier = 'owner_authored',
            owner_attested_at = '${now}',
            owner_attested_by = 'usr_owner',
            owner_attested_hash = '${validHash3}'
        WHERE id = 'doc_attested';
        UPDATE spaces SET guidance_doc_id = 'doc_attested' WHERE id = 'spc_t';
        UPDATE projects SET guidance_doc_id = 'doc_attested' WHERE id = 'prj_ok';
      `);
      sqlite.exec(`
        UPDATE documents
        SET trust_tier = 'collaborator_input',
            owner_attested_hash = '${"d".repeat(64)}'
        WHERE id = 'doc_attested';
      `);
      const afterTrustDrop = sqlite
        .query<{ owner_attested_at: string | null; owner_attested_by: string | null; owner_attested_hash: string | null }, []>(
          "SELECT owner_attested_at, owner_attested_by, owner_attested_hash FROM documents WHERE id = 'doc_attested'",
        )
        .get();
      expect(afterTrustDrop).toEqual({
        owner_attested_at: null,
        owner_attested_by: null,
        owner_attested_hash: null,
      });
      expect(
        sqlite.query<{ guidance_doc_id: string | null }, []>("SELECT guidance_doc_id FROM spaces WHERE id = 'spc_t'").get()
          ?.guidance_doc_id,
      ).toBeNull();
      expect(
        sqlite.query<{ guidance_doc_id: string | null }, []>("SELECT guidance_doc_id FROM projects WHERE id = 'prj_ok'").get()
          ?.guidance_doc_id,
      ).toBeNull();

      // Test D: trashed_at or cross-workspace move clears attestation and unbinds references
      sqlite.exec(`
        UPDATE documents
        SET trust_tier = 'owner_authored',
            owner_attested_at = '${now}',
            owner_attested_by = 'usr_owner',
            owner_attested_hash = '${validHash3}'
        WHERE id = 'doc_attested';
        UPDATE spaces SET guidance_doc_id = 'doc_attested' WHERE id = 'spc_t';
        UPDATE projects SET guidance_doc_id = 'doc_attested' WHERE id = 'prj_ok';
        UPDATE documents SET workspace_id = 'ws_other' WHERE id = 'doc_attested';
      `);
      expect(
        sqlite.query<{ guidance_doc_id: string | null }, []>("SELECT guidance_doc_id FROM spaces WHERE id = 'spc_t'").get()
          ?.guidance_doc_id,
      ).toBeNull();
      expect(
        sqlite.query<{ guidance_doc_id: string | null }, []>("SELECT guidance_doc_id FROM projects WHERE id = 'prj_ok'").get()
          ?.guidance_doc_id,
      ).toBeNull();

      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("applyInlineSqliteMigrations finalizes all statements so sqlite.close(true) succeeds", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-inline-finalize-"));
    try {
      const dbPath = join(dir, "finalize.db");
      const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      expect(() => bundle.sqlite.close(true)).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("createSqliteHotBackup rotates retaining newest N backups via VACUUM INTO", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-hot-backup-"));
    try {
      const dbPath = join(dir, "inkade.db");
      const backupDir = join(dir, "backups");
      const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      bundle.sqlite.exec(
        `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
         VALUES ('ws_bak', 'bak', 'Backup WS', 'usr_1', 't0', 't0');`,
      );

      const created: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        created.push(createSqliteHotBackup(bundle.sqlite, backupDir, "startup", 3));
      }

      const remainingFiles = readdirSync(backupDir).sort();
      expect(remainingFiles).toHaveLength(3);
      expect(remainingFiles).toEqual(created.slice(2).map((p) => p.split("/").pop()!));

      const verifyDb = new Database(join(backupDir, remainingFiles[2]!), { readonly: true });
      const ws = verifyDb
        .query<{ id: string }, []>("SELECT id FROM workspaces WHERE id = 'ws_bak'")
        .get();
      expect(ws?.id).toBe("ws_bak");
      verifyDb.close();
      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restoreSqliteFromBackupSafe quarantines .db/.db-wal/.db-shm into corrupted/ and leaves zero residual WAL/SHM", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-safe-restore-"));
    try {
      const dbPath = join(dir, "inkade.db");
      const backupDir = join(dir, "backups");

      const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      bundle.sqlite.exec(
        `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
         VALUES ('ws_good', 'good', 'Good State', 'usr_1', 't0', 't0');`,
      );
      const backupPath = createSqliteHotBackup(bundle.sqlite, backupDir, "pre-migrate-v2", 3);

      bundle.sqlite.exec("PRAGMA wal_checkpoint(PASSIVE);");
      bundle.sqlite.exec(
        `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
         VALUES ('ws_corrupt', 'corrupt', 'Corrupt State', 'usr_1', 't1', 't1');`,
      );
      bundle.sqlite.close();

      if (!existsSync(`${dbPath}-wal`)) writeFileSync(`${dbPath}-wal`, Buffer.from("stale-wal"));
      if (!existsSync(`${dbPath}-shm`)) writeFileSync(`${dbPath}-shm`, Buffer.from("stale-shm"));

      const restored = restoreSqliteFromBackupSafe(dbPath, backupPath);
      expect(restored.restoredFrom).toBe(backupPath);
      expect(existsSync(join(restored.corruptedDir, "inkade.db"))).toBe(true);
      expect(existsSync(join(restored.corruptedDir, "inkade.db-wal"))).toBe(true);
      expect(existsSync(join(restored.corruptedDir, "inkade.db-shm"))).toBe(true);
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
      expect(existsSync(`${dbPath}-shm`)).toBe(false);

      const reopened = new Database(dbPath, { readonly: true });
      const rows = reopened.query<{ id: string }, []>("SELECT id FROM workspaces ORDER BY id").all();
      expect(rows).toEqual([{ id: "ws_good" }]);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("simulated failing migration triggers pre-migrate VACUUM INTO backup and automatic safe WAL-clean rollback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-mig-rollback-"));
    try {
      const dbPath = join(dir, "inkade.db");
      const baseDb = new Database(dbPath, { create: true });
      baseDb.exec("PRAGMA journal_mode = WAL;");
      baseDb.exec("PRAGMA wal_autocheckpoint = 0;");
      baseDb.exec(`CREATE TABLE "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric);`);
      baseDb
        .query(`INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)`)
        .run("v0_bootstrap", 1700000000000);
      // Pre-create a conflicting `workspaces` table with live data so `0000_enterprise_kernel` fails cleanly on CREATE TABLE `workspaces`.
      baseDb.exec(`CREATE TABLE workspaces (id text PRIMARY KEY, slug text NOT NULL, name text NOT NULL);`);
      baseDb.exec(`INSERT INTO workspaces (id, slug, name) VALUES ('ws_keep', 'keep', 'Keep Data');`);

      expect(existsSync(`${dbPath}-wal`)).toBe(true);
      expect(existsSync(`${dbPath}-shm`)).toBe(true);
      const walBytes = await readFile(`${dbPath}-wal`);
      const shmBytes = await readFile(`${dbPath}-shm`);
      const dbBytes = await readFile(dbPath);
      baseDb.close();

      writeFileSync(dbPath, dbBytes);
      writeFileSync(`${dbPath}-wal`, walBytes);
      writeFileSync(`${dbPath}-shm`, shmBytes);

      let caughtError: Error | null = null;
      try {
        createSqliteDatabase(dbPath, {
          useInlineMigrations: true,
          backupBeforeMigration: true,
        });
      } catch (err) {
        caughtError = err instanceof Error ? err : new Error(String(err));
      }

      expect(caughtError).not.toBeNull();
      expect(caughtError!.message).toContain("pre-migrate-v1");

      const backupsDir = join(dir, "backups");
      const backups = readdirSync(backupsDir).filter((f) => f.startsWith("pre-migrate-v1-"));
      expect(backups).toHaveLength(1);

      const corruptedRoot = join(dir, "corrupted");
      const corruptedRuns = readdirSync(corruptedRoot);
      expect(corruptedRuns).toHaveLength(1);
      const corruptedRunDir = join(corruptedRoot, corruptedRuns[0]!);
      expect(existsSync(join(corruptedRunDir, "inkade.db"))).toBe(true);
      expect(existsSync(join(corruptedRunDir, "inkade.db-wal"))).toBe(true);
      expect(existsSync(join(corruptedRunDir, "inkade.db-shm"))).toBe(true);
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
      expect(existsSync(`${dbPath}-shm`)).toBe(false);

      const restoredDb = new Database(dbPath, { readonly: true });
      const ws = restoredDb
        .query<{ name: string }, []>("SELECT name FROM workspaces WHERE id = 'ws_keep'")
        .get();
      expect(ws?.name).toBe("Keep Data");
      const tasksTbl = restoredDb
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name='tasks'")
        .get();
      expect(tasksTbl).toBeNull();
      restoredDb.close();

      const checkDrizzle = drizzle(new Database(":memory:"), { schema: sqliteSchema });
      expect(checkDrizzle).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
