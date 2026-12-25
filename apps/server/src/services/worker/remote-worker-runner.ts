import {
  ATTACHMENT_EXTRACTION_STATUSES,
  BLOB_EXTRACTION_ERROR_CODES,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { createConcurrencyGate, type ConcurrencyGate } from "../../lib/concurrency-gate.ts";
import type { MemoryProfile } from "../../lib/memory-profile.ts";
import { redactErrorForLogging } from "../../lib/redact-secrets.ts";
import type { ServerLogger } from "../../logger.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import { RemoteWorkerHttpError, type RemoteWorkerClient } from "./remote-worker-client.ts";
import {
  WORKER_EXECUTORS,
  nonRetryableExtractionCode,
  type BlobExtractPdfTaskPayload,
  type FtsTokenizeTaskPayload,
  type WorkerExecutorDeps,
  type WorkerTaskResults,
} from "./task-executors.ts";
import {
  WORKER_TASK_KINDS,
  type WorkerClaimedJob,
  type WorkerJobType,
} from "./task-kinds-pure.ts";
import { WORKER_TASK_SPECS } from "./task-specs.ts";

/**
 * Generic stateless executor for `INKADE_WORKER_MODE=remote`.
 *
 * It owns no SQLite handle, opens no listening port, publishes no SSE and holds no AI/S3 write
 * keys: claiming, body reads, heartbeats and commits all go through `RemoteWorkerClient`. The
 * dispatch table is keyed by `WorkerJobType`, and per-kind concurrency is the spec's own
 * `concurrency` (2 for `fts_tokenize`, 1 for `blob_extract_pdf`), so adding a task type never
 * touches this loop.
 *
 * Time discipline (P2-4): the API is the only clock authority for `lease_until`. This runner
 * renews strictly on the relative monotonic cadence `leaseMs * 0.5` and never compares its local
 * `Date.now()` with a server timestamp.
 *
 * Abort discipline: every in-flight job owns an `AbortController`. A heartbeat the API answers
 * with `403`/`409` aborts that job (the lease is gone, so `/complete` is pointless), and `stop()`
 * aborts every in-flight body read. Neither path reports `/fail`, because abandoning work during
 * a rollout must never spend one of the job's attempts.
 */

/** Minimal client surface the runner drives; `RemoteWorkerClient` satisfies it structurally. */
export type RemoteWorkerClientPort = Pick<
  RemoteWorkerClient,
  "claim" | "heartbeat" | "complete" | "fail" | "fetchBlob" | "fetchDocument"
>;

export interface RemoteWorkerRunnerOptions {
  readonly client: RemoteWorkerClientPort;
  readonly deps?: Partial<WorkerExecutorDeps> | undefined;
  /** Kinds this replica accepts; defaults to every registered task kind. */
  readonly kinds?: readonly WorkerJobType[] | undefined;
  readonly leaseMs?: number | undefined;
  readonly claimWaitMs?: number | undefined;
  readonly maxJobs?: number | undefined;
  /** Overrides background compute concurrency (e.g. `blob_extract_pdf`) from `MemoryProfile`. */
  readonly maxConcurrentBackgroundCompute?: number | undefined;
  /** Optional RSS high-water mark (MiB) triggering graceful `beginDrain()`; defaults to `INKADE_WORKER_MAX_RSS_MB`. Pass `null` to disable. */
  readonly maxRssMb?: number | null | undefined;
  /** Test seam for observing process RSS bytes without allocating real memory. */
  readonly getRssBytes?: (() => number) | undefined;
  /** Invoked once when `beginDrain()` / RSS drain finishes in-flight tasks without `stop()`. */
  readonly onDrained?: ((stats: RemoteWorkerRunnerStats) => void) | undefined;
  readonly logger?: ServerLogger | undefined;
  /**
   * Exponential backoff ladder for claim transport errors and empty passes that returned early
   * (saturated long-poll pool, zero wait, or a wake-up that found no job).
   */
  readonly backoffMs?: readonly number[] | undefined;
  readonly random?: (() => number) | undefined;
}

export interface RemoteWorkerRunnerStats {
  readonly claimed: number;
  readonly completed: number;
  readonly failed: number;
  readonly retried: number;
  /** Leases the API no longer recognized (reclaimed, completed elsewhere, or expired). */
  readonly leaseLost: number;
  readonly claimErrors: number;
}

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_CLAIM_WAIT_MS = 15_000;
const DEFAULT_BACKOFF_MS = [500, 1_000, 2_000, 5_000] as const;
const BACKOFF_JITTER_MIN = 0.8;
const BACKOFF_JITTER_SPREAD = 0.4;
/** An empty claim that returned faster than this (capped) did not wait server-side. */
const EARLY_CLAIM_RETURN_MS = 500;

/** `403`/`409` from the API: this job is not ours (any more) — never `/fail` it. */
function isLeaseLost(err: unknown): boolean {
  return err instanceof RemoteWorkerHttpError && err.isLeaseLost;
}

function closedPdfFailureResult(errorCode: string): WorkerTaskResults["blob_extract_pdf"] {
  const known = BLOB_EXTRACTION_ERROR_CODES.values.find((code) => code === errorCode);
  return {
    status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed,
    derivatives: [],
    failureErrorCode: known ?? BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionFailed,
  };
}

function jobKindsFor(kinds: readonly WorkerJobType[] | undefined): readonly WorkerJobType[] {
  return kinds !== undefined && kinds.length > 0 ? kinds : WORKER_TASK_KINDS;
}

const MIN_WORKER_MAX_RSS_MB = 128;
const MAX_WORKER_MAX_RSS_MB = 65_536;
const WORKER_MAX_RSS_MB_BY_PROFILE: Readonly<Record<MemoryProfile, number>> = {
  micro: 512,
  standard: 768,
  large: 1536,
};

function workerMaxRssError(raw: unknown): Error {
  return new Error(
    `INKADE_WORKER_MAX_RSS_MB must be 0 or an integer between ${MIN_WORKER_MAX_RSS_MB} and ${MAX_WORKER_MAX_RSS_MB}, got "${String(raw)}"`,
  );
}

/**
 * Shared strict validator for `INKADE_WORKER_MAX_RSS_MB` and `RemoteWorkerRunnerOptions.maxRssMb`.
 * `0` / `"0"` / `null` disable RSS recycling (`null`); all other values must be decimal integers
 * in `128..65536` or validation fails closed by throwing.
 */
export function parseWorkerMaxRssMb(
  raw: string | number | null | undefined,
  defaultProfile?: MemoryProfile,
): number | null {
  if (raw === null) return null;
  if (typeof raw === "number") {
    if (raw === 0) return null;
    if (!Number.isInteger(raw) || raw < MIN_WORKER_MAX_RSS_MB || raw > MAX_WORKER_MAX_RSS_MB) {
      throw workerMaxRssError(raw);
    }
    return raw;
  }
  const trimmed = raw?.trim();
  if (!trimmed) {
    return defaultProfile !== undefined ? WORKER_MAX_RSS_MB_BY_PROFILE[defaultProfile] : null;
  }
  if (trimmed === "0") return null;
  if (!/^\d+$/.test(trimmed)) {
    throw workerMaxRssError(trimmed);
  }
  const parsed = Number(trimmed);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_WORKER_MAX_RSS_MB ||
    parsed > MAX_WORKER_MAX_RSS_MB
  ) {
    throw workerMaxRssError(trimmed);
  }
  return parsed;
}

