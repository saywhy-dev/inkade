import { ignoreExpectedError } from "@inkade/core/worker-safe";
import * as SQLite from "@journeyapps/wa-sqlite";
import { parseReplicaSyncMeta } from "../core/local-codecs.ts";
import {
  applySqlitePragmas,
  checkSqliteIntegrity,
  initializeSqliteSyncSchema,
  runIncrementalVacuum,
} from "../sqlite/schema.ts";
import {
  executeSqliteBatchStatementsSequentially,
  parseJsonUnknown,
} from "../sqlite/tx.ts";
import type {
  SqliteBatchResult,
  SqliteBatchStatement,
  SqliteExecutor,
  SqliteIntegrityCheckResult,
  SqliteStatementResult,
} from "../types/index.ts";
import {
  DEFAULT_IDB_BLOB_DB_PREFIX,
  DEFAULT_OPFS_BLOB_DIR,
  deleteIdbDatabaseExplicit,
  isNotFoundError,
  validateExternalBlobSegment,
  type OpfsDirectoryHandleLike,
} from "./opfs-blob-storage.ts";
import {
  instantiateSyncWaSqliteModule,
  prewarmSyncWaSqliteWasm,
  resolveWasmLocateFile,
  summarizeOutboxDiagnosticRow,
  takePrewarmedSyncWasm,
  type BrowserSqliteDiagnosticsSnapshot,
  type BrowserSqliteDriverInfo,
  type BrowserSqliteOpenOptions,
  type BrowserVfsKind,
  type BrowserWasmKind,
  type DestroyNamespaceResult,
  type OutboxDiagnosticRow,
  type SqlitePageStats,
  type SyncWasmPrewarmCache,
} from "./worker-protocol.ts";

export { prewarmSyncWaSqliteWasm, resolveWasmLocateFile };

export interface OpfsSyncProbeResult {
  readonly ok: boolean;
  readonly reason: string;
}

export interface WaSqliteVfsHandle {
  readonly name: string;
  releaser?: (() => void) | null | undefined;
  persistentFiles?: Map<
    string,
    {
      accessHandle?: { close(): void } | null;
      handleLockReleaser?: (() => void) | null;
      handleRequestChannel?: { close(): void } | null;
    }
  >;
  unboundAccessHandles?: Set<{ close(): void }>;
  boundAccessHandles?: Map<string, { close(): void }>;
  close?(): void | Promise<void>;
}

export interface CacheStorageLike {
  delete(cacheName: string): Promise<boolean>;
}

export interface BrowserSqliteBackend {
  readonly executor: SqliteExecutor;
  readonly info: BrowserSqliteDriverInfo;
  inspectDiagnostics(): Promise<BrowserSqliteDiagnosticsSnapshot>;
  incrementalVacuum(pages?: number): Promise<void>;
  integrityCheck(): Promise<SqliteIntegrityCheckResult>;
  close(): Promise<void>;
}

export interface WaSqliteBackendDependencies {
  readonly probeOpfsSync?: (() => Promise<OpfsSyncProbeResult>) | undefined;
  readonly getOpfsRoot?: (() => Promise<OpfsDirectoryHandleLike>) | undefined;
  readonly idbFactory?: IDBFactory | null | undefined;
  readonly cacheStorage?: CacheStorageLike | null | undefined;
  readonly openSyncOpfsBackend?:
    | ((options: BrowserSqliteOpenOptions) => Promise<BrowserSqliteBackend>)
    | undefined;
  readonly openAsyncIdbBackend?:
    | ((options: BrowserSqliteOpenOptions, fallbackReason: string) => Promise<BrowserSqliteBackend>)
    | undefined;
  readonly compileSyncWasm?: ((syncWasmUrl: string) => Promise<WebAssembly.Module>) | undefined;
  readonly syncWasmCache?: SyncWasmPrewarmCache | undefined;
}

export function getNamespaceSqliteFilename(namespace: string): string {
  const safeNs = validateExternalBlobSegment("namespace", namespace);
  return `inkade-sync-${safeNs}.sqlite`;
}

export function getNamespaceIdbVfsDbName(namespace: string): string {
  const safeNs = validateExternalBlobSegment("namespace", namespace);
  return `inkade-idb-${safeNs}`;
}

export function getNamespaceAttachmentCacheName(namespace: string): string {
  const safeNs = validateExternalBlobSegment("namespace", namespace);
  return `inkade-att-${safeNs}`;
}

export function formatSqliteWorkerErrorText(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  return String(err);
}

