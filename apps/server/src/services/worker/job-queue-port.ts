import type { WorkspaceId } from "@inkade/core";
import type {
  CompletePendingIndexJobLeaseInput,
  CompletePendingIndexJobOutcome,
  CompleteWorkerJobOutcome,
  FailWorkerJobOutcome,
  InkadeDbKernel,
  MarkPendingIndexJobFailedOutcome,
  PendingIndexJobRow,
  WorkerJobRow,
} from "@inkade/db";

/**
 * One durable queue contract over the two honest physical tables:
 *
 * - `pending_index_jobs` owns FTS tokenization (`fts_*` methods),
 * - `worker_jobs` owns every other background job (`worker_*` methods).
 *
 * The port is also the single clock authority: every `lease_until`/`next_retry_at` is derived from
 * the API server's UTC ISO-8601 millisecond clock here, never from a worker's local `Date.now()`.
 * `embedded` (in-process) and future `remote` workers consume the exact same state machine, so
 * `attempts` is incremented once per claim and never double-counted by a failure path.
 */
export interface FtsJobLease {
  readonly entityKey: string;
  readonly leaseToken: string;
  readonly targetVersion: number;
}

export type WorkerJobLease = {
  readonly jobId: string;
  readonly leaseToken: string;
  readonly targetVersion?: number | null | undefined;
};

export interface ClaimFtsJobsOptions {
  readonly limit?: number | undefined;
  readonly maxAttempts?: number | undefined;
}

export interface FailFtsJobInput extends FtsJobLease {
  readonly errorMessage: string;
  readonly backoffMs: number;
  readonly maxAttempts: number;
}

export interface CompleteFtsJobInput extends FtsJobLease {
  readonly ftsInput?: CompletePendingIndexJobLeaseInput["ftsInput"];
  readonly precomputedTokens?: string | undefined;
}

export interface FailWorkerJobInput extends WorkerJobLease {
  readonly errorMessage: string;
  readonly backoffMs: number;
}

export interface BlobJobLeaseCheckInput {
  readonly lease: WorkerJobLease;
  readonly workspaceId: WorkspaceId;
  readonly blobId: string;
}

export interface JobQueuePort {
  readonly leaseOwner: string;
  readonly leaseMs: number;
  claimFtsJobs(options?: ClaimFtsJobsOptions): Promise<readonly PendingIndexJobRow[]>;
  heartbeatFtsJob(lease: FtsJobLease): Promise<boolean>;
  /** Returns a claimed-but-never-started lease without spending its `attempts`. */
  releaseUnstartedFtsJobLease(lease: FtsJobLease): Promise<boolean>;
  completeFtsJob(input: CompleteFtsJobInput): Promise<CompletePendingIndexJobOutcome>;
  failFtsJob(input: FailFtsJobInput): Promise<MarkPendingIndexJobFailedOutcome>;
  claimWorkerJobs(options?: {
    readonly limit?: number | undefined;
    readonly jobTypes?: readonly string[] | undefined;
  }): Promise<readonly WorkerJobRow[]>;
  heartbeatWorkerJob(lease: WorkerJobLease): Promise<boolean>;
  /** Returns a claimed-but-never-started lease without spending its `attempts`. */
  releaseUnstartedWorkerJobLease(lease: WorkerJobLease): Promise<boolean>;
  completeWorkerJob(lease: WorkerJobLease): Promise<CompleteWorkerJobOutcome>;
  failWorkerJob(input: FailWorkerJobInput): Promise<FailWorkerJobOutcome>;
  getWorkerJob(jobId: string): Promise<WorkerJobRow | null>;
  assertValidBlobJobLease(input: BlobJobLeaseCheckInput): Promise<boolean>;
  pruneCompletedWorkerJobs(cutoffIso: string, limit?: number): Promise<number>;
}

export interface CreateSqliteJobQueuePortOptions {
  readonly kernel: InkadeDbKernel;
  /** Stable identity of this API instance (`api:<pid>` by default) recorded on every lease. */
  readonly leaseOwner: string;
  readonly leaseMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly now?: (() => number) | undefined;
}

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_CLAIM_LIMIT = 16;

function normalizePositiveInt(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.trunc(value)
    : fallback;
}

