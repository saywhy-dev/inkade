import { Database } from "bun:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import {
  applyInlineSqliteMigrations,
  countAppliedSqliteMigrations,
  hasPendingInlineMigrations,
} from "./migrations-inline.ts";
import * as authSchema from "./schema/auth-sqlite.ts";
import * as coreSchema from "./schema/sqlite.ts";

export const sqliteSchema = {
  ...coreSchema,
  ...authSchema,
};

export type InkadeSqliteDb = BunSQLiteDatabase<typeof sqliteSchema>;

export interface SqliteDatabaseBundle {
  readonly sqlite: Database;
  readonly db: InkadeSqliteDb;
}

const DEFAULT_MIGRATIONS_FOLDER = resolve(
  fileURLToPath(new URL("../drizzle", import.meta.url)),
);

let backupSequenceCounter = 0;

function nextBackupStamp(): string {
  backupSequenceCounter = (backupSequenceCounter + 1) % 10_000;
  const isoCompact = new Date().toISOString().replace(/[:.]/g, "");
  return `${isoCompact}-${String(backupSequenceCounter).padStart(4, "0")}`;
}

/**
 * Resolves the canonical Drizzle SQLite migrations folder relative to `@inkade/db`.
 */
export function resolveSqliteMigrationsFolder(): string {
  return DEFAULT_MIGRATIONS_FOLDER;
}

export interface RestoreSqliteFromBackupResult {
  readonly corruptedDir: string;
  readonly restoredFrom: string;
}

/**
 * Takes an atomic online SQLite hot backup via `VACUUM INTO` and rotates older backups
 * sharing the same `prefix`, keeping at most `retainCount` newest files.
 */
