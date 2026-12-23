import {
  executeSqliteBatchStatementsSequentially,
  type SqliteExecutor,
  type SqliteStatementResult,
} from "@inkade/sync-engine/sqlite-adapter";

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

export interface ExpoSqliteOpenModule {
  openDatabaseAsync(dbName: string): Promise<ExpoSqliteDatabaseLike>;
}

export interface ExpoSqliteModuleLike extends ExpoSqliteOpenModule {
  deleteDatabaseAsync?(dbName: string): Promise<void>;
}

export const expoSqliteTxQueueByExecutor = new WeakMap<
  SqliteExecutor,
  <T>(task: () => Promise<T>) => Promise<T>
>();

/** Shared type guard verifying an imported `expo-sqlite` module exposes `openDatabaseAsync` (`DUP-3`). */
function isExpoSqliteOpenModule(value: unknown): value is ExpoSqliteModuleLike {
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

export async function tryImportExpoSqliteModule(): Promise<ExpoSqliteModuleLike | null> {
  try {
    const loaded: unknown = await import("expo-sqlite");
    return isExpoSqliteOpenModule(loaded) ? loaded : null;
  } catch (error) {
    if (isUnavailableExpoSqliteRuntimeError(error)) {
      return null;
    }
    throw error;
  }
}

export async function openExpoSqliteDatabase(dbName: string): Promise<ExpoSqliteDatabaseLike> {
  const loaded: unknown = await import("expo-sqlite");
  if (!isExpoSqliteOpenModule(loaded)) {
    throw new Error("expo-sqlite runtime unavailable");
  }
  return loaded.openDatabaseAsync(dbName);
}

export async function closeExpoSqliteDb(db: ExpoSqliteDatabaseLike): Promise<void> {
  if (typeof db.closeAsync === "function") {
    await db.closeAsync();
  }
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
    txQueue = nextRun.then(
      () => undefined,
      () => undefined,
    );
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
  expoSqliteTxQueueByExecutor.set(executor, enqueueQueue);
  return executor;
}
