import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteDatabase, restoreSqliteFromBackupSafe } from "./client.ts";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "inkade-db-restore-"));
}

function seedDatabase(dbPath: string, value: number): void {
  const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
  try {
    bundle.sqlite.exec("CREATE TABLE restore_probe(value INTEGER NOT NULL);");
    bundle.sqlite.query("INSERT INTO restore_probe(value) VALUES (?)").run(value);
  } finally {
    bundle.sqlite.close();
  }
}

function readProbeValue(dbPath: string): number {
  const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
  try {
    const row = bundle.sqlite
      .query<{ value: number }, []>("SELECT value FROM restore_probe LIMIT 1")
      .get();
    return Number(row?.value ?? -1);
  } finally {
    bundle.sqlite.close();
  }
}

function makeHotBackup(dbPath: string, backupPath: string): void {
  const source = new Database(dbPath, { readonly: true });
  try {
    source.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}';`);
  } finally {
    source.close();
  }
}

describe("atomic SQLite backup restore and fail-closed boot", () => {
  test("stages and quick_checks the backup before quarantining the original database", () => {
    const dir = makeTempDir();
    try {
      const dbPath = join(dir, "inkade.db");
      const backupPath = join(dir, "backup.db");
      seedDatabase(dbPath, 1);
      const backupSource = new Database(join(dir, "backup-source.db"));
      try {
        const b = createSqliteDatabase(join(dir, "backup-source.db"), { useInlineMigrations: true });
        b.sqlite.exec("CREATE TABLE restore_probe(value INTEGER NOT NULL);");
        b.sqlite.query("INSERT INTO restore_probe(value) VALUES (?)").run(2);
        b.sqlite.close();
      } finally {
        backupSource.close();
      }
      makeHotBackup(join(dir, "backup-source.db"), backupPath);

      const result = restoreSqliteFromBackupSafe(dbPath, backupPath);
      expect(result.restoredFrom).toBe(backupPath);
      expect(existsSync(`${dbPath}.restoring`)).toBe(false);
      expect(readProbeValue(dbPath)).toBe(2);
      const quarantined = readdirSync(result.corruptedDir);
      expect(quarantined).toContain("inkade.db");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a failed staged copy/verification leaves the original database intact and never blanks it", () => {
    const dir = makeTempDir();
    try {
      const dbPath = join(dir, "inkade.db");
      const backupPath = join(dir, "corrupt-backup.db");
      seedDatabase(dbPath, 7);

      // A corrupt backup trips PRAGMA quick_check on the staged copy, before any rename of originals.
      writeFileSync(backupPath, "not a sqlite database");
      expect(() => restoreSqliteFromBackupSafe(dbPath, backupPath)).toThrow(/quick_check|malformed|database/i);
      expect(existsSync(dbPath)).toBe(true);
      expect(existsSync(`${dbPath}.restoring`)).toBe(false);
      expect(readProbeValue(dbPath)).toBe(7);

      // A staging-path I/O failure (copy target is a directory) also leaves the original untouched.
      mkdirSync(`${dbPath}.restoring`, { recursive: true });
      expect(() => restoreSqliteFromBackupSafe(dbPath, backupPath)).toThrow();
      expect(existsSync(dbPath)).toBe(true);
      expect(readProbeValue(dbPath)).toBe(7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("createSqliteDatabase fails closed when the DB is missing/empty beside .restoring or non-empty corrupted/", () => {
    const dir = makeTempDir();
    try {
      const missingWithRestoring = join(dir, "a.db");
      writeFileSync(`${missingWithRestoring}.restoring`, "partial");
      expect(() => createSqliteDatabase(missingWithRestoring, { useInlineMigrations: true })).toThrow(
        /recovery artifact|Refusing to initialize/,
      );
      expect(existsSync(missingWithRestoring)).toBe(false);

      const corruptedDir = join(dir, "corrupted");
      mkdirSync(corruptedDir, { recursive: true });
      writeFileSync(join(corruptedDir, "old.db"), "junk");
      const zeroByte = join(dir, "b.db");
      writeFileSync(zeroByte, "");
      expect(() => createSqliteDatabase(zeroByte, { useInlineMigrations: true })).toThrow(
        /recovery artifact|Refusing to initialize/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("empty corrupted/ directory does not block a fresh database", () => {
    const dir = makeTempDir();
    try {
      mkdirSync(join(dir, "corrupted"), { recursive: true });
      const dbPath = join(dir, "fresh.db");
      const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      bundle.sqlite.close();
      expect(existsSync(dbPath)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