const SECURITY_OR_PERMISSION_ERRORS: ReadonlySet<string> = new Set([
  "SecurityError",
  "NotAllowedError",
]);
const OPFS_HELD_ERRORS: ReadonlySet<string> = new Set([
  "NoModificationAllowedError",
  "InvalidStateError",
]);
const OPFS_HELD_REASON_RE =
  /NoModificationAllowedError|InvalidStateError|held by another tab|already locked|lock is held/i;

function isOpfsHeldByAnotherTabError(err: unknown): boolean {
  return hasErrorName(err, OPFS_HELD_ERRORS);
}

export function describeUnsupportedOpfsOwnershipError(namespace: string, err: unknown): Error {
  const name = err && typeof err === "object" && "name" in err ? String(err.name) : "Error";
  const detail = formatSqliteWorkerErrorText(err);
  const error = new Error(
    `OPFS storage for namespace "${namespace}" is held by another tab (${name}: ${detail}); refusing to fall back to a fresh empty IDB database (split-brain guard).`,
    { cause: err },
  );
  error.name = "OpfsNamespaceLockedError";
  return error;
}

function hasErrorName(err: unknown, targets: ReadonlySet<string>): boolean {
  if (typeof err !== "object" || err === null || !("name" in err)) {
    return false;
  }
  return typeof err.name === "string" ? targets.has(err.name) : false;
}

async function removeOpfsEntryWithHeldRetry(
  dir: OpfsDirectoryHandleLike,
  name: string,
  options?: { readonly recursive?: boolean },
): Promise<void> {
  const maxAttempts = 6;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await dir.removeEntry(name, options);
      return;
    } catch (err) {
      if (!hasErrorName(err, OPFS_HELD_ERRORS) || attempt === maxAttempts - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

function normalizeBindParam(value: unknown): SQLiteCompatibleType {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "number" ? item : 0));
  }
  return JSON.stringify(value);
}

function buildRowObject<T>(sqlite3: SQLiteAPI, stmt: number): T {
  const names = sqlite3.column_names(stmt);
  const values = sqlite3.row(stmt);
  const record: Record<string, unknown> = {};
  for (let i = 0; i < names.length; i += 1) {
    const colName = names[i];
    if (colName !== undefined) {
      const value = values[i];
      record[colName] = value instanceof Uint8Array ? new Uint8Array(value) : value;
    }
  }
  return record as T;
}

function isEmptyBlobCapableModule(
  value: object,
): value is { readonly _sqlite3_bind_zeroblob: (stmt: number, index: number, length: number) => number } {
  return "_sqlite3_bind_zeroblob" in value && typeof value._sqlite3_bind_zeroblob === "function";
}

function patchWaSqliteEmptyBlobBind(sqlite3: SQLiteAPI, wasmModule: object): void {
  if (!isEmptyBlobCapableModule(wasmModule)) {
    return;
  }
  const originalBindBlob = sqlite3.bind_blob.bind(sqlite3);
  sqlite3.bind_blob = (stmt: number, index: number, value: Uint8Array | Array<number>): number => {
    const byteLength = value instanceof Uint8Array ? value.byteLength : value.length;
    if (byteLength === 0) {
      const rc = wasmModule._sqlite3_bind_zeroblob(stmt, index, 0);
      if (rc !== SQLite.SQLITE_OK) {
        throw new Error(`sqlite3_bind_zeroblob failed with code ${rc}`);
      }
      return SQLite.SQLITE_OK;
    }
    return originalBindBlob(stmt, index, value);
  };
}

async function releaseOpfsVfsHandles(vfs: WaSqliteVfsHandle | null): Promise<void> {
  if (!vfs) return;
  const closeErrors: unknown[] = [];
  if (typeof vfs.close === "function") {
    try {
      await vfs.close();
    } catch (err) {
      closeErrors.push(err);
    }
  }
  if (vfs.persistentFiles) {
    for (const entry of vfs.persistentFiles.values()) {
      try {
        entry.accessHandle?.close();
        entry.accessHandle = null;
        entry.handleLockReleaser?.();
        entry.handleLockReleaser = null;
        entry.handleRequestChannel?.close();
      } catch (err) {
        closeErrors.push(err);
      }
    }
    vfs.persistentFiles.clear();
  }
  if (vfs.unboundAccessHandles) {
    for (const handle of vfs.unboundAccessHandles) {
      try {
        handle.close();
      } catch (err) {
        closeErrors.push(err);
      }
    }
    vfs.unboundAccessHandles.clear();
  }
  if (vfs.boundAccessHandles) {
    for (const handle of vfs.boundAccessHandles.values()) {
      try {
        handle.close();
      } catch (err) {
        closeErrors.push(err);
      }
    }
    vfs.boundAccessHandles.clear();
  }
  if (typeof vfs.releaser === "function") {
    try {
      vfs.releaser();
    } catch (err) {
      closeErrors.push(err);
    }
    vfs.releaser = null;
  }
  if (closeErrors.length > 0) {
    throw closeErrors.length === 1
      ? closeErrors[0]
      : new AggregateError(closeErrors, "Failed releasing SQLite VFS resources");
  }
}

