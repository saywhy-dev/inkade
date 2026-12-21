import {
  applySqlitePragmas,
  runIncrementalVacuum,
  type SqliteExecutor,
  type SqlitePragmaSnapshot,
} from "@inkade/sync-engine/sqlite-adapter";

const MOBILE_SQLITE_BUSY_TIMEOUT_MS = 5_000;
export const MOBILE_SQLITE_CACHE_SIZE_KIB = 8_000;
export const MOBILE_SQLITE_WAL_AUTOCHECKPOINT_PAGES = 1_000;
const MOBILE_SQLITE_DEFAULT_VACUUM_PAGES = 200;
const MOBILE_SQLITE_COMPACT_MIN_INTERVAL_MS = 60_000;

export interface MobileSqliteCompactOptions {
  readonly pages?: number | undefined;
  readonly checkpointMode?: "PASSIVE" | "TRUNCATE" | undefined;
}

export interface MobileSqliteCompactResult {
  readonly vacuumed: boolean;
  readonly checkpointed: boolean;
  readonly busy: boolean;
  readonly walBusy: number;
  readonly walLogPages: number;
  readonly walCheckpointedPages: number;
}

const lastCompactAtByDb = new Map<string, number>();
const compactInFlightByDb = new Set<string>();

function isSqliteTransientCompactError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { readonly code?: unknown }).code)
      : "";
  return (
    code === "SQLITE_BUSY" ||
    code === "SQLITE_LOCKED" ||
    /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked|within a transaction/i.test(
      message,
    )
  );
}

function isClosedDbError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /has been closed|database is closed/i.test(message);
}

function readNumericField(row: Record<string, unknown> | null | undefined, key: string): number {
  if (!row) return 0;
  const val = row[key];
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

/**
 * Applies the cross-platform SQLite connection PRAGMA contract on Mobile (`busy_timeout`,
 * `foreign_keys = ON`, `auto_vacuum = INCREMENTAL`, bounded 8 MiB `cache_size`,
 * `temp_store = MEMORY`, `journal_mode = WAL`, `synchronous = NORMAL`, and `wal_autocheckpoint`).
 */
export async function applyMobileSqlitePragmas(
  executor: SqliteExecutor,
  dbName: string,
): Promise<SqlitePragmaSnapshot | null> {
  try {
    await executor.exec(`PRAGMA busy_timeout = ${MOBILE_SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (error) {
    if (isClosedDbError(error)) throw error;
    console.warn(`[mobile-sync-sqlite] busy_timeout tuning skipped for ${dbName}`, error);
  }

  let snapshot: SqlitePragmaSnapshot | null = null;
  try {
    snapshot = await applySqlitePragmas(executor, {
      journalMode: "WAL",
      synchronous: "NORMAL",
      cacheSizeKiB: MOBILE_SQLITE_CACHE_SIZE_KIB,
      ensureIncrementalVacuumViaVacuum: true,
    });
  } catch (error) {
    if (isClosedDbError(error)) throw error;
    console.warn(
      `[mobile-sync-sqlite] PRAGMA tuning with VACUUM failed for ${dbName}; retrying without VACUUM`,
      error,
    );
    try {
      snapshot = await applySqlitePragmas(executor, {
        journalMode: "WAL",
        synchronous: "NORMAL",
        cacheSizeKiB: MOBILE_SQLITE_CACHE_SIZE_KIB,
        ensureIncrementalVacuumViaVacuum: false,
      });
    } catch (retryError) {
      if (isClosedDbError(retryError)) throw retryError;
      console.warn(`[mobile-sync-sqlite] PRAGMA tuning skipped for ${dbName}`, retryError);
    }
  }

  try {
    await executor.exec(`PRAGMA wal_autocheckpoint = ${MOBILE_SQLITE_WAL_AUTOCHECKPOINT_PAGES};`);
  } catch (error) {
    if (isClosedDbError(error)) throw error;
    console.warn(`[mobile-sync-sqlite] wal_autocheckpoint tuning skipped for ${dbName}`, error);
  }

  return snapshot;
}

/**
 * Runs bounded `incremental_vacuum` followed by a WAL checkpoint outside any write transaction.
 * Tolerates `SQLITE_BUSY` / `SQLITE_LOCKED` without throwing so background compaction never
 * disrupts foreground sync or editor operations.
 */
export async function compactMobileSqliteStore(
  executor: SqliteExecutor,
  options?: MobileSqliteCompactOptions,
): Promise<MobileSqliteCompactResult> {
  const pages = options?.pages ?? MOBILE_SQLITE_DEFAULT_VACUUM_PAGES;
  const mode = options?.checkpointMode === "TRUNCATE" ? "TRUNCATE" : "PASSIVE";
  let vacuumed = false;
  let checkpointed = false;
  let busy = false;
  let walBusy = 0;
  let walLogPages = 0;
  let walCheckpointedPages = 0;

  try {
    await runIncrementalVacuum(executor, pages);
    vacuumed = true;
  } catch (error) {
    if (!isSqliteTransientCompactError(error)) {
      throw error;
    }
    busy = true;
  }

  try {
    const row = await executor.get<Record<string, unknown>>(`PRAGMA wal_checkpoint(${mode});`);
    walBusy = readNumericField(row, "busy");
    walLogPages = readNumericField(row, "log");
    walCheckpointedPages = readNumericField(row, "checkpointed");
    if (walBusy > 0) {
      busy = true;
    } else {
      checkpointed = true;
    }
  } catch (error) {
    if (!isSqliteTransientCompactError(error)) {
      throw error;
    }
    busy = true;
  }

  return { vacuumed, checkpointed, busy, walBusy, walLogPages, walCheckpointedPages };
}

export async function runThrottledMobileSqliteCompact(
  dbName: string,
  executor: SqliteExecutor,
  options?: MobileSqliteCompactOptions & {
    readonly throttled?: boolean | undefined;
    readonly minIntervalMs?: number | undefined;
    readonly now?: (() => number) | undefined;
  },
): Promise<MobileSqliteCompactResult | null> {
  if (compactInFlightByDb.has(dbName)) {
    return null;
  }
  const nowMs = (options?.now ?? Date.now)();
  const minIntervalMs = options?.minIntervalMs ?? MOBILE_SQLITE_COMPACT_MIN_INTERVAL_MS;
  if (options?.throttled) {
    const lastAt = lastCompactAtByDb.get(dbName);
    if (lastAt !== undefined && nowMs - lastAt < minIntervalMs) {
      return null;
    }
  }
  compactInFlightByDb.add(dbName);
  try {
    const result = await compactMobileSqliteStore(executor, options);
    if (!result.busy && (result.vacuumed || result.checkpointed)) {
      lastCompactAtByDb.set(dbName, nowMs);
    }
    return result;
  } finally {
    compactInFlightByDb.delete(dbName);
  }
}

export function clearMobileSqliteCompactState(dbName?: string): void {
  if (dbName === undefined) {
    lastCompactAtByDb.clear();
    compactInFlightByDb.clear();
    return;
  }
  lastCompactAtByDb.delete(dbName);
  compactInFlightByDb.delete(dbName);
}
