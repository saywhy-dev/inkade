import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  SYNC_ENTITY_TYPES,
  type SyncChangelogOp,
  type SyncChecksumBucket,
  type SyncEntityType,
  type SyncMutationStatus,
  type SyncPullBucketFilter,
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
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { hydrateEntitiesForSyncSync } from "./sync-hydrate.ts";
import { ensureSyncWorkspaceStateSync, recordSyncChangeSync } from "./sync-tracker.ts";

function parseChangelogStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    // intentional-fallback: corrupt historical snapshot degrades to empty, and callers treat a
    // null snapshot column as "unknown" so scoped pulls still fail closed.
    return [];
  }
}

function buildScopeWhereSql(
  scope: SyncScopeFilter,
  tableAlias = "c",
): { readonly clauses: string[]; readonly params: (string | number)[] } {
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  // Exclude system_hidden documents / children
  clauses.push(`(${tableAlias}.visibility IS NULL OR ${tableAlias}.visibility IN ('user', 'tasks_inbox'))`);

  // Strict user_preferences principal isolation
  clauses.push(
    `(${tableAlias}.entity_type != 'user_preferences' OR ${tableAlias}.entity_id = ?)`,
  );
  params.push(scope.principalKey);

  // Space allowlist pushdown (for entities with space_id)
  if (scope.allowedSpaceIds !== "*") {
    if (scope.allowedSpaceIds.length === 0) {
      clauses.push(
        `(${tableAlias}.entity_type IN ('workspace', 'document_template', 'saved_view', 'workspace_tag', 'user_preferences', 'calendar_event', 'context_pack'))`,
      );
    } else {
      const ph = scope.allowedSpaceIds.map(() => "?").join(", ");
      clauses.push(
        `(${tableAlias}.space_id IS NULL OR ${tableAlias}.space_id IN (${ph}))`,
      );
      params.push(...scope.allowedSpaceIds);
      // Disallow unscoped orphan attachments / assets for restricted space tokens
      clauses.push(
        `(${tableAlias}.entity_type NOT IN ('attachment_meta', 'document_asset') OR ${tableAlias}.space_id IS NOT NULL)`,
      );
    }
  }

  // Document kind pushdown (only affects document + document-child rows where kind is set)
  if (scope.allowedKinds !== undefined) {
    if (scope.allowedKinds.length === 0) {
      clauses.push(`${tableAlias}.document_id IS NULL`);
    } else {
      const ph = scope.allowedKinds.map(() => "?").join(", ");
      clauses.push(`(${tableAlias}.kind IS NULL OR ${tableAlias}.kind IN (${ph}))`);
      params.push(...scope.allowedKinds);
    }
  }

  // Tag allowlist pushdown via EXISTS on document_tags + workspace_tag prefix matching
  if (scope.tagAllowlist !== undefined) {
    if (scope.tagAllowlist.length === 0) {
      clauses.push(
        `(${tableAlias}.document_id IS NULL AND ${tableAlias}.entity_type != 'workspace_tag')`,
      );
    } else {
      const ph = scope.tagAllowlist.map(() => "?").join(", ");
      const likeConds = scope.tagAllowlist.map(() => `${tableAlias}.entity_id LIKE ? ESCAPE '\\'`);
      const likeParams = scope.tagAllowlist.map((tag) => `${tag.replace(/[\\%_]/g, "\\$&")}/%`);
      clauses.push(
        `(${tableAlias}.entity_type != 'workspace_tag' OR ${tableAlias}.entity_id IN (${ph}) OR ${likeConds.join(" OR ")})`,
      );
      params.push(...scope.tagAllowlist, ...likeParams);
      clauses.push(
        `(${tableAlias}.document_id IS NULL OR EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${tableAlias}.document_id AND dt.tag IN (${ph})))`,
      );
      params.push(...scope.tagAllowlist);
    }
  }

  return { clauses, params };
}

/**
 * Indexed `(workspace_id, entity_type, entity_id)` primary-key lookup used by the legacy
 * bootstrap backfill. It selects only entities that have never been recorded in the sync
 * tracker, so boot-time seed checksums are preserved instead of suppressing the backfill.
 */
