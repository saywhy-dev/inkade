import { randomUUID } from "node:crypto";
import {
  asAttachmentId,
  ATTACHMENT_EXTRACTION_STATUSES,
  ignoreExpectedError,
} from "@inkade/core";
import type { InkadeDbKernel, WorkerJobRow } from "@inkade/db";
import { createConcurrencyGate, type ConcurrencyGate } from "../../lib/concurrency-gate.ts";
import type { ServerLogger } from "../../logger.ts";
import { MAX_PDF_BYTES } from "../blob/blob-limits.ts";
import { normalizeAndValidateStorageKey, type BlobObjectStore } from "../blob/object-store.ts";
import {
  API_COMMITTED_JOB_TYPES,
  API_JOB_COMMITTERS,
  isCommittedJobType,
  type CommittedJobType,
  type JobCommitDeps,
  type JobCommitOutcome,
  type WorkerJobCommitInputs,
} from "./job-committers.ts";
import type { JobActivityNotifier, JobCompletionOutcome } from "./job-notifier.ts";
import {
  createSqliteJobQueuePort,
  type JobQueuePort,
  type WorkerJobLease,
} from "./job-queue-port.ts";
import {
  WORKER_EXECUTORS,
  nonRetryableExtractionCode,
  type BlobExtractPdfTaskPayload,
  type WorkerExecutorDeps,
  type WorkerTaskPayloads,
  type WorkerTaskResults,
} from "./task-executors.ts";
import {
  assertWorkerTaskResultWithinBudget,
  WORKER_TASK_SPECS,
  type PdfExtractionTaskResult,
} from "./task-specs.ts";

/**
 * `INKADE_WORKER_MODE=embedded` consumer for `worker_jobs`.
 *
 * It claims one job at a time through the shared `JobQueuePort` (the single UTC clock authority),
 * renews the lease every `leaseMs * 0.5`, runs the pure executor off-thread (`pdfLane` for PDF) and
 * hands the validated result to the API committer inside one short transaction. There is no
 * main-thread PDF fallback: an unavailable worker rejects the task and the job retries with
 * backoff.
 *
 * Claiming is limited to `API_COMMITTED_JOB_TYPES` — this process only takes work it can actually
 * finish, and every execution detail (payload loading, execution, validation, commit input) is
 * looked up per job type in `this.runtimes` instead of being hardcoded for PDF.
 */

export interface LocalJobLoopOptions {
  readonly kernel: InkadeDbKernel;
  readonly notifier: JobActivityNotifier;
  /** Bounded byte loader for `blob_extract_pdf`; production is `BlobObjectStore`. */
  readonly blobStore: Pick<BlobObjectStore, "getBytes">;
  /** `ComputeJobRunner.extractPdf` or a deterministic test seam. */
  readonly pdfExtract: (
    bytes: Uint8Array,
    options?: { readonly signal?: AbortSignal | undefined },
  ) => Promise<PdfExtractionTaskResult>;
  /** Overrides static `WORKER_TASK_SPECS[jobType].concurrency` from `MemoryProfile`. */
  readonly maxConcurrentBackgroundCompute?: number | undefined;
  readonly commitSink?: Pick<JobCommitDeps, "sseHub" | "onDocumentChanged"> | undefined;
  readonly logger?: ServerLogger | undefined;
  readonly jobQueue?: JobQueuePort | undefined;
  readonly leaseOwner?: string | undefined;
  readonly leaseMs?: number | undefined;
  readonly batchSize?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly maxPdfBytes?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly yieldFn?: (() => Promise<void>) | undefined;
}

export interface LocalJobLoopStats {
  readonly completed: number;
  readonly retried: number;
  readonly failed: number;
  readonly leaseExpired: number;
}

/**
 * Payload load outcome. `deleted` (the blob row is gone) and `missing_bytes` (a live row whose
 * object-store bytes are absent) must never be conflated: only the first may finish a job without
 * a result, the second has to retry instead of silently completing with zero pages.
 */
type JobPayloadOutcome<Payload> =
  | { readonly kind: "deleted" }
  | { readonly kind: "missing_bytes" }
  | { readonly kind: "ready"; readonly payload: Payload };

