import {
  asSpaceId,
  asWorkspaceId,
  createClientDeterministicId,
  CVR_ROOT_ENTITY_TYPES,
  ID_PREFIXES,
  SYNC_ENTITY_TYPES,
  type SyncChangelogOp,
  type SyncChecksumBucket,
  type SyncEntityType,
  type SyncMutationStatus,
  type SyncPullBucketFilter,
  type SyncPullCvrRootSlice,
  type WorkspaceId,
} from "@inkade/core";
import type {
  SaveSyncAppliedMutationInput,
  SyncAppliedMutationRecord,
  SyncBootstrapCandidate,
  SyncBootstrapSnapshotResult,
  SyncChangelogRow,
  SyncChangeRecordInput,
  SyncClientIdAliasRecord,
  SyncHydratedEntityItem,
  SyncRepo,
  SyncScopeFilter,
  SyncVisibleRootIds,
  SyncWorkspaceStateRecord,
  UpsertSyncClientAliasInput,
} from "../ports/sync.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { hydrateEntitiesForSyncSync } from "./sync-hydrate.ts";
import {
  reconcileSyncChecksumsSync,
  type SyncChecksumReconcileResult,
} from "./sync-hydrate-core.ts";
import { buildSyncScopeWhereSql } from "./sync-hydrate-scope.ts";
import { ensureSyncWorkspaceStateSync, recordSyncChangeSync } from "./sync-tracker.ts";

function parseChangelogStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    // intentional-fallback: corrupt historical snapshot degrades to empty while null signals unknown.
    return [];
  }
}

interface RawChecksumCandidateRow {
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly entity_seq: number;
  readonly scope_root_type: SyncEntityType;
  readonly scope_root_id: string;
  readonly space_id: string | null;
}

interface RawChangelogSqlRow {
  readonly workspace_id: string;
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly sync_seq: number;
  readonly scope_root_type: SyncEntityType;
  readonly scope_root_id: string;
  readonly space_id: string | null;
  readonly entity_subtype: string | null;
  readonly visibility: string | null;
  readonly prev_space_id: string | null;
  readonly prev_space_ids_json: string | null;
  readonly prev_subtypes_json: string | null;
  readonly prev_tags_json: string | null;
  readonly op: SyncChangelogOp;
  readonly occurred_at: string;
}

function mapCandidateRow(r: RawChecksumCandidateRow): SyncBootstrapCandidate {
  return {
    entityType: r.entity_type,
    entityId: r.entity_id,
    syncSeq: Number(r.entity_seq),
    scopeRootType: r.scope_root_type,
    scopeRootId: r.scope_root_id,
    spaceId: r.space_id ? asSpaceId(r.space_id) : null,
  };
}

