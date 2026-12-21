import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type AttachmentId,
  type AttachmentRecord,
} from "@inkade/core";
import { AttachmentSyncManager } from "./attachment-gc.ts";
import { SyncEngine } from "./engine.ts";
import { executeSingleSyncCycle } from "./engine-cycle.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import { reassignRedirectedBlobs, runAttachmentUploadPhase } from "./engine-push-wire.ts";
import { EngineTimerController } from "./engine-timers.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { scanPersistedNamespacesForProtocolMismatch } from "./protocol-mismatch-guard.ts";
import type {
  LocalOutboxStore,
  LocalPendingBlobRecord,
  SyncTransport,
} from "../types/index.ts";

const WS_ID = asWorkspaceId("ws_eviction");

function makeBlob(
  id: string,
  documentId: string | null,
  status: LocalPendingBlobRecord["status"],
  overrides?: Partial<LocalPendingBlobRecord>,
): LocalPendingBlobRecord {
  return {
    attachmentId: asAttachmentId(id),
    documentId: documentId ? asDocumentId(documentId) : null,
    filename: `${id}.png`,
    mimeType: "image/png",
    byteSize: 8,
    sha256: "b".repeat(64),
    bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    status,
    createdAt: "2026-01-01T00:00:00.000Z",
    orphanedAt: null,
    ...overrides,
  };
}

function makeAttachmentRecord(id: string): AttachmentRecord {
  return {
    id: asAttachmentId(id),
    workspaceId: WS_ID,
    mimeType: "image/png",
    byteSize: 8,
    sha256: "b".repeat(64),
    storageKey: `att/${id}`,
    filename: `${id}.png`,
    createdAt: "2026-01-01T00:00:00.000Z",
    extractedText: null,
    extractionStatus: "none",
    uploadedByActorKey: null,
    draftLeaseExpiresAt: null,
    deletedAt: null,
  };
}

