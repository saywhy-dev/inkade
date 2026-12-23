import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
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

const V32_POLYMORPHIC_TABLES = [
  "entity_tags",
  "entity_links",
  "entity_comments",
  "object_blobs",
  "entity_property_index",
  "entity_chunks",
  "ade_thread_bindings",
  "thread_wake_events",
  "search_index",
] as const;

const V32_EXPECTED_BASE_TABLES = [
  "accounts",
  "ade_thread_bindings",
  "agent_briefing_jobs",
  "agent_briefing_runs",
  "ai_settings",
  "api_tokens",
  "audit_logs",
  "blob_derivatives",
  "blobs",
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
  "documents",
  "entity_chunks",
  "entity_comments",
  "entity_links",
  "entity_property_index",
  "entity_property_schemas",
  "entity_tags",
  "focus_sessions",
  "idempotency_keys",
  "ingest_webhooks",
  "mutation_batches",
  "object_blobs",
  "object_types",
  "objects",
  "outline_nodes",
  "pending_blob_unlinks",
  "pending_index_jobs",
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
  "worker_jobs",
  "workflow_states",
  "workspace_invitations",
  "workspace_members",
  "workspace_tags",
  "workspaces",
] as const;

const V32_NEW_TABLES = [
  "object_types",
  "blobs",
  "blob_derivatives",
  "pending_blob_unlinks",
  "objects",
  "object_blobs",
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
    .query(`INSERT OR IGNORE INTO "${table}" (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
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
    expect(INLINE_MIGRATIONS).toHaveLength(5);
    expect(INLINE_MIGRATIONS.map((m) => m.tag)).toEqual([
      "0000_enterprise_kernel",
      "0001_fts5",
      "0002_index_jobs",
      "0003_worker_jobs_and_fts_leases",
      "0004_query_indexes",
    ]);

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

  test("migrations create all 66 base tables + search_fts identically to Drizzle migrate() with zero legacy tables", () => {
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
      expect(inlineTables.filter((t) => t !== "search_fts")).toHaveLength(66);

      expect(inlineTables.filter((t) => t !== "search_fts")).toEqual([...V32_EXPECTED_BASE_TABLES]);
      for (const added of V32_NEW_TABLES) {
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
      expect(inlineMigs).toHaveLength(5);

      expect(hasPendingInlineMigrations(drizzleBundle.sqlite)).toBe(false);
      expect(applyInlineSqliteMigrations(drizzleBundle.sqlite)).toEqual({
        appliedTags: [],
        totalTags: 5,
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

      // Verify Sync V3 schema columns on sync_workspace_state and sync_client_id_aliases
      const wsStateCols = inlineBundle.sqlite
        .query<{ name: string }, []>(`PRAGMA table_info("sync_workspace_state");`)
        .all()
        .map((col) => col.name);
      expect(wsStateCols).toContain("schema_version");

      const aliasCols = inlineBundle.sqlite
        .query<{ name: string }, []>(`PRAGMA table_info("sync_client_id_aliases");`)
        .all()
        .map((col) => col.name);
      expect(aliasCols).toEqual([
        "workspace_id",
        "principal_key",
        "device_client_id",
        "scope_hash",
        "entity_type",
        "client_entity_id",
        "canonical_entity_id",
        "created_at",
      ]);

      const pendingJobCols = inlineBundle.sqlite
        .query<{ name: string }, []>(`PRAGMA table_info("pending_index_jobs");`)
        .all()
        .map((col) => col.name);
      expect(pendingJobCols).toContain("lease_owner");
      expect(pendingJobCols).toContain("lease_token");
      expect(pendingJobCols).toContain("lease_until");
      expect(pendingJobCols).toHaveLength(17);

      const workerJobCols = inlineBundle.sqlite
        .query<{ name: string }, []>(`PRAGMA table_info("worker_jobs");`)
        .all()
        .map((col) => col.name);
      expect(workerJobCols).toEqual([
        "id",
        "workspace_id",
        "job_type",
        "dedupe_key",
        "priority",
        "blob_id",
        "entity_type",
        "entity_id",
        "target_version",
        "status",
        "attempts",
        "max_attempts",
        "lease_owner",
        "lease_token",
        "lease_until",
        "next_retry_at",
        "payload_json",
        "progress_json",
        "last_error",
        "created_at",
        "updated_at",
      ]);

      const stage2Indexes = inlineBundle.sqlite
        .query<{ name: string }, []>(
          `SELECT name FROM sqlite_master
           WHERE type = 'index'
             AND name IN (
               'idx_pending_index_jobs_lease',
               'ux_worker_jobs_ws_type_dedupe',
               'idx_worker_jobs_claim',
               'idx_worker_jobs_lease',
               'idx_worker_jobs_ws_type'
             )
           ORDER BY name ASC`,
        )
        .all()
        .map((row) => row.name);
      expect(stage2Indexes).toEqual([
        "idx_pending_index_jobs_lease",
        "idx_worker_jobs_claim",
        "idx_worker_jobs_lease",
        "idx_worker_jobs_ws_type",
        "ux_worker_jobs_ws_type_dedupe",
      ]);

      inlineBundle.sqlite.close();
      drizzleBundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("objects composite FKs cascade-delete all 9 polymorphic tables for built-in and custom objects", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-objects-cascade-"));
    try {
      const dbPath = join(dir, "cascade.db");
      const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      
      const sqlite = bundle.sqlite;
      const now = "2026-12-11T00:00:00.000Z";
      const workspaceId = "ws_probe";
      const spaceId = "spc_probe";
      const targets = [
        { typeId: "document", objectId: "doc_probe" },
        { typeId: "custom:probe_asset", objectId: "obj_probe_asset" },
      ] as const;

      insertProbeRow(sqlite, "workspaces", {
        id: workspaceId, slug: "ws-probe", name: "Probe WS", owner_user_id: "usr_probe",
        created_at: now, updated_at: now,
      });
      insertProbeRow(sqlite, "spaces", {
        id: spaceId, workspace_id: workspaceId, slug: "spc-probe", name: "Probe Space",
        sort_order: 0, created_at: now, updated_at: now,
      });
      for (const target of targets) {
        insertProbeRow(sqlite, "object_types", {
          workspace_id: workspaceId, type_id: target.typeId, name: target.typeId,
          plural_name: `${target.typeId}s`, created_at: now, updated_at: now,
        });
      }
      insertProbeRow(sqlite, "blobs", {
        id: "att_probe", workspace_id: workspaceId, lifecycle: "live", mime_type: "text/plain",
        byte_size: 12, sha256: "a".repeat(64), storage_key: "probe/key", filename: "probe.txt",
        created_at: now, updated_at: now,
      });
      for (const target of targets) {
        insertProbeRow(sqlite, "objects", {
          id: target.objectId, type_id: target.typeId, workspace_id: workspaceId, space_id: spaceId,
          title: "Probe Object", created_at: now, updated_at: now,
        });
      }
      sqlite.query("UPDATE objects SET trashed_at = ? WHERE id = ?").run(now, "doc_probe");
      const loadedRoot = sqlite
        .query<{ trashed_at: string | null }, [string]>("SELECT trashed_at FROM objects WHERE id = ?")
        .get("doc_probe");
      expect(loadedRoot?.trashed_at).toBe(now);
      insertProbeRow(sqlite, "documents", {
        id: "doc_probe", workspace_id: workspaceId, space_id: spaceId, kind: "article",
        title: "Probe Doc", slug: "probe-doc", created_at: now, updated_at: now,
      });

      for (const table of V32_POLYMORPHIC_TABLES) {
        for (const target of targets) {
          insertProbeRow(sqlite, table, {
            id: `probe_${table}_${target.typeId.replace(/[^a-z0-9]/gi, "_")}`,
            entity_key: `${target.typeId}:${target.objectId}`,
            workspace_id: workspaceId, space_id: spaceId, src_space_id: spaceId, dst_space_id: spaceId,
            src_type: target.typeId, src_id: target.objectId,
            dst_type: target.typeId, dst_id: target.objectId,
            target_type: target.typeId, target_id: target.objectId,
            entity_type: target.typeId, entity_id: target.objectId,
            object_type: target.typeId, object_id: target.objectId,
            blob_id: "att_probe", attachment_id: "att_probe",
            external_thread_id: `ext_${target.objectId}`,
            dedupe_key: `dedupe_${target.objectId}`,
            created_at: now, updated_at: now,
          });
        }
      }

      for (let deleted = 0; deleted < targets.length; deleted += 1) {
        const target = targets[deleted]!;
        sqlite.query("DELETE FROM objects WHERE type_id = ? AND id = ?").run(target.typeId, target.objectId);
        expect(sqlite.query<Record<string, unknown>, []>("PRAGMA foreign_key_check;").all()).toHaveLength(0);
        for (const table of V32_POLYMORPHIC_TABLES) {
          const expected = targets.length - deleted - 1;
          const afterCount = sqlite.query<{ cnt: number }, []>(`SELECT COUNT(*) AS cnt FROM "${table}"`).get();
          expect(afterCount?.cnt).toBe(expected);
        }
      }
      expect(sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM documents").get()?.cnt).toBe(0);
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
        INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
          VALUES
            ('ws_t', 'document', 'Document', 'Documents', '${now}', '${now}'),
            ('ws_t', 'project', 'Project', 'Projects', '${now}', '${now}');
        INSERT INTO objects (id, type_id, workspace_id, space_id, title, created_at, updated_at)
          VALUES
            ('doc_unattested', 'document', 'ws_t', 'spc_t', 'Unattested', '${now}', '${now}'),
            ('doc_collab', 'document', 'ws_t', 'spc_t', 'Collab', '${now}', '${now}'),
            ('doc_attested', 'document', 'ws_t', 'spc_t', 'Attested', '${now}', '${now}'),
            ('doc_outline', 'document', 'ws_t', 'spc_t', 'Outline', '${now}', '${now}'),
            ('doc_bad_hash', 'document', 'ws_t', 'spc_t', 'BadHash', '${now}', '${now}'),
            ('doc_trashed', 'document', 'ws_t', 'spc_t', 'Trashed', '${now}', '${now}'),
            ('prj_bad', 'project', 'ws_t', 'spc_t', 'Bad Proj', '${now}', '${now}'),
            ('prj_ok', 'project', 'ws_t', 'spc_t', 'OK Proj', '${now}', '${now}');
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

  test("standard disk migration failure on an existing DB creates a pre-migrate backup and safely rolls back WAL/SHM", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-mig-rollback-disk-"));
    try {
      const dbPath = join(dir, "inkade.db");
      const baseDb = new Database(dbPath, { create: true });
      baseDb.exec("PRAGMA journal_mode = WAL;");
      baseDb.exec("PRAGMA wal_autocheckpoint = 0;");
      baseDb.exec(
        `CREATE TABLE "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric);`,
      );
      baseDb
        .query(`INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)`)
        .run("v0_bootstrap", 1700000000000);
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
        // No `useInlineMigrations` and no custom folder: exercises the standard Drizzle disk path.
        createSqliteDatabase(dbPath, { backupBeforeMigration: true });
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
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fresh databases skip the empty pre-migrate backup, while a later pending migration on an existing DB is backed up", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-mig-fresh-guard-"));
    try {
      const freshDiskPath = join(dir, "fresh-disk.db");
      const freshDisk = createSqliteDatabase(freshDiskPath, { backupBeforeMigration: true });
      freshDisk.sqlite.close();
      expect(existsSync(join(dir, "backups"))).toBe(false);

      const inlineDir = join(dir, "inline");
      mkdirSync(inlineDir, { recursive: true });
      const freshInlinePath = join(inlineDir, "fresh-inline.db");
      const freshInline = createSqliteDatabase(freshInlinePath, {
        useInlineMigrations: true,
        backupBeforeMigration: true,
      });
      freshInline.sqlite.close();
      expect(existsSync(join(inlineDir, "backups"))).toBe(false);

      // Simulate a pending migration on an existing database: materialize the pre-0004 baseline
      // (all-but-latest migrations plus their bookkeeping rows), then let startup apply 0004.
      const existingPath = join(dir, "existing.db");
      const legacy = new Database(existingPath);
      legacy.exec(
        `CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
          id SERIAL PRIMARY KEY,
          hash text NOT NULL,
          created_at numeric
        );`,
      );
      const insertLegacy = legacy.prepare(
        `INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)`,
      );
      for (const migration of INLINE_MIGRATIONS.slice(0, -1)) {
        for (const stmt of migration.sql.split("--> statement-breakpoint")) {
          if (stmt.trim().length > 0) legacy.exec(stmt);
        }
        insertLegacy.run(migration.hash, migration.when);
      }
      insertLegacy.finalize();
      legacy.close();

      const upgraded = createSqliteDatabase(existingPath, { backupBeforeMigration: true });
      const backups = readdirSync(join(dir, "backups")).filter((f) =>
        f.startsWith("pre-migrate-v4-"),
      );
      expect(backups).toHaveLength(1);
      const backupDb = new Database(join(dir, "backups", backups[0]!), { readonly: true });
      const backedUpMigrations = backupDb
        .query<{ cnt: number }, []>(`SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"`)
        .get();
      expect(backedUpMigrations?.cnt).toBe(4);
      backupDb.close();
      const upgradedMigrations = upgraded.sqlite
        .query<{ cnt: number }, []>(`SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"`)
        .get();
      expect(upgradedMigrations?.cnt).toBe(5);
      upgraded.sqlite.close();

      // A zero-byte existing file is treated like a fresh database and produces no empty backup.
      const emptyDir = join(dir, "empty");
      mkdirSync(emptyDir, { recursive: true });
      const emptyPath = join(emptyDir, "empty.db");
      writeFileSync(emptyPath, Buffer.alloc(0));
      const fromEmpty = createSqliteDatabase(emptyPath, { backupBeforeMigration: true });
      fromEmpty.sqlite.close();
      expect(existsSync(join(emptyDir, "backups"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
