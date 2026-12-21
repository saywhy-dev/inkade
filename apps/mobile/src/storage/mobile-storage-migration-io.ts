import { ENTITY_TYPE_MANIFEST_HASH, sha256Hex } from "@inkade/core";
import {
  ignoreExpectedError,
  parsePersistedGenerationFence,
  serializeStorageMigrationRecord,
  STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
  type StorageMigrationCounts,
  type StorageMigrationPhase,
  type StorageMigrationRecord,
} from "@inkade/core/worker-safe";
import { checkSqliteIntegrity, ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES } from "./keys.ts";
import { listKvKeys, readKvString, removeKvKey, writeKvStringStrict } from "./kv.ts";
import { MobileStaleWriterError } from "./mobile-storage-fence.ts";
import {
  deleteMobileSyncNamespacePhysically,
  MOBILE_SYNC_SCHEMA_CONTRACT_KEY,
  openRawMobileSqliteExecutor,
} from "./sync-sqlite-store.ts";

export type MobileStorageMigrationFaultPoint =
  | "stage2_copy_outbox"
  | "stage2_copy_blobs"
  | "stage2_copy_meta"
  | "stage3_reconcile"
  | "stage4_before_record_write"
  | "stage4_after_record_write"
  | "stage5_verify"
  | "stage6_before_cleanup"
  | "stage6_during_cleanup";

export type MobileStorageMigrationStage =
  | MobileStorageMigrationFaultPoint
  | "stage1_isolate"
  | "stage2_copy"
  | "stage3_reconcile"
  | "stage4_commit"
  | "stage5_verify"
  | "stage6_cleanup";

export type MobileStorageMigrationErrorCode =
  | "CORRUPT_GENERATION_FENCE"
  | "CORRUPT_MIGRATION_RECORD"
  | "DISK_FULL"
  | "RECONCILIATION_FAILED"
  | "VERIFICATION_FAILED"
  | "STALE_WRITER_BLOCKED"
  | "CLEANUP_FAILED"
  | "IO_FAILED";

export class MobileStorageMigrationError extends Error {
  readonly code: MobileStorageMigrationErrorCode;
  readonly stage: MobileStorageMigrationStage;
  readonly recoverable: boolean;
  constructor(
    code: MobileStorageMigrationErrorCode,
    stage: MobileStorageMigrationStage,
    message: string,
    options?: {
      readonly cause?: unknown;
      readonly recoverable?: boolean | undefined;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "MobileStorageMigrationError";
    this.code = code;
    this.stage = stage;
    this.recoverable = options?.recoverable !== undefined ? options.recoverable : code === "DISK_FULL";
  }
}

export interface MobileStorageMigrationKvAdapter {
  readonly read: (key: string) => string | null;
  readonly writeStrict: (key: string, value: string) => void;
  readonly remove: (key: string) => void;
  readonly listKeys: () => readonly string[];
}

export const DEFAULT_MIGRATION_KV_ADAPTER: MobileStorageMigrationKvAdapter = {
  read: readKvString,
  writeStrict: writeKvStringStrict,
  remove: removeKvKey,
  listKeys: listKvKeys,
};

const OUTBOX_TABLES_TO_COPY = [
  "local_outbox_mutations",
  "local_dead_letters",
  "local_pending_blobs",
  "local_sync_diagnostics",
  "local_merge_reviews",
  "local_client_aliases",
  "local_rpc_dedup",
  "local_outbox_meta",
] as const;

const DROP_REPLICA_SQL_RE =
  /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?local_replica_(?:entities|meta|fts|fts_rowid_map|property_index|tags)\b/i;
const DISK_FULL_MESSAGE_RE =
  /ENOSPC|SQLITE_FULL|database or disk is full|no space left on device|quotaexceedederror|disk full/i;

const PRESERVED_SINGLETON_KV_KEYS = [
  MOBILE_KV_KEYS.credentials,
  MOBILE_KV_KEYS.whoamiCache,
  MOBILE_KV_KEYS.sessionGenerationFence,
  MOBILE_KV_KEYS.pendingVoiceQueue,
  MOBILE_KV_KEYS.pendingVoiceQueueBackup,
] as const;

function isDiskFullError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const code = "code" in error ? String((error as { readonly code?: unknown }).code) : "";
    const name = "name" in error ? String((error as { readonly name?: unknown }).name) : "";
    if (code === "ENOSPC" || code === "SQLITE_FULL" || name === "QuotaExceededError") {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return DISK_FULL_MESSAGE_RE.test(message);
}

export function toTypedMigrationError(
  error: unknown,
  stage: MobileStorageMigrationStage,
  fallbackCode: MobileStorageMigrationErrorCode = "IO_FAILED",
): MobileStorageMigrationError {
  if (error instanceof MobileStorageMigrationError) return error;
  if (error instanceof MobileStaleWriterError) {
    return new MobileStorageMigrationError("STALE_WRITER_BLOCKED", stage, error.message, {
      cause: error,
      recoverable: false,
    });
  }
  if (isDiskFullError(error)) {
    const msg = error instanceof Error ? error.message : String(error);
    return new MobileStorageMigrationError("DISK_FULL", stage, `Disk full during ${stage}: ${msg}`, {
      cause: error,
      recoverable: true,
    });
  }
  const msg = error instanceof Error ? error.message : String(error);
  return new MobileStorageMigrationError(fallbackCode, stage, msg, {
    cause: error,
    recoverable:
      fallbackCode !== "CORRUPT_GENERATION_FENCE" && fallbackCode !== "CORRUPT_MIGRATION_RECORD",
  });
}

export function buildContractValue(storageVersion: number): string {
  return `${storageVersion}:${ENTITY_TYPE_MANIFEST_HASH}`;
}

function quoteSqlIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return new Uint8Array(0);
}