function missingChecksumClause(
  workspaceId: string,
  entityType: SyncEntityType,
  entityIdSql: string,
): { readonly sql: string; readonly params: readonly [string, SyncEntityType] } {
  return {
    sql: `NOT EXISTS (
      SELECT 1 FROM sync_entity_checksums c
      WHERE c.workspace_id = ? AND c.entity_type = ? AND c.entity_id = ${entityIdSql}
    )`,
    params: [workspaceId, entityType],
  };
}

export class SqliteSyncRepo implements SyncRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private readonly verifiedBackfillWorkspaces = new Set<string>();

  ensureWorkspaceState(workspaceId: string): Promise<SyncWorkspaceStateRecord> {
    return this.ctx.tx.runAtomic(() =>
      ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, nowIso()),
    );
  }

  getWorkspaceState(workspaceId: string): Promise<SyncWorkspaceStateRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.sqlite
        .query<
          {
            workspace_id: string;
            sync_epoch: string;
            current_seq: number;
            min_retained_seq: number;
            updated_at: string;
          },
          [string]
        >(
          `SELECT workspace_id, sync_epoch, current_seq, min_retained_seq, updated_at
           FROM sync_workspace_state
           WHERE workspace_id = ?`,
        )
        .get(workspaceId);
      if (!row) return null;
      return {
        workspaceId: row.workspace_id,
        syncEpoch: row.sync_epoch,
        currentSeq: Number(row.current_seq),
        minRetainedSeq: Number(row.min_retained_seq),
        updatedAt: row.updated_at,
      };
    });
  }

  bumpSyncEpoch(workspaceId: string): Promise<SyncWorkspaceStateRecord> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, ts);
      const nextEpoch = createClientDeterministicId(ID_PREFIXES.event);
      this.ctx.sqlite
        .query(
          `UPDATE sync_workspace_state
           SET sync_epoch = ?, updated_at = ?
           WHERE workspace_id = ?`,
        )
        .run(nextEpoch, ts, workspaceId);
      return ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, ts);
    });
  }

  setMinRetainedSeq(
    workspaceId: string,
    minRetainedSeq: number,
  ): Promise<SyncWorkspaceStateRecord> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, ts);
      this.ctx.sqlite
        .query(
          `UPDATE sync_workspace_state
           SET min_retained_seq = ?, updated_at = ?
           WHERE workspace_id = ?`,
        )
        .run(Math.max(0, Math.floor(minRetainedSeq)), ts, workspaceId);
      return ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, ts);
    });
  }

  recordChanges(
    workspaceId: string,
    entries: readonly SyncChangeRecordInput[],
  ): Promise<number> {
    return this.ctx.tx.runAtomic(() =>
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, entries),
    );
  }

  getAppliedMutation(
    workspaceId: string,
    clientId: string,
    mutationId: string,
  ): Promise<SyncAppliedMutationRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.sqlite
        .query<
          {
            workspace_id: string;
            client_id: string;
            mutation_id: string;
            client_seq: number;
            status: SyncMutationStatus;
            result_json: string;
            applied_at: string;
          },
          [string, string, string]
        >(
          `SELECT workspace_id, client_id, mutation_id, client_seq, status, result_json, applied_at
           FROM sync_applied_mutations
           WHERE workspace_id = ? AND client_id = ? AND mutation_id = ?`,
        )
        .get(workspaceId, clientId, mutationId);
      if (!row) return null;
      return {
        workspaceId: row.workspace_id,
        clientId: row.client_id,
        mutationId: row.mutation_id,
        clientSeq: Number(row.client_seq),
        status: row.status,
        resultJson: row.result_json,
        appliedAt: row.applied_at,
      };
    });
  }

  saveAppliedMutation(
    workspaceId: string,
    input: SaveSyncAppliedMutationInput,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      this.ctx.sqlite
        .query(
          `INSERT INTO sync_applied_mutations (
             workspace_id, client_id, mutation_id, client_seq, status, result_json, applied_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace_id, client_id, mutation_id)
           DO UPDATE SET
             status = excluded.status,
             result_json = excluded.result_json,
             applied_at = excluded.applied_at`,
        )
        .run(
          workspaceId,
          input.clientId,
          input.mutationId,
          input.clientSeq,
          input.status,
          input.resultJson,
          nowIso(),
        );
    });
  }

  pruneAppliedMutationsOlderThan(workspaceId: string, cutoffIso: string): Promise<number> {
    return this.ctx.tx.runAtomic(() => {
      const res = this.ctx.sqlite
        .query(
          `DELETE FROM sync_applied_mutations
           WHERE workspace_id = ? AND applied_at < ?`,
        )
        .run(workspaceId, cutoffIso);
      return Number(res.changes ?? 0);
    });
  }

  resolveClientAlias(
    workspaceId: string,
    clientId: string,
    entityType: SyncEntityType,
    clientEntityId: string,
  ): Promise<string | null> {
    return syncToPromise(() => {
      const row = this.ctx.sqlite
        .query<{ canonical_entity_id: string }, [string, string, string, string]>(
          `SELECT canonical_entity_id
           FROM sync_client_id_aliases
           WHERE workspace_id = ? AND client_id = ? AND entity_type = ? AND client_entity_id = ?`,
        )
        .get(workspaceId, clientId, entityType, clientEntityId);
      return row?.canonical_entity_id ?? null;
    });
  }

  listClientAliases(
    workspaceId: string,
    clientId: string,
  ): Promise<readonly SyncClientIdAliasRecord[]> {
    return syncToPromise(() => {
      const rows = this.ctx.sqlite
        .query<
          {
            workspace_id: string;
            client_id: string;
            entity_type: SyncEntityType;
            client_entity_id: string;
            canonical_entity_id: string;
            created_at: string;
          },
          [string, string]
        >(
          `SELECT workspace_id, client_id, entity_type, client_entity_id, canonical_entity_id, created_at
           FROM sync_client_id_aliases
           WHERE workspace_id = ? AND client_id = ?`,
        )
        .all(workspaceId, clientId);
      return rows.map((r) => ({
        workspaceId: r.workspace_id,
        clientId: r.client_id,
        entityType: r.entity_type,
        clientEntityId: r.client_entity_id,
        canonicalEntityId: r.canonical_entity_id,
        createdAt: r.created_at,
      }));
    });
  }

  upsertClientAlias(workspaceId: string, input: UpsertSyncClientAliasInput): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      this.ctx.sqlite
        .query(
          `INSERT INTO sync_client_id_aliases (
             workspace_id, client_id, entity_type, client_entity_id, canonical_entity_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace_id, client_id, entity_type, client_entity_id)
           DO UPDATE SET canonical_entity_id = excluded.canonical_entity_id`,
        )
        .run(
          workspaceId,
          input.clientId,
          input.entityType,
          input.clientEntityId,
          input.canonicalEntityId,
          nowIso(),
        );
    });
  }

  listChangelogSince(
    workspaceId: string,
    afterSeq: number,
    options?: {
      readonly limit?: number | undefined;
      readonly entityTypes?: readonly SyncEntityType[] | undefined;
    },
  ): Promise<readonly SyncChangelogRow[]> {
    return syncToPromise(() => {
      const limit = Math.max(1, Math.min(options?.limit ?? 500, 2000));
      const params: (string | number)[] = [workspaceId, afterSeq];
      let typeClause = "";
      if (options?.entityTypes && options.entityTypes.length > 0) {
        const ph = options.entityTypes.map(() => "?").join(", ");
        typeClause = `AND entity_type IN (${ph})`;
        params.push(...options.entityTypes);
      }
      params.push(limit);

      const rows = this.ctx.sqlite
        .query<
          {
            workspace_id: string;
            entity_type: SyncEntityType;
            entity_id: string;
            sync_seq: number;
            space_id: string | null;
            prev_space_id: string | null;
            prev_space_ids_json: string | null;
            prev_kind: string | null;
            prev_tags_json: string | null;
            op: SyncChangelogOp;
            occurred_at: string;
          },
          (string | number)[]
        >(
          `SELECT workspace_id, entity_type, entity_id, sync_seq, space_id, prev_space_id,
                  prev_space_ids_json, prev_kind, prev_tags_json, op, occurred_at
           FROM sync_changelog
           WHERE workspace_id = ? AND sync_seq > ? ${typeClause}
           ORDER BY sync_seq ASC
           LIMIT ?`,
        )
        .all(...params);

      return rows.map((r) => ({
        workspaceId: r.workspace_id,
        entityType: r.entity_type,
        entityId: r.entity_id,
        syncSeq: Number(r.sync_seq),
        spaceId: r.space_id,
        prevSpaceId: r.prev_space_id,
        prevSpaceIds: parseChangelogStringArray(r.prev_space_ids_json),
        prevKind: r.prev_kind,
        prevTags:
          r.prev_tags_json === null ? null : parseChangelogStringArray(r.prev_tags_json),
        op: r.op,
        occurredAt: r.occurred_at,
      }));
    });
  }

  getBootstrapSnapshot(
    workspaceId: string,
    scope: SyncScopeFilter,
    options: {
      readonly mode: "bootstrap_hot" | "bootstrap_full";
      readonly hotLimit?: number | undefined;
      readonly bucketFilter?: SyncPullBucketFilter | undefined;
    },
  ): Promise<SyncBootstrapSnapshotResult> {
    return this.ctx.tx.runAtomic(() => {
      this.backfillChecksumsIfEmptySync(workspaceId);
      const state = ensureSyncWorkspaceStateSync(this.ctx.sqlite, workspaceId, nowIso());

      if (options.bucketFilter) {
        const candidates = this.listEntityIdsInBucketsSync(
          workspaceId,
          scope,
          options.bucketFilter,
        );
        return { state, candidates };
      }

      const { clauses, params } = buildScopeWhereSql(scope, "c");

      if (options.mode === "bootstrap_hot") {
        const hotLimit = Math.max(1, Math.min(options.hotLimit ?? 100, 500));
        // Core non-document metadata + most recent hotLimit documents + their child entities.
        // A single query keeps the emitted order globally deterministic
        // (`entity_type ASC, entity_id ASC`) so bootstrap keyset pagination can resume from a
        // stable anchor after a plan-cache miss instead of re-applying a fragile numeric offset.
        const hotDocs = this.ctx.sqlite
          .query<{ id: string }, (string | number)[]>(
            `SELECT c.entity_id AS id
             FROM sync_entity_checksums c
             INNER JOIN documents d ON d.id = c.entity_id
             WHERE c.workspace_id = ? AND c.entity_type = 'document' AND ${clauses.join(" AND ")}
             ORDER BY d.pinned DESC, d.updated_at DESC
             LIMIT ?`,
          )
          .all(workspaceId, ...params, hotLimit);

        const hotDocIds = hotDocs.map((d) => d.id);
        const hotDocClause =
          hotDocIds.length > 0
            ? `(c.document_id IS NULL OR c.document_id IN (${hotDocIds.map(() => "?").join(", ")}))`
            : "c.document_id IS NULL";

        const hotRows = this.ctx.sqlite
          .query<
            {
              entity_type: SyncEntityType;
              entity_id: string;
              entity_seq: number;
              space_id: string | null;
              document_id: string | null;
            },
            (string | number)[]
          >(
            `SELECT c.entity_type, c.entity_id, c.entity_seq, c.space_id, c.document_id
             FROM sync_entity_checksums c
             WHERE c.workspace_id = ?
               AND ${hotDocClause}
               AND ${clauses.join(" AND ")}
             ORDER BY c.entity_type ASC, c.entity_id ASC`,
          )
          .all(workspaceId, ...hotDocIds, ...params);

        return {
          state,
          candidates: hotRows.map((r) => ({
            entityType: r.entity_type,
            entityId: r.entity_id,
            syncSeq: Number(r.entity_seq),
            spaceId: r.space_id,
            documentId: r.document_id,
          })),
        };
      }

      // Full bootstrap ordered deterministically by the stable `(entity_type, entity_id)` key so
      // keyset pagination never skips an entity when rows are re-sequenced mid-pagination.
      const allRows = this.ctx.sqlite
        .query<
          {
            entity_type: SyncEntityType;
            entity_id: string;
            entity_seq: number;
            space_id: string | null;
            document_id: string | null;
          },
          (string | number)[]
        >(
          `SELECT c.entity_type, c.entity_id, c.entity_seq, c.space_id, c.document_id
           FROM sync_entity_checksums c
           WHERE c.workspace_id = ? AND ${clauses.join(" AND ")}
           ORDER BY c.entity_type ASC, c.entity_id ASC`,
        )
        .all(workspaceId, ...params);

      return {
        state,
        candidates: allRows.map((r) => ({
          entityType: r.entity_type,
          entityId: r.entity_id,
          syncSeq: Number(r.entity_seq),
          spaceId: r.space_id,
          documentId: r.document_id,
        })),
      };
    });
  }

  listVisibleRootIds(
    workspaceId: string,
    scope: SyncScopeFilter,
  ): Promise<SyncVisibleRootIds> {
    return this.ctx.tx.runAtomic(() => {
      this.backfillChecksumsIfEmptySync(workspaceId);
      const { clauses, params } = buildScopeWhereSql(scope, "c");
      const rows = this.ctx.sqlite
        .query<{ entity_type: string; entity_id: string }, (string | number)[]>(
          `SELECT c.entity_type, c.entity_id
           FROM sync_entity_checksums c
           WHERE c.workspace_id = ?
             AND c.entity_type IN ('space', 'document')
             AND ${clauses.join(" AND ")}`,
        )
        .all(workspaceId, ...params);

      const spaceIds = rows
        .filter((r) => r.entity_type === "space")
        .map((r) => asSpaceId(r.entity_id));
      const documentIds = rows
        .filter((r) => r.entity_type === "document")
        .map((r) => asDocumentId(r.entity_id));
      return { spaceIds, documentIds };
    });
  }

  computeScopedChecksumBuckets(
    workspaceId: string,
    scope: SyncScopeFilter,
    entityTypes?: readonly SyncEntityType[],
  ): Promise<readonly SyncChecksumBucket[]> {
    return syncToPromise(() => {
      const types = entityTypes && entityTypes.length > 0 ? entityTypes : SYNC_ENTITY_TYPES;
      const { clauses, params } = buildScopeWhereSql(scope, "c");
      const typePh = types.map(() => "?").join(", ");

      const rows = this.ctx.sqlite
        .query<
          {
            entity_type: SyncEntityType;
            bucket: number;
            cnt: number;
            hi_sum: number;
            lo_sum: number;
          },
          (string | number)[]
        >(
          `SELECT c.entity_type, c.bucket, COUNT(*) AS cnt,
                  COALESCE(SUM(c.hash_hi), 0) AS hi_sum,
                  COALESCE(SUM(c.hash_lo), 0) AS lo_sum
           FROM sync_entity_checksums c
           WHERE c.workspace_id = ?
             AND c.entity_type IN (${typePh})
             AND ${clauses.join(" AND ")}
           GROUP BY c.entity_type, c.bucket
           ORDER BY c.entity_type ASC, c.bucket ASC`,
        )
        .all(workspaceId, ...types, ...params);

      return rows.map((r) => ({
        entityType: r.entity_type,
        bucket: Number(r.bucket),
        count: Number(r.cnt),
        hashHiSum: Number(r.hi_sum),
        hashLoSum: Number(r.lo_sum),
      }));
    });
  }

  private listEntityIdsInBucketsSync(
    workspaceId: string,
    scope: SyncScopeFilter,
    filter: SyncPullBucketFilter,
  ): SyncBootstrapCandidate[] {
    if (filter.buckets.length === 0) return [];
    const { clauses, params } = buildScopeWhereSql(scope, "c");
    const bucketPh = filter.buckets.map(() => "?").join(", ");
    const rows = this.ctx.sqlite
      .query<
        {
          entity_type: SyncEntityType;
          entity_id: string;
          entity_seq: number;
          space_id: string | null;
          document_id: string | null;
        },
        (string | number)[]
      >(
        `SELECT c.entity_type, c.entity_id, c.entity_seq, c.space_id, c.document_id
         FROM sync_entity_checksums c
         WHERE c.workspace_id = ?
           AND c.entity_type = ?
           AND c.bucket IN (${bucketPh})
           AND ${clauses.join(" AND ")}
         ORDER BY c.entity_type ASC, c.entity_id ASC`,
      )
      .all(workspaceId, filter.entityType, ...filter.buckets, ...params);

    return rows.map((r) => ({
      entityType: r.entity_type,
      entityId: r.entity_id,
      syncSeq: Number(r.entity_seq),
      spaceId: r.space_id,
      documentId: r.document_id,
    }));
  }

  listEntityIdsInBuckets(
    workspaceId: string,
    scope: SyncScopeFilter,
    filter: SyncPullBucketFilter,
  ): Promise<readonly SyncBootstrapCandidate[]> {
    return syncToPromise(() => this.listEntityIdsInBucketsSync(workspaceId, scope, filter));
  }

  getEntityChecksumSeq(
    workspaceId: string,
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<number | null> {
    return syncToPromise(() => {
      const row = this.ctx.sqlite
        .query<{ entity_seq: number }, [string, string, string]>(
          `SELECT entity_seq
           FROM sync_entity_checksums
           WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
        )
        .get(workspaceId, entityType, entityId);
      return row ? Number(row.entity_seq) : null;
    });
  }

  hydrateEntitiesForSync(
    workspaceId: string,
    scope: SyncScopeFilter,
    items: readonly {
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly syncSeq: number;
    }[],
  ): Promise<readonly SyncHydratedEntityItem[]> {
    return syncToPromise(() => hydrateEntitiesForSyncSync(this.ctx, workspaceId, scope, items));
  }

  private backfillChecksumsIfEmptySync(workspaceId: string): number {
    // Once a repo instance has verified a workspace there is no further work until a new boot.
    // Every domain write already goes through recordSyncChangeSync, so newly created entities
    // cannot be invisible to sync; this guard only exists for pre-0005 legacy rows.
    if (this.verifiedBackfillWorkspaces.has(workspaceId)) return 0;

    const ts = nowIso();
    const entries: SyncChangeRecordInput[] = [];

    const workspaceChecksum = missingChecksumClause(workspaceId, "workspace", "w.id");
    const ws = this.ctx.sqlite
      .query<{ id: string }, string[]>(
        `SELECT w.id FROM workspaces w
         WHERE w.id = ? AND ${workspaceChecksum.sql}`,
      )
      .get(workspaceId, ...workspaceChecksum.params);
    if (ws) entries.push({ entityType: "workspace", entityId: ws.id, op: "put", occurredAt: ts });

    const spaceChecksum = missingChecksumClause(workspaceId, "space", "s.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string }, string[]>(
        `SELECT s.id FROM spaces s WHERE s.workspace_id = ? AND ${spaceChecksum.sql}`,
      )
      .all(workspaceId, ...spaceChecksum.params)) {
      entries.push({ entityType: "space", entityId: r.id, op: "put", spaceId: r.id, occurredAt: ts });
    }

    const activeDocs = new Map<string, { spaceId: string; kind: string; visibility: string }>();
    for (const r of this.ctx.sqlite
      .query<
        { id: string; space_id: string; kind: string; visibility: string; missing: number },
        [string, string]
      >(
        `SELECT d.id, d.space_id, d.kind, d.visibility,
                CASE WHEN c.entity_id IS NULL THEN 1 ELSE 0 END AS missing
         FROM documents d
         LEFT JOIN sync_entity_checksums c
           ON c.workspace_id = ?
          AND c.entity_type = 'document'
          AND c.entity_id = d.id
         WHERE d.workspace_id = ?
           AND d.trashed_at IS NULL
           AND d.visibility IN ('user', 'tasks_inbox')`,
      )
      .all(workspaceId, workspaceId)) {
      activeDocs.set(r.id, { spaceId: r.space_id, kind: r.kind, visibility: r.visibility });
      if (r.missing !== 1) continue;
      entries.push({
        entityType: "document",
        entityId: r.id,
        op: "put",
        documentId: r.id,
        spaceId: r.space_id,
        kind: r.kind,
        visibility: r.visibility,
        occurredAt: ts,
      });
    }

    const outlineChecksum = missingChecksumClause(workspaceId, "outline_node", "n.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string; document_id: string }, string[]>(
        `SELECT n.id, n.document_id
         FROM outline_nodes n
         INNER JOIN documents d ON d.id = n.document_id
         WHERE d.workspace_id = ?
           AND d.trashed_at IS NULL
           AND d.visibility IN ('user', 'tasks_inbox')
           AND n.deleted_at IS NULL
           AND ${outlineChecksum.sql}`,
      )
      .all(workspaceId, ...outlineChecksum.params)) {
      const dm = activeDocs.get(r.document_id);
      if (!dm) continue;
      entries.push({
        entityType: "outline_node",
        entityId: r.id,
        op: "put",
        documentId: r.document_id,
        spaceId: dm.spaceId,
        kind: dm.kind,
        visibility: dm.visibility,
        occurredAt: ts,
      });
    }

    const highlightChecksum = missingChecksumClause(workspaceId, "document_highlight", "h.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string; document_id: string }, string[]>(
        `SELECT h.id, h.document_id
         FROM document_highlights h
         WHERE h.workspace_id = ? AND ${highlightChecksum.sql}`,
      )
      .all(workspaceId, ...highlightChecksum.params)) {
      const dm = activeDocs.get(r.document_id);
      if (!dm) continue;
      entries.push({
        entityType: "document_highlight",
        entityId: r.id,
        op: "put",
        documentId: r.document_id,
        spaceId: dm.spaceId,
        kind: dm.kind,
        visibility: dm.visibility,
        occurredAt: ts,
      });
    }

    const commentChecksum = missingChecksumClause(workspaceId, "highlight_comment", "hc.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string; document_id: string }, string[]>(
        `SELECT hc.id, hc.document_id
         FROM highlight_comments hc
         WHERE hc.workspace_id = ? AND ${commentChecksum.sql}`,
      )
      .all(workspaceId, ...commentChecksum.params)) {
      const dm = activeDocs.get(r.document_id);
      if (!dm) continue;
      entries.push({
        entityType: "highlight_comment",
        entityId: r.id,
        op: "put",
        documentId: r.document_id,
        spaceId: dm.spaceId,
        kind: dm.kind,
        visibility: dm.visibility,
        occurredAt: ts,
      });
    }

    const templateChecksum = missingChecksumClause(workspaceId, "document_template", "t.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string }, string[]>(
        `SELECT t.id FROM document_templates t
         WHERE t.workspace_id = ? AND ${templateChecksum.sql}`,
      )
      .all(workspaceId, ...templateChecksum.params)) {
      entries.push({ entityType: "document_template", entityId: r.id, op: "put", occurredAt: ts });
    }

    const savedViewChecksum = missingChecksumClause(workspaceId, "saved_view", "v.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string }, string[]>(
        `SELECT v.id FROM saved_views v
         WHERE v.workspace_id = ? AND ${savedViewChecksum.sql}`,
      )
      .all(workspaceId, ...savedViewChecksum.params)) {
      entries.push({ entityType: "saved_view", entityId: r.id, op: "put", occurredAt: ts });
    }

    const schemaChecksum = missingChecksumClause(workspaceId, "space_property_schema", "sps.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string; space_id: string | null }, string[]>(
        `SELECT sps.id, sps.space_id FROM space_property_schemas sps
         WHERE sps.workspace_id = ? AND ${schemaChecksum.sql}`,
      )
      .all(workspaceId, ...schemaChecksum.params)) {
      entries.push({
        entityType: "space_property_schema",
        entityId: r.id,
        op: "put",
        spaceId: r.space_id,
        occurredAt: ts,
      });
    }

    const preferenceChecksum = missingChecksumClause(workspaceId, "user_preferences", "up.principal_key");
    for (const r of this.ctx.sqlite
      .query<{ principal_key: string }, string[]>(
        `SELECT up.principal_key FROM user_preferences up
         WHERE up.workspace_id = ? AND ${preferenceChecksum.sql}`,
      )
      .all(workspaceId, ...preferenceChecksum.params)) {
      entries.push({
        entityType: "user_preferences",
        entityId: r.principal_key,
        op: "put",
        occurredAt: ts,
      });
    }

    const tagChecksum = missingChecksumClause(workspaceId, "workspace_tag", "wt.tag_key");
    for (const r of this.ctx.sqlite
      .query<{ tag_key: string }, string[]>(
        `SELECT wt.tag_key FROM workspace_tags wt
         WHERE wt.workspace_id = ? AND ${tagChecksum.sql}`,
      )
      .all(workspaceId, ...tagChecksum.params)) {
      entries.push({
        entityType: "workspace_tag",
        entityId: r.tag_key,
        op: "put",
        occurredAt: ts,
      });
    }

    const attachmentChecksum = missingChecksumClause(workspaceId, "attachment_meta", "a.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string; document_id: string | null }, string[]>(
        `SELECT a.id, a.document_id FROM attachments a
         WHERE a.workspace_id = ? AND ${attachmentChecksum.sql}`,
      )
      .all(workspaceId, ...attachmentChecksum.params)) {
      const dm = r.document_id ? activeDocs.get(r.document_id) : null;
      if (r.document_id && !dm) continue;
      entries.push({
        entityType: "attachment_meta",
        entityId: r.id,
        op: "put",
        documentId: r.document_id,
        spaceId: dm?.spaceId ?? null,
        kind: dm?.kind ?? null,
        visibility: dm?.visibility ?? null,
        occurredAt: ts,
      });
    }

    const assetChecksum = missingChecksumClause(workspaceId, "document_asset", "da.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string; companion_document_id: string | null }, string[]>(
        `SELECT da.id, da.companion_document_id FROM document_assets da
         WHERE da.workspace_id = ? AND ${assetChecksum.sql}`,
      )
      .all(workspaceId, ...assetChecksum.params)) {
      const dm = r.companion_document_id ? activeDocs.get(r.companion_document_id) : null;
      if (r.companion_document_id && !dm) continue;
      entries.push({
        entityType: "document_asset",
        entityId: r.id,
        op: "put",
        documentId: r.companion_document_id,
        spaceId: dm?.spaceId ?? null,
        kind: dm?.kind ?? null,
        visibility: dm?.visibility ?? null,
        occurredAt: ts,
      });
    }

    const artifactChecksum = missingChecksumClause(workspaceId, "document_artifact", "art.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string; document_id: string }, string[]>(
        `SELECT art.id, art.document_id FROM document_artifacts art
         WHERE art.workspace_id = ? AND art.deleted_at IS NULL AND ${artifactChecksum.sql}`,
      )
      .all(workspaceId, ...artifactChecksum.params)) {
      const dm = activeDocs.get(r.document_id);
      if (!dm) continue;
      entries.push({
        entityType: "document_artifact",
        entityId: r.id,
        op: "put",
        documentId: r.document_id,
        spaceId: dm.spaceId,
        kind: dm.kind,
        visibility: dm.visibility,
        occurredAt: ts,
      });
    }

    const bindingChecksum = missingChecksumClause(workspaceId, "thread_binding", "tb.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string; document_id: string }, string[]>(
        `SELECT tb.id, tb.document_id FROM ade_thread_bindings tb
         WHERE tb.workspace_id = ? AND ${bindingChecksum.sql}`,
      )
      .all(workspaceId, ...bindingChecksum.params)) {
      const dm = activeDocs.get(r.document_id);
      if (!dm) continue;
      entries.push({
        entityType: "thread_binding",
        entityId: r.id,
        op: "put",
        documentId: r.document_id,
        spaceId: dm.spaceId,
        kind: dm.kind,
        visibility: dm.visibility,
        occurredAt: ts,
      });
    }

    const calendarChecksum = missingChecksumClause(workspaceId, "calendar_event", "ce.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string }, string[]>(
        `SELECT ce.id FROM calendar_events_cache ce
         WHERE ce.workspace_id = ? AND ${calendarChecksum.sql}`,
      )
      .all(workspaceId, ...calendarChecksum.params)) {
      entries.push({ entityType: "calendar_event", entityId: r.id, op: "put", occurredAt: ts });
    }

    const contextPackChecksum = missingChecksumClause(workspaceId, "context_pack", "cp.id");
    for (const r of this.ctx.sqlite
      .query<{ id: string }, string[]>(
        `SELECT cp.id FROM context_packs cp
         WHERE cp.workspace_id = ? AND ${contextPackChecksum.sql}`,
      )
      .all(workspaceId, ...contextPackChecksum.params)) {
      entries.push({ entityType: "context_pack", entityId: r.id, op: "put", occurredAt: ts });
    }

    if (entries.length > 0) {
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, entries);
    }
    this.verifiedBackfillWorkspaces.add(workspaceId);
    return entries.length;
  }

  backfillChecksumsIfEmpty(workspaceId: string): Promise<number> {
    return this.ctx.tx.runAtomic(() => this.backfillChecksumsIfEmptySync(workspaceId));
  }
}