export function createSqliteHotBackup(
  sqlite: Database,
  backupDir: string,
  prefix: string,
  retainCount = 3,
): string {
  const safePrefix = basename(prefix.trim());
  if (!safePrefix || safePrefix === "." || safePrefix === "..") {
    throw new Error(`Invalid SQLite backup prefix: "${prefix}"`);
  }

  const resolvedBackupDir = resolve(backupDir);
  mkdirSync(resolvedBackupDir, { recursive: true });

  let destPath = join(resolvedBackupDir, `${safePrefix}-${nextBackupStamp()}.db`);
  while (existsSync(destPath)) {
    destPath = join(resolvedBackupDir, `${safePrefix}-${nextBackupStamp()}.db`);
  }
  if (destPath.includes("\0")) {
    throw new Error("Invalid NUL byte in SQLite backup destination path");
  }

  const escapedPath = destPath.replace(/'/g, "''");
  sqlite.exec(`VACUUM INTO '${escapedPath}';`);

  const keepCount = Math.max(1, Math.floor(retainCount));
  const matchingBackups = readdirSync(resolvedBackupDir)
    .filter((name) => name.startsWith(`${safePrefix}-`) && name.endsWith(".db"))
    .sort();
  if (matchingBackups.length > keepCount) {
    const stale = matchingBackups.slice(0, matchingBackups.length - keepCount);
    for (const staleName of stale) {
      rmSync(join(resolvedBackupDir, staleName), { force: true });
    }
  }

  return destPath;
}

/**
 * Restores a SQLite database file from a hot backup following the strict V2.1 Final R17 sequence:
 * 1. Quarantines existing `.db`, `.db-wal`, and `.db-shm` into `<dirname(dbPath)>/corrupted/<ts>/`
 * 2. Verifies zero residual `-wal` / `-shm` sidecar files remain beside `dbPath`
 * 3. Atomically copies the backup to `${dbPath}.restoring` then renames it into place.
 */
export function restoreSqliteFromBackupSafe(
  dbPath: string,
  backupPath: string,
): RestoreSqliteFromBackupResult {
  const resolvedBackupPath = resolve(backupPath);
  if (!existsSync(resolvedBackupPath)) {
    throw new Error(`SQLite backup file does not exist: ${resolvedBackupPath}`);
  }

  const resolvedDbPath = resolve(dbPath);
  const dbDir = dirname(resolvedDbPath);
  const dbName = basename(resolvedDbPath);

  let corruptedDir = join(dbDir, "corrupted", nextBackupStamp());
  while (existsSync(corruptedDir)) {
    corruptedDir = join(dbDir, "corrupted", nextBackupStamp());
  }
  mkdirSync(corruptedDir, { recursive: true });

  for (const suffix of ["", "-wal", "-shm"] as const) {
    const src = `${resolvedDbPath}${suffix}`;
    if (existsSync(src)) {
      renameSync(src, join(corruptedDir, `${dbName}${suffix}`));
    }
  }

  for (const suffix of ["-wal", "-shm"] as const) {
    const straggler = `${resolvedDbPath}${suffix}`;
    if (existsSync(straggler)) {
      rmSync(straggler, { force: true });
    }
    if (existsSync(straggler)) {
      throw new Error(`Residual SQLite sidecar file survived cleanup: ${straggler}`);
    }
  }

  const restoringPath = `${resolvedDbPath}.restoring`;
  try {
    copyFileSync(resolvedBackupPath, restoringPath);
    renameSync(restoringPath, resolvedDbPath);
  } catch (err) {
    try {
      rmSync(restoringPath, { force: true });
    } catch {
      /* best-effort cleanup of staging file */
    }
    throw err;
  }

  return {
    corruptedDir,
    restoredFrom: resolvedBackupPath,
  };
}

export interface CreateSqliteDatabaseOptions {
  readonly migrationsFolder?: string | undefined;
  readonly useInlineMigrations?: boolean | undefined;
  readonly backupBeforeMigration?: boolean | undefined;
  readonly backupDir?: string | undefined;
}

/**
 * Opens SQLite, configures WAL/FK/timeout PRAGMAs, and applies single-source Drizzle migrations
 * (automatically falling back to compiled inline SQL when `drizzle/` is absent, e.g. `$bunfs`).
 */
export function createSqliteDatabase(
  dbPath: string,
  options?: CreateSqliteDatabaseOptions,
): SqliteDatabaseBundle {
  const isMemory = dbPath === ":memory:" || dbPath.startsWith("file::memory:");
  if (!isMemory) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath, { create: true });
  if (!isMemory) {
    sqlite.exec("PRAGMA journal_mode = WAL;");
  }
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  sqlite.exec("PRAGMA synchronous = NORMAL;");

  const db = drizzle(sqlite, { schema: sqliteSchema });
  const shouldUseInline =
    options?.migrationsFolder === undefined &&
    (options?.useInlineMigrations === true || !existsSync(DEFAULT_MIGRATIONS_FOLDER));

  let preMigrateBackupPath: string | undefined;
  if (
    !isMemory &&
    options?.backupBeforeMigration === true &&
    options?.migrationsFolder === undefined &&
    hasPendingInlineMigrations(sqlite)
  ) {
    const backupDir = options.backupDir ?? join(dirname(resolve(dbPath)), "backups");
    const appliedVersion = countAppliedSqliteMigrations(sqlite);
    preMigrateBackupPath = createSqliteHotBackup(
      sqlite,
      backupDir,
      `pre-migrate-v${appliedVersion}`,
    );
  }

  try {
    if (shouldUseInline) {
      applyInlineSqliteMigrations(sqlite);
    } else {
      migrate(db, {
        migrationsFolder: options?.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER,
      });
    }
  } catch (err) {
    try {
      sqlite.close();
    } catch {
      /* best-effort close before restoring backup */
    }
    if (preMigrateBackupPath && !isMemory) {
      const restored = restoreSqliteFromBackupSafe(dbPath, preMigrateBackupPath);
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `SQLite migration failed (${reason}); restored pre-migration backup "${restored.restoredFrom}" (quarantined corrupted files in "${restored.corruptedDir}")`,
        { cause: err },
      );
    }
    throw err;
  }

  return { sqlite, db };
}
