import type { SqliteExecutor } from "../types/index.ts";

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
