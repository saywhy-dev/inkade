import { randomUUID } from "node:crypto";
import type { InkadeDbKernel, PendingIndexJobRow } from "@inkade/db";
import type { ServerLogger } from "../logger.ts";
import type { LargeDocWorkerService } from "./large-doc-worker.ts";
import {
  createSqliteJobQueuePort,
  type FtsJobLease,
  type JobQueuePort,
} from "./worker/job-queue-port.ts";

export interface FtsIndexJobRunnerOptions {
  readonly kernel: InkadeDbKernel;
  readonly largeDocWorker: Pick<LargeDocWorkerService, "tokenizeForFts">;
  readonly logger?: ServerLogger | undefined;
  readonly batchSize?: number | undefined;
  readonly maxAttempts?: number | undefined;
  /** Unique lease owner recorded for every claim (`fts-runner:<pid>:<uuid>` by default). */
  readonly leaseOwner?: string | undefined;
  readonly leaseMs?: number | undefined;
  /** Injectable queue port so embedded and remote workers share one state machine in tests. */
  readonly jobQueue?: JobQueuePort | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly mergeIdleDelayMs?: number | undefined;
  readonly mergePages?: number | undefined;
  readonly enableIdleMerge?: boolean | undefined;
  readonly now?: (() => number) | undefined;
  readonly yieldFn?: (() => Promise<void>) | undefined;
}

export interface FtsIndexJobRunnerStats {
  readonly completed: number;
  readonly staleRemoved: number;
  readonly retried: number;
  readonly failed: number;
  /** Jobs whose lease drifted away before the worker could report a result (work discarded). */
  readonly leaseExpired: number;
  readonly mergesExecuted: number;
}

const DEFAULT_BATCH_SIZE = 8;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_MERGE_IDLE_DELAY_MS = 2_000;
const DEFAULT_MERGE_PAGES = 4;

function defaultYield(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function isSqliteBusyError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(message);
}

/**
 * Background drainer for `pending_index_jobs`: tokenizes large document bodies outside any SQLite
 * write lock (off-thread via `LargeDocWorkerService` for `>= 128 KiB`), atomically swaps `search_fts`
 * only when the live document version still matches `target_version`, and schedules a bounded idle
 * FTS5 `merge(4)` once writes settle.
 */
export class FtsIndexJobRunner {
  private readonly kernel: InkadeDbKernel;
  private readonly largeDocWorker: Pick<LargeDocWorkerService, "tokenizeForFts">;
  private readonly jobQueue: JobQueuePort;
  private readonly logger: ServerLogger | undefined;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly pollIntervalMs: number;
  private readonly mergeIdleDelayMs: number;
  private readonly mergePages: number;
  private readonly enableIdleMerge: boolean;
  private readonly now: () => number;
  private readonly yieldFn: () => Promise<void>;

  private started = false;
  private paused = false;
  private stopped = false;
  private dirty = false;
  private pendingMergeAfterDrain = false;
  private activePump: Promise<void> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private mergeTimer: ReturnType<typeof setTimeout> | null = null;

  private completed = 0;
  private staleRemoved = 0;
  private retried = 0;
  private failed = 0;
  private leaseExpired = 0;
  private mergesExecuted = 0;

