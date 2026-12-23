import {
  asDocumentId,
  asSpaceId,
  DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES,
  DOCUMENT_KINDS,
  parseJsonWithSchema,
  STORAGE_BUCKET_KEYS,
  stringArraySchema,
  WORKFLOW_STATE_CATEGORIES,
  type ContentTrustTier,
  type DocumentKind,
  type EntityType,
  type StorageBucketsResponse,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { buildSqlEntityScopePushdown } from "../../scope-pushdown.ts";
import type { GetStorageBucketsOptions, WorkspaceAttentionItemRow, WorkspaceSummaryDocFilter, WorkspaceSummaryDocRow } from "./types.ts";

interface BucketTotalsInput {
  readonly articleCount: number;
  readonly outlineCount: number;
  readonly clipCount: number;
  readonly trashedDocumentCount: number;
  readonly indexedCount: number;
  readonly attachmentCount: number;
  readonly articleBytes: number;
  readonly outlineBytes: number;
  readonly clipBytes: number;
  readonly embeddingBytes: number;
  readonly attachmentBytes: number;
  readonly quotaLimitBytes: number;
}

function buildStorageBucketsResponse(input: BucketTotalsInput): StorageBucketsResponse {
  const totalDocumentCount = input.articleCount + input.outlineCount + input.clipCount;
  const contentBytes = input.articleBytes + input.outlineBytes + input.clipBytes;
  const totalUsedBytes = input.attachmentBytes + contentBytes;
  const usedRatio = input.quotaLimitBytes > 0 ? Math.min(1, totalUsedBytes / input.quotaLimitBytes) : 0;
  const remainingPercent = Math.max(0, Math.min(100, Number(((1 - usedRatio) * 100).toFixed(2))));
  return {
    articleCount: input.articleCount,
    outlineCount: input.outlineCount,
    clipCount: input.clipCount,
    totalDocumentCount,
    trashedDocumentCount: input.trashedDocumentCount,
    indexedCount: input.indexedCount,
    attachmentCount: input.attachmentCount,
    attachmentBytes: input.attachmentBytes,
    contentBytes,
    totalUsedBytes,
    quotaLimitBytes: input.quotaLimitBytes,
    usedRatio,
    remainingPercent,
    buckets: [
      { key: STORAGE_BUCKET_KEYS.byKey.Articles, count: input.articleCount, bytes: input.articleBytes },
      { key: STORAGE_BUCKET_KEYS.byKey.Outlines, count: input.outlineCount, bytes: input.outlineBytes },
      { key: STORAGE_BUCKET_KEYS.byKey.Clips, count: input.clipCount, bytes: input.clipBytes },
      { key: STORAGE_BUCKET_KEYS.byKey.Embeddings, count: input.indexedCount, bytes: input.embeddingBytes },
      { key: STORAGE_BUCKET_KEYS.byKey.Attachments, count: input.attachmentCount, bytes: input.attachmentBytes },
    ],
  };
}
function queryDocAndOutlineTotalsSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, visibleJson: string | null) {
    const docFilterSql = visibleJson !== null ? " AND id IN (SELECT value FROM json_each(?))" : "";
    const docParams = visibleJson !== null ? [workspaceId, visibleJson] : [workspaceId];
    const docGroups = ctx.sqlite
      .query<{ kind: DocumentKind; isTrashed: number; docCount: number; mdBytes: number }, Array<string>>(
        `SELECT kind AS kind, CASE WHEN trashed_at IS NOT NULL THEN 1 ELSE 0 END AS isTrashed,
                COUNT(*) AS docCount, COALESCE(SUM(length(CAST(content_markdown AS BLOB))), 0) AS mdBytes
         FROM documents WHERE workspace_id = ?${docFilterSql}
         GROUP BY kind, isTrashed`,
      )
      .all(...docParams);

    let articleCount = 0;
    let outlineCount = 0;
    let clipCount = 0;
    let trashedDocumentCount = 0;
    let articleBytes = 0;
    let clipBytes = 0;
    for (const group of docGroups) {
      const count = Number(group.docCount ?? 0);
      const bytes = Number(group.mdBytes ?? 0);
      if (Number(group.isTrashed) === 1) {
        trashedDocumentCount += count;
        continue;
      }
      if (group.kind === DOCUMENT_KINDS.byKey.Article) {
        articleCount += count;
        articleBytes += bytes;
      } else if (group.kind === DOCUMENT_KINDS.byKey.Outline) {
        outlineCount += count;
      } else if (group.kind === DOCUMENT_KINDS.byKey.Clip) {
        clipCount += count;
        clipBytes += bytes;
      }
    }

    let outlineBytes = 0;
    if (outlineCount > 0) {
      const outlineFilterSql = visibleJson !== null ? " AND d.id IN (SELECT value FROM json_each(?))" : "";
      const outlineRow = ctx.sqlite
        .query<{ totalBytes: number }, Array<string>>(
          `SELECT COALESCE(SUM(length(CAST(o.content_markdown AS BLOB)) + length(CAST(o.note_markdown AS BLOB))), 0) AS totalBytes
           FROM outline_nodes o INNER JOIN documents d ON d.id = o.document_id
           WHERE d.workspace_id = ? AND d.kind = 'outline' AND d.trashed_at IS NULL AND o.deleted_at IS NULL${outlineFilterSql}`,
        )
        .get(...docParams);
      outlineBytes = Number(outlineRow?.totalBytes ?? 0);
    }
    return { articleCount, outlineCount, clipCount, trashedDocumentCount, articleBytes, outlineBytes, clipBytes, docParams };
}

function computeStorageBucketsSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, options?: GetStorageBucketsOptions): StorageBucketsResponse {
    const visibleIds = options?.visibleDocumentIds ?? "*";
    const quotaLimitBytes = options?.quotaLimitBytes ?? DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES;
    if (visibleIds !== "*" && visibleIds.size === 0) {
      return buildStorageBucketsResponse({
        articleCount: 0, outlineCount: 0, clipCount: 0, trashedDocumentCount: 0,
        indexedCount: 0, attachmentCount: 0, articleBytes: 0, outlineBytes: 0,
        clipBytes: 0, embeddingBytes: 0, attachmentBytes: 0, quotaLimitBytes,
      });
    }

    const visibleJson = visibleIds === "*" ? null : JSON.stringify([...visibleIds]);
    const docTotals = queryDocAndOutlineTotalsSync(ctx, workspaceId, visibleJson);
    const embFilterSql = visibleJson !== null ? " AND ec.entity_type = 'document' AND ec.entity_id IN (SELECT value FROM json_each(?))" : "";
    const embRow = ctx.sqlite
      .query<{ indexedCount: number; embBytes: number }, Array<string>>(
        `SELECT COUNT(DISTINCT ec.entity_type || ':' || ec.entity_id) AS indexedCount, COALESCE(SUM(length(ce.vector_blob)), 0) AS embBytes
         FROM chunk_embeddings ce INNER JOIN entity_chunks ec ON ce.chunk_id = ec.id
         WHERE ce.workspace_id = ? AND ec.trashed_at IS NULL${embFilterSql}`,
      )
      .get(...docTotals.docParams);

    const attRow = visibleJson === null
      ? ctx.sqlite.query<{ attCount: number; attBytes: number }, [string]>(
          `SELECT COUNT(*) AS attCount, COALESCE(SUM(byte_size), 0) AS attBytes FROM blobs WHERE workspace_id = ? AND deleted_at IS NULL`,
        ).get(workspaceId)
      : ctx.sqlite.query<{ attCount: number; attBytes: number }, [string, string, string]>(
          `SELECT COUNT(*) AS attCount, COALESCE(SUM(a.byte_size), 0) AS attBytes FROM blobs a
           WHERE a.workspace_id = ? AND a.deleted_at IS NULL AND a.id IN (
             SELECT DISTINCT ea.blob_id FROM object_blobs ea
             WHERE ea.workspace_id = ? AND ea.deleted_at IS NULL AND ea.object_type = 'document'
               AND ea.object_id IN (SELECT value FROM json_each(?)))`,
        ).get(workspaceId, workspaceId, visibleJson);

    return buildStorageBucketsResponse({
      articleCount: docTotals.articleCount,
      outlineCount: docTotals.outlineCount,
      clipCount: docTotals.clipCount,
      trashedDocumentCount: docTotals.trashedDocumentCount,
      indexedCount: Number(embRow?.indexedCount ?? 0),
      attachmentCount: Number(attRow?.attCount ?? 0),
      articleBytes: docTotals.articleBytes,
      outlineBytes: docTotals.outlineBytes,
      clipBytes: docTotals.clipBytes,
      embeddingBytes: Number(embRow?.embBytes ?? 0),
      attachmentBytes: Number(attRow?.attBytes ?? 0),
      quotaLimitBytes,
    });
}