function resolveMaxRssMb(explicit: number | null | undefined): number | null {
  if (explicit === null) return null;
  if (explicit !== undefined) return parseWorkerMaxRssMb(explicit);
  return parseWorkerMaxRssMb(process.env.INKADE_WORKER_MAX_RSS_MB);
}

function normalizeBackgroundConcurrency(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value) || value < 1) return null;
  return Math.floor(value);
}

export class RemoteWorkerRunner {
  private readonly client: RemoteWorkerClientPort;
  private readonly deps: WorkerExecutorDeps;
  private readonly kinds: readonly WorkerJobType[];
  private readonly leaseMs: number;
  private readonly claimWaitMs: number;
  private readonly maxJobs: number;
  private readonly maxRssBytes: number | null;
  private readonly getRssBytes: () => number;
  private readonly onDrained: ((stats: RemoteWorkerRunnerStats) => void) | undefined;
  private readonly logger: ServerLogger | undefined;
  private readonly backoffLadder: readonly number[];
  private readonly random: () => number;
  private readonly gates = new Map<WorkerJobType, ConcurrencyGate>();
  private claimAbort = new AbortController();
  private readonly inFlight = new Set<AbortController>();
  private readonly sleepers = new Set<() => void>();

  private stopped = true;
  private draining = false;
  private loopPromise: Promise<void> | null = null;
  private backoffStep = 0;
  private claimed = 0;
  private completed = 0;
  private failed = 0;
  private retried = 0;
  private leaseLost = 0;
  private claimErrors = 0;

