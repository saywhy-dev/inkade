import type { Database } from "bun:sqlite";
import type { InkadeDbKernel } from "@inkade/db";
import type { ServerLogger } from "../logger.ts";

/**
 * Idle passive WAL checkpoint scheduler owned by the app lifecycle.
 *
 * Extracted from `app.ts` so the composition root stays a mount point: the scheduler is a single
 * timer whose only job is to keep the WAL bounded while the process is idle, and it must stop the
 * instant draining starts (Litestream deployments disable it entirely via
 * `INKADE_SQLITE_WAL_CLEANUP=false`).
 */

/** Cadence of the passive checkpoint while no write transaction is open. */
const WAL_PASSIVE_CHECKPOINT_INTERVAL_MS = 10_000;
const MAX_CHECKPOINT_BACKOFF_MS = 60_000;
const MAX_CONSECUTIVE_BACKOFF_STEPS = 6;

/** A scheduler only ever runs for a database this process owns and that is not in-memory. */
export function shouldRunWalCheckpointScheduler(
  ownsSqlite: boolean,
  isMemoryDb: boolean,
): boolean {
  return ownsSqlite && !isMemoryDb;
}

export interface WalCheckpointSchedulerOptions {
  /** `ownsSqlite && !isMemoryDb`: an in-memory or externally owned database never checkpoints. */
  readonly enabled: boolean;
  readonly kernel: InkadeDbKernel;
  readonly sqlite: Database;
  readonly logger: ServerLogger;
  /** `closed || draining || tornDown` at call time. */
  readonly isStopped: () => boolean;
}

export interface WalCheckpointScheduler {
  schedule(delayMs?: number): void;
  stop(): void;
}

export function createWalCheckpointScheduler(
  options: WalCheckpointSchedulerOptions,
): WalCheckpointScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveFailures = 0;

  const stop = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (delayMs = WAL_PASSIVE_CHECKPOINT_INTERVAL_MS): void => {
    if (!options.enabled || options.isStopped()) return;
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      if (options.isStopped()) return;
      let nextDelayMs = WAL_PASSIVE_CHECKPOINT_INTERVAL_MS;
      if (!options.kernel.tx.isInTransaction()) {
        try {
          options.sqlite.query("PRAGMA wal_checkpoint(PASSIVE);").get();
          consecutiveFailures = 0;
        } catch (err) {
          consecutiveFailures += 1;
          nextDelayMs = Math.min(
            MAX_CHECKPOINT_BACKOFF_MS,
            WAL_PASSIVE_CHECKPOINT_INTERVAL_MS *
              Math.min(MAX_CONSECUTIVE_BACKOFF_STEPS, consecutiveFailures),
          );
          options.logger.warn(
            { err, consecutiveFailures },
            "Idle SQLite passive WAL checkpoint failed",
          );
        }
      }
      schedule(nextDelayMs);
    }, delayMs);
    (timer as { readonly unref?: () => void }).unref?.();
  };

  return { schedule, stop };
}
