import { ignoreExpectedError } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ServerLogger } from "../../logger.ts";

/**
 * Portable low-frequency maintenance for `worker_jobs`: completed rows are disposable after a
 * day, and the cleanup uses the standard `DELETE ... WHERE id IN (SELECT ... LIMIT n)` shape so it
 * never depends on `SQLITE_ENABLE_UPDATE_DELETE_LIMIT`.
 */
const WORKER_JOB_RETENTION_MS = 24 * 60 * 60 * 1000;
const WORKER_JOB_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const WORKER_JOB_PRUNE_BATCH = 500;

export interface PruneCompletedWorkerJobsOptions {
  readonly retentionMs?: number | undefined;
  readonly limit?: number | undefined;
  readonly now?: (() => number) | undefined;
}

/** Deletes one batched page of expired completed rows and returns how many rows were removed. */
async function pruneCompletedWorkerJobs(
  kernel: Pick<InkadeDbKernel, "workerJobs">,
  options: PruneCompletedWorkerJobsOptions = {},
): Promise<number> {
  const now = options.now ?? (() => Date.now());
  const cutoffIso = new Date(now() - (options.retentionMs ?? WORKER_JOB_RETENTION_MS)).toISOString();
  return await kernel.workerJobs.pruneCompletedWorkerJobs(
    cutoffIso,
    options.limit ?? WORKER_JOB_PRUNE_BATCH,
  );
}

export interface WorkerJobPruneTimer {
  stop(): void;
}

export interface StartWorkerJobPruneTimerOptions {
  readonly kernel: Pick<InkadeDbKernel, "workerJobs">;
  readonly logger: Pick<ServerLogger, "warn">;
  readonly intervalMs?: number | undefined;
}

/** Unref'd daily timer; `stop()` is idempotent so teardown may run twice safely. */
export function startWorkerJobPruneTimer(
  options: StartWorkerJobPruneTimerOptions,
): WorkerJobPruneTimer {
  const timer = setInterval(() => {
    void pruneCompletedWorkerJobs(options.kernel).catch((err: unknown) => {
      options.logger.warn({ err }, "Periodic worker_jobs prune failed");
    });
  }, options.intervalMs ?? WORKER_JOB_PRUNE_INTERVAL_MS);
  (timer as { readonly unref?: () => void }).unref?.();
  let stopped = false;
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    },
  };
}

/** Best-effort startup pass; a closed/absent queue must never block app boot. */
export async function startupWorkerJobPrune(
  kernel: Pick<InkadeDbKernel, "workerJobs">,
  logger: Pick<ServerLogger, "warn">,
): Promise<void> {
  try {
    await pruneCompletedWorkerJobs(kernel);
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
    logger.warn({ err }, "Startup worker_jobs prune failed");
  }
}
