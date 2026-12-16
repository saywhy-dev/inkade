import type { SyncBlobChunkUploadResult } from "@inkade/core";

/**
 * Shared interface between M1-C (`SyncBlobStore`) and M1-A (`SyncPushService`)
 * for staging >400KB document markdown payloads via chunked upload.
 */
export interface SyncBlobReader {
  readAssembledUtf8(workspaceId: string, sha256: string): Promise<string | null>;
  /** Releases a committed staged body so it no longer consumes disk or principal staging quota. */
  releaseAssembledBlob?(workspaceId: string, sha256: string): Promise<boolean>;
}

export interface SyncBlobPutChunkOptions {
  readonly principalKey?: string | undefined;
}

export interface SyncBlobStager extends SyncBlobReader {
  putChunk(
    workspaceId: string,
    sha256: string,
    chunkIndex: number,
    totalChunks: number,
    bytes: Uint8Array,
    options?: SyncBlobPutChunkOptions,
  ): Promise<SyncBlobChunkUploadResult>;
  pruneExpiredBlobs(maxAgeMs?: number): Promise<number>;
}
