import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  asDocumentId,
  asSpaceId,
  DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES,
  type DocumentKind,
  type StorageBucketsResponse,
} from "@inkade/core";
import {
  attachments,
  chunkEmbeddings,
  documentChunks,
  documents,
  outlineNodes,
} from "../../schema/sqlite.ts";
import type {
  GetStorageBucketsOptions,
  StorageStatsRepo,
  WorkspaceAttentionItemRow,
  WorkspaceSummaryDocFilter,
  WorkspaceSummaryDocRow,
} from "../ports/storage-stats.port.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers.ts";

export class SqliteStorageStatsRepo implements StorageStatsRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  getStorageBuckets(
    workspaceId: string,
    options?: GetStorageBucketsOptions,
  ): Promise<StorageBucketsResponse> {
    return syncToPromise(() => {
      const visibleIds = options?.visibleDocumentIds ?? "*";
      const quotaLimitBytes = options?.quotaLimitBytes ?? DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES;

      const docRows = this.ctx.db
        .select({
          id: documents.id,
          kind: documents.kind,
          contentMarkdown: documents.contentMarkdown,
          trashedAt: documents.trashedAt,
        })
        .from(documents)
        .where(eq(documents.workspaceId, workspaceId))
        .all();

      let articleCount = 0;
      let outlineCount = 0;
      let clipCount = 0;
      let trashedDocumentCount = 0;
      let articleBytes = 0;
      let clipBytes = 0;
      const activeOutlineIds: string[] = [];

      for (const doc of docRows) {
        if (visibleIds !== "*" && !visibleIds.has(doc.id)) continue;
        if (doc.trashedAt !== null) {
          trashedDocumentCount++;
          continue;
        }
        const docBytes = Buffer.byteLength(doc.contentMarkdown, "utf8");
        if (doc.kind === "article") {
          articleCount++;
          articleBytes += docBytes;
        } else if (doc.kind === "outline") {
          outlineCount++;
          activeOutlineIds.push(doc.id);
        } else if (doc.kind === "clip") {
          clipCount++;
          clipBytes += docBytes;
        }
      }

      let outlineBytes = 0;
      if (activeOutlineIds.length > 0) {
        const nodeRows = this.ctx.db
          .select({
            contentMarkdown: outlineNodes.contentMarkdown,
            noteMarkdown: outlineNodes.noteMarkdown,
          })
          .from(outlineNodes)
          .where(
            and(inArray(outlineNodes.documentId, activeOutlineIds), isNull(outlineNodes.deletedAt)),
          )
          .all();
        for (const node of nodeRows) {
          outlineBytes +=
            Buffer.byteLength(node.contentMarkdown, "utf8") +
            Buffer.byteLength(node.noteMarkdown, "utf8");
        }
      }

      const embRows = this.ctx.db
        .select({
          docId: documentChunks.docId,
          byteLen: sql<number>`length(${chunkEmbeddings.vectorBlob})`,
        })
        .from(chunkEmbeddings)
        .innerJoin(documentChunks, eq(chunkEmbeddings.chunkId, documentChunks.id))
        .where(eq(chunkEmbeddings.workspaceId, workspaceId))
        .all();
      const indexedDocs = new Set<string>();
      let embeddingBytes = 0;
      for (const emb of embRows) {
        if (visibleIds !== "*" && !visibleIds.has(emb.docId)) continue;
        indexedDocs.add(emb.docId);
        embeddingBytes += Number(emb.byteLen ?? 0);
      }
      const indexedCount = indexedDocs.size;

      const attRows = this.ctx.db
        .select({ documentId: attachments.documentId, byteSize: attachments.byteSize })
        .from(attachments)
        .where(eq(attachments.workspaceId, workspaceId))
        .all();
      let attachmentCount = 0;
      let attachmentBytes = 0;
      for (const att of attRows) {
        if (visibleIds !== "*" && (!att.documentId || !visibleIds.has(att.documentId))) continue;
        attachmentCount++;
        attachmentBytes += att.byteSize;
      }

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
      if (filter?.spaceIds !== undefined && filter.spaceIds.length === 0) return [];
      if (filter?.allowedKinds !== undefined && filter.allowedKinds.length === 0) return [];

      const whereClauses: string[] = [
        "d.workspace_id = ?",
        "d.trashed_at IS NULL",
        "d.visibility = 'user'",
      ];
      const params: Array<string | number> = [workspaceId];

      if (filter?.spaceIds && filter.spaceIds.length > 0) {
        whereClauses.push(`d.space_id IN (${filter.spaceIds.map(() => "?").join(", ")})`);
        params.push(...filter.spaceIds);
      }
      if (filter?.allowedKinds && filter.allowedKinds.length > 0) {
        whereClauses.push(`d.kind IN (${filter.allowedKinds.map(() => "?").join(", ")})`);
        params.push(...filter.allowedKinds);
      }
      if (filter?.tagAllowlist && filter.tagAllowlist.length > 0) {
        whereClauses.push(
          `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = d.id AND dt.tag IN (${filter.tagAllowlist.map(() => "?").join(", ")}))`,
        );
        params.push(...filter.tagAllowlist);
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
             COALESCE(ns.nodeCount, 0) AS nodeCount,
             COALESCE(ns.openTaskCount, 0) AS openTaskCount,
             COALESCE(ns.completedTaskCount, 0) AS completedTaskCount
           FROM documents d
           LEFT JOIN (
             SELECT
               document_id,
               COUNT(*) AS nodeCount,
               SUM(CASE WHEN checked = 0 THEN 1 ELSE 0 END) AS openTaskCount,
               SUM(CASE WHEN checked = 1 THEN 1 ELSE 0 END) AS completedTaskCount
             FROM outline_nodes
             WHERE deleted_at IS NULL
             GROUP BY document_id
           ) ns ON ns.document_id = d.id
           WHERE ${whereClauses.join(" AND ")}`,
        )
        .all(...params);

      return rows.map((row) => {
        let tags: string[] = [];
        try {
          const parsed: unknown = JSON.parse(row.tagsJson);
          if (Array.isArray(parsed)) {
            tags = parsed.filter((tag): tag is string => typeof tag === "string");
          }
        } catch {
          tags = [];
        }
        return {
          id: asDocumentId(row.id),
          spaceId: asSpaceId(row.spaceId),
          kind: row.kind,
          dailyDate: row.dailyDate,
          unreadAgentUpdate: Boolean(row.unreadAgentUpdate),
          tags,
          nodeCount: Number(row.nodeCount ?? 0),
          openTaskCount: Number(row.openTaskCount ?? 0),
          completedTaskCount: Number(row.completedTaskCount ?? 0),
        };
      });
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