export function createWaSqliteExecutor(sqlite3: SQLiteAPI, db: number): SqliteExecutor {
  let queueTail: Promise<void> = Promise.resolve();

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = queueTail.then(fn, fn);
    queueTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  const rawExecutor: SqliteExecutor = {
    async exec(sql: string): Promise<void> {
      await sqlite3.exec(db, sql);
    },

    async run(sql: string, params: readonly unknown[] = []): Promise<SqliteStatementResult> {
      const bound = params.map(normalizeBindParam);
      for await (const stmt of sqlite3.statements(db, sql)) {
        sqlite3.bind_collection(stmt, bound);
        await sqlite3.step(stmt);
      }
      return {
        changes: sqlite3.changes(db),
        lastInsertRowid: sqlite3.last_insert_id(db),
      };
    },

    async get<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<T | null> {
      const bound = params.map(normalizeBindParam);
      let found: T | null = null;
      for await (const stmt of sqlite3.statements(db, sql)) {
        sqlite3.bind_collection(stmt, bound);
        const rc = await sqlite3.step(stmt);
        if (rc === SQLite.SQLITE_ROW) {
          found = buildRowObject<T>(sqlite3, stmt);
        }
        break;
      }
      return found;
    },

    async all<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<T[]> {
      const bound = params.map(normalizeBindParam);
      const rows: T[] = [];
      for await (const stmt of sqlite3.statements(db, sql)) {
        sqlite3.bind_collection(stmt, bound);
        while ((await sqlite3.step(stmt)) === SQLite.SQLITE_ROW) {
          rows.push(buildRowObject<T>(sqlite3, stmt));
        }
      }
      return rows;
    },
  };

  return {
    exec: (sql) => enqueue(() => Promise.resolve(rawExecutor.exec(sql))),
    run: (sql, params) => enqueue(() => Promise.resolve(rawExecutor.run(sql, params))),
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      enqueue(() => Promise.resolve(rawExecutor.get<T>(sql, params))),
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      enqueue(() => Promise.resolve(rawExecutor.all<T>(sql, params))),
    batch: (statements: readonly SqliteBatchStatement[]): Promise<readonly SqliteBatchResult[]> => {
      if (statements.length === 0) return Promise.resolve([]);
      return enqueue(async () => {
        await rawExecutor.exec("BEGIN IMMEDIATE");
        try {
          const results = await executeSqliteBatchStatementsSequentially(rawExecutor, statements);
          await rawExecutor.exec("COMMIT");
          return results;
        } catch (err) {
          try {
            await rawExecutor.exec("ROLLBACK");
          } catch (rollbackErr) {
            console.warn("[sync-engine] Batch rollback failed after error:", rollbackErr);
          }
          throw err;
        }
      });
    },
    transaction: <T>(fn: (tx: SqliteExecutor) => Promise<T> | T) =>
      enqueue(async () => {
        let txTail: Promise<void> = Promise.resolve();
        const enqueueTx = <R>(op: () => Promise<R>): Promise<R> => {
          const next = txTail.then(op, op);
          txTail = next.then(
            () => undefined,
            () => undefined,
          );
          return next;
        };
        const serializedTx: SqliteExecutor = {
          exec: (sql) => enqueueTx(() => Promise.resolve(rawExecutor.exec(sql))),
          run: (sql, params) => enqueueTx(() => Promise.resolve(rawExecutor.run(sql, params))),
          get: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
            enqueueTx(() => Promise.resolve(rawExecutor.get<R>(sql, params))),
          all: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
            enqueueTx(() => Promise.resolve(rawExecutor.all<R>(sql, params))),
          batch: (statements: readonly SqliteBatchStatement[]) =>
            enqueueTx(() => executeSqliteBatchStatementsSequentially(rawExecutor, statements)),
        };
        await rawExecutor.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(serializedTx);
          await txTail;
          await rawExecutor.exec("COMMIT");
          return result;
        } catch (err) {
          await txTail;
          try {
            await rawExecutor.exec("ROLLBACK");
          } catch (rollbackErr) {
            console.warn("[sync-engine] Rollback failed after transaction error:", rollbackErr);
          }
          throw err;
        }
      }),
  };
}

