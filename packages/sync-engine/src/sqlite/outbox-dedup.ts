import type { RpcDedupErrorCode, RpcDedupRecord, SqliteExecutor } from "../types/index.ts";
import { parseJsonUnknown, runInSqliteTransaction } from "./tx.ts";

export type { RpcDedupErrorCode };

export const DEFAULT_RPC_DEDUP_RETENTION_MS = 5 * 60 * 1000;
const RPC_DEDUP_PRUNED_BEFORE_META_KEY = "rpc_dedup_pruned_before_ms";

export class SqliteRpcError extends Error {
  readonly code: RpcDedupErrorCode;

  constructor(code: RpcDedupErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SqliteRpcError";
    this.code = code;
  }
}

interface RpcDedupRow {
  readonly request_id: string;
  readonly session_generation: number;
  readonly result_json: string;
  readonly created_at: number;
}

export interface RpcDedupDecisionOptions {
  readonly requestId: string;
  readonly sessionGeneration?: number | undefined;
  readonly sentAtMs: number;
  readonly activeSessionGeneration?: number | undefined;
  readonly retentionMs?: number | undefined;
  readonly nowMs?: number | undefined;
}

export interface RpcDedupLedger {
  getRpcDedup?(requestId: string): Promise<RpcDedupRecord | null>;
  putRpcDedup?(record: RpcDedupRecord): Promise<void>;
  getRpcDedupPrunedBeforeMs?(): Promise<number | null>;
}

export interface RpcDedupExecuteOptions<T> extends RpcDedupDecisionOptions {
  readonly execute: (tx: SqliteExecutor) => Promise<T> | T;
  readonly decodeResult?: ((raw: unknown) => T) | undefined;
}

export interface RpcDedupDecodedExecuteOptions<T> extends RpcDedupExecuteOptions<T> {
  readonly decodeResult: (raw: unknown) => T;
}

export interface RpcDedupLedgerExecuteOptions<T> extends RpcDedupDecisionOptions {
  readonly execute: () => Promise<T> | T;
  readonly decodeResult?: ((raw: unknown) => T) | undefined;
}

export interface RpcDedupLedgerDecodedExecuteOptions<T> extends RpcDedupLedgerExecuteOptions<T> {
  readonly decodeResult: (raw: unknown) => T;
}

export interface RpcDedupExecuteResult<T> {
  readonly replayed: boolean;
  readonly result: T;
}

export async function getRpcDedupRecordSql(
  executor: SqliteExecutor,
  requestId: string,
): Promise<RpcDedupRecord | null> {
  const row = await executor.get<RpcDedupRow>(
    `SELECT request_id, session_generation, result_json, created_at
     FROM local_rpc_dedup
     WHERE request_id = ?`,
    [requestId],
  );
  if (!row) return null;
  return {
    requestId: row.request_id,
    sessionGeneration: Number(row.session_generation),
    resultJson: row.result_json,
    createdAt: Number(row.created_at),
  };
}

