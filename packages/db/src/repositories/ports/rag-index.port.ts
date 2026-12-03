import type {
  ChunkEmbeddingRecord,
  DocumentChunkDraft,
  DocumentChunkId,
  DocumentChunkRecord,
  DocumentId,
} from "@inkade/core";

export interface DocumentChunkVectorRow {
  readonly chunkId: DocumentChunkId;
  readonly docId: DocumentId;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly vector: readonly number[];
}

export interface RagIndexRepo {
  replaceDocumentChunks(
    workspaceId: string,
    docId: DocumentId | string,
    chunks: readonly DocumentChunkDraft[],
  ): Promise<readonly DocumentChunkRecord[]>;
  listDocumentChunks(
    workspaceId: string,
    options?: {
      readonly docId?: DocumentId | string | undefined;
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly DocumentChunkRecord[]>;
  deleteDocumentChunks(workspaceId: string, docId: DocumentId | string): Promise<void>;

  listChunkEmbeddings(
    workspaceId: string,
    modelKey: string,
    options?: {
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly ChunkEmbeddingRecord[]>;
  listDocumentChunkVectors(
    workspaceId: string,
    options?: {
      readonly modelKey?: string | undefined;
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly DocumentChunkVectorRow[]>;
  upsertChunkEmbeddings(
    workspaceId: string,
    items: readonly {
      readonly chunkId: DocumentChunkId | string;
      readonly modelKey: string;
      readonly dimensions: number;
      readonly vector: readonly number[];
    }[],
  ): Promise<void>;
  getEmbeddingIndexStats(
    workspaceId: string,
    modelKey: string,
  ): Promise<{
    readonly totalChunks: number;
    readonly indexedChunks: number;
    readonly indexedDocuments: number;
    readonly dimensions: number | null;
    readonly lastIndexedAt: string | null;
  }>;
}