  constructor(options: RemoteWorkerRunnerOptions) {
    this.client = options.client;
    this.kinds = jobKindsFor(options.kinds);
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.claimWaitMs = options.claimWaitMs ?? DEFAULT_CLAIM_WAIT_MS;
    const backgroundOverride = normalizeBackgroundConcurrency(options.maxConcurrentBackgroundCompute);
    const maxRssMb = resolveMaxRssMb(options.maxRssMb);
    this.maxRssBytes = maxRssMb !== null ? maxRssMb * 1024 * 1024 : null;
    this.getRssBytes = options.getRssBytes ?? (() => process.memoryUsage.rss());
    this.onDrained = options.onDrained;
    const concurrencyForKind = (kind: WorkerJobType): number => {
      if (kind === "blob_extract_pdf" && backgroundOverride !== null) return backgroundOverride;
      return WORKER_TASK_SPECS[kind].concurrency;
    };
    this.maxJobs =
      options.maxJobs ??
      this.kinds.reduce((total, kind) => total + concurrencyForKind(kind), 0);
    this.logger = options.logger;
    this.backoffLadder =
      options.backoffMs !== undefined && options.backoffMs.length > 0
        ? [...options.backoffMs]
        : DEFAULT_BACKOFF_MS;
    this.random = options.random ?? Math.random;
    this.deps = {
      extractPdf:
        options.deps?.extractPdf ??
        (() => Promise.reject(new Error("blob_extract_pdf requires an extractPdf dependency"))),
      tokenizeFts:
        options.deps?.tokenizeFts ??
        (() => Promise.reject(new Error("fts_tokenize requires a tokenizeFts dependency"))),
    };
    for (const kind of this.kinds) {
      this.gates.set(kind, createConcurrencyGate(concurrencyForKind(kind)));
    }
  }

  getStats(): RemoteWorkerRunnerStats {
    return {
      claimed: this.claimed,
      completed: this.completed,
      failed: this.failed,
      retried: this.retried,
      leaseLost: this.leaseLost,
      claimErrors: this.claimErrors,
    };
  }

  isDraining(): boolean {
    return this.draining;
  }

  start(): void {
    if (this.loopPromise !== null) return;
    // A restart after `stop()` must not inherit the aborted controller from the previous run.
    this.claimAbort = new AbortController();
    this.draining = false;
    this.stopped = false;
    this.loopPromise = this.runLoop().finally(() => {
      const drainedWithoutStop = !this.stopped && this.draining;
      this.loopPromise = null;
      if (drainedWithoutStop) {
        this.onDrained?.(this.getStats());
      }
    });
  }

  /** Waits for the current run loop to exit (from `stop()`, `beginDrain()`, or RSS drain). */
  async waitForCompletion(): Promise<void> {
    await this.loopPromise;
  }

