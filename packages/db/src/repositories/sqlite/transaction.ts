import { AsyncLocalStorage } from "node:async_hooks";
import type { Database } from "bun:sqlite";

/**
 * Structured transaction telemetry emitted by `SqliteTransactionRunner`.
 *
 * `commandLabel` is populated from the active `withCommandLabel()` scope, falling back to the
 * runner's `resolveCommandLabel()` hook, so slow/queued write transactions can be attributed to
 * the command that owns them. The shape stays structurally assignable to the legacy
 * `TransactionRunner` port contract while ports are still present.
 */
export interface TxObservabilityMetrics {
  readonly kind: "runInTx" | "runAtomic";
  readonly depth: number;
  readonly queuedMs: number;
  readonly txDurationMs: number;
  readonly outcome:
    | "committed"
    | "rolled_back"
    | "savepoint_released"
    | "savepoint_rolled_back";
  readonly commandLabel?: string | undefined;
}

export interface SqliteTransactionRunnerOptions {
  readonly slowThresholdMs?: number | undefined;
  readonly onMetrics?: ((metrics: TxObservabilityMetrics) => void) | undefined;
  readonly onSlowTx?: ((metrics: TxObservabilityMetrics) => void) | undefined;
  readonly resolveCommandLabel?: (() => string | undefined) | undefined;
}

const DEFAULT_SLOW_TX_THRESHOLD_MS = 250;

/**
 * One transaction frame per `BEGIN IMMEDIATE` / `SAVEPOINT` scope. Hooks registered while the
 * frame is active are settled exactly once: a released savepoint merges its hooks into the parent
 * frame (its writes become part of the parent's fate), a rolled-back savepoint discards its
 * `afterCommit` queue and runs its `afterRollback` queue immediately, and the outermost
 * commit/rollback settles the root frame.
 */
interface TxHookFrame {
  readonly parent: TxHookFrame | null;
  readonly afterCommit: Array<() => void>;
  readonly afterRollback: Array<() => void>;
}

