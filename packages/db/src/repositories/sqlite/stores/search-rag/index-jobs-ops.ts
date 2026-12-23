import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  defineLiteralSet,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  type ContentTrustTier,
  type DocumentId,
  type DocumentKind,
  type OpenEntityType,
  type SpaceId,
  type WorkspaceId,
  InkadeError,
} from "@inkade/core";
import { randomUUID } from "node:crypto";
import {
  deleteEntitySearchIndexSync,
  syncToPromise,
  upsertFtsRowSync,
  upsertSearchIndexOnlySync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { buildSqlEntityScopePushdown } from "../../scope-pushdown.ts";
import type { SearchFtsOptions } from "../search-rag.store.ts";

const INDEX_JOB_STATUSES = /*#__PURE__*/ defineLiteralSet(["pending", "failed"]);
type IndexJobStatus =
  | typeof INDEX_JOB_STATUSES.byKey.Pending
  | typeof INDEX_JOB_STATUSES.byKey.Failed;

export interface PendingIndexJobRow {
  readonly entityKey: string;
  readonly workspaceId: WorkspaceId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId;
  readonly targetVersion: number;
  readonly trashedAt: string | null;
  readonly updatedAt: string;
  readonly status: IndexJobStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly enqueuedAt: string;
  readonly nextRetryAt: string;
  readonly leaseOwner: string | null;
  readonly leaseToken: string | null;
  readonly leaseUntil: string | null;
}

export interface PendingIndexJobDocumentPayload {
  readonly entityKey: string;
  readonly workspaceId: WorkspaceId;
  readonly entityType: "document";
  readonly entitySubtype: DocumentKind;
  readonly entityId: DocumentId;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId;
  readonly trustTier: ContentTrustTier;
  readonly updatedAt: string;
  readonly version: number;
  readonly title: string;
  readonly body: string;
}

export type CompletePendingIndexJobOutcome =
  | "completed"
  | "stale_doc_removed"
  | "lease_expired"
  | "stale_version";

export type MarkPendingIndexJobFailedOutcome = "retried" | "failed" | "stale";

export interface ClaimDuePendingIndexJobsInput {
  readonly leaseOwner: string;
  readonly nowIso: string;
  readonly leaseUntilIso: string;
  readonly limit: number;
  readonly maxAttempts: number;
}

export interface CompletePendingIndexJobLeaseInput {
  readonly entityKey: string;
  readonly targetVersion: number;
  readonly leaseToken: string;
  readonly nowIso: string;
  readonly ftsInput?:
    | {
        readonly workspaceId: WorkspaceId;
        readonly entityType: OpenEntityType;
        readonly entitySubtype: string | null;
        readonly entityId: string;
        readonly scopeRootId: string;
        readonly projectId?: string | null | undefined;
        readonly spaceId: SpaceId;
        readonly trustTier: ContentTrustTier;
        readonly updatedAt: string;
        readonly title: string;
        readonly body: string;
      }
    | undefined;
  readonly precomputedTokens?: string | undefined;
}

export interface FailPendingIndexJobLeaseInput {
  readonly entityKey: string;
  readonly targetVersion: number;
  readonly leaseToken: string;
  readonly nowIso: string;
  readonly errorMessage: string;
  readonly nextRetryAt: string;
  readonly maxAttempts: number;
}

/** Returns a claimed-but-never-started lease without spending its `attempts`. */
export interface ReleaseUnstartedFtsJobLeaseInput {
  readonly entityKey: string;
  readonly targetVersion: number;
  readonly leaseToken: string;
  readonly nowIso: string;
}

export interface PendingRyowDocumentRow {
  readonly entityKey: string;
  readonly entityType: OpenEntityType;
  readonly entitySubtype: string | null;
  readonly entityId: string;
  readonly scopeRootId: string;
  readonly projectId: string | null;
  readonly spaceId: string;
  readonly trustTier: ContentTrustTier;
  readonly updatedAt: string;
  readonly title: string;
}

interface RawPendingIndexJobRow {
  readonly entity_key: string;
  readonly workspace_id: string;
  readonly entity_type: OpenEntityType;
  readonly entity_id: string;
  readonly scope_root_id: string;
  readonly space_id: string;
  readonly target_version: number;
  readonly trashed_at: string | null;
  readonly updated_at: string;
  readonly status: IndexJobStatus;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly enqueued_at: string;
  readonly next_retry_at: string;
  readonly lease_owner: string | null;
  readonly lease_token: string | null;
  readonly lease_until: string | null;
}

interface RawLiveDocumentForJobRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly space_id: string;
  readonly kind: DocumentKind;
  readonly visibility: string;
  readonly trust_tier: ContentTrustTier;
  readonly title: string;
  readonly content_text: string;
  readonly version: number;
  readonly trashed_at: string | null;
  readonly updated_at: string;
}

