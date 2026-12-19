import { SqliteRpcError, type RpcDedupErrorCode } from "../sqlite/outbox-dedup.ts";
import { createSqliteAbortError } from "../sqlite/tx.ts";
import type {
  SqliteBatchResult,
  SqliteBatchStatement,
  SqliteExecutor,
  SqliteIntegrityCheckResult,
  SqliteStatementResult,
} from "../types/index.ts";
import type {
  BrowserSqliteDiagnosticsSnapshot,
  BrowserSqliteDriverInfo,
  BrowserSqliteOpenOptions,
  DestroyNamespaceResult,
  SerializedRpcError,
  WorkerRequestMessage,
  WorkerResponseMessage,
  WorkerRpcPortLike,
} from "./worker-protocol.ts";

export interface BrowserSqliteExecutorOptions {
  readonly port: WorkerRpcPortLike;
  readonly openOptions: BrowserSqliteOpenOptions;
  readonly requestTimeoutMs?: number | undefined;
  readonly onDispose?: (() => void) | undefined;
}

const DEFAULT_WORKER_REQUEST_TIMEOUT_MS = 30_000;
const MAX_TIMED_OUT_TX_BEGIN_IDS = 128;

function isWorkerResponseMessage(value: unknown): value is WorkerResponseMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "number" &&
    "ok" in value &&
    typeof value.ok === "boolean"
  );
}

function toCloneableOpenOptions(options: BrowserSqliteOpenOptions): BrowserSqliteOpenOptions {
  const { locateSyncWasm: _locateSyncWasm, locateAsyncWasm: _locateAsyncWasm, ...cloneable } = options;
  return cloneable;
}

function hydrateRpcError(serialized: SerializedRpcError): Error {
  if (serialized.code === "RPC_REQUEST_EXPIRED" || serialized.code === "RPC_STALE_GENERATION") {
    const dedupCode: RpcDedupErrorCode = serialized.code;
    return new SqliteRpcError(dedupCode, serialized.message);
  }
  const err = new Error(serialized.message);
  err.name = serialized.name || "Error";
  return err;
}

/**
 * Main-thread `SqliteExecutor` communicating with the Dedicated SQLite Worker over
 * `Worker` / `MessagePort`. Serializes interactive `transaction()` calls with `exec`/`run`/`get`/`all`
 * so statements inside a transaction execute atomically on a held worker `txId`.
 */
export class BrowserSqliteExecutor implements SqliteExecutor {
  private readonly port: WorkerRpcPortLike;
  private readonly requestTimeoutMs: number;
  private readonly onDispose: (() => void) | undefined;

