import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteDatabase } from "../../client.ts";
import {
  INLINE_MIGRATION_JOURNAL,
  INLINE_MIGRATIONS,
} from "../../migrations-inline.ts";
import { seedDefaultWorkspace } from "../../seed.ts";
import { createSqliteRepositories } from "./index.ts";

const WS_ID = "ws_default";
const LEGACY_DOC_IDS = ["doc_legacy_cjk", "doc_legacy_en"] as const;

function createPreSyncMigrationsFolder(root: string): string {
  const folder = join(root, "pre-0005-migrations");
  mkdirSync(join(folder, "meta"), { recursive: true });
  const preSyncMigrations = INLINE_MIGRATIONS.slice(
    0,
    INLINE_MIGRATIONS.findIndex((migration) => migration.tag === "0005_sync_engine"),
  );
  for (const migration of preSyncMigrations) {
    writeFileSync(join(folder, `${migration.tag}.sql`), migration.sql, "utf8");
  }
  writeFileSync(
    join(folder, "meta/_journal.json"),
    JSON.stringify({
      ...INLINE_MIGRATION_JOURNAL,
      entries: INLINE_MIGRATION_JOURNAL.entries.slice(
        0,
        INLINE_MIGRATION_JOURNAL.entries.findIndex(
          (entry) => entry.tag === "0005_sync_engine",
        ),
      ),
    }),
    "utf8",
  );
  return folder;
}

function seedLegacyRows(sqlite: ReturnType<typeof createSqliteDatabase>["sqlite"]): void {
  const ts = "2026-02-01T00:00:00.000Z";
  sqlite.exec(`
    INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
      VALUES ('${WS_ID}', 'personal', 'Personal', 'user_owner', '${ts}', '${ts}');
    INSERT INTO spaces (id, workspace_id, parent_id, slug, name, default_kind, sort_order, created_at, updated_at)
      VALUES
        ('spc_daily', '${WS_ID}', NULL, 'daily', 'Daily', 'outline', 10, '${ts}', '${ts}'),
        ('spc_inbox', '${WS_ID}', NULL, 'inbox', 'Inbox', 'clip', 20, '${ts}', '${ts}'),
        ('spc_research', '${WS_ID}', NULL, 'research', 'Research', 'article', 30, '${ts}', '${ts}');
    INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, content_markdown, content_text, created_at, updated_at)
      VALUES
        ('doc_legacy_cjk', '${WS_ID}', 'spc_research', 'article', '旧版中文笔记', 'legacy-cjk', '# 旧版中文笔记', '旧版中文笔记', '${ts}', '${ts}'),
        ('doc_legacy_en', '${WS_ID}', 'spc_inbox', 'clip', 'Legacy English Clip', 'legacy-en', 'Legacy body', 'Legacy body', '${ts}', '${ts}');
  `);
}

function checksummedDocumentIds(sqlite: ReturnType<typeof createSqliteDatabase>["sqlite"]): string[] {
  return sqlite
    .query<{ entity_id: string }, []>(
      "SELECT entity_id FROM sync_entity_checksums WHERE entity_type = 'document' ORDER BY entity_id",
    )
    .all()
    .map((row) => row.entity_id);
}

describe("legacy pre-0005 upgrade sync checksum backfill", () => {
  test("startup seed must not hide pre-upgrade documents from bootstrap_full", async () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-sync-legacy-backfill-"));
    try {
      const migrationsFolder = createPreSyncMigrationsFolder(root);
      const dbPath = join(root, "inkade.db");
      const legacy = createSqliteDatabase(dbPath, { migrationsFolder });
      seedLegacyRows(legacy.sqlite);
      legacy.sqlite.close();

      const upgraded = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      const repos = createSqliteRepositories(upgraded.sqlite, upgraded.db);
      try {
        // Mirrors apps/server/src/app.ts boot: seeding writes checksum rows before any pull.
        await seedDefaultWorkspace(repos);
        const seededDocumentIds = checksummedDocumentIds(upgraded.sqlite);
        expect(seededDocumentIds.length).toBeGreaterThan(0);
        expect(seededDocumentIds).not.toContain(LEGACY_DOC_IDS[0]);
        expect(seededDocumentIds).not.toContain(LEGACY_DOC_IDS[1]);

        const snapshot = await repos.sync.getBootstrapSnapshot(
          WS_ID,
          { allowedSpaceIds: "*", principalKey: "user:owner" },
          { mode: "bootstrap_full" },
        );
        const legacyCandidates = snapshot.candidates
          .filter((candidate) => candidate.entityType === "document")
          .map((candidate) => candidate.entityId);

        expect(legacyCandidates).toContain(LEGACY_DOC_IDS[0]);
        expect(legacyCandidates).toContain(LEGACY_DOC_IDS[1]);

        const afterBackfill = checksummedDocumentIds(upgraded.sqlite);
        expect(afterBackfill).toContain(LEGACY_DOC_IDS[0]);
        expect(afterBackfill).toContain(LEGACY_DOC_IDS[1]);
        expect(new Set(afterBackfill).size).toBe(afterBackfill.length);
      } finally {
        upgraded.sqlite.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("repeated boots stay idempotent after the legacy backfill", async () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-sync-legacy-idempotent-"));
    try {
      const migrationsFolder = createPreSyncMigrationsFolder(root);
      const dbPath = join(root, "inkade.db");
      const legacy = createSqliteDatabase(dbPath, { migrationsFolder });
      seedLegacyRows(legacy.sqlite);
      legacy.sqlite.close();

      const scope = { allowedSpaceIds: "*" as const, principalKey: "user:owner" };
      const checksumCounts: number[] = [];

      for (let boot = 0; boot < 3; boot += 1) {
        const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
        const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
        try {
          if (boot === 0) {
            await seedDefaultWorkspace(repos);
          }
          const snapshot = await repos.sync.getBootstrapSnapshot(WS_ID, scope, {
            mode: "bootstrap_full",
          });
          expect(snapshot.candidates.map((c) => c.entityId)).toContain(LEGACY_DOC_IDS[0]);
          expect(snapshot.candidates.map((c) => c.entityId)).toContain(LEGACY_DOC_IDS[1]);
          checksumCounts.push(checksummedDocumentIds(bundle.sqlite).length);
        } finally {
          bundle.sqlite.close();
        }
      }

      expect(new Set(checksumCounts).size).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
