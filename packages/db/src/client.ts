import { Database } from "bun:sqlite";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ignoreExpectedError, safeDecodeUriComponent } from "@inkade/core";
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

/** SQLite file-control opcode that keeps `-wal`/`-shm` on disk when the last connection closes. */
const SQLITE_FCNTL_PERSIST_WAL = 10;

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

function fsyncFileBestEffort(filePath: string): void {
  const fd = openSync(filePath, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function runBestEffortCleanup(action: () => void): void {
  try {
    action();
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
}

function verifyStagedRestoringDb(restoringPath: string): void {
  const staged = new Database(restoringPath, { readonly: true });
  try {
    const rows = staged.query("PRAGMA quick_check;").all() as Array<Record<string, unknown>>;
    const results = rows.map((row) => Object.values(row)[0]);
    if (results.length === 0 || results.some((value) => value !== "ok")) {
      throw new Error(
        `Staged SQLite backup failed PRAGMA quick_check: ${JSON.stringify(results)}`,
      );
    }
  } finally {
    staged.close();
  }
}

function hasRecoveryArtifactsBesideDb(dbPath: string): string | null {
  const restoringPath = `${dbPath}.restoring`;
  if (existsSync(restoringPath)) {
    return restoringPath;
  }
  const corruptedDir = join(dirname(dbPath), "corrupted");
  try {
    if (existsSync(corruptedDir) && readdirSync(corruptedDir).length > 0) {
      return corruptedDir;
    }
  } catch {
    // intentional-fallback: an unreadable corrupted directory still blocks blank initialization
    return corruptedDir;
  }
  return null;
}

/**
 * Restores a SQLite database file from a hot backup following the atomic staged-restore sequence:
 * 1. Copies the backup to `${dbPath}.restoring`, verifies `PRAGMA quick_check`, and fsyncs it.
 * 2. Quarantines existing `.db`, `.db-wal`, and `.db-shm` into `<dirname(dbPath)>/corrupted/<ts>/`.
 * 3. Verifies zero residual `-wal` / `-shm` sidecar files remain beside `dbPath`.
 * 4. Atomically renames the verified `.restoring` file into place; any failure rolls the original
 *    file set back from quarantine so startup can never observe a missing primary database.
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
  const restoringPath = `${resolvedDbPath}.restoring`;

  // Stage, integrity-check and flush the replacement before touching the live database files.
  try {
    copyFileSync(resolvedBackupPath, restoringPath);
    verifyStagedRestoringDb(restoringPath);
    fsyncFileBestEffort(restoringPath);
  } catch (err) {
    runBestEffortCleanup(() => rmSync(restoringPath, { force: true, recursive: true }));
    throw err;
  }

  let corruptedDir = join(dbDir, "corrupted", nextBackupStamp());
  while (existsSync(corruptedDir)) {
    corruptedDir = join(dbDir, "corrupted", nextBackupStamp());
  }

  const moved: Array<{ readonly original: string; readonly quarantined: string }> = [];
  try {
    mkdirSync(corruptedDir, { recursive: true });

    for (const suffix of ["", "-wal", "-shm"] as const) {
      const src = `${resolvedDbPath}${suffix}`;
      if (existsSync(src)) {
        const dest = join(corruptedDir, `${dbName}${suffix}`);
        renameSync(src, dest);
        moved.push({ original: src, quarantined: dest });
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

    renameSync(restoringPath, resolvedDbPath);
    try {
      fsyncFileBestEffort(dbDir);
    } catch {
      // intentional-fallback: directory fsync is best-effort on filesystems that reject it
    }
  } catch (err) {
    // Roll back every quarantined original file so a failed swap never leaves dbPath missing.
    for (const item of moved.reverse()) {
      runBestEffortCleanup(() => {
        if (existsSync(item.quarantined) && !existsSync(item.original)) {
          renameSync(item.quarantined, item.original);
        }
      });
    }
    runBestEffortCleanup(() => rmSync(restoringPath, { force: true, recursive: true }));
    runBestEffortCleanup(() => {
      if (existsSync(corruptedDir) && readdirSync(corruptedDir).length === 0) {
        rmSync(corruptedDir, { recursive: true, force: true });
      }
    });
    throw err;
  }

  return {
    corruptedDir,
    restoredFrom: resolvedBackupPath,
  };
}

export interface ForeignKeyViolationRow {
  readonly table: string;
  readonly rowid: number | null;
  readonly parent: string;
  readonly fkid: number;
}

export type ForeignKeyViolationHandler = (
  violations: readonly ForeignKeyViolationRow[],
  dbPath: string,
) => void;

/**
 * Runs a read-only `PRAGMA foreign_key_check` diagnostic on startup.
 * Reports violations via `onViolations` (defaulting to `console.warn`) without deleting data
 * or blocking startup, keeping historical integrity issues observable and recoverable.
 */
export function runStartupForeignKeyDiagnostic(
  sqlite: Database,
  dbPath: string,
  onViolations?: ForeignKeyViolationHandler,
): readonly ForeignKeyViolationRow[] {
  const violations = sqlite
    .query<ForeignKeyViolationRow, []>("PRAGMA foreign_key_check;")
    .all();
  if (violations.length > 0) {
    if (onViolations) {
      onViolations(violations, dbPath);
    } else {
      const tables = [...new Set(violations.map((v) => v.table))].sort().join(", ");
      console.warn(
        `[inkade:db] Startup PRAGMA foreign_key_check detected ${violations.length} violation(s) in "${dbPath}" (tables: ${tables}). No rows were modified.`,
      );
    }
  }
  return violations;
}

export interface CreateSqliteDatabaseOptions {
  readonly migrationsFolder?: string | undefined;
  readonly useInlineMigrations?: boolean | undefined;
  readonly backupBeforeMigration?: boolean | undefined;
  readonly backupDir?: string | undefined;
  /** File-backed SQLite page cache budget in KiB (overrides `INKADE_SQLITE_CACHE_KB`; defaults to 16000). */
  readonly cacheSizeKiB?: number | undefined;
  /** Optional handler invoked when startup `PRAGMA foreign_key_check` reports violations (read-only). */
  readonly onForeignKeyViolations?: ForeignKeyViolationHandler | undefined;
}

const DEFAULT_FILE_CACHE_SIZE_KIB = 16_000;
const MIN_FILE_CACHE_SIZE_KIB = 1_024;
const MAX_FILE_CACHE_SIZE_KIB = 1_048_576;
const FILE_WAL_AUTOCHECKPOINT_PAGES = 1_000;
const FILE_JOURNAL_SIZE_LIMIT_BYTES = 134_217_728;

function clampFileCacheSizeKiB(value: number): number {
  return Math.min(MAX_FILE_CACHE_SIZE_KIB, Math.max(MIN_FILE_CACHE_SIZE_KIB, Math.floor(value)));
}

function resolveFileCacheSizeKiB(explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) {
    return clampFileCacheSizeKiB(explicit);
  }
  const raw = process.env.INKADE_SQLITE_CACHE_KB?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return clampFileCacheSizeKiB(parsed);
    }
  }
  return DEFAULT_FILE_CACHE_SIZE_KIB;
}

