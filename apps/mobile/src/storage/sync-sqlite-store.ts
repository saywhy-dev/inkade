import { ENTITY_TYPE_MANIFEST_HASH, LOCAL_SYNC_STORAGE_VERSION } from "@inkade/core";
import {
  checkAccountSwitchGuard,
  type PersistedNamespaceSnapshotSource,
} from "@inkade/sync-engine";
import {
  createSqliteSyncAdapters,
  DROP_REPLICA_ZONE_SQL,
  ensureSqliteSyncSchema,
  executeSqliteBatchStatementsSequentially,
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
  type SqliteBatchResult,
  type SqliteBatchStatement,
  type SqliteExecutor,
  type SqliteStatementResult,
} from "@inkade/sync-engine/sqlite-adapter";
import {
  configureOfflineShellNativeConfig,
  releaseSqliteDbPath,
  verifySqliteDatabaseFilesRemoved,
} from "../../modules/inkade-offline-shell/index.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { isLocalVaultDbName } from "./local-vault-id.ts";
import { readKvString, removeKvKey, writeKvString } from "./kv.ts";
import {
  assertMobileDbNotStaleForMigration,
  bumpMobileNativePathGeneration,
  getMobileNativePathGeneration,
  isMutatingSqliteStatement,
  resetMobileStorageFenceForTesting,
} from "./mobile-storage-fence.ts";
import {
  applyMobileSqlitePragmas,
  clearMobileSqliteCompactState,
  runThrottledMobileSqliteCompact,
  type MobileSqliteCompactOptions,
  type MobileSqliteCompactResult,
} from "./sync-sqlite-maintenance.ts";

export { getMobileNativePathGeneration };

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
  readonly databasePath?: string | undefined;
  withExclusiveTransactionAsync?(
    task: (txn: ExpoSqliteStatementTarget) => Promise<void>,
  ): Promise<void>;
  closeAsync?(): Promise<void>;
}

interface ExpoSqliteModuleLike {
  openDatabaseAsync(dbName: string): Promise<ExpoSqliteDatabaseLike>;
  deleteDatabaseAsync?(dbName: string): Promise<void>;
}

export interface MobileSharedSyncStores {
  readonly namespace: string;
  readonly executor: SqliteExecutor;
  readonly replicaStore: SqliteReplicaStore;
  readonly outboxStore: SqliteOutboxStore;
  readonly searchIndex: SqliteFtsSearchIndex;
}

export interface MobileSyncInterrupter {
  readonly interruptSync: () => Promise<void> | void;
  readonly waitForIdle?: (() => Promise<void>) | undefined;
}

interface MobileSqliteDbEntry {
  readonly dbName: string;
  readonly generation: number;
  db: ExpoSqliteDatabaseLike | null;
  databasePath: string | null;
  executorPromise: Promise<SqliteExecutor> | null;
  inFlightTail: Promise<void>;
  teardownStarted: boolean;
  closed: boolean;
}

export const MOBILE_SYNC_REGISTRY_DB_NAME = "inkade-mobile-sync-registry.db";
export const DEFAULT_MOBILE_SYNC_DB_NAME = "inkade-mobile-sync.db";
export const MOBILE_SYNC_SCHEMA_CONTRACT_KEY = "mobile_sync_schema_contract";
const MOBILE_SYNC_CONTRACT_VALUE = `${LOCAL_SYNC_STORAGE_VERSION}:${ENTITY_TYPE_MANIFEST_HASH}`;

const openedDbEntries = new Map<string, MobileSqliteDbEntry>();
const txQueueByExecutor = new WeakMap<SqliteExecutor, <T>(task: () => Promise<T>) => Promise<T>>();
const syncInterrupters = new Map<string, Set<MobileSyncInterrupter>>();
let registryDbHandle: ExpoSqliteDatabaseLike | null = null;
let registryExecutorPromise: Promise<SqliteExecutor> | null = null;
let registryOpTail: Promise<void> = Promise.resolve();
let nativePathOpTail: Promise<void> = Promise.resolve();

function enqueueRegistryOp<T>(task: () => Promise<T>): Promise<T> {
  const next = registryOpTail.then(task, task);
  registryOpTail = next.then(() => undefined, () => undefined);
  return next;
}

