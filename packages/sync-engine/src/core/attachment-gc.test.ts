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

  test("reapOrphanedExternalSidecars deletes only unreferenced expired refs, guards leader/staging races, and logs gc diagnostics", async () => {
    const backing = new MemoryOutboxStore("ns_sidecar_gc");
    const replica = new MemoryReplicaStore("ns_sidecar_gc");
    const nowMs = Date.parse("2026-06-01T12:00:00.000Z");

    const refs = [
      "opfs:inkade-blobs/ns_sidecar_gc/att_active",
      "opfs:inkade-blobs/ns_sidecar_gc/att_recent_orphan",
      "opfs:inkade-blobs/ns_sidecar_gc/att_unknown_mtime",
      "opfs:inkade-blobs/ns_sidecar_gc/att_old_orphan",
      "opfs:inkade-blobs/ns_sidecar_gc/att_fail_orphan",
    ];
    const mtimeByRef = new Map<string, number | null>([
      ["opfs:inkade-blobs/ns_sidecar_gc/att_active", nowMs - 60 * 60 * 1000],
      ["opfs:inkade-blobs/ns_sidecar_gc/att_recent_orphan", nowMs - 5 * 60 * 1000],
      ["opfs:inkade-blobs/ns_sidecar_gc/att_unknown_mtime", null],
      ["opfs:inkade-blobs/ns_sidecar_gc/att_old_orphan", nowMs - 20 * 60 * 1000],
      ["opfs:inkade-blobs/ns_sidecar_gc/att_fail_orphan", nowMs - 30 * 60 * 1000],
    ]);
    const deletedRefs: string[] = [];
    let stagingActive = false;

    const sidecarStorage = {
      put: () => Promise.resolve(""),
      get: () => Promise.resolve(new Uint8Array()),
      delete: (ref: string) => {
        if (ref.endsWith("att_fail_orphan")) {
          return Promise.reject(new Error("permission denied"));
        }
        deletedRefs.push(ref);
        return Promise.resolve();
      },
      clearNamespace: () => Promise.resolve(),
      listNamespaceRefs: () => Promise.resolve(refs),
    };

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
      deletePendingBlob: (id) => backing.deletePendingBlob(id),
      listActiveBlobStorageRefs: () =>
        Promise.resolve(new Set(["opfs:inkade-blobs/ns_sidecar_gc/att_active"])),
      hasInFlightBlobStaging: () => stagingActive,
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

    const manager = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport: createStubTransport(),
      externalBlobStorage: sidecarStorage,
    });

    // Non-leader tab skips unconditionally.
    expect(await manager.reapOrphanedExternalSidecars({ nowMs, isLeader: false })).toEqual({
      skippedReason: "not_leader",
      scannedCount: 0,
      skippedRecentCount: 0,
      deletedCount: 0,
      failedCount: 0,
    });
    expect(deletedRefs).toEqual([]);

    // Active staging in store or caller flag skips unconditionally.
    stagingActive = true;
    expect(await manager.reapOrphanedExternalSidecars({ nowMs, isLeader: true })).toEqual({
      skippedReason: "staging_in_flight",
      scannedCount: 0,
      skippedRecentCount: 0,
      deletedCount: 0,
      failedCount: 0,
    });
    stagingActive = false;
    expect(
      await manager.reapOrphanedExternalSidecars({
        nowMs,
        isLeader: true,
        hasInFlightBlobStaging: true,
      }),
    ).toEqual({
      skippedReason: "staging_in_flight",
      scannedCount: 0,
      skippedRecentCount: 0,
      deletedCount: 0,
      failedCount: 0,
    });
    expect(deletedRefs).toEqual([]);

    // Unsupported store/storage combination skips cleanly.
    const unsupportedManager = new AttachmentSyncManager({
      outboxStore: backing,
      replicaStore: replica,
      transport: createStubTransport(),
    });
    expect(
      await unsupportedManager.reapOrphanedExternalSidecars({ nowMs, isLeader: true }),
    ).toEqual({
      skippedReason: "unsupported",
      scannedCount: 0,
      skippedRecentCount: 0,
      deletedCount: 0,
      failedCount: 0,
    });

    // With grace period: active, recent, and unknown-mtime refs survive; expired orphan is reaped.
    const res = await manager.reapOrphanedExternalSidecars({
      nowMs,
      isLeader: true,
      graceMs: 15 * 60 * 1000,
      getRefLastModifiedMs: (ref) => mtimeByRef.get(ref) ?? null,
    });
    expect(res).toEqual({
      skippedReason: null,
      scannedCount: 5,
      skippedRecentCount: 2,
      deletedCount: 1,
      failedCount: 1,
    });
    expect(deletedRefs).toEqual(["opfs:inkade-blobs/ns_sidecar_gc/att_old_orphan"]);

    const gcDiagnostics = (await backing.listDiagnostics()).filter((d) => d.phase === "gc");
    expect(gcDiagnostics.some((d) => d.level === "warn" && d.detail?.ref === "opfs:inkade-blobs/ns_sidecar_gc/att_fail_orphan")).toBe(true);
    expect(gcDiagnostics.some((d) => d.level === "info" && d.detail?.deletedCount === 1)).toBe(true);
  });

  test("reapOrphanedExternalSidecars reaps all unreferenced refs during quiescent leader window without mtime lookup", async () => {
    const backing = new MemoryOutboxStore("ns_sidecar_quiet");
    const replica = new MemoryReplicaStore("ns_sidecar_quiet");
    const deletedRefs: string[] = [];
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
      deletePendingBlob: (id) => backing.deletePendingBlob(id),
      listActiveBlobStorageRefs: () => Promise.resolve(new Set(["idb:ns_sidecar_quiet/att_keep"])),
      hasInFlightBlobStaging: () => false,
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
    const manager = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport: createStubTransport(),
      externalBlobStorage: {
        put: () => Promise.resolve(""),
        get: () => Promise.resolve(new Uint8Array()),
        delete: (ref) => {
          deletedRefs.push(ref);
          return Promise.resolve();
        },
        clearNamespace: () => Promise.resolve(),
        listNamespaceRefs: () =>
          Promise.resolve([
            "idb:ns_sidecar_quiet/att_keep",
            "idb:ns_sidecar_quiet/att_orphan_1",
          ]),
      },
    });
    const res = await manager.reapOrphanedExternalSidecars({
      nowMs: Date.parse("2026-06-01T12:00:00.000Z"),
      isLeader: true,
    });
    expect(res).toEqual({
      skippedReason: null,
      scannedCount: 2,
      skippedRecentCount: 0,
      deletedCount: 1,
      failedCount: 0,
    });
    expect(deletedRefs).toEqual(["idb:ns_sidecar_quiet/att_orphan_1"]);
  });
});