/**
 * Everything the loop needs for one committed job type. Keyed by `CommittedJobType`, so adding a
 * committer without a runtime entry is a compile error rather than a silent PDF-shaped misfire.
 */
interface JobRuntime<JobType extends CommittedJobType> {
  load(job: WorkerJobRow): Promise<JobPayloadOutcome<WorkerTaskPayloads[JobType]>>;
  run(
    payload: WorkerTaskPayloads[JobType],
    deps: WorkerExecutorDeps,
    signal: AbortSignal,
  ): Promise<WorkerTaskResults[JobType]>;
  /** Receiving-side validation of the wire result: spec schema plus the outer envelope budget. */
  validate(rawResult: unknown): WorkerTaskResults[JobType];
  toCommitInput(
    job: WorkerJobRow,
    leaseToken: string,
    result: WorkerTaskResults[JobType],
  ): WorkerJobCommitInputs[JobType];
  /** Deterministic, non-retryable failures expressed as a terminal result; `null` keeps retrying. */
  terminalResult(err: unknown): WorkerTaskResults[JobType] | null;
}

type JobRuntimes = { readonly [JobType in CommittedJobType]: JobRuntime<JobType> };

/** One notify signal per committer outcome; `stale_version` is not a lease loss announcement. */
const COMMIT_OUTCOME_EVENTS = {
  completed: "completed",
  lease_expired: "lease_expired",
  stale_version: "stale",
} as const satisfies Record<JobCommitOutcome, JobCompletionOutcome>;

const DEFAULT_BATCH_SIZE = 8;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_BASE_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 60_000;