function enqueueNativePathOp<T>(task: () => Promise<T>): Promise<T> {
  const next = nativePathOpTail.then(task, task);
  nativePathOpTail = next.then(() => undefined, () => undefined);
  return next;
}

function createClosedDbError(dbName: string): Error {
  return new Error(`SQLite database "${dbName}" has been closed`);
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
    if (typeof value === "bigint") return Number(value);
    return JSON.stringify(value);
  });
}

function toStatementResult(res: ExpoSqliteRunResultLike): SqliteStatementResult {
  return { changes: res.changes, lastInsertRowid: res.lastInsertRowId };
}

/** Binds the statement primitives to one `expo-sqlite` handle (database or exclusive `txn`). */
function createExpoStatementExecutor(stmtTarget: ExpoSqliteStatementTarget): SqliteExecutor {
  const base: SqliteExecutor = {
    exec: (sql) => stmtTarget.execAsync(sql),
    run: async (sql, params) =>
      toStatementResult(await stmtTarget.runAsync(sql, normalizeBindParams(params))),
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      stmtTarget.getFirstAsync<T>(sql, normalizeBindParams(params)),
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      stmtTarget.getAllAsync<T>(sql, normalizeBindParams(params)),
  };
  return {
    ...base,
    batch: (statements) => executeSqliteBatchStatementsSequentially(base, statements),
  };
}

/**
 * Adapts an `expo-sqlite` `SQLiteDatabase` (or test double) to `SqliteExecutor`. `transaction` opens
 * its own exclusive transaction and routes every statement to that `txn` handle; concurrent
 * transactions are queued strictly FIFO and never merged into one another.
 */
export function createExpoSqliteExecutor(db: ExpoSqliteDatabaseLike): SqliteExecutor {
  const base = createExpoStatementExecutor(db);
  let txQueue: Promise<void> = Promise.resolve();
  const enqueueQueue = <T>(task: () => Promise<T>): Promise<T> => {
    const nextRun = txQueue.then(task, task);
    txQueue = nextRun.then(() => undefined, () => undefined);
    return nextRun;
  };

  const withExclusiveTx =
    typeof db.withExclusiveTransactionAsync === "function"
      ? db.withExclusiveTransactionAsync.bind(db)
      : null;

  const runTransaction = <T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> =>
    enqueueQueue(async () => {
      if (withExclusiveTx !== null) {
        const results: T[] = [];
        await withExclusiveTx(async (txn) => {
          results.push(await fn(createExpoStatementExecutor(txn)));
        });
        for (const value of results) {
          return value;
        }
        throw new Error("SQLite transaction exited without completing");
      }
      await base.exec("BEGIN IMMEDIATE");
      try {
        // Inside an active transaction, pass the non-transactional statement executor `base`
        // so inner `tx.batch(...)` runs sequentially instead of nesting `BEGIN IMMEDIATE`.
        const result = await fn(base);
        await base.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          await base.exec("ROLLBACK");
        } catch (rollbackErr) {
          console.warn("[mobile-sync-sqlite] Transaction rollback failed:", rollbackErr);
        }
        throw err;
      }
    });

  const executor: SqliteExecutor = {
    ...base,
    transaction: runTransaction,
    batch: (statements) => {
      if (statements.length === 0) return Promise.resolve([]);
      return runTransaction((tx) => executeSqliteBatchStatementsSequentially(tx, statements));
    },
  };
  txQueueByExecutor.set(executor, enqueueQueue);
  return executor;
}