const MAX_LAST_ERROR_CHARS = 1_000;
const DEFAULT_RYOW_PENDING_LIMIT = 32;

function mapPendingIndexJobRow(raw: RawPendingIndexJobRow): PendingIndexJobRow {
  return {
    entityKey: raw.entity_key,
    workspaceId: raw.workspace_id as WorkspaceId,
    entityType: raw.entity_type,
    entityId: raw.entity_id,
    scopeRootId: raw.scope_root_id,
    spaceId: raw.space_id as SpaceId,
    targetVersion: raw.target_version,
    trashedAt: raw.trashed_at,
    updatedAt: raw.updated_at,
    status: raw.status,
    attempts: raw.attempts,
    lastError: raw.last_error,
    enqueuedAt: raw.enqueued_at,
    nextRetryAt: raw.next_retry_at,
    leaseOwner: raw.lease_owner,
    leaseToken: raw.lease_token,
    leaseUntil: raw.lease_until,
  };
}

function buildPendingDocumentScopeQuery(
  workspaceId: WorkspaceId,
  options: SearchFtsOptions,
  limit: number,
): { readonly sql: string; readonly params: Array<string | number> } | null {
  const cappedLimit = Math.min(Math.max(limit, 1), DEFAULT_RYOW_PENDING_LIMIT);
  const whereClauses: string[] = [
    "pij.workspace_id = ?",
    "pij.entity_type = 'document'",
    "si.workspace_id = ?",
    "si.trashed_at IS NULL",
    "er.trashed_at IS NULL",
    "d.trashed_at IS NULL",
  ];
  if (!options.includeSystem) {
    whereClauses.push("d.visibility = 'user'");
  }
  const params: Array<string | number> = [workspaceId, workspaceId];
  if (options.projectId) {
    whereClauses.push("si.project_id = ?");
    params.push(options.projectId);
  }
  const entitySubtypes =
    options.entitySubtype && options.entitySubtypes
      ? options.entitySubtypes.filter((s) => s === options.entitySubtype)
      : options.entitySubtype
        ? [options.entitySubtype]
        : options.entitySubtypes;
  const entityTypes = options.entityType ? [options.entityType] : (["*"] as const);
  const scopeOk = buildSqlEntityScopePushdown(
    whereClauses,
    params,
    entityTypes,
    {
      spaceId: options.spaceId,
      spaceIds: options.spaceIds,
      entitySubtypes,
      allowedEntityTypes: options.allowedEntityTypes,
      tag: options.tag,
      tags: options.tags,
      tagAllowlist: options.tagAllowlist,
      allowedTrustTiers: options.allowedTrustTiers,
      includeSystem: options.includeSystem,
    },
    {
      workspaceIdExpr: "si.workspace_id",
      entityIdExpr: "si.entity_id",
      spaceIdCol: "si.space_id",
      entityTypeCol: "si.entity_type",
      entitySubtypeCol: "si.entity_subtype",
      trustTierCol: "si.trust_tier",
    },
  );
  if (!scopeOk) return null;
  params.push(cappedLimit);
  return {
    sql: `SELECT
       si.entity_key,
       si.entity_type,
       si.entity_subtype,
       si.entity_id,
       si.scope_root_id,
       si.project_id,
       si.space_id,
       si.trust_tier,
       si.updated_at,
       d.title
     FROM pending_index_jobs pij
     INNER JOIN search_index si ON si.entity_key = pij.entity_key
     INNER JOIN objects er ON er.type_id = si.entity_type AND er.id = si.entity_id
     INNER JOIN documents d ON d.id = si.entity_id
     WHERE ${whereClauses.join(" AND ")}
     ORDER BY pij.updated_at DESC, pij.entity_key ASC
     LIMIT ?`,
    params,
  };
}

