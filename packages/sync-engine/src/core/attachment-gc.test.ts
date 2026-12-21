import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, asWorkspaceId, type AttachmentId } from "@inkade/core";
import type { LocalOutboxStore, LocalPendingBlobRecord, SyncTransport } from "../types/index.ts";
import { AttachmentSyncManager } from "./attachment-gc.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";

const WS_ID = asWorkspaceId("ws_gc_fault");

function makeExpiredBlob(
  id: string,
  status: LocalPendingBlobRecord["status"],
): LocalPendingBlobRecord {
  return {
    attachmentId: asAttachmentId(id),
    documentId: asDocumentId("doc_gc_fault"),
    filename: `${id}.bin`,
    mimeType: "application/octet-stream",
    byteSize: 4,
    sha256: "a".repeat(64),
    bytes: new Uint8Array([1, 2, 3, 4]),
    status,
    createdAt: "2025-12-01T00:00:00.000Z",
    orphanedAt: status === "pending_upload" ? "2025-12-01T00:00:00.000Z" : null,
  };
}

function createStubTransport(): SyncTransport {
  const unused = (): Promise<never> => Promise.reject(new Error("unused"));
  return {
    push: unused,
    pull: unused,
    checksums: unused,
    uploadBlobChunk: unused,
    getOversizeEntity: unused,
    uploadAttachment: (input) =>
      Promise.resolve({
        attachment: {
          id: input.id,
          workspaceId: WS_ID,
          mimeType: input.mimeType,
          byteSize: input.bytes.byteLength,
          sha256: input.sha256,
          storageKey: `att/${input.id}`,
          filename: input.filename,
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      }),
  };
}

describe("AttachmentSyncManager orphan GC fault isolation", () => {
  test("single blob deletion or eviction-callback error never blocks subsequent expired blobs", async () => {
    const backing = new MemoryOutboxStore("ns_gc_fault");
    const replica = new MemoryReplicaStore("ns_gc_fault");

    const failDeleteIds = new Set<string>(["att_up_fail", "att_orph_fail"]);
    const outbox: LocalOutboxStore = {
      ...backing,
      namespace: backing.namespace,
      enqueue: (r) => backing.enqueue(r),
      listMutations: (f) => backing.listMutations(f),
      getMutation: (id) => backing.getMutation(id),
      updateMutation: (id, u) => backing.updateMutation(id, u),
      runAtomicOutboxTx: (fn) => backing.runAtomicOutboxTx(fn),
      listDeadLetters: () => backing.listDeadLetters(),
      putDeadLetter: (r) => backing.putDeadLetter(r),
      deleteDeadLetter: (id) => backing.deleteDeadLetter(id),
      putPendingBlob: (b) => backing.putPendingBlob(b),
      getPendingBlob: (id) => backing.getPendingBlob(id),
      listPendingBlobs: () => backing.listPendingBlobs(),
      listPendingBlobSummaries: () => backing.listPendingBlobSummaries(),
      updatePendingBlob: (id, patch) => backing.updatePendingBlob(id, patch),
      deletePendingBlob: (id) => {
        if (failDeleteIds.has(id)) {
          return Promise.reject(new Error(`disk I/O error deleting ${id}`));
        }
        return backing.deletePendingBlob(id);
      },
      appendDiagnostic: (entry) => backing.appendDiagnostic(entry),
      listDiagnostics: () => backing.listDiagnostics(),
      putMergeReview: (r) => backing.putMergeReview(r),
      listMergeReviews: () => backing.listMergeReviews(),
      listMergeReviewSummaries: () => backing.listMergeReviewSummaries(),
      dismissMergeReview: (id) => backing.dismissMergeReview(id),
      putAlias: (t, c, n) => backing.putAlias(t, c, n),
      listAliases: () => backing.listAliases(),
      nextClientSeq: () => backing.nextClientSeq(),
      getPendingCount: () => backing.getPendingCount(),
      exportEscapeBundle: () => backing.exportEscapeBundle(),
      clearAll: () => backing.clearAll(),
      close: () => backing.close(),
    };

    await backing.putPendingBlob(makeExpiredBlob("att_up_fail", "uploaded"));
    await backing.putPendingBlob(makeExpiredBlob("att_up_ok", "uploaded"));
    await backing.putPendingBlob(makeExpiredBlob("att_orph_cb_fail", "pending_upload"));
    await backing.putPendingBlob(makeExpiredBlob("att_orph_fail", "pending_upload"));
    await backing.putPendingBlob(makeExpiredBlob("att_orph_ok", "pending_upload"));

    const evicted: AttachmentId[] = [];
    const manager = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport: createStubTransport(),
      onAttachmentEvicted: (id) => {
        if (id === "att_orph_cb_fail") {
          throw new Error("eviction callback failed");
        }
        evicted.push(id);
      },
    });

    const result = await manager.runOrphanBlobGc({
      nowMs: Date.parse("2026-01-01T12:00:00.000Z"),
    });

    expect(result).toEqual({
      markedOrphanCount: 0,
      revivedCount: 0,
      deletedCount: 3,
    });
    expect(evicted).toEqual([asAttachmentId("att_up_ok"), asAttachmentId("att_orph_ok")]);

    const remainingIds = (await backing.listPendingBlobSummaries()).map((s) => s.attachmentId);
    expect(remainingIds.sort()).toEqual([
      asAttachmentId("att_orph_fail"),
      asAttachmentId("att_up_fail"),
    ]);

    const gcWarnings = (await backing.listDiagnostics()).filter(
      (d) => d.phase === "gc" && d.level === "warn",
    );
    expect(gcWarnings).toHaveLength(3);
  });

  test("diagnostic persistence failure inside GC error handler still lets subsequent blobs delete", async () => {
    const backing = new MemoryOutboxStore("ns_gc_diag_fail");
    const replica = new MemoryReplicaStore("ns_gc_diag_fail");
    const outbox: LocalOutboxStore = {
      ...backing,
      namespace: backing.namespace,
      enqueue: (r) => backing.enqueue(r),
      listMutations: (f) => backing.listMutations(f),
      getMutation: (id) => backing.getMutation(id),
      updateMutation: (id, u) => backing.updateMutation(id, u),
      runAtomicOutboxTx: (fn) => backing.runAtomicOutboxTx(fn),
      listDeadLetters: () => backing.listDeadLetters(),
      putDeadLetter: (r) => backing.putDeadLetter(r),
      deleteDeadLetter: (id) => backing.deleteDeadLetter(id),
      putPendingBlob: (b) => backing.putPendingBlob(b),
      getPendingBlob: (id) => backing.getPendingBlob(id),
      listPendingBlobs: () => backing.listPendingBlobs(),
      listPendingBlobSummaries: () => backing.listPendingBlobSummaries(),
      updatePendingBlob: (id, patch) => backing.updatePendingBlob(id, patch),
      deletePendingBlob: (id) =>
        id === "att_first_fail"
          ? Promise.reject(new Error("boom"))
          : backing.deletePendingBlob(id),
      appendDiagnostic: () => Promise.reject(new Error("diagnostic store full")),
      listDiagnostics: () => backing.listDiagnostics(),
      putMergeReview: (r) => backing.putMergeReview(r),
      listMergeReviews: () => backing.listMergeReviews(),
      listMergeReviewSummaries: () => backing.listMergeReviewSummaries(),
      dismissMergeReview: (id) => backing.dismissMergeReview(id),
      putAlias: (t, c, n) => backing.putAlias(t, c, n),
      listAliases: () => backing.listAliases(),
      nextClientSeq: () => backing.nextClientSeq(),
      getPendingCount: () => backing.getPendingCount(),
      exportEscapeBundle: () => backing.exportEscapeBundle(),
      clearAll: () => backing.clearAll(),
      close: () => backing.close(),
    };

    await backing.putPendingBlob(makeExpiredBlob("att_first_fail", "uploaded"));
    await backing.putPendingBlob(makeExpiredBlob("att_second_ok", "uploaded"));

    const manager = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport: createStubTransport(),
    });

    const result = await manager.runOrphanBlobGc({
      nowMs: Date.parse("2026-01-01T12:00:00.000Z"),
    });
    expect(result).toEqual({
      markedOrphanCount: 0,
      revivedCount: 0,
      deletedCount: 1,
    });
    expect((await backing.listPendingBlobSummaries()).map((s) => s.attachmentId)).toEqual([
      asAttachmentId("att_first_fail"),
    ]);
  });
});
