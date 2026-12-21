import { describe, expect, test } from "bun:test";
import { asAttachmentId, asWorkspaceId, type AttachmentRecord } from "@inkade/core";
import { AttachmentSyncManager } from "./attachment-gc.ts";
import { recoverOrphanedPendingBlobs } from "./engine-timers.ts";
import { SyncEngine } from "./engine.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import type {
  LocalPendingBlobRecord,
  SyncTransport,
  SyncTransportUploadAttachmentInput,
} from "../types/index.ts";

const WS_ID = asWorkspaceId("ws_att_recovery");

function makeStuckBlob(attachmentId: string, status: LocalPendingBlobRecord["status"]): LocalPendingBlobRecord {
  return {
    attachmentId: asAttachmentId(attachmentId),
    // `documentId: null` skips the reference check: this test isolates the resumable-status contract.
    documentId: null,
    filename: "video.mp4",
    mimeType: "video/mp4",
    byteSize: 4,
    sha256: "a".repeat(64),
    bytes: new Uint8Array([1, 2, 3, 4]),
    status,
    createdAt: "2026-01-01T00:00:00.000Z",
    orphanedAt: null,
  };
}

function makeAttachment(attachmentId: string): AttachmentRecord {
  return {
    id: asAttachmentId(attachmentId),
    workspaceId: WS_ID,
    mimeType: "video/mp4",
    byteSize: 4,
    sha256: "a".repeat(64),
    storageKey: `att/${attachmentId}`,
    filename: "video.mp4",
    createdAt: "2026-01-01T00:00:00.000Z",
    extractedText: null,
    extractionStatus: "none",
    uploadedByActorKey: null,
    draftLeaseExpiresAt: null,
    deletedAt: null,
  };
}

function createTransport(uploadCalls: SyncTransportUploadAttachmentInput[]): SyncTransport {
  const notUsed = (): Promise<never> => Promise.reject(new Error("not used in this test"));
  return {
    push: notUsed,
    pull: notUsed,
    checksums: notUsed,
    uploadBlobChunk: notUsed,
    getOversizeEntity: notUsed,
    uploadAttachment: (input) => {
      uploadCalls.push(input);
      return Promise.resolve({ attachment: makeAttachment(input.id) });
    },
  };
}

describe("interrupted attachment upload recovery (S02-P1-1)", () => {
  test("flushPendingBlobs retries a blob stranded in `uploading` after a mid-upload crash", async () => {
    const outbox = new MemoryOutboxStore("ns_att_retry");
    const replica = new MemoryReplicaStore("ns_att_retry");
    const uploadCalls: SyncTransportUploadAttachmentInput[] = [];
    // Simulate a process death between the durable `uploading` write and the transport call.
    await outbox.putPendingBlob(makeStuckBlob("att_stuck_retry", "uploading"));

    const manager = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport: createTransport(uploadCalls),
    });
    const result = await manager.flushPendingBlobs({ nowMs: Date.now() });

    expect(result.uploadedIds).toEqual([asAttachmentId("att_stuck_retry")]);
    expect(uploadCalls).toHaveLength(1);
    expect((await outbox.getPendingBlob(asAttachmentId("att_stuck_retry")))?.status).toBe("uploaded");
  });

  test("engine start resets every orphaned `uploading` blob back to `pending_upload`", async () => {
    const outbox = new MemoryOutboxStore("ns_att_start");
    const replica = new MemoryReplicaStore("ns_att_start");
    await outbox.putPendingBlob(makeStuckBlob("att_stuck_start", "uploading"));

    const engine = new SyncEngine({
      namespace: "ns_att_start",
      replicaStore: replica,
      outboxStore: outbox,
      transport: createTransport([]),
      initialOnline: false,
    });
    try {
      await engine.start();
      const recovered = await outbox.getPendingBlob(asAttachmentId("att_stuck_start"));
      expect(recovered?.status).toBe("pending_upload");
    } finally {
      await engine.stop();
    }
  });

  test("recoverOrphanedPendingBlobs leaves already-uploaded and pending blobs untouched", async () => {
    const outbox = new MemoryOutboxStore("ns_att_sweep");
    await outbox.putPendingBlob(makeStuckBlob("att_done", "uploaded"));
    await outbox.putPendingBlob(makeStuckBlob("att_pending", "pending_upload"));
    const ctx = {
      serializeOutboxOp: <T>(fn: () => Promise<T>) => fn(),
      outboxStore: outbox,
    } as unknown as EngineRuntimeContext;

    await recoverOrphanedPendingBlobs(ctx);

    expect((await outbox.getPendingBlob(asAttachmentId("att_done")))?.status).toBe("uploaded");
    expect((await outbox.getPendingBlob(asAttachmentId("att_pending")))?.status).toBe(
      "pending_upload",
    );
  });
});
