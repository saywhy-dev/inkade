import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  applyInlineSqliteMigrations,
  INLINE_MIGRATION_JOURNAL,
  INLINE_MIGRATIONS,
} from "../../packages/db/src/migrations-inline.ts";
import {
  type AppliedMigrationRow,
  assertMigrationManifestsEqual,
  buildPackagedMigrationManifest,
  type MigrationJournal,
  loadInlinePackagedMigrationManifest,
  loadPackagedMigrationManifestFromDisk,
  type PackagedMigrationManifest,
  verifyAppliedMigrations,
} from "../lib/sidecar-migration-manifest.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const DRIZZLE_DIR = join(REPO_ROOT, "packages/db/drizzle");

function readAppliedMigrationRows(sqlite: Database): AppliedMigrationRow[] {
  return sqlite
    .query<{ hash: string; created_at: number | string }, []>(
      "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
    )
    .all()
    .map((row) => ({ hash: row.hash, createdAt: Number(row.created_at) }));
}

function createMigratedDatabase(): Database {
  const sqlite = new Database(":memory:");
  applyInlineSqliteMigrations(sqlite);
  return sqlite;
}

function flipDigestByte(hash: string): string {
  const first = hash.slice(0, 1);
  return `${first === "0" ? "1" : "0"}${hash.slice(1)}`;
}

function withTamperedEntry(
  manifest: PackagedMigrationManifest,
  index: number,
): PackagedMigrationManifest {
  const entries = manifest.entries.map((entry, idx) =>
    idx === index ? { ...entry, sqlSha256: flipDigestByte(entry.sqlSha256) } : entry,
  );
  return { ...manifest, entries };
}

function writeJournalFixture(dir: string, tags: readonly string[]): void {
  mkdirSync(join(dir, "meta"), { recursive: true });
  const journal: MigrationJournal = {
    version: "7",
    dialect: "sqlite",
    entries: tags.map((tag, idx) => ({
      idx,
      version: "6",
      when: 1_796_317_623_000 + idx,
      tag,
      breakpoints: true,
    })),
  };
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify(journal, null, 2));
  for (const tag of tags) {
    writeFileSync(join(dir, `${tag}.sql`), `CREATE TABLE ${tag} (id INTEGER PRIMARY KEY);\n`);
  }
}