export function wrapWithDropReplicaGuard(
  rawExecutor: SqliteExecutor,
  onDropDetected: () => void,
): SqliteExecutor {
  const inspectSql = (sql: string): void => {
    if (DROP_REPLICA_SQL_RE.test(sql)) onDropDetected();
  };
  const hasBatch = typeof rawExecutor.batch === "function";
  const hasTransaction = typeof rawExecutor.transaction === "function";
  return {
    exec: (sql) => {
      inspectSql(sql);
      return rawExecutor.exec(sql);
    },
    run: (sql, params) => {
      inspectSql(sql);
      return rawExecutor.run(sql, params);
    },
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      inspectSql(sql);
      return rawExecutor.get<T>(sql, params);
    },
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      inspectSql(sql);
      return rawExecutor.all<T>(sql, params);
    },
    ...(hasBatch
      ? {
          batch: (statements) => {
            for (const stmt of statements) inspectSql(stmt.sql);
            if (!rawExecutor.batch) {
              return Promise.reject(new Error("SQLite executor does not support batch"));
            }
            return rawExecutor.batch(statements);
          },
        }
      : {}),
    ...(hasTransaction
      ? {
          transaction: <T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> => {
            if (!rawExecutor.transaction) {
              return Promise.reject(new Error("SQLite executor does not support transactions"));
            }
            return rawExecutor.transaction((tx) => fn(wrapWithDropReplicaGuard(tx, onDropDetected)));
          },
        }
      : {}),
  };
}

export function assertFenceHealthy(kv: MobileStorageMigrationKvAdapter): void {
  const parsed = parsePersistedGenerationFence(kv.read(MOBILE_KV_KEYS.sessionGenerationFence));
  if (parsed !== null && !parsed.ok) {
    throw new MobileStorageMigrationError(
      "CORRUPT_GENERATION_FENCE",
      "stage1_isolate",
      `Refusing storage migration with corrupt generation fence (${parsed.reason}): ${parsed.detail}`,
      { recoverable: false },
    );
  }
}

