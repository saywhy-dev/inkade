import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { ignoreExpectedError, safeDecodeUriComponent } from "@inkade/core";
import {
  createInkadeDbKernel,
  type InkadeDbKernel,
  type InkadeSqliteDb,
} from "@inkade/db";

const MEMORY_DB_PREFIX = "file::memory:";

/**
 * Extracts a local filesystem path from a SQLite path or `file:` URI, returning `null` for
 * in-memory databases (`:memory:`, `file::memory:`, `?mode=memory`), remote authorities, or
 * non-existent files.
 */
function parseLocalSqliteFileUri(rawUri: string): string | null {
  if (rawUri.startsWith(MEMORY_DB_PREFIX)) return null;
  const hashIdx = rawUri.indexOf("#");
  const withoutFragment = hashIdx >= 0 ? rawUri.slice(0, hashIdx) : rawUri;
  const queryIdx = withoutFragment.indexOf("?");
  const pathPart = queryIdx >= 0 ? withoutFragment.slice(0, queryIdx) : withoutFragment;
  const queryPart = queryIdx >= 0 ? withoutFragment.slice(queryIdx + 1) : "";
  if (queryPart.length > 0) {
    const params = new URLSearchParams(queryPart);
    if (params.get("mode")?.toLowerCase() === "memory") {
      return null;
    }
  }
  const body = pathPart.slice("file:".length);
  let rawFsPath: string;
  if (body.startsWith("//")) {
    const afterSlashes = body.slice(2);
    const slashIdx = afterSlashes.indexOf("/");
    if (slashIdx === -1) return null;
    const authority = afterSlashes.slice(0, slashIdx);
    if (authority.length > 0 && authority.toLowerCase() !== "localhost") {
      return null;
    }
    rawFsPath = afterSlashes.slice(slashIdx);
  } else {
    rawFsPath = body;
  }
  if (rawFsPath.length === 0 || rawFsPath === ":memory:") {
    return null;
  }
  return rawFsPath
    .split("/")
    .map((segment) => safeDecodeUriComponent(segment))
    .join("/");
}

function resolveLocalSqlitePath(dbPath: string | undefined): string | null {
  if (dbPath === undefined) return null;
  const trimmed = dbPath.trim();
  if (trimmed.length === 0 || trimmed === ":memory:" || trimmed.startsWith(MEMORY_DB_PREFIX)) {
    return null;
  }
  const fsPath = trimmed.startsWith("file:") ? parseLocalSqliteFileUri(trimmed) : trimmed;
  if (fsPath === null || fsPath.length === 0) return null;
  return existsSync(fsPath) ? fsPath : null;
}

function resolveSnapshotDbPath(
  primaryKernel: InkadeDbKernel,
  explicitDbPath: string | undefined,
): string | null {
  const kernelFilename = primaryKernel.sqlite?.filename;
  if (typeof kernelFilename === "string" && kernelFilename.trim().length > 0) {
    return resolveLocalSqlitePath(kernelFilename);
  }
  return resolveLocalSqlitePath(explicitDbPath);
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
 * Tracks every `bun:sqlite` `Statement` created via `query`/`prepare` so `finally` can finalize
 * them deterministically before `ROLLBACK` + `close(true)`. Without finalizing Drizzle's cached
 * statements, `roSqlite.close()` defers releasing OS fds and blocks `PRAGMA wal_checkpoint`.
 */
function trackReadonlyStatements(roSqlite: Database): () => void {
  const tracked = new Set<{ finalize(): void }>();
  const origQuery = roSqlite.query.bind(roSqlite);
  const origPrepare = roSqlite.prepare.bind(roSqlite);

  const wrappedQuery = ((...args: Parameters<Database["query"]>) => {
    const stmt = origQuery(...args);
    tracked.add(stmt);
    return stmt;
  }) as Database["query"];

  const wrappedPrepare = ((...args: Parameters<Database["prepare"]>) => {
    const stmt = origPrepare(...args);
    tracked.add(stmt);
    return stmt;
  }) as Database["prepare"];

  roSqlite.query = wrappedQuery;
  roSqlite.prepare = wrappedPrepare;
  return () => {
    try {
      for (const stmt of tracked) {
        try {
          stmt.finalize();
        } catch (err) {
          ignoreExpectedError(err, "cleanup_best_effort");
        }
      }
    } finally {
      tracked.clear();
    }
  };
}

/**
 * Runs Phase 1 workspace export DB planning inside an isolated read-only SQLite WAL snapshot
 * (`BEGIN DEFERRED` anchored with a read query), finalizing statements and hard-closing the
 * snapshot handle immediately in `finally` before Phase 2 streaming I/O so WAL checkpoints never block.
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
  const finalizeTrackedStatements = trackReadonlyStatements(roSqlite);
  try {
    const roDb = buildReadonlyDrizzleDb(primaryKernel.db, roSqlite);
    if (roDb !== null) {
      roSqlite.exec("PRAGMA busy_timeout = 5000;");
      roSqlite.exec("PRAGMA foreign_keys = ON;");
      roSqlite.exec("BEGIN DEFERRED;");
      // Acquire the SQLite WAL read snapshot immediately before planning queries start.
      roSqlite.query("SELECT 1 FROM sqlite_master LIMIT 1;").get();
      const roKernel = createInkadeDbKernel(roSqlite, roDb);
      return await fn(roKernel);
    }
  } finally {
    try {
      finalizeTrackedStatements();
    } finally {
      try {
        if (roSqlite.inTransaction) {
          roSqlite.exec("ROLLBACK;");
        }
      } finally {
        roSqlite.close(true);
      }
    }
  }
  return await fn(primaryKernel);
}