function trackDbOperation<T>(
  entry: MobileSqliteDbEntry,
  run: () => Promise<T> | T,
  mutating = false,
): Promise<T> {
  if (mutating) {
    try {
      assertMobileDbNotStaleForMigration(entry.dbName, entry.generation);
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
  if (entry.closed || entry.teardownStarted) {
    return Promise.reject(createClosedDbError(entry.dbName));
  }
  const opPromise = Promise.resolve().then(run);
  entry.inFlightTail = entry.inFlightTail.then(() => opPromise.then(() => undefined, () => undefined));
  return opPromise;
}

function runExecutorTx<T>(exec: SqliteExecutor, fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
  if (typeof exec.transaction !== "function") {
    throw new Error("SQLite executor does not support transactions");
  }
  return exec.transaction(fn);
}

function runExecutorBatch(
  exec: SqliteExecutor,
  statements: readonly SqliteBatchStatement[],
): Promise<readonly SqliteBatchResult[]> {
  if (typeof exec.batch !== "function") {
    throw new Error("SQLite executor does not support batch");
  }
  return exec.batch(statements);
}

function wrapManagedSqliteExecutor(entry: MobileSqliteDbEntry, rawExecutor: SqliteExecutor): SqliteExecutor {
  const hasTransaction = typeof rawExecutor.transaction === "function";
  const hasBatch = typeof rawExecutor.batch === "function";
  const wrapped: SqliteExecutor = {
    exec: (sql) => trackDbOperation(entry, () => rawExecutor.exec(sql), isMutatingSqliteStatement(sql)),
    run: (sql, params) =>
      trackDbOperation(entry, () => rawExecutor.run(sql, params), isMutatingSqliteStatement(sql)),
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      trackDbOperation(entry, () => rawExecutor.get<T>(sql, params), false),
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      trackDbOperation(entry, () => rawExecutor.all<T>(sql, params), false),
    ...(hasBatch
      ? {
          batch: (statements: readonly SqliteBatchStatement[]) =>
            trackDbOperation(entry, () => runExecutorBatch(rawExecutor, statements), true),
        }
      : {}),
    ...(hasTransaction
      ? {
          transaction: <T>(fn: (tx: SqliteExecutor) => Promise<T> | T) =>
            trackDbOperation(entry, () => runExecutorTx(rawExecutor, fn), true),
        }
      : {}),
  };
  const queue = txQueueByExecutor.get(rawExecutor);
  if (queue) txQueueByExecutor.set(wrapped, queue);
  return wrapped;
}

function isExpoSqliteModule(value: unknown): value is ExpoSqliteModuleLike {
  if (!value || typeof value !== "object") return false;
  return typeof (value as { readonly openDatabaseAsync?: unknown }).openDatabaseAsync === "function";
}

function isUnavailableExpoSqliteRuntimeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";
  if (message.includes("expo-sqlite") && /cannot find (?:module|package)/i.test(message)) {
    return true;
  }
  return (
    name === "BuildMessage" ||
    message.includes("Unexpected typeof") ||
    message.includes("react-native/Libraries")
  );
}

async function tryImportExpoSqliteModule(): Promise<ExpoSqliteModuleLike | null> {
  try {
    const loaded: unknown = await import("expo-sqlite");
    return isExpoSqliteModule(loaded) ? loaded : null;
  } catch (error) {
    if (isUnavailableExpoSqliteRuntimeError(error)) {
      return null;
    }
    throw error;
  }
}

async function closeExpoSqliteDb(db: ExpoSqliteDatabaseLike): Promise<void> {
  if (typeof db.closeAsync === "function") {
    await db.closeAsync();
  }
}

async function openMobileSyncRegistryExecutor(): Promise<SqliteExecutor | null> {
  if (!registryExecutorPromise) {
    registryExecutorPromise = (async () => {
      const sqlite = await tryImportExpoSqliteModule();
      if (!sqlite) {
        throw new Error("expo-sqlite runtime unavailable");
      }
      const db = await sqlite.openDatabaseAsync(MOBILE_SYNC_REGISTRY_DB_NAME);
      registryDbHandle = db;
      const executor = createExpoSqliteExecutor(db);
      try {
        await executor.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
      } catch (error) {
        console.warn("[mobile-sync-registry] WAL tuning skipped", error);
      }
      await executor.exec(
        "CREATE TABLE IF NOT EXISTS known_sync_namespaces (db_name TEXT PRIMARY KEY, updated_at TEXT NOT NULL);",
      );
      return executor;
    })().catch((err) => {
      registryExecutorPromise = null;
      registryDbHandle = null;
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

function writeKnownNamespacesToKv(dbNames: readonly string[]): void {
  if (dbNames.length === 0) {
    removeKvKey(MOBILE_KV_KEYS.syncKnownNamespaces);
    return;
  }
  writeKvString(MOBILE_KV_KEYS.syncKnownNamespaces, JSON.stringify(dbNames));
}

export async function recordKnownMobileSyncDb(dbName: string): Promise<void> {
  if (!dbName || dbName === MOBILE_SYNC_REGISTRY_DB_NAME || isLocalVaultDbName(dbName)) return;
  const nowIso = new Date().toISOString();
  const known = new Set<string>(readKnownNamespacesFromKv());
  if (!known.has(dbName)) {
    known.add(dbName);
    writeKnownNamespacesToKv([...known]);
  }
  await enqueueRegistryOp(async () => {
    const registry = await openMobileSyncRegistryExecutor();
    if (!registry) return;
    await registry.run(
      "INSERT INTO known_sync_namespaces (db_name, updated_at) VALUES (?, ?) ON CONFLICT(db_name) DO UPDATE SET updated_at = excluded.updated_at",
      [dbName, nowIso],
    );
  });
}

async function removePersistedKnownMobileSyncDb(dbName: string): Promise<void> {
  const remaining = readKnownNamespacesFromKv().filter((entry) => entry !== dbName);
  writeKnownNamespacesToKv(remaining);
  await enqueueRegistryOp(async () => {
    const registry = await openMobileSyncRegistryExecutor();
    if (!registry) return;
    await registry.run("DELETE FROM known_sync_namespaces WHERE db_name = ?", [dbName]);
  });
}

export async function listPersistedKnownMobileSyncDbs(): Promise<string[]> {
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
    } catch (error) {
      console.warn("[mobile-sync-registry] failed reading known_sync_namespaces", error);
    }
  }
  return [...known];
}

async function clearPersistedKnownMobileSyncDbsIfEmpty(): Promise<void> {
  const remainingKv = readKnownNamespacesFromKv();
  if (remainingKv.length > 0) return;
  removeKvKey(MOBILE_KV_KEYS.syncKnownNamespaces);
  const registry = await openMobileSyncRegistryExecutor();
  if (registry) {
    await registry.run("DELETE FROM known_sync_namespaces");
  }
  if (registryDbHandle) {
    const handle = registryDbHandle;
    registryDbHandle = null;
    registryExecutorPromise = null;
    await closeExpoSqliteDb(handle);
  }
}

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

async function configureNativeSqlitePathIfCurrent(
  entry: MobileSqliteDbEntry,
  openGeneration: number,
  dbPath: unknown,
): Promise<void> {
  if (typeof dbPath !== "string" || dbPath.length === 0) return;
  entry.databasePath = dbPath;
  await enqueueNativePathOp(async () => {
    if (
      entry.closed ||
      entry.teardownStarted ||
      getMobileNativePathGeneration() !== openGeneration
    ) {
      return;
    }
    await configureOfflineShellNativeConfig({ sqliteDbPath: dbPath });
  });
}

/**
 * Opens an unmanaged `expo-sqlite` handle without running `ensureV2ReplicaSchemaCompatibility`,
 * `DROP_REPLICA_ZONE_SQL`, or writing `mobile_sync_schema_contract`. Used exclusively by storage
 * migration stages to inspect/checkpoint source DBs and stage target DBs cleanly.
 */
export async function openRawMobileSqliteExecutor(dbName: string): Promise<{
  readonly executor: SqliteExecutor;
  readonly databasePath: string | null;
  readonly close: () => Promise<void>;
}> {
  const sqlite = await import("expo-sqlite");
  const db = await sqlite.openDatabaseAsync(dbName);
  const databasePath =
    typeof (db as { readonly databasePath?: unknown }).databasePath === "string"
      ? (db as { readonly databasePath: string }).databasePath
      : null;
  return {
    executor: createExpoSqliteExecutor(db),
    databasePath,
    close: () => closeExpoSqliteDb(db),
  };
}

export function isMobileSyncDbOpenedInProcess(dbName: string): boolean {
  return openedDbEntries.has(dbName);
}

/**
 * Opens (and caches per filename) the shared `expo-sqlite` Dual-Zone database with WAL &
 * busy-timeout pragmas and initializes the Outbox + Replica + FTS5 schemas.
 */
async function openDefaultMobileSqliteExecutor(
  dbName = DEFAULT_MOBILE_SYNC_DB_NAME,
): Promise<SqliteExecutor> {
  assertMobileDbNotStaleForMigration(dbName);
  const existing = openedDbEntries.get(dbName);
  if (existing && !existing.closed && !existing.teardownStarted && existing.executorPromise) {
    return existing.executorPromise;
  }

  const openGeneration = getMobileNativePathGeneration();
  const entry: MobileSqliteDbEntry = {
    dbName,
    generation: openGeneration,
    db: null,
    databasePath: null,
    executorPromise: null,
    inFlightTail: Promise.resolve(),
    teardownStarted: false,
    closed: false,
  };

  const opening = (async (): Promise<SqliteExecutor> => {
    const sqlite = await import("expo-sqlite");
    const db = await sqlite.openDatabaseAsync(dbName);
    entry.db = db;
    const managedExecutor = wrapManagedSqliteExecutor(entry, createExpoSqliteExecutor(db));
    await configureNativeSqlitePathIfCurrent(
      entry,
      openGeneration,
      (db as { readonly databasePath?: unknown }).databasePath,
    );
    if (entry.teardownStarted || entry.closed) {
      throw createClosedDbError(dbName);
    }
    await applyMobileSqlitePragmas(managedExecutor, dbName);
    await ensureV2ReplicaSchemaCompatibility(managedExecutor);
    await recordKnownMobileSyncDb(dbName);
    return managedExecutor;
  })().catch((err) => {
    if (!entry.teardownStarted && openedDbEntries.get(dbName) === entry) {
      openedDbEntries.delete(dbName);
    }
    throw err;
  });

  entry.executorPromise = opening;
  openedDbEntries.set(dbName, entry);
  return opening;
}

/**
 * Builds shared Dual-Zone stores (`replicaStore`, `outboxStore`, `searchIndex`) backed by one SQLite
 * executor so native screens and the embedded editor share one local source of truth.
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

export function resolveMobileSyncDbName(namespaceOrDbName = "default"): string {
  if (namespaceOrDbName.endsWith(".db")) {
    return namespaceOrDbName;
  }
  const clean = namespaceOrDbName.trim().replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  if (!clean || clean === "default") {
    return DEFAULT_MOBILE_SYNC_DB_NAME;
  }
  return `inkade-sync-${clean}.db`;
}

export async function getSharedMobileSyncStores(
  namespace = "default",
  dbName?: string,
): Promise<MobileSharedSyncStores> {
  const resolvedDbName = dbName ?? resolveMobileSyncDbName(namespace);
  const executor = await openDefaultMobileSqliteExecutor(resolvedDbName);
  return createMobileSharedSyncStores(executor, namespace);
}

export function resetMobileSqliteHandleRegistryForTesting(): void {
  openedDbEntries.clear();
  syncInterrupters.clear();
  registryExecutorPromise = null;
  registryDbHandle = null;
  registryOpTail = Promise.resolve();
  nativePathOpTail = Promise.resolve();
  clearMobileSqliteCompactState();
  resetMobileStorageFenceForTesting();
}

export async function compactMobileSyncDatabase(
  namespaceOrDbName = "default",
  options?: MobileSqliteCompactOptions & { readonly throttled?: boolean | undefined },
): Promise<MobileSqliteCompactResult | null> {
  const dbName = resolveMobileSyncDbName(namespaceOrDbName);
  const entry = openedDbEntries.get(dbName);
  if (!entry || entry.closed || entry.teardownStarted || !entry.executorPromise) return null;
  const executor = await entry.executorPromise;
  await entry.inFlightTail;
  const run = () =>
    entry.closed || entry.teardownStarted
      ? Promise.resolve(null)
      : runThrottledMobileSqliteCompact(dbName, executor, options);
  const enqueue = txQueueByExecutor.get(executor);
  return enqueue ? enqueue(run) : run();
}

export function registerMobileSyncInterrupter(
  namespaceOrDbName: string,
  interrupter: MobileSyncInterrupter,
): () => void {
  const key = resolveMobileSyncDbName(namespaceOrDbName);
  let bucket = syncInterrupters.get(key);
  if (!bucket) {
    bucket = new Set();
    syncInterrupters.set(key, bucket);
  }
  bucket.add(interrupter);
  return () => {
    const current = syncInterrupters.get(key);
    if (!current) return;
    current.delete(interrupter);
    if (current.size === 0) {
      syncInterrupters.delete(key);
    }
  };
}

/**
 * Every SQLite database a purge would clear — opened, default, persisted registry, plus extras.
 * Inspection and purge share this one set, so "inspected" and "destroyed" can never drift apart.
 */
async function collectKnownMobileSyncDbNames(
  extraNamespaces: readonly string[] = [],
): Promise<{ readonly all: readonly string[]; readonly persisted: ReadonlySet<string> }> {
  const persistedDbs = await listPersistedKnownMobileSyncDbs();
  const targetDbNames = new Set<string>(openedDbEntries.keys());
  targetDbNames.add(DEFAULT_MOBILE_SYNC_DB_NAME);
  for (const dbName of persistedDbs) targetDbNames.add(dbName);
  for (const ns of extraNamespaces) targetDbNames.add(resolveMobileSyncDbName(ns));
  return {
    all: [...targetDbNames].filter((dbName) => !isLocalVaultDbName(dbName)),
    persisted: new Set(persistedDbs.filter((dbName) => !isLocalVaultDbName(dbName))),
  };
}

export async function listAccessibleMobileSyncDbNames(
  extraNamespaces: readonly string[] = [],
): Promise<{ readonly all: readonly string[]; readonly persisted: ReadonlySet<string> }> {
  const { all, persisted } = await collectKnownMobileSyncDbNames(extraNamespaces);
  const sqliteModule = await tryImportExpoSqliteModule();
  if (sqliteModule !== null) {
    return { all, persisted };
  }
  return {
    all: all.filter((dbName) => openedDbEntries.has(dbName) || persisted.has(dbName)),
    persisted,
  };
}

function isDatabaseNotFoundError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { readonly code?: unknown }).code)
      : "";
  return (
    code === "ERR_DATABASE_NOT_FOUND" ||
    /DatabaseNotFoundException|database .* not found|does not exist/i.test(message)
  );
}