function createSummaryOnlyOutboxProxy(backing: LocalOutboxStore) {
  const fetchedFullIds: AttachmentId[] = [];
  const proxy: LocalOutboxStore = {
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
    getPendingBlob: async (id) => {
      fetchedFullIds.push(id);
      return backing.getPendingBlob(id);
    },
    listPendingBlobs: () => {
      throw new Error("listPendingBlobs() must never be called by summary-first GC / push wire");
    },
    listPendingBlobSummaries: () => backing.listPendingBlobSummaries(),
    updatePendingBlob: (id, patch) => backing.updatePendingBlob(id, patch),
    deletePendingBlob: (id) => backing.deletePendingBlob(id),
    appendDiagnostic: (e) => backing.appendDiagnostic(e),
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
  return { proxy, fetchedFullIds };
}

function createStubTransport(): SyncTransport {
  const notUsed = (): Promise<never> => Promise.reject(new Error("unused"));
  return {
    push: notUsed,
    pull: notUsed,
    checksums: notUsed,
    uploadBlobChunk: notUsed,
    getOversizeEntity: notUsed,
    uploadAttachment: async (input) => Promise.resolve({ attachment: makeAttachmentRecord(input.id) }),
  };
}

describe("Summary-first attachment GC, onAttachmentEvicted, and V3 D5 fail-closed guard", () => {
  test("flushPendingBlobs, runOrphanBlobGc, and reassignRedirectedBlobs use listPendingBlobSummaries and fire onAttachmentEvicted on GC + upload", async () => {
    const rawOutbox = new MemoryOutboxStore("ns_summary");
    const replica = new MemoryReplicaStore("ns_summary");
    const { proxy: outbox, fetchedFullIds } = createSummaryOnlyOutboxProxy(rawOutbox);
    const evictedIds: AttachmentId[] = [];
    const transport = createStubTransport();

    // Deferred blob (document creation still queued in outbox -> must NOT call getPendingBlob!)
    await outbox.enqueue({
      mutationId: "mut_doc_deferred",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "document:doc_deferred",
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_deferred"),
        payload: {
          spaceId: asSpaceId("spc_1"),
          kind: "article",
          title: "Deferred doc",
          contentMarkdown: "![x](/api/v1/attachments/att_deferred/download)",
        },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outbox.putPendingBlob(makeBlob("att_deferred", "doc_deferred", "pending_upload"));

    // Uploadable blob (document already in replica referencing it -> hydrates ONLY this blob!)
    await replica.applyEntriesMonotonic([
      {
        key: "document:doc_ready",
        entityType: "document",
        entityId: asDocumentId("doc_ready"),
        spaceId: null,
        scopeRootType: "document",
        scopeRootId: asDocumentId("doc_ready"),
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: {
          id: asDocumentId("doc_ready"),
          contentMarkdown:
            "![img](/api/v1/attachments/att_ready/download) ![p2](/api/v1/attachments/att_phase_upload/download)",
        },
      },
    ]);
    await outbox.putPendingBlob(makeBlob("att_ready", "doc_ready", "pending_upload"));
    await outbox.putPendingBlob(makeBlob("att_orphan_skip", "doc_ready", "pending_upload"));

    const manager = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport,
      onAttachmentEvicted: (id) => {
        evictedIds.push(id);
      },
    });

    const flushResult = await manager.flushPendingBlobs({
      nowMs: Date.parse("2026-01-01T00:05:00.000Z"),
    });
    expect(flushResult.deferredIds).toEqual([asAttachmentId("att_deferred")]);
    expect(flushResult.orphanedIds).toEqual([asAttachmentId("att_orphan_skip")]);
    expect(flushResult.uploadedIds).toEqual([asAttachmentId("att_ready")]);
    expect(fetchedFullIds).toEqual([asAttachmentId("att_ready")]);

    const ctx = createEngineContext(
      {
        namespace: "ns_summary",
        outboxStore: outbox,
        replicaStore: replica,
        transport,
        onAttachmentEvicted: (id) => {
          evictedIds.push(id);
        },
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(undefined),
        flushLocalDraftsNow: () => Promise.resolve(undefined),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(undefined),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    await reassignRedirectedBlobs(ctx, "doc_deferred", "doc_canonical");
    const redirectedSummary = (await outbox.listPendingBlobSummaries()).find(
      (s) => s.attachmentId === asAttachmentId("att_deferred"),
    );
    expect(redirectedSummary?.documentId).toBe(asDocumentId("doc_canonical"));
    // Neither redirect nor GC ever called getPendingBlob again or listPendingBlobs
    expect(fetchedFullIds).toEqual([asAttachmentId("att_ready")]);

    // Expired uploaded blob + expired orphan blob -> trigger both GC delete paths
    await outbox.putPendingBlob(
      makeBlob("att_uploaded_expired", null, "uploaded", {
        createdAt: "2025-12-01T00:00:00.000Z",
      }),
    );
    await outbox.putPendingBlob(
      makeBlob("att_orphan_expired", "doc_ready", "pending_upload", {
        orphanedAt: "2025-12-01T00:00:00.000Z",
      }),
    );

    const gcResult = await manager.runOrphanBlobGc({
      nowMs: Date.parse("2026-01-01T12:00:00.000Z"),
    });
    expect(gcResult.deletedCount).toBe(2);
    expect(evictedIds).toEqual([
      asAttachmentId("att_uploaded_expired"),
      asAttachmentId("att_orphan_expired"),
    ]);

    // Also verify runAttachmentUploadPhase fires onAttachmentEvicted on upload
    await outbox.putPendingBlob(makeBlob("att_phase_upload", "doc_ready", "pending_upload"));
    await runAttachmentUploadPhase(ctx);
    expect(evictedIds).toEqual([
      asAttachmentId("att_uploaded_expired"),
      asAttachmentId("att_orphan_expired"),
      asAttachmentId("att_phase_upload"),
    ]);
  });

  test("SyncEngine exposes readonly namespace and D5 fail-closed guard blocks cutover with unpushed legacy work", async () => {
    const outbox = new MemoryOutboxStore("ns_exposed");
    const replica = new MemoryReplicaStore("ns_exposed");
    const engine = new SyncEngine({
      namespace: "ns_exposed",
      outboxStore: outbox,
      replicaStore: replica,
      transport: createStubTransport(),
    });
    expect(engine.namespace).toBe("ns_exposed");

    await outbox.enqueue({
      mutationId: "mut_legacy_1",
      clientId: "c_legacy",
      clientSeq: 1,
      partitionKey: "doc:1",
      dependsOn: [],
      op: {
        kind: "legacy.upsert",
      } as unknown as Parameters<LocalOutboxStore["enqueue"]>[0]["op"],
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const blockedReport = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_exposed",
        protocolVersion: 2,
        outboxStore: outbox,
        replicaStore: replica,
      },
      expectedProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });
    expect(blockedReport.blocked).toBe(true);
    expect(blockedReport.primaryReason).toBe("legacy_outbox_mutations");
    expect(blockedReport.totalIncompatibleMutations).toBe(1);

    // Pending blob in an inactive protocol-mismatched namespace must NOT block the clean active namespace,
    // while retaining the inactive namespace entry for diagnostics.
    const mismatchedBlobOutbox = new MemoryOutboxStore("ns_legacy_blob");
    await mismatchedBlobOutbox.putPendingBlob(makeBlob("att_legacy_1", null, "pending_upload"));
    const inactiveBlobReport = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_clean",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        outboxStore: new MemoryOutboxStore("ns_clean"),
      },
      inactiveNamespaces: [
        {
          namespace: "ns_legacy_blob",
          protocolVersion: 2,
          outboxStore: mismatchedBlobOutbox,
        },
      ],
      expectedProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });
    expect(inactiveBlobReport.blocked).toBe(false);
    expect(inactiveBlobReport.totalPendingBlobs).toBe(0);
    expect(inactiveBlobReport.recoveryActions).toEqual([]);
    const inactiveBlobDiag = inactiveBlobReport.namespaces.find(
      (n) => !n.active && n.namespace === "ns_legacy_blob",
    );
    expect(inactiveBlobDiag?.pendingBlobCount).toBe(1);
    expect(inactiveBlobDiag?.blockedReasons).toContain("legacy_pending_blobs");

    // When the protocol-mismatched namespace with a pending blob is active, it blocks fail-closed.
    const activeBlobReport = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_legacy_blob",
        protocolVersion: 2,
        outboxStore: mismatchedBlobOutbox,
      },
      expectedProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });
    expect(activeBlobReport.blocked).toBe(true);
    expect(activeBlobReport.totalPendingBlobs).toBe(1);
    expect(activeBlobReport.recoveryActions).toContain("export_escape_bundle");
  });

  test("executeSingleSyncCycle honors stopController/canHitNetwork cutoffs and error/bootstrap phase transitions", async () => {
    const mkCtx = (opts?: {
      readonly online?: boolean;
      readonly canHit?: () => boolean;
      readonly transport?: SyncTransport;
    }) => {
      const outbox = new MemoryOutboxStore("ns_cycle");
      const replica = new MemoryReplicaStore("ns_cycle");
      const ctx = createEngineContext(
        {
          namespace: "ns_cycle",
          outboxStore: outbox,
          replicaStore: replica,
          transport: opts?.transport ?? createStubTransport(),
          initialOnline: opts?.online ?? true,
        },
        new EngineTimerController(),
        {
          serializeOutboxOp: (fn) => fn(),
          refreshState: () => Promise.resolve(undefined),
          flushLocalDraftsNow: () => Promise.resolve(undefined),
          enqueueMutation: () => Promise.reject(new Error("unused")),
          syncNow: () => Promise.resolve(undefined),
          getLocalDraftCompatibilityInfos: () => [],
        },
      );
      if (opts?.canHit) {
        (ctx as { canHitNetwork: () => boolean }).canHitNetwork = opts.canHit;
      }
      return { ctx, outbox, replica };
    };

    // 1. Aborted/offline right after bootstrap stops early without calling push
    let pullCalls = 0;
    const stopBoot = mkCtx({
      canHit: () => false,
      transport: {
        ...createStubTransport(),
        pull: () => {
          pullCalls += 1;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "ep_1",
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: "s",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 1,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      },
    });
    let backoffCount = 0;
    await executeSingleSyncCycle(stopBoot.ctx, () => {
      backoffCount += 1;
      return Promise.resolve();
    });
    expect(backoffCount).toBe(0);
    expect(pullCalls).toBe(2);

    // 2. Ready replica cuts off after push when canHitNetwork() flips false
    let hitCount = 0;
    const stopAfterPush = mkCtx({
      canHit: () => {
        hitCount += 1;
        return hitCount <= 1;
      },
    });
    await stopAfterPush.replica.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 1,
      scopeHash: "s",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });
    await executeSingleSyncCycle(stopAfterPush.ctx, () => {
      backoffCount += 1;
      return Promise.resolve();
    });
    expect(backoffCount).toBe(0);

    // 3. Cuts off after attachment upload when stopController aborts
    let hitCountUpload = 0;
    const stopAfterUpload = mkCtx({
      canHit: () => {
        hitCountUpload += 1;
        return hitCountUpload <= 2;
      },
    });
    await stopAfterUpload.replica.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 1,
      scopeHash: "s",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });
    await executeSingleSyncCycle(stopAfterUpload.ctx, () => {
      backoffCount += 1;
      return Promise.resolve();
    });
    expect(backoffCount).toBe(0);

    // 4. Cuts off after pull before checksum/gc when stopController aborts on 3rd check
    let hitCountPull = 0;
    const stopAfterPull = mkCtx({
      canHit: () => {
        hitCountPull += 1;
        return hitCountPull <= 3;
      },
      transport: {
        ...createStubTransport(),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "ep_1",
            serverCurrentSeq: 1,
            scopeHash: "s",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
      },
    });
    await stopAfterPull.replica.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 1,
      scopeHash: "s",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });
    await executeSingleSyncCycle(stopAfterPull.ctx, () => {
      backoffCount += 1;
      return Promise.resolve();
    });
    expect(backoffCount).toBe(0);

    // 5. Catch handler resets "bootstrapping" to "offline" when !online, but preserves "degraded_quota"
    const errOffline = mkCtx({ online: false });
    errOffline.ctx.flushLocalDraftsNow = () => Promise.reject(new Error("flush network error"));
    errOffline.ctx.state.phase = "bootstrapping";
    await executeSingleSyncCycle(errOffline.ctx, () => {
      backoffCount += 1;
      return Promise.resolve();
    });
    const offlinePhaseAfter: string = errOffline.ctx.state.phase;
    expect(offlinePhaseAfter).toBe("offline");
    expect(backoffCount).toBe(1);

    const errQuota = mkCtx({ online: true });
    errQuota.ctx.flushLocalDraftsNow = () => {
      errQuota.ctx.state.phase = "degraded_quota";
      return Promise.reject(new Error("non-quota error after state change"));
    };
    await executeSingleSyncCycle(errQuota.ctx, () => {
      backoffCount += 1;
      return Promise.resolve();
    });
    const quotaPhaseAfter: string = errQuota.ctx.state.phase;
    expect(quotaPhaseAfter).toBe("degraded_quota");
    expect(backoffCount).toBe(2);

    // 6. stopController abort cuts off after bootstrap/push/upload even when canHitNetwork()=true, and non-syncing/non-bootstrapping phase stays intact on normal exit
    let bootPullCalls = 0;
    const abortAfterBoot = mkCtx({
      canHit: () => true,
      transport: {
        ...createStubTransport(),
        pull: () => {
          bootPullCalls += 1;
          if (bootPullCalls === 2) {
            abortAfterBoot.ctx.state.stopController.abort();
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "ep_1",
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: "s",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 1,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      },
    });
    await executeSingleSyncCycle(abortAfterBoot.ctx, () => {
      backoffCount += 1;
      return Promise.resolve();
    });
    expect(backoffCount).toBe(2);

    const markReady = async (rep: MemoryReplicaStore) =>
      rep.putMeta({
        key: "primary",
        syncEpoch: "ep_1",
        lastSeq: 1,
        scopeHash: "s",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 1,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_1",
      });

    const abortAfterPush = mkCtx({ canHit: () => true });
    await markReady(abortAfterPush.replica);
    await abortAfterPush.outbox.enqueue({
      mutationId: "mut_cy_abort",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: `document:${asDocumentId("doc_cy_1")}`,
      dependsOn: [],
      op: {
        op: "object.lifecycle",
        entityType: "document",
        entityId: asDocumentId("doc_cy_1"),
        transition: "archive",
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    abortAfterPush.ctx.transport.push = () => {
      abortAfterPush.ctx.state.stopController.abort();
      return Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        results: [],
      });
    };
    await executeSingleSyncCycle(abortAfterPush.ctx, () => {
      backoffCount += 1;
      return Promise.resolve();
    });
    expect(backoffCount).toBe(2);

    const keepPhaseCtx = mkCtx({
      canHit: () => true,
      transport: {
        ...createStubTransport(),
        pull: () => {
          keepPhaseCtx.ctx.state.phase = "degraded_quota";
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "ep_1",
            serverCurrentSeq: 1,
            scopeHash: "s",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      },
    });
    await markReady(keepPhaseCtx.replica);
    await executeSingleSyncCycle(keepPhaseCtx.ctx, () => Promise.resolve());
    expect(keepPhaseCtx.ctx.state.phase).toBe("degraded_quota");
  });

  test("AttachmentSyncManager covers non-doc upsert non-deferral, orphan revival on flush, exact retention boundaries, and global null-doc GC", async () => {
    const outbox = new MemoryOutboxStore("ns_gc_boundaries");
    const replica = new MemoryReplicaStore("ns_gc_boundaries");
    const evicted: AttachmentId[] = [];
    const manager = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport: createStubTransport(),
      onAttachmentEvicted: (id) => {
        evicted.push(id);
      },
    });

    // Non-document `object.upsert` sharing the same ID string must NOT defer document blob upload
    await replica.applyEntriesMonotonic([
      {
        key: "document:shared_id_1",
        entityType: "document",
        entityId: "shared_id_1",
        spaceId: null,
        scopeRootType: "document",
        scopeRootId: "shared_id_1",
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: {
          id: "shared_id_1",
          contentMarkdown:
            "![t](/api/v1/attachments/att_non_doc_upsert/download) ![g](/api/v1/attachments/att_global_ref/download)",
        },
      },
    ]);
    await outbox.enqueue({
      mutationId: "mut_task_same_id",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "task:shared_id_1",
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: asTaskId("shared_id_1"),
        payload: {
          spaceId: asSpaceId("spc_1"),
          title: "Task sharing id",
          statusId: asWorkflowStateId("wst_1"),
        },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outbox.putPendingBlob(
      makeBlob("att_non_doc_upsert", "shared_id_1", "pending_upload", {
        orphanedAt: "2025-12-30T00:00:00.000Z",
      }),
    );

    const flushRes = await manager.flushPendingBlobs({ nowMs: 100_000 });
    expect(flushRes.uploadedIds).toEqual([asAttachmentId("att_non_doc_upsert")]);
    expect(flushRes.deferredIds).toEqual([]);
    const flushedMeta = (await outbox.listPendingBlobSummaries()).find(
      (b) => b.attachmentId === asAttachmentId("att_non_doc_upsert"),
    );
    expect(flushedMeta?.orphanedAt).toBeNull();

    // Uploaded retention exact `>= graceMs` boundary vs `< graceMs`
    const graceMs = 10_000;
    const nowMs = 100_000;
    await outbox.putPendingBlob(
      makeBlob("att_up_exact_created", null, "uploaded", {
        createdAt: new Date(nowMs - graceMs).toISOString(),
        orphanedAt: null,
      }),
    );
    await outbox.putPendingBlob(
      makeBlob("att_up_fresh_created", null, "uploaded", {
        createdAt: new Date(nowMs - graceMs + 1).toISOString(),
        orphanedAt: null,
      }),
    );
    await outbox.putPendingBlob(
      makeBlob("att_up_exact_orphan", null, "uploaded", {
        createdAt: new Date(nowMs - 1_000).toISOString(),
        orphanedAt: new Date(nowMs - graceMs).toISOString(),
      }),
    );
    await outbox.putPendingBlob(
      makeBlob("att_up_fresh_orphan", null, "uploaded", {
        createdAt: new Date(nowMs - 1_000).toISOString(),
        orphanedAt: new Date(nowMs - graceMs + 1).toISOString(),
      }),
    );

    // Global (`documentId: null`) blobs: one revived from orphan, one newly marked orphan
    await outbox.putPendingBlob(
      makeBlob("att_global_ref", null, "pending_upload", {
        createdAt: new Date(nowMs - 1_000).toISOString(),
        orphanedAt: new Date(nowMs - 5_000).toISOString(),
      }),
    );
    await outbox.putPendingBlob(
      makeBlob("att_global_unlinked", null, "pending_upload", {
        createdAt: new Date(nowMs - 1_000).toISOString(),
        orphanedAt: null,
      }),
    );

    const gcRes = await manager.runOrphanBlobGc({ nowMs, graceMs });
    expect(gcRes).toEqual({
      markedOrphanCount: 1,
      revivedCount: 1,
      deletedCount: 2,
    });
    expect(evicted).toEqual([
      asAttachmentId("att_up_exact_created"),
      asAttachmentId("att_up_exact_orphan"),
    ]);
    const remainingIds = (await outbox.listPendingBlobSummaries()).map((s) => s.attachmentId);
    expect(remainingIds).toContain(asAttachmentId("att_up_fresh_created"));
    expect(remainingIds).toContain(asAttachmentId("att_up_fresh_orphan"));
    expect(remainingIds).toContain(asAttachmentId("att_global_ref"));
    expect(remainingIds).toContain(asAttachmentId("att_global_unlinked"));
    const revivedGlobal = (await outbox.listPendingBlobSummaries()).find(
      (s) => s.attachmentId === asAttachmentId("att_global_ref"),
    );
    expect(revivedGlobal?.orphanedAt).toBeNull();
  });

  test("runOrphanBlobGc stamps delete and eviction error diagnostics with deterministic options.nowMs", async () => {
    const fixedNowMs = Date.parse("2026-06-15T12:34:56.789Z");
    const fixedNowIso = new Date(fixedNowMs).toISOString();
    const expiredCreatedAt = new Date(fixedNowMs - 10 * 24 * 60 * 60 * 1000).toISOString();

    const backing = new MemoryOutboxStore("ns_gc_diag_clock");
    const replica = new MemoryReplicaStore("ns_gc_diag_clock");
    await backing.putPendingBlob(
      makeBlob("att_del_fail", null, "uploaded", { createdAt: expiredCreatedAt }),
    );
    await backing.putPendingBlob(
      makeBlob("att_evict_fail", null, "uploaded", { createdAt: expiredCreatedAt }),
    );

    const outbox: LocalOutboxStore = {
      ...createSummaryOnlyOutboxProxy(backing).proxy,
      deletePendingBlob: (id) => {
        if (id === asAttachmentId("att_del_fail")) {
          return Promise.reject(new Error("disk busy"));
        }
        return backing.deletePendingBlob(id);
      },
    };

    const manager = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport: createStubTransport(),
      onAttachmentEvicted: (id) => {
        if (id === asAttachmentId("att_evict_fail")) {
          return Promise.reject(new Error("evict hook failed"));
        }
        return undefined;
      },
    });

    const result = await manager.runOrphanBlobGc({ nowMs: fixedNowMs });
    expect(result.deletedCount).toBe(1);

    const diagnostics = await backing.listDiagnostics();
    const delDiag = diagnostics.find((d) => d.id.startsWith("gc_del_err_att_del_fail_"));
    const evictDiag = diagnostics.find((d) => d.id.startsWith("gc_evict_cb_err_att_evict_fail_"));

    expect(delDiag).toEqual({
      id: `gc_del_err_att_del_fail_${fixedNowMs}`,
      timestamp: fixedNowIso,
      level: "warn",
      phase: "gc",
      message: "Failed to delete expired blob att_del_fail: disk busy",
    });
    expect(evictDiag).toEqual({
      id: `gc_evict_cb_err_att_evict_fail_${fixedNowMs}`,
      timestamp: fixedNowIso,
      level: "warn",
      phase: "gc",
      message: "Failed to notify eviction callback for blob att_evict_fail: evict hook failed",
    });
  });
});
