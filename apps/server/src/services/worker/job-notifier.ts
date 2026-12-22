import { ignoreExpectedError } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ServerLogger } from "../../logger.ts";

/**
 * Single in-memory notification surface between the write side (`uploadPdfWorkspace` enqueues,
 * the embedded `LocalJobLoop` finishes) and every waiter:
 *
 * - `waitForCompletion` is the bounded synchronous upload budget (`MAX_SYNC_PDF_WAITERS = 8`);
 * - `waitForJobAvailable` is the `/internal/worker/claim` long poll (`MAX_PENDING_CLAIM_WAITERS`);
 * - `onJobAvailable` wakes the embedded loop so an enqueued PDF starts immediately.
 *
 * `notifyJobAvailable` refuses to fire inside an open SQLite transaction: a worker woken before
 * `COMMIT` would query an invisible row and then sleep through its whole poll interval.
 */

export const MAX_SYNC_PDF_WAITERS = 8;
export const MAX_PENDING_CLAIM_WAITERS = 32;

export type JobCompletionOutcome = "completed" | "failed" | "retried" | "lease_expired" | "stale";
export type SyncWaitOutcome = JobCompletionOutcome | "timeout" | "saturated" | "aborted";
export type JobAvailableOutcome = "available" | "timeout" | "saturated" | "aborted";

export interface JobActivityNotifierOptions {
  readonly tx?:
    | Pick<InkadeDbKernel["tx"], "isInTransaction" | "onAfterCommit">
    | undefined;
  readonly maxSyncWaiters?: number | undefined;
  readonly maxPendingClaimWaiters?: number | undefined;
  /** Extra shutdown signal (the app's `shutdownAbortSignal`); aborts every pending waiter. */
  readonly shutdownSignal?: AbortSignal | undefined;
  readonly logger?: ServerLogger | undefined;
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

function mergeSignals(primary: AbortSignal, extra: AbortSignal | undefined): AbortSignal {
  return extra === undefined ? primary : AbortSignal.any([primary, extra]);
}

export class JobActivityNotifier {
  private readonly tx: JobActivityNotifierOptions["tx"];
  private readonly maxSyncWaiters: number;
  private readonly maxPendingClaimWaiters: number;
  private readonly shutdownController = new AbortController();
  private readonly externalShutdownSignal: AbortSignal | undefined;
  /** Detaches the app-level shutdown listener; `dispose()` must not leak it across rebuilds. */
  private readonly onExternalShutdown = (): void => {
    this.shutdownController.abort();
  };
  private readonly completionWaiters = new Map<
    string,
    Set<(outcome: JobCompletionOutcome) => void>
  >();
  private readonly availabilityWaiters = new Set<(kinds: readonly string[]) => void>();
  private readonly availabilitySubscribers = new Set<(kinds: readonly string[]) => void>();
  private readonly availableKinds = new Set<string>();
  private syncWaiterCount = 0;
  private disposed = false;

  constructor(private readonly options: JobActivityNotifierOptions = {}) {
    this.tx = options.tx;
    this.maxSyncWaiters = normalizeLimit(options.maxSyncWaiters, MAX_SYNC_PDF_WAITERS);
    this.maxPendingClaimWaiters = normalizeLimit(
      options.maxPendingClaimWaiters,
      MAX_PENDING_CLAIM_WAITERS,
    );
    const shutdownSignal = options.shutdownSignal;
    this.externalShutdownSignal = shutdownSignal;
    if (shutdownSignal !== undefined) {
      if (shutdownSignal.aborted) this.shutdownController.abort();
      else {
        shutdownSignal.addEventListener("abort", this.onExternalShutdown, { once: true });
      }
    }
  }

  /** `true` while the app is shutting down and every waiter has been released. */
  get isShuttingDown(): boolean {
    return this.shutdownController.signal.aborted;
  }

  /** Total synchronous upload waiters currently parked (diagnostics + cap tests). */
  get pendingSyncWaiters(): number {
    return this.syncWaiterCount;
  }

  get pendingClaimWaiters(): number {
    return this.availabilityWaiters.size;
  }

  /**
   * Wakes every waiter that a job of `jobType` may be claimable. Called only after the enqueueing
   * transaction committed (or immediately outside one).
   */
  notifyJobAvailable(jobType: string): void {
    if (this.disposed) return;
    const emit = (): void => this.emitAvailable(jobType);
    if (this.tx?.isInTransaction() === true) {
      this.tx.onAfterCommit(emit);
      return;
    }
    emit();
  }

  private emitAvailable(jobType: string): void {
    if (this.disposed) return;
    this.availableKinds.add(jobType);
    const snapshot = [...this.availableKinds];
    this.availableKinds.clear();
    for (const subscriber of [...this.availabilitySubscribers]) {
      try {
        subscriber(snapshot);
      } catch (err) {
        ignoreExpectedError(err, "optimistic_secondary");
        this.options.logger?.warn({ err }, "Job availability subscriber failed");
      }
    }
    const waiters = [...this.availabilityWaiters];
    this.availabilityWaiters.clear();
    for (const waiter of waiters) {
      try {
        waiter(snapshot);
      } catch (err) {
        ignoreExpectedError(err, "optimistic_secondary");
        this.options.logger?.warn({ err }, "Job availability waiter failed");
      }
    }
  }