export function collectPreservedKvSnapshot(kv: MobileStorageMigrationKvAdapter): {
  readonly entries: ReadonlyMap<string, string | null>;
  readonly draftCount: number;
} {
  const entries = new Map<string, string | null>();
  for (const key of PRESERVED_SINGLETON_KV_KEYS) {
    entries.set(key, kv.read(key));
  }
  let draftCount = 0;
  for (const key of kv.listKeys()) {
    if (
      key.startsWith(MOBILE_KV_PREFIXES.crashDraft) ||
      key.startsWith(MOBILE_KV_PREFIXES.isolatedPersonalDraft)
    ) {
      entries.set(key, kv.read(key));
      draftCount += 1;
    }
  }
  return { entries, draftCount };
}

function assertPreservedKvUnchanged(
  snapshot: ReadonlyMap<string, string | null>,
  kv: MobileStorageMigrationKvAdapter,
  stage: MobileStorageMigrationStage,
): void {
  for (const [key, expected] of snapshot.entries()) {
    if (kv.read(key) !== expected) {
      throw new MobileStorageMigrationError(
        "RECONCILIATION_FAILED",
        stage,
        `Preserved KV key "${key}" changed unexpectedly during migration`,
        { recoverable: true },
      );
    }
  }
}

function verifyPendingVoiceQueueFiles(
  kv: MobileStorageMigrationKvAdapter,
  verifyExists?: (uri: string) => boolean,
): void {
  if (!verifyExists) return;
  const raw = kv.read(MOBILE_KV_KEYS.pendingVoiceQueue);
  if (!raw) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (typeof item !== "object" || item === null || !("asset" in item)) continue;
      const asset = (item as { readonly asset?: unknown }).asset;
      if (typeof asset !== "object" || asset === null) continue;
      const uri = (asset as { readonly persistedUri?: unknown }).persistedUri;
      if (typeof uri === "string" && uri.trim().length > 0) {
        const exists = verifyExists(uri.trim());
        if (!exists) {
          throw new MobileStorageMigrationError(
            "RECONCILIATION_FAILED",
            "stage3_reconcile",
            `Pending voice queue file missing on disk: "${uri.trim()}"`,
            { recoverable: true },
          );
        }
      }
    }
  } catch (err) {
    if (err instanceof MobileStorageMigrationError) throw err;
    ignoreExpectedError(err, "parse_invalid");
  }
}

async function listTableColumns(executor: SqliteExecutor, tableName: string): Promise<string[]> {
  const rows = await executor.all<{ readonly name?: unknown }>(
    `PRAGMA table_info(${quoteSqlIdent(tableName)})`,
  );
  return rows
    .map((row) => row.name)
    .filter((name): name is string => typeof name === "string" && name.length > 0);
}

async function readTableCount(executor: SqliteExecutor, tableName: string): Promise<number> {
  if ((await listTableColumns(executor, tableName)).length === 0) return 0;
  const row = await executor.get<{ readonly cnt?: unknown }>(
    `SELECT COUNT(*) AS cnt FROM ${quoteSqlIdent(tableName)}`,
  );
  return typeof row?.cnt === "number" ? row.cnt : 0;
}

async function readNonContractMetaCount(executor: SqliteExecutor): Promise<number> {
  if ((await listTableColumns(executor, "local_outbox_meta")).length === 0) return 0;
  const row = await executor.get<{ readonly cnt?: unknown }>(
    "SELECT COUNT(*) AS cnt FROM local_outbox_meta WHERE key <> ?",
    [MOBILE_SYNC_SCHEMA_CONTRACT_KEY],
  );
  return typeof row?.cnt === "number" ? row.cnt : 0;
}

