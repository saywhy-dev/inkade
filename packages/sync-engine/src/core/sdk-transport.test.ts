import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAttachmentId,
  asDocumentId,
  asUserId,
  asWorkspaceId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type ApiTokenId,
  type AttachmentRecord,
  type SyncBlobChunkUploadResult,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  type UserId,
} from "@inkade/core";
import type { SyncOversizeEntityPayload } from "../types/index.ts";
import {
  createSdkSyncTransport,
  type SdkSyncClientLike,
} from "./sdk-transport.ts";

const workspaceId = asWorkspaceId("ws_transport_1");
const attachmentRecord: AttachmentRecord = {
  id: asAttachmentId("att_transport_1"),
  workspaceId,
  mimeType: "text/plain",
  byteSize: 3,
  sha256: "a".repeat(64),
  storageKey: "ws_transport_1/att_transport_1",
  filename: "note.txt",
  createdAt: "2026-12-01T00:00:00.000Z",
  extractedText: null,
  extractionStatus: "none",
  uploadedByActorKey: null,
  draftLeaseExpiresAt: null,
  deletedAt: null,
};

interface WhoAmIResult {
  readonly workspaceId: typeof workspaceId;
  readonly serverInstanceId?: string | undefined;
  readonly principalKind: "token" | "user";
  readonly tokenId: ApiTokenId | null;
  readonly userId: UserId | null;
}