function defaultYield(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** `fts_tokenize` lives in `pending_index_jobs`; this loop must never be asked to tokenize. */
function unsupportedTokenizer(): Promise<string> {
  return Promise.reject(new Error("fts_tokenize is not handled by LocalJobLoop"));
}

export class LocalJobLoop {
  private readonly kernel: InkadeDbKernel;
  private readonly notifier: JobActivityNotifier;
  private readonly blobStore: Pick<BlobObjectStore, "getBytes">;
  private readonly pdfExtract: (
    bytes: Uint8Array,
    options?: { readonly signal?: AbortSignal | undefined },
  ) => Promise<PdfExtractionTaskResult>;
  private readonly commitSink: Pick<JobCommitDeps, "sseHub" | "onDocumentChanged"> | undefined;
  private readonly logger: ServerLogger | undefined;
  private readonly jobQueue: JobQueuePort;
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxPdfBytes: number;
  private readonly yieldFn: () => Promise<void>;
  private readonly gates = new Map<CommittedJobType, ConcurrencyGate>();
  private readonly executorDeps: WorkerExecutorDeps;
  private readonly runtimes: JobRuntimes;
  private readonly unsubscribe: () => void;

  private started = false;
  private stopped = false;
  private dirty = false;
  private activePump: Promise<void> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  private completed = 0;
  private retried = 0;
  private failed = 0;
  private leaseExpired = 0;

  constructor(options: LocalJobLoopOptions) {
    this.kernel = options.kernel;
    this.notifier = options.notifier;
    this.blobStore = options.blobStore;
    this.pdfExtract = options.pdfExtract;
    this.commitSink = options.commitSink;
    this.logger = options.logger;
    this.batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.baseBackoffMs = Math.max(1, options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);
    this.maxPdfBytes = options.maxPdfBytes ?? MAX_PDF_BYTES;
    this.yieldFn = options.yieldFn ?? defaultYield;
    this.jobQueue =
      options.jobQueue ??
      createSqliteJobQueuePort({
        kernel: this.kernel,
        leaseOwner: options.leaseOwner ?? `local-worker:${process.pid}:${randomUUID().slice(0, 8)}`,
        ...(options.leaseMs !== undefined ? { leaseMs: options.leaseMs } : {}),
        ...(options.now !== undefined ? { now: options.now } : {}),
      });
    const configuredBackground =
      options.maxConcurrentBackgroundCompute !== undefined &&
      Number.isFinite(options.maxConcurrentBackgroundCompute) &&
      options.maxConcurrentBackgroundCompute >= 1
        ? Math.floor(options.maxConcurrentBackgroundCompute)
        : undefined;
    for (const jobType of API_COMMITTED_JOB_TYPES) {
      const concurrency = configuredBackground ?? WORKER_TASK_SPECS[jobType].concurrency;
      this.gates.set(jobType, createConcurrencyGate(concurrency));
    }
    this.executorDeps = {
      extractPdf: this.pdfExtract,
      tokenizeFts: unsupportedTokenizer,
    };
    this.runtimes = {
      blob_extract_pdf: {
        load: async (job) => await this.loadPdfPayload(job),
        run: async (payload, deps, signal) =>
          await WORKER_EXECUTORS.blob_extract_pdf(payload, deps, signal),
        validate: (rawResult) => this.validatePdfResult(rawResult),
        toCommitInput: (job, leaseToken, result) => {
          if (job.blobId === null) throw new Error("blob_extract_pdf job has no blob_id");
          return {
            jobId: job.id,
            leaseToken,
            workspaceId: job.workspaceId,
            blobId: asAttachmentId(job.blobId),
            entityId: job.entityId,
            targetVersion: job.targetVersion,
            result,
          };
        },
        terminalResult: (err) => {
          const failureErrorCode = nonRetryableExtractionCode(err);
          if (failureErrorCode === null) return null;
          return {
            status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed,
            derivatives: [],
            failureErrorCode,
          };
        },
      },
    };
    // Only wake for kinds this loop can actually commit: an `fts_tokenize` notification (every
    // document change) must not turn into a `worker_jobs` claim that can never succeed.
    this.unsubscribe = this.notifier.onJobAvailable((kinds) => {
      if (kinds.some((kind) => (API_COMMITTED_JOB_TYPES as readonly string[]).includes(kind))) {
        this.notifyJobsEnqueued();
      }
    });
  }

  getStats(): LocalJobLoopStats {
    return {
      completed: this.completed,
      retried: this.retried,
      failed: this.failed,
      leaseExpired: this.leaseExpired,
    };
  }

  isRunning(): boolean {
    return this.started && !this.stopped;
  }

  start(): void {
    if (this.stopped || this.started) return;
    this.started = true;
    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => this.triggerPump(), this.pollIntervalMs);
      (this.pollTimer as { readonly unref?: () => void }).unref?.();
    }
    this.notifyJobsEnqueued();
  }

  notifyJobsEnqueued(): void {
    if (this.stopped) return;
    this.dirty = true;
    this.triggerPump();
  }

  /**
   * Stops claiming new jobs immediately while in-flight work keeps running. Called first during
   * shutdown so a claim taken after a 15 s PDF task has already started can never eat the whole
   * grace window and leave the pump racing `closeOwnedSqliteCleanly()`.
   */
  beginShutdown(): void {
    this.stopped = true;
    this.dirty = false;
    this.clearTimer();
  }

  /** Awaits every in-flight pump; a shutting-down loop claims nothing new. */
  async drain(): Promise<void> {
    while (this.activePump !== null) await this.activePump;
  }

  async stop(): Promise<void> {
    this.beginShutdown();
    try {
      if (this.activePump) await this.activePump;
    } finally {
      // Gates and the notifier subscription must be released even when the last pump rejected
      // (for example because the database was closed underneath it).
      for (const gate of this.gates.values()) gate.dispose();
      this.unsubscribe();
    }
  }

  dispose(): void {
    this.beginShutdown();
    for (const gate of this.gates.values()) gate.dispose();
    this.unsubscribe();
  }

  private clearTimer(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private canRun(): boolean {
    return this.started && !this.stopped;
  }

  private triggerPump(): void {
    if (!this.canRun() || this.activePump !== null) return;
    this.activePump = this.runPumpLoop()
      // A `SQLITE_BUSY`, a closed database or a failed release must never surface as an unhandled
      // rejection (`drain()` has no awaiter for poll- and notifier-triggered pumps).
      .catch((err: unknown) => {
        if (this.stopped) return;
        this.logger?.warn({ err }, "Local worker pump iteration failed");
      })
      .finally(() => {
        this.activePump = null;
        if (this.canRun() && this.dirty) this.triggerPump();
      });
  }

  private async runPumpLoop(): Promise<void> {
    let claimsLeft = this.batchSize;
    while (this.canRun() && claimsLeft > 0) {
      this.dirty = false;
      const jobs = await this.jobQueue.claimWorkerJobs({
        limit: 1,
        // Only types this process can execute *and* commit; claiming anything else would spend
        // (or dead-letter) a remote worker's attempt budget on work we cannot finish.
        jobTypes: API_COMMITTED_JOB_TYPES,
      });
      if (jobs.length === 0) break;
      claimsLeft -= 1;
      for (const job of jobs) {
        if (!this.canRun()) {
          await this.releaseClaimedJob(job);
          continue;
        }
        await this.processJob(job);
        await this.yieldFn();
      }
    }
  }

  /** Hands an untouched lease back so a shutdown never spends one of the job's attempts. */
  private async releaseClaimedJob(job: WorkerJobRow): Promise<void> {
    const leaseToken = job.leaseToken;
    if (!leaseToken) return;
    try {
      const released = await this.jobQueue.releaseUnstartedWorkerJobLease({
        jobId: job.id,
        leaseToken,
        targetVersion: job.targetVersion,
      });
      if (released) return;
      this.leaseExpired += 1;
      this.logger?.warn({ jobId: job.id }, "Local worker job lease drifted before execution");
    } catch (err) {
      // Expected during shutdown: the database may already be closed when the lease is returned.
      ignoreExpectedError(err, "cleanup_best_effort");
      this.logger?.warn({ jobId: job.id, err }, "Local worker job lease release failed");
    }
  }

  private startLeaseHeartbeat(lease: WorkerJobLease, controller: AbortController): () => void {
    const intervalMs = Math.max(1, Math.floor(this.jobQueue.leaseMs * 0.5));
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    timer = setInterval(() => {
      void this.jobQueue.heartbeatWorkerJob(lease).then(
        (renewed) => {
          if (!renewed) {
            stop();
            if (!controller.signal.aborted) {
              controller.abort(new Error(`Local worker job ${lease.jobId} lease could not be renewed`));
            }
            this.logger?.warn({ jobId: lease.jobId }, "Local worker job lease could not be renewed; aborting");
          }
        },
        (error: unknown) => {
          this.logger?.warn({ jobId: lease.jobId, err: error }, "Local worker job heartbeat failed");
        },
      );
    }, intervalMs);
    (timer as { readonly unref?: () => void }).unref?.();
    return stop;
  }

  /**
   * Raw payload for one job. `deleted` means the blob row is gone (nothing to extract); a live row
   * whose object-store bytes are absent is `missing_bytes` and must retry, never `completed`.
   */
  private async loadPdfPayload(
    job: WorkerJobRow,
  ): Promise<JobPayloadOutcome<BlobExtractPdfTaskPayload>> {
    if (job.blobId === null) throw new Error("blob_extract_pdf job has no blob_id");
    const attachment = await this.kernel.blob.getAttachmentById(
      job.workspaceId,
      asAttachmentId(job.blobId),
      { includeDeleted: true },
    );
    if (!attachment || attachment.deletedAt !== null) return { kind: "deleted" };
    const storageKey = normalizeAndValidateStorageKey(attachment.storageKey, job.workspaceId);
    const bytes = await this.blobStore.getBytes(storageKey, this.maxPdfBytes);
    if (bytes === null) return { kind: "missing_bytes" };
    return { kind: "ready", payload: { bytes } };
  }

  private validatePdfResult(rawResult: unknown): PdfExtractionTaskResult {
    const parsed = WORKER_TASK_SPECS.blob_extract_pdf.resultSchema.safeParse(rawResult);
    if (!parsed.success) {
      throw new Error(
        `worker result for blob_extract_pdf failed validation: ${parsed.error.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    assertWorkerTaskResultWithinBudget("blob_extract_pdf", parsed.data);
    return parsed.data;
  }

  private async processJob(job: WorkerJobRow): Promise<void> {
    const leaseToken = job.leaseToken;
    if (!leaseToken) return;
    if (!isCommittedJobType(job.jobType)) {
      // Never a failure transition: this loop simply does not own that type, so it hands the
      // untouched lease back instead of burning attempts (or dead-lettering a remote job).
      this.logger?.warn(
        { jobId: job.id, jobType: job.jobType },
        "Local worker claimed a job type it cannot commit; releasing the lease untouched",
      );
      await this.releaseClaimedJob(job);
      return;
    }
    const jobType = job.jobType;
    const gate = this.gates.get(jobType);
    const run = async (): Promise<void> => {
      // The single narrowing point: every per-type detail lives in `this.runtimes`, but TS still
      // forces a case here (and in `JobRuntimes`) whenever a second committer is registered.
      switch (jobType) {
        case "blob_extract_pdf":
          await this.runJobBody(job, leaseToken, jobType);
          return;
        default: {
          const exhaustive: never = jobType;
          throw new Error(`LocalJobLoop has no runtime for job type "${String(exhaustive)}"`);
        }
      }
    };
    if (gate === undefined) {
      await run();
      return;
    }
    await gate.run(run);
  }

  private async runJobBody<JobType extends CommittedJobType>(
    job: WorkerJobRow,
    leaseToken: string,
    jobType: JobType,
  ): Promise<void> {
    const runtime = this.runtimes[jobType];
    const lease: WorkerJobLease = {
      jobId: job.id,
      leaseToken,
      targetVersion: job.targetVersion,
    };
    const jobAbort = new AbortController();
    const stopHeartbeat = this.startLeaseHeartbeat(lease, jobAbort);
    let started = false;
    try {
      if (!this.canRun()) {
        await this.releaseClaimedJob(job);
        return;
      }
      const loaded = await runtime.load(job);
      if (loaded.kind === "deleted") {
        // The blob row is gone: finish the lease without resurrecting derivative rows for it.
        await this.finishWithoutResult(lease);
        return;
      }
      if (loaded.kind === "missing_bytes") {
        throw new Error(`blob bytes are unavailable for job ${job.id} (live blob row, no bytes)`);
      }
      // Re-check after the (up to 50 MiB) byte load: a shutdown during that I/O must hand the
      // untouched lease back instead of parsing a PDF nobody is waiting for.
      if (!this.canRun()) {
        await this.releaseClaimedJob(job);
        return;
      }
      if (jobAbort.signal.aborted) {
        this.leaseExpired += 1;
        this.notifier.notifyJobFinished(job.id, "lease_expired");
        return;
      }
      started = true;
      // Queue waiting and execution deadline are decoupled: the executor (ComputeJobRunner)
      // enforces its own spawn-to-exit execution timeout while lease heartbeats stay alive.
      const rawResult = await runtime.run(loaded.payload, this.executorDeps, jobAbort.signal);
      if (jobAbort.signal.aborted) {
        this.leaseExpired += 1;
        this.notifier.notifyJobFinished(job.id, "lease_expired");
        return;
      }
      this.notifier.notifyJobFinished(
        job.id,
        await this.commitResult(job, leaseToken, jobType, rawResult),
      );
    } catch (err) {
      if (jobAbort.signal.aborted) {
        this.leaseExpired += 1;
        this.logger?.warn({ jobId: job.id, err }, "Local worker aborted job after losing its lease");
        this.notifier.notifyJobFinished(job.id, "lease_expired");
        return;
      }
      // Nothing ever ran (failed byte load, shutdown before execution): give the attempt back. A
      // real parse failure that merely raced shutdown still spends it, or a poison PDF would get a
      // free retry on every restart.
      if (!started && !this.canRun()) {
        await this.releaseClaimedJob(job);
        return;
      }
      if (started && (await this.commitTerminalFailure(job, leaseToken, jobType, err))) return;
      await this.failJob(job, leaseToken, err);
    } finally {
      stopHeartbeat();
    }
  }

  /**
   * Records a deterministic extraction failure (`EXTRACTION_LIMIT_EXCEEDED`/`..._UNSUPPORTED`) as
   * the job's terminal result: the closed code lands as a `blob_derivatives` row and the lease
   * completes, instead of burning every remaining attempt on the single `pdfLane`. Returns `false`
   * for retryable errors (or when the commit itself could not run) so the caller falls back to
   * `failWorkerJob` backoff.
   */
  private async commitTerminalFailure<JobType extends CommittedJobType>(
    job: WorkerJobRow,
    leaseToken: string,
    jobType: JobType,
    err: unknown,
  ): Promise<boolean> {
    const result = this.runtimes[jobType].terminalResult(err);
    if (result === null) return false;
    try {
      const outcome = await this.commitResult(job, leaseToken, jobType, result, {
        terminalFailure: true,
      });
      this.logger?.warn(
        { jobId: job.id, err, outcome },
        "Local worker job failed with a closed, non-retryable extraction code",
      );
      this.notifier.notifyJobFinished(job.id, outcome);
      return true;
    } catch (commitErr) {
      ignoreExpectedError(commitErr, "cleanup_best_effort");
      this.logger?.warn(
        { jobId: job.id, err: commitErr },
        "Local worker terminal failure commit failed; falling back to a retryable failure",
      );
      return false;
    }
  }

  private async finishWithoutResult(lease: WorkerJobLease): Promise<void> {
    const completed = await this.jobQueue.completeWorkerJob(lease);
    if (completed === "completed") {
      this.completed += 1;
      this.notifier.notifyJobFinished(lease.jobId, "completed");
      return;
    }
    this.leaseExpired += 1;
    this.notifier.notifyJobFinished(
      lease.jobId,
      completed === "stale_version" ? "stale" : "lease_expired",
    );
  }

  private async commitResult<JobType extends CommittedJobType>(
    job: WorkerJobRow,
    leaseToken: string,
    jobType: JobType,
    rawResult: WorkerTaskResults[JobType],
    options: { readonly terminalFailure?: boolean | undefined } = {},
  ): Promise<JobCompletionOutcome> {
    const runtime = this.runtimes[jobType];
    const result = runtime.validate(rawResult);
    const deps: JobCommitDeps = {
      kernel: this.kernel,
      ...(this.commitSink?.sseHub !== undefined ? { sseHub: this.commitSink.sseHub } : {}),
      ...(this.commitSink?.onDocumentChanged !== undefined
        ? { onDocumentChanged: this.commitSink.onDocumentChanged }
        : {}),
    };
    const outcome = await API_JOB_COMMITTERS[jobType](
      deps,
      runtime.toCommitInput(job, leaseToken, result),
    );
    const event = COMMIT_OUTCOME_EVENTS[outcome];
    if (outcome === "completed") {
      // A terminal `failed` extraction still completes its lease: count the extraction, not the
      // lease, so `getStats().failed` reflects the closed-code failures.
      if (options.terminalFailure === true) this.failed += 1;
      else this.completed += 1;
      return event;
    }
    this.leaseExpired += 1;
    this.logger?.warn({ jobId: job.id, outcome }, "Local worker job commit lost its lease");
    return event;
  }

  private async failJob(job: WorkerJobRow, leaseToken: string, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    const backoffMs = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * 2 ** Math.max(0, job.attempts - 1),
    );
    try {
      const outcome = await this.jobQueue.failWorkerJob({
        jobId: job.id,
        leaseToken,
        targetVersion: job.targetVersion,
        errorMessage: message,
        backoffMs,
      });
      if (outcome === "failed") {
        this.failed += 1;
        this.notifier.notifyJobFinished(job.id, "failed");
        this.logger?.warn({ jobId: job.id, err: message }, "Local worker job exhausted its attempts");
        return;
      }
      if (outcome === "retried") {
        this.retried += 1;
        this.notifier.notifyJobFinished(job.id, "retried");
        this.logger?.warn(
          { jobId: job.id, backoffMs, err: message },
          "Local worker job scheduled a retry",
        );
        return;
      }
    } catch (failErr) {
      // Expected during shutdown: the database may already be closed when the lease callback runs.
      ignoreExpectedError(failErr, "cleanup_best_effort");
      this.logger?.warn({ jobId: job.id, err: failErr }, "Local worker job failure transition failed");
    }
    this.leaseExpired += 1;
    this.notifier.notifyJobFinished(job.id, "lease_expired");
  }
}