function isThenable(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * Runs post-transaction hooks without letting any of them mask the transaction outcome: a throwing
 * cache invalidation must never replace a committed value or the original rollback error.
 */
function runIsolatedHooks(hooks: readonly (() => void)[]): void {
  for (const hook of hooks) {
    try {
      hook();
    } catch {
      // intentional-fallback: post-tx hook must not mask tx result
    }
  }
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

export function isTestRuntime(): boolean {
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
export class SqliteTransactionRunner {
  private mutexTail: Promise<void> = Promise.resolve();
  private readonly txDepthStorage = new AsyncLocalStorage<number>();
  private readonly txHookStorage = new AsyncLocalStorage<TxHookFrame>();
  private readonly commandLabelStorage = new AsyncLocalStorage<string>();
  private savepointSeq = 0;

  constructor(
    private readonly sqlite: Database,
    private readonly options: SqliteTransactionRunnerOptions = {},
  ) {}

  /**
   * Runs `fn` inside an instance-scoped async context that stamps `commandLabel` onto every
   * transaction metric emitted while it executes (including nested savepoints).
   */
  withCommandLabel<T>(label: string, fn: () => T): T {
    return this.commandLabelStorage.run(label, fn);
  }

  /**
   * True while the current async execution context owns a top-level transaction or one of its
   * savepoints. `CommandPipeline.resolveBoundary` and `kernel.getCachedWorkspaceSpaces` use this
   * to avoid caching uncommitted rows.
   */
  isInTransaction(): boolean {
    return (this.txDepthStorage.getStore() ?? 0) > 0;
  }

  /**
   * Read-only barrier for cooperatively-yielding readers: waits for an active foreign write
   * transaction to settle before resuming queries. Returns immediately when this async context
   * owns the transaction (never deadlocks) or when no transaction is open.
   */
  async waitForActiveTransactionToSettle(): Promise<void> {
    if (this.isInTransaction() || !this.sqlite.inTransaction) return;
    while (!this.isInTransaction()) {
      const tail = this.mutexTail;
      await tail;
      if (this.mutexTail === tail) {
        break;
      }
    }
  }

  /**
   * Registers a post-commit hook. Outside a transaction the hook runs immediately (isolated, so a
   * throwing hook can never mask a caller's own result); inside one it settles after the owning
   * `COMMIT` or, for a released savepoint, after the outermost commit of the frame it merged into.
   */
  onAfterCommit(fn: () => void): void {
    const frame = this.txHookStorage.getStore();
    if (frame === undefined || !this.isInTransaction()) {
      runIsolatedHooks([fn]);
      return;
    }
    frame.afterCommit.push(fn);
  }

  /**
   * Registers a post-rollback hook. Outside a transaction this is a no-op; inside one it settles
   * when the owning savepoint/top-level transaction rolls back, including a savepoint that already
   * released into a frame whose outer transaction later rolls back.
   */
  onAfterRollback(fn: () => void): void {
    const frame = this.txHookStorage.getStore();
    if (frame === undefined || !this.isInTransaction()) return;
    frame.afterRollback.push(fn);
  }

  private createHookFrame(): TxHookFrame {
    return { parent: this.txHookStorage.getStore() ?? null, afterCommit: [], afterRollback: [] };
  }

  private mergeIntoParentFrame(frame: TxHookFrame): void {
    const parent = frame.parent;
    if (parent === null) return;
    parent.afterCommit.push(...frame.afterCommit);
    parent.afterRollback.push(...frame.afterRollback);
  }

  private resolveCommandLabel(): string | undefined {
    return this.commandLabelStorage.getStore() ?? this.options.resolveCommandLabel?.();
  }

  private emitMetrics(metrics: TxObservabilityMetrics): void {
    const commandLabel = this.resolveCommandLabel();
    const emitted: TxObservabilityMetrics =
      commandLabel === undefined ? metrics : { ...metrics, commandLabel };
    this.options.onMetrics?.(emitted);
    const threshold = this.options.slowThresholdMs ?? DEFAULT_SLOW_TX_THRESHOLD_MS;
    if (emitted.txDurationMs > threshold || emitted.queuedMs > threshold) {
      if (this.options.onSlowTx) {
        this.options.onSlowTx(emitted);
      } else if (!isTestRuntime()) {
        console.warn(
          JSON.stringify({
            level: "warn",
            event: "sqlite.tx.slow",
            ...emitted,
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
    const frame = this.createHookFrame();
    const txStart = performance.now();
    this.sqlite.exec(`SAVEPOINT ${savepoint};`);
    try {
      const result = this.txDepthStorage.run(depth + 1, () => this.txHookStorage.run(frame, fn));
      assertNotThenable(result, api);
      this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint};`);
      this.mergeIntoParentFrame(frame);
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
      runIsolatedHooks(frame.afterRollback);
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
      const frame = this.createHookFrame();
      const txStart = performance.now();
      this.sqlite.exec(`SAVEPOINT ${savepoint};`);
      try {
        const result = await this.txDepthStorage.run(currentDepth + 1, () =>
          this.txHookStorage.run(frame, fn),
        );
        this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint};`);
        this.mergeIntoParentFrame(frame);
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
        runIsolatedHooks(frame.afterRollback);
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
    const frame = this.createHookFrame();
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
      const result = await this.txDepthStorage.run(1, () => this.txHookStorage.run(frame, fn));
      this.sqlite.exec("COMMIT;");
      runIsolatedHooks(frame.afterCommit);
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
      runIsolatedHooks(frame.afterRollback);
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
        // Re-surface synchronous savepoint failure as a rejected Promise for the async runAtomic contract.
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
    const frame = this.createHookFrame();
    const txStart = performance.now();
    try {
      const result = this.txDepthStorage.run(1, () =>
        this.txHookStorage.run(frame, () =>
          this.sqlite.transaction(() => {
            const value = fn();
            assertNotThenable(value, "runSyncAtomic");
            return value;
          })(),
        ),
      );
      runIsolatedHooks(frame.afterCommit);
      this.emitMetrics({
        kind: "runAtomic",
        depth: 0,
        queuedMs: 0,
        txDurationMs: Number((performance.now() - txStart).toFixed(3)),
        outcome: "committed",
      });
      return result;
    } catch (err) {
      runIsolatedHooks(frame.afterRollback);
      this.emitMetrics({
        kind: "runAtomic",
        depth: 0,
        queuedMs: 0,
        txDurationMs: Number((performance.now() - txStart).toFixed(3)),
        outcome: "rolled_back",
      });
      throw err;
    }
  }
}
