import {
  asDocumentId,
  asSpaceId,
  DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES,
  parseJsonWithSchema,
  stringArraySchema,
  type DocumentKind,
  type StorageBucketsResponse,
} from "@inkade/core";
import type {
  GetStorageBucketsOptions,
  StorageStatsRepo,
  WorkspaceAttentionItemRow,
  WorkspaceSummaryDocFilter,
  WorkspaceSummaryDocRow,
} from "../ports/storage-stats.port.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { buildSqlDocumentScopePushdown } from "./scope-pushdown.ts";

export class SqliteStorageStatsRepo implements StorageStatsRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  getStorageBuckets(
    workspaceId: string,
    options?: GetStorageBucketsOptions,
  ): Promise<StorageBucketsResponse> {
    return syncToPromise(() => {
      const visibleIds = options?.visibleDocumentIds ?? "*";
      const quotaLimitBytes = options?.quotaLimitBytes ?? DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES;

      if (visibleIds !== "*" && visibleIds.size === 0) {
        return {
          articleCount: 0,
          outlineCount: 0,
          clipCount: 0,
          totalDocumentCount: 0,
          trashedDocumentCount: 0,
          indexedCount: 0,
          attachmentCount: 0,
          attachmentBytes: 0,
          contentBytes: 0,
          totalUsedBytes: 0,
          quotaLimitBytes,
          usedRatio: 0,
          remainingPercent: 100,
          buckets: [
            { key: "articles", count: 0, bytes: 0 },
            { key: "outlines", count: 0, bytes: 0 },
            { key: "clips", count: 0, bytes: 0 },
            { key: "embeddings", count: 0, bytes: 0 },
            { key: "attachments", count: 0, bytes: 0 },
          ],
        };
      }

      const visibleJson = visibleIds === "*" ? null : JSON.stringify([...visibleIds]);
      const docFilterSql = visibleJson !== null ? " AND id IN (SELECT value FROM json_each(?))" : "";
      const docParams = visibleJson !== null ? [workspaceId, visibleJson] : [workspaceId];

      const docGroups = this.ctx.sqlite
        .query<{
          kind: DocumentKind;
          isTrashed: number;
          docCount: number;
          mdBytes: number;
        }, Array<string>>(
          `SELECT
             kind AS kind,
             CASE WHEN trashed_at IS NOT NULL THEN 1 ELSE 0 END AS isTrashed,
             COUNT(*) AS docCount,
             COALESCE(SUM(length(CAST(content_markdown AS BLOB))), 0) AS mdBytes
           FROM documents
           WHERE workspace_id = ?${docFilterSql}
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
        if (group.kind === "article") {
          articleCount += count;
          articleBytes += bytes;
        } else if (group.kind === "outline") {
          outlineCount += count;
        } else if (group.kind === "clip") {
          clipCount += count;
          clipBytes += bytes;
        }
      }

      let outlineBytes = 0;
      if (outlineCount > 0) {
        const outlineFilterSql =
          visibleJson !== null ? " AND d.id IN (SELECT value FROM json_each(?))" : "";
        const outlineRow = this.ctx.sqlite
          .query<{ totalBytes: number }, Array<string>>(
            `SELECT
               COALESCE(
                 SUM(length(CAST(o.content_markdown AS BLOB)) + length(CAST(o.note_markdown AS BLOB))),
                 0
               ) AS totalBytes
             FROM outline_nodes o
             INNER JOIN documents d ON d.id = o.document_id
             WHERE d.workspace_id = ?
               AND d.kind = 'outline'
               AND d.trashed_at IS NULL
               AND o.deleted_at IS NULL${outlineFilterSql}`,
          )
          .get(...docParams);
        outlineBytes = Number(outlineRow?.totalBytes ?? 0);
      }

      const embFilterSql =
        visibleJson !== null ? " AND dc.doc_id IN (SELECT value FROM json_each(?))" : "";
      const embRow = this.ctx.sqlite
        .query<{ indexedCount: number; embBytes: number }, Array<string>>(
          `SELECT
             COUNT(DISTINCT dc.doc_id) AS indexedCount,
             COALESCE(SUM(length(ce.vector_blob)), 0) AS embBytes
           FROM chunk_embeddings ce
           INNER JOIN document_chunks dc ON ce.chunk_id = dc.id
           WHERE ce.workspace_id = ?${embFilterSql}`,
        )
        .get(...docParams);
      const indexedCount = Number(embRow?.indexedCount ?? 0);
      const embeddingBytes = Number(embRow?.embBytes ?? 0);

      const attFilterSql =
        visibleJson !== null
          ? " AND document_id IS NOT NULL AND document_id IN (SELECT value FROM json_each(?))"
          : "";
      const attRow = this.ctx.sqlite
        .query<{ attCount: number; attBytes: number }, Array<string>>(
          `SELECT
             COUNT(*) AS attCount,
             COALESCE(SUM(byte_size), 0) AS attBytes
           FROM attachments
           WHERE workspace_id = ?${attFilterSql}`,
        )
        .get(...docParams);
      const attachmentCount = Number(attRow?.attCount ?? 0);
      const attachmentBytes = Number(attRow?.attBytes ?? 0);

      const totalDocumentCount = articleCount + outlineCount + clipCount;
      const contentBytes = articleBytes + outlineBytes + clipBytes;
      const totalUsedBytes = attachmentBytes + contentBytes;
      const usedRatio = quotaLimitBytes > 0 ? Math.min(1, totalUsedBytes / quotaLimitBytes) : 0;
      const remainingPercent = Math.max(
        0,
        Math.min(100, Number(((1 - usedRatio) * 100).toFixed(2))),
      );

      return {
        articleCount,
        outlineCount,
        clipCount,
        totalDocumentCount,
        trashedDocumentCount,
        indexedCount,
        attachmentCount,
        attachmentBytes,
        contentBytes,
        totalUsedBytes,
        quotaLimitBytes,
        usedRatio,
        remainingPercent,
        buckets: [
          { key: "articles", count: articleCount, bytes: articleBytes },
          { key: "outlines", count: outlineCount, bytes: outlineBytes },
          { key: "clips", count: clipCount, bytes: clipBytes },
          { key: "embeddings", count: indexedCount, bytes: embeddingBytes },
          { key: "attachments", count: attachmentCount, bytes: attachmentBytes },
        ],
      };
    });
  }

  getWorkspaceSummaryDocuments(
    workspaceId: string,
    filter?: WorkspaceSummaryDocFilter,
  ): Promise<readonly WorkspaceSummaryDocRow[]> {
    return syncToPromise(() => {
      const whereClauses: string[] = [
        "d.workspace_id = ?",
        "d.trashed_at IS NULL",
        "d.visibility = 'user'",
      ];
      const params: Array<string | number> = [workspaceId];

      if (
        !buildSqlDocumentScopePushdown(whereClauses, params, filter, {
          docIdExpr: "d.id",
          spaceIdCol: "d.space_id",
          kindCol: "d.kind",
        })
      ) {
        return [];
      }

      const rows = this.ctx.sqlite
        .query<{
          id: string;
          spaceId: string;
          kind: DocumentKind;
          dailyDate: string | null;
          unreadAgentUpdate: number;
          tagsJson: string;
          nodeCount: number;
          openTaskCount: number;
          completedTaskCount: number;
        }, Array<string | number>>(
          `SELECT
             d.id AS id,
             d.space_id AS spaceId,
             d.kind AS kind,
             d.daily_date AS dailyDate,
             d.unread_agent_update AS unreadAgentUpdate,
             COALESCE((
               SELECT json_group_array(dt.tag)
               FROM document_tags dt
               WHERE dt.document_id = d.id
             ), '[]') AS tagsJson,
             -- Correlated, document-scoped aggregates over idx_outline_nodes_doc_order.
             -- The previous global derived table aggregated every outline node of every workspace
             -- before the outer join discarded them (cross-tenant cost on every dashboard load).
             COALESCE((
               SELECT COUNT(*) FROM outline_nodes n
               WHERE n.document_id = d.id AND n.deleted_at IS NULL
             ), 0) AS nodeCount,
             COALESCE((
               SELECT COUNT(*) FROM outline_nodes n
               WHERE n.document_id = d.id AND n.deleted_at IS NULL AND n.checked = 0
             ), 0) AS openTaskCount,
             COALESCE((
               SELECT COUNT(*) FROM outline_nodes n
               WHERE n.document_id = d.id AND n.deleted_at IS NULL AND n.checked = 1
             ), 0) AS completedTaskCount
           FROM documents d
           WHERE ${whereClauses.join(" AND ")}`,
        )
        .all(...params);

      return rows.map((row) => ({
        id: asDocumentId(row.id),
        spaceId: asSpaceId(row.spaceId),
        kind: row.kind,
        dailyDate: row.dailyDate,
        unreadAgentUpdate: Boolean(row.unreadAgentUpdate),
        tags: parseJsonWithSchema(row.tagsJson, stringArraySchema, []),
        nodeCount: Number(row.nodeCount ?? 0),
        openTaskCount: Number(row.openTaskCount ?? 0),
        completedTaskCount: Number(row.completedTaskCount ?? 0),
      }));
    });
  }

  getWorkspaceAttentionItems(workspaceId: string): Promise<readonly WorkspaceAttentionItemRow[]> {
    return syncToPromise(() => {
      const rows = this.ctx.sqlite
        .query<{
          itemType: "binding" | "briefing";
          documentId: string | null;
          status: string;
          unreadResult: number;
          hasPendingApproval: number;
        }, [string, string]>(
          `SELECT
             'binding' AS itemType,
             document_id AS documentId,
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
             document_id AS documentId,
             status,
             0 AS unreadResult,
             0 AS hasPendingApproval
           FROM agent_briefing_runs
           WHERE workspace_id = ? AND status = 'failed' AND dismissed_at IS NULL`,
        )
        .all(workspaceId, workspaceId);

      return rows.map((row) => ({
        itemType: row.itemType,
        documentId: row.documentId ? asDocumentId(row.documentId) : null,
        status: row.status,
        unreadResult: Boolean(row.unreadResult),
        hasPendingApproval: Boolean(row.hasPendingApproval),
      }));
    });
  }
}