export async function computeClientIdHash(executor: SqliteExecutor): Promise<string | null> {
  if ((await listTableColumns(executor, "local_outbox_meta")).length > 0) {
    const metaRow = await executor.get<{ readonly value_text?: unknown }>(
      "SELECT value_text FROM local_outbox_meta WHERE key = 'client_id'",
    );
    if (typeof metaRow?.value_text === "string" && metaRow.value_text.trim().length > 0) {
      return sha256Hex(metaRow.value_text);
    }
  }
  const clientIds = new Set<string>();
  for (const tableName of ["local_outbox_mutations", "local_dead_letters"] as const) {
    if (!(await listTableColumns(executor, tableName)).includes("client_id")) continue;
    const rows = await executor.all<{ readonly client_id?: unknown }>(
      `SELECT DISTINCT client_id FROM ${quoteSqlIdent(tableName)} ORDER BY client_id ASC`,
    );
    for (const row of rows) {
      if (typeof row.client_id === "string" && row.client_id.length > 0) {
        clientIds.add(row.client_id);
      }
    }
  }
  const sorted = [...clientIds].sort();
  const first = sorted[0];
  if (first === undefined) return null;
  return sha256Hex(sorted.length === 1 ? first : sorted.join("|"));
}

export async function readPendingBlobChecksums(
  executor: SqliteExecutor,
  stage: MobileStorageMigrationStage,
): Promise<Readonly<Record<string, string>>> {
  if ((await listTableColumns(executor, "local_pending_blobs")).length === 0) return {};
  const rows = await executor.all<Record<string, unknown>>(
    "SELECT attachment_id, sha256, bytes_blob FROM local_pending_blobs ORDER BY attachment_id ASC",
  );
  const checksums: Record<string, string> = {};
  for (const row of rows) {
    const attId = typeof row.attachment_id === "string" ? row.attachment_id : "";
    const storedSha = typeof row.sha256 === "string" ? row.sha256 : "";
    if (!attId || !storedSha) {
      throw new MobileStorageMigrationError(
        "RECONCILIATION_FAILED",
        stage,
        `Pending blob row missing attachment_id or sha256 during ${stage}`,
      );
    }
    const bytes = toUint8Array(row.bytes_blob);
    if (bytes.byteLength > 0 && sha256Hex(bytes) !== storedSha) {
      throw new MobileStorageMigrationError(
        "RECONCILIATION_FAILED",
        stage,
        `Pending blob SHA-256 mismatch for "${attId}" during ${stage}`,
      );
    }
    checksums[`blob:${attId}`] = storedSha;
  }
  return checksums;
}

async function copyTableVerbatim(
  source: SqliteExecutor,
  target: SqliteExecutor,
  tableName: (typeof OUTBOX_TABLES_TO_COPY)[number],
): Promise<void> {
  const sourceCols = await listTableColumns(source, tableName);
  if (sourceCols.length === 0) return;
  const targetCols = new Set(await listTableColumns(target, tableName));
  const commonCols = sourceCols.filter((col) => targetCols.has(col));
  if (commonCols.length === 0) return;

  const quotedTable = quoteSqlIdent(tableName);
  const selectList = commonCols.map(quoteSqlIdent).join(", ");
  const placeholders = commonCols.map(() => "?").join(", ");
  const rows =
    tableName === "local_outbox_meta"
      ? await source.all<Record<string, unknown>>(
          `SELECT ${selectList} FROM ${quotedTable} WHERE key <> ?`,
          [MOBILE_SYNC_SCHEMA_CONTRACT_KEY],
        )
      : await source.all<Record<string, unknown>>(`SELECT ${selectList} FROM ${quotedTable}`);

  await target.run(`DELETE FROM ${quotedTable}`);
  for (const row of rows) {
    await target.run(
      `INSERT INTO ${quotedTable} (${selectList}) VALUES (${placeholders})`,
      commonCols.map((col) => row[col]),
    );
  }
}

export async function readMigrationCounts(
  executor: SqliteExecutor,
  draftCount: number,
): Promise<StorageMigrationCounts> {
  return {
    outbox: await readTableCount(executor, "local_outbox_mutations"),
    deadLetters: await readTableCount(executor, "local_dead_letters"),
    pendingBlobs: await readTableCount(executor, "local_pending_blobs"),
    aliases: await readTableCount(executor, "local_client_aliases"),
    drafts: draftCount,
  };
}