async function releaseNativeSqlitePathForTeardown(): Promise<void> {
  bumpMobileNativePathGeneration();
  await enqueueNativePathOp(async () => {
    await releaseSqliteDbPath();
  });
}

export async function interruptAndCloseMobileDbForMigration(dbName: string): Promise<void> {
  const entry = openedDbEntries.get(dbName);
  if (entry) {
    entry.teardownStarted = true;
  }
  await releaseNativeSqlitePathForTeardown();
  await interruptRegisteredSyncForDb(dbName);
  await settleEntryAndSyncInFlight(entry, dbName);
  await closeManagedDbHandle(entry, dbName);
}

async function interruptRegisteredSyncForDb(dbName: string): Promise<void> {
  const bucket = syncInterrupters.get(dbName);
  if (!bucket) return;
  for (const interrupter of [...bucket]) {
    await interrupter.interruptSync();
  }
}

async function settleEntryAndSyncInFlight(
  entry: MobileSqliteDbEntry | undefined,
  dbName: string,
): Promise<void> {
  if (entry?.executorPromise) {
    await entry.executorPromise.then(
      () => undefined,
      () => undefined,
    );
  }
  if (entry) {
    await entry.inFlightTail;
  }
  const bucket = syncInterrupters.get(dbName);
  if (!bucket) return;
  for (const interrupter of [...bucket]) {
    if (interrupter.waitForIdle) {
      await interrupter.waitForIdle();
    }
  }
}

