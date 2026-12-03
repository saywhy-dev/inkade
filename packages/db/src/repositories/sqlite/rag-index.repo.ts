import { and, asc, eq, inArray } from "drizzle-orm";
import {
  asDocumentChunkId,
  asDocumentId,
  asOutlineNodeId,
  asWorkspaceId,
  createId,
  ID_PREFIXES,
  type ChunkEmbeddingRecord,
  type DocumentChunkDraft,
  type DocumentChunkId,
  type DocumentChunkRecord,
  type DocumentId,
} from "@inkade/core";
import { chunkEmbeddings, documentChunks } from "../../schema/sqlite.ts";
import type { DocumentChunkVectorRow, RagIndexRepo } from "../ports/rag-index.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";

function encodeFloat32Vector(vector: readonly number[]): Buffer {
  const arr = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) {
    arr[i] = vector[i] ?? 0;
  }
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

function decodeFloat32Vector(raw: Uint8Array | Buffer): number[] {
  if (!raw || raw.byteLength === 0 || raw.byteLength % 4 !== 0) {
    return [];
  }
  const aligned = new Uint8Array(raw.byteLength);
  aligned.set(raw);
  const f32 = new Float32Array(aligned.buffer);
  return Array.from(f32);
}

function mapDocumentChunkRow(row: typeof documentChunks.$inferSelect): DocumentChunkRecord {
  return {
    id: asDocumentChunkId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    docId: asDocumentId(row.docId),
    chunkIndex: row.chunkIndex,
    headingPath: row.headingPath,
    nodeId: row.nodeId ? asOutlineNodeId(row.nodeId) : null,
    tokenCount: row.tokenCount,
    snippet: row.snippet,
    contentText: row.contentText,
    contentHash: row.contentHash,
    updatedAt: row.updatedAt,
  };
}

