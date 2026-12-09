import { AsyncLocalStorage } from "node:async_hooks";
import type { Database } from "bun:sqlite";
import type { TransactionRunner, TxObservabilityMetrics } from "../ports/transaction.ts";

export interface SqliteTransactionRunnerOptions {
  readonly slowThresholdMs?: number | undefined;
  readonly onMetrics?: ((metrics: TxObservabilityMetrics) => void) | undefined;
  readonly onSlowTx?: ((metrics: TxObservabilityMetrics) => void) | undefined;
}

const DEFAULT_SLOW_TX_THRESHOLD_MS = 250;

function isThenable(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * A sync transaction callback must never hand back a promise: the savepoint/BEGIN would be
 * released while the async body keeps writing on the same connection (savepoint corruption).
 */
function assertNotThenable(value: unknown, api: "runAtomic" | "runSyncAtomic"): void {
  if (isThenable(value)) {
    throw new Error(
      `Invariant violation: ${api} callback returned a thenable; use tx.runInTx for async work`,
    );
  }
}

function isTestRuntime(): boolean {
  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") {
    return true;
  }
  return typeof Bun !== "undefined" && Array.isArray(Bun.argv)
    ? Bun.argv.some((arg) => arg === "test" || arg.endsWith(".test.ts"))
    : false;
}

/**
 * Reentrant async transaction runner for `bun:sqlite`.
 * `txDepthStorage` is the sole source of truth for whether the current async execution context
 * owns a transaction. Top-level `runInTx` / `runAtomic` acquire an async write mutex and wrap
 * execution in `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`. Nested calls on the same async
 * execution context use `SAVEPOINT`.
 */
export class SqliteTransactionRunner implements TransactionRunner {
  private mutexTail: Promise<void> = Promise.resolve();
  private readonly txDepthStorage = new AsyncLocalStorage<number>();
  private savepointSeq = 0;

  constructor(
    private readonly sqlite: Database,
    private readonly options: SqliteTransactionRunnerOptions = {},
  ) {}

  private emitMetrics(metrics: TxObservabilityMetrics): void {
    this.options.onMetrics?.(metrics);
    const threshold = this.options.slowThresholdMs ?? DEFAULT_SLOW_TX_THRESHOLD_MS;
    if (metrics.txDurationMs > threshold || metrics.queuedMs > threshold) {
      if (this.options.onSlowTx) {
        this.options.onSlowTx(metrics);
      } else if (!isTestRuntime()) {
        console.warn(
          JSON.stringify({
            level: "warn",
            event: "sqlite.tx.slow",
            ...metrics,
          }),
        );
      }
    }
  }

  private nextSavepointName(prefix: string, depth: number): string {
    this.savepointSeq = (this.savepointSeq + 1) % 1_000_000_000;
    return `${prefix}_${depth}_${this.savepointSeq}`;
  }

