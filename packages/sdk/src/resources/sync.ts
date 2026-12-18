import type {
  OpenEntityType,
  SyncBlobChunkUploadResult,
  SyncChecksumsRequest,
  SyncChecksumsResponse,
  SyncPullRequestInput,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
} from "@inkade/core";
import {
  GET_SYNC_OVERSIZE_ENTITY_ENDPOINT,
  POST_SYNC_BLOB_CHUNK_ENDPOINT,
  POST_SYNC_CHECKSUMS_ENDPOINT,
  POST_SYNC_PULL_ENDPOINT,
  POST_SYNC_PUSH_ENDPOINT,
  interpolateEndpointPath,
  type SyncOversizeEntityResponse as CoreSyncOversizeEntityResponse,
} from "@inkade/core/contracts";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface SyncRequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export type SyncOversizeEntityResponse = CoreSyncOversizeEntityResponse;

export interface SyncResource {
  push(input: SyncPushRequest, options?: SyncRequestOptions): Promise<SyncPushResponse>;
  pull(input: SyncPullRequestInput, options?: SyncRequestOptions): Promise<SyncPullResponse>;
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
    entityType: OpenEntityType,
    entityId: string,
    options?: SyncRequestOptions,
  ): Promise<SyncOversizeEntityResponse>;
}

export function createSyncResource(transport: InkadeHttpTransport): SyncResource {
  return {
    push(input, options) {
      return transport.requestContract(
        POST_SYNC_PUSH_ENDPOINT,
        { body: input },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },

    pull(input, options) {
      return transport.requestContract(
        POST_SYNC_PULL_ENDPOINT,
        { body: input },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },

    checksums(input, options) {
      return transport.requestContract(
        POST_SYNC_CHECKSUMS_ENDPOINT,
        { body: input },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },

    uploadBlobChunk(sha256, chunkIndex, totalChunks, bytes, options) {
      const qs = buildQuery({ totalChunks });
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return transport.requestJson<SyncBlobChunkUploadResult>(
        `${interpolateEndpointPath(POST_SYNC_BLOB_CHUNK_ENDPOINT.path, {
          sha256,
          index: chunkIndex,
        })}${qs}`,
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
      return transport.requestContract(
        GET_SYNC_OVERSIZE_ENTITY_ENDPOINT,
        { params: { entityType, entityId } },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
  };
}
