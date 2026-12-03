import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES,
  type StorageBucketsResponse,
} from "@inkade/core";
import {
  attachments,
  chunkEmbeddings,
  documentChunks,
  documents,
  outlineNodes,
} from "../../schema/sqlite.ts";
import type { GetStorageBucketsOptions, StorageStatsRepo } from "../ports/storage-stats.port.ts";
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
}
