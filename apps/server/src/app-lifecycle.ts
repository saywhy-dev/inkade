import type { Database } from "bun:sqlite";
import {
  ensureSearchFtsTokenizerVersionSync,
  seedDefaultWorkspace,
  type InkadeDbKernel,
  type SeedMode,
} from "@inkade/db";
import type { DrainableCommandPipeline } from "./application/command-pipeline.ts";
import { closeOwnedSqliteCleanly } from "./application/sqlite-close.ts";
import {
  createWalCheckpointScheduler,
  shouldRunWalCheckpointScheduler,
} from "./application/sqlite-wal-checkpoint.ts";
import type { ServerLogger } from "./logger.ts";
import type { CalendarRefreshScheduler } from "./services/calendar-refresh-scheduler.ts";
import type { InkadeServices } from "./services/index.ts";
import { createObjectsRootBackfillRunner } from "./services/objects-root-backfill-runner.ts";
import { startWorkerJobPruneTimer, startupWorkerJobPrune } from "./services/worker/worker-job-prune.ts";
import type { WorkerMode } from "./services/worker/worker-mode.ts";
import { startWorkerModeLoops } from "./worker-surface.ts";

const APP_SHUTDOWN_GRACE_MS = 5_000;
const COMPUTE_SHUTDOWN_GRACE_MS = 3_500;
const POST_COMPUTE_DRAIN_GRACE_MS = 500;

export interface ShutdownableComputeRunner {
  beginShutdown(): Promise<void>;
  dispose?(): void;
}

export interface AppLifecycleDeps {
  readonly sqlite: Database;
  readonly kernel: InkadeDbKernel;
  readonly services: InkadeServices;
  readonly calendarRefreshScheduler: CalendarRefreshScheduler;
  readonly logger: ServerLogger;
  readonly shutdownAbortController: AbortController;
  readonly lastTouchedByTokenId: Map<string, number>;
  readonly dbPath: string;
  readonly ownsSqlite: boolean;
  readonly skipWalCleanup: boolean;
  readonly isMemoryDb: boolean;
  readonly seedMode: SeedMode;
  readonly workerMode: WorkerMode;
  readonly syncBlobPruneIntervalMs: number;
  readonly enableBriefingScheduler: boolean | undefined;
  readonly enableCalendarRefreshScheduler: boolean | undefined;
  /** Optional isolated compute runner terminated and cleaned before SQLite closes. */
  readonly computeJobRunner?: ShutdownableComputeRunner | undefined;
}

export interface AppLifecycleController {
  readonly ready: Promise<void>;
  isUnavailable(): boolean;
  isStartupBlocked(): boolean;
  beginRequest(): void;
  endRequest(): void;
  close(): void;
  shutdown(options?: { readonly graceMs?: number | undefined }): Promise<void>;
}

function resolveAppShutdownGraceMs(explicitGraceMs: number | undefined): number {
  const graceRaw = process.env.INKADE_SHUTDOWN_GRACE_MS?.trim();
  const graceEnv = graceRaw ? Number(graceRaw) : Number.NaN;
  const defaultGraceMs =
    Number.isFinite(graceEnv) && graceEnv >= 0 ? graceEnv : APP_SHUTDOWN_GRACE_MS;
  return Math.max(0, explicitGraceMs ?? defaultGraceMs);
}

