import type {
  ApiTokenId,
  AttachmentId,
  AttachmentRecord,
  DocumentId,
  OpenEntityType,
  SyncBlobChunkUploadResult,
  SyncChecksumsRequest,
  SyncChecksumsResponse,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  UserId,
  WorkspaceId,
} from "@inkade/core";
import type {
  SyncOversizeEntityPayload,
  SyncTransport,
  SyncTransportUploadAttachmentInput,
  SyncTransportWhoAmI,
} from "../types/index.ts";
import { AUDIT_PRINCIPAL_KINDS } from "@inkade/core";

export interface SdkSyncClientLike {
  readonly auth?:
    | {
        whoami(): Promise<{
          readonly workspaceId: WorkspaceId;
          readonly serverInstanceId?: string | undefined;
          readonly principalKind: "token" | "user";
          readonly tokenId: ApiTokenId | null;
          readonly userId: UserId | null;
        }>;
      }
    | undefined;
  readonly sync: {
    push(
      input: SyncPushRequest,
      options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<SyncPushResponse>;
    pull(
      input: SyncPullRequest,
      options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<SyncPullResponse>;
    checksums(
      input: SyncChecksumsRequest,
      options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<SyncChecksumsResponse>;
    uploadBlobChunk(
      sha256: string,
      chunkIndex: number,
      totalChunks: number,
      bytes: Uint8Array,
      options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<SyncBlobChunkUploadResult>;
    getOversizeEntity(
      entityType: OpenEntityType,
      entityId: string,
      options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<SyncOversizeEntityPayload>;
  };
  readonly attachments: {
    upload(input: {
      readonly id?: AttachmentId | undefined;
      readonly sha256?: string | undefined;
      readonly documentId?: DocumentId | null | undefined;
      readonly filename: string;
      readonly mimeType?: string | undefined;
      readonly data: Blob | Uint8Array;
    }): Promise<{ readonly attachment: AttachmentRecord }>;
  };
}

/**
 * Adapts an `InkadeClient`-compatible structural object into a `SyncTransport`
 * without introducing a runtime import dependency on `@inkade/sdk`.
 */
export function createSdkSyncTransport(client: SdkSyncClientLike): SyncTransport {
  const auth = client.auth;
  return {
    ...(auth
      ? {
          async whoami(): Promise<SyncTransportWhoAmI> {
            const res = await auth.whoami();
            const actorKey =
              res.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
                ? `user:${res.userId ?? ""}`
                : `token:${res.tokenId ?? ""}`;
            return {
              workspaceId: res.workspaceId,
              actorKey,
              ...(res.serverInstanceId !== undefined
                ? { serverInstanceId: res.serverInstanceId }
                : {}),
            };
          },
        }
      : {}),
    push(req, options) {
      return client.sync.push(req, options);
    },
    pull(req, options) {
      return client.sync.pull(req, options);
    },
    checksums(req, options) {
      return client.sync.checksums(req, options);
    },
    uploadBlobChunk(sha256, index, totalChunks, bytes, options) {
      return client.sync.uploadBlobChunk(sha256, index, totalChunks, bytes, options);
    },
    getOversizeEntity(entityType, entityId, options) {
      return client.sync.getOversizeEntity(entityType, entityId, options);
    },
    async uploadAttachment(
      input: SyncTransportUploadAttachmentInput,
    ): Promise<{ readonly attachment: AttachmentRecord }> {
      const res = await client.attachments.upload({
        id: input.id,
        sha256: input.sha256,
        ...(input.documentId !== undefined ? { documentId: input.documentId } : {}),
        filename: input.filename,
        mimeType: input.mimeType,
        data: input.bytes,
      });
      return { attachment: res.attachment };
    },
  };
}