export function createStorageStatsOps(ctx: SqliteRepoContext) {
  return {
  getStorageBuckets(
    workspaceId: WorkspaceId,
    options?: GetStorageBucketsOptions,
  ): Promise<StorageBucketsResponse> {
    return syncToPromise(() => computeStorageBucketsSync(ctx, workspaceId, options));
  },

  getWorkspaceSummaryDocuments(
    workspaceId: WorkspaceId,
    filter?: WorkspaceSummaryDocFilter,
  ): Promise<readonly WorkspaceSummaryDocRow[]> {
    return syncToPromise(() => {
      const whereClauses: string[] = [
        "d.workspace_id = ?",
        "d.trashed_at IS NULL",
      ];
      const params: Array<string | number> = [workspaceId];

      const scopeOk = buildSqlEntityScopePushdown(
        whereClauses,
        params,
        ["document"],
        {
          spaceIds: filter?.spaceIds,
          entitySubtypes: filter?.entitySubtypes,
          allowedEntityTypes: filter?.allowedEntityTypes,
          allowedTrustTiers: filter?.allowedTrustTiers,
          tagAllowlist: filter?.tagAllowlist,
        },
        {
          workspaceIdExpr: "d.workspace_id",
          entityIdExpr: "d.id",
          spaceIdCol: "d.space_id",
          fixedEntityType: CORE_ENTITY_TYPES.byKey.Document,
          entitySubtypeCol: "d.kind",
          visibilityCol: "d.visibility",
          trustTierCol: "d.trust_tier",
        },
      );
      if (!scopeOk) return [];

      const rows = ctx.sqlite
        .query<{
          id: string;
          spaceId: string;
          kind: DocumentKind;
          title: string;
          pinned: number;
          trustTier: ContentTrustTier;
          dailyDate: string | null;
          unreadAgentUpdate: number;
          tagsJson: string;
          nodeCount: number;
          updatedAt: string;
        }, Array<string | number>>(
          `SELECT
             d.id AS id,
             d.space_id AS spaceId,
             d.kind AS kind,
             d.title AS title,
             d.pinned AS pinned,
             d.trust_tier AS trustTier,
             d.daily_date AS dailyDate,
             d.unread_agent_update AS unreadAgentUpdate,
             d.updated_at AS updatedAt,
             COALESCE((
               SELECT json_group_array(et.tag_key)
               FROM entity_tags et
               WHERE et.workspace_id = d.workspace_id
                 AND et.entity_type = 'document'
                 AND et.entity_id = d.id
                 AND et.deleted_at IS NULL
             ), '[]') AS tagsJson,
             COALESCE((
               SELECT COUNT(*) FROM outline_nodes n
               WHERE n.document_id = d.id AND n.deleted_at IS NULL
             ), 0) AS nodeCount
           FROM documents d
           WHERE ${whereClauses.join(" AND ")}`,
        )
        .all(...params);

      return rows.map((row) => ({
        id: asDocumentId(row.id),
        spaceId: asSpaceId(row.spaceId),
        kind: row.kind,
        title: row.title,
        pinned: Boolean(row.pinned),
        trustTier: row.trustTier,
        dailyDate: row.dailyDate,
        unreadAgentUpdate: Boolean(row.unreadAgentUpdate),
        tags: parseJsonWithSchema(row.tagsJson, stringArraySchema, []),
        nodeCount: Number(row.nodeCount ?? 0),
        updatedAt: row.updatedAt,
      }));
    });
  },

  getWorkspaceAttentionItems(workspaceId: WorkspaceId): Promise<readonly WorkspaceAttentionItemRow[]> {
    return syncToPromise(() => {
      const rows = ctx.sqlite
        .query<{
          itemType: "binding" | "briefing";
          targetType: EntityType | null;
          targetId: string | null;
          status: string;
          unreadResult: number;
          hasPendingApproval: number;
        }, [string, string]>(
          `SELECT
             'binding' AS itemType,
             target_type AS targetType,
             target_id AS targetId,
             status,
             unread_result AS unreadResult,
             CASE
               WHEN pending_approval_json IS NOT NULL
                 AND json_extract(pending_approval_json, '$.decision') IS NULL
               THEN 1
               ELSE 0
             END AS hasPendingApproval
           FROM ade_thread_bindings
           WHERE workspace_id = ?
           UNION ALL
           SELECT
             'briefing' AS itemType,
             CASE WHEN document_id IS NOT NULL THEN 'document' ELSE NULL END AS targetType,
             document_id AS targetId,
             status,
             0 AS unreadResult,
             0 AS hasPendingApproval
           FROM agent_briefing_runs
           WHERE workspace_id = ? AND status = 'failed' AND dismissed_at IS NULL`,
        )
        .all(workspaceId, workspaceId);

      return rows.map((row) => ({
        itemType: row.itemType,
        target:
          row.targetType && row.targetId
            ? { entityType: row.targetType, entityId: row.targetId }
            : null,
        status: row.status,
        unreadResult: Boolean(row.unreadResult),
        hasPendingApproval: Boolean(row.hasPendingApproval),
      }));
    });
  },

  countOpenTasksByWorkspace(
    workspaceId: WorkspaceId,
    filter?: {
      readonly spaceIds?: readonly string[] | undefined;
      readonly tagAllowlist?: readonly string[] | undefined;
      readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
    },
  ): Promise<number> {
    return syncToPromise(() => {
      const openCategories = [
        WORKFLOW_STATE_CATEGORIES.byKey.Triage,
        WORKFLOW_STATE_CATEGORIES.byKey.Backlog,
        WORKFLOW_STATE_CATEGORIES.byKey.Unstarted,
        WORKFLOW_STATE_CATEGORIES.byKey.Started,
      ] as const;
      const whereClauses: string[] = [
        "t.workspace_id = ?",
        "t.trashed_at IS NULL",
        `ws.category IN (${openCategories.map(() => "?").join(", ")})`,
      ];
      const params: Array<string | number> = [workspaceId, ...openCategories];

      const scopeOk = buildSqlEntityScopePushdown(
        whereClauses,
        params,
        ["task"],
        {
          spaceIds: filter?.spaceIds,
          tagAllowlist: filter?.tagAllowlist,
          allowedTrustTiers: filter?.allowedTrustTiers,
        },
        {
          workspaceIdExpr: "t.workspace_id",
          entityIdExpr: "t.id",
          spaceIdCol: "t.space_id",
          fixedEntityType: CORE_ENTITY_TYPES.byKey.Task,
          trustTierCol: "t.trust_tier",
        },
      );
      if (!scopeOk) return 0;

      const row = ctx.sqlite
        .query<{ cnt: number }, Array<string | number>>(
          `SELECT COUNT(*) AS cnt
           FROM tasks t
           INNER JOIN workflow_states ws ON ws.id = t.status_id
           WHERE ${whereClauses.join(" AND ")}`,
        )
        .get(...params);
      return Number(row?.cnt ?? 0);
    });
  },
  };
}