describe("Sidecar packaged migration manifest verification (P2-27)", () => {
  test("real disk manifest, inline manifest, and applied migration rows agree by sha256", () => {
    const diskManifest = loadPackagedMigrationManifestFromDisk(DRIZZLE_DIR);
    const inlineManifest = loadInlinePackagedMigrationManifest();

    assertMigrationManifestsEqual(diskManifest, inlineManifest);
    expect(diskManifest.entries.map((entry) => entry.tag)).toEqual(
      INLINE_MIGRATIONS.map((migration) => migration.tag),
    );
    expect(diskManifest.entries).toHaveLength(INLINE_MIGRATION_JOURNAL.entries.length);

    const sqlite = createMigratedDatabase();
    try {
      const verified = verifyAppliedMigrations(diskManifest, readAppliedMigrationRows(sqlite));
      expect(verified).toEqual(diskManifest.entries.map((entry) => entry.tag));
    } finally {
      sqlite.close();
    }
  });

  test("dropping one packaged migration from the manifest is rejected", () => {
    const manifest = loadPackagedMigrationManifestFromDisk(DRIZZLE_DIR);
    const sqlite = createMigratedDatabase();
    try {
      const rows = readAppliedMigrationRows(sqlite);
      const truncated: PackagedMigrationManifest = {
        ...manifest,
        entries: manifest.entries.slice(0, -1),
      };
      expect(() => verifyAppliedMigrations(truncated, rows)).toThrow(/unexpected/i);
    } finally {
      sqlite.close();
    }
  });

  test("dropping one applied migration row is rejected", () => {
    const manifest = loadPackagedMigrationManifestFromDisk(DRIZZLE_DIR);
    const sqlite = createMigratedDatabase();
    try {
      const droppedTag = manifest.entries[manifest.entries.length - 1]!.tag;
      sqlite.query("DELETE FROM __drizzle_migrations WHERE hash = ?").run(
        manifest.entries[manifest.entries.length - 1]!.sqlSha256,
      );
      expect(() => verifyAppliedMigrations(manifest, readAppliedMigrationRows(sqlite))).toThrow(
        new RegExp(`missing[^\\n]*${droppedTag}`, "i"),
      );
    } finally {
      sqlite.close();
    }
  });

  test("tampering one digest byte in the manifest is rejected", () => {
    const manifest = loadPackagedMigrationManifestFromDisk(DRIZZLE_DIR);
    const sqlite = createMigratedDatabase();
    try {
      const tampered = withTamperedEntry(manifest, 0);
      const rows = readAppliedMigrationRows(sqlite);
      expect(() => verifyAppliedMigrations(tampered, rows)).toThrow(/missing/i);
    } finally {
      sqlite.close();
    }
  });

  test("tampering one digest byte in the applied row is rejected", () => {
    const manifest = loadPackagedMigrationManifestFromDisk(DRIZZLE_DIR);
    const sqlite = createMigratedDatabase();
    try {
      const tamperedTag = manifest.entries[0]!.tag;
      const tampered: AppliedMigrationRow[] = readAppliedMigrationRows(sqlite).map((row) =>
        row.hash === manifest.entries[0]!.sqlSha256
          ? { ...row, hash: flipDigestByte(row.hash) }
          : row,
      );
      expect(() => verifyAppliedMigrations(manifest, tampered)).toThrow(
        new RegExp(`missing[^\\n]*${tamperedTag}`, "i"),
      );
    } finally {
      sqlite.close();
    }
  });

  test("one-byte SQL change is rejected because its digest no longer matches the applied row", () => {
    const journalRaw = loadPackagedMigrationManifestFromDisk(DRIZZLE_DIR);
    const journal: MigrationJournal = {
      version: journalRaw.version,
      dialect: journalRaw.dialect,
      entries: journalRaw.entries.map((entry) => ({
        idx: entry.idx,
        version: "6",
        when: entry.when,
        tag: entry.tag,
        breakpoints: true,
      })),
    };
    const tamperedSqlByTag: Record<string, string> = {};
    for (const entry of journal.entries) {
      tamperedSqlByTag[entry.tag] = `${readFileSync(join(DRIZZLE_DIR, `${entry.tag}.sql`), "utf8")} `;
    }
    const manifest = buildPackagedMigrationManifest(journal, tamperedSqlByTag);
    expect(manifest.entries[0]!.sqlSha256).not.toBe(journalRaw.entries[0]!.sqlSha256);

    const sqlite = createMigratedDatabase();
    try {
      expect(() => verifyAppliedMigrations(manifest, readAppliedMigrationRows(sqlite))).toThrow(
        /missing/i,
      );
    } finally {
      sqlite.close();
    }
  });

  test("disk loader rejects a missing SQL file and an unlisted SQL file", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-sidecar-manifest-"));
    try {
      writeJournalFixture(dir, ["0000_alpha", "0001_beta"]);
      expect(loadPackagedMigrationManifestFromDisk(dir).entries).toHaveLength(2);

      rmSync(join(dir, "0001_beta.sql"));
      expect(() => loadPackagedMigrationManifestFromDisk(dir)).toThrow(/0001_beta/);

      writeFileSync(join(dir, "0001_beta.sql"), "CREATE TABLE beta (id INTEGER);\n");
      writeFileSync(join(dir, "0002_orphan.sql"), "CREATE TABLE orphan (id INTEGER);\n");
      expect(() => loadPackagedMigrationManifestFromDisk(dir)).toThrow(/0002_orphan/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