export function countsEqual(a: StorageMigrationCounts, b: StorageMigrationCounts): boolean {
  return (
    a.outbox === b.outbox &&
    a.deadLetters === b.deadLetters &&
    a.pendingBlobs === b.pendingBlobs &&
    a.aliases === b.aliases &&
    a.drafts === b.drafts
  );
}

export function buildMigrationRecord(params: {
  readonly fromStorageVersion: number;
  readonly toStorageVersion: number;
  readonly fromNamespace: string;
  readonly toNamespace: string;
  readonly phase: StorageMigrationPhase;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly committedAt: string | null;
  readonly completedAt: string | null;
  readonly checksums: Readonly<Record<string, string>>;
  readonly counts: StorageMigrationCounts;
  readonly clientIdHash: string | null;
  readonly lastError: string | null;
}): StorageMigrationRecord {
  return {
    schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
    surface: "mobile",
    ...params,
  };
}

export function writeMigrationRecordStrict(
  kv: MobileStorageMigrationKvAdapter,
  record: StorageMigrationRecord,
  stage: MobileStorageMigrationStage,
): void {
  try {
    kv.writeStrict(MOBILE_KV_KEYS.storageMigrationV3ToV4, serializeStorageMigrationRecord(record));
  } catch (err) {
    throw toTypedMigrationError(err, stage);
  }
}

export async function safeDeletePartialTarget(
  targetDbName: string,
  deleteFn: (
    dbName: string,
    options?: { readonly persisted?: boolean | undefined },
  ) => Promise<void> = deleteMobileSyncNamespacePhysically,
): Promise<void> {
  try {
    await deleteFn(targetDbName, { persisted: true });
  } catch (cleanupErr) {
    ignoreExpectedError(cleanupErr, "cleanup_best_effort");
  }
}

async function reconcileCopiedDatabases(
  sourceExec: SqliteExecutor,
  targetExec: SqliteExecutor,
  kvSnapshot: { readonly entries: ReadonlyMap<string, string | null>; readonly draftCount: number },
  kv: MobileStorageMigrationKvAdapter,
): Promise<{
  readonly counts: StorageMigrationCounts;
  readonly clientIdHash: string | null;
  readonly checksums: Readonly<Record<string, string>>;
}> {
  const sourceCounts = await readMigrationCounts(sourceExec, kvSnapshot.draftCount);
  const targetCounts = await readMigrationCounts(targetExec, kvSnapshot.draftCount);
  if (!countsEqual(sourceCounts, targetCounts)) {
    throw new MobileStorageMigrationError(
      "RECONCILIATION_FAILED",
      "stage3_reconcile",
      "Outbox zone table row counts differ between source v3 and target v4",
    );
  }
  for (const extra of ["local_merge_reviews", "local_sync_diagnostics", "local_rpc_dedup"] as const) {
    if ((await readTableCount(sourceExec, extra)) !== (await readTableCount(targetExec, extra))) {
      throw new MobileStorageMigrationError(
        "RECONCILIATION_FAILED",
        "stage3_reconcile",
        `Table "${extra}" row count differs between source and target`,
      );
    }
  }
  if ((await readNonContractMetaCount(sourceExec)) !== (await readNonContractMetaCount(targetExec))) {
    throw new MobileStorageMigrationError(
      "RECONCILIATION_FAILED",
      "stage3_reconcile",
      "Non-contract local_outbox_meta row count differs between source and target",
    );
  }
  const sourceBlobs = await readPendingBlobChecksums(sourceExec, "stage3_reconcile");
  const targetBlobs = await readPendingBlobChecksums(targetExec, "stage3_reconcile");
  if (
    Object.keys(sourceBlobs).length !== Object.keys(targetBlobs).length ||
    Object.entries(sourceBlobs).some(([k, v]) => targetBlobs[k] !== v)
  ) {
    throw new MobileStorageMigrationError(
      "RECONCILIATION_FAILED",
      "stage3_reconcile",
      "Pending blob SHA-256 checksums differ between source and target",
    );
  }
  const sourceClientHash = await computeClientIdHash(sourceExec);
  const targetClientHash = await computeClientIdHash(targetExec);
  if (sourceClientHash !== targetClientHash) {
    throw new MobileStorageMigrationError(
      "RECONCILIATION_FAILED",
      "stage3_reconcile",
      "clientIdHash differs between source and target",
    );
  }
  const integrity = await checkSqliteIntegrity(targetExec);
  if (!integrity.ok) {
    throw new MobileStorageMigrationError(
      "RECONCILIATION_FAILED",
      "stage3_reconcile",
      `Target SQLite integrity_check failed: ${integrity.messages.join("; ")}`,
    );
  }
  assertPreservedKvUnchanged(kvSnapshot.entries, kv, "stage3_reconcile");
  return {
    counts: targetCounts,
    clientIdHash: targetClientHash,
    checksums: {
      ...targetBlobs,
      ...(targetClientHash ? { clientIdHash: targetClientHash } : {}),
    },
  };
}

