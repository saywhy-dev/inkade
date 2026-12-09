import type {
  ChunkEmbeddingRecord,
  DocumentChunkDraft,
  DocumentChunkId,
  DocumentChunkRecord,
  DocumentId,
  WorkspaceId,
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
    workspaceId: WorkspaceId,
    docId: DocumentId | string,
    chunks: readonly DocumentChunkDraft[],
  ): Promise<readonly DocumentChunkRecord[]>;
  listDocumentChunks(
    workspaceId: WorkspaceId,
    options?: {
      readonly docId?: DocumentId | string | undefined;
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly DocumentChunkRecord[]>;
  deleteDocumentChunks(workspaceId: WorkspaceId, docId: DocumentId | string): Promise<void>;

  listChunkEmbeddings(
    workspaceId: WorkspaceId,
    modelKey: string,
    options?: {
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly ChunkEmbeddingRecord[]>;
  listDocumentChunkVectors(
    workspaceId: WorkspaceId,
    options?: {
      readonly modelKey?: string | undefined;
      readonly docIds?: readonly (DocumentId | string)[] | undefined;
    },
  ): Promise<readonly DocumentChunkVectorRow[]>;
  upsertChunkEmbeddings(
    workspaceId: WorkspaceId,
    items: readonly {
      readonly chunkId: DocumentChunkId | string;
      readonly modelKey: string;
      readonly dimensions: number;
      readonly vector: readonly number[];
    }[],
  ): Promise<void>;
  getEmbeddingIndexStats(
    workspaceId: WorkspaceId,
    modelKey: string,
  ): Promise<{
    readonly totalChunks: number;
    readonly indexedChunks: number;
    readonly indexedDocuments: number;
    readonly dimensions: number | null;
    readonly lastIndexedAt: string | null;
  }>;
}