async function closeManagedDbHandle(entry: MobileSqliteDbEntry | undefined, dbName: string): Promise<void> {
  if (!entry || entry.closed) return;
  entry.closed = true;
  if (entry.db) {
    await closeExpoSqliteDb(entry.db);
  }
  if (openedDbEntries.get(dbName) === entry) {
    openedDbEntries.delete(dbName);
  }
  clearMobileSqliteCompactState(dbName);
}

async function deleteAndVerifyDbFiles(
  dbName: string,
  dbPath: string | null,
  knownExisting: boolean,
): Promise<void> {
  const sqlite = await tryImportExpoSqliteModule();
  if (!sqlite) {
    if (knownExisting) {
      throw new Error(`expo-sqlite is unavailable to physically delete ${dbName}`);
    }
    return;
  }
  if (typeof sqlite.deleteDatabaseAsync !== "function") {
    throw new Error(`expo-sqlite.deleteDatabaseAsync is unavailable for ${dbName}`);
  }
  try {
    await sqlite.deleteDatabaseAsync(dbName);
  } catch (error) {
    if (knownExisting || !isDatabaseNotFoundError(error)) {
      throw error;
    }
  }
  const targetPath = dbPath ?? dbName;
  const remainingFiles = await verifySqliteDatabaseFilesRemoved(targetPath);
  if (remainingFiles.length > 0) {
    throw new Error(
      `SQLite files still present after deleteDatabaseAsync(${dbName}): ${remainingFiles.join(", ")}`,
    );
  }
  await removePersistedKnownMobileSyncDb(dbName);
}

