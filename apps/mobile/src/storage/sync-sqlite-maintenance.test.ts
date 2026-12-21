import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureSqliteSyncSchema,
  readSqlitePragmaSnapshot,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";
import {
  applyMobileSqlitePragmas,
  clearMobileSqliteCompactState,
  compactMobileSqliteStore,
  MOBILE_SQLITE_CACHE_SIZE_KIB,
  MOBILE_SQLITE_WAL_AUTOCHECKPOINT_PAGES,
  runThrottledMobileSqliteCompact,
} from "./sync-sqlite-maintenance.ts";
import {
  createExpoSqliteExecutor,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteStatementTarget,
} from "./sync-sqlite-store.ts";

function wrapBunDbAsExpo(db: Database): ExpoSqliteDatabaseLike {
  const target: ExpoSqliteStatementTarget = {
    execAsync: (sql) => {
      db.exec(sql);
      return Promise.resolve();
    },
    runAsync: (sql, params) => {
      const res = db.query(sql).run(...params);
      return Promise.resolve({ changes: res.changes, lastInsertRowId: Number(res.lastInsertRowid) });
    },
    getFirstAsync: <T>(sql: string, params: ExpoSqliteBindValue[]) =>
      Promise.resolve((db.query(sql).get(...params) as T | undefined) ?? null),
    getAllAsync: <T>(sql: string, params: ExpoSqliteBindValue[]) =>
      Promise.resolve(db.query(sql).all(...params) as T[]),
  };
  return {
    ...target,
    async withExclusiveTransactionAsync(task) {
      db.exec("BEGIN IMMEDIATE");
      try {
        await task(target);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    closeAsync: () => {
      db.close();
      return Promise.resolve();
    },
  };
}

function readPragmaNumber(row: Record<string, unknown> | null | undefined): number {
  if (!row) return 0;
  const val = Object.values(row)[0];
  return typeof val === "number" ? val : 0;
}

describe("@inkade/mobile sync-sqlite-maintenance", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("applyMobileSqlitePragmas applies full cross-platform PRAGMA contract on a real file SQLite DB", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-mobile-pragma-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "mobile-sync.db");
    using db = new Database(dbPath);
    const executor = createExpoSqliteExecutor(wrapBunDbAsExpo(db));

    // Create a legacy table first to verify auto_vacuum transitions NONE -> INCREMENTAL via VACUUM.
    await executor.exec("CREATE TABLE legacy_probe (id INTEGER PRIMARY KEY, body TEXT);");
    await executor.run("INSERT INTO legacy_probe (body) VALUES (?);", ["seed"]);

    const snapshot = await applyMobileSqlitePragmas(executor, "mobile-sync.db");
    const verified = await readSqlitePragmaSnapshot(executor);
    const walAutocheckpoint = readPragmaNumber(
      await executor.get<Record<string, unknown>>("PRAGMA wal_autocheckpoint;"),
    );

    expect(snapshot).toEqual(verified);
    expect(verified.foreignKeys).toBe(1);
    expect(verified.autoVacuum).toBe(2);
    expect(verified.cacheSize).toBe(-MOBILE_SQLITE_CACHE_SIZE_KIB);
    expect(verified.tempStore).toBe(2);
    expect(verified.journalMode.toLowerCase()).toBe("wal");
    expect(verified.synchronous).toBe(1);
    expect(walAutocheckpoint).toBe(MOBILE_SQLITE_WAL_AUTOCHECKPOINT_PAGES);
  });

  test("compactMobileSqliteStore runs incremental_vacuum to reduce freelist_count and triggers WAL checkpoint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-mobile-compact-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "mobile-compact.db");
    using db = new Database(dbPath);
    const executor = createExpoSqliteExecutor(wrapBunDbAsExpo(db));

    await applyMobileSqlitePragmas(executor, "mobile-compact.db");
    await ensureSqliteSyncSchema(executor);

    // Insert large payloads and delete them to generate free pages in the DB and WAL frames.
    const largeText = "x".repeat(4096);
    await executor.exec("CREATE TABLE bulk_tmp (id INTEGER PRIMARY KEY, payload TEXT);");
    await executor.transaction?.(async (tx) => {
      for (let i = 0; i < 80; i += 1) {
        await tx.run("INSERT INTO bulk_tmp (payload) VALUES (?);", [largeText]);
      }
    });
    await executor.run("DELETE FROM bulk_tmp;");

    const beforeFreelist = readPragmaNumber(
      await executor.get<Record<string, unknown>>("PRAGMA freelist_count;"),
    );
    expect(beforeFreelist).toBeGreaterThan(0);

    const result = await compactMobileSqliteStore(executor, {
      pages: 200,
      checkpointMode: "TRUNCATE",
    });
    const afterFreelist = readPragmaNumber(
      await executor.get<Record<string, unknown>>("PRAGMA freelist_count;"),
    );

    expect(result.vacuumed).toBe(true);
    expect(result.checkpointed).toBe(true);
    expect(result.busy).toBe(false);
    expect(afterFreelist).toBeLessThan(beforeFreelist);
  });

  test("compactMobileSqliteStore handles SQLITE_BUSY gracefully without throwing", async () => {
    const seenSql: string[] = [];
    const busyExecutor: SqliteExecutor = {
      exec: (sql) => {
        seenSql.push(sql);
        if (sql.includes("incremental_vacuum")) {
          return Promise.reject(new Error("SQLITE_BUSY: database is locked"));
        }
        return Promise.resolve();
      },
      run: () => Promise.resolve({ changes: 0, lastInsertRowid: 0 }),
      get: <T = Record<string, unknown>>(sql: string): Promise<T | null> => {
        seenSql.push(sql);
        if (sql.includes("wal_checkpoint")) {
          return Promise.reject(new Error("database is locked"));
        }
        return Promise.resolve(null);
      },
      all: () => Promise.resolve([]),
    };

    const result = await compactMobileSqliteStore(busyExecutor, {
      pages: 100,
      checkpointMode: "PASSIVE",
    });

    expect(result.vacuumed).toBe(false);
    expect(result.checkpointed).toBe(false);
    expect(result.busy).toBe(true);
    expect(seenSql.some((s) => s.includes("incremental_vacuum(100)"))).toBe(true);
    expect(seenSql.some((s) => s.includes("wal_checkpoint(PASSIVE)"))).toBe(true);
  });

  test("runThrottledMobileSqliteCompact tolerates within-transaction error without consuming throttle window", async () => {
    const dbName = "mobile-tx-race.db";
    clearMobileSqliteCompactState(dbName);
    let failFirst = true;
    let nowMs = 1_000_000;
    const executor: SqliteExecutor = {
      exec: (sql) => {
        if (failFirst && sql.includes("incremental_vacuum")) {
          failFirst = false;
          return Promise.reject(new Error("cannot incremental_vacuum from within a transaction"));
        }
        return Promise.resolve();
      },
      run: () => Promise.resolve({ changes: 0, lastInsertRowid: 0 }),
      get: <T = Record<string, unknown>>(): Promise<T | null> => Promise.resolve(null),
      all: () => Promise.resolve([]),
    };

    const first = await runThrottledMobileSqliteCompact(dbName, executor, {
      throttled: true,
      minIntervalMs: 60_000,
      now: () => nowMs,
    });
    expect(first).not.toBeNull();
    expect(first?.vacuumed).toBe(false);
    expect(first?.busy).toBe(true);

    // Retry immediately (+1s < 60s): must NOT be throttled and must succeed now.
    nowMs += 1_000;
    const second = await runThrottledMobileSqliteCompact(dbName, executor, {
      throttled: true,
      minIntervalMs: 60_000,
      now: () => nowMs,
    });
    expect(second).not.toBeNull();
    expect(second?.vacuumed).toBe(true);
    expect(second?.checkpointed).toBe(true);
    expect(second?.busy).toBe(false);

    // Subsequent call within 60s IS throttled after a real successful compact.
    nowMs += 1_000;
    const third = await runThrottledMobileSqliteCompact(dbName, executor, {
      throttled: true,
      minIntervalMs: 60_000,
      now: () => nowMs,
    });
    expect(third).toBeNull();
    clearMobileSqliteCompactState(dbName);
  });
});
