import type { Database } from "bun:sqlite";
import { existsSync, rmSync, statSync } from "node:fs";
import { ignoreExpectedError, InkadeError } from "@inkade/core";
import type { ServerLogger } from "../logger.ts";

const EXCLUSIVE_LOCK_PROBE_TIMEOUT_MS = 250;
// SQLite `SQLITE_FCNTL_PERSIST_WAL` (opcode 10) keeps `-wal`/`-shm` on disk when the last
// connection closes (Linux otherwise unlinks them on close), matching `packages/db/src/client.ts`.
const SQLITE_FCNTL_PERSIST_WAL = 10;

export interface CloseOwnedSqliteOptions {
  /**
   * Litestream/replication mode: keep the database in WAL mode and leave `-wal`/`-shm` on disk so
   * an external sidecar can keep tailing the log after this process exits.
   */
  readonly skipWalCleanup?: boolean | undefined;
}

/**
 * Resolves `INKADE_SQLITE_WAL_CLEANUP` (default `true`, i.e. full shutdown cleanup).
 *
 * Only an explicit `false`/`0` opts out; unknown values fail closed at startup instead of silently
 * guessing, so a typo can never leave a Litestream-replicated database on a `DELETE` journal with
 * its WAL already unlinked.
 */
export function resolveSkipWalCleanupFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const raw = env.INKADE_SQLITE_WAL_CLEANUP?.trim().toLowerCase();
  if (raw === undefined || raw.length === 0) return false;
  if (raw === "true" || raw === "1") return false;
  if (raw === "false" || raw === "0") return true;
  throw new InkadeError(
    "VALIDATION_ERROR",
    'INKADE_SQLITE_WAL_CLEANUP must be "true", "false", "1", or "0"',
  );
}

/**
 * Litestream tails `<db>-wal`, so shutdown must neither switch the journal mode back to `DELETE`
 * nor unlink the sidecars: a PASSIVE checkpoint folds committed frames into the database without
 * truncating the log, and `close()` preserves WAL mode for the replicator.
 */
function closeKeepingWal(sqlite: Database, logger: ServerLogger): void {
  try {
    sqlite.query("PRAGMA wal_checkpoint(PASSIVE);").get();
  } catch (err) {
    logger.warn({ err }, "Best-effort passive SQLite WAL checkpoint failed during close");
  }
  try {
    sqlite.fileControl(SQLITE_FCNTL_PERSIST_WAL, 1);
  } catch (ctrlErr) {
    ignoreExpectedError(ctrlErr, "unsupported_platform");
  }
  sqlite.close();
}

/**
 * Proves this connection really holds exclusive SQLite access right now.
 *
 * `PRAGMA journal_mode = DELETE` is **not** such a proof: SQLite happily switches a WAL database
 * out of WAL mode while other connections exist but hold no lock, so the previous guard could
 * classify a shared database as exclusively closed. A short `locking_mode = EXCLUSIVE` +
 * `BEGIN EXCLUSIVE` probe is a genuine lock request: it fails with `SQLITE_BUSY` when another
 * connection holds a conflicting lock (active reader/writer), and it never blocks longer than the
 * probe timeout thanks to a temporarily lowered `busy_timeout`.
 */
