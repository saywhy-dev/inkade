import type { InkadeDbKernel, PendingIndexJobRow } from "@inkade/db";
import type { ServerLogger } from "../logger.ts";
import type { LargeDocWorkerService } from "./large-doc-worker.ts";

export interface FtsIndexJobRunnerOptions {
  readonly kernel: InkadeDbKernel;
  readonly largeDocWorker: Pick<LargeDocWorkerService, "tokenizeForFts">;
  readonly logger?: ServerLogger | undefined;
  readonly batchSize?: number | undefined;
  readonly maxAttempts?: number | undefined;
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
  readonly mergesExecuted: number;
}

const DEFAULT_BATCH_SIZE = 8;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_MERGE_IDLE_DELAY_MS = 2_000;
const DEFAULT_MERGE_PAGES = 16;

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
 * FTS5 `merge(16)` once writes settle.
 */
export class FtsIndexJobRunner {
  private readonly kernel: InkadeDbKernel;
  private readonly largeDocWorker: Pick<LargeDocWorkerService, "tokenizeForFts">;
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
  }

  getStats(): FtsIndexJobRunnerStats {
    return {
      completed: this.completed,
      staleRemoved: this.staleRemoved,
      retried: this.retried,
      failed: this.failed,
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
    this.activePump = this.runPumpLoop().finally(() => {
      this.activePump = null;
      if (this.canRun() && this.dirty) {
        this.triggerPump();
      }
    });
  }

  private async runPumpLoop(): Promise<void> {
    let completedInPass = 0;
    while (this.canRun()) {
      this.dirty = false;
      const nowIso = new Date(this.now()).toISOString();
      const jobs = await this.kernel.searchRag.listDuePendingIndexJobs(nowIso, this.batchSize);
      if (jobs.length === 0) break;

      for (const job of jobs) {
        if (!this.canRun()) return;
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

  private async processSingleJob(job: PendingIndexJobRow): Promise<"completed" | "stale" | "failed"> {
    try {
      const payload = await this.kernel.searchRag.loadPendingIndexJobDocumentPayload(job);
      if (!this.canRun()) return "stale";
      if (!payload) {
        const deleted = await this.kernel.searchRag.deleteStalePendingIndexJob(
          job.entityKey,
          job.targetVersion,
        );
        if (deleted) this.staleRemoved += 1;
        return "stale";
      }

      const tokens = await this.largeDocWorker.tokenizeForFts(`${payload.title} ${payload.body}`);
      if (!this.canRun()) return "stale";

      const result = await this.kernel.searchRag.completePendingIndexJobIfVersionMatches({
        entityKey: payload.entityKey,
        targetVersion: payload.version,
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
      if (result === "stale_removed") {
        this.staleRemoved += 1;
      }
      return "stale";
    } catch (err) {
      if (this.stopped) return "stale";
      const message = err instanceof Error ? err.message : String(err);
      const backoffMs = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** job.attempts);
      const nextRetryAt = new Date(this.now() + backoffMs).toISOString();
      const failureOutcome = await this.kernel.searchRag.markPendingIndexJobAttemptFailed(
        job.entityKey,
        job.targetVersion,
        message,
        nextRetryAt,
        this.maxAttempts,
      );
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
      }
      return "failed";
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
