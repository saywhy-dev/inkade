import { ENTITY_TYPE_MANIFEST_HASH, SYNC_SCHEMA_VERSION } from "@inkade/core";
import {
  createSqliteSyncAdapters,
  DROP_REPLICA_ZONE_SQL,
  ensureSqliteSyncSchema,
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
  type SqliteExecutor,
  type SqliteStatementResult,
} from "@inkade/sync-engine/sqlite-adapter";
import { configureOfflineShellNativeConfig } from "../../modules/inkade-offline-shell/index.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { readKvString, removeKvKey, writeKvString } from "./kv.ts";

export {
  formatSyncDeadLetterAsMarkdown,
  queryMobileOfflineSearch,
  type MobileOfflineSearchResult,
  type MobileOfflineSearchStores,
} from "./sync-sqlite-helpers.ts";

export type ExpoSqliteBindValue = string | number | boolean | null | Uint8Array;

export interface ExpoSqliteRunResultLike {
  readonly changes: number;
  readonly lastInsertRowId: number;
}

export interface ExpoSqliteStatementTarget {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: ExpoSqliteBindValue[]): Promise<ExpoSqliteRunResultLike>;
  getFirstAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null>;
  getAllAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]>;
}

export interface ExpoSqliteDatabaseLike extends ExpoSqliteStatementTarget {
  withExclusiveTransactionAsync?(
    task: (txn: ExpoSqliteStatementTarget) => Promise<void>,
  ): Promise<void>;
}

export interface MobileSharedSyncStores {
  readonly namespace: string;
  readonly executor: SqliteExecutor;
  readonly replicaStore: SqliteReplicaStore;
  readonly outboxStore: SqliteOutboxStore;
  readonly searchIndex: SqliteFtsSearchIndex;
}

function normalizeBindParams(params?: readonly unknown[]): ExpoSqliteBindValue[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (value === undefined || value === null) return null;
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "bigint") {
      return Number(value);
    }
    return JSON.stringify(value);
  });
}

function toStatementResult(res: ExpoSqliteRunResultLike): SqliteStatementResult {
  return {
    changes: res.changes,
    lastInsertRowid: res.lastInsertRowId,
  };
}

/**
 * Adapts an `expo-sqlite` `SQLiteDatabase` (or test double) to `@inkade/sync-engine/sqlite-adapter`
 * `SqliteExecutor`, automatically routing nested statements inside `withExclusiveTransactionAsync`
 * onto the exclusive transaction handle to prevent `database is locked` errors.
 */
export function createExpoSqliteExecutor(db: ExpoSqliteDatabaseLike): SqliteExecutor {
  let activeTxn: ExpoSqliteStatementTarget | null = null;
  let txDepth = 0;
  let txQueue: Promise<void> = Promise.resolve();
  const target = (): ExpoSqliteStatementTarget => activeTxn ?? db;

  const base: SqliteExecutor = {
    exec: (sql) => target().execAsync(sql),
    run: async (sql, params) =>
      toStatementResult(await target().runAsync(sql, normalizeBindParams(params))),
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      target().getFirstAsync<T>(sql, normalizeBindParams(params)),
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      target().getAllAsync<T>(sql, normalizeBindParams(params)),
  };

  if (typeof db.withExclusiveTransactionAsync !== "function") {
    return base;
  }

  const withExclusiveTx = db.withExclusiveTransactionAsync.bind(db);
  return {
    ...base,
    async transaction<T>(fn: () => Promise<T> | T): Promise<T> {
      if (txDepth > 0 && activeTxn !== null) {
        txDepth += 1;
        try {
          return await fn();
        } finally {
          txDepth -= 1;
        }
      }

      const runQueuedTransaction = async (): Promise<T> => {
        let result!: T;
        await withExclusiveTx(async (txn) => {
          activeTxn = txn;
          txDepth = 1;
          try {
            result = await fn();
          } finally {
            txDepth = 0;
            activeTxn = null;
          }
        });
        return result;
      };

      const nextRun = txQueue.then(runQueuedTransaction, runQueuedTransaction);
      txQueue = nextRun.then(
        () => undefined,
        () => undefined,
      );
      return nextRun;
    },
  };
}