let opfsProbeSequence = 0;

function createOpfsProbeName(): string {
  opfsProbeSequence += 1;
  const suffix = new Uint8Array(4);
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.getRandomValues === "function") {
    cryptoObj.getRandomValues(suffix);
  }
  const randomPart = Array.from(suffix, (b) => b.toString(16).padStart(2, "0")).join("");
  return `.inkade-opfs-probe-${Date.now()}-${opfsProbeSequence.toString(36)}${randomPart}`;
}

export async function defaultProbeOpfsSync(
  getOpfsRoot?: () => Promise<OpfsDirectoryHandleLike>,
): Promise<OpfsSyncProbeResult> {
  try {
    let root: OpfsDirectoryHandleLike;
    if (getOpfsRoot) {
      root = await getOpfsRoot();
    } else {
      if (
        typeof navigator === "undefined" ||
        !("storage" in navigator) ||
        typeof navigator.storage?.getDirectory !== "function"
      ) {
        return { ok: false, reason: "OPFS navigator.storage.getDirectory missing" };
      }
      root = await navigator.storage.getDirectory();
    }
    const probeName = createOpfsProbeName();
    const fileHandle = await root.getFileHandle(probeName, { create: true });
    if (typeof fileHandle.createSyncAccessHandle !== "function") {
      await root.removeEntry(probeName).catch((err) => {
        if (!isNotFoundError(err)) {
          console.warn("[sync-engine] Failed cleaning OPFS probe file:", err);
        }
      });
      return { ok: false, reason: "FileSystemFileHandle.createSyncAccessHandle missing" };
    }
    const accessHandle = await fileHandle.createSyncAccessHandle();
    await accessHandle.close();
    await root.removeEntry(probeName);
    return { ok: true, reason: "OPFS sync access handle verified" };
  } catch (err) {
    return { ok: false, reason: formatSqliteWorkerErrorText(err) };
  }
}

const MAX_DIAGNOSTIC_LIST_ROWS = 50;

interface PendingBlobDiagnosticRow {
  readonly attachment_id: string;
  readonly document_id: string | null;
  readonly status: string;
  readonly byte_size: number;
  readonly blob_storage_ref: string | null;
  readonly orphaned_at: string | null;
}

interface RpcDedupDiagnosticRow {
  readonly request_id: string;
  readonly session_generation: number;
  readonly created_at: number;
}

async function readSqlitePageStats(executor: SqliteExecutor): Promise<SqlitePageStats> {
  const [sizeRow, countRow, freelistRow] = await Promise.all([
    executor.get<{ readonly page_size?: number }>("PRAGMA page_size"),
    executor.get<{ readonly page_count?: number }>("PRAGMA page_count"),
    executor.get<{ readonly freelist_count?: number }>("PRAGMA freelist_count"),
  ]);
  return {
    pageSize: Number(sizeRow?.page_size ?? 0),
    pageCount: Number(countRow?.page_count ?? 0),
    freelistCount: Number(freelistRow?.freelist_count ?? 0),
  };
}

