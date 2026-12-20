import type { SyncBlobChunkUploadResult } from "@inkade/core";

export interface SyncBlobKey {
  readonly workspaceId: string;
  readonly actorKey: string;
  readonly sha256: string;
}

export interface SyncBlobGenerationReceipt {
  readonly key: SyncBlobKey;
  readonly generation: string;
}

export interface PreparedSyncBlobRead {
  readonly markdown: string;
  readonly receipt: SyncBlobGenerationReceipt;
}

/**
 * Shared interface between `SyncBlobStore` and `SyncPushService`
 * for principal-local staging of >400KB document markdown payloads via chunked upload.
 */
export interface SyncBlobReader {
  readAssembledUtf8(key: SyncBlobKey): Promise<PreparedSyncBlobRead | null>;
  /** Releases only the exact consumed staging generation; absent or stale returns false. */
  releaseAssembledBlob(receipt: SyncBlobGenerationReceipt): Promise<boolean>;
}

export interface SyncBlobStager extends SyncBlobReader {
  putChunk(
    key: SyncBlobKey,
    chunkIndex: number,
    totalChunks: number,
    bytes: Uint8Array,
  ): Promise<SyncBlobChunkUploadResult>;
  pruneExpiredBlobs(maxAgeMs?: number): Promise<number>;
  assertLegacyStagingDrained(): Promise<void>;
}