export async function copyAndReconcileSourceToTarget(params: {
  readonly sourceDbName: string;
  readonly targetDbName: string;
  readonly kv: MobileStorageMigrationKvAdapter;
  readonly verifyVoiceFileExists?: ((uri: string) => boolean) | undefined;
  readonly faultInjector?:
    | ((point: MobileStorageMigrationFaultPoint) => void | Promise<void>)
    | undefined;
  readonly onReconcileStart?: (() => void) | undefined;
  readonly onDropDetected: () => void;
}): Promise<{
  readonly counts: StorageMigrationCounts;
  readonly clientIdHash: string | null;
  readonly checksums: Readonly<Record<string, string>>;
}> {
  const kvSnapshot = collectPreservedKvSnapshot(params.kv);
  verifyPendingVoiceQueueFiles(params.kv, params.verifyVoiceFileExists);
  const sourceHandle = await openRawMobileSqliteExecutor(params.sourceDbName);
  let targetHandle: Awaited<ReturnType<typeof openRawMobileSqliteExecutor>> | null = null;
  try {
    const sourceExec = wrapWithDropReplicaGuard(sourceHandle.executor, params.onDropDetected);
    await sourceExec.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    targetHandle = await openRawMobileSqliteExecutor(params.targetDbName);
    const targetExec = wrapWithDropReplicaGuard(targetHandle.executor, params.onDropDetected);
    await ensureSqliteSyncSchema(targetExec);
    for (const tableName of OUTBOX_TABLES_TO_COPY) {
      if (tableName === "local_outbox_mutations") {
        await params.faultInjector?.("stage2_copy_outbox");
      } else if (tableName === "local_pending_blobs") {
        await params.faultInjector?.("stage2_copy_blobs");
      } else if (tableName === "local_outbox_meta") {
        await params.faultInjector?.("stage2_copy_meta");
      }
      await copyTableVerbatim(sourceExec, targetExec, tableName);
    }
    params.onReconcileStart?.();
    await params.faultInjector?.("stage3_reconcile");
    return await reconcileCopiedDatabases(sourceExec, targetExec, kvSnapshot, params.kv);
  } finally {
    if (targetHandle) await targetHandle.close();
    await sourceHandle.close();
  }
}

export function tryRecordPreCommitAbort(
  kv: MobileStorageMigrationKvAdapter,
  base: {
    readonly fromStorageVersion: number;
    readonly toStorageVersion: number;
    readonly fromNamespace: string;
    readonly toNamespace: string;
    readonly startedAt: string;
    readonly now: () => string;
  },
  errMessage: string,
): void {
  try {
    const abortedRecord = buildMigrationRecord({
      ...base,
      phase: "aborted",
      updatedAt: base.now(),
      committedAt: null,
      completedAt: null,
      checksums: {},
      counts: { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
      clientIdHash: null,
      lastError: errMessage,
    });
    kv.writeStrict(
      MOBILE_KV_KEYS.storageMigrationV3ToV4,
      serializeStorageMigrationRecord(abortedRecord),
    );
  } catch (kvErr) {
    ignoreExpectedError(kvErr, "storage_quota");
  }
}