export async function collectSqliteDiagnostics(
  executor: SqliteExecutor,
  info: BrowserSqliteDriverInfo,
): Promise<BrowserSqliteDiagnosticsSnapshot> {
  const [
    outboxRow,
    dlRow,
    blobRow,
    extBlobRow,
    entityRow,
    dedupRow,
    metaRow,
    pageStats,
    outboxRows,
    blobRows,
    dedupRows,
  ] = await Promise.all([
    executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_outbox_mutations"),
    executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_dead_letters"),
    executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_pending_blobs"),
    executor.get<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM local_pending_blobs WHERE blob_storage_ref IS NOT NULL",
    ),
    executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_entities"),
    executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_rpc_dedup"),
    executor.get<{ readonly meta_json: string }>(
      "SELECT meta_json FROM local_replica_meta WHERE key = 'primary'",
    ),
    readSqlitePageStats(executor),
    executor.all<OutboxDiagnosticRow>(
      `SELECT mutation_id, client_seq, partition_key, op_json, status, updated_at
       FROM local_outbox_mutations
       ORDER BY client_seq ASC, created_at ASC, mutation_id ASC
       LIMIT ?`,
      [MAX_DIAGNOSTIC_LIST_ROWS],
    ),
    executor.all<PendingBlobDiagnosticRow>(
      `SELECT attachment_id, document_id, status, byte_size, blob_storage_ref, orphaned_at
       FROM local_pending_blobs
       ORDER BY created_at ASC, attachment_id ASC
       LIMIT ?`,
      [MAX_DIAGNOSTIC_LIST_ROWS],
    ),
    executor.all<RpcDedupDiagnosticRow>(
      `SELECT request_id, session_generation, created_at
       FROM local_rpc_dedup
       ORDER BY created_at ASC, request_id ASC
       LIMIT ?`,
      [MAX_DIAGNOSTIC_LIST_ROWS],
    ),
  ]);

  let syncMeta: BrowserSqliteDiagnosticsSnapshot["syncMeta"] = null;
  if (metaRow) {
    try {
      const parsedMeta = parseReplicaSyncMeta(parseJsonUnknown(metaRow.meta_json), {
        key: "primary",
        syncEpoch: null,
        lastSeq: 0,
        scopeHash: null,
        bootstrapComplete: false,
        bootstrapPhase: "idle",
        bootstrapStartSeq: null,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: null,
      });
      if (parsedMeta) {
        syncMeta = {
          syncEpoch: parsedMeta.syncEpoch,
          lastSeq: parsedMeta.lastSeq,
          bootstrapComplete: parsedMeta.bootstrapComplete,
          bootstrapPhase: parsedMeta.bootstrapPhase,
          protocolVersion: parsedMeta.protocolVersion ?? null,
          workspaceSchemaVersion: parsedMeta.workspaceSchemaVersion ?? null,
        };
      }
    } catch (err) {
      ignoreExpectedError(err, "parse_invalid");
    }
  }

  return {
    namespace: info.namespace,
    vfsKind: info.vfsKind,
    wasmKind: info.wasmKind,
    journalMode: info.journalMode,
    fallbackReason: info.fallbackReason,
    pragmas: info.pragmas,
    pageStats,
    counts: {
      outboxMutations: Number(outboxRow?.cnt ?? 0),
      deadLetters: Number(dlRow?.cnt ?? 0),
      pendingBlobs: Number(blobRow?.cnt ?? 0),
      externalBlobs: Number(extBlobRow?.cnt ?? 0),
      entities: Number(entityRow?.cnt ?? 0),
      rpcDedup: Number(dedupRow?.cnt ?? 0),
    },
    outboxMutations: outboxRows.map(summarizeOutboxDiagnosticRow),
    pendingBlobs: blobRows.map((row) => ({
      attachmentId: row.attachment_id,
      documentId: row.document_id,
      status: row.status,
      byteSize: row.byte_size,
      blobStorageRef: row.blob_storage_ref,
      orphanedAt: row.orphaned_at,
    })),
    rpcDedup: dedupRows.map((row) => ({
      requestId: row.request_id,
      sessionGeneration: row.session_generation,
      createdAt: row.created_at,
    })),
    syncMeta,
    sqliteFilename: info.sqliteFilename,
  };
}

export async function finalizeBrowserSqliteBackend(
  executor: SqliteExecutor,
  meta: {
    readonly namespace: string;
    readonly sessionGeneration: number;
    readonly vfsKind: BrowserVfsKind;
    readonly wasmKind: BrowserWasmKind;
    readonly fallbackReason: string | null;
    readonly sqliteVersion: string;
    readonly sqliteFilename: string;
    readonly closeHandle: () => Promise<void>;
  },
  options: BrowserSqliteOpenOptions,
): Promise<BrowserSqliteBackend> {
  const pragmas = await applySqlitePragmas(executor, {
    journalMode: options.journalMode ?? "DELETE",
    synchronous: options.synchronous ?? "NORMAL",
    cacheSizeKiB: options.cacheSizeKiB,
  });
  await initializeSqliteSyncSchema(executor);

  const info: BrowserSqliteDriverInfo = {
    namespace: meta.namespace,
    sessionGeneration: meta.sessionGeneration,
    vfsKind: meta.vfsKind,
    wasmKind: meta.wasmKind,
    journalMode: pragmas.journalMode || (options.journalMode ?? "DELETE"),
    pragmas,
    fallbackReason: meta.fallbackReason,
    sqliteVersion: meta.sqliteVersion,
    sqliteFilename: meta.sqliteFilename,
  };

  return {
    executor,
    info,
    inspectDiagnostics: () => collectSqliteDiagnostics(executor, info),
    incrementalVacuum: (pages = 200) => runIncrementalVacuum(executor, pages),
    integrityCheck: () => checkSqliteIntegrity(executor),
    close: meta.closeHandle,
  };
}

