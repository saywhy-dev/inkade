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
  applyInlineSqliteMigrations,
  createSqliteDatabase,
  createSqliteHotBackup,
  hasPendingInlineMigrations,
  INLINE_MIGRATION_JOURNAL,
  INLINE_MIGRATIONS,
  resolveSqliteMigrationsFolder,
  restoreSqliteFromBackupSafe,
  sqliteSchema,
} from "./index.ts";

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

describe("Compile-Time Inline Drizzle Migrations & Safe Backup/Rollback", () => {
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
    expect(INLINE_MIGRATIONS).toHaveLength(diskJournal.entries.length);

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

  test("inline migrations create all 51 tables + search_fts FTS5 identically to Drizzle migrate() and are 2-way interoperable", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-inline-mig-"));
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
      // 42 core/auth tables + 5 sync tables + 2 multi-workspace SaaS tables + 1 idempotency ledger + 1 workspace_tags + search_fts virtual table = 52 entries
      expect(inlineTables).toContain("search_fts");
      expect(inlineTables).toContain("workspace_tags");
      expect(inlineTables).toContain("workspace_members");
      expect(inlineTables).toContain("workspace_invitations");
      expect(inlineTables.filter((t) => t !== "search_fts")).toHaveLength(51);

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
      expect(inlineMigs).toHaveLength(INLINE_MIGRATIONS.length);

      // Interoperability 1: Drizzle-migrated DB reports 0 pending inline migrations.
      expect(hasPendingInlineMigrations(drizzleBundle.sqlite)).toBe(false);
      expect(applyInlineSqliteMigrations(drizzleBundle.sqlite)).toEqual({
        appliedTags: [],
        totalTags: INLINE_MIGRATIONS.length,
      });

      // Interoperability 2: Inline-migrated DB runs Drizzle migrate() as a no-op without duplicates.
      migrate(inlineBundle.db, { migrationsFolder: resolveSqliteMigrationsFolder() });
      const afterDrizzleMigs = inlineBundle.sqlite
        .query<{ hash: string; created_at: number }, []>(
          "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
        )
        .all();
      expect(afterDrizzleMigs).toEqual(inlineMigs);

      // Verify FTS5 virtual table works on inline-migrated DB.
      inlineBundle.sqlite.exec(
        `INSERT INTO search_fts (entity_key, workspace_id, entity_type, document_id, node_id, space_id, kind, title, body, tokens)
         VALUES ('doc:1', 'ws_1', 'document', 'doc_1', '', 'spc_1', 'article', 'Sidecar Runtime', 'Offline sync engine works', 'sidecar runtime')`,
      );
      const hits = inlineBundle.sqlite
        .query<{ document_id: string }, [string]>(
          "SELECT document_id FROM search_fts WHERE search_fts MATCH ?",
        )
        .all("Sidecar");
      expect(hits).toEqual([{ document_id: "doc_1" }]);

      inlineBundle.sqlite.close();
      drizzleBundle.sqlite.close();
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
      const backupPath = createSqliteHotBackup(bundle.sqlite, backupDir, "pre-migrate-v6", 3);

      // Simulate dirty state with live uncheckpointed WAL + SHM sidecar files.
      bundle.sqlite.exec("PRAGMA wal_checkpoint(PASSIVE);");
      bundle.sqlite.exec(
        `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
         VALUES ('ws_corrupt', 'corrupt', 'Corrupt State', 'usr_1', 't1', 't1');`,
      );
      bundle.sqlite.close();

      // Ensure -wal and -shm files exist beside dbPath before restore (create sentinel sidecars if SQLite cleaned them on close).
      if (!existsSync(`${dbPath}-wal`)) {
        writeFileSync(`${dbPath}-wal`, Buffer.from("stale-wal-bytes"));
      }
      if (!existsSync(`${dbPath}-shm`)) {
        writeFileSync(`${dbPath}-shm`, Buffer.from("stale-shm-bytes"));
      }

      const restored = restoreSqliteFromBackupSafe(dbPath, backupPath);
      expect(restored.restoredFrom).toBe(backupPath);
      expect(existsSync(join(restored.corruptedDir, "inkade.db"))).toBe(true);
      expect(existsSync(join(restored.corruptedDir, "inkade.db-wal"))).toBe(true);
      expect(existsSync(join(restored.corruptedDir, "inkade.db-shm"))).toBe(true);

      // Strict R17 invariant: ZERO residual -wal / -shm beside restored dbPath.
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
      const legacyDir = join(dir, "legacy-migrations");
      mkdirSync(join(legacyDir, "meta"), { recursive: true });

      const preSyncEntries = INLINE_MIGRATIONS.slice(0, 5);
      for (const m of preSyncEntries) {
        writeFileSync(join(legacyDir, `${m.tag}.sql`), m.sql, "utf8");
      }
      writeFileSync(
        join(legacyDir, "meta/_journal.json"),
        JSON.stringify({
          ...INLINE_MIGRATION_JOURNAL,
          entries: INLINE_MIGRATION_JOURNAL.entries.slice(0, 5),
        }),
        "utf8",
      );

      const dbPath = join(dir, "inkade.db");
      const legacyBundle = createSqliteDatabase(dbPath, { migrationsFolder: legacyDir });
      legacyBundle.sqlite.exec("PRAGMA wal_autocheckpoint = 0;");
      legacyBundle.sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES ('ws_keep', 'keep', 'Keep Data', 'usr_1', 't0', 't0');
        INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at)
          VALUES ('spc_keep', 'ws_keep', 'keep', 'Keep Space', 't0', 't0');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, created_at, updated_at)
          VALUES ('doc_keep', 'ws_keep', 'spc_keep', 'article', 'Pre-Migration Doc', 'pre-mig', 't0', 't0');
      `);
      // Inject schema drift that forces 0005_sync_engine to fail on ALTER TABLE document_highlights.
      legacyBundle.sqlite.exec(
        "ALTER TABLE `document_highlights` ADD COLUMN `anchor_status` text DEFAULT 'anchored' NOT NULL;",
      );

      // Snapshot real valid SQLite WAL/SHM files before closing so they persist on disk during migration.
      expect(existsSync(`${dbPath}-wal`)).toBe(true);
      expect(existsSync(`${dbPath}-shm`)).toBe(true);
      const walBytes = await readFile(`${dbPath}-wal`);
      const shmBytes = await readFile(`${dbPath}-shm`);
      const dbBytes = await readFile(dbPath);
      legacyBundle.sqlite.close();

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
      expect(caughtError!.message).toContain("pre-migrate-v5");

      const backupsDir = join(dir, "backups");
      const backups = readdirSync(backupsDir).filter((f) => f.startsWith("pre-migrate-v5-"));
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
      const doc = restoredDb
        .query<{ title: string }, []>("SELECT title FROM documents WHERE id = 'doc_keep'")
        .get();
      expect(doc?.title).toBe("Pre-Migration Doc");
      const syncTable = restoredDb
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sync_workspace_state'",
        )
        .get();
      expect(syncTable).toBeNull();
      restoredDb.close();

      // Keep drizzle import typed and exercised
      const checkDrizzle = drizzle(new Database(":memory:"), { schema: sqliteSchema });
      expect(checkDrizzle).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