/**
 * Physically destroys a single SQLite namespace database in the exact V3.4a teardown sequence:
 * 1. `await releaseSqliteDbPath()`
 * 2. `interruptSync()`
 * 3. `await settleInFlight()`
 * 4. `await closeAsync()` (never running pre-delete `VACUUM` or `PRAGMA secure_delete`)
 * 5. `await SQLite.deleteDatabaseAsync(dbName)` + native `.db`/`.db-wal`/`.db-shm` removal check
 */
export async function deleteMobileSyncNamespacePhysically(
  namespaceOrDbName: string,
  options?: { readonly persisted?: boolean | undefined },
): Promise<void> {
  const dbName = resolveMobileSyncDbName(namespaceOrDbName);
  const entry = openedDbEntries.get(dbName);
  const dbPath = entry?.databasePath ?? null;
  const isPersisted =
    options?.persisted !== undefined
      ? options.persisted
      : (await listPersistedKnownMobileSyncDbs()).includes(dbName);
  const knownExisting = entry !== undefined || isPersisted;

  if (entry) {
    entry.teardownStarted = true;
  }

  // Step 1: release native attachment SQLite path & fence late configures.
  await releaseNativeSqlitePathForTeardown();
  // Step 2: interrupt any active sync engine bound to this DB.
  await interruptRegisteredSyncForDb(dbName);
  // Step 3: drain all in-flight SQLite queries/transactions & active sync loops.
  await settleEntryAndSyncInFlight(entry, dbName);
  // Step 4: close the SQLite handle cleanly (zero VACUUM before delete).
  await closeManagedDbHandle(entry, dbName);
  // Step 5: unlink main DB + sidecars and verify physical removal before updating registry.
  await deleteAndVerifyDbFiles(dbName, dbPath, knownExisting);
}

