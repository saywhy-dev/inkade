import type { Database } from "bun:sqlite";
import { existsSync, rmSync, statSync } from "node:fs";
import type { ServerLogger } from "../logger.ts";

const EXCLUSIVE_LOCK_PROBE_TIMEOUT_MS = 250;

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
  let previousBusyTimeout = 5_000;
  try {
    const row = sqlite
      .query<{ readonly timeout: number }, []>("PRAGMA busy_timeout;")
      .get();
    if (typeof row?.timeout === "number" && row.timeout > 0) {
      previousBusyTimeout = row.timeout;
    }
  } catch {
    // intentional-fallback: unreadable busy_timeout keeps the conservative default
  }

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
    } catch {
      // intentional-fallback: no transaction to roll back
    }
    logger.warn({ err }, "SQLite exclusive-lock probe failed; assuming a shared database");
  } finally {
    try {
      sqlite.exec("PRAGMA locking_mode = NORMAL;");
    } catch {
      // intentional-fallback: locking_mode reset is best-effort during teardown
    }
    try {
      sqlite.exec(`PRAGMA busy_timeout = ${previousBusyTimeout};`);
    } catch {
      // intentional-fallback: busy_timeout restore is best-effort during teardown
    }
    try {
      // Exclusive-mode locks are only dropped at the end of a transaction, and `close()` may not
      // release them when a statement cache entry is still alive. One empty transaction after the
      // mode reset guarantees the lock never outlives the probe.
      sqlite.exec("BEGIN IMMEDIATE;");
      sqlite.exec("COMMIT;");
    } catch {
      // intentional-fallback: releasing the probe lock is best-effort during teardown
    }
  }
  return acquired;
}

function readSqliteBusyTimeout(sqlite: Database): number {
  try {
    const row = sqlite.query<{ readonly timeout: number }, []>("PRAGMA busy_timeout;").get();
    return typeof row?.timeout === "number" && row.timeout > 0 ? row.timeout : 5_000;
  } catch {
    // intentional-fallback: unreadable busy_timeout keeps the conservative default
    return 5_000;
  }
}

export function closeOwnedSqliteCleanly(sqlite: Database, dbPath: string, logger: ServerLogger): void {
  let verifiedEmptyWalExit = false;
  if (!dbPath || dbPath === ":memory:") {
    sqlite.close();
    return;
  }

  const previousBusyTimeout = readSqliteBusyTimeout(sqlite);
  // Shutdown must never block for the full production busy timeout when a peer holds a lock: a
  // busy database simply means "ownership not proven", so the sidecars are left in place.
  try {
    sqlite.exec(`PRAGMA busy_timeout = ${EXCLUSIVE_LOCK_PROBE_TIMEOUT_MS};`);
  } catch {
    // intentional-fallback: best-effort timeout tightening during teardown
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
    } catch {
      // intentional-fallback: best-effort timeout restore during teardown
    }
  }
  sqlite.close();

  if (!verifiedEmptyWalExit || !dbPath || dbPath === ":memory:") return;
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

