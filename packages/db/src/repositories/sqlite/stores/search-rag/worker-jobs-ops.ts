import { randomUUID } from "node:crypto";
import { InkadeError, type OpenEntityType, type WorkspaceId } from "@inkade/core";
import {
  syncToPromise,
  type SqliteRepoContext,
} from "../../helpers/index.ts";

/** `pending_index_jobs` owns FTS tokenization; the generic queue must never duplicate it. */
const FTS_TOKENIZE_JOB_TYPE = "fts_tokenize";
const MAX_LAST_ERROR_CHARS = 1_000;
const DEFAULT_PRUNE_LIMIT = 500;
const MAX_PRUNE_LIMIT = 5_000;
const DEFAULT_PRIORITY = 0;
const DEFAULT_MAX_ATTEMPTS = 3;

export type WorkerJobStatus = "pending" | "leased" | "completed" | "failed";

export interface WorkerJobRow {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly jobType: string;
  readonly dedupeKey: string;
  readonly priority: number;
  readonly blobId: string | null;
  readonly entityType: OpenEntityType | null;
  readonly entityId: string | null;
  readonly targetVersion: number | null;
  readonly status: WorkerJobStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly leaseOwner: string | null;
  readonly leaseToken: string | null;
  readonly leaseUntil: string | null;
  readonly nextRetryAt: string;
  readonly payloadJson: string;
  readonly progressJson: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EnqueueWorkerJobInput {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly jobType: string;
  readonly dedupeKey: string;
  readonly payloadJson: string;
  readonly nowIso: string;
  readonly priority?: number | undefined;
  readonly blobId?: string | null | undefined;
  readonly entityType?: OpenEntityType | null | undefined;
  readonly entityId?: string | null | undefined;
  readonly targetVersion?: number | null | undefined;
  readonly maxAttempts?: number | undefined;
  readonly nextRetryAt?: string | undefined;
}

export interface EnqueueWorkerJobResult {
  /** `false` when the monotonic `target_version` fence rejected an out-of-order (stale) enqueue. */
  readonly applied: boolean;
  readonly job: WorkerJobRow;
}

export interface ClaimDueWorkerJobsInput {
  readonly leaseOwner: string;
  readonly nowIso: string;
  readonly leaseUntilIso: string;
  readonly limit: number;
  /**
   * Only claim job types the caller can actually execute. Embedded loops and worker replicas
   * pass the keys of their task registry so a newer producer can never starve them on a type
   * they have no executor/committer for.
   */
  readonly jobTypes?: readonly string[] | undefined;
}

export type CompleteWorkerJobOutcome = "completed" | "lease_expired" | "stale_version";
export type FailWorkerJobOutcome = "retried" | "failed" | "stale";

export interface WorkerJobLeaseRef {
  readonly jobId: string;
  readonly leaseToken: string;
  readonly nowIso: string;
  readonly targetVersion?: number | null | undefined;
}

export interface FailWorkerJobLeaseInput extends WorkerJobLeaseRef {
  readonly errorMessage: string;
  readonly nextRetryAt: string;
}

interface RawWorkerJobRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly job_type: string;
  readonly dedupe_key: string;
  readonly priority: number;
  readonly blob_id: string | null;
  readonly entity_type: OpenEntityType | null;
  readonly entity_id: string | null;
  readonly target_version: number | null;
  readonly status: WorkerJobStatus;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly lease_owner: string | null;
  readonly lease_token: string | null;
  readonly lease_until: string | null;
  readonly next_retry_at: string;
  readonly payload_json: string;
  readonly progress_json: string | null;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const WORKER_JOB_COLUMNS = `id, workspace_id, job_type, dedupe_key, priority, blob_id, entity_type,
       entity_id, target_version, status, attempts, max_attempts, lease_owner, lease_token,
       lease_until, next_retry_at, payload_json, progress_json, last_error, created_at, updated_at`;

const PAYLOAD_JSON_MAX_BYTES = 16_384;

/**
 * Truncates by Unicode code point so a boundary inside a surrogate pair can never persist an
 * unpaired high surrogate (which SQLite would hand back as U+FFFD garbage).
 */
function truncateLastError(message: string): string {
  return Array.from(message).slice(0, MAX_LAST_ERROR_CHARS).join("");
}

function normalizeSafeInteger(
  value: number | undefined,
  label: string,
  fallback: number,
  min: number,
): number {
  if (value === undefined) return Math.max(min, fallback);
  if (!Number.isSafeInteger(value)) {
    throw new InkadeError("VALIDATION_ERROR", `worker_jobs ${label} must be a safe integer`);
  }
  return Math.max(min, value);
}

function mapWorkerJobRow(raw: RawWorkerJobRow): WorkerJobRow {
  return {
    id: raw.id,
    workspaceId: raw.workspace_id as WorkspaceId,
    jobType: raw.job_type,
    dedupeKey: raw.dedupe_key,
    priority: raw.priority,
    blobId: raw.blob_id,
    entityType: raw.entity_type,
    entityId: raw.entity_id,
    targetVersion: raw.target_version,
    status: raw.status,
    attempts: raw.attempts,
    maxAttempts: raw.max_attempts,
    leaseOwner: raw.lease_owner,
    leaseToken: raw.lease_token,
    leaseUntil: raw.lease_until,
    nextRetryAt: raw.next_retry_at,
    payloadJson: raw.payload_json,
    progressJson: raw.progress_json,
    lastError: raw.last_error,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

function isLeaseActive(row: RawWorkerJobRow, nowIso: string): boolean {
  return (
    row.status === "leased" && row.lease_until !== null && row.lease_until > nowIso
  );
}

/**
 * A stored `target_version` can never be skipped by omitting the caller's version: `null` only
 * matches a row that carries no fence at all. This mirrors the strict check in `pdf-commit.ts`,
 * so a future versioned job type cannot renew, fail or complete a lease with an unstamped call.
 */
function hasStaleTargetVersion(
  row: RawWorkerJobRow,
  targetVersion: number | null | undefined,
): boolean {
  return (targetVersion ?? null) !== row.target_version;
}

export function createWorkerJobsOps(ctx: SqliteRepoContext) {
  const readJob = (id: string): RawWorkerJobRow | null =>
    ctx.sqlite
      .query<RawWorkerJobRow, [string]>(
        `SELECT ${WORKER_JOB_COLUMNS} FROM worker_jobs WHERE id = ?`,
      )
      .get(id);

  /** Every FK-covered reference must live in the same workspace as the queued job. */
  const assertSameWorkspaceReferences = (input: EnqueueWorkerJobInput): void => {
    const entityType = input.entityType ?? null;
    const entityId = input.entityId ?? null;
    if ((entityType === null) !== (entityId === null)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "worker_jobs entity_type and entity_id must be provided together",
      );
    }
    if (input.blobId !== null && input.blobId !== undefined) {
      const blob = ctx.sqlite
        .query<{ ok: number }, [string, string]>(
          "SELECT 1 AS ok FROM blobs WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL",
        )
        .get(input.blobId, input.workspaceId);
      if (!blob) {
        throw new InkadeError(
          "NOT_FOUND",
          `worker_jobs blob_id ${input.blobId} is not a live blob of workspace ${input.workspaceId}`,
        );
      }
    }
    if (entityType !== null && entityId !== null) {
      const entity = ctx.sqlite
        .query<{ ok: number }, [string, string, string]>(
          "SELECT 1 AS ok FROM objects WHERE type_id = ? AND id = ? AND workspace_id = ?",
        )
        .get(entityType, entityId, input.workspaceId);
      if (!entity) {
        throw new InkadeError(
          "NOT_FOUND",
          `worker_jobs entity ${entityType}:${entityId} is not an object of workspace ${input.workspaceId}`,
        );
      }
    }
  };

  return {
    /**
     * Enqueues or refreshes a durable job. The `ON CONFLICT` branch resets attempts/lease/progress
     * so a re-enqueue is always a fresh attempt, but only where the fence allows it:
     *
     * - an unversioned enqueue (`target_version IS NULL`) never touches a versioned row, and while
     *   the stored unversioned row is still `pending`/`leased` it is an idempotent no-op
     *   (`applied: false`, active lease and `attempts` untouched) so duplicate events can never
     *   steal a live lease; only terminal rows are revived;
     * - a versioned enqueue wins over an unversioned or older row (`>=`), which is the monotonic
     *   `target_version` fence that also supersedes a lease for a newer document version.
     *
     * Every FK-covered reference (`blob_id`, `(entity_type, entity_id)`) must belong to the same
     * workspace, and `payload_json` is capped at 16,384 UTF-8 bytes before any write.
     */
    enqueueWorkerJob(input: EnqueueWorkerJobInput): Promise<EnqueueWorkerJobResult> {
      return syncToPromise(() => {
        if (input.jobType === FTS_TOKENIZE_JOB_TYPE) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            "fts_tokenize belongs to pending_index_jobs; worker_jobs must never double-track it",
          );
        }
        const payloadBytes = Buffer.byteLength(input.payloadJson, "utf8");
        if (payloadBytes > PAYLOAD_JSON_MAX_BYTES) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `worker_jobs payload_json exceeds ${PAYLOAD_JSON_MAX_BYTES} UTF-8 bytes (got ${payloadBytes})`,
          );
        }
        const targetVersion = input.targetVersion ?? null;
        if (targetVersion !== null && !Number.isSafeInteger(targetVersion)) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            "worker_jobs target_version must be a safe integer or null",
          );
        }
        const priority = normalizeSafeInteger(input.priority, "priority", DEFAULT_PRIORITY, 0);
        const maxAttempts = normalizeSafeInteger(
          input.maxAttempts,
          "max_attempts",
          DEFAULT_MAX_ATTEMPTS,
          1,
        );
        assertSameWorkspaceReferences(input);
        const nextRetryAt = input.nextRetryAt ?? input.nowIso;
        const result = ctx.sqlite
          .query(
            `INSERT INTO worker_jobs (
               id, workspace_id, job_type, dedupe_key, priority, blob_id, entity_type, entity_id,
               target_version, status, attempts, max_attempts, lease_owner, lease_token,
               lease_until, next_retry_at, payload_json, progress_json, last_error, created_at,
               updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL, NULL, NULL, ?, ?, NULL, NULL, ?, ?)
             ON CONFLICT(workspace_id, job_type, dedupe_key) DO UPDATE SET
               priority = excluded.priority,
               blob_id = excluded.blob_id,
               entity_type = excluded.entity_type,
               entity_id = excluded.entity_id,
               target_version = excluded.target_version,
               status = 'pending',
               attempts = 0,
               max_attempts = excluded.max_attempts,
               lease_owner = NULL,
               lease_token = NULL,
               lease_until = NULL,
               next_retry_at = excluded.next_retry_at,
               payload_json = excluded.payload_json,
               progress_json = NULL,
               last_error = NULL,
               updated_at = excluded.updated_at
             WHERE (excluded.target_version IS NULL
                    AND worker_jobs.target_version IS NULL
                    AND worker_jobs.status IN ('completed', 'failed'))
                OR (excluded.target_version IS NOT NULL
                    AND (worker_jobs.target_version IS NULL
                         OR excluded.target_version >= worker_jobs.target_version))`,
          )
          .run(
            input.id,
            input.workspaceId,
            input.jobType,
            input.dedupeKey,
            priority,
            input.blobId ?? null,
            input.entityType ?? null,
            input.entityId ?? null,
            targetVersion,
            maxAttempts,
            nextRetryAt,
            input.payloadJson,
            input.nowIso,
            input.nowIso,
          );