export async function putRpcDedupRecordSql(
  executor: SqliteExecutor,
  record: RpcDedupRecord,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(request_id) DO UPDATE SET
       session_generation = excluded.session_generation,
       result_json = excluded.result_json,
       created_at = excluded.created_at`,
    [record.requestId, record.sessionGeneration, record.resultJson, record.createdAt],
  );
}

export async function getRpcDedupPrunedBeforeMsSql(
  executor: SqliteExecutor,
): Promise<number | null> {
  const row = await executor.get<{ readonly value_text: string }>(
    "SELECT value_text FROM local_outbox_meta WHERE key = ?",
    [RPC_DEDUP_PRUNED_BEFORE_META_KEY],
  );
  if (!row) return null;
  const parsed = Number(row.value_text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Deletes `local_rpc_dedup` rows with `created_at <= cutoffMs` and records `cutoffMs`
 * monotonically in `local_outbox_meta` so late retries from before the cutoff are explicitly
 * rejected with `RPC_REQUEST_EXPIRED` instead of re-executing as brand-new writes.
 */
export async function pruneRpcDedupSql(
  executor: SqliteExecutor,
  cutoffMs: number,
): Promise<number> {
  const safeCutoff = Math.floor(cutoffMs);
  const existingCutoff = await getRpcDedupPrunedBeforeMsSql(executor);
  const nextCutoff = existingCutoff !== null ? Math.max(existingCutoff, safeCutoff) : safeCutoff;

  await executor.run(
    `INSERT INTO local_outbox_meta (key, value_text)
     VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text`,
    [RPC_DEDUP_PRUNED_BEFORE_META_KEY, String(nextCutoff)],
  );

  const res = await executor.run(
    "DELETE FROM local_rpc_dedup WHERE created_at <= ?",
    [safeCutoff],
  );
  return Number(res.changes ?? 0);
}

function isSafeNonNegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateGenerationAndWindow(
  options: RpcDedupDecisionOptions,
  retentionMs: number,
  nowMs: number,
): void {
  const activeGen = options.activeSessionGeneration;
  if (activeGen !== undefined && !isSafeNonNegativeInteger(activeGen)) {
    throw new SqliteRpcError(
      "RPC_STALE_GENERATION",
      `Rejected invalid active RPC generation ${String(activeGen)} for request ${options.requestId}`,
    );
  }
  if (
    options.sessionGeneration !== undefined &&
    (!isSafeNonNegativeInteger(options.sessionGeneration) ||
      (activeGen !== undefined && options.sessionGeneration < activeGen))
  ) {
    throw new SqliteRpcError(
      "RPC_STALE_GENERATION",
      `Rejected stale RPC generation ${String(options.sessionGeneration)} (< active ${String(activeGen)}) for request ${options.requestId}`,
    );
  }
  if (
    !Number.isFinite(options.sentAtMs) ||
    !Number.isFinite(nowMs) ||
    nowMs - options.sentAtMs > retentionMs
  ) {
    throw new SqliteRpcError(
      "RPC_REQUEST_EXPIRED",
      `RPC request "${options.requestId}" exceeded dedup retention window (${retentionMs}ms)`,
    );
  }
}

function decodeCachedRpcResult(
  existing: RpcDedupRecord,
  decodeResult: ((raw: unknown) => unknown) | undefined,
): unknown {
  let parsed: unknown;
  try {
    parsed = parseJsonUnknown(existing.resultJson);
  } catch (error) {
    throw new SqliteRpcError(
      "RPC_DEDUP_CACHE_CORRUPT",
      `Corrupt RPC dedup cache JSON for request "${existing.requestId}"`,
      { cause: error },
    );
  }
  if (!decodeResult) return parsed;
  try {
    return decodeResult(parsed);
  } catch (error) {
    throw new SqliteRpcError(
      "RPC_DEDUP_CACHE_CORRUPT",
      `Invalid RPC dedup cache payload for request "${existing.requestId}"`,
      { cause: error },
    );
  }
}

/**
 * Single fail-closed RPC dedup decision engine shared by SQLite `local_rpc_dedup` and the
 * engine's direct-request ledger (`MemoryOutboxStore` / `SqliteOutboxStore`).
 * Replays hit results within the retention window, rejects stale generations and
 * expired/pruned requests, and fails closed when a cached payload is corrupt.
 */
export async function executeWithRpcDedupLedger<T>(
  ledger: RpcDedupLedger,
  options: RpcDedupLedgerDecodedExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<T>>;
export async function executeWithRpcDedupLedger<T>(
  ledger: RpcDedupLedger,
  options: RpcDedupLedgerExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<unknown>>;
export async function executeWithRpcDedupLedger<T>(
  ledger: RpcDedupLedger,
  options: RpcDedupLedgerExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<unknown>> {
  const retentionMs = options.retentionMs ?? DEFAULT_RPC_DEDUP_RETENTION_MS;
  const nowMs = options.nowMs ?? Date.now();
  validateGenerationAndWindow(options, retentionMs, nowMs);

  const existing = ledger.getRpcDedup ? await ledger.getRpcDedup(options.requestId) : null;
  if (existing) {
    if (!Number.isFinite(existing.createdAt) || nowMs - existing.createdAt > retentionMs) {
      throw new SqliteRpcError(
        "RPC_REQUEST_EXPIRED",
        `RPC request "${options.requestId}" dedup record expired after ${retentionMs}ms`,
      );
    }
    if (!isSafeNonNegativeInteger(existing.sessionGeneration)) {
      throw new SqliteRpcError(
        "RPC_STALE_GENERATION",
        `RPC request "${options.requestId}" recorded invalid ledger generation ${String(existing.sessionGeneration)}`,
      );
    }
    if (options.sessionGeneration !== undefined) {
      if (existing.sessionGeneration !== options.sessionGeneration) {
        throw new SqliteRpcError(
          "RPC_STALE_GENERATION",
          `RPC request "${options.requestId}" generation ${options.sessionGeneration} mismatched ledger generation ${existing.sessionGeneration}`,
        );
      }
    } else if (
      options.activeSessionGeneration !== undefined &&
      existing.sessionGeneration < options.activeSessionGeneration
    ) {
      // Implicit (direct-path) retries align to the ledger generation when it is still active,
      // while strictly rejecting records from an older superseded session generation.
      throw new SqliteRpcError(
        "RPC_STALE_GENERATION",
        `RPC request "${options.requestId}" ledger generation ${existing.sessionGeneration} (< active ${options.activeSessionGeneration})`,
      );
    }
  }

  const prunedBeforeMs = ledger.getRpcDedupPrunedBeforeMs
    ? await ledger.getRpcDedupPrunedBeforeMs()
    : null;
  if (prunedBeforeMs !== null && options.sentAtMs <= prunedBeforeMs) {
    throw new SqliteRpcError(
      "RPC_REQUEST_EXPIRED",
      `RPC request "${options.requestId}" sentAtMs=${options.sentAtMs} is at or before pruned dedup cutoff ${prunedBeforeMs}`,
    );
  }

  if (existing) {
    return {
      replayed: true,
      result: decodeCachedRpcResult(existing, options.decodeResult) as T,
    };
  }

  const result = await options.execute();
  if (ledger.putRpcDedup) {
    await ledger.putRpcDedup({
      requestId: options.requestId,
      sessionGeneration: options.sessionGeneration ?? options.activeSessionGeneration ?? 0,
      resultJson: JSON.stringify(result ?? null),
      createdAt: nowMs,
    });
  }

  return {
    replayed: false,
    result,
  };
}

/**
 * Atomically executes `options.execute` inside a SQLite transaction and records the serialized
 * result in Outbox-Zone `local_rpc_dedup`. Replays hit results when retried within window, and
 * fails closed with `RPC_REQUEST_EXPIRED` if the retry exceeds `retentionMs` or predates pruning.
 */
export async function executeWithRpcDedupInTx<T>(
  tx: SqliteExecutor,
  options: RpcDedupDecodedExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<T>>;
export async function executeWithRpcDedupInTx<T>(
  tx: SqliteExecutor,
  options: RpcDedupExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<unknown>>;
export async function executeWithRpcDedupInTx<T>(
  tx: SqliteExecutor,
  options: RpcDedupExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<unknown>> {
  return executeWithRpcDedupLedger(
    {
      getRpcDedup: (requestId) => getRpcDedupRecordSql(tx, requestId),
      putRpcDedup: (record) => putRpcDedupRecordSql(tx, record),
      getRpcDedupPrunedBeforeMs: () => getRpcDedupPrunedBeforeMsSql(tx),
    },
    {
      ...options,
      execute: () => options.execute(tx),
    },
  );
}

export async function runWithRpcDedup<T>(
  executor: SqliteExecutor,
  options: RpcDedupDecodedExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<T>>;
export async function runWithRpcDedup<T>(
  executor: SqliteExecutor,
  options: RpcDedupExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<unknown>>;
export async function runWithRpcDedup<T>(
  executor: SqliteExecutor,
  options: RpcDedupExecuteOptions<T>,
): Promise<RpcDedupExecuteResult<unknown>> {
  return runInSqliteTransaction(executor, (tx) => executeWithRpcDedupInTx(tx, options));
}
