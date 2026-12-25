import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import {
  createInkadeDbKernel,
  type InkadeDbKernel,
  type InkadeSqliteDb,
} from "@inkade/db";

const MEMORY_DB_PREFIX = "file::memory:";

/**
 * Returns true when `dbPath` identifies an in-memory SQLite database (cannot be reopened via a
 * separate read-only file connection).
 */
function isInMemorySqlitePath(dbPath: string | undefined): boolean {
  if (dbPath === undefined) return true;
  const trimmed = dbPath.trim();
  return trimmed.length === 0 || trimmed === ":memory:" || trimmed.startsWith(MEMORY_DB_PREFIX);
}

function resolveSnapshotDbPath(
  primaryKernel: InkadeDbKernel,
  explicitDbPath: string | undefined,
): string | null {
  const kernelFilename = primaryKernel.sqlite?.filename;
  if (typeof kernelFilename === "string" && kernelFilename.length > 0) {
    if (isInMemorySqlitePath(kernelFilename)) return null;
    return existsSync(kernelFilename) ? kernelFilename : null;
  }
  if (isInMemorySqlitePath(explicitDbPath)) return null;
  if (explicitDbPath !== undefined && existsSync(explicitDbPath)) {
    return explicitDbPath;
  }
  return null;
}

type DynamicConstructor = new (...args: readonly unknown[]) => unknown;

function isConstructable(value: unknown): value is DynamicConstructor {
  return typeof value === "function";
}

function readOwnField(target: object, key: string): unknown {
  const desc = Object.getOwnPropertyDescriptor(target, key);
  return desc ? (desc.value as unknown) : undefined;
}

function readProtoConstructor(target: object): DynamicConstructor | null {
  const proto = Object.getPrototypeOf(target) as object | null;
  if (!proto) return null;
  const ctor = readOwnField(proto, "constructor");
  return isConstructable(ctor) ? ctor : null;
}

function isInkadeSqliteDb(value: unknown): value is InkadeSqliteDb {
  return (
    typeof value === "object" &&
    value !== null &&
    "select" in value &&
    "query" in value &&
    "session" in value
  );
}

/**
 * Clones the Drizzle `BunSQLiteDatabase` wrapper over an independent read-only `bun:sqlite`
 * handle without importing `drizzle-orm` directly inside `apps/server`.
 */
function buildReadonlyDrizzleDb(
  primaryDb: InkadeSqliteDb,
  roSqlite: Database,
): InkadeSqliteDb | null {
  const dbCtor = readProtoConstructor(primaryDb);
  const dialect = readOwnField(primaryDb, "dialect");
  const baseSession = readOwnField(primaryDb, "session");
  if (!dbCtor || typeof baseSession !== "object" || baseSession === null) {
    return null;
  }
  const sessionCtor = readProtoConstructor(baseSession);
  if (!sessionCtor) return null;
  const schema = readOwnField(baseSession, "schema");
  const logger = readOwnField(baseSession, "logger");
  const roSession: unknown = new sessionCtor(roSqlite, dialect, schema, { logger });
  const roDb: unknown = new dbCtor("sync", dialect, roSession, schema);
  if (!isInkadeSqliteDb(roDb)) return null;
  Object.defineProperty(roDb, "$client", {
    value: roSqlite,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return roDb;
}

/**
 * Runs Phase 1 workspace export DB planning inside an isolated read-only SQLite WAL snapshot
 * (`BEGIN DEFERRED` anchored with a read query), closing the snapshot handle immediately in
 * `finally` before Phase 2 streaming attachment/ZIP I/O begins so WAL checkpoints are never held.
 *
 * Falls back cleanly to `primaryKernel` for `:memory:` databases or active caller transactions.
 */
export async function withReadonlyWalSnapshot<T>(
  primaryKernel: InkadeDbKernel,
  explicitDbPath: string | undefined,
  fn: (snapshotKernel: InkadeDbKernel) => Promise<T>,
): Promise<T> {
  if (primaryKernel.tx.isInTransaction()) {
    return await fn(primaryKernel);
  }
  const snapshotPath = resolveSnapshotDbPath(primaryKernel, explicitDbPath);
  if (snapshotPath === null) {
    return await fn(primaryKernel);
  }
  const roSqlite = new Database(snapshotPath, { readonly: true });
  const roDb = buildReadonlyDrizzleDb(primaryKernel.db, roSqlite);
  if (roDb === null) {
    roSqlite.close();
    return await fn(primaryKernel);
  }
  let succeeded = false;
  try {
    roSqlite.exec("PRAGMA busy_timeout = 5000;");
    roSqlite.exec("PRAGMA foreign_keys = ON;");
    roSqlite.exec("BEGIN DEFERRED;");
    // Acquire the SQLite WAL read snapshot immediately before planning queries start.
    roSqlite.query("SELECT 1 FROM sqlite_master LIMIT 1;").get();
    const roKernel = createInkadeDbKernel(roSqlite, roDb);
    const result = await fn(roKernel);
    succeeded = true;
    return result;
  } finally {
    try {
      if (roSqlite.inTransaction) {
        roSqlite.exec(succeeded ? "COMMIT;" : "ROLLBACK;");
      }
    } finally {
      roSqlite.close();
    }
  }
}
