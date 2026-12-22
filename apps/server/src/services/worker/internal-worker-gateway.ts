import {
  asAttachmentId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  InkadeError,
  ignoreExpectedError,
  type OpenEntityType,
} from "@inkade/core";
import type { InkadeDbKernel, PendingIndexJobRow, WorkerJobRow } from "@inkade/db";
import type { ServerLogger } from "../../logger.ts";
import { redactSensitiveSecrets } from "../../lib/redact-secrets.ts";
import { normalizeAndValidateStorageKey, type BlobObjectStore } from "../blob/object-store.ts";
import {
  API_JOB_COMMITTERS,
  commitFtsTokenizeResult,
  type JobCommitDeps,
} from "./job-committers.ts";
import type { JobActivityNotifier, JobCompletionOutcome } from "./job-notifier.ts";
import { createSqliteJobQueuePort, type JobQueuePort } from "./job-queue-port.ts";
import {
  assertWorkerTaskResultWithinBudget,
  WORKER_TASK_KINDS,
  WORKER_TASK_QUEUES,
  WORKER_TASK_SPECS,
  type WorkerClaimedJob,
  type WorkerDocumentPayload,
  type WorkerJobType,
  type WorkerTaskQueue,
} from "./task-specs.ts";

/**
 * The complete `/internal/worker/*` server-side surface, expressed without Hono.
 *
 * The router owns authentication, HTTP status mapping and body limits; this gateway owns every
 * lease-guarded read/write so a transport-level mistake can never widen what a worker may touch.
 * It never returns a document body without a live lease on that exact `entity_key`, and never
 * returns attachment bytes for a soft-deleted blob.
 */

/** A `fts_tokenize` lease is addressed by its `entity_key`; everything else by `worker_jobs.id`. */
export type WorkerCompleteOutcome =
  | "completed"
  | "stale_doc_removed"
  | "lease_expired"
  | "stale_version";

export type WorkerFailOutcome = "retried" | "failed" | "stale";

export interface InternalWorkerClaimInput {
  readonly workerId: string;
  readonly kinds: readonly WorkerJobType[];
  readonly maxJobs: number;
  readonly leaseMs: number;
  readonly waitMs: number;
}

export interface InternalWorkerBlobInput {
  readonly workspaceId: string;
  readonly blobId: string;
  readonly jobId: string;
  readonly leaseToken: string;
}

export type WorkerBlobPayload =
  | {
      readonly kind: "ok";
      readonly body: ReadableStream<Uint8Array>;
      readonly byteLength: number;
    }
  | { readonly kind: "forbidden" }
  | { readonly kind: "missing" };

export interface InternalWorkerDocumentInput {
  readonly workspaceId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly jobKey: string;
  readonly leaseToken: string;
}

export type WorkerDocumentOutcome =
  | { readonly kind: "ok"; readonly document: WorkerDocumentPayload }
  | { readonly kind: "forbidden" }
  | { readonly kind: "missing" };

export interface InternalWorkerHeartbeatInput {
  readonly queue: WorkerTaskQueue;
  readonly jobId: string;
  readonly leaseToken: string;
  readonly targetVersion: number | null | undefined;
  readonly leaseMs: number | undefined;
}

export interface InternalWorkerCompleteInput {
  readonly queue: WorkerTaskQueue;
  readonly jobType: WorkerJobType;
  readonly jobId: string;
  readonly workspaceId: string;
  readonly blobId: string | undefined;
  readonly leaseToken: string;
  readonly targetVersion: number | null | undefined;
  readonly result: unknown;
}

