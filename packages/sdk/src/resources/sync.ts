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

const DEFAULT_SYNC_BLOB_TIMEOUT_MS = 60_000;

export interface SyncRequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

function buildSyncRequestInit(
  options: SyncRequestOptions | undefined,
  defaultTimeoutMs?: number,
): { readonly signal?: AbortSignal; readonly timeoutMs?: number } | undefined {
  const timeoutMs = options?.timeoutMs ?? defaultTimeoutMs;
  if (!options?.signal && timeoutMs === undefined) return undefined;
  return {
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

export type SyncOversizeEntityResponse = CoreSyncOversizeEntityResponse;

export interface SyncResource {
  /** On timeout/abort (`isUnknownWriteOutcome(err) === true`), callers must reconcile by idempotency key before retrying. */
  push(input: SyncPushRequest, options?: SyncRequestOptions): Promise<SyncPushResponse>;
  pull(input: SyncPullRequestInput, options?: SyncRequestOptions): Promise<SyncPullResponse>;
  checksums(
    input: SyncChecksumsRequest,
    options?: SyncRequestOptions,
  ): Promise<SyncChecksumsResponse>;
  /** Defaults to a 60s deadline; timeout errors carry `outcomeMayBeUnknown: true`. */
  uploadBlobChunk(
    sha256: string,
    chunkIndex: number,
    totalChunks: number,
    bytes: Uint8Array,
    options?: SyncRequestOptions,
  ): Promise<SyncBlobChunkUploadResult>;
  /** Defaults to a 60s deadline for oversize entity hydration. */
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
        buildSyncRequestInit(options),
      );
    },

    pull(input, options) {
      return transport.requestContract(
        POST_SYNC_PULL_ENDPOINT,
        { body: input },
        buildSyncRequestInit(options),
      );
    },

    checksums(input, options) {
      return transport.requestContract(
        POST_SYNC_CHECKSUMS_ENDPOINT,
        { body: input },
        buildSyncRequestInit(options),
      );
    },

    uploadBlobChunk(sha256, chunkIndex, totalChunks, bytes, options) {
      const qs = buildQuery({ totalChunks });
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const init = buildSyncRequestInit(options, DEFAULT_SYNC_BLOB_TIMEOUT_MS);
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
          ...init,
        },
      );
    },

    getOversizeEntity(entityType, entityId, options) {
      return transport.requestContract(
        GET_SYNC_OVERSIZE_ENTITY_ENDPOINT,
        { params: { entityType, entityId } },
        buildSyncRequestInit(options, DEFAULT_SYNC_BLOB_TIMEOUT_MS),
      );
    },
  };
}