/** Synchronously checks whether a workspace has any pending or failed async index jobs. */
export function hasPendingIndexJobsForWorkspaceSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
): boolean {
  return (
    ctx.sqlite
      .query<{ ok: number }, [string]>(
        "SELECT 1 AS ok FROM pending_index_jobs WHERE workspace_id = ? LIMIT 1",
      )
      .get(workspaceId) !== null
  );
}

/** Loads up to `limit` authorized pending document headers for bounded read-your-own-writes search. */
export function listPendingIndexDocsForScopeSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  options: SearchFtsOptions,
  limit = DEFAULT_RYOW_PENDING_LIMIT,
): readonly PendingRyowDocumentRow[] {
  const built = buildPendingDocumentScopeQuery(workspaceId, options, limit);
  if (!built) return [];
  return ctx.sqlite
    .query<
      {
        entity_key: string;
        entity_type: OpenEntityType;
        entity_subtype: string | null;
        entity_id: string;
        scope_root_id: string;
        project_id: string | null;
        space_id: string;
        trust_tier: ContentTrustTier;
        updated_at: string;
        title: string;
      },
      Array<string | number>
    >(built.sql)
    .all(...built.params)
    .map((row) => ({
      entityKey: row.entity_key,
      entityType: row.entity_type,
      entitySubtype: row.entity_subtype,
      entityId: row.entity_id,
      scopeRootId: row.scope_root_id,
      projectId: row.project_id,
      spaceId: row.space_id,
      trustTier: row.trust_tier,
      updatedAt: row.updated_at,
      title: row.title,
    }));
}

const PENDING_JOB_COLUMNS = `entity_key, workspace_id, entity_type, entity_id, scope_root_id, space_id,
       target_version, trashed_at, updated_at, status, attempts, last_error, enqueued_at,
       next_retry_at, lease_owner, lease_token, lease_until`;

function assertSingleRowChange(changes: number, label: string): void {
  if (changes !== 1) {
    throw new InkadeError("INTERNAL_ERROR", `${label} expected exactly 1 row change, got ${changes}`);
  }
}