/**
 * Physically deletes every opened and previously persisted mobile SQLite sync database on sign-out,
 * workspace/account switch, or token revocation. Propagates any deletion failure without masking.
 */
export async function purgeAllMobileSyncStores(extraNamespaces: readonly string[] = []): Promise<void> {
  const { all, persisted } = await collectKnownMobileSyncDbNames(extraNamespaces);
  const errors: string[] = [];
  for (const dbName of all) {
    try {
      await deleteMobileSyncNamespacePhysically(dbName, { persisted: persisted.has(dbName) });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      errors.push(`${dbName}: ${msg}`);
    }
  }
  await clearPersistedKnownMobileSyncDbsIfEmpty();
  if (errors.length > 0) {
    throw new Error(`Failed to purge mobile SQLite databases: ${errors.join("; ")}`);
  }
}

/** Everything a sign-out purge would destroy, aggregated across every known SQLite namespace. */
export interface MobileUnsyncedDataReport {
  readonly blocked: boolean;
  readonly pendingCount: number;
  readonly conflictCount: number;
  readonly deadLetterCount: number;
  readonly pendingBlobCount: number;
  readonly mergeReviewCount: number;
  readonly inspectionErrors: number;
  readonly totalCount: number;
}

async function inspectInactiveMobileDbExecutor(
  dbName: string,
): Promise<{
  readonly executor: SqliteExecutor;
  readonly close?: (() => Promise<void>) | undefined;
} | null> {
  const existing = openedDbEntries.get(dbName);
  if (existing && !existing.closed && !existing.teardownStarted && existing.executorPromise) {
    return { executor: await existing.executorPromise };
  }
  const sqliteModule = await tryImportExpoSqliteModule();
  if (!sqliteModule) return null;
  const db = await sqliteModule.openDatabaseAsync(dbName);
  const close = (): Promise<void> => closeExpoSqliteDb(db);
  const executor = createExpoSqliteExecutor(db);
  const existingTables = await executor.all<{ readonly name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('local_outbox_mutations', 'local_replica_meta')",
  );
  if (existingTables.length === 0) {
    await close();
    return null;
  }
  return { executor, close };
}