function readLastAppliedMigrationCreatedAt(sqlite: Database): number | null {
  const table = sqlite
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
    )
    .get();
  if (!table) return null;
  const row = sqlite
    .query<{ created_at: number | string | null }, []>(
      'SELECT created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1',
    )
    .get();
  if (row?.created_at === null || row?.created_at === undefined) return null;
  const value = Number(row.created_at);
  return Number.isFinite(value) ? value : null;
}

/**
 * Mirrors Drizzle's migrator pending check against the on-disk journal so standard disk
 * migrations also get a pre-migration hot backup (not just the embedded inline path).
 */
function hasPendingDiskMigrations(sqlite: Database, migrationsFolder: string): boolean {
  try {
    const journalRaw = readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8");
    const journal: unknown = JSON.parse(journalRaw);
    if (typeof journal !== "object" || journal === null || !("entries" in journal)) return true;
    if (!Array.isArray(journal.entries)) return true;
    const lastApplied = readLastAppliedMigrationCreatedAt(sqlite);
    return journal.entries.some((entry) => {
      if (typeof entry !== "object" || entry === null) return true;
      const when = (entry as { readonly when?: unknown }).when;
      if (typeof when !== "number" || !Number.isFinite(when)) return true;
      return lastApplied === null || lastApplied < when;
    });
  } catch {
    // intentional-fallback: unreadable journal surfaces through migrate(); treat as pending so an existing DB is still backed up.
    return true;
  }
}

function resolveSqliteFileTarget(dbPath: string): {
  readonly isMemory: boolean;
  readonly fsPath: string | null;
} {
  if (dbPath === ":memory:" || dbPath.startsWith("file::memory:")) {
    return { isMemory: true, fsPath: null };
  }
  if (!dbPath.startsWith("file:")) {
    return { isMemory: false, fsPath: dbPath };
  }
  const hashIdx = dbPath.indexOf("#");
  const withoutFragment = hashIdx >= 0 ? dbPath.slice(0, hashIdx) : dbPath;
  const queryIdx = withoutFragment.indexOf("?");
  const pathPart = queryIdx >= 0 ? withoutFragment.slice(0, queryIdx) : withoutFragment;
  const queryPart = queryIdx >= 0 ? withoutFragment.slice(queryIdx + 1) : "";
  if (queryPart.length > 0) {
    const params = new URLSearchParams(queryPart);
    if (params.get("mode")?.toLowerCase() === "memory") {
      return { isMemory: true, fsPath: null };
    }
  }
  const body = pathPart.slice("file:".length);
  if (body.length === 0 || body === ":memory:") {
    return { isMemory: true, fsPath: null };
  }
  if (body.startsWith("/")) {
    return { isMemory: false, fsPath: fileURLToPath(pathPart) };
  }
  return {
    isMemory: false,
    fsPath: body
      .split("/")
      .map((segment) => safeDecodeUriComponent(segment))
      .join("/"),
  };
}