export function createIndexJobsOps(ctx: SqliteRepoContext) {
  const readJob = (entityKey: string): RawPendingIndexJobRow | null =>
    ctx.sqlite
      .query<RawPendingIndexJobRow, [string]>(
        `SELECT ${PENDING_JOB_COLUMNS} FROM pending_index_jobs WHERE entity_key = ?`,
      )
      .get(entityKey);

  const readLiveDocument = (
    workspaceId: string,
    entityId: string,
  ): RawLiveDocumentForJobRow | null =>
    ctx.sqlite
      .query<RawLiveDocumentForJobRow, [string, string]>(
        `SELECT id, workspace_id, space_id, kind, visibility, trust_tier, title,
                content_text, version, trashed_at, updated_at
         FROM documents
         WHERE workspace_id = ? AND id = ?`,
      )
      .get(workspaceId, entityId);

  /**
   * Live pending body for one leased document. Trashed, `system_hidden`, version-drifted and
   * non-document rows all collapse to `null`: a worker must never receive the body of a document
   * the user just deleted, and a stale version must not be tokenized as the current one.
   */
  const loadLivePayload = (
    entityKey: string,
    workspaceId: string,
    entityType: OpenEntityType,
    entityId: string,
    targetVersion: number,
  ): PendingIndexJobDocumentPayload | null => {
    if (entityType !== CORE_ENTITY_TYPES.byKey.Document) return null;
    const doc = readLiveDocument(workspaceId, entityId);
    if (
      !doc ||
      doc.trashed_at !== null ||
      doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden ||
      doc.version !== targetVersion
    ) {
      return null;
    }
    return {
      entityKey,
      workspaceId: doc.workspace_id as WorkspaceId,
      entityType: "document",
      entitySubtype: doc.kind,
      entityId: asDocumentId(doc.id),
      scopeRootId: doc.id,
      spaceId: doc.space_id as SpaceId,
      trustTier: doc.trust_tier,
      updatedAt: doc.updated_at,
      version: doc.version,
      title: doc.title,
      body: doc.kind === DOCUMENT_KINDS.byKey.Outline ? "" : doc.content_text,
    };
  };

  return {
    listDuePendingIndexJobs(nowIsoStr: string, limit = 16): Promise<readonly PendingIndexJobRow[]> {
      return syncToPromise(() => {
        const capped = Math.min(Math.max(limit, 1), 100);
        return ctx.sqlite
          .query<RawPendingIndexJobRow, [string, string, number]>(
            `SELECT ${PENDING_JOB_COLUMNS}
             FROM pending_index_jobs
             WHERE status = 'pending'
               AND next_retry_at <= ?
               AND (lease_until IS NULL OR lease_until <= ?)
             ORDER BY next_retry_at ASC, enqueued_at ASC
             LIMIT ?`,
          )
          .all(nowIsoStr, nowIsoStr, capped)
          .map(mapPendingIndexJobRow);
      });
    },

    loadPendingIndexJobDocumentPayload(
      job: PendingIndexJobRow,
    ): Promise<PendingIndexJobDocumentPayload | null> {
      return syncToPromise(() =>
        loadLivePayload(
          job.entityKey,
          job.workspaceId,
          job.entityType,
          job.entityId,
          job.targetVersion,
        ),
      );
    },

    /**
     * The same live-document projection keyed by `entity_key` only. `/internal/worker/documents`
     * and the remote `fts_tokenize` committer both start from the `entity_key` a worker was leased,
     * so neither has to reconstruct a full `PendingIndexJobRow` to read the pending body.
     */
    loadPendingIndexJobDocumentPayloadByKey(
      entityKey: string,
    ): Promise<PendingIndexJobDocumentPayload | null> {
      return syncToPromise(() => {
        const job = readJob(entityKey);
        return job
          ? loadLivePayload(
              job.entity_key,
              job.workspace_id,
              job.entity_type,
              job.entity_id,
              job.target_version,
            )
          : null;
      });
    },

    /**
     * Single-SQL lease check for `/internal/worker/documents`: the row is addressed by its exact
     * `entity_key` plus the workspace/entity triple, so a lease token from another document, an
     * expired lease, or a reclaimed row can never authorize a body read.
     */
    assertValidFtsJobLease(input: {
      readonly entityKey: string;
      readonly leaseToken: string;
      readonly workspaceId: WorkspaceId;
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly nowIso: string;
    }): Promise<boolean> {
      return syncToPromise(() => {
        const row = ctx.sqlite
          .query<{ ok: number }, [string, string, string, string, string, string]>(
            `SELECT 1 AS ok
             FROM pending_index_jobs
             WHERE entity_key = ?
               AND status = 'pending'
               AND lease_token = ?
               AND lease_until > ?
               AND workspace_id = ?
               AND entity_type = ?
               AND entity_id = ?`,
          )
          .get(
            input.entityKey,
            input.leaseToken,
            input.nowIso,
            input.workspaceId,
            input.entityType,
            input.entityId,
          );
        return row !== null;
      });
    },

    /**
     * Claims due FTS jobs atomically: poison jobs that exhausted `attempts` without a lease become
     * terminal `failed` first, then expired leases are reclaimed (`status = 'pending'` only, so an
     * already failed row can never be revived), then each due row is leased with a fresh token
     * while `attempts` is incremented exactly once here.
     *
     * `lease_until <= now` matches the JS/`heartbeat` definition of an active lease
     * (`lease_until > now`) with no 1ms dead zone at the exact boundary.
     */
    claimDuePendingIndexJobs(
      input: ClaimDuePendingIndexJobsInput,
    ): Promise<readonly PendingIndexJobRow[]> {
      return ctx.tx.runAtomic(() => {
        // Rows that burned every attempt and were released without a lease would otherwise stay
        // `pending` forever, permanently suppressing the idle FTS merge and forcing RYOW reads.
        ctx.sqlite
          .query<unknown, [number]>(
            `UPDATE pending_index_jobs
             SET status = 'failed', last_error = 'MAX_ATTEMPTS_EXCEEDED'
             WHERE status = 'pending' AND attempts >= ? AND lease_until IS NULL`,
          )
          .run(input.maxAttempts);

        ctx.sqlite
          .query<unknown, [number, number, string]>(
            `UPDATE pending_index_jobs
             SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'pending' END,
                 last_error = CASE
                   WHEN attempts >= ? THEN 'LEASE_EXPIRED_MAX_ATTEMPTS'
                   ELSE last_error
                 END,
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_until = NULL
             WHERE status = 'pending' AND lease_until IS NOT NULL AND lease_until <= ?`,
          )
          .run(input.maxAttempts, input.maxAttempts, input.nowIso);

        const capped = Math.min(Math.max(input.limit, 1), 100);
        const due = ctx.sqlite
          .query<{ entity_key: string }, [string, string, number, number]>(
            `SELECT entity_key
             FROM pending_index_jobs
             WHERE status = 'pending'
               AND next_retry_at <= ?
               AND (lease_until IS NULL OR lease_until <= ?)
               AND attempts < ?
             ORDER BY next_retry_at ASC, enqueued_at ASC
             LIMIT ?`,
          )
          .all(input.nowIso, input.nowIso, input.maxAttempts, capped);

        const claim = ctx.sqlite.query<unknown, [string, string, string, string, string]>(
          `UPDATE pending_index_jobs
           SET attempts = attempts + 1,
               lease_owner = ?,
               lease_token = ?,
               lease_until = ?
           WHERE entity_key = ?
             AND status = 'pending'
             AND (lease_until IS NULL OR lease_until <= ?)`,
        );

        const claimed: PendingIndexJobRow[] = [];
        for (const row of due) {
          const leaseToken = randomUUID();
          const result = claim.run(
            input.leaseOwner,
            leaseToken,
            input.leaseUntilIso,
            row.entity_key,
            input.nowIso,
          );
          if (result.changes !== 1) continue;
          const job = readJob(row.entity_key);
          if (job) claimed.push(mapPendingIndexJobRow(job));
        }
        return claimed;
      });
    },

    /** Renews an active lease for the same `target_version`; zero writes when the claim drifted. */
    heartbeatPendingIndexJobLease(input: {
      readonly entityKey: string;
      readonly leaseToken: string;
      readonly targetVersion: number;
      readonly nowIso: string;
      readonly leaseUntilIso: string;
    }): Promise<boolean> {
      return syncToPromise(() => {
        const result = ctx.sqlite
          .query<unknown, [string, string, string, string, number]>(
            `UPDATE pending_index_jobs
             SET lease_until = ?
             WHERE entity_key = ?
               AND status = 'pending'
               AND lease_token = ?
               AND lease_until > ?
               AND target_version = ?`,
          )
          .run(
            input.leaseUntilIso,
            input.entityKey,
            input.leaseToken,
            input.nowIso,
            input.targetVersion,
          );
        return result.changes === 1;
      });
    },

    completePendingIndexJobIfLeaseMatches(
      input: CompletePendingIndexJobLeaseInput,
    ): Promise<CompletePendingIndexJobOutcome> {
      return ctx.tx.runAtomic(() => {
        const job = readJob(input.entityKey);
        if (!job) return "lease_expired";
        if (job.target_version !== input.targetVersion) return "stale_version";
        if (
          job.lease_token !== input.leaseToken ||
          job.lease_until === null ||
          job.lease_until <= input.nowIso
        ) {
          return "lease_expired";
        }

        const doc =
          job.entity_type === CORE_ENTITY_TYPES.byKey.Document
            ? readLiveDocument(job.workspace_id, job.entity_id)
            : null;

        const isInvalidDocument =
          job.entity_type === CORE_ENTITY_TYPES.byKey.Document &&
          (!doc ||
            doc.trashed_at !== null ||
            doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden ||
            doc.version !== input.targetVersion);

        if (isInvalidDocument || !input.ftsInput) {
          const deleted = ctx.sqlite
            .query<unknown, [string, number, string, string]>(
              `DELETE FROM pending_index_jobs
               WHERE entity_key = ? AND target_version = ? AND lease_token = ?
                 AND status = 'pending' AND lease_until > ?`,
            )
            .run(input.entityKey, input.targetVersion, input.leaseToken, input.nowIso);
          assertSingleRowChange(deleted.changes, "completePendingIndexJobIfLeaseMatches delete");
          if (
            doc &&
            (doc.trashed_at !== null ||
              doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden)
          ) {
            deleteEntitySearchIndexSync(ctx.sqlite, job.entity_type, job.entity_id);
          }
          return "stale_doc_removed";
        }

        const normalizedParams = {
          entityKey: input.entityKey,
          workspaceId: doc ? doc.workspace_id : input.ftsInput.workspaceId,
          entityType: input.ftsInput.entityType,
          entitySubtype: doc ? doc.kind : input.ftsInput.entitySubtype,
          entityId: input.ftsInput.entityId,
          scopeRootId: input.ftsInput.scopeRootId,
          projectId: input.ftsInput.projectId ?? null,
          spaceId: doc ? doc.space_id : input.ftsInput.spaceId,
          trustTier: doc ? doc.trust_tier : input.ftsInput.trustTier,
          trashedAt: null,
          updatedAt: doc ? doc.updated_at : input.ftsInput.updatedAt,
          title: doc ? doc.title : input.ftsInput.title,
          body: input.ftsInput.body,
        };
        upsertSearchIndexOnlySync(ctx.sqlite, normalizedParams);
        upsertFtsRowSync(ctx.sqlite, normalizedParams, input.precomputedTokens);
        const deleted = ctx.sqlite
          .query<unknown, [string, number, string, string]>(
            `DELETE FROM pending_index_jobs
             WHERE entity_key = ? AND target_version = ? AND lease_token = ?
               AND status = 'pending' AND lease_until > ?`,
          )
          .run(input.entityKey, input.targetVersion, input.leaseToken, input.nowIso);
        assertSingleRowChange(deleted.changes, "completePendingIndexJobIfLeaseMatches delete");
        return "completed";
      });
    },

    /**
     * Records a failed attempt without ever incrementing `attempts` (claim already did): the lease
     * is either released back to `pending` with a backoff, or the job becomes terminal `failed`.
     */
    failPendingIndexJobLease(
      input: FailPendingIndexJobLeaseInput,
    ): Promise<MarkPendingIndexJobFailedOutcome> {
      return ctx.tx.runAtomic(() => {
        const job = readJob(input.entityKey);
        if (!job) return "stale";
        if (job.target_version !== input.targetVersion) return "stale";
        if (
          job.lease_token !== input.leaseToken ||
          job.lease_until === null ||
          job.lease_until <= input.nowIso
        ) {
          return "stale";
        }
        const isTerminalFailure = job.attempts >= input.maxAttempts;
        const result = ctx.sqlite
          .query<unknown, [string, string, string, string, number, string, string]>(
            `UPDATE pending_index_jobs
             SET status = ?,
                 last_error = ?,
                 next_retry_at = ?,
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_until = NULL
             WHERE entity_key = ? AND target_version = ? AND lease_token = ?
               AND status = 'pending' AND lease_until > ?`,
          )
          .run(
            isTerminalFailure
              ? INDEX_JOB_STATUSES.byKey.Failed
              : INDEX_JOB_STATUSES.byKey.Pending,
            input.errorMessage.slice(0, MAX_LAST_ERROR_CHARS),
            input.nextRetryAt,
            input.entityKey,
            input.targetVersion,
            input.leaseToken,
            input.nowIso,
          );
        assertSingleRowChange(result.changes, "failPendingIndexJobLease");
        return isTerminalFailure ? "failed" : "retried";
      });
    },

    /**
     * Returns a claimed-but-never-started lease to `pending` without spending its `attempts` and
     * without writing `last_error`/backoff: a `pause()`/`stop()` must never punish a document a
     * worker never actually touched, and an immediate `resume()` must be able to re-claim it.
     */
    releaseUnstartedFtsJobLease(
      input: ReleaseUnstartedFtsJobLeaseInput,
    ): Promise<boolean> {
      return ctx.tx.runAtomic(() => {
        const result = ctx.sqlite
          .query<unknown, [string, string, number]>(
            `UPDATE pending_index_jobs
             SET lease_owner = NULL,
                 lease_token = NULL,
                 lease_until = NULL,
                 attempts = MAX(0, attempts - 1)
             WHERE entity_key = ? AND status = 'pending' AND lease_token = ? AND target_version = ?`,
          )
          .run(input.entityKey, input.leaseToken, input.targetVersion);
        return result.changes === 1;
      });
    },

    countPendingIndexJobs(workspaceId?: WorkspaceId): Promise<number> {
      return syncToPromise(() => {
        if (workspaceId) {
          const row = ctx.sqlite
            .query<{ cnt: number }, [string]>(
              "SELECT COUNT(*) AS cnt FROM pending_index_jobs WHERE workspace_id = ? AND status = 'pending'",
            )
            .get(workspaceId);
          return Number(row?.cnt ?? 0);
        }
        const row = ctx.sqlite
          .query<{ cnt: number }, []>(
            "SELECT COUNT(*) AS cnt FROM pending_index_jobs WHERE status = 'pending'",
          )
          .get();
        return Number(row?.cnt ?? 0);
      });
    },

    /** Workspace-scoped pending/failed FTS job counts for read-only runtime topology. */
    getPendingIndexJobStatusCounts(workspaceId: WorkspaceId): Promise<{
      readonly pending: number;
      readonly failed: number;
    }> {
      return syncToPromise(() => {
        const row = ctx.sqlite
          .query<{ pending: number | null; failed: number | null }, [string]>(
            `SELECT
               SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
               SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
             FROM pending_index_jobs
             WHERE workspace_id = ?`,
          )
          .get(workspaceId);
        return {
          pending: Number(row?.pending ?? 0),
          failed: Number(row?.failed ?? 0),
        };
      });
    },

    listPendingIndexDocumentKeysForScope(
      workspaceId: WorkspaceId,
      options: SearchFtsOptions = {},
      limit = DEFAULT_RYOW_PENDING_LIMIT,
    ): Promise<readonly string[]> {
      return syncToPromise(() =>
        listPendingIndexDocsForScopeSync(ctx, workspaceId, options, limit).map(
          (row) => row.entityKey,
        ),
      );
    },
  };
}