describe("createSdkSyncTransport", () => {
  test("adapts whoami for user and token principals and includes serverInstanceId only when defined", async () => {
    let response: WhoAmIResult = {
      workspaceId,
      serverInstanceId: "srv_transport_2",
      principalKind: "user",
      tokenId: null,
      userId: asUserId("usr_transport_1"),
    };
    const emptyPush: SyncPushResponse = {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      entityTypeManifestHash: "hash",
      syncEpoch: "epoch",
      serverCurrentSeq: 0,
      results: [],
    };
    const emptyPull: SyncPullResponse = {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      entityTypeManifestHash: "hash",
      workspaceSchemaVersion: 1,
      serverInstanceId: "srv",
      syncEpoch: "epoch",
      serverCurrentSeq: 0,
      scopeHash: "scope",
      entries: [],
      hasMore: false,
      nextCursor: null,
      appliedSeq: 0,
    };
    const emptyChecksums: SyncChecksumsResponse = {
      syncEpoch: "epoch",
      serverCurrentSeq: 0,
      stale: false,
      buckets: [],
    };
    const emptyChunk: SyncBlobChunkUploadResult = {
      sha256: "a".repeat(64),
      chunkIndex: 0,
      totalChunks: 1,
      receivedChunks: 0,
      complete: false,
      byteSize: 0,
    };
    const emptyOversize: SyncOversizeEntityPayload = {
      entityType: "document",
      entityId: "doc_empty",
      contentSha256: "a".repeat(64),
      data: null,
    };
    const client: SdkSyncClientLike = {
      auth: {
        whoami: () => Promise.resolve(response),
      },
      sync: {
        push: () => Promise.resolve(emptyPush),
        pull: () => Promise.resolve(emptyPull),
        checksums: () => Promise.resolve(emptyChecksums),
        uploadBlobChunk: () => Promise.resolve(emptyChunk),
        getOversizeEntity: () => Promise.resolve(emptyOversize),
      },
      attachments: {
        upload: () => Promise.resolve({ attachment: attachmentRecord }),
      },
    };
    const transport = createSdkSyncTransport(client);
    expect(Object.hasOwn(transport, "whoami")).toBe(true);
    expect(await transport.whoami?.()).toEqual({
      workspaceId,
      actorKey: "user:usr_transport_1",
      serverInstanceId: "srv_transport_2",
    });

    response = {
      workspaceId,
      principalKind: "token",
      tokenId: asApiTokenId("tok_transport_1"),
      userId: null,
    };
    const tokenWhoami = await transport.whoami?.();
    expect(tokenWhoami).toEqual({
      workspaceId,
      actorKey: "token:tok_transport_1",
    });
    expect(tokenWhoami?.serverInstanceId).toBeUndefined();

    const withoutAuth: SdkSyncClientLike = {
      sync: client.sync,
      attachments: client.attachments,
    };
    const noAuthTransport = createSdkSyncTransport(withoutAuth);
    expect(Object.hasOwn(noAuthTransport, "whoami")).toBe(false);
  });

  test("forwards sync requests and options and maps attachment upload bytes/documentId", async () => {
    const seen: string[] = [];
    const pushReq: SyncPushRequest = { clientId: "cli_transport", mutations: [] };
    const pullReq: SyncPullRequest = {
      clientId: "cli_transport",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    };
    const checksumsReq: SyncChecksumsRequest = {
      clientId: "cli_transport",
      clientSyncSeq: 0,
      syncEpoch: "epoch_transport",
    };
    const pushResponse: SyncPushResponse = {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      entityTypeManifestHash: "hash",
      syncEpoch: "epoch_transport",
      serverCurrentSeq: 1,
      results: [],
    };
    const pullResponse: SyncPullResponse = {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      entityTypeManifestHash: "hash",
      workspaceSchemaVersion: 1,
      serverInstanceId: "srv_transport_1",
      syncEpoch: "epoch_transport",
      serverCurrentSeq: 1,
      scopeHash: "scope",
      entries: [],
      hasMore: false,
      nextCursor: null,
      appliedSeq: 0,
    };
    const checksumsResponse: SyncChecksumsResponse = {
      syncEpoch: "epoch_transport",
      serverCurrentSeq: 1,
      stale: false,
      buckets: [],
    };
    const chunkResponse: SyncBlobChunkUploadResult = {
      sha256: "b".repeat(64),
      chunkIndex: 0,
      totalChunks: 1,
      receivedChunks: 1,
      complete: true,
      byteSize: 2,
    };
    const oversize: SyncOversizeEntityPayload = {
      entityType: "document",
      entityId: "doc_big",
      contentSha256: "c".repeat(64),
      data: { huge: true },
    };
    const uploadCapture: {
      value: {
        readonly id?: string | undefined;
        readonly sha256?: string | undefined;
        readonly documentId?: string | null | undefined;
        readonly filename: string;
        readonly mimeType?: string | undefined;
        readonly data: Blob | Uint8Array;
      } | null;
    } = { value: null };
    const signal = new AbortController().signal;

    const client: SdkSyncClientLike = {
      sync: {
        push: (req, options) => {
          seen.push(`push:${req.clientId}:${options?.signal === signal ? "signal" : "nosignal"}`);
          return Promise.resolve(pushResponse);
        },
        pull: (req, options) => {
          seen.push(`pull:${req.clientId}:${options?.signal === signal ? "signal" : "nosignal"}`);
          return Promise.resolve(pullResponse);
        },
        checksums: (req, options) => {
          seen.push(`checksums:${req.syncEpoch}:${options?.signal === signal ? "signal" : "nosignal"}`);
          return Promise.resolve(checksumsResponse);
        },
        uploadBlobChunk: (sha256, index, totalChunks, bytes, options) => {
          seen.push(
            `chunk:${sha256}:${index}:${totalChunks}:${bytes.length}:${options?.signal === signal ? "signal" : "nosignal"}`,
          );
          return Promise.resolve(chunkResponse);
        },
        getOversizeEntity: (entityType, entityId, options) => {
          seen.push(
            `oversize:${entityType}:${entityId}:${options?.signal === signal ? "signal" : "nosignal"}`,
          );
          return Promise.resolve(oversize);
        },
      },
      attachments: {
        upload: (input) => {
          uploadCapture.value = {
            id: input.id,
            sha256: input.sha256,
            documentId: input.documentId,
            filename: input.filename,
            mimeType: input.mimeType,
            data: input.data,
          };
          return Promise.resolve({ attachment: attachmentRecord });
        },
      },
    };
    const transport = createSdkSyncTransport(client);

    expect(await transport.push(pushReq, { signal })).toBe(pushResponse);
    expect(await transport.pull(pullReq, { signal })).toBe(pullResponse);
    expect(await transport.checksums(checksumsReq, { signal })).toBe(checksumsResponse);
    const chunkBytes = new Uint8Array([1, 2]);
    expect(await transport.uploadBlobChunk("b".repeat(64), 0, 1, chunkBytes, { signal })).toBe(chunkResponse);
    expect(await transport.getOversizeEntity("document", "doc_big", { signal })).toBe(oversize);

    const uploadBytes = new Uint8Array([3, 4, 5]);
    const uploaded = await transport.uploadAttachment({
      id: asAttachmentId("att_upload_2"),
      sha256: "d".repeat(64),
      documentId: asDocumentId("doc_upload_2"),
      filename: "upload.txt",
      mimeType: "text/plain",
      bytes: uploadBytes,
    });
    expect(uploaded.attachment.id).toBe(attachmentRecord.id);
    expect(uploadCapture.value).toEqual({
      id: asAttachmentId("att_upload_2"),
      sha256: "d".repeat(64),
      documentId: "doc_upload_2",
      filename: "upload.txt",
      mimeType: "text/plain",
      data: uploadBytes,
    });

    await transport.uploadAttachment({
      id: asAttachmentId("att_upload_3"),
      sha256: "e".repeat(64),
      filename: "detached.txt",
      mimeType: "text/plain",
      bytes: new Uint8Array([7]),
    });
    expect(uploadCapture.value?.documentId).toBeUndefined();
    expect(seen).toEqual([
      "push:cli_transport:signal",
      "pull:cli_transport:signal",
      "checksums:epoch_transport:signal",
      `chunk:${"b".repeat(64)}:0:1:2:signal`,
      "oversize:document:doc_big:signal",
    ]);
  });
});