/**
 * Opens SQLite, configures WAL/FK/timeout PRAGMAs, and applies single-source Drizzle migrations
 * (automatically falling back to compiled inline SQL when `drizzle/` is absent, e.g. `$bunfs`).
 */
export function createSqliteDatabase(
  dbPath: string,
  options?: CreateSqliteDatabaseOptions,
): SqliteDatabaseBundle {
  const { isMemory, fsPath } = resolveSqliteFileTarget(dbPath);
  const existedNonEmptyBeforeOpen =
    !isMemory && fsPath !== null && existsSync(fsPath) && statSync(fsPath).size > 0;
  if (!isMemory && fsPath !== null && !existedNonEmptyBeforeOpen) {
    const recoveryArtifact = hasRecoveryArtifactsBesideDb(fsPath);
    if (recoveryArtifact !== null) {
      throw new Error(
        `Refusing to initialize an empty SQLite database at "${dbPath}": recovery artifact "${recoveryArtifact}" exists. ` +
          "Restore the verified backup or remove the stale recovery artifact before starting.",
      );
    }
  }
  if (!isMemory && fsPath !== null) {
    mkdirSync(dirname(fsPath), { recursive: true });
  }

  const sqlite = new Database(dbPath, { create: true });
  if (!isMemory) {
    sqlite.exec("PRAGMA journal_mode = WAL;");
    sqlite.exec(`PRAGMA wal_autocheckpoint = ${FILE_WAL_AUTOCHECKPOINT_PAGES};`);
    sqlite.exec(`PRAGMA journal_size_limit = ${FILE_JOURNAL_SIZE_LIMIT_BYTES};`);
  }
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  sqlite.exec("PRAGMA synchronous = NORMAL;");
  sqlite.exec("PRAGMA temp_store = MEMORY;");
  // Configurable page cache for file-backed DBs (default 16 MiB); conservative 8 MiB for `:memory:`.
  const cacheSizeKiB = isMemory ? 8_000 : resolveFileCacheSizeKiB(options?.cacheSizeKiB);
  sqlite.exec(`PRAGMA cache_size = -${cacheSizeKiB};`);

  const db = drizzle(sqlite, { schema: sqliteSchema });
  const shouldUseInline =
    options?.migrationsFolder === undefined &&
    (options?.useInlineMigrations === true || !existsSync(DEFAULT_MIGRATIONS_FOLDER));
  const migrationsFolder = options?.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER;

  let preMigrateBackupPath: string | undefined;
  if (!isMemory && options?.backupBeforeMigration === true) {
    const appliedVersion = countAppliedSqliteMigrations(sqlite);
    // A brand-new (missing or zero-byte) database has nothing to preserve: skip the empty v0
    // snapshot, but always hot-backup an existing database that has pending migrations.
    const hasExistingState = existedNonEmptyBeforeOpen || appliedVersion > 0;
    const hasPending = shouldUseInline
      ? hasPendingInlineMigrations(sqlite)
      : hasPendingDiskMigrations(sqlite, migrationsFolder);
    if (hasExistingState && hasPending) {
      const backupDir = options.backupDir ?? join(dirname(resolve(fsPath ?? dbPath)), "backups");
      preMigrateBackupPath = createSqliteHotBackup(
        sqlite,
        backupDir,
        `pre-migrate-v${appliedVersion}`,
      );
    }
  }

  try {
    if (shouldUseInline) {
      applyInlineSqliteMigrations(sqlite);
    } else {
      migrate(db, {
        migrationsFolder,
      });
    }
  } catch (err) {
    if (preMigrateBackupPath && !isMemory) {
      try {
        // SQLite checkpoints and deletes `-wal`/`-shm` on the last connection close unless
        // PERSIST_WAL is set (Linux deletes them, macOS/Bun may leave them). Preserve the complete
        // corrupted file set so `restoreSqliteFromBackupSafe` quarantines it deterministically.
        sqlite.fileControl(SQLITE_FCNTL_PERSIST_WAL, 1);
      } catch (ctrlErr) {
        ignoreExpectedError(ctrlErr, "unsupported_platform");
      }
    }
    try {
      sqlite.close();
    } catch (closeErr) {
      ignoreExpectedError(closeErr, "cleanup_best_effort");
    }
    if (preMigrateBackupPath && !isMemory && fsPath !== null) {
      const restored = restoreSqliteFromBackupSafe(fsPath, preMigrateBackupPath);
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `SQLite migration failed (${reason}); restored pre-migration backup "${restored.restoredFrom}" (quarantined corrupted files in "${restored.corruptedDir}")`,
        { cause: err },
      );
    }
    throw err;
  }

  runStartupForeignKeyDiagnostic(sqlite, fsPath ?? dbPath, options?.onForeignKeyViolations);

  return { sqlite, db };
}