  /**
   * Stops claiming new jobs immediately while allowing every in-flight job to complete and report
   * its outcome before the loop exits. Idempotent; never aborts active tasks.
   */
  beginDrain(): void {
    if (this.draining) return;
    this.draining = true;
    this.claimAbort.abort();
    for (const wake of [...this.sleepers]) wake();
  }

  /** Waits for a draining runner to finish every in-flight job without aborting them. */
  async waitForDrain(): Promise<void> {
    this.beginDrain();
    await this.loopPromise;
  }

  /**
   * Stops claiming immediately (aborting any parked `/claim`), aborts every in-flight body read,
   * waits for in-flight jobs and releases the concurrency gates. Idempotent.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.draining = true;
    this.claimAbort.abort();
    for (const controller of [...this.inFlight]) controller.abort();
    for (const wake of [...this.sleepers]) wake();
    const loop = this.loopPromise;
    try {
      await loop;
    } finally {
      for (const gate of this.gates.values()) gate.dispose();
    }
  }

  private checkRssWaterline(): boolean {
    if (this.maxRssBytes === null || this.draining || this.stopped) return false;
    const rssBytes = this.getRssBytes();
    if (rssBytes < this.maxRssBytes) return false;
    this.logger?.warn(
      {
        rssMb: Math.round(rssBytes / (1024 * 1024)),
        maxRssMb: Math.round(this.maxRssBytes / (1024 * 1024)),
      },
      "Remote worker reached RSS high-water mark; beginning graceful drain",
    );
    this.beginDrain();
    return true;
  }

  private async runLoop(): Promise<void> {
    while (!this.stopped && !this.draining) {
      if (this.checkRssWaterline()) break;
      let claimed = 0;
      const claimStartedAt = performance.now();
      try {
        claimed = await this.pollOnce();
      } catch (err) {
        if (this.stopped || this.draining) return;
        this.claimErrors += 1;
        this.logger?.warn(
          { error: redactErrorForLogging(err) },
          "Remote worker claim failed; backing off",
        );
        await this.sleepBackoff();
        continue;
      }
      if (this.stopped || this.draining) break;
      if (claimed > 0) {
        this.backoffStep = 0;
        continue;
      }
      // A long poll usually waits server-side, in which case retrying immediately is correct.
      // An early `200 []` (saturated waiter pool, a wake-up that lost the race, zero wait) is the
      // opposite: looping on it would spin the API's claim SQL as fast as the socket allows.
      const waitedMs = performance.now() - claimStartedAt;
      const earlyReturnMs = Math.min(this.claimWaitMs / 2, EARLY_CLAIM_RETURN_MS);
      if (this.claimWaitMs === 0 || waitedMs < earlyReturnMs) await this.sleepBackoff();
      else this.backoffStep = 0;
    }
  }

  private async pollOnce(): Promise<number> {
    const jobs = await this.client.claim(
      {
        kinds: this.kinds,
        maxJobs: this.maxJobs,
        leaseMs: this.leaseMs,
        waitMs: this.claimWaitMs,
      },
      this.claimAbort.signal,
    );
    if (jobs.length === 0) return 0;
    this.claimed += jobs.length;
    await Promise.all(jobs.map((job) => this.execute(job)));
    return jobs.length;
  }

  private async execute(job: WorkerClaimedJob): Promise<void> {
    const gate = this.gates.get(job.jobType);
    if (gate === undefined) {
      this.failed += 1;
      this.logger?.warn(
        { jobId: job.jobId, jobType: job.jobType },
        "Remote worker claimed a kind it is not configured to run",
      );
      return;
    }
    const controller = new AbortController();
    this.inFlight.add(controller);
    try {
      await gate.run(async () => {
        await this.runJob(job, controller);
      });
    } catch (err) {
      // A body that escapes its own error handling must not kill the whole poll batch.
      this.failed += 1;
      this.logger?.warn(
        { jobId: job.jobId, jobType: job.jobType, error: redactErrorForLogging(err) },
        "Remote worker job crashed outside its error handling",
      );
    } finally {
      this.inFlight.delete(controller);
      this.checkRssWaterline();
    }
  }

  private async runJob(job: WorkerClaimedJob, controller: AbortController): Promise<void> {
    if (this.stopped) {
      // Claimed, then parked behind a gate long enough for `stop()` to land: never start work
      // nobody can commit, and never spend an attempt on `/fail` for it either.
      this.logger?.info(
        { jobId: job.jobId, jobType: job.jobType },
        "Remote worker stopped before starting a claimed job; the lease is left to expire",
      );
      return;
    }
    const stopHeartbeat = this.startHeartbeat(job, controller);
    try {
      switch (job.jobType) {
        case "fts_tokenize":
          await this.runFtsTokenizeJob(job, controller.signal);
          return;
        case "blob_extract_pdf":
          await this.runPdfExtractionJob(job, controller.signal);
          return;
        default: {
          const exhaustive: never = job.jobType;
          throw new Error(`Remote worker has no executor for "${String(exhaustive)}"`);
        }
      }
    } finally {
      stopHeartbeat();
    }
  }

  private async runFtsTokenizeJob(
    job: WorkerClaimedJob,
    signal: AbortSignal,
  ): Promise<void> {
    if (job.entityId === null) {
      // A `fts_tokenize` job always carries its document id; without it there is no body to read.
      this.failed += 1;
      this.logger?.warn({ jobId: job.jobId }, "fts_tokenize job has no entityId");
      return;
    }
    let payload: FtsTokenizeTaskPayload;
    try {
      const document = await this.client.fetchDocument(
        {
          workspaceId: job.workspaceId,
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          entityId: job.entityId,
          jobKey: job.jobId,
          leaseToken: job.leaseToken,
        },
        signal,
      );
      payload = { text: `${document.title} ${document.body}` };
    } catch (err) {
      if (err instanceof RemoteWorkerHttpError && err.status === 404) {
        // The document was trashed/hidden/deleted after the claim: finish the lease with an empty
        // token set. The API committer re-reads the live body (finds nothing) and drops the row.
        await this.completeJob(job, { tokenizedText: "" });
        return;
      }
      await this.handlePayloadError(job, err, signal);
      return;
    }
    await this.executeAndReport(
      job,
      async () => await WORKER_EXECUTORS.fts_tokenize(payload, this.deps),
      signal,
    );
  }

  private async runPdfExtractionJob(
    job: WorkerClaimedJob,
    signal: AbortSignal,
  ): Promise<void> {
    if (job.blobId === null) {
      this.failed += 1;
      this.logger?.warn({ jobId: job.jobId }, "blob_extract_pdf job has no blobId");
      return;
    }
    let payload: BlobExtractPdfTaskPayload;
    try {
      const bytes = await this.client.fetchBlob(
        {
          workspaceId: job.workspaceId,
          blobId: job.blobId,
          jobId: job.jobId,
          leaseToken: job.leaseToken,
        },
        signal,
      );
      payload = { bytes };
    } catch (err) {
      if (err instanceof RemoteWorkerHttpError && err.status === 404) {
        // A live attachment row whose object bytes are momentarily absent is *retryable*, exactly
        // as `embedded` treats it (`missing_bytes`). Reporting `/fail` lets the API apply its
        // backoff instead of permanently marking a recoverable extraction as `failed`.
        this.logger?.warn(
          { jobId: job.jobId },
          "Remote worker found no bytes for a live attachment; reporting a retryable failure",
        );
        await this.failJob(job, err);
        return;
      }
      await this.handlePayloadError(job, err, signal);
      return;
    }
    await this.executeAndReport(
      job,
      async () => await WORKER_EXECUTORS.blob_extract_pdf(payload, this.deps, signal),
      signal,
    );
  }

  /**
   * Runs one executor under its per-kind deadline. A closed extraction code becomes a terminal
   * `failed` result (committed, not retried); anything transient reports `/fail` so the API can
   * apply its own backoff and attempt budget. An aborted job never reports anything: either the
   * lease is already gone (heartbeat `403`/`409`) or this process is shutting down.
   */
  private async executeAndReport(
    job: WorkerClaimedJob,
    run: () => Promise<unknown>,
    signal: AbortSignal,
  ): Promise<void> {
    let rawResult: unknown;
    try {
      rawResult = await this.withTaskDeadline(
        run(),
        WORKER_TASK_SPECS[job.jobType].timeoutMs,
        job,
        signal,
      );
    } catch (err) {
      if (this.stopped) {
        this.logger?.info(
          { jobId: job.jobId, jobType: job.jobType },
          "Remote worker stopped mid-task; the lease is left to expire",
        );
        return;
      }
      if (signal.aborted) {
        this.recordAbandonedLease(job, err);
        return;
      }
      const failureCode =
        job.jobType === "blob_extract_pdf" ? nonRetryableExtractionCode(err) : null;
      if (failureCode !== null) {
        this.logger?.warn(
          { jobId: job.jobId, jobType: job.jobType, failureCode },
          "Remote worker job failed with a closed, non-retryable extraction code",
        );
        await this.completeJob(job, closedPdfFailureResult(failureCode));
        return;
      }
      await this.failJob(job, err);
      return;
    }
    const parsed = WORKER_TASK_SPECS[job.jobType].resultSchema.safeParse(rawResult);
    if (!parsed.success) {
      await this.failJob(
        job,
        new Error(
          `executor produced an invalid result: ${parsed.error.issues
            .map((issue) => issue.message)
            .join("; ")}`,
        ),
      );
      return;
    }
    if (signal.aborted) {
      // The heartbeat rejected the lease while the executor was finishing: the result is real but
      // no longer committable, and a stale `/complete` would only burn a round trip.
      this.recordAbandonedLease(
        job,
        signal.reason instanceof Error ? signal.reason : new Error("worker job aborted"),
      );
      return;
    }
    await this.completeJob(job, parsed.data);
  }