/**
 * Enumerates inactive persisted SQLite sync databases for Sync V3 protocol-mismatch scanning.
 * Never leaves transient inactive `expo-sqlite` handles open after inspection completes.
 */
export async function listPersistedMobileNamespaceSnapshots(
  activeNamespace: string,
): Promise<readonly PersistedNamespaceSnapshotSource[]> {
  const activeDbName = resolveMobileSyncDbName(activeNamespace);
  const persistedDbs = await listPersistedKnownMobileSyncDbs();
  const candidates = new Set<string>(persistedDbs);
  candidates.delete(activeDbName);

  const snapshots: PersistedNamespaceSnapshotSource[] = [];
  for (const dbName of candidates) {
    if (isLocalVaultDbName(dbName)) continue;
    const opened = await inspectInactiveMobileDbExecutor(dbName);
    if (!opened) continue;
    const adapters = createSqliteSyncAdapters(opened.executor, dbName);
    snapshots.push({
      namespace: dbName,
      outboxStore: adapters.outbox,
      replicaStore: adapters.replica,
      ...(opened.close ? { close: opened.close } : {}),
    });
  }
  return snapshots;
}

export async function inspectSingleMobileSyncNamespace(
  namespaceOrDbName: string,
): Promise<{
  readonly namespace: string;
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
}> {
  const dbName = resolveMobileSyncDbName(namespaceOrDbName);
  const opened = await inspectInactiveMobileDbExecutor(dbName);
  if (!opened) {
    return {
      namespace: dbName,
      pending: 0,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    };
  }
  try {
    const outbox = createSqliteSyncAdapters(opened.executor, dbName).outbox;
    const guard = await checkAccountSwitchGuard(outbox);
    return {
      namespace: dbName,
      pending: guard.pendingCount,
      conflicts: guard.conflictCount,
      deadLetters: guard.deadLetterCount,
      attachments: guard.pendingBlobCount,
      mergeReviews: guard.mergeReviewCount,
    };
  } finally {
    if (opened.close) {
      await opened.close();
    }
  }
}

/**
 * Inspects every SQLite namespace a sign-out purge would clear — including namespaces opened by an
 * earlier app run and never touched by the current session — and reports all unsynced work.
 * Fails closed: a namespace that cannot be opened or queried counts as `inspectionErrors`.
 */
export async function inspectAllMobileSyncUnsyncedData(
  extraNamespaces: readonly string[] = [],
): Promise<MobileUnsyncedDataReport> {
  const { all } = await listAccessibleMobileSyncDbNames(extraNamespaces);
  const totals = {
    pendingCount: 0,
    conflictCount: 0,
    deadLetterCount: 0,
    pendingBlobCount: 0,
    mergeReviewCount: 0,
  };
  let inspectionErrors = 0;
  for (const dbName of all) {
    try {
      const counts = await inspectSingleMobileSyncNamespace(dbName);
      totals.pendingCount += counts.pending;
      totals.conflictCount += counts.conflicts;
      totals.deadLetterCount += counts.deadLetters;
      totals.pendingBlobCount += counts.attachments;
      totals.mergeReviewCount += counts.mergeReviews;
    } catch {
      inspectionErrors += 1; // Fail closed: an unreadable namespace may still hold unsynced work.
    }
  }
  const totalCount =
    totals.pendingCount +
    totals.conflictCount +
    totals.deadLetterCount +
    totals.pendingBlobCount +
    totals.mergeReviewCount +
    inspectionErrors;
  return { blocked: totalCount > 0, ...totals, inspectionErrors, totalCount };
}
