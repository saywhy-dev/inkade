import type { Database } from "bun:sqlite";
import type { InkadeSqliteDb } from "../../../client.ts";
import type { SqliteTransactionRunner } from "../transaction.ts";

export interface SqliteRepoContext {
  readonly sqlite: Database;
  readonly db: InkadeSqliteDb;
  readonly tx: SqliteTransactionRunner;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * SQLite caps bound variables per statement (32,766 on modern builds), so `inArray` with a large
 * id list crashes with "too many SQL variables". 500 keeps batches far below the cap.
 */
export const IN_ARRAY_CHUNK_SIZE = 500;

export function chunkIdsForInArray(ids: readonly string[]): string[][] {
  if (ids.length === 0) return [];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += IN_ARRAY_CHUNK_SIZE) {
    chunks.push(ids.slice(i, i + IN_ARRAY_CHUNK_SIZE));
  }
  return chunks;
}

export function syncToPromise<T>(fn: () => T): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (err) {
    // intentional-fallback: surface synchronous SQLite errors as rejected promises for async port contracts
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

/**
 * Escapes `\`, `%`, and `_` in user search terms so SQLite `LIKE ... ESCAPE '\'`
 * treats wildcards literally.
 */
export function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Wraps an escaped search term in `%...%` for SQLite `LIKE ... ESCAPE '\'` predicates. */
export function toSqlLikePattern(value: string): string {
  return `%${escapeSqlLike(value)}%`;
}