  private async handlePayloadError(
    job: WorkerClaimedJob,
    err: unknown,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.stopped) {
      // A graceful `stop()` abort is not a job failure: reporting `/fail` here would spend one of
      // the job's attempts for a pod that is merely being replaced.
      this.logger?.info(
        { jobId: job.jobId, jobType: job.jobType },
        "Remote worker stopped while reading a job payload; the lease is left to expire",
      );
      return;
    }
    if (signal.aborted || isLeaseLost(err)) {
      this.recordAbandonedLease(job, err);
      return;
    }
    await this.failJob(job, err);
  }

  private recordAbandonedLease(job: WorkerClaimedJob, err: unknown): void {
    this.leaseLost += 1;
    this.logger?.warn(
      { jobId: job.jobId, jobType: job.jobType, error: redactErrorForLogging(err) },
      "Remote worker abandoned a job whose lease the API rejected; nothing was reported",
    );
  }

  private async completeJob(job: WorkerClaimedJob, result: unknown): Promise<void> {
    try {
      await this.client.complete({
        queue: job.queue,
        jobType: job.jobType,
        jobId: job.jobId,
        workspaceId: job.workspaceId,
        blobId: job.blobId,
        leaseToken: job.leaseToken,
        targetVersion: job.targetVersion,
        result,
      });
      this.completed += 1;
    } catch (err) {
      // The API may have committed before the connection dropped: retrying `/fail` here would burn
      // an attempt on work that already succeeded, so a complete failure is logged, never escalated.
      if (isLeaseLost(err)) this.leaseLost += 1;
      else this.failed += 1;
      this.logger?.warn(
        { jobId: job.jobId, jobType: job.jobType, error: redactErrorForLogging(err) },
        "Remote worker could not report a completed job",
      );
    }
  }

  private async failJob(job: WorkerClaimedJob, err: unknown): Promise<void> {
    const errorCode = err instanceof BlobProcessorError ? err.code : "WORKER_TASK_FAILED";
    const errorMessage = err instanceof Error ? err.message : String(err);
    try {
      const outcome = await this.client.fail({
        queue: job.queue,
        jobType: job.jobType,
        jobId: job.jobId,
        leaseToken: job.leaseToken,
        targetVersion: job.targetVersion,
        errorCode,
        errorMessage,
      });
      if (outcome.outcome === "retried") this.retried += 1;
      else this.failed += 1;
    } catch (failErr) {
      if (isLeaseLost(failErr)) this.leaseLost += 1;
      else this.failed += 1;
      this.logger?.warn(
        { jobId: job.jobId, jobType: job.jobType, error: redactErrorForLogging(failErr) },
        "Remote worker could not report a failed job",
      );
    }
  }

  /**
   * Renews strictly on the relative cadence `leaseMs * 0.5`; no server clock is ever compared.
   * A `403`/`409` answer means the API no longer owns this lease, so the in-flight job is aborted
   * and `/complete` is skipped instead of finishing work nobody can commit.
   */
  private startHeartbeat(job: WorkerClaimedJob, controller: AbortController): () => void {
    const intervalMs = Math.max(1, Math.floor(this.leaseMs * 0.5));
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    timer = setInterval(() => {
      void this.client.heartbeat({
        queue: job.queue,
        jobId: job.jobId,
        leaseToken: job.leaseToken,
        targetVersion: job.targetVersion,
        leaseMs: this.leaseMs,
      }).then(
        () => undefined,
        (err: unknown) => {
          if (this.stopped) return;
          if (isLeaseLost(err)) {
            stop();
            if (!controller.signal.aborted) controller.abort(err);
            this.logger?.warn(
              { jobId: job.jobId, jobType: job.jobType, error: redactErrorForLogging(err) },
              "Remote worker lease was rejected; abandoning the in-flight job",
            );
            return;
          }
          this.logger?.warn(
            { jobId: job.jobId, jobType: job.jobType, error: redactErrorForLogging(err) },
            "Remote worker lease heartbeat failed",
          );
        },
      );
    }, intervalMs);
    (timer as { readonly unref?: () => void }).unref?.();
    return stop;
  }

  private async withTaskDeadline<T>(
    work: Promise<T>,
    timeoutMs: number,
    job: WorkerClaimedJob,
    signal: AbortSignal,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          onAbort = () => {
            reject(signal.reason instanceof Error ? signal.reason : new Error("job aborted"));
          };
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`worker job ${job.jobId} exceeded its ${timeoutMs}ms budget`));
          }, timeoutMs);
          (timer as { readonly unref?: () => void }).unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    }
  }

  private async sleepBackoff(): Promise<void> {
    const index = Math.min(this.backoffStep, this.backoffLadder.length - 1);
    const base = this.backoffLadder[index] ?? 5_000;
    this.backoffStep = Math.min(this.backoffStep + 1, this.backoffLadder.length - 1);
    const jitter = BACKOFF_JITTER_MIN + this.random() * BACKOFF_JITTER_SPREAD;
    await this.sleep(Math.round(base * jitter));
  }

  private sleep(ms: number): Promise<void> {
    if (this.stopped || this.draining) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const wake = (): void => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        this.sleepers.delete(wake);
        resolve();
      };
      timer = setTimeout(wake, ms);
      // Keep the standalone `inkade-worker` process alive while it backs off: unlike the API there
      // is no listening server or other ref'd handle, so an unref'd timer would let Bun exit.
      this.sleepers.add(wake);
    });
  }
}

export function createRemoteWorkerRunner(
  options: RemoteWorkerRunnerOptions,
): RemoteWorkerRunner {
  return new RemoteWorkerRunner(options);
}
