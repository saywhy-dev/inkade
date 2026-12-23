import {
  runObjectsRootBackfill,
  type InkadeDbKernel,
  type ObjectsRootBackfillChunkInfo,
  type ObjectsRootBackfillMetrics,
} from "@inkade/db";
import type { ServerLogger } from "../logger.ts";

/**
 * Non-blocking startup runner for the one-shot `objects_root_backfill` repair task.
 *
 * Scheduled on a macrotask after `app.ready` so HTTP startup never waits on legacy row scans.
 * Any failure or abort is logged and reported via metrics; startup never throws or crashes.
 */
interface ObjectsRootBackfillRunnerOptions {
  readonly kernel: Pick<InkadeDbKernel, "sqlite" | "tx">;
  readonly logger: Pick<ServerLogger, "info" | "warn">;
  readonly signal: AbortSignal;
  readonly chunkSize?: number | undefined;
  readonly forceRescan?: boolean | undefined;
  readonly onMetrics?: ((metrics: ObjectsRootBackfillMetrics) => void) | undefined;
  readonly onChunkCompleted?:
    | ((chunk: ObjectsRootBackfillChunkInfo) => void | Promise<void>)
    | undefined;
}

interface ObjectsRootBackfillRunner {
  start(): void;
  stop(): void;
  drain(): Promise<ObjectsRootBackfillMetrics | null>;
}

function buildFallbackFailedMetrics(err: unknown): ObjectsRootBackfillMetrics {
  return {
    status: "failed",
    chunksProcessed: 0,
    rowsScanned: 0,
    rowsUpdated: 0,
    updatedByType: { document: 0, task: 0, project: 0 },
    durationMs: 0,
    error: err instanceof Error ? err.message : String(err),
  };
}

function logMetrics(
  logger: Pick<ServerLogger, "info" | "warn">,
  metrics: ObjectsRootBackfillMetrics,
): void {
  if (metrics.status === "failed") {
    logger.warn(
      { ...metrics, event: "db.objects_root_backfill" },
      "Objects root backfill failed; will resume on next startup",
    );
    return;
  }
  if (metrics.status === "completed") {
    logger.info(
      { ...metrics, event: "db.objects_root_backfill" },
      "Objects root backfill completed",
    );
    return;
  }
  if (metrics.status === "aborted") {
    logger.info(
      { ...metrics, event: "db.objects_root_backfill" },
      "Objects root backfill aborted; will resume on next startup",
    );
  }
}

export function createObjectsRootBackfillRunner(
  options: ObjectsRootBackfillRunnerOptions,
): ObjectsRootBackfillRunner {
  const internalAbort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let started = false;
  let stopped = false;
  let activePromise: Promise<ObjectsRootBackfillMetrics | null> | null = null;
  let resolveScheduled: ((value: ObjectsRootBackfillMetrics | null) => void) | null = null;
  let externalAbortListener: (() => void) | null = null;

  const detachExternalAbort = (): void => {
    if (externalAbortListener !== null) {
      options.signal.removeEventListener("abort", externalAbortListener);
      externalAbortListener = null;
    }
  };

  const clearScheduledTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const stop = (): void => {
    stopped = true;
    internalAbort.abort();
    clearScheduledTimer();
    detachExternalAbort();
    if (resolveScheduled !== null) {
      const done = resolveScheduled;
      resolveScheduled = null;
      done(null);
    }
  };

  const execute = async (): Promise<ObjectsRootBackfillMetrics> => {
    let reportedMetrics: ObjectsRootBackfillMetrics | null = null;
    try {
      const metrics = await runObjectsRootBackfill(options.kernel, {
        chunkSize: options.chunkSize,
        forceRescan: options.forceRescan,
        signal: internalAbort.signal,
        onChunkCompleted: options.onChunkCompleted,
        onMetrics: (emitted) => {
          reportedMetrics = emitted;
          options.onMetrics?.(emitted);
        },
      });
      logMetrics(options.logger, metrics);
      return metrics;
    } catch (err) {
      const fallback = reportedMetrics ?? buildFallbackFailedMetrics(err);
      if (reportedMetrics === null) {
        options.onMetrics?.(fallback);
      }
      logMetrics(options.logger, fallback);
      return fallback;
    } finally {
      detachExternalAbort();
    }
  };

  const settleExecution = (
    promise: Promise<ObjectsRootBackfillMetrics>,
    done: (value: ObjectsRootBackfillMetrics | null) => void,
  ): void => {
    void promise.then(done, (err: unknown) => {
      const fallback = buildFallbackFailedMetrics(err);
      logMetrics(options.logger, fallback);
      done(fallback);
    });
  };

  const start = (): void => {
    if (started || stopped) return;
    started = true;
    if (options.signal.aborted) {
      internalAbort.abort();
      activePromise = new Promise<ObjectsRootBackfillMetrics | null>((resolve) => {
        settleExecution(execute(), resolve);
      });
      return;
    }
    externalAbortListener = () => {
      internalAbort.abort();
      clearScheduledTimer();
      detachExternalAbort();
      if (resolveScheduled !== null) {
        const done = resolveScheduled;
        resolveScheduled = null;
        activePromise = new Promise<ObjectsRootBackfillMetrics | null>((resolve) => {
          settleExecution(execute(), (metrics) => {
            resolve(metrics);
            done(metrics);
          });
        });
      }
    };
    options.signal.addEventListener("abort", externalAbortListener, { once: true });

    activePromise = new Promise<ObjectsRootBackfillMetrics | null>((resolve) => {
      resolveScheduled = resolve;
      timer = setTimeout(() => {
        timer = null;
        if (resolveScheduled === null) return;
        const done = resolveScheduled;
        resolveScheduled = null;
        settleExecution(execute(), done);
      }, 0);
      (timer as { readonly unref?: () => void }).unref?.();
    });
  };

  return {
    start,
    stop,
    drain: () => activePromise ?? Promise.resolve(null),
  };
}