export class SqliteRagIndexRepo implements RagIndexRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  replaceDocumentChunks(
    workspaceId: string,
    docId: DocumentId | string,
    chunks: readonly DocumentChunkDraft[],
  ): Promise<readonly DocumentChunkRecord[]> {
    return syncToPromise(() =>
      this.ctx.tx.runSyncAtomic(() => {
        const existing = this.ctx.db
          .select()
          .from(documentChunks)
          .where(and(eq(documentChunks.workspaceId, workspaceId), eq(documentChunks.docId, docId)))
          .orderBy(asc(documentChunks.chunkIndex))
          .all();

        const existingByIdx = new Map(existing.map((r) => [r.chunkIndex, r]));
        const isUnchanged =
          existing.length === chunks.length &&
          chunks.every((draft, i) => {
            const cur = existing[i];
            return (
              cur &&
              cur.chunkIndex === draft.chunkIndex &&
              cur.contentHash === draft.contentHash &&
              cur.headingPath === (draft.headingPath ?? null) &&
              cur.nodeId === (draft.nodeId ?? null)
            );
          });

        if (isUnchanged) {
          return existing.map(mapDocumentChunkRow);
        }

        const ts = nowIso();
        const keptIds = new Set<string>();
        const results: DocumentChunkRecord[] = [];

        if (existing.length > chunks.length) {
          const dropIds = existing
            .filter((row) => row.chunkIndex >= chunks.length)
            .map((row) => row.id);
          if (dropIds.length > 0) {
            this.ctx.db.delete(documentChunks).where(inArray(documentChunks.id, dropIds)).run();
          }
        }

        for (const draft of chunks) {
          const prev = existingByIdx.get(draft.chunkIndex);
          if (prev && prev.contentHash === draft.contentHash) {
            if (
              prev.headingPath !== (draft.headingPath ?? null) ||
              prev.nodeId !== (draft.nodeId ?? null) ||
              prev.snippet !== draft.snippet ||
              prev.tokenCount !== draft.tokenCount
            ) {
              this.ctx.db
                .update(documentChunks)
                .set({
                  headingPath: draft.headingPath ?? null,
                  nodeId: draft.nodeId ?? null,
                  tokenCount: draft.tokenCount,
                  snippet: draft.snippet,
                  updatedAt: ts,
                })
                .where(eq(documentChunks.id, prev.id))
                .run();
            }
            keptIds.add(prev.id);
            results.push({
              id: asDocumentChunkId(prev.id),
              workspaceId: asWorkspaceId(workspaceId),
              docId: asDocumentId(docId),
              chunkIndex: draft.chunkIndex,
              headingPath: draft.headingPath ?? null,
              nodeId: draft.nodeId ?? null,
              tokenCount: draft.tokenCount,
              snippet: draft.snippet,
              contentText: draft.contentText,
              contentHash: draft.contentHash,
              updatedAt: prev.updatedAt,
            });
            continue;
          }

          if (prev) {
            this.ctx.db.delete(documentChunks).where(eq(documentChunks.id, prev.id)).run();
          }
          const newId = createId(ID_PREFIXES.documentChunk);
          this.ctx.db
            .insert(documentChunks)
            .values({
              id: newId,
              workspaceId,
              docId,
              chunkIndex: draft.chunkIndex,
              headingPath: draft.headingPath ?? null,
              nodeId: draft.nodeId ?? null,
              tokenCount: draft.tokenCount,
              snippet: draft.snippet,
              contentText: draft.contentText,
              contentHash: draft.contentHash,
              updatedAt: ts,
            })
            .run();
          keptIds.add(newId);
          results.push({
            id: newId,
            workspaceId: asWorkspaceId(workspaceId),
            docId: asDocumentId(docId),
            chunkIndex: draft.chunkIndex,
            headingPath: draft.headingPath ?? null,
            nodeId: draft.nodeId ?? null,
            tokenCount: draft.tokenCount,
            snippet: draft.snippet,
            contentText: draft.contentText,
            contentHash: draft.contentHash,
            updatedAt: ts,
          });
        }

        const staleIds = existing.filter((r) => !keptIds.has(r.id)).map((r) => r.id);
        if (staleIds.length > 0) {
          this.ctx.db.delete(documentChunks).where(inArray(documentChunks.id, staleIds)).run();
        }

        return results;
      }),
    );
  }

  listDocumentChunks(
    workspaceId: string,
    options?: {
      readonly docId?: DocumentId | string | undefined;
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly DocumentChunkRecord[]> {
    return syncToPromise(() => {
      if (options?.docIds !== undefined && options.docIds.length === 0) {
        return [];
      }
      const conds = [eq(documentChunks.workspaceId, workspaceId)];
      if (options?.docId) {
        conds.push(eq(documentChunks.docId, options.docId));
      }
      if (options?.docIds && options.docIds.length > 0) {
        conds.push(inArray(documentChunks.docId, [...options.docIds]));
      }
      return this.ctx.db
        .select()
        .from(documentChunks)
        .where(and(...conds))
        .orderBy(asc(documentChunks.docId), asc(documentChunks.chunkIndex))
        .all()
        .map(mapDocumentChunkRow);
    });
  }

  deleteDocumentChunks(workspaceId: string, docId: DocumentId | string): Promise<void> {
    return syncToPromise(() => {
      this.ctx.db
        .delete(documentChunks)
        .where(and(eq(documentChunks.workspaceId, workspaceId), eq(documentChunks.docId, docId)))
        .run();
    });
  }

  listChunkEmbeddings(
    workspaceId: string,
    modelKey: string,
    options?: {
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly ChunkEmbeddingRecord[]> {
    return syncToPromise(() => {
      if (options?.docIds !== undefined && options.docIds.length === 0) {
        return [];
      }
      const conds = [
        eq(chunkEmbeddings.workspaceId, workspaceId),
        eq(chunkEmbeddings.modelKey, modelKey),
      ];
      if (options?.docIds && options.docIds.length > 0) {
        conds.push(inArray(documentChunks.docId, [...options.docIds]));
      }
      const rows = this.ctx.db
        .select({
          chunkId: chunkEmbeddings.chunkId,
          workspaceId: chunkEmbeddings.workspaceId,
          modelKey: chunkEmbeddings.modelKey,
          dimensions: chunkEmbeddings.dimensions,
          vectorBlob: chunkEmbeddings.vectorBlob,
          updatedAt: chunkEmbeddings.updatedAt,
        })
        .from(chunkEmbeddings)
        .innerJoin(documentChunks, eq(chunkEmbeddings.chunkId, documentChunks.id))
        .where(and(...conds))
        .all();

      return rows.map((row) => ({
        chunkId: asDocumentChunkId(row.chunkId),
        workspaceId: asWorkspaceId(row.workspaceId),
        modelKey: row.modelKey,
        dimensions: row.dimensions,
        vector: decodeFloat32Vector(row.vectorBlob),
        updatedAt: row.updatedAt,
      }));
    });
  }

  listDocumentChunkVectors(
    workspaceId: string,
    options?: {
      readonly modelKey?: string | undefined;
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly DocumentChunkVectorRow[]> {
    return syncToPromise(() => {
      if (options?.docIds !== undefined && options.docIds.length === 0) {
        return [];
      }
      const conds = [eq(chunkEmbeddings.workspaceId, workspaceId)];
      if (options?.modelKey) {
        conds.push(eq(chunkEmbeddings.modelKey, options.modelKey));
      }
      if (options?.docIds && options.docIds.length > 0) {
        conds.push(inArray(documentChunks.docId, [...options.docIds]));
      }
      const rows = this.ctx.db
        .select({
          chunkId: chunkEmbeddings.chunkId,
          docId: documentChunks.docId,
          modelKey: chunkEmbeddings.modelKey,
          dimensions: chunkEmbeddings.dimensions,
          vectorBlob: chunkEmbeddings.vectorBlob,
        })
        .from(chunkEmbeddings)
        .innerJoin(documentChunks, eq(chunkEmbeddings.chunkId, documentChunks.id))
        .where(and(...conds))
        .all();

      return rows.map((row) => ({
        chunkId: asDocumentChunkId(row.chunkId),
        docId: asDocumentId(row.docId),
        modelKey: row.modelKey,
        dimensions: row.dimensions,
        vector: decodeFloat32Vector(row.vectorBlob),
      }));
    });
  }

  upsertChunkEmbeddings(
    workspaceId: string,
    items: readonly {
      readonly chunkId: DocumentChunkId | string;
      readonly modelKey: string;
      readonly dimensions: number;
      readonly vector: readonly number[];
    }[],
  ): Promise<void> {
    return syncToPromise(() => {
      if (items.length === 0) return;
      const ts = nowIso();
      this.ctx.tx.runSyncAtomic(() => {
        for (const item of items) {
          const vectorBlob = encodeFloat32Vector(item.vector);
          this.ctx.db
            .insert(chunkEmbeddings)
            .values({
              chunkId: item.chunkId,
              workspaceId,
              modelKey: item.modelKey,
              dimensions: item.dimensions,
              vectorBlob,
              updatedAt: ts,
            })
            .onConflictDoUpdate({
              target: [chunkEmbeddings.chunkId, chunkEmbeddings.modelKey],
              set: {
                workspaceId,
                dimensions: item.dimensions,
                vectorBlob,
                updatedAt: ts,
              },
            })
            .run();
        }
      });
    });
  }

  getEmbeddingIndexStats(
    workspaceId: string,
    modelKey: string,
  ): Promise<{
    readonly totalChunks: number;
    readonly indexedChunks: number;
    readonly indexedDocuments: number;
    readonly dimensions: number | null;
    readonly lastIndexedAt: string | null;
  }> {
    return syncToPromise(() => {
      const chunkStats = this.ctx.sqlite
        .query<{ total_chunks: number }, [string]>(
          `SELECT COUNT(*) AS total_chunks
           FROM document_chunks dc
           INNER JOIN documents d ON d.id = dc.doc_id
           WHERE dc.workspace_id = ? AND d.trashed_at IS NULL`,
        )
        .get(workspaceId);

      const embStats = this.ctx.sqlite
        .query<{
          indexed_chunks: number;
          indexed_docs: number;
          dimensions: number | null;
          last_indexed_at: string | null;
        }, [string, string]>(
          `SELECT
             COUNT(ce.chunk_id) AS indexed_chunks,
             COUNT(DISTINCT dc.doc_id) AS indexed_docs,
             MAX(ce.dimensions) AS dimensions,
             MAX(ce.updated_at) AS last_indexed_at
           FROM chunk_embeddings ce
           INNER JOIN document_chunks dc ON dc.id = ce.chunk_id
           INNER JOIN documents d ON d.id = dc.doc_id
           WHERE ce.workspace_id = ? AND ce.model_key = ? AND d.trashed_at IS NULL`,
        )
        .get(workspaceId, modelKey);

      return {
        totalChunks: chunkStats?.total_chunks ?? 0,
        indexedChunks: embStats?.indexed_chunks ?? 0,
        indexedDocuments: embStats?.indexed_docs ?? 0,
        dimensions: embStats?.dimensions ?? null,
        lastIndexedAt: embStats?.last_indexed_at ?? null,
      };
    });
  }
}
