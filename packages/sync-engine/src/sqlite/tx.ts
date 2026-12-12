import type { SqliteExecutor } from "../types/index.ts";

const executorMutexTails = new WeakMap<SqliteExecutor, Promise<void>>();

interface ExecutorTransactionState {
  readonly fallback: boolean;
  depth: number;
}

const executorTransactionStates = new WeakMap<SqliteExecutor, ExecutorTransactionState>();

async function runFallbackSavepoint<T>(
  executor: SqliteExecutor,
  state: ExecutorTransactionState,
  fn: () => Promise<T> | T,
): Promise<T> {
  const savepoint = `inkade_nested_sp_${state.depth}`;
  await executor.exec(`SAVEPOINT ${savepoint}`);
  state.depth += 1;
  try {
    const result = await fn();
    await executor.exec(`RELEASE ${savepoint}`);
    return result;
  } catch (err) {
    try {
      await executor.exec(`ROLLBACK TO ${savepoint}`);
      await executor.exec(`RELEASE ${savepoint}`);
    } catch (rollbackErr) {
      /* Preserve the primary nested failure if the savepoint rollback also errors */
      void rollbackErr;
    }
    throw err;
  } finally {
    state.depth -= 1;
  }
}

/**
 * Runs `fn` inside a serialized SQLite write transaction on `executor`.
 * Uses `executor.transaction` when provided, otherwise falls back to
 * `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`.
 *
 * A nested call on the same executor joins the already-open transaction instead of deadlocking on
 * the executor mutex: the `executor.transaction` path runs inline, and the `BEGIN IMMEDIATE`
 * fallback opens a real `SAVEPOINT` so an inner failure rolls back only the inner writes.
 */
export async function runInSqliteTransaction<T>(
  executor: SqliteExecutor,
  fn: () => Promise<T> | T,
): Promise<T> {
  const activeState = executorTransactionStates.get(executor);
  if (activeState) {
    if (activeState.fallback) {
      return runFallbackSavepoint(executor, activeState, fn);
    }
    return fn();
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
      const state: ExecutorTransactionState = { fallback: false, depth: 0 };
      executorTransactionStates.set(executor, state);
      try {
        return await executor.transaction(fn);
      } finally {
        executorTransactionStates.delete(executor);
      }
    }

    const state: ExecutorTransactionState = { fallback: true, depth: 0 };
    executorTransactionStates.set(executor, state);
    await executor.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn();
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
    } finally {
      executorTransactionStates.delete(executor);
    }
  } finally {
    releaseNext();
  }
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