        const stored = ctx.sqlite
          .query<RawWorkerJobRow, [string, string, string]>(
            `SELECT ${WORKER_JOB_COLUMNS}
             FROM worker_jobs
             WHERE workspace_id = ? AND job_type = ? AND dedupe_key = ?`,
          )
          .get(input.workspaceId, input.jobType, input.dedupeKey);
        if (!stored) {
          throw new InkadeError("INTERNAL_ERROR", "worker job enqueue lost its row");
        }
        return { applied: result.changes === 1, job: mapWorkerJobRow(stored) };
      });
    },

    /**
     * Claims due jobs atomically: expired leases are reclaimed first (attempts already spent on a
     * crashed worker either return to `pending` or become terminal `failed` dead letters), then
     * claimable rows are leased by `priority DESC, next_retry_at ASC, created_at ASC`.
     */
    claimDueWorkerJobs(input: ClaimDueWorkerJobsInput): Promise<readonly WorkerJobRow[]> {
      return ctx.tx.runAtomic(() => {
        ctx.sqlite
          .query(
            `UPDATE worker_jobs
             SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
                 last_error = CASE
                   WHEN attempts >= max_attempts THEN 'LEASE_EXPIRED_MAX_ATTEMPTS'
                   ELSE last_error
                 END,
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_until = NULL,
                 updated_at = ?
             WHERE status = 'leased' AND lease_until IS NOT NULL AND lease_until <= ?`,
          )
          .run(input.nowIso, input.nowIso);

        const capped = Math.min(Math.max(input.limit, 1), 100);
        const typeFilter = input.jobTypes?.length ? [...new Set(input.jobTypes)] : null;
        const due = typeFilter
          ? ctx.sqlite
              .query<{ id: string }, Array<string | number>>(
                `SELECT id
                 FROM worker_jobs
                 WHERE status = 'pending' AND next_retry_at <= ?
                   AND job_type IN (${typeFilter.map(() => "?").join(", ")})
                 ORDER BY priority DESC, next_retry_at ASC, created_at ASC
                 LIMIT ?`,
              )
              .all(input.nowIso, ...typeFilter, capped)
          : ctx.sqlite
              .query<{ id: string }, [string, number]>(
                `SELECT id
                 FROM worker_jobs
                 WHERE status = 'pending' AND next_retry_at <= ?
                 ORDER BY priority DESC, next_retry_at ASC, created_at ASC
                 LIMIT ?`,
              )
              .all(input.nowIso, capped);

        const claim = ctx.sqlite.query(
          `UPDATE worker_jobs
           SET status = 'leased',
               attempts = attempts + 1,
               lease_owner = ?,
               lease_token = ?,
               lease_until = ?,
               updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        );

        const claimed: WorkerJobRow[] = [];
        for (const row of due) {
          const leaseToken = randomUUID();
          const result = claim.run(
            input.leaseOwner,
            leaseToken,
            input.leaseUntilIso,
            input.nowIso,
            row.id,
          );
          if (result.changes !== 1) continue;
          const job = readJob(row.id);
          if (job) claimed.push(mapWorkerJobRow(job));
        }
        return claimed;
      });
    },

    heartbeatWorkerJobLease(
      input: WorkerJobLeaseRef & { readonly leaseUntilIso: string },
    ): Promise<boolean> {
      return syncToPromise(() => {
        const result = ctx.sqlite
          .query(
            `UPDATE worker_jobs
             SET lease_until = ?, updated_at = ?
             WHERE id = ?
               AND status = 'leased'
               AND lease_token = ?
               AND lease_until > ?
               AND target_version IS ?`,
          )
          .run(
            input.leaseUntilIso,
            input.nowIso,
            input.jobId,
            input.leaseToken,
            input.nowIso,
            input.targetVersion ?? null,
          );
        return result.changes === 1;
      });
    },

    /**
     * Hands a claimed-but-never-started lease back without spending its attempt: `claim` already
     * incremented `attempts`, so this decrements it again (never below zero) and clears the lease.
     * Used by shutdown so a restart resumes instantly instead of burning a retry budget.
     */
    releaseUnstartedWorkerJobLease(input: WorkerJobLeaseRef): Promise<boolean> {
      return syncToPromise(() => {
        const result = ctx.sqlite
          .query(
            `UPDATE worker_jobs
             SET status = 'pending',
                 attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END,
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_until = NULL,
                 updated_at = ?
             WHERE id = ?
               AND status = 'leased'
               AND lease_token = ?
               AND lease_until > ?
               AND target_version IS ?`,
          )
          .run(
            input.nowIso,
            input.jobId,
            input.leaseToken,
            input.nowIso,
            input.targetVersion ?? null,
          );
        return result.changes === 1;
      });
    },

    completeWorkerJobIfLeaseMatches(input: WorkerJobLeaseRef): Promise<CompleteWorkerJobOutcome> {
      return ctx.tx.runAtomic(() => {
        const row = readJob(input.jobId);
        if (!row) return "lease_expired";
        if (hasStaleTargetVersion(row, input.targetVersion)) return "stale_version";
        if (!isLeaseActive(row, input.nowIso) || row.lease_token !== input.leaseToken) {
          return "lease_expired";
        }
        const result = ctx.sqlite
          .query(
            `UPDATE worker_jobs
             SET status = 'completed',
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_until = NULL,
                 progress_json = NULL,
                 updated_at = ?
             WHERE id = ?
               AND status = 'leased'
               AND lease_token = ?
               AND lease_until > ?
               AND target_version IS ?`,
          )
          .run(
            input.nowIso,
            input.jobId,
            input.leaseToken,
            input.nowIso,
            input.targetVersion ?? null,
          );
        if (result.changes !== 1) {
          throw new InkadeError(
            "INTERNAL_ERROR",
            `completeWorkerJobIfLeaseMatches expected 1 row change, got ${result.changes}`,
          );
        }
        return "completed";
      });
    },

    /**
     * Releases a failed attempt without touching `attempts` (claim already spent it): terminal
     * `failed` at `attempts >= max_attempts`, otherwise back to `pending` with a truncated error.
     */
    failWorkerJobLease(input: FailWorkerJobLeaseInput): Promise<FailWorkerJobOutcome> {
      return ctx.tx.runAtomic(() => {
        const row = readJob(input.jobId);
        if (!row) return "stale";
        if (hasStaleTargetVersion(row, input.targetVersion)) return "stale";
        if (!isLeaseActive(row, input.nowIso) || row.lease_token !== input.leaseToken) {
          return "stale";
        }
        const isTerminalFailure = row.attempts >= row.max_attempts;
        const result = ctx.sqlite
          .query(
            `UPDATE worker_jobs
             SET status = ?,
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_until = NULL,
                 next_retry_at = ?,
                 last_error = ?,
                 updated_at = ?
             WHERE id = ?
               AND status = 'leased'
               AND lease_token = ?
               AND lease_until > ?
               AND target_version IS ?`,
          )
          .run(
            isTerminalFailure ? "failed" : "pending",
            input.nextRetryAt,
            truncateLastError(input.errorMessage),
            input.nowIso,
            input.jobId,
            input.leaseToken,
            input.nowIso,
            input.targetVersion ?? null,
          );
        if (result.changes !== 1) {
          throw new InkadeError(
            "INTERNAL_ERROR",
            `failWorkerJobLease expected 1 row change, got ${result.changes}`,
          );
        }
        return isTerminalFailure ? "failed" : "retried";
      });
    },

    getWorkerJobById(id: string): Promise<WorkerJobRow | null> {
      return syncToPromise(() => {
        const row = readJob(id);
        return row ? mapWorkerJobRow(row) : null;
      });
    },

    /**
     * Single-SQL lease + live-attachment check for `/internal/worker` blob reads: the INNER JOIN
     * fails closed for soft-deleted blobs (`blobs.deleted_at IS NOT NULL`), cross-workspace ids, and
     * mismatched `blob_id`/expired leases.
     */
    assertValidBlobJobLease(input: {
      readonly jobId: string;
      readonly leaseToken: string;
      readonly workspaceId: WorkspaceId;
      readonly blobId: string;
      readonly nowIso: string;
    }): Promise<boolean> {
      return syncToPromise(() => {
        const row = ctx.sqlite
          .query<{ ok: number }, [string, string, string, string, string]>(
            `SELECT 1 AS ok
             FROM worker_jobs wj
             INNER JOIN blobs b
               ON b.id = wj.blob_id
              AND b.workspace_id = wj.workspace_id
              AND b.deleted_at IS NULL
             WHERE wj.id = ?
               AND wj.workspace_id = ?
               AND wj.blob_id = ?
               AND wj.status = 'leased'
               AND wj.lease_token = ?
               AND wj.lease_until > ?`,
          )
          .get(input.jobId, input.workspaceId, input.blobId, input.leaseToken, input.nowIso);
        return row !== null;
      });
    },

    /** Workspace-scoped pending/leased/failed generic job counts for read-only runtime topology. */
    getWorkerJobStatusCounts(workspaceId: WorkspaceId): Promise<{
      readonly pending: number;
      readonly leased: number;
      readonly failed: number;
    }> {
      return syncToPromise(() => {
        const row = ctx.sqlite
          .query<
            { pending: number | null; leased: number | null; failed: number | null },
            [string]
          >(
            `SELECT
               SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
               SUM(CASE WHEN status = 'leased' THEN 1 ELSE 0 END) AS leased,
               SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
             FROM worker_jobs
             WHERE workspace_id = ?`,
          )
          .get(workspaceId);
        return {
          pending: Number(row?.pending ?? 0),
          leased: Number(row?.leased ?? 0),
          failed: Number(row?.failed ?? 0),
        };
      });
    },

    /** Portable batched prune (`DELETE ... WHERE id IN (SELECT ... LIMIT ?)`); never `DELETE ... LIMIT`. */
    pruneCompletedWorkerJobs(
      cutoffIso: string,
      limit = DEFAULT_PRUNE_LIMIT,
    ): Promise<number> {
      return syncToPromise(() => {
        const capped = Math.min(Math.max(limit, 1), MAX_PRUNE_LIMIT);
        const result = ctx.sqlite
          .query(
            `DELETE FROM worker_jobs
             WHERE id IN (
               SELECT id
               FROM worker_jobs
               WHERE status = 'completed' AND updated_at < ?
               ORDER BY updated_at ASC
               LIMIT ?
             )`,
          )
          .run(cutoffIso, capped);
        return result.changes;
      });
    },
  };
}