export class SqliteSyncRepo implements SyncRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  ensureWorkspaceState(workspaceId: WorkspaceId): Promise<SyncWorkspaceStateRecord> {
    return this.ctx.tx.runAtomic(() => ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, nowIso()));
  }

  getWorkspaceState(workspaceId: WorkspaceId): Promise<SyncWorkspaceStateRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.sqlite
        .query<{ workspace_id: string; sync_epoch: string; current_seq: number; min_retained_seq: number; updated_at: string }, [string]>(
          `SELECT workspace_id, sync_epoch, current_seq, min_retained_seq, updated_at FROM sync_workspace_state WHERE workspace_id = ?`,
        )
        .get(workspaceId);
      if (!row) return null;
      return { workspaceId: asWorkspaceId(row.workspace_id), syncEpoch: row.sync_epoch, currentSeq: Number(row.current_seq), minRetainedSeq: Number(row.min_retained_seq), updatedAt: row.updated_at };
    });
  }

  bumpSyncEpoch(workspaceId: WorkspaceId): Promise<SyncWorkspaceStateRecord> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, ts);
      const nextEpoch = createClientDeterministicId(ID_PREFIXES.event);
      this.ctx.sqlite.query(`UPDATE sync_workspace_state SET sync_epoch = ?, updated_at = ? WHERE workspace_id = ?`).run(nextEpoch, ts, workspaceId);
      return ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, ts);
    });
  }

  setMinRetainedSeq(workspaceId: WorkspaceId, minRetainedSeq: number): Promise<SyncWorkspaceStateRecord> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, ts);
      this.ctx.sqlite.query(`UPDATE sync_workspace_state SET min_retained_seq = ?, updated_at = ? WHERE workspace_id = ?`).run(Math.max(0, Math.floor(minRetainedSeq)), ts, workspaceId);
      return ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, ts);
    });
  }

  recordChanges(workspaceId: WorkspaceId, entries: readonly SyncChangeRecordInput[]): Promise<number> {
    return this.ctx.tx.runAtomic(() => recordSyncChangeSync(this.ctx.sqlite, workspaceId, entries));
  }

  getAppliedMutation(workspaceId: WorkspaceId, clientId: string, mutationId: string): Promise<SyncAppliedMutationRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.sqlite
        .query<{ workspace_id: string; client_id: string; mutation_id: string; client_seq: number; status: SyncMutationStatus; result_json: string; applied_at: string }, [string, string, string]>(
          `SELECT workspace_id, client_id, mutation_id, client_seq, status, result_json, applied_at FROM sync_applied_mutations WHERE workspace_id = ? AND client_id = ? AND mutation_id = ?`,
        )
        .get(workspaceId, clientId, mutationId);
      if (!row) return null;
      return { workspaceId: asWorkspaceId(row.workspace_id), clientId: row.client_id, mutationId: row.mutation_id, clientSeq: Number(row.client_seq), status: row.status, resultJson: row.result_json, appliedAt: row.applied_at };
    });
  }

  saveAppliedMutation(workspaceId: WorkspaceId, input: SaveSyncAppliedMutationInput): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      this.ctx.sqlite
        .query(
          `INSERT INTO sync_applied_mutations (workspace_id, client_id, mutation_id, client_seq, status, result_json, applied_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id, client_id, mutation_id)
           DO UPDATE SET status = excluded.status, result_json = excluded.result_json, applied_at = excluded.applied_at`,
        )
        .run(workspaceId, input.clientId, input.mutationId, input.clientSeq, input.status, input.resultJson, nowIso());
    });
  }

  pruneAppliedMutationsOlderThan(workspaceId: WorkspaceId, cutoffIso: string): Promise<number> {
    return this.ctx.tx.runAtomic(() => Number(this.ctx.sqlite.query(`DELETE FROM sync_applied_mutations WHERE workspace_id = ? AND applied_at < ?`).run(workspaceId, cutoffIso).changes ?? 0));
  }

  resolveClientAlias(workspaceId: WorkspaceId, clientId: string, entityType: SyncEntityType, clientEntityId: string): Promise<string | null> {
    return syncToPromise(() =>
      this.ctx.sqlite
        .query<{ canonical_entity_id: string }, [string, string, string, string]>(
          `SELECT canonical_entity_id FROM sync_client_id_aliases WHERE workspace_id = ? AND client_id = ? AND entity_type = ? AND client_entity_id = ?`,
        )
        .get(workspaceId, clientId, entityType, clientEntityId)?.canonical_entity_id ?? null,
    );
  }

  listClientAliases(workspaceId: WorkspaceId, clientId: string): Promise<readonly SyncClientIdAliasRecord[]> {
    return syncToPromise(() =>
      this.ctx.sqlite
        .query<{ workspace_id: string; client_id: string; entity_type: SyncEntityType; client_entity_id: string; canonical_entity_id: string; created_at: string }, [string, string]>(
          `SELECT workspace_id, client_id, entity_type, client_entity_id, canonical_entity_id, created_at FROM sync_client_id_aliases WHERE workspace_id = ? AND client_id = ?`,
        )
        .all(workspaceId, clientId)
        .map((r) => ({ workspaceId: asWorkspaceId(r.workspace_id), clientId: r.client_id, entityType: r.entity_type, clientEntityId: r.client_entity_id, canonicalEntityId: r.canonical_entity_id, createdAt: r.created_at })),
    );
  }

  upsertClientAlias(workspaceId: WorkspaceId, input: UpsertSyncClientAliasInput): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      this.ctx.sqlite
        .query(
          `INSERT INTO sync_client_id_aliases (workspace_id, client_id, entity_type, client_entity_id, canonical_entity_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id, client_id, entity_type, client_entity_id)
           DO UPDATE SET canonical_entity_id = excluded.canonical_entity_id`,
        )
        .run(workspaceId, input.clientId, input.entityType, input.clientEntityId, input.canonicalEntityId, nowIso());
    });
  }

  listChangelogSince(
    workspaceId: WorkspaceId,
    afterSeq: number,
    options?: { readonly limit?: number | undefined; readonly entityTypes?: readonly SyncEntityType[] | undefined },
  ): Promise<readonly SyncChangelogRow[]> {
    return syncToPromise(() => {
      const limit = Math.max(1, Math.min(options?.limit ?? 500, 2000));
      const params: (string | number)[] = [workspaceId, afterSeq];
      const typeClause =
        options?.entityTypes && options.entityTypes.length > 0
          ? (() => {
              params.push(...options.entityTypes);
              return `AND entity_type IN (${options.entityTypes.map(() => "?").join(", ")})`;
            })()
          : "";
      params.push(limit);

      const rows = this.ctx.sqlite
        .query<RawChangelogSqlRow, (string | number)[]>(
          `SELECT workspace_id, entity_type, entity_id, sync_seq, scope_root_type, scope_root_id,
                  space_id, entity_subtype, visibility, prev_space_id, prev_space_ids_json,
                  prev_subtypes_json, prev_tags_json, op, occurred_at
           FROM sync_changelog WHERE workspace_id = ? AND sync_seq > ? ${typeClause}
           ORDER BY sync_seq ASC LIMIT ?`,
        )
        .all(...params);

      return rows.map((r) => ({
        workspaceId: asWorkspaceId(r.workspace_id),
        entityType: r.entity_type,
        entityId: r.entity_id,
        syncSeq: Number(r.sync_seq),
        scopeRootType: r.scope_root_type,
        scopeRootId: r.scope_root_id,
        spaceId: r.space_id ? asSpaceId(r.space_id) : null,
        entitySubtype: r.entity_subtype,
        visibility: r.visibility,
        prevSpaceId: r.prev_space_id ? asSpaceId(r.prev_space_id) : null,
        prevSpaceIds: parseChangelogStringArray(r.prev_space_ids_json).map(asSpaceId),
        prevSubtypes: parseChangelogStringArray(r.prev_subtypes_json),
        prevTags: r.prev_tags_json === null ? [] : parseChangelogStringArray(r.prev_tags_json),
        op: r.op,
        occurredAt: r.occurred_at,
      }));
    });
  }

  getBootstrapSnapshot(
    workspaceId: WorkspaceId,
    scope: SyncScopeFilter,
    options: { readonly mode: "bootstrap_hot" | "bootstrap_full"; readonly hotLimit?: number | undefined; readonly bucketFilter?: SyncPullBucketFilter | undefined },
  ): Promise<SyncBootstrapSnapshotResult> {
    return this.ctx.tx.runAtomic(() => {
      this.runChecksumReconcileSync(workspaceId);
      const state = ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, nowIso());
      if (options.bucketFilter) return { state, candidates: this.listEntityIdsInBucketsSync(workspaceId, scope, options.bucketFilter) };

      const { clauses, params } = buildSyncScopeWhereSql(scope, "c");
      if (options.mode === "bootstrap_hot") {
        const hotLimit = Math.max(1, Math.min(options.hotLimit ?? 100, 500));
        const hotDocIds = this.ctx.sqlite
          .query<{ id: string }, (string | number)[]>(
            `SELECT c.entity_id AS id FROM sync_entity_checksums c INNER JOIN documents d ON d.id = c.entity_id
             WHERE c.workspace_id = ? AND c.entity_type = 'document' AND ${clauses.join(" AND ")}
             ORDER BY d.pinned DESC, d.updated_at DESC LIMIT ?`,
          )
          .all(workspaceId, ...params, hotLimit)
          .map((d) => d.id);
        const hotDocClause =
          hotDocIds.length > 0 ? `(c.scope_root_type != 'document' OR c.scope_root_id IN (${hotDocIds.map(() => "?").join(", ")}))` : "c.scope_root_type != 'document'";
        const hotRows = this.ctx.sqlite
          .query<RawChecksumCandidateRow, (string | number)[]>(
            `SELECT c.entity_type, c.entity_id, c.entity_seq, c.scope_root_type, c.scope_root_id, c.space_id
             FROM sync_entity_checksums c WHERE c.workspace_id = ? AND ${hotDocClause} AND ${clauses.join(" AND ")}
             ORDER BY c.entity_type ASC, c.entity_id ASC`,
          )
          .all(workspaceId, ...hotDocIds, ...params);
        return { state, candidates: hotRows.map(mapCandidateRow) };
      }

      const allRows = this.ctx.sqlite
        .query<RawChecksumCandidateRow, (string | number)[]>(
          `SELECT c.entity_type, c.entity_id, c.entity_seq, c.scope_root_type, c.scope_root_id, c.space_id
           FROM sync_entity_checksums c WHERE c.workspace_id = ? AND ${clauses.join(" AND ")} ORDER BY c.entity_type ASC, c.entity_id ASC`,
        )
        .all(workspaceId, ...params);
      return { state, candidates: allRows.map(mapCandidateRow) };
    });
  }

  listVisibleRootIds(workspaceId: WorkspaceId, scope: SyncScopeFilter): Promise<SyncVisibleRootIds> {
    return this.ctx.tx.runAtomic(() => {
      this.runChecksumReconcileSync(workspaceId);
      const { clauses, params } = buildSyncScopeWhereSql(scope, "c");
      const rootPh = CVR_ROOT_ENTITY_TYPES.map(() => "?").join(", ");
      const rows = this.ctx.sqlite
        .query<{ entity_type: SyncEntityType; entity_id: string }, (string | number)[]>(
          `SELECT c.entity_type, c.entity_id FROM sync_entity_checksums c
           WHERE c.workspace_id = ? AND c.entity_type IN (${rootPh}) AND ${clauses.join(" AND ")}
           ORDER BY c.entity_type ASC, c.entity_id ASC`,
        )
        .all(workspaceId, ...CVR_ROOT_ENTITY_TYPES, ...params);

      const byType = new Map<SyncEntityType, string[]>(CVR_ROOT_ENTITY_TYPES.map((t) => [t, []]));
      for (const row of rows) byType.get(row.entity_type)?.push(row.entity_id);
      const roots: SyncPullCvrRootSlice[] = CVR_ROOT_ENTITY_TYPES.map((entityType) => ({ entityType, entityIds: byType.get(entityType) ?? [] }));
      return { spaceIds: (byType.get("space") ?? []).map(asSpaceId), roots };
    });
  }

  computeScopedChecksumBuckets(workspaceId: WorkspaceId, scope: SyncScopeFilter, entityTypes?: readonly SyncEntityType[]): Promise<readonly SyncChecksumBucket[]> {
    return syncToPromise(() => {
      const types = entityTypes && entityTypes.length > 0 ? entityTypes : SYNC_ENTITY_TYPES;
      const { clauses, params } = buildSyncScopeWhereSql(scope, "c");
      const typePh = types.map(() => "?").join(", ");
      return this.ctx.sqlite
        .query<{ entity_type: SyncEntityType; bucket: number; cnt: number; hi_sum: number; lo_sum: number }, (string | number)[]>(
          `SELECT c.entity_type, c.bucket, COUNT(*) AS cnt, COALESCE(SUM(c.hash_hi), 0) AS hi_sum, COALESCE(SUM(c.hash_lo), 0) AS lo_sum
           FROM sync_entity_checksums c WHERE c.workspace_id = ? AND c.entity_type IN (${typePh}) AND ${clauses.join(" AND ")}
           GROUP BY c.entity_type, c.bucket ORDER BY c.entity_type ASC, c.bucket ASC`,
        )
        .all(workspaceId, ...types, ...params)
        .map((r) => ({ entityType: r.entity_type, bucket: Number(r.bucket), count: Number(r.cnt), hashHiSum: Number(r.hi_sum), hashLoSum: Number(r.lo_sum) }));
    });
  }

  private listEntityIdsInBucketsSync(workspaceId: WorkspaceId, scope: SyncScopeFilter, filter: SyncPullBucketFilter): SyncBootstrapCandidate[] {
    if (filter.buckets.length === 0) return [];
    const { clauses, params } = buildSyncScopeWhereSql(scope, "c");
    const bucketPh = filter.buckets.map(() => "?").join(", ");
    return this.ctx.sqlite
      .query<RawChecksumCandidateRow, (string | number)[]>(
        `SELECT c.entity_type, c.entity_id, c.entity_seq, c.scope_root_type, c.scope_root_id, c.space_id
         FROM sync_entity_checksums c WHERE c.workspace_id = ? AND c.entity_type = ? AND c.bucket IN (${bucketPh}) AND ${clauses.join(" AND ")}
         ORDER BY c.entity_type ASC, c.entity_id ASC`,
      )
      .all(workspaceId, filter.entityType, ...filter.buckets, ...params)
      .map(mapCandidateRow);
  }

  listEntityIdsInBuckets(workspaceId: WorkspaceId, scope: SyncScopeFilter, filter: SyncPullBucketFilter): Promise<readonly SyncBootstrapCandidate[]> {
    return syncToPromise(() => this.listEntityIdsInBucketsSync(workspaceId, scope, filter));
  }

  getEntityChecksumSeq(workspaceId: WorkspaceId, entityType: SyncEntityType, entityId: string): Promise<number | null> {
    return syncToPromise(() => {
      const row = this.ctx.sqlite.query<{ entity_seq: number }, [string, string, string]>(`SELECT entity_seq FROM sync_entity_checksums WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`).get(workspaceId, entityType, entityId);
      return row ? Number(row.entity_seq) : null;
    });
  }

  hydrateEntitiesForSync(workspaceId: WorkspaceId, scope: SyncScopeFilter, items: readonly { readonly entityType: SyncEntityType; readonly entityId: string; readonly syncSeq: number }[]): Promise<readonly SyncHydratedEntityItem[]> {
    return syncToPromise(() => hydrateEntitiesForSyncSync(this.ctx, workspaceId, scope, items));
  }

  private runChecksumReconcileSync(workspaceId: WorkspaceId): SyncChecksumReconcileResult {
    return reconcileSyncChecksumsSync(this.ctx.sqlite, workspaceId);
  }

  /** Idempotent per-workspace diff repair: re-index missing rows and drop ghost checksums. */
  reconcileWorkspaceChecksums(workspaceId: WorkspaceId): Promise<SyncChecksumReconcileResult> {
    return this.ctx.tx.runAtomic(() => this.runChecksumReconcileSync(workspaceId));
  }

  backfillChecksumsIfEmpty(workspaceId: WorkspaceId): Promise<number> {
    return this.ctx.tx.runAtomic(() => this.runChecksumReconcileSync(workspaceId).added);
  }
}

export function createSqliteSyncRepo(ctx: SqliteRepoContext): SyncRepo {
  return new SqliteSyncRepo(ctx);
}