  private openOptions: BrowserSqliteOpenOptions;
  private driverInfo: BrowserSqliteDriverInfo | null = null;
  private nextRequestId = 0;
  private disposed = false;
  private queueTail: Promise<void> = Promise.resolve();
  private readonly timedOutTxBeginIds = new Set<number>();
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (err: unknown) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(options: BrowserSqliteExecutorOptions) {
    this.port = options.port;
    this.openOptions = options.openOptions;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_WORKER_REQUEST_TIMEOUT_MS;
    this.onDispose = options.onDispose;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!isWorkerResponseMessage(msg)) {
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) {
        if (
          this.timedOutTxBeginIds.delete(msg.id) &&
          msg.ok &&
          typeof msg.result === "object" &&
          msg.result !== null &&
          "txId" in msg.result &&
          typeof msg.result.txId === "string"
        ) {
          this.sendAbortRollbackBestEffort(msg.result.txId);
        }
        return;
      }
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(hydrateRpcError(msg.error));
      }
    };
    this.port.start?.();
  }

  getDriverInfo(): BrowserSqliteDriverInfo | null {
    return this.driverInfo;
  }

  private enqueueExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queueTail.then(fn, fn);
    this.queueTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private sendAbortActiveTxBestEffort(reason: string): void {
    if (this.disposed) return;
    try {
      this.port.postMessage({
        id: ++this.nextRequestId,
        kind: "tx_abort_active",
        reason,
      });
    } catch (err) {
      console.warn("[sync-engine] Failed sending timeout tx_abort_active:", err);
    }
  }

  private sendAbortRollbackBestEffort(txId: string): void {
    if (this.disposed) return;
    try {
      this.port.postMessage({
        id: ++this.nextRequestId,
        kind: "tx_rollback",
        txId,
      });
    } catch (err) {
      console.warn("[sync-engine] Failed sending timeout tx_rollback:", err);
    }
  }

  private sendRequest<T>(buildMessage: (id: number) => WorkerRequestMessage): Promise<T> {
    if (this.disposed) {
      return Promise.reject(createSqliteAbortError("BrowserSqliteExecutor has been disposed"));
    }
    const id = ++this.nextRequestId;
    const message = buildMessage(id);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const timeoutMessage = `SQLite Worker RPC "${message.kind}" timed out after ${this.requestTimeoutMs}ms`;
        if (message.kind === "tx_begin") {
          this.timedOutTxBeginIds.add(id);
          if (this.timedOutTxBeginIds.size > MAX_TIMED_OUT_TX_BEGIN_IDS) {
            const oldest = this.timedOutTxBeginIds.values().next().value;
            if (oldest !== undefined) this.timedOutTxBeginIds.delete(oldest);
          }
          // Post tx_abort_active strictly FIFO before rejecting & releasing queueTail so
          // subsequent batch()/transaction() calls execute only after activeTx is aborted.
          this.sendAbortActiveTxBestEffort(timeoutMessage);
        } else if ("txId" in message && message.txId !== undefined) {
          this.sendAbortActiveTxBestEffort(timeoutMessage);
        }
        reject(new Error(timeoutMessage));
      }, this.requestTimeoutMs);

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      try {
        this.port.postMessage(message);
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private createBoundExecutor(txId?: string): {
    exec(sql: string): Promise<void>;
    run(sql: string, params?: readonly unknown[]): Promise<SqliteStatementResult>;
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T | null>;
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
    batch(statements: readonly SqliteBatchStatement[]): Promise<readonly SqliteBatchResult[]>;
  } {
    return {
      exec: async (sql: string): Promise<void> => {
        await this.sendRequest<null>((id) =>
          txId !== undefined
            ? { id, kind: "exec", sql, txId }
            : { id, kind: "exec", sql },
        );
      },
      run: (sql: string, params?: readonly unknown[]): Promise<SqliteStatementResult> =>
        this.sendRequest<SqliteStatementResult>((id) =>
          txId !== undefined
            ? { id, kind: "run", sql, params, txId }
            : { id, kind: "run", sql, params },
        ),
      get: <T = Record<string, unknown>>(
        sql: string,
        params?: readonly unknown[],
      ): Promise<T | null> =>
        this.sendRequest<T | null>((id) =>
          txId !== undefined
            ? { id, kind: "get", sql, params, txId }
            : { id, kind: "get", sql, params },
        ),
      all: <T = Record<string, unknown>>(
        sql: string,
        params?: readonly unknown[],
      ): Promise<T[]> =>
        this.sendRequest<T[]>((id) =>
          txId !== undefined
            ? { id, kind: "all", sql, params, txId }
            : { id, kind: "all", sql, params },
        ),
      batch: (statements: readonly SqliteBatchStatement[]): Promise<readonly SqliteBatchResult[]> => {
        if (this.disposed) {
          return Promise.reject(createSqliteAbortError("BrowserSqliteExecutor has been disposed"));
        }
        if (statements.length === 0) {
          return Promise.resolve([]);
        }
        return this.sendRequest<readonly SqliteBatchResult[]>((id) =>
          txId !== undefined
            ? { id, kind: "batch", statements, txId }
            : { id, kind: "batch", statements },
        );
      },
    };
  }

  open(overrideOptions?: Partial<BrowserSqliteOpenOptions>): Promise<BrowserSqliteDriverInfo> {
    if (overrideOptions) {
      this.openOptions = { ...this.openOptions, ...overrideOptions };
    }
    const cloneableOptions = toCloneableOpenOptions(this.openOptions);
    return this.enqueueExclusive(async () => {
      const info = await this.sendRequest<BrowserSqliteDriverInfo>((id) => ({
        id,
        kind: "open",
        options: cloneableOptions,
      }));
      this.driverInfo = info;
      return info;
    });
  }

  reopen(overrideOptions?: Partial<BrowserSqliteOpenOptions>): Promise<BrowserSqliteDriverInfo> {
    if (overrideOptions) {
      this.openOptions = { ...this.openOptions, ...overrideOptions };
    }
    const cloneableOptions = toCloneableOpenOptions(this.openOptions);
    return this.enqueueExclusive(async () => {
      const info = await this.sendRequest<BrowserSqliteDriverInfo>((id) => ({
        id,
        kind: "reopen",
        options: cloneableOptions,
      }));
      this.driverInfo = info;
      return info;
    });
  }

  exec(sql: string): Promise<void> {
    return this.enqueueExclusive(() => this.createBoundExecutor().exec(sql));
  }

  run(sql: string, params?: readonly unknown[]): Promise<SqliteStatementResult> {
    return this.enqueueExclusive(() => Promise.resolve(this.createBoundExecutor().run(sql, params)));
  }

  get<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T | null> {
    return this.enqueueExclusive(() => Promise.resolve(this.createBoundExecutor().get<T>(sql, params)));
  }

  all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]> {
    return this.enqueueExclusive(() => Promise.resolve(this.createBoundExecutor().all<T>(sql, params)));
  }

  batch(statements: readonly SqliteBatchStatement[]): Promise<readonly SqliteBatchResult[]> {
    return this.enqueueExclusive(() => this.createBoundExecutor().batch(statements));
  }

  private createTxBoundExecutor(txId: string): {
    readonly executor: SqliteExecutor;
    readonly drain: () => Promise<void>;
  } {
    const raw = this.createBoundExecutor(txId);
    let txTail: Promise<void> = Promise.resolve();
    const enqueueTx = <R>(op: () => Promise<R>): Promise<R> => {
      const next = txTail.then(op, op);
      txTail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    };
    return {
      executor: {
        exec: (sql) => enqueueTx(() => raw.exec(sql)),
        run: (sql, params) => enqueueTx(() => raw.run(sql, params)),
        get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
          enqueueTx(() => raw.get<T>(sql, params)),
        all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
          enqueueTx(() => raw.all<T>(sql, params)),
        batch: (statements) => enqueueTx(() => raw.batch(statements)),
      },
      drain: () => txTail,
    };
  }

  transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
    return this.enqueueExclusive(async () => {
      const { txId } = await this.sendRequest<{ readonly txId: string }>((id) => ({
        id,
        kind: "tx_begin",
      }));
      const { executor: txExecutor, drain } = this.createTxBoundExecutor(txId);
      try {
        const result = await fn(txExecutor);
        await drain();
        await this.sendRequest<null>((id) => ({ id, kind: "tx_commit", txId }));
        return result;
      } catch (err) {
        await drain();
        await this.sendRequest<null>((id) => ({ id, kind: "tx_rollback", txId })).catch(
          (rollbackErr) => {
            console.warn("[sync-engine] Worker tx rollback failed:", rollbackErr);
          },
        );
        throw err;
      }
    });
  }

  incrementalVacuum(pages = 200): Promise<void> {
    return this.enqueueExclusive(async () => {
      await this.sendRequest<null>((id) => ({ id, kind: "incremental_vacuum", pages }));
    });
  }

  integrityCheck(): Promise<SqliteIntegrityCheckResult> {
    return this.enqueueExclusive(() =>
      this.sendRequest<SqliteIntegrityCheckResult>((id) => ({ id, kind: "integrity_check" })),
    );
  }

  inspectDiagnostics(): Promise<BrowserSqliteDiagnosticsSnapshot> {
    return this.enqueueExclusive(() =>
      this.sendRequest<BrowserSqliteDiagnosticsSnapshot>((id) => ({
        id,
        kind: "inspect_diagnostics",
      })),
    );
  }

  destroyNamespace(sessionGeneration: number): Promise<DestroyNamespaceResult> {
    return this.sendRequest<DestroyNamespaceResult>((id) => ({
      id,
      kind: "destroy_namespace",
      namespace: this.openOptions.namespace,
      sessionGeneration,
    }));
  }

  close(): Promise<void> {
    return this.enqueueExclusive(async () => {
      await this.sendRequest<null>((id) => ({ id, kind: "close" }));
    });
  }

  dispose(): void {
    this.disposed = true;
    this.timedOutTxBeginIds.clear();
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(createSqliteAbortError("BrowserSqliteExecutor disposed while request was pending"));
      this.pending.delete(id);
    }
    this.port.onmessage = null;
    this.port.close?.();
    this.onDispose?.();
  }
}

export interface CreateWaSqliteWorkerExecutorOptions extends BrowserSqliteOpenOptions {
  readonly workerFactory?: (() => Worker) | undefined;
  readonly requestTimeoutMs?: number | undefined;
}

/**
 * Spawns the Dedicated SQLite Worker and opens the namespace database immediately.
 */
export async function createWaSqliteWorkerExecutor(
  options: CreateWaSqliteWorkerExecutorOptions,
): Promise<BrowserSqliteExecutor> {
  const worker = options.workerFactory
    ? options.workerFactory()
    : new Worker(new URL("./wa-sqlite-worker.ts", import.meta.url), {
        type: "module",
        name: `inkade-sqlite-${options.namespace}`,
      });

  const port: WorkerRpcPortLike = {
    onmessage: null,
    postMessage: (message) => worker.postMessage(message),
    close: () => worker.terminate(),
  };
  worker.onmessage = (event) => {
    port.onmessage?.({ data: event.data });
  };

  const executor = new BrowserSqliteExecutor({
    port,
    openOptions: options,
    requestTimeoutMs: options.requestTimeoutMs,
    onDispose: () => worker.terminate(),
  });
  await executor.open();
  return executor;
}
