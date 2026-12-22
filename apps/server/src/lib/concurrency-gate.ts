/**
 * Minimal dependency-free concurrency gate (deliberately not `p-queue`).
 *
 * `run` blocks callers above `limit` until a slot frees; `dispose` wakes every waiter so shutdown
 * never hangs on queued work. Woken callers proceed unguarded after disposal, which is exactly what
 * a shutting-down caller wants: its work body observes the shutdown flag and returns immediately.
 */
export interface ConcurrencyGate {
  readonly limit: number;
  /** Callers currently parked waiting for a slot (diagnostics and deterministic tests). */
  readonly pendingWaiters: number;
  run<T>(work: () => Promise<T>): Promise<T>;
  dispose(): void;
}

const MIN_CONCURRENCY = 1;
/** Matches the historical `imageOcrConcurrency` fallback: unusable values mean "the default", not 1. */
const DEFAULT_CONCURRENCY = 2;

/**
 * Only a finite `limit >= 1` is honoured (floored); `NaN`, `Infinity`, `0`, and negatives fall back
 * to the caller-facing default instead of silently degenerating into a serial or unbounded gate.
 */
function normalizeConcurrency(limit: number): number {
  return Number.isFinite(limit) && limit >= MIN_CONCURRENCY
    ? Math.floor(limit)
    : DEFAULT_CONCURRENCY;
}

export function createConcurrencyGate(limit: number): ConcurrencyGate {
  const maxConcurrent = normalizeConcurrency(limit);
  const waiters: Array<() => void> = [];
  let active = 0;
  let disposed = false;

  const wakeAll = (): void => {
    const parked = waiters.splice(0);
    for (const resolve of parked) resolve();
  };

  return {
    limit: maxConcurrent,
    get pendingWaiters(): number {
      return waiters.length;
    },
    async run<T>(work: () => Promise<T>): Promise<T> {
      while (!disposed && active >= maxConcurrent) {
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
        });
      }
      if (disposed) {
        return work();
      }
      active += 1;
      try {
        return await work();
      } finally {
        active -= 1;
        if (!disposed) {
          waiters.shift()?.();
        }
      }
    },
    dispose(): void {
      disposed = true;
      wakeAll();
    },
  };
}