  /** Subscribes the embedded loop to every availability notification; returns an unsubscribe fn. */
  onJobAvailable(listener: (kinds: readonly string[]) => void): () => void {
    this.availabilitySubscribers.add(listener);
    return () => {
      this.availabilitySubscribers.delete(listener);
    };
  }

  /** Resolves every waiter parked on one job id. */
  notifyJobFinished(jobId: string, outcome: JobCompletionOutcome): void {
    const waiters = this.completionWaiters.get(jobId);
    if (waiters === undefined) return;
    this.completionWaiters.delete(jobId);
    for (const resolve of [...waiters]) {
      try {
        resolve(outcome);
      } catch (err) {
        ignoreExpectedError(err, "optimistic_secondary");
        this.options.logger?.warn({ err, jobId }, "Job completion waiter failed");
      }
    }
  }

  /**
   * Bounded synchronous wait for one job. Saturation (`MAX_SYNC_PDF_WAITERS`) returns
   * `"saturated"` with zero waiting so the HTTP request degrades to `pageCount: 0` instead of
   * occupying a connection and pinning a 50 MiB buffer.
   */
  waitForCompletion(
    jobId: string,
    timeoutMs: number,
    extraSignal?: AbortSignal,
  ): Promise<SyncWaitOutcome> {
    const signal = mergeSignals(this.shutdownController.signal, extraSignal);
    // Abort wins over saturation: a shutting-down app reports `aborted`, never a queue verdict.
    if (signal.aborted) return Promise.resolve("aborted");
    if (this.syncWaiterCount >= this.maxSyncWaiters) {
      return Promise.resolve("saturated");
    }
    this.syncWaiterCount += 1;
    return new Promise<SyncWaitOutcome>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const waiters = this.completionWaiters.get(jobId) ?? new Set();
      if (!this.completionWaiters.has(jobId)) this.completionWaiters.set(jobId, waiters);

      const cleanup = (): void => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        signal.removeEventListener("abort", onAbort);
        waiters.delete(onFinished);
        if (waiters.size === 0) this.completionWaiters.delete(jobId);
        this.syncWaiterCount = Math.max(0, this.syncWaiterCount - 1);
      };
      const finish = (outcome: SyncWaitOutcome): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(outcome);
      };
      const onFinished = (outcome: JobCompletionOutcome): void => finish(outcome);
      const onAbort = (): void => finish("aborted");

      waiters.add(onFinished);
      // Register first, then re-check: a shutdown between the check above and this line must not
      // park the waiter for the whole timeout.
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        finish("aborted");
        return;
      }
      if (timeoutMs <= 0) {
        finish("timeout");
        return;
      }
      timer = setTimeout(() => finish("timeout"), timeoutMs);
      (timer as { readonly unref?: () => void }).unref?.();
    });
  }

  /**
   * Long-poll wait for any of `kinds`. Saturated (`MAX_PENDING_CLAIM_WAITERS`) returns
   * `"saturated"` immediately; the shutdown signal is registered before the second check so a
   * shutdown racing this call can never hang it for `waitMs`.
   */
  waitForJobAvailable(
    kinds: readonly string[],
    waitMs: number,
    extraSignal?: AbortSignal,
  ): Promise<JobAvailableOutcome> {
    const signal = mergeSignals(this.shutdownController.signal, extraSignal);
    if (signal.aborted) return Promise.resolve("aborted");
    if (kinds.some((kind) => this.availableKinds.has(kind))) {
      // Consume only the kinds this waiter subscribes to: a concurrent claim waiting on another
      // type must not lose its wake-up because an unrelated notification landed first.
      for (const kind of kinds) this.availableKinds.delete(kind);
      return Promise.resolve("available");
    }
    if (this.availabilityWaiters.size >= this.maxPendingClaimWaiters) {
      return Promise.resolve("saturated");
    }
    return new Promise<JobAvailableOutcome>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = (): void => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        this.availabilityWaiters.delete(onAvailable);
        signal.removeEventListener("abort", onAbort);
      };
      const finish = (outcome: JobAvailableOutcome): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(outcome);
      };
      const onAvailable = (available: readonly string[]): void => {
        if (available.some((kind) => kinds.includes(kind))) finish("available");
      };
      const onAbort = (): void => finish("aborted");

      this.availabilityWaiters.add(onAvailable);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        finish("aborted");
        return;
      }
      if (waitMs <= 0) {
        finish("timeout");
        return;
      }
      timer = setTimeout(() => finish("timeout"), waitMs);
      (timer as { readonly unref?: () => void }).unref?.();
    });
  }

  /** Releases every parked waiter (shutdown); further calls resolve/return `"aborted"`. */
  dispose(): void {
    this.disposed = true;
    this.externalShutdownSignal?.removeEventListener("abort", this.onExternalShutdown);
    this.shutdownController.abort();
    for (const jobId of [...this.completionWaiters.keys()]) {
      this.notifyJobFinished(jobId, "stale");
    }
    this.availabilitySubscribers.clear();
    this.availableKinds.clear();
  }
}

export function createJobActivityNotifier(
  options?: JobActivityNotifierOptions,
): JobActivityNotifier {
  return new JobActivityNotifier(options);
}