function assertWasmModuleObject(wasmModule: unknown, label: "sync" | "async"): object {
  if (typeof wasmModule !== "object" || wasmModule === null) {
    throw new Error(`wa-sqlite ${label} module failed to initialize`);
  }
  return wasmModule;
}

async function openNativeSyncOpfsBackend(
  options: BrowserSqliteOpenOptions,
  getOpfsRoot?: () => Promise<OpfsDirectoryHandleLike>,
  syncWasmCache?: SyncWasmPrewarmCache,
): Promise<BrowserSqliteBackend> {
  const locateFile = resolveWasmLocateFile(options.locateSyncWasm, options.syncWasmUrl);
  const prewarmedPromise = takePrewarmedSyncWasm(syncWasmCache, locateFile?.("wa-sqlite.wasm") ?? null);
  const [{ default: SQLiteESMFactorySync }, { OPFSCoopSyncVFS }, prewarmedModule] = await Promise.all([
    import("@journeyapps/wa-sqlite/dist/wa-sqlite.mjs"),
    import("@journeyapps/wa-sqlite/src/examples/OPFSCoopSyncVFS.js"),
    prewarmedPromise
      ? prewarmedPromise.catch((err) => {
          ignoreExpectedError(err, "optimistic_secondary");
          return null;
        })
      : Promise.resolve(null),
  ]);
  const wasmModule = await instantiateSyncWaSqliteModule(
    SQLiteESMFactorySync,
    locateFile,
    prewarmedModule,
    assertWasmModuleObject,
  );
  const sqlite3 = SQLite.Factory(wasmModule);
  patchWaSqliteEmptyBlobBind(sqlite3, wasmModule);
  const safeNs = validateExternalBlobSegment("namespace", options.namespace);
  const filename = getNamespaceSqliteFilename(safeNs);
  const vfs = await OPFSCoopSyncVFS.create(`inkade-opfs-${safeNs}`, wasmModule, {
    prefix: `inkade-${safeNs}:`,
    ...(getOpfsRoot
      ? {
          getRoot: async () => (await getOpfsRoot()) as FileSystemDirectoryHandle,
        }
      : {}),
  });

  let db: number | null = null;
  try {
    sqlite3.vfs_register(vfs, true);
    db = await sqlite3.open_v2(
      filename,
      SQLite.SQLITE_OPEN_CREATE | SQLite.SQLITE_OPEN_READWRITE,
    );
    const executor = createWaSqliteExecutor(sqlite3, db);
    return await finalizeBrowserSqliteBackend(
      executor,
      {
        namespace: safeNs,
        sessionGeneration: options.sessionGeneration ?? 1,
        vfsKind: "opfs",
        wasmKind: "sync",
        fallbackReason: null,
        sqliteVersion: sqlite3.libversion(),
        sqliteFilename: filename,
        closeHandle: async () => {
          try {
            if (db !== null) {
              await sqlite3.close(db);
            }
          } finally {
            db = null;
            await releaseOpfsVfsHandles(vfs);
          }
        },
      },
      options,
    );
  } catch (err) {
    if (db !== null) {
      await sqlite3.close(db).catch((closeErr) => {
        console.warn("[sync-engine] Failed closing OPFS db after init error:", closeErr);
      });
    }
    await releaseOpfsVfsHandles(vfs).catch((releaseErr) => {
      console.warn("[sync-engine] Failed releasing OPFS VFS after init error:", releaseErr);
    });
    throw err;
  }
}