const MOBILE_SYNC_REGISTRY_DB_NAME = "inkade-mobile-sync-registry.db";
const openedExecutors = new Map<string, Promise<SqliteExecutor>>();
let registryExecutorPromise: Promise<SqliteExecutor> | null = null;

async function openMobileSyncRegistryExecutor(): Promise<SqliteExecutor | null> {
  if (!registryExecutorPromise) {
    registryExecutorPromise = (async () => {
      const sqlite = await import("expo-sqlite");
      const db = await sqlite.openDatabaseAsync(MOBILE_SYNC_REGISTRY_DB_NAME);
      const executor = createExpoSqliteExecutor(db);
      try {
        await executor.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
      } catch {
        // Best-effort WAL tuning.
      }
      await executor.exec(
        "CREATE TABLE IF NOT EXISTS known_sync_namespaces (db_name TEXT PRIMARY KEY, updated_at TEXT NOT NULL);",
      );
      return executor;
    })().catch((err) => {
      registryExecutorPromise = null;
      throw err;
    });
  }
  try {
    return await registryExecutorPromise;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

function readKnownNamespacesFromKv(): string[] {
  const raw = readKvString(MOBILE_KV_KEYS.syncKnownNamespaces);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    // intentional-fallback: best-effort collection failed; empty result is a safe fallback
    return [];
  }
}

async function recordKnownMobileSyncDb(dbName: string): Promise<void> {
  if (!dbName || dbName === MOBILE_SYNC_REGISTRY_DB_NAME) return;
  const nowIso = new Date().toISOString();
  try {
    const known = new Set<string>(readKnownNamespacesFromKv());
    if (!known.has(dbName)) {
      known.add(dbName);
      writeKvString(MOBILE_KV_KEYS.syncKnownNamespaces, JSON.stringify([...known]));
    }
  } catch {
    // Best-effort KV registry mirror.
  }
  const registry = await openMobileSyncRegistryExecutor();
  if (!registry) return;
  try {
    await registry.run(
      "INSERT INTO known_sync_namespaces (db_name, updated_at) VALUES (?, ?) ON CONFLICT(db_name) DO UPDATE SET updated_at = excluded.updated_at",
      [dbName, nowIso],
    );
  } catch {
    // Best-effort SQLite registry persistence.
  }
}

async function listPersistedKnownMobileSyncDbs(): Promise<string[]> {
  const known = new Set<string>(readKnownNamespacesFromKv());
  const registry = await openMobileSyncRegistryExecutor();
  if (registry) {
    try {
      const rows = await registry.all<{ readonly db_name?: unknown }>(
        "SELECT db_name FROM known_sync_namespaces",
      );
      for (const row of rows) {
        if (typeof row.db_name === "string" && row.db_name.trim().length > 0) {
          known.add(row.db_name);
        }
      }
    } catch {
      // Best-effort SQLite registry read.
    }
  }
  return [...known];
}

async function clearPersistedKnownMobileSyncDbs(): Promise<void> {
  removeKvKey(MOBILE_KV_KEYS.syncKnownNamespaces);
  const registry = await openMobileSyncRegistryExecutor();
  if (registry) {
    try {
      await registry.run("DELETE FROM known_sync_namespaces");
    } catch {
      // Best-effort SQLite registry cleanup.
    }
  }
}

const MOBILE_SYNC_SCHEMA_CONTRACT_KEY = "mobile_sync_schema_contract";
const MOBILE_SYNC_CONTRACT_VALUE = `${SYNC_SCHEMA_VERSION}:${ENTITY_TYPE_MANIFEST_HASH}`;

async function ensureV2ReplicaSchemaCompatibility(executor: SqliteExecutor): Promise<void> {
  const columns = await executor.all<{ readonly name: string }>(
    "PRAGMA table_info(local_replica_entities)",
  );
  if (columns.length > 0) {
    const names = new Set(columns.map((col) => col.name));
    if (!names.has("scope_root_id") || !names.has("scope_root_type")) {
      await executor.exec(DROP_REPLICA_ZONE_SQL);
    }
  }
  await ensureSqliteSyncSchema(executor);
  const existingContract = await executor.get<{ readonly value_text?: string }>(
    "SELECT value_text FROM local_outbox_meta WHERE key = ?",
    [MOBILE_SYNC_SCHEMA_CONTRACT_KEY],
  );
  if (existingContract?.value_text && existingContract.value_text !== MOBILE_SYNC_CONTRACT_VALUE) {
    await executor.exec(DROP_REPLICA_ZONE_SQL);
    await ensureSqliteSyncSchema(executor);
  }
  await executor.run(
    "INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text",
    [MOBILE_SYNC_SCHEMA_CONTRACT_KEY, MOBILE_SYNC_CONTRACT_VALUE],
  );
}

/**
 * Opens (and caches per database filename) the shared `expo-sqlite` Dual-Zone database
 * with WAL & busy-timeout pragmas and initializes the Outbox + Replica + FTS5 schemas.
 */
async function openDefaultMobileSqliteExecutor(
  dbName = "inkade-mobile-sync.db",
): Promise<SqliteExecutor> {
  const existing = openedExecutors.get(dbName);
  if (existing) return existing;

  const opening = (async () => {
    const sqlite = await import("expo-sqlite");
    const db = await sqlite.openDatabaseAsync(dbName);
    const dbPath = (db as { readonly databasePath?: unknown }).databasePath;
    if (typeof dbPath === "string" && dbPath.length > 0) {
      void configureOfflineShellNativeConfig({ sqliteDbPath: dbPath }).catch(() => {
        // Native module attachment SQLite fallback configuration is best-effort.
      });
    }
    const executor = createExpoSqliteExecutor(db);
    try {
      await executor.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    } catch {
      // Best-effort WAL tuning; non-WAL web/test backends still operate normally.
    }
    await ensureV2ReplicaSchemaCompatibility(executor);
    await recordKnownMobileSyncDb(dbName);
    return executor;
  })().catch((err) => {
    openedExecutors.delete(dbName);
    throw err;
  });

  openedExecutors.set(dbName, opening);
  return opening;
}

/**
 * Builds shared Dual-Zone stores (`replicaStore`, `outboxStore`, `searchIndex`) backed by a single
 * SQLite executor so native screens and the embedded editor share one local source of truth.
 */
export function createMobileSharedSyncStores(
  executor: SqliteExecutor,
  namespace = "default",
): MobileSharedSyncStores {
  const adapters = createSqliteSyncAdapters(executor, namespace);
  return {
    namespace,
    executor,
    replicaStore: adapters.replica,
    outboxStore: adapters.outbox,
    searchIndex: adapters.search,
  };
}

export function resolveMobileSyncDbName(namespace = "default"): string {
  const clean = namespace.trim().replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  if (!clean || clean === "default") {
    return "inkade-mobile-sync.db";
  }
  return `inkade-sync-${clean}.db`;
}

export async function getSharedMobileSyncStores(
  namespace = "default",
  dbName?: string,
): Promise<MobileSharedSyncStores> {
  const resolvedDbName = dbName ?? resolveMobileSyncDbName(namespace);
  const executor = await openDefaultMobileSqliteExecutor(resolvedDbName);
  await ensureV2ReplicaSchemaCompatibility(executor);
  return createMobileSharedSyncStores(executor, namespace);
}

/**
 * Purges every opened and previously persisted mobile SQLite sync database (replica entities,
 * outbox mutations, dead letters, pending blobs, and FTS5 index) on sign-out, account switch, or
 * token revocation, including namespaces recorded in prior app runs via the persisted registry.
 */
export async function purgeAllMobileSyncStores(extraNamespaces: readonly string[] = []): Promise<void> {
  const persistedDbs = await listPersistedKnownMobileSyncDbs();
  const targetDbNames = new Set<string>(openedExecutors.keys());
  targetDbNames.add("inkade-mobile-sync.db");
  for (const persistedDb of persistedDbs) {
    targetDbNames.add(persistedDb);
  }
  for (const ns of extraNamespaces) {
    targetDbNames.add(resolveMobileSyncDbName(ns));
  }
  for (const dbName of targetDbNames) {
    try {
      const executor = await openDefaultMobileSqliteExecutor(dbName);
      const stores = createMobileSharedSyncStores(executor, dbName);
      await Promise.all([
        stores.replicaStore.clearAll().catch(() => undefined),
        stores.outboxStore.clearAll().catch(() => undefined),
        stores.searchIndex.clear().catch(() => undefined),
      ]);
    } catch {
      // Best-effort purge; do not block sign-out when SQLite is unavailable in tests.
    }
  }
  await clearPersistedKnownMobileSyncDbs();
}