export function createSqliteJobQueuePort(
  options: CreateSqliteJobQueuePortOptions,
): JobQueuePort {
  const { kernel, leaseOwner } = options;
  const leaseMs = normalizePositiveInt(options.leaseMs, DEFAULT_LEASE_MS);
  const defaultMaxAttempts = normalizePositiveInt(options.maxAttempts, DEFAULT_MAX_ATTEMPTS);
  const now = options.now ?? (() => Date.now());

  const stamps = (): { readonly nowIso: string; readonly leaseUntilIso: string } => {
    const base = now();
    return {
      nowIso: new Date(base).toISOString(),
      leaseUntilIso: new Date(base + leaseMs).toISOString(),
    };
  };

  return {
    leaseOwner,
    leaseMs,
    claimFtsJobs(claimOptions = {}) {
      const stamp = stamps();
      return kernel.searchRag.claimDuePendingIndexJobs({
        leaseOwner,
        nowIso: stamp.nowIso,
        leaseUntilIso: stamp.leaseUntilIso,
        limit: claimOptions.limit ?? DEFAULT_CLAIM_LIMIT,
        maxAttempts: normalizePositiveInt(claimOptions.maxAttempts, defaultMaxAttempts),
      });
    },
    heartbeatFtsJob(lease) {
      const stamp = stamps();
      return kernel.searchRag.heartbeatPendingIndexJobLease({
        entityKey: lease.entityKey,
        leaseToken: lease.leaseToken,
        targetVersion: lease.targetVersion,
        nowIso: stamp.nowIso,
        leaseUntilIso: stamp.leaseUntilIso,
      });
    },
    completeFtsJob(input) {
      return kernel.searchRag.completePendingIndexJobIfLeaseMatches({
        entityKey: input.entityKey,
        targetVersion: input.targetVersion,
        leaseToken: input.leaseToken,
        nowIso: stamps().nowIso,
        ...(input.ftsInput !== undefined ? { ftsInput: input.ftsInput } : {}),
        ...(input.precomputedTokens !== undefined
          ? { precomputedTokens: input.precomputedTokens }
          : {}),
      });
    },
    releaseUnstartedFtsJobLease(lease) {
      return kernel.searchRag.releaseUnstartedFtsJobLease({
        entityKey: lease.entityKey,
        targetVersion: lease.targetVersion,
        leaseToken: lease.leaseToken,
        nowIso: stamps().nowIso,
      });
    },
    failFtsJob(input) {
      const base = now();
      return kernel.searchRag.failPendingIndexJobLease({
        entityKey: input.entityKey,
        targetVersion: input.targetVersion,
        leaseToken: input.leaseToken,
        nowIso: new Date(base).toISOString(),
        errorMessage: input.errorMessage,
        nextRetryAt: new Date(base + input.backoffMs).toISOString(),
        maxAttempts: input.maxAttempts,
      });
    },
    claimWorkerJobs(claimOptions = {}) {
      const stamp = stamps();
      return kernel.workerJobs.claimDueWorkerJobs({
        leaseOwner,
        nowIso: stamp.nowIso,
        leaseUntilIso: stamp.leaseUntilIso,
        limit: claimOptions.limit ?? DEFAULT_CLAIM_LIMIT,
        ...(claimOptions.jobTypes !== undefined ? { jobTypes: claimOptions.jobTypes } : {}),
      });
    },
    heartbeatWorkerJob(lease) {
      const stamp = stamps();
      return kernel.workerJobs.heartbeatWorkerJobLease({
        jobId: lease.jobId,
        leaseToken: lease.leaseToken,
        targetVersion: lease.targetVersion,
        nowIso: stamp.nowIso,
        leaseUntilIso: stamp.leaseUntilIso,
      });
    },
    releaseUnstartedWorkerJobLease(lease) {
      return kernel.workerJobs.releaseUnstartedWorkerJobLease({
        jobId: lease.jobId,
        leaseToken: lease.leaseToken,
        targetVersion: lease.targetVersion,
        nowIso: stamps().nowIso,
      });
    },
    completeWorkerJob(lease) {
      return kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId: lease.jobId,
        leaseToken: lease.leaseToken,
        targetVersion: lease.targetVersion,
        nowIso: stamps().nowIso,
      });
    },
    failWorkerJob(input) {
      const base = now();
      return kernel.workerJobs.failWorkerJobLease({
        jobId: input.jobId,
        leaseToken: input.leaseToken,
        targetVersion: input.targetVersion,
        nowIso: new Date(base).toISOString(),
        errorMessage: input.errorMessage,
        nextRetryAt: new Date(base + input.backoffMs).toISOString(),
      });
    },
    getWorkerJob(jobId) {
      return kernel.workerJobs.getWorkerJobById(jobId);
    },
    assertValidBlobJobLease(input) {
      return kernel.workerJobs.assertValidBlobJobLease({
        jobId: input.lease.jobId,
        leaseToken: input.lease.leaseToken,
        workspaceId: input.workspaceId,
        blobId: input.blobId,
        nowIso: stamps().nowIso,
      });
    },
    pruneCompletedWorkerJobs(cutoffIso, limit) {
      return limit === undefined
        ? kernel.workerJobs.pruneCompletedWorkerJobs(cutoffIso)
        : kernel.workerJobs.pruneCompletedWorkerJobs(cutoffIso, limit);
    },
  };
}
