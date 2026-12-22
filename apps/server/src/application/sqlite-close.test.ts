import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerLogger } from "../logger.ts";
import { closeOwnedSqliteCleanly, resolveSkipWalCleanupFromEnv } from "./sqlite-close.ts";

function createSilentTestLogger() {
  const warnings: Array<{ readonly obj: unknown; readonly msg: string | undefined }> = [];
  const noop = () => undefined;
  const logger = {
    level: "warn",
    fatal: noop,
    error: noop,
    warn: (obj: unknown, msg?: string) => {
      warnings.push({ obj, msg });
    },
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    child: () => logger,
  } as unknown as ServerLogger;
  return { logger, warnings };
}

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "inkade-sqlite-close-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("closeOwnedSqliteCleanly", () => {
  test("keeps WAL mode and both sidecars when skipWalCleanup is requested for Litestream", () => {
    withTempDir((dir) => {
      const dbPath = join(dir, "replicated.db");
      const { logger, warnings } = createSilentTestLogger();
      const db = new Database(dbPath, { create: true });
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);");
      db.exec("INSERT INTO items (name) VALUES ('replicated');");
      expect(existsSync(`${dbPath}-wal`)).toBe(true);

      closeOwnedSqliteCleanly(db, dbPath, logger, { skipWalCleanup: true });

      expect(warnings).toHaveLength(0);
      // A Litestream replicator tails the journal: neither sidecar may be retired, and the journal
      // mode must never fall back to DELETE behind the replicator's back.
      expect(existsSync(`${dbPath}-wal`)).toBe(true);
      expect(existsSync(`${dbPath}-shm`)).toBe(true);
      expect(() => db.query("SELECT 1").get()).toThrow();

      const reopened = new Database(dbPath, { readonly: true });
      try {
        expect(reopened.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
        expect(reopened.query<{ count: number }, []>("SELECT count(*) AS count FROM items").get()?.count).toBe(1);
      } finally {
        reopened.close();
      }
    });
  });

  test("skipWalCleanup only issues a best-effort PASSIVE checkpoint and survives checkpoint errors", () => {
    withTempDir((dir) => {
      const dbPath = join(dir, "passive.db");
      writeFileSync(dbPath, "");
      const { logger, warnings } = createSilentTestLogger();
      const queries: string[] = [];
      let closed = false;
      const fakeDb = {
        exec: () => undefined,
        query: (sql: string) => {
          queries.push(sql);
          return {
            get: () => {
              throw new Error("checkpoint unavailable");
            },
          };
        },
        close: () => {
          closed = true;
        },
      } as unknown as Database;

      closeOwnedSqliteCleanly(fakeDb, dbPath, logger, { skipWalCleanup: true });

      expect(closed).toBe(true);
      expect(queries).toEqual(["PRAGMA wal_checkpoint(PASSIVE);"]);
      expect(warnings.some((w) => String(w.msg).includes("passive SQLite WAL checkpoint failed"))).toBe(true);
      expect(existsSync(dbPath)).toBe(true);
    });
  });

  test("closes :memory: and empty dbPath handles immediately without warning", () => {
    const { logger, warnings } = createSilentTestLogger();
    const mem = new Database(":memory:");
    closeOwnedSqliteCleanly(mem, ":memory:", logger);
    expect(() => mem.query("SELECT 1").get()).toThrow();

    const emptyPathDb = new Database(":memory:");
    closeOwnedSqliteCleanly(emptyPathDb, "", logger);
    expect(() => emptyPathDb.query("SELECT 1").get()).toThrow();
    expect(warnings).toHaveLength(0);
  });

  test("retires WAL/SHM sidecars when connection proves exclusive ownership", () => {
    withTempDir((dir) => {
      const dbPath = join(dir, "owned.db");
      const { logger, warnings } = createSilentTestLogger();
      const db = new Database(dbPath, { create: true });
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);");
      db.exec("INSERT INTO items (name) VALUES ('one');");

      closeOwnedSqliteCleanly(db, dbPath, logger);

      expect(warnings).toHaveLength(0);
      expect(existsSync(dbPath)).toBe(true);
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
      expect(existsSync(`${dbPath}-shm`)).toBe(false);

      const reopened = new Database(dbPath, { readonly: true });
      try {
        expect(reopened.query<{ count: number }, []>("SELECT count(*) AS count FROM items").get()?.count).toBe(1);
        expect(reopened.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("delete");
      } finally {
        reopened.close();
      }
    });
  });

  test("keeps sidecars when a peer connection holds an active write lock", () => {
    withTempDir((dir) => {
      const dbPath = join(dir, "shared.db");
      const { logger, warnings } = createSilentTestLogger();
      const owner = new Database(dbPath, { create: true });
      owner.exec("PRAGMA journal_mode = WAL;");
      owner.exec("PRAGMA busy_timeout = 1234;");
      owner.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);");
      owner.exec("INSERT INTO items (name) VALUES ('seed');");

      const peer = new Database(dbPath);
      peer.exec("PRAGMA busy_timeout = 5000;");
      peer.exec("BEGIN IMMEDIATE;");
      peer.exec("INSERT INTO items (name) VALUES ('peer-row');");

      try {
        closeOwnedSqliteCleanly(owner, dbPath, logger);
        expect(existsSync(`${dbPath}-wal`)).toBe(true);
        expect(warnings).toHaveLength(0);
        expect(peer.query<{ count: number }, []>("SELECT count(*) AS count FROM items").get()?.count).toBe(2);
        peer.exec("COMMIT;");
      } finally {
        peer.close();
      }
    });
  });

  test("keeps non-empty WAL sidecar untouched if another writer writes after close check", () => {
    withTempDir((dir) => {
      const dbPath = join(dir, "wal-present.db");
      const { logger } = createSilentTestLogger();
      const db = new Database(dbPath, { create: true });
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA busy_timeout = 2000;");
      db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);");
      db.exec("INSERT INTO notes (body) VALUES ('hello');");

      // A reader prevents wal_checkpoint(TRUNCATE) from clearing the WAL.
      const reader = new Database(dbPath);
      reader.exec("BEGIN;");
      reader.query("SELECT * FROM notes").all();

      try {
        closeOwnedSqliteCleanly(db, dbPath, logger);
        expect(existsSync(`${dbPath}-wal`)).toBe(true);
      } finally {
        reader.exec("COMMIT;");
        reader.close();
      }
    });
  });

  test("logs warning and leaves database intact when sqlite.exec throws on unreadable path or non-db WAL", () => {
    withTempDir((dir) => {
      const dbPath = join(dir, "corrupt-wal.db");
      const { logger } = createSilentTestLogger();
      const db = new Database(dbPath, { create: true });
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY);");
      db.exec("INSERT INTO t (id) VALUES (1);");
      writeFileSync(`${dbPath}-wal`, Buffer.alloc(16, 1));
      closeOwnedSqliteCleanly(db, dbPath, logger);
      expect(existsSync(dbPath)).toBe(true);
    });
  });

  test("readSqliteBusyTimeout falls back to 5000 on zero/non-numeric/throwing PRAGMA and logs exclusive probe failures", () => {
    withTempDir((dir) => {
      const dbPath = join(dir, "mock-probe.db");
      writeFileSync(dbPath, "");
      writeFileSync(`${dbPath}-wal`, Buffer.alloc(0));
      const { logger, warnings } = createSilentTestLogger();
      const execs: string[] = [];
      let closed = false;
      const fakeDb = {
        exec: (sql: string) => {
          execs.push(sql);
          if (sql === "BEGIN EXCLUSIVE;") throw new Error("SQLITE_BUSY");
        },
        query: (sql: string) => ({
          get: () => {
            if (sql === "PRAGMA busy_timeout;") return { timeout: 0 };
            if (sql === "PRAGMA wal_checkpoint(TRUNCATE);") return { busy: 0, log: 0, checkpointed: 0 };
            return null;
          },
        }),
        close: () => {
          closed = true;
        },
      } as unknown as Database;

      closeOwnedSqliteCleanly(fakeDb, dbPath, logger);
      expect(closed).toBe(true);
      expect(execs).toContain("PRAGMA busy_timeout = 5000;");
      expect(execs).toContain("ROLLBACK;");
      expect(execs).toContain("PRAGMA locking_mode = NORMAL;");
      expect(warnings.some((w) => String(w.msg).includes("exclusive-lock probe failed"))).toBe(true);
      // Ownership was not proven, so the empty WAL sidecar must not be removed.
      expect(existsSync(`${dbPath}-wal`)).toBe(true);
    });
  });

  test("handles busy_timeout query throw, checkpoint busy=1 with log=0, journal_mode throw, and WAL growth after checkpoint", () => {
    withTempDir((dir) => {
      const dbPath = join(dir, "mock-edges.db");
      writeFileSync(dbPath, "");
      writeFileSync(`${dbPath}-wal`, Buffer.alloc(0));
      const { logger, warnings } = createSilentTestLogger();
      const execs: string[] = [];

      // Case 1: busy=1, log=0 must NOT be treated as cleared WAL.
      const busyDb = {
        exec: (sql: string) => execs.push(sql),
        query: (sql: string) => ({
          get: () => {
            if (sql === "PRAGMA busy_timeout;") throw new Error("unsupported pragma");
            if (sql === "PRAGMA wal_checkpoint(TRUNCATE);") return { busy: 1, log: 0, checkpointed: 0 };
            return null;
          },
        }),
        close: () => undefined,
      } as unknown as Database;
      closeOwnedSqliteCleanly(busyDb, dbPath, logger);
      expect(execs).not.toContain("PRAGMA locking_mode = EXCLUSIVE;");
      expect(execs).toContain("PRAGMA busy_timeout = 5000;");
      expect(existsSync(`${dbPath}-wal`)).toBe(true);

      // Case 2: exclusive probe succeeds, journal_mode throws -> warning logged, empty WAL still retired.
      const jmThrowDb = {
        exec: () => undefined,
        query: (sql: string) => ({
          get: () => {
            if (sql === "PRAGMA busy_timeout;") return { timeout: 2500 };
            if (sql === "PRAGMA wal_checkpoint(TRUNCATE);") return { busy: 0, log: 0, checkpointed: 0 };
            if (sql === "PRAGMA journal_mode = DELETE;") throw new Error("readonly journal");
            return null;
          },
        }),
        close: () => undefined,
      } as unknown as Database;
      closeOwnedSqliteCleanly(jmThrowDb, dbPath, logger);
      expect(warnings.some((w) => String(w.msg).includes("journal-mode cleanup failed"))).toBe(true);
      expect(existsSync(`${dbPath}-wal`)).toBe(false);

      // Case 3: WAL becomes non-empty between probe and close -> rmSync skipped.
      const grownPath = join(dir, "grown.db");
      writeFileSync(grownPath, "");
      const grownDb = {
        exec: () => undefined,
        query: (sql: string) => ({
          get: () => {
            if (sql === "PRAGMA busy_timeout;") return { timeout: 2500 };
            if (sql === "PRAGMA wal_checkpoint(TRUNCATE);") return { busy: 0, log: 0, checkpointed: 0 };
            return { journal_mode: "delete" };
          },
        }),
        close: () => {
          writeFileSync(`${grownPath}-wal`, Buffer.alloc(12, 7));
        },
      } as unknown as Database;
      closeOwnedSqliteCleanly(grownDb, grownPath, logger);
      expect(existsSync(`${grownPath}-wal`)).toBe(true);

      // Case 4: busy=0, log=1 must NOT be treated as cleared WAL.
      const logNonZeroDb = {
        exec: (sql: string) => execs.push(sql),
        query: (sql: string) => ({
          get: () => {
            if (sql === "PRAGMA busy_timeout;") return { timeout: 2500 };
            if (sql === "PRAGMA wal_checkpoint(TRUNCATE);") return { busy: 0, log: 1, checkpointed: 0 };
            return null;
          },
        }),
        close: () => undefined,
      } as unknown as Database;
      execs.length = 0;
      closeOwnedSqliteCleanly(logNonZeroDb, grownPath, logger);
      expect(execs).not.toContain("PRAGMA locking_mode = EXCLUSIVE;");
    });
  });
});

describe("resolveSkipWalCleanupFromEnv", () => {
  test("defaults to full shutdown cleanup and accepts explicit true/1", () => {
    expect(resolveSkipWalCleanupFromEnv({})).toBe(false);
    expect(resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: "" })).toBe(false);
    expect(resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: "  " })).toBe(false);
    expect(resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: "true" })).toBe(false);
    expect(resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: " TRUE " })).toBe(false);
    expect(resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: "1" })).toBe(false);
  });

  test("opts out only for an explicit false/0 (Litestream sidecar)", () => {
    expect(resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: "false" })).toBe(true);
    expect(resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: " False " })).toBe(true);
    expect(resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: "0" })).toBe(true);
  });

  test("fails closed on unknown values instead of guessing", () => {
    for (const raw of ["yes", "no", "off", "2", "-1", "tru"]) {
      expect(() => resolveSkipWalCleanupFromEnv({ INKADE_SQLITE_WAL_CLEANUP: raw })).toThrow(
        'INKADE_SQLITE_WAL_CLEANUP must be "true", "false", "1", or "0"',
      );
    }
  });
});