export interface InternalWorkerFailInput {
  readonly queue: WorkerTaskQueue;
  readonly jobType: WorkerJobType;
  readonly jobId: string;
  readonly leaseToken: string;
  readonly targetVersion: number | null | undefined;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface InternalWorkerGatewayOptions {
  readonly kernel: InkadeDbKernel;
  readonly blobStore: Pick<BlobObjectStore, "openReadStream">;
  readonly notifier: JobActivityNotifier;
  /** Aborts every parked long poll the moment `app.shutdown()` starts. */
  readonly shutdownSignal?: AbortSignal | undefined;
  readonly jobQueue?: JobQueuePort | undefined;
  readonly leaseOwner?: string | undefined;
  readonly leaseMs?: number | undefined;
  readonly logger?: ServerLogger | undefined;
  readonly commitSink?: Pick<JobCommitDeps, "sseHub" | "onDocumentChanged"> | undefined;
  readonly now?: (() => number) | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  /** Redacted from worker-supplied failure text before it is persisted. */
  readonly redactSecrets?: readonly string[] | undefined;
}

const DEFAULT_BASE_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 60_000;
const MAX_ERROR_CHARS = 1_000;
const ALL_WORKER_TASK_KINDS: readonly WorkerJobType[] = WORKER_TASK_KINDS;

/** One notify signal per commit outcome; `stale_version` is not a lease loss announcement. */
const COMPLETE_OUTCOME_EVENTS = {
  completed: "completed",
  stale_doc_removed: "completed",
  lease_expired: "lease_expired",
  stale_version: "stale",
} as const satisfies Record<WorkerCompleteOutcome, JobCompletionOutcome>;

function mergeSignals(primary: AbortSignal | undefined, extra: AbortSignal | undefined): AbortSignal {
  if (primary === undefined) {
    if (extra === undefined) return new AbortController().signal;
    return extra;
  }
  return extra === undefined ? primary : AbortSignal.any([primary, extra]);
}

function validationError(message: string): InkadeError {
  return new InkadeError("VALIDATION_ERROR", message);
}

function isDocumentEntityType(value: string): value is OpenEntityType {
  return value === CORE_ENTITY_TYPES.byKey.Document;
}

export class InternalWorkerGateway {
  private readonly kernel: InkadeDbKernel;
  private readonly blobStore: Pick<BlobObjectStore, "openReadStream">;
  private readonly notifier: JobActivityNotifier;
  private readonly shutdownSignal: AbortSignal | undefined;
  private readonly jobQueue: JobQueuePort;
  private readonly logger: ServerLogger | undefined;
  private readonly commitSink: Pick<JobCommitDeps, "sseHub" | "onDocumentChanged"> | undefined;
  private readonly now: () => number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly redactSecrets: readonly string[] | undefined;

