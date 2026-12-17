import type {
  SqliteBatchResult,
  SqliteBatchStatement,
  SqliteExecutor,
} from "../types/index.ts";

const executorMutexTails = new WeakMap<SqliteExecutor, Promise<void>>();

/**
 * Runs `fn` inside a serialized SQLite write transaction on `executor`.
 * Uses `executor.transaction` when provided, otherwise falls back to
 * `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`.
 *
 * Every call on the same executor queues strictly FIFO behind the previous one and receives the
 * exclusive `tx` handle. A call is never merged into a concurrently running transaction: guessing
 * nesting from shared state silently adopted an unrelated caller's transaction, so a rollback in
 * one owner discarded writes another owner had already reported as committed.
 */
export async function runInSqliteTransaction<T>(
  executor: SqliteExecutor,
  fn: (tx: SqliteExecutor) => Promise<T> | T,
): Promise<T> {
  const prevTail = executorMutexTails.get(executor) ?? Promise.resolve();
  let releaseNext!: () => void;
  const nextTail = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  executorMutexTails.set(executor, nextTail);

  await prevTail;
  try {
    if (typeof executor.transaction === "function") {
      return await executor.transaction((tx) => fn(tx));
    }

    await executor.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn(executor);
      await executor.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        await executor.exec("ROLLBACK");
      } catch (rollbackErr) {
        /* Preserve the primary transaction failure if rollback also errors after connection loss */
        void rollbackErr;
      }
      throw err;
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

export function splitSqliteUtf8SafeChunks(input: string, maxChunkBytes: number): string[] {
  const safeMaxBytes = Math.floor(maxChunkBytes);
  if (!Number.isFinite(safeMaxBytes) || safeMaxBytes < 4) {
    throw new RangeError(`maxChunkBytes must be at least 4, got ${maxChunkBytes}`);
  }
  if (input.length === 0) return [""];
  if (input.length * 3 <= safeMaxBytes) return [input];

  const chunks: string[] = [];
  let start = 0;
  let bytes = 0;
  let i = 0;

  while (i < input.length) {
    const code = input.charCodeAt(i);
    let unitLen = 1;
    let charBytes: number;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        unitLen = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else {
      charBytes = 3;
    }

    if (bytes + charBytes > safeMaxBytes && i > start) {
      chunks.push(input.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += charBytes;
    i += unitLen;
  }

  if (start < input.length) {
    chunks.push(input.slice(start));
  }
  return chunks;
}