async function openNativeAsyncIdbBackend(
  options: BrowserSqliteOpenOptions,
  fallbackReason: string,
): Promise<BrowserSqliteBackend> {
  const [{ default: SQLiteESMFactoryAsync }, { IDBBatchAtomicVFS }] = await Promise.all([
    import("@journeyapps/wa-sqlite/dist/wa-sqlite-async.mjs"),
    import("@journeyapps/wa-sqlite/src/examples/IDBBatchAtomicVFS.js"),
  ]);

  const locateFile = resolveWasmLocateFile(options.locateAsyncWasm, options.asyncWasmUrl);
  const moduleConfig = locateFile ? { locateFile } : undefined;
  const wasmModule = assertWasmModuleObject(await SQLiteESMFactoryAsync(moduleConfig), "async");
  const sqlite3 = SQLite.Factory(wasmModule);
  patchWaSqliteEmptyBlobBind(sqlite3, wasmModule);
  const safeNs = validateExternalBlobSegment("namespace", options.namespace);
  const filename = getNamespaceSqliteFilename(safeNs);
  const vfs = await IDBBatchAtomicVFS.create(`inkade-idb-${safeNs}`, wasmModule, {
    idbName: getNamespaceIdbVfsDbName(safeNs),
    durability: "strict",
  });

  let db: number | null = null;
  try {
    sqlite3.vfs_register(vfs, true);
    db = await sqlite3.open_v2(
      filename,
      SQLite.SQLITE_OPEN_CREATE | SQLite.SQLITE_OPEN_READWRITE,
    );
    const executor = createWaSqliteExecutor(sqlite3, db);
    return await finalizeBrowserSqliteBackend(
      executor,
      {
        namespace: safeNs,
        sessionGeneration: options.sessionGeneration ?? 1,
        vfsKind: "idb",
        wasmKind: "async",
        fallbackReason,
        sqliteVersion: sqlite3.libversion(),
        sqliteFilename: filename,
        closeHandle: async () => {
          try {
            if (db !== null) {
              await sqlite3.close(db);
            }
          } finally {
            db = null;
            await vfs.close();
          }
        },
      },
      options,
    );
  } catch (err) {
    if (db !== null) {
      await sqlite3.close(db).catch((closeErr) => {
        console.warn("[sync-engine] Failed closing IDB db after init error:", closeErr);
      });
    }
    await vfs.close().catch((closeErr) => {
      console.warn("[sync-engine] Failed closing IDB VFS after init error:", closeErr);
    });
    throw err;
  }
}

/**
 * Opens the Web SQLite backend, defaulting to sync `wa-sqlite.wasm` + `OPFSCoopSyncVFS`
 * (zero COOP/COEP) and dynamically importing async `wa-sqlite-async.wasm` + `IDBBatchAtomicVFS`
 * only when OPFS sync access handles are unavailable or raise `SecurityError`/`NotAllowedError`.
 */
export async function openBrowserSqliteBackend(
  options: BrowserSqliteOpenOptions,
  deps?: WaSqliteBackendDependencies,
): Promise<BrowserSqliteBackend> {
  const safeNs = validateExternalBlobSegment("namespace", options.namespace);
  const normalizedOptions: BrowserSqliteOpenOptions = {
    ...options,
    namespace: safeNs,
  };

  const preferred = normalizedOptions.preferredVfs ?? "auto";
  if (preferred === "idb") {
    const reason = normalizedOptions.fallbackReason ?? "IDBBatchAtomicVFS explicitly requested";
    return deps?.openAsyncIdbBackend
      ? deps.openAsyncIdbBackend(normalizedOptions, reason)
      : openNativeAsyncIdbBackend(normalizedOptions, reason);
  }

  const probe = deps?.probeOpfsSync
    ? await deps.probeOpfsSync()
    : await defaultProbeOpfsSync(deps?.getOpfsRoot);

  if (probe.ok) {
    try {
      return deps?.openSyncOpfsBackend
        ? await deps.openSyncOpfsBackend(normalizedOptions)
        : await openNativeSyncOpfsBackend(normalizedOptions, deps?.getOpfsRoot, deps?.syncWasmCache);
    } catch (err) {
      // Cross-tab split-brain guard: if another tab holds the OPFS database lock, falling back
      // to IDB would silently create a second empty database for the same namespace. Fail loudly
      // instead so the caller joins/reuses the existing leader via Tab RPC.
      if (isOpfsHeldByAnotherTabError(err)) {
        throw describeUnsupportedOpfsOwnershipError(safeNs, err);
      }
      if (preferred === "opfs" && !hasErrorName(err, SECURITY_OR_PERMISSION_ERRORS)) {
        throw err;
      }
      const fallbackReason = formatSqliteWorkerErrorText(err);
      return deps?.openAsyncIdbBackend
        ? deps.openAsyncIdbBackend(normalizedOptions, fallbackReason)
        : openNativeAsyncIdbBackend(normalizedOptions, fallbackReason);
    }
  }

  if (preferred === "opfs") {
    throw new Error(`OPFS SQLite requested but unavailable: ${probe.reason}`);
  }
  if (OPFS_HELD_REASON_RE.test(probe.reason)) {
    throw describeUnsupportedOpfsOwnershipError(safeNs, probe.reason);
  }

  return deps?.openAsyncIdbBackend
    ? deps.openAsyncIdbBackend(normalizedOptions, probe.reason)
    : openNativeAsyncIdbBackend(normalizedOptions, probe.reason);
}