  private runSavepointSync<T>(
    depth: number,
    fn: () => T,
    api: "runAtomic" | "runSyncAtomic",
  ): T {
    const savepoint = this.nextSavepointName("sp_sync", depth);
    const txStart = performance.now();
    this.sqlite.exec(`SAVEPOINT ${savepoint};`);
    try {
      const result = this.txDepthStorage.run(depth + 1, fn);
      assertNotThenable(result, api);
      this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint};`);
      this.emitMetrics({
        kind: "runAtomic",
        depth,
        queuedMs: 0,
        txDurationMs: Number((performance.now() - txStart).toFixed(3)),
        outcome: "savepoint_released",
      });
      return result;
    } catch (err) {
      try {
        this.sqlite.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
        this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint};`);
      } catch {
        // ignore cleanup failure after inner error
      }
      this.emitMetrics({
        kind: "runAtomic",
        depth,
        queuedMs: 0,
        txDurationMs: Number((performance.now() - txStart).toFixed(3)),
        outcome: "savepoint_rolled_back",
      });
      throw err;
    }
  }

  private async runInTxInternal<T>(
    fn: () => Promise<T>,
    kind: "runInTx" | "runAtomic",
  ): Promise<T> {
    const currentDepth = this.txDepthStorage.getStore() ?? 0;
    if (currentDepth > 0) {
      const savepoint = this.nextSavepointName("sp", currentDepth);
      const txStart = performance.now();
      this.sqlite.exec(`SAVEPOINT ${savepoint};`);
      try {
        const result = await this.txDepthStorage.run(currentDepth + 1, fn);
        this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint};`);
        this.emitMetrics({
          kind,
          depth: currentDepth,
          queuedMs: 0,
          txDurationMs: Number((performance.now() - txStart).toFixed(3)),
          outcome: "savepoint_released",
        });
        return result;
      } catch (err) {
        try {
          this.sqlite.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
          this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint};`);
        } catch {
          // ignore cleanup failure after inner error
        }
        this.emitMetrics({
          kind,
          depth: currentDepth,
          queuedMs: 0,
          txDurationMs: Number((performance.now() - txStart).toFixed(3)),
          outcome: "savepoint_rolled_back",
        });
        throw err;
      }
    }

    const enqueueAt = performance.now();
    let releaseLock!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const prevTail = this.mutexTail;
    this.mutexTail = prevTail.then(
      () => gate,
      () => gate,
    );
    await prevTail;

    const txStart = performance.now();
    const queuedMs = Number((txStart - enqueueAt).toFixed(3));
    let began = false;
    try {
      if (this.sqlite.inTransaction) {
        // A detached async continuation leaked a transaction; ROLLBACK here would destroy work
        // that is not ours, so fail fast instead.
        throw new Error(
          "Invariant violation: write mutex acquired while another SQLite transaction is still open; a detached async callback likely escaped its transaction",
        );
      }
      this.sqlite.exec("BEGIN IMMEDIATE;");
      began = true;
      const result = await this.txDepthStorage.run(1, fn);
      this.sqlite.exec("COMMIT;");
      this.emitMetrics({
        kind,
        depth: 0,
        queuedMs,
        txDurationMs: Number((performance.now() - txStart).toFixed(3)),
        outcome: "committed",
      });
      return result;
    } catch (err) {
      if (began) {
        try {
          this.sqlite.exec("ROLLBACK;");
        } catch {
          // ignore if already rolled back
        }
      }
      this.emitMetrics({
        kind,
        depth: 0,
        queuedMs,
        txDurationMs: Number((performance.now() - txStart).toFixed(3)),
        outcome: "rolled_back",
      });
      throw err;
    } finally {
      releaseLock();
    }
  }

  runInTx<T>(fn: () => Promise<T>): Promise<T> {
    return this.runInTxInternal(fn, "runInTx");
  }

  /**
   * Executes synchronous SQLite work inside the active async transaction (via `SAVEPOINT`)
   * or queues behind the write mutex and executes in a top-level `BEGIN IMMEDIATE` transaction.
   */
  runAtomic<T>(fn: () => T): Promise<T> {
    const currentDepth = this.txDepthStorage.getStore() ?? 0;
    if (currentDepth > 0) {
      try {
        return Promise.resolve(this.runSavepointSync(currentDepth, fn, "runAtomic"));
      } catch (err) {
        // intentional-fallback: best-effort operation failed; use safe fallback value
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
    return this.runInTxInternal(() => {
      const result = fn();
      assertNotThenable(result, "runAtomic");
      return Promise.resolve(result);
    }, "runAtomic");
  }

  /**
   * Executes synchronous multi-statement SQLite work atomically.
   * Uses a savepoint only when `txDepthStorage` proves the current async context owns the active
   * transaction. Throws an invariant violation if called outside an active tx context while another
   * transaction is in flight.
   */
  runSyncAtomic<T>(fn: () => T): T {
    const depth = this.txDepthStorage.getStore() ?? 0;
    if (depth > 0) {
      return this.runSavepointSync(depth, fn, "runSyncAtomic");
    }
    if (this.sqlite.inTransaction) {
      throw new Error(
        "Invariant violation: runSyncAtomic called outside active tx context while another transaction is in flight; use tx.runInTx/runAtomic",
      );
    }
    return this.txDepthStorage.run(1, () =>
      this.sqlite.transaction(() => {
        const result = fn();
        assertNotThenable(result, "runSyncAtomic");
        return result;
      })(),
    );
  }
}