async function waitBoundedByDeadline(task: Promise<unknown>, deadline: number): Promise<boolean> {
  // Always attach a settlement consumer before any early return so a rejected `task` (e.g. `ready`
  // during `shutdown({ graceMs: 0 })`) can never escape as an unhandled promise rejection.
  let completed = false;
  const settled = Promise.allSettled([task]).then(() => {
    completed = true;
  });
  const remaining = deadline - Date.now();
  if (remaining <= 0) return completed;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      settled,
      new Promise<void>((resolveTimer) => {
        timer = setTimeout(resolveTimer, remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return completed;
}

async function executeAppShutdown(input: {
  readonly ready: Promise<void>;
  readonly deadline: number;
  readonly startupBlocked: () => boolean;
  readonly waitForInFlightRequests: () => Promise<void>;
  readonly services: InkadeServices;
  readonly calendarRefreshScheduler: CalendarRefreshScheduler;
  readonly objectsRootBackfill: ReturnType<typeof createObjectsRootBackfillRunner>;
  readonly computeJobRunner: ShutdownableComputeRunner | undefined;
  readonly teardown: () => void;
}): Promise<void> {
  const {
    ready,
    deadline,
    startupBlocked,
    waitForInFlightRequests,
    services,
    calendarRefreshScheduler,
    objectsRootBackfill,
    computeJobRunner,
    teardown,
  } = input;
  const semanticDrain = services.semanticSearch.drainPendingJobs();
  const blobDrain = services.blobProcessors.drainPendingJobs();
  let ftsStop: Promise<void> | null = null;
  let localStop: Promise<void> | null = null;
  let needsPostComputeDrain = false;
  try {
    await waitBoundedByDeadline(ready, deadline);
    const pipelineDrain = (
      services.commandPipeline as Partial<DrainableCommandPipeline>
    ).drainPendingFlushes?.();
    const outerDone = await waitBoundedByDeadline(
      Promise.allSettled([
        waitForInFlightRequests(),
        pipelineDrain ?? Promise.resolve(),
        services.briefing.drainActiveJobs(),
        calendarRefreshScheduler.drainActiveTick(),
        services.ftsIndexJobRunner.drain(),
        services.localJobLoop.drain(),
        semanticDrain,
        blobDrain,
        objectsRootBackfill.drain(),
      ]),
      deadline,
    );
    ftsStop = services.ftsIndexJobRunner.stop();
    localStop = services.localJobLoop.stop();
    const ftsStopped = await waitBoundedByDeadline(ftsStop, deadline);
    const localStopped = await waitBoundedByDeadline(localStop, deadline);
    needsPostComputeDrain = !outerDone || !ftsStopped || !localStopped;
    if (!startupBlocked()) {
      await waitBoundedByDeadline(services.syncBlobStore.pruneExpiredBlobs(), deadline);
    }
  } finally {
    try {
      if (computeJobRunner !== undefined) {
        // Ensure active compute subprocesses are killed and staging cleaned before closing SQLite.
        const computeDeadline = Math.max(deadline, Date.now() + COMPUTE_SHUTDOWN_GRACE_MS);
        await waitBoundedByDeadline(computeJobRunner.beginShutdown(), computeDeadline);
      }
      if (needsPostComputeDrain) {
        await waitBoundedByDeadline(
          Promise.allSettled([
            ftsStop ?? Promise.resolve(),
            localStop ?? Promise.resolve(),
            semanticDrain,
            blobDrain,
          ]),
          Date.now() + POST_COMPUTE_DRAIN_GRACE_MS,
        );
      }
    } finally {
      teardown();
    }
  }
}

export function createAppLifecycle(deps: AppLifecycleDeps): AppLifecycleController {
  const {
    sqlite,
    kernel,
    services,
    calendarRefreshScheduler,
    logger,
    shutdownAbortController,
    lastTouchedByTokenId,
    dbPath,
    ownsSqlite,
    skipWalCleanup,
    isMemoryDb,
    seedMode,
    workerMode,
    syncBlobPruneIntervalMs,
    enableBriefingScheduler,
    enableCalendarRefreshScheduler,
    computeJobRunner,
  } = deps;

  let closed = false;
  let startupBlocked = false;
  let tornDown = false;
  let draining = false;
  let inFlightRequests = 0;
  const inFlightWaiters = new Set<() => void>();
  let syncBlobPruneTimer: ReturnType<typeof setInterval> | null = null;
  let workerJobPruneTimer: ReturnType<typeof startWorkerJobPruneTimer> | null = null;
  let shutdownPromise: Promise<void> | null = null;

  const stopSyncBlobPruneTimer = (): void => {
    if (syncBlobPruneTimer !== null) {
      clearInterval(syncBlobPruneTimer);
      syncBlobPruneTimer = null;
    }
  };
  const stopWorkerJobPruneTimer = (): void => {
    workerJobPruneTimer?.stop();
  };

  const walCheckpoint = createWalCheckpointScheduler({
    enabled: shouldRunWalCheckpointScheduler(ownsSqlite, isMemoryDb),
    kernel,
    sqlite,
    logger,
    isStopped: () => closed || draining || tornDown,
  });
  const objectsRootBackfill = createObjectsRootBackfillRunner({
    kernel,
    logger,
    signal: shutdownAbortController.signal,
  });

  const waitForInFlightRequests = (): Promise<void> => {
    if (inFlightRequests === 0) return Promise.resolve();
    return new Promise<void>((resolveWait) => {
      inFlightWaiters.add(resolveWait);
    });
  };

  const runStartupMaintenance = async (): Promise<void> => {
    // Crash self-heal: drain durable unlink intents, prune stale sync staging blobs and schedule
    // re-indexing for documents whose semantic chunks/embeddings were lost before shutdown.
    try {
      await services.attachment.drainPendingBlobUnlinksOnStartup();
    } catch (err) {
      logger.warn({ err }, "Startup pending blob unlink drain failed");
    }
    if (closed) return;
    try {
      await services.syncBlobStore.pruneExpiredBlobs();
    } catch (err) {
      logger.warn({ err }, "Startup sync blob prune failed");
    }
    if (closed) return;
    startWorkerModeLoops(services, workerMode);
    await startupWorkerJobPrune(kernel, logger);
    try {
      const workspaceIds = await kernel.workspaceAuth.listWorkspaceIds();
      await services.semanticSearch.scheduleMissingChunkRepair(workspaceIds);
    } catch (err) {
      logger.warn({ err }, "Startup semantic chunk repair scan failed");
    }
  };

  const startBackgroundLoops = async (): Promise<void> => {
    services.wake.startBackgroundSweep({
      workspaceIds: () => kernel.workspaceAuth.listWorkspaceIds(),
      signal: shutdownAbortController.signal,
      onError: (err) => logger.warn({ err }, "Wake background sweep failed"),
    });
    if (enableBriefingScheduler) {
      await services.briefing.startScheduler();
    }
    if (enableCalendarRefreshScheduler) {
      calendarRefreshScheduler.start();
    }
    if (!closed) {
      workerJobPruneTimer = startWorkerJobPruneTimer({ kernel, logger });
    }
    if (syncBlobPruneIntervalMs > 0 && !closed) {
      syncBlobPruneTimer = setInterval(() => {
        void services.syncBlobStore.pruneExpiredBlobs().catch((err: unknown) => {
          logger.warn({ err }, "Periodic sync blob prune failed");
        });
      }, syncBlobPruneIntervalMs);
      (syncBlobPruneTimer as { readonly unref?: () => void }).unref?.();
    }
    walCheckpoint.schedule();
    objectsRootBackfill.start();
  };

  const ready = (async () => {
    if (closed) return;
    // Fail closed before accepting traffic or running any startup maintenance if legacy unscoped
    // sync staging still holds unresolved files. Deliberately outside the best-effort prune catch.
    try {
      await services.syncBlobStore.assertLegacyStagingDrained();
    } catch (err) {
      startupBlocked = true;
      throw err;
    }
    if (closed) return;
    await seedDefaultWorkspace(kernel, { mode: seedMode });
    if (closed) return;
    ensureSearchFtsTokenizerVersionSync(sqlite);
    if (closed) return;
    await runStartupMaintenance();
    if (!closed) {
      await startBackgroundLoops();
    }
  })();

  const teardown = (): void => {
    if (tornDown) return;
    tornDown = true;
    closed = true;
    draining = true;
    walCheckpoint.stop();
    objectsRootBackfill.stop();
    stopSyncBlobPruneTimer();
    stopWorkerJobPruneTimer();
    lastTouchedByTokenId.clear();
    calendarRefreshScheduler.stop();
    services.briefing.stopScheduler();
    services.ftsIndexJobRunner.dispose();
    services.localJobLoop.dispose();
    services.jobNotifier.dispose();
    services.semanticSearch.dispose();
    services.blobProcessors.dispose();
    computeJobRunner?.dispose?.();
    services.wake.stopBackgroundSweep();
    services.wake.dispose();
    if (ownsSqlite) {
      closeOwnedSqliteCleanly(sqlite, dbPath, logger, { skipWalCleanup });
    }
  };

  const shutdown = (shutdownOptions?: { readonly graceMs?: number | undefined }): Promise<void> => {
    if (shutdownPromise !== null) return shutdownPromise;
    const graceMs = resolveAppShutdownGraceMs(shutdownOptions?.graceMs);
    closed = true;
    draining = true;
    // First signal: every parked `/claim` long poll must leave the in-flight set immediately.
    shutdownAbortController.abort();
    walCheckpoint.stop();
    stopSyncBlobPruneTimer();
    stopWorkerJobPruneTimer();
    // Abort every parked job waiter first: a bounded PDF upload wait and a `/internal/worker` long
    // poll must never keep `waitForInFlightRequests()` alive for their full timeout.
    services.jobNotifier.dispose();
    // Stop claiming before draining: a drain-triggered pump would otherwise claim a fresh 15 s job.
    services.localJobLoop.beginShutdown();
    calendarRefreshScheduler.stop();
    services.briefing.stopScheduler();
    services.semanticSearch.beginShutdown();
    services.blobProcessors.beginShutdown();
    const deadline = Date.now() + graceMs;
    shutdownPromise = executeAppShutdown({
      ready,
      deadline,
      startupBlocked: () => startupBlocked,
      waitForInFlightRequests,
      services,
      calendarRefreshScheduler,
      objectsRootBackfill,
      computeJobRunner,
      teardown,
    });
    return shutdownPromise;
  };

  return {
    ready,
    isUnavailable: () => draining || startupBlocked,
    isStartupBlocked: () => startupBlocked,
    beginRequest: () => {
      inFlightRequests += 1;
    },
    endRequest: () => {
      inFlightRequests -= 1;
      if (inFlightRequests === 0) {
        for (const resolveWait of [...inFlightWaiters]) {
          resolveWait();
        }
        inFlightWaiters.clear();
      }
    },
    close: () => {
      closed = true;
      teardown();
    },
    shutdown,
  };
}