async function resolveStorageHandlesForDestroy(deps?: WaSqliteBackendDependencies): Promise<{
  readonly opfsRoot: OpfsDirectoryHandleLike | null;
  readonly idbFactory: IDBFactory | null;
  readonly cacheStorage: CacheStorageLike | null;
  readonly lookupErrors: string[];
}> {
  const lookupErrors: string[] = [];
  let opfsRoot: OpfsDirectoryHandleLike | null = null;
  if (deps?.getOpfsRoot) {
    try {
      opfsRoot = await deps.getOpfsRoot();
    } catch (err) {
      lookupErrors.push(`OPFS getOpfsRoot failed: ${formatSqliteWorkerErrorText(err)}`);
    }
  } else if (
    typeof navigator !== "undefined" &&
    "storage" in navigator &&
    typeof navigator.storage?.getDirectory === "function"
  ) {
    try {
      opfsRoot = await navigator.storage.getDirectory();
    } catch (err) {
      if (!hasErrorName(err, SECURITY_OR_PERMISSION_ERRORS)) {
        lookupErrors.push(
          `navigator.storage.getDirectory failed: ${formatSqliteWorkerErrorText(err)}`,
        );
      }
    }
  }

  const idbFactory =
    deps?.idbFactory === undefined ? (globalThis.indexedDB ?? null) : deps.idbFactory;
  const cacheStorage =
    deps?.cacheStorage === undefined ? (globalThis.caches ?? null) : deps.cacheStorage;

  return { opfsRoot, idbFactory, cacheStorage, lookupErrors };
}

/**
 * Physically removes OPFS `.sqlite`/`-wal`/`-shm`/`-journal` + `inkade-blobs/${namespace}/`,
 * IDB VFS/blob databases, and `CacheStorage("inkade-att-${namespace}")`. Never swallows failures.
 */
export async function destroyBrowserNamespaceStorage(
  namespace: string,
  sessionGeneration: number,
  deps?: WaSqliteBackendDependencies,
): Promise<DestroyNamespaceResult> {
  const safeNs = validateExternalBlobSegment("namespace", namespace);
  const errors: string[] = [];
  const deletedOpfsFiles: string[] = [];
  const deletedIdbDatabases: string[] = [];
  let deletedExternalBlobDir = false;
  let deletedAttachmentCache = false;

  const { opfsRoot, idbFactory, cacheStorage, lookupErrors } =
    await resolveStorageHandlesForDestroy(deps);
  errors.push(...lookupErrors);

  if (opfsRoot) {
    const dbFile = getNamespaceSqliteFilename(safeNs);
    const dbTargets = [dbFile, `${dbFile}-wal`, `${dbFile}-shm`, `${dbFile}-journal`];
    for (const target of dbTargets) {
      try {
        await removeOpfsEntryWithHeldRetry(opfsRoot, target);
        deletedOpfsFiles.push(target);
      } catch (err) {
        if (!isNotFoundError(err)) {
          errors.push(`Failed removing OPFS file "${target}": ${formatSqliteWorkerErrorText(err)}`);
        }
      }
    }
    try {
      const blobsDir = await opfsRoot.getDirectoryHandle(DEFAULT_OPFS_BLOB_DIR, { create: false });
      await removeOpfsEntryWithHeldRetry(blobsDir, safeNs, { recursive: true });
      deletedExternalBlobDir = true;
    } catch (err) {
      if (!isNotFoundError(err)) {
        errors.push(
          `Failed removing OPFS external blob dir "${DEFAULT_OPFS_BLOB_DIR}/${safeNs}": ${formatSqliteWorkerErrorText(err)}`,
        );
      }
    }
  }

  if (idbFactory) {
    const idbNames = [
      getNamespaceIdbVfsDbName(safeNs),
      `${DEFAULT_IDB_BLOB_DB_PREFIX}${safeNs}`,
    ];
    for (const dbName of idbNames) {
      try {
        await deleteIdbDatabaseExplicit(idbFactory, dbName);
        deletedIdbDatabases.push(dbName);
      } catch (err) {
        errors.push(
          `Failed deleting IDB database "${dbName}": ${formatSqliteWorkerErrorText(err)}`,
        );
      }
    }
  }

  if (cacheStorage) {
    const cacheName = getNamespaceAttachmentCacheName(safeNs);
    try {
      deletedAttachmentCache = await cacheStorage.delete(cacheName);
    } catch (err) {
      errors.push(
        `Failed deleting CacheStorage "${cacheName}": ${formatSqliteWorkerErrorText(err)}`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    namespace: safeNs,
    sessionGeneration,
    deletedOpfsFiles,
    deletedExternalBlobDir,
    deletedIdbDatabases,
    deletedAttachmentCache,
    errors,
  };
}
