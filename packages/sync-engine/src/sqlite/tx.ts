import { ignoreExpectedError } from "@inkade/core/worker-safe";
import type {
  SqliteBatchResult,
  SqliteBatchStatement,
  SqliteExecutor,
} from "../types/index.ts";

const executorMutexTails = new WeakMap<SqliteExecutor, Promise<void>>();
const activeTxHandles = new WeakSet<SqliteExecutor>();

function createTxScopedExecutorHandle(base: SqliteExecutor): SqliteExecutor {
  const txHandle: SqliteExecutor = {
    exec: (sql) => base.exec(sql),
    run: (sql, params) => base.run(sql, params),
    get: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      base.get<R>(sql, params),
    all: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      base.all<R>(sql, params),
    ...(typeof base.batch === "function"
      ? { batch: (stmts) => base.batch!(stmts) }
      : {}),
  };
  activeTxHandles.add(txHandle);
  return txHandle;
}

/**
 * Runs `fn` inside a serialized SQLite write transaction on `executor`.
 * Uses `executor.transaction` when provided, otherwise falls back to
 * `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`.
 *
 * Every call on the same bare executor queues strictly FIFO behind the previous one and receives
 * a dedicated `tx` handle. Passing any active `tx` handle (from either `executor.transaction` or
 * the fallback path) into a nested `runInSqliteTransaction(tx, ...)` reuses the owner's transaction
 * without deadlocking or issuing a second `BEGIN IMMEDIATE`.
 */
export async function runInSqliteTransaction<T>(
  executor: SqliteExecutor,
  fn: (tx: SqliteExecutor) => Promise<T> | T,
): Promise<T> {
  if (activeTxHandles.has(executor)) {
    return await fn(executor);
  }
  const prevTail = executorMutexTails.get(executor) ?? Promise.resolve();
  let releaseNext!: () => void;
  const nextTail = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  executorMutexTails.set(executor, nextTail);

  await prevTail;
  try {
    if (typeof executor.transaction === "function") {
      return await executor.transaction(async (tx) => {
        const txHandle = tx === executor ? createTxScopedExecutorHandle(tx) : tx;
        activeTxHandles.add(txHandle);
        try {
          return await fn(txHandle);
        } finally {
          activeTxHandles.delete(txHandle);
        }
      });
    }

    const txHandle = createTxScopedExecutorHandle(executor);
    await executor.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn(txHandle);
      await executor.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        await executor.exec("ROLLBACK");
      } catch (rollbackErr) {
        /* Preserve the primary transaction failure if rollback also errors after connection loss */
        ignoreExpectedError(rollbackErr, "cleanup_best_effort");
      }
      throw err;
    } finally {
      activeTxHandles.delete(txHandle);
    }
  } finally {
    releaseNext();
  }
}

/**
 * Executes parameterized batch statements sequentially against a single statement-bound executor
 * (never opening a nested transaction). Used inside active transactions on Web/Mobile workers
 * and as the fallback when an executor does not implement `batch`.
 */
export async function executeSqliteBatchStatementsSequentially(
  executor: Pick<SqliteExecutor, "exec" | "run" | "get" | "all">,
  statements: readonly SqliteBatchStatement[],
): Promise<SqliteBatchResult[]> {
  const results: SqliteBatchResult[] = [];
  for (const stmt of statements) {
    const kind = stmt.kind ?? "run";
    switch (kind) {
      case "exec":
        await executor.exec(stmt.sql);
        results.push({});
        break;
      case "run": {
        const res = await executor.run(stmt.sql, stmt.params);
        results.push({
          ...(res.changes !== undefined ? { changes: res.changes } : {}),
          ...(res.lastInsertRowid !== undefined
            ? { lastInsertRowid: res.lastInsertRowid }
            : {}),
        });
        break;
      }
      case "get": {
        const row = await executor.get<Record<string, unknown>>(stmt.sql, stmt.params);
        results.push({ row: row ?? null });
        break;
      }
      case "all": {
        const rows = await executor.all<Record<string, unknown>>(stmt.sql, stmt.params);
        results.push({ rows });
        break;
      }
    }
  }
  return results;
}

/**
 * Runs a statement batch inside an already-active `tx` handle, preferring `tx.batch` when
 * available so Web Worker / Mobile bridges collapse the batch into a single round-trip without
 * starting a nested transaction.
 */
export async function runSqliteBatchInTx(
  tx: SqliteExecutor,
  statements: readonly SqliteBatchStatement[],
): Promise<readonly SqliteBatchResult[]> {
  if (statements.length === 0) return [];
  if (typeof tx.batch === "function") {
    return tx.batch(statements);
  }
  return executeSqliteBatchStatementsSequentially(tx, statements);
}

export function isSqlitePlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonUnknown(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

export function createSqliteAbortError(message = "Search operation aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}