  constructor(options: InternalWorkerGatewayOptions) {
    this.kernel = options.kernel;
    this.blobStore = options.blobStore;
    this.notifier = options.notifier;
    this.shutdownSignal = options.shutdownSignal;
    this.logger = options.logger;
    this.commitSink = options.commitSink;
    this.now = options.now ?? (() => Date.now());
    this.baseBackoffMs = Math.max(1, options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
    this.maxBackoffMs = Math.max(
      this.baseBackoffMs,
      options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS,
    );
    this.redactSecrets = options.redactSecrets;
    this.jobQueue =
      options.jobQueue ??
      createSqliteJobQueuePort({
        kernel: this.kernel,
        leaseOwner: options.leaseOwner ?? `internal-worker:${process.pid}`,
        ...(options.leaseMs !== undefined ? { leaseMs: options.leaseMs } : {}),
        now: this.now,
      });
  }

  /**
   * Claims metadata-only job descriptors. When the first pass is empty and `waitMs > 0` the caller
   * parks on the shared notifier until an enqueue commits (or shutdown aborts), then claims once
   * more. Saturation and abort both answer `[]` immediately so a claim can never pin shutdown.
   */
  async claim(
    input: InternalWorkerClaimInput,
    requestSignal?: AbortSignal,
  ): Promise<readonly WorkerClaimedJob[]> {
    const kinds = input.kinds.length > 0 ? input.kinds : ALL_WORKER_TASK_KINDS;
    const first = await this.claimOnce(input, kinds);
    if (first.length > 0 || input.waitMs <= 0) return first;
    const signal = mergeSignals(this.shutdownSignal, requestSignal);
    if (signal.aborted) return [];
    const wakeup = await this.notifier.waitForJobAvailable(kinds, input.waitMs, signal);
    if (wakeup !== "available") return [];
    return await this.claimOnce(input, kinds);
  }

  private async claimOnce(
    input: InternalWorkerClaimInput,
    kinds: readonly WorkerJobType[],
  ): Promise<readonly WorkerClaimedJob[]> {
    const ftsKinds = kinds.filter(
      (kind) => WORKER_TASK_SPECS[kind].queue === WORKER_TASK_QUEUES.byKey.FtsIndex,
    );
    const workerKinds = kinds.filter(
      (kind) => WORKER_TASK_SPECS[kind].queue === WORKER_TASK_QUEUES.byKey.WorkerJobs,
    );
    const budget = Math.max(1, input.maxJobs);
    const claimed: WorkerClaimedJob[] = [];
    if (ftsKinds.length > 0) {
      const ftsJobs = await this.jobQueue.claimFtsJobs({
        limit: budget,
        maxAttempts: WORKER_TASK_SPECS.fts_tokenize.maxAttempts,
        leaseMs: input.leaseMs,
        leaseOwner: input.workerId,
      });
      for (const job of ftsJobs) {
        const wire = this.toFtsWire(job, input.leaseMs);
        if (wire !== null) claimed.push(wire);
      }
    }
    const remaining = budget - claimed.length;
    if (remaining > 0 && workerKinds.length > 0) {
      const workerJobs = await this.jobQueue.claimWorkerJobs({
        limit: remaining,
        jobTypes: workerKinds,
        leaseMs: input.leaseMs,
        leaseOwner: input.workerId,
      });
      for (const job of workerJobs) {
        const wire = this.toWorkerWire(job, input.leaseMs);
        if (wire !== null) claimed.push(wire);
      }
    }
    return claimed;
  }

  private toFtsWire(job: PendingIndexJobRow, leaseMs: number): WorkerClaimedJob | null {
    if (job.leaseToken === null) return null;
    return {
      queue: WORKER_TASK_QUEUES.byKey.FtsIndex,
      jobId: job.entityKey,
      jobType: "fts_tokenize",
      workspaceId: job.workspaceId,
      entityType: job.entityType,
      entityId: job.entityId,
      blobId: null,
      targetVersion: job.targetVersion,
      leaseToken: job.leaseToken,
      leaseMs,
      attempts: job.attempts,
      maxAttempts: WORKER_TASK_SPECS.fts_tokenize.maxAttempts,
    };
  }

  private toWorkerWire(job: WorkerJobRow, leaseMs: number): WorkerClaimedJob | null {
    if (job.leaseToken === null) return null;
    const jobType = WORKER_TASK_KINDS.find((kind) => kind === job.jobType);
    if (jobType === undefined) {
      // A row produced by a newer producer than this API understands: leave the lease to expire
      // rather than guessing a wire shape that no worker can commit.
      this.logger?.warn(
        { jobId: job.id, jobType: job.jobType },
        "Internal worker claim skipped an unknown job type",
      );
      return null;
    }
    return {
      queue: WORKER_TASK_QUEUES.byKey.WorkerJobs,
      jobId: job.id,
      jobType,
      workspaceId: job.workspaceId,
      entityType: job.entityType,
      entityId: job.entityId,
      blobId: job.blobId,
      targetVersion: job.targetVersion,
      leaseToken: job.leaseToken,
      leaseMs,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
    };
  }

  /**
   * Streams the attachment behind a live `blob_extract_pdf` lease. The INNER JOIN inside
   * `assertValidBlobJobLease` already rejects soft-deleted blobs, and the attachment re-read closes
   * the gap between that check and opening the object stream.
   */
  async openBlobPayload(input: InternalWorkerBlobInput): Promise<WorkerBlobPayload> {
    const workspaceId = asWorkspaceId(input.workspaceId);
    const leaseValid = await this.jobQueue.assertValidBlobJobLease({
      lease: { jobId: input.jobId, leaseToken: input.leaseToken },
      workspaceId,
      blobId: input.blobId,
    });
    if (!leaseValid) return { kind: "forbidden" };
    const attachment = await this.kernel.blob.getAttachmentById(
      workspaceId,
      asAttachmentId(input.blobId),
      { includeDeleted: true },
    );
    if (!attachment || attachment.deletedAt !== null) return { kind: "forbidden" };
    const storageKey = normalizeAndValidateStorageKey(attachment.storageKey, workspaceId);
    const stream = await this.blobStore.openReadStream(storageKey);
    if (stream === null) return { kind: "missing" };
    return { kind: "ok", body: stream.stream, byteLength: stream.totalBytes };
  }

  /**
   * Pending body for one leased `fts_tokenize` job. Trashed / `system_hidden` / deleted documents
   * answer `missing` (HTTP 404) so a worker can never read a body the user just removed.
   */
  async loadDocumentPayload(
    input: InternalWorkerDocumentInput,
  ): Promise<WorkerDocumentOutcome> {
    if (!isDocumentEntityType(input.entityType)) return { kind: "missing" };
    const workspaceId = asWorkspaceId(input.workspaceId);
    const leaseValid = await this.jobQueue.assertValidFtsJobLease({
      entityKey: input.jobKey,
      leaseToken: input.leaseToken,
      workspaceId,
      entityType: input.entityType,
      entityId: input.entityId,
    });
    if (!leaseValid) return { kind: "forbidden" };
    const payload = await this.jobQueue.loadPendingIndexJobDocumentPayloadByKey(input.jobKey);
    if (
      payload === null ||
      payload.workspaceId !== workspaceId ||
      payload.entityId !== input.entityId
    ) {
      return { kind: "missing" };
    }
    return {
      kind: "ok",
      document: {
        workspaceId: payload.workspaceId,
        entityType: "document",
        entityId: payload.entityId,
        title: payload.title,
        body: payload.body,
        version: payload.version,
      },
    };
  }

  /** `true` when the lease was extended; `false` means it expired or was superseded (HTTP 409). */
  heartbeat(input: InternalWorkerHeartbeatInput): Promise<boolean> {
    if (input.queue === WORKER_TASK_QUEUES.byKey.FtsIndex) {
      if (typeof input.targetVersion !== "number") {
        throw validationError("fts_tokenize heartbeats require a numeric targetVersion");
      }
      return this.jobQueue.heartbeatFtsJob(
        { entityKey: input.jobId, leaseToken: input.leaseToken, targetVersion: input.targetVersion },
        input.leaseMs,
      );
    }
    return this.jobQueue.heartbeatWorkerJob(
      { jobId: input.jobId, leaseToken: input.leaseToken, targetVersion: input.targetVersion },
      input.leaseMs,
    );
  }

  /**
   * Commits one validated task result. Receiving-side validation is the security boundary: the
   * result must satisfy its task schema and the wire budget before any row is written.
   */
  async complete(input: InternalWorkerCompleteInput): Promise<WorkerCompleteOutcome> {
    const spec = WORKER_TASK_SPECS[input.jobType];
    if (spec.queue !== input.queue) {
      throw validationError(
        `job type "${input.jobType}" belongs to queue "${spec.queue}", not "${input.queue}"`,
      );
    }
    const outcome = await this.commitResult(input);
    this.notifier.notifyJobFinished(input.jobId, COMPLETE_OUTCOME_EVENTS[outcome]);
    return outcome;
  }

  private commitResult(input: InternalWorkerCompleteInput): Promise<WorkerCompleteOutcome> {
    switch (input.jobType) {
      case "fts_tokenize":
        return this.commitFtsResult(input);
      case "blob_extract_pdf":
        return this.commitPdfResult(input);
      default: {
        const exhaustive: never = input.jobType;
        throw validationError(`Unsupported worker job type "${String(exhaustive)}"`);
      }
    }
  }

  private async commitFtsResult(
    input: InternalWorkerCompleteInput,
  ): Promise<WorkerCompleteOutcome> {
    const parsed = WORKER_TASK_SPECS.fts_tokenize.resultSchema.safeParse(input.result);
    if (!parsed.success) {
      throw validationError(
        `fts_tokenize result failed validation: ${parsed.error.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    assertWorkerTaskResultWithinBudget("fts_tokenize", parsed.data);
    if (typeof input.targetVersion !== "number") {
      throw validationError("fts_tokenize completion requires a numeric targetVersion");
    }
    return await commitFtsTokenizeResult(
      { kernel: this.kernel },
      {
        entityKey: input.jobId,
        leaseToken: input.leaseToken,
        targetVersion: input.targetVersion,
        workspaceId: asWorkspaceId(input.workspaceId),
        tokenizedText: parsed.data.tokenizedText,
        nowIso: new Date(this.now()).toISOString(),
      },
    );
  }

  private async commitPdfResult(
    input: InternalWorkerCompleteInput,
  ): Promise<WorkerCompleteOutcome> {
    const parsed = WORKER_TASK_SPECS.blob_extract_pdf.resultSchema.safeParse(input.result);
    if (!parsed.success) {
      throw validationError(
        `blob_extract_pdf result failed validation: ${parsed.error.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    assertWorkerTaskResultWithinBudget("blob_extract_pdf", parsed.data);
    if (input.blobId === undefined) {
      throw validationError("blob_extract_pdf completion requires blobId");
    }
    const deps: JobCommitDeps = {
      kernel: this.kernel,
      ...(this.commitSink?.sseHub !== undefined ? { sseHub: this.commitSink.sseHub } : {}),
      ...(this.commitSink?.onDocumentChanged !== undefined
        ? { onDocumentChanged: this.commitSink.onDocumentChanged }
        : {}),
    };
    return await API_JOB_COMMITTERS.blob_extract_pdf(deps, {
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      workspaceId: asWorkspaceId(input.workspaceId),
      blobId: asAttachmentId(input.blobId),
      entityId: null,
      targetVersion: input.targetVersion ?? null,
      result: parsed.data,
    });
  }

  /**
   * Records one failed attempt. `attempts` is never touched here: `claim` already spent it, so a
   * retry storm cannot double-count and dead-letter a healthy job early.
   */
  async fail(input: InternalWorkerFailInput): Promise<WorkerFailOutcome> {
    const errorMessage = redactSensitiveSecrets(
      `${input.errorCode}: ${input.errorMessage}`,
      this.redactSecrets,
    ).slice(0, MAX_ERROR_CHARS);
    const outcome =
      input.queue === WORKER_TASK_QUEUES.byKey.FtsIndex
        ? await this.failFtsJob(input, errorMessage)
        : await this.failWorkerJob(input, errorMessage);
    if (outcome !== "stale") {
      this.notifier.notifyJobFinished(
        input.jobId,
        outcome === "failed" ? "failed" : "retried",
      );
    }
    return outcome;
  }

  private async failFtsJob(
    input: InternalWorkerFailInput,
    errorMessage: string,
  ): Promise<WorkerFailOutcome> {
    if (typeof input.targetVersion !== "number") {
      throw validationError("fts_tokenize failures require a numeric targetVersion");
    }
    return await this.jobQueue.failFtsJob({
      entityKey: input.jobId,
      leaseToken: input.leaseToken,
      targetVersion: input.targetVersion,
      errorMessage,
      backoffMs: this.baseBackoffMs,
      maxAttempts: WORKER_TASK_SPECS.fts_tokenize.maxAttempts,
    });
  }

  private async failWorkerJob(
    input: InternalWorkerFailInput,
    errorMessage: string,
  ): Promise<WorkerFailOutcome> {
    let attempts = 1;
    try {
      const job = await this.jobQueue.getWorkerJob(input.jobId);
      if (job !== null) attempts = Math.max(1, job.attempts);
    } catch (err) {
      ignoreExpectedError(err, "optimistic_secondary");
      this.logger?.warn({ jobId: input.jobId, err }, "Worker job attempts lookup failed");
    }
    const backoffMs = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * 2 ** Math.max(0, attempts - 1),
    );
    return await this.jobQueue.failWorkerJob({
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      targetVersion: input.targetVersion,
      errorMessage,
      backoffMs,
    });
  }
}