function probeExclusiveSqliteAccess(sqlite: Database, logger: ServerLogger): boolean {
  const previousBusyTimeout = readSqliteBusyTimeout(sqlite);

  let acquired = false;
  try {
    sqlite.exec(`PRAGMA busy_timeout = ${EXCLUSIVE_LOCK_PROBE_TIMEOUT_MS};`);
    sqlite.exec("PRAGMA locking_mode = EXCLUSIVE;");
    sqlite.exec("BEGIN EXCLUSIVE;");
    sqlite.exec("COMMIT;");
    acquired = true;
  } catch (err) {
    try {
      sqlite.exec("ROLLBACK;");
    } catch (rollbackErr) {
      ignoreExpectedError(rollbackErr, "cleanup_best_effort");
    }
    logger.warn({ err }, "SQLite exclusive-lock probe failed; assuming a shared database");
  } finally {
    try {
      sqlite.exec("PRAGMA locking_mode = NORMAL;");
    } catch (resetErr) {
      ignoreExpectedError(resetErr, "cleanup_best_effort");
    }
    try {
      sqlite.exec(`PRAGMA busy_timeout = ${previousBusyTimeout};`);
    } catch (restoreErr) {
      ignoreExpectedError(restoreErr, "cleanup_best_effort");
    }
    try {
      // Exclusive-mode locks are only dropped at the end of a transaction, and `close()` may not
      // release them when a statement cache entry is still alive. One empty transaction after the
      // mode reset guarantees the lock never outlives the probe.
      sqlite.exec("BEGIN IMMEDIATE;");
      sqlite.exec("COMMIT;");
    } catch (releaseErr) {
      ignoreExpectedError(releaseErr, "cleanup_best_effort");
    }
  }
  return acquired;
}

function readSqliteBusyTimeout(sqlite: Database): number {
  try {
    const row = sqlite.query<{ readonly timeout: number }, []>("PRAGMA busy_timeout;").get();
    return typeof row?.timeout === "number" && row.timeout > 0 ? row.timeout : 5_000;
  } catch (err) {
    ignoreExpectedError(err, "unsupported_platform");
    return 5_000;
  }
}

export function closeOwnedSqliteCleanly(
  sqlite: Database,
  dbPath: string,
  logger: ServerLogger,
  options: CloseOwnedSqliteOptions = {},
): void {
  let verifiedEmptyWalExit = false;
  if (!dbPath || dbPath === ":memory:") {
    sqlite.close();
    return;
  }

  if (options.skipWalCleanup === true) {
    closeKeepingWal(sqlite, logger);
    return;
  }

  const previousBusyTimeout = readSqliteBusyTimeout(sqlite);
  // Shutdown must never block for the full production busy timeout when a peer holds a lock: a
  // busy database simply means "ownership not proven", so the sidecars are left in place.
  try {
    sqlite.exec(`PRAGMA busy_timeout = ${EXCLUSIVE_LOCK_PROBE_TIMEOUT_MS};`);
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }

  try {
    const checkpoint = sqlite
      .query<{ readonly busy: number; readonly log: number; readonly checkpointed: number }, []>(
        "PRAGMA wal_checkpoint(TRUNCATE);",
      )
      .get();
    const checkpointClearedWal = checkpoint?.busy === 0 && checkpoint.log === 0;
    // Only a real exclusive-lock acquisition counts as proof of sole ownership; the journal-mode
    // switch below is *cleanup*, never evidence.
    if (checkpointClearedWal && probeExclusiveSqliteAccess(sqlite, logger)) {
      // Leaving WAL mode lets SQLite itself retire the -wal/-shm sidecars while this handle (whose
      // statement cache may still be alive) is the only writer, so no file is unlinked underneath a
      // live connection.
      try {
        sqlite.query<{ readonly journal_mode: string }, []>("PRAGMA journal_mode = DELETE;").get();
      } catch (err) {
        logger.warn({ err }, "Best-effort SQLite journal-mode cleanup failed during close");
      }
      const walPath = `${dbPath}-wal`;
      verifiedEmptyWalExit = !existsSync(walPath) || statSync(walPath).size === 0;
    }
  } catch (err) {
    logger.warn({ err }, "Best-effort SQLite WAL checkpoint failed during close");
  } finally {
    try {
      sqlite.exec(`PRAGMA busy_timeout = ${previousBusyTimeout};`);
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
  }
  sqlite.close();

  if (!verifiedEmptyWalExit) return;
  const walPath = `${dbPath}-wal`;
  const shmPath = `${dbPath}-shm`;
  try {
    if (existsSync(walPath) && statSync(walPath).size > 0) return;
    rmSync(walPath, { force: true });
    rmSync(shmPath, { force: true });
  } catch (err) {
    logger.warn({ err, dbPath }, "Best-effort empty WAL/SHM sidecar cleanup failed during close");
  }
}

