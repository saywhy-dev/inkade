import type { RpcDedupRecord, SqliteExecutor } from "../types/index.ts";
import { parseJsonUnknown, runInSqliteTransaction } from "./tx.ts";

export const DEFAULT_RPC_DEDUP_RETENTION_MS = 5 * 60 * 1000;
const RPC_DEDUP_PRUNED_BEFORE_META_KEY = "rpc_dedup_pruned_before_ms";

export type RpcDedupErrorCode = "RPC_REQUEST_EXPIRED" | "RPC_STALE_GENERATION";

export class SqliteRpcError extends Error {
  readonly code: RpcDedupErrorCode;

  constructor(code: RpcDedupErrorCode, message: string) {
    super(message);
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

export interface RpcDedupExecuteOptions<T> {
  readonly requestId: string;
  readonly sessionGeneration: number;
  readonly sentAtMs: number;
  readonly activeSessionGeneration?: number | undefined;
  readonly retentionMs?: number | undefined;
  readonly nowMs?: number | undefined;
  readonly execute: (tx: SqliteExecutor) => Promise<T> | T;
  readonly decodeResult?: ((raw: unknown) => T) | undefined;
}

export interface RpcDedupDecodedExecuteOptions<T> extends RpcDedupExecuteOptions<T> {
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

async function getRpcDedupPrunedBeforeMsSql(executor: SqliteExecutor): Promise<number | null> {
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

function validateGenerationAndWindow(
  options: {
    readonly requestId: string;
    readonly sessionGeneration: number;
    readonly sentAtMs: number;
    readonly activeSessionGeneration?: number | undefined;
  },
  retentionMs: number,
  nowMs: number,
): void {
  const activeGen = options.activeSessionGeneration;
  if (
    !Number.isSafeInteger(options.sessionGeneration) ||
    options.sessionGeneration < 0 ||
    (activeGen !== undefined &&
      !(Number.isSafeInteger(activeGen) && options.sessionGeneration >= activeGen))
  ) {
    throw new SqliteRpcError(
      "RPC_STALE_GENERATION",
      `Rejected stale RPC generation ${String(options.sessionGeneration)} (< active ${String(activeGen)}) for request ${options.requestId}`,
    );
  }
  if (!Number.isFinite(options.sentAtMs) || nowMs - options.sentAtMs > retentionMs) {
    throw new SqliteRpcError(
      "RPC_REQUEST_EXPIRED",
      `RPC request "${options.requestId}" exceeded dedup retention window (${retentionMs}ms)`,
    );
  }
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
  const retentionMs = options.retentionMs ?? DEFAULT_RPC_DEDUP_RETENTION_MS;
  const nowMs = options.nowMs ?? Date.now();
  validateGenerationAndWindow(options, retentionMs, nowMs);

  const existing = await getRpcDedupRecordSql(tx, options.requestId);
  if (existing) {
    if (nowMs - existing.createdAt > retentionMs) {
      throw new SqliteRpcError(
        "RPC_REQUEST_EXPIRED",
        `RPC request "${options.requestId}" dedup record expired after ${retentionMs}ms`,
      );
    }
    if (existing.sessionGeneration !== options.sessionGeneration) {
      throw new SqliteRpcError(
        "RPC_STALE_GENERATION",
        `RPC request "${options.requestId}" generation ${options.sessionGeneration} mismatched ledger generation ${existing.sessionGeneration}`,
      );
    }
    const parsedResult = parseJsonUnknown(existing.resultJson);
    return {
      replayed: true,
      result: options.decodeResult ? options.decodeResult(parsedResult) : parsedResult,
    };
  }

  const prunedBeforeMs = await getRpcDedupPrunedBeforeMsSql(tx);
  if (prunedBeforeMs !== null && options.sentAtMs <= prunedBeforeMs) {
    throw new SqliteRpcError(
      "RPC_REQUEST_EXPIRED",
      `RPC request "${options.requestId}" sentAtMs=${options.sentAtMs} is at or before pruned dedup cutoff ${prunedBeforeMs}`,
    );
  }

  const result = await options.execute(tx);
  await putRpcDedupRecordSql(tx, {
    requestId: options.requestId,
    sessionGeneration: options.sessionGeneration,
    resultJson: JSON.stringify(result ?? null),
    createdAt: nowMs,
  });

  return {
    replayed: false,
    result,
  };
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
