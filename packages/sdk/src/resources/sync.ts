import type {
  SyncBlobChunkUploadResult,
  SyncChecksumsRequest,
  SyncChecksumsResponse,
  SyncEntityType,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface SyncRequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface SyncOversizeEntityResponse {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly contentSha256: string;
  readonly data: unknown;
}

export interface SyncResource {
  push(input: SyncPushRequest, options?: SyncRequestOptions): Promise<SyncPushResponse>;
  pull(input: SyncPullRequest, options?: SyncRequestOptions): Promise<SyncPullResponse>;
  checksums(
    input: SyncChecksumsRequest,
    options?: SyncRequestOptions,
  ): Promise<SyncChecksumsResponse>;
  uploadBlobChunk(
    sha256: string,
    chunkIndex: number,
    totalChunks: number,
    bytes: Uint8Array,
    options?: SyncRequestOptions,
  ): Promise<SyncBlobChunkUploadResult>;
  getOversizeEntity(
    entityType: SyncEntityType,
    entityId: string,
    options?: SyncRequestOptions,
  ): Promise<SyncOversizeEntityResponse>;
}

export function createSyncResource(transport: InkadeHttpTransport): SyncResource {
  return {
    push(input, options) {
      return transport.requestJson<SyncPushResponse>("/api/v1/sync/push", {
        method: "POST",
        body: JSON.stringify(input),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    },

    pull(input, options) {
      return transport.requestJson<SyncPullResponse>("/api/v1/sync/pull", {
        method: "POST",
        body: JSON.stringify(input),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    },

    checksums(input, options) {
      return transport.requestJson<SyncChecksumsResponse>("/api/v1/sync/checksums", {
        method: "POST",
        body: JSON.stringify(input),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    },

    uploadBlobChunk(sha256, chunkIndex, totalChunks, bytes, options) {
      const qs = buildQuery({ totalChunks });
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return transport.requestJson<SyncBlobChunkUploadResult>(
        `/api/v1/sync/blobs/${encodeURIComponent(sha256)}/chunks/${chunkIndex}${qs}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            "x-inkade-total-chunks": String(totalChunks),
          },
          body: copy,
          ...(options?.signal ? { signal: options.signal } : {}),
        },
      );
    },

    getOversizeEntity(entityType, entityId, options) {
      return transport.requestJson<SyncOversizeEntityResponse>(
        `/api/v1/sync/entities/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
  };
}
