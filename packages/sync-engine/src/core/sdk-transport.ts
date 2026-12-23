import {
  syncChecksumsResponseSchema,
  syncPullResponseSchema,
  syncPushResponseSchema,
  type ApiTokenId,
  type AttachmentId,
  type AttachmentRecord,
  type AuditPrincipalKind,
  type DocumentId,
  type OpenEntityType,
  type SyncBlobChunkUploadResult,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  type UserId,
  type WorkspaceId,
} from "@inkade/core";
import {
  AUDIT_PRINCIPAL_KINDS,
  isPlainRecord,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
} from "@inkade/core/pure";
import { SyncEngineOperationError } from "../errors.ts";
import type {
  SyncOversizeEntityPayload,
  SyncTransport,
  SyncTransportUploadAttachmentInput,
  SyncTransportWhoAmI,
} from "../types/index.ts";

interface ResponseSchemaLike<T> {
  safeParse(input: unknown):
    | { readonly success: true; readonly data: T }
    | {
        readonly success: false;
        readonly error: {
          readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[];
        };
      };
}

function isMismatchedProtocolVersionResponse(raw: unknown): boolean {
  if (!isPlainRecord(raw)) return false;
  const version = raw.protocolVersion;
  return (
    typeof version === "number" &&
    Number.isInteger(version) &&
    (version < SYNC_MIN_PROTOCOL_VERSION || version > SYNC_MAX_PROTOCOL_VERSION)
  );
}

function validateSyncResponse<T>(
  endpoint: "push" | "pull" | "checksums",
  raw: T,
  schema: ResponseSchemaLike<T>,
  passThroughProtocolMismatch: boolean,
): T {
  // Let engine-level D5 guards handle out-of-window server protocolVersion responses (e.g. v3/v5)
  // instead of turning them into generic schema errors.
  if (passThroughProtocolMismatch && isMismatchedProtocolVersionResponse(raw)) {
    return raw;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new SyncEngineOperationError(
      "INVALID_SYNC_RESPONSE",
      `Invalid Sync V${SYNC_MAX_PROTOCOL_VERSION} ${endpoint} response: ${issueSummary}`,
    );
  }
  return parsed.data;
}

export interface SdkSyncClientLike {
  readonly auth?:
    | {
        whoami(): Promise<{
          readonly workspaceId: WorkspaceId;
          readonly serverInstanceId?: string | undefined;
          readonly principalKind: AuditPrincipalKind;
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
    async push(req, options) {
      const raw = await client.sync.push(req, options);
      return validateSyncResponse("push", raw, syncPushResponseSchema, true);
    },
    async pull(req, options) {
      const raw = await client.sync.pull(req, options);
      return validateSyncResponse("pull", raw, syncPullResponseSchema, true);
    },
    async checksums(req, options) {
      const raw = await client.sync.checksums(req, options);
      return validateSyncResponse("checksums", raw, syncChecksumsResponseSchema, false);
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