  constructor(options: FtsIndexJobRunnerOptions) {
    this.kernel = options.kernel;
    this.largeDocWorker = options.largeDocWorker;
    this.logger = options.logger;
    this.batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.baseBackoffMs = Math.max(1, options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.mergeIdleDelayMs = options.mergeIdleDelayMs ?? DEFAULT_MERGE_IDLE_DELAY_MS;
    this.mergePages = Math.max(1, Math.trunc(options.mergePages ?? DEFAULT_MERGE_PAGES));
    this.enableIdleMerge = options.enableIdleMerge ?? true;
    this.now = options.now ?? (() => Date.now());
    this.yieldFn = options.yieldFn ?? defaultYield;
    this.jobQueue =
      options.jobQueue ??
      createSqliteJobQueuePort({
        kernel: this.kernel,
        leaseOwner: options.leaseOwner ?? `fts-runner:${process.pid}:${randomUUID().slice(0, 8)}`,
        now: this.now,
        ...(options.leaseMs !== undefined ? { leaseMs: options.leaseMs } : {}),
        ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
      });
  }

  getStats(): FtsIndexJobRunnerStats {
    return {
      completed: this.completed,
      staleRemoved: this.staleRemoved,
      retried: this.retried,
      failed: this.failed,
      leaseExpired: this.leaseExpired,
      mergesExecuted: this.mergesExecuted,
    };
  }

  isStopped(): boolean {
    return this.stopped;
  }

  isPaused(): boolean {
    return this.paused;
  }

  private canRun(): boolean {
    return !this.stopped && !this.paused;
  }

  start(): void {
    if (this.stopped || this.started) return;
    this.started = true;
    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        this.triggerPump();
      }, this.pollIntervalMs);
      (this.pollTimer as { readonly unref?: () => void }).unref?.();
    }
    this.notifyJobsEnqueued();
  }

  pause(): void {
    this.paused = true;
    this.clearMergeTimer();
  }

  resume(): void {
    if (this.stopped) return;
    this.paused = false;
    this.notifyJobsEnqueued();
  }

  notifyJobsEnqueued(): void {
    if (this.stopped) return;
    this.clearMergeTimer();
    this.dirty = true;
    if (this.paused) return;
    this.triggerPump();
  }

  async drain(): Promise<void> {
    if (!this.canRun()) {
      if (this.activePump) await this.activePump;
      return;
    }
    this.clearMergeTimer();
    this.dirty = true;
    this.triggerPump();
    while (this.activePump !== null) {
      await this.activePump;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimers();
    if (this.activePump) {
      await this.activePump;
    }
  }

  dispose(): void {
    this.stopped = true;
    this.clearTimers();
  }

  private clearMergeTimer(): void {
    clearTimeout(this.mergeTimer ?? undefined);
    this.mergeTimer = null;
  }

  private clearTimers(): void {
    this.clearMergeTimer();
    clearInterval(this.pollTimer ?? undefined);
    this.pollTimer = null;
  }

  private triggerPump(): void {
    if (!this.canRun() || this.activePump !== null) return;
    this.activePump = this.runPumpLoop()
      // A pump that races `dispose()`/`close()` can observe a closed database; that shutdown race
      // must be swallowed here instead of surfacing as an unhandled rejection.
      .catch((err: unknown) => {
        if (this.stopped) return;
        this.logger?.warn({ err }, "Async FTS5 index job pump failed");
      })
      .finally(() => {
        this.activePump = null;
        if (this.canRun() && this.dirty) {
          this.triggerPump();
        }
      });
  }

  private async runPumpLoop(): Promise<void> {
    let completedInPass = 0;
    let claimsLeft = this.batchSize;
    // One job per claim (`limit: 1`): a batched claim would age the tail's lease while the head
    // is still tokenizing, so a backlog could burn attempts on jobs that never started.
    while (this.canRun() && claimsLeft > 0) {
      this.dirty = false;
      const jobs = await this.jobQueue.claimFtsJobs({
        limit: 1,
        maxAttempts: this.maxAttempts,
      });
      if (jobs.length === 0) break;
      claimsLeft -= 1;

      for (const job of jobs) {
        if (!this.canRun()) {
          await this.releaseClaimedJob(job);
          continue;
        }
        const outcome = await this.processSingleJob(job);
        if (outcome === "completed") completedInPass += 1;
        await this.yieldFn();
      }
    }

    if (completedInPass > 0) {
      this.pendingMergeAfterDrain = true;
    }
    if (this.pendingMergeAfterDrain && this.canRun()) {
      const remaining = await this.kernel.searchRag.countPendingIndexJobs();
      if (remaining === 0) {
        this.scheduleIdleMerge();
      }
    }
  }

  /**
   * Hands a claimed-but-untouched lease back so `pause()`/`stop()` never spends an `attempts` slot
   * on a document this worker never actually tokenized, and `resume()` can re-claim it instantly.
   */
  private async releaseClaimedJob(job: PendingIndexJobRow): Promise<void> {
    const leaseToken = job.leaseToken;
    if (!leaseToken) return;
    const released = await this.jobQueue.releaseUnstartedFtsJobLease({
      entityKey: job.entityKey,
      leaseToken,
      targetVersion: job.targetVersion,
    });
    if (!released) {
      this.recordLeaseExpired(job, "release_unstarted");
    }
  }

  /**
   * Renews the lease every `leaseMs * 0.5` while one job is processed so a slow `tokenizeForFts`
   * (longer than the whole lease) can still commit instead of being discarded as `lease_expired`
   * and silently dead-lettered by the next reclaim pass.
   */
  private startLeaseHeartbeat(lease: FtsJobLease): () => void {
    const intervalMs = Math.max(1, Math.floor(this.jobQueue.leaseMs * 0.5));
    const timer = setInterval(() => {
      void this.jobQueue.heartbeatFtsJob(lease).then(
        (renewed) => {
          if (!renewed) {
            this.logger?.warn(
              { entityKey: lease.entityKey, targetVersion: lease.targetVersion },
              "Async FTS5 index job lease could not be renewed; the claim drifted",
            );
          }
        },
        (error: unknown) => {
          this.logger?.warn(
            { entityKey: lease.entityKey, err: error },
            "Async FTS5 index job lease heartbeat failed",
          );
        },
      );
    }, intervalMs);
    (timer as { readonly unref?: () => void }).unref?.();
    return () => clearInterval(timer);
  }

  private recordLeaseExpired(job: PendingIndexJobRow, outcome: string): void {
    this.leaseExpired += 1;
    this.logger?.warn(
      { entityKey: job.entityKey, targetVersion: job.targetVersion, outcome },
      "Async FTS5 index job lost its lease before reporting a result",
    );
  }

  private async processSingleJob(job: PendingIndexJobRow): Promise<"completed" | "stale" | "failed"> {
    const leaseToken = job.leaseToken;
    if (!leaseToken) return "stale";
    const lease: FtsJobLease = {
      entityKey: job.entityKey,
      leaseToken,
      targetVersion: job.targetVersion,
    };
    const stopHeartbeat = this.startLeaseHeartbeat(lease);
    try {
      const payload = await this.kernel.searchRag.loadPendingIndexJobDocumentPayload(job);
      if (!this.canRun()) {
        await this.releaseClaimedJob(job);
        return "stale";
      }
      if (!payload) {
        // No valid live document for this version: complete() deletes the job under the lease
        // guard (or reports `stale_version`/`lease_expired` with zero writes).
        const removed = await this.jobQueue.completeFtsJob(lease);
        if (removed === "stale_doc_removed") this.staleRemoved += 1;
        else if (removed === "lease_expired") this.recordLeaseExpired(job, removed);
        return "stale";
      }

      const tokens = await this.largeDocWorker.tokenizeForFts(`${payload.title} ${payload.body}`);
      if (!this.canRun()) {
        await this.releaseClaimedJob(job);
        return "stale";
      }

      const result = await this.jobQueue.completeFtsJob({
        ...lease,
        ftsInput: {
          workspaceId: payload.workspaceId,
          entityType: payload.entityType,
          entitySubtype: payload.entitySubtype,
          entityId: payload.entityId,
          scopeRootId: payload.scopeRootId,
          spaceId: payload.spaceId,
          trustTier: payload.trustTier,
          updatedAt: payload.updatedAt,
          title: payload.title,
          body: payload.body,
        },
        precomputedTokens: tokens,
      });

      if (result === "completed") {
        this.completed += 1;
        return "completed";
      }
      if (result === "stale_doc_removed") {
        this.staleRemoved += 1;
      } else if (result === "lease_expired") {
        this.recordLeaseExpired(job, result);
      }
      return "stale";
    } catch (err) {
      if (!this.canRun()) {
        await this.releaseClaimedJob(job);
        return "stale";
      }
      const message = err instanceof Error ? err.message : String(err);
      const backoffMs = Math.min(
        this.maxBackoffMs,
        this.baseBackoffMs * 2 ** Math.max(0, job.attempts - 1),
      );
      const failureOutcome = await this.jobQueue.failFtsJob({
        ...lease,
        errorMessage: message,
        backoffMs,
        maxAttempts: this.maxAttempts,
      });
      if (failureOutcome === "failed") {
        this.failed += 1;
        this.logger?.warn(
          { entityKey: job.entityKey, targetVersion: job.targetVersion, err: message },
          "Async FTS5 index job reached max attempts and transitioned to failed",
        );
      } else if (failureOutcome === "retried") {
        this.retried += 1;
        this.logger?.warn(
          { entityKey: job.entityKey, targetVersion: job.targetVersion, backoffMs, err: message },
          "Async FTS5 index job failed; scheduled retry",
        );
      } else {
        this.recordLeaseExpired(job, failureOutcome);
      }
      return "failed";
    } finally {
      stopHeartbeat();
    }
  }

  private scheduleIdleMerge(): void {
    if (!this.enableIdleMerge || this.mergeTimer !== null) return;
    this.mergeTimer = setTimeout(() => {
      this.mergeTimer = null;
      void this.runIdleMerge().catch((error: unknown) => {
        this.logger?.warn({ err: error }, "Idle FTS5 merge failed");
      });
    }, this.mergeIdleDelayMs);
    (this.mergeTimer as { readonly unref?: () => void }).unref?.();
  }

  async runIdleMerge(): Promise<boolean> {
    if (!this.canRun()) {
      return false;
    }
    const remaining = await this.kernel.searchRag.countPendingIndexJobs();
    if (!this.canRun() || remaining > 0) {
      return false;
    }
    try {
      return await this.kernel.tx.runAtomic(() => {
        if (!this.canRun()) {
          return false;
        }
        this.kernel.sqlite
          .query("INSERT INTO search_fts(search_fts, rank) VALUES('merge', ?)")
          .run(this.mergePages);
        this.pendingMergeAfterDrain = false;
        this.mergesExecuted += 1;
        return true;
      });
    } catch (err) {
      if (this.stopped) {
        return false;
      }
      if (isSqliteBusyError(err)) {
        this.logger?.warn({ err }, "Idle FTS5 merge skipped because SQLite is busy");
        return false;
      }
      throw err;
    }
  }
}
