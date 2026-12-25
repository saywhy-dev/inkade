import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  LOCAL_SYNC_STORAGE_VERSION,
} from "@inkade/core";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import {
  discardIncompatibleWorkInNamespaceAfterConfirmation,
  isCompatibleSyncOp,
  scanPersistedNamespacesForProtocolMismatch,
  type PersistedNamespaceSnapshotSource,
} from "./protocol-mismatch-guard.ts";
import type {
  LocalPendingBlobRecord,
  OutboxMutationRecord,
  ReplicaSyncMeta,
} from "../types/index.ts";

const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5PMG");
const SPC_ID = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5PMG");

function makeOutboxMutation(
  id: string,
  op: OutboxMutationRecord["op"],
  status: OutboxMutationRecord["status"] = "pending",
): OutboxMutationRecord {
  return {
    mutationId: id,
    clientId: "cli_pmg_1",
    clientSeq: 1,
    partitionKey: `doc:${DOC_ID}`,
    dependsOn: [],
    op,
    status,
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function makeBlob(
  id: string,
  status: LocalPendingBlobRecord["status"],
): LocalPendingBlobRecord {
  return {
    attachmentId: asAttachmentId(id),
    documentId: DOC_ID,
    filename: `${id}.png`,
    mimeType: "image/png",
    byteSize: 3,
    sha256: "a".repeat(64),
    bytes: new Uint8Array([1, 2, 3]),
    status,
    createdAt: "2026-12-12T00:00:00.000Z",
    orphanedAt: null,
  };
}

function makeMeta(overrides?: Partial<ReplicaSyncMeta>): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "ep_1",
    lastSeq: 5,
    scopeHash: "scope_1",
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: "srv_1",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    ...overrides,
  };
}

describe("protocol-mismatch-guard unit coverage", () => {
  test("isCompatibleSyncOp rejects non-plain records, legacy .kind ops, and malformed V3 ops", () => {
    expect(isCompatibleSyncOp(null)).toBe(false);
    expect(isCompatibleSyncOp("object.patch")).toBe(false);
    expect(isCompatibleSyncOp([])).toBe(false);
    expect(
      isCompatibleSyncOp({
        kind: "document.update_content",
        op: "object.patch",
        entityType: "document",
        entityId: DOC_ID,
        patch: { title: "Bad" },
      }),
    ).toBe(false);
    expect(
      isCompatibleSyncOp({
        op: "object.patch",
        entityType: "document",
        entityId: DOC_ID,
        patch: { title: "Valid" },
      }),
    ).toBe(true);
    expect(
      isCompatibleSyncOp({
        op: "object.upsert",
        entityType: "workspace",
        entityId: "ws_1",
        payload: {},
      }),
    ).toBe(false);
    expect(
      isCompatibleSyncOp({
        op: "outline.batch",
        entityId: DOC_ID,
        operations: [
          { op: "create", tempId: "tmp_p", contentMarkdown: "parent" },
          { op: "create", parentNodeId: "tmp_p", contentMarkdown: "child" },
        ],
      }),
    ).toBe(true);
    expect(
      isCompatibleSyncOp({
        op: "object.upsert",
        entityType: "custom:note",
        entityId: "obj_1",
        payload: { summary: "missing title" },
      }),
    ).toBe(false);
    expect(
      isCompatibleSyncOp({
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: "eat_1",
        blobId: "att_1",
        targetType: "document",
        targetId: DOC_ID,
      }),
    ).toBe(false);
  });

  test("scans drafts, pending blobs, replica vs source versions, dedupes inactive namespaces, and closes inactive handles", async () => {
    const activeOutbox = new MemoryOutboxStore("ns_active");
    const activeReplica = new MemoryReplicaStore("ns_active");
    await activeReplica.putMeta(makeMeta({ protocolVersion: 2 }));
    await activeOutbox.putPendingBlob(makeBlob("att_01ARZ3NDEKTSV4RRFFQ69G5P01", "pending_upload"));
    await activeOutbox.putPendingBlob(makeBlob("att_01ARZ3NDEKTSV4RRFFQ69G5P02", "uploading"));
    await activeOutbox.putPendingBlob(makeBlob("att_01ARZ3NDEKTSV4RRFFQ69G5P03", "uploaded"));

    const dupOutbox = new MemoryOutboxStore("ns_inactive");
    const dupReplica = new MemoryReplicaStore("ns_inactive");
    await dupOutbox.putPendingBlob(makeBlob("att_01ARZ3NDEKTSV4RRFFQ69G5P04", "pending_upload"));
    let closeCalls = 0;

    const inactiveSource: PersistedNamespaceSnapshotSource = {
      namespace: "ns_inactive",
      protocolVersion: null,
      outboxStore: dupOutbox,
      replicaStore: dupReplica,
      close: () => {
        closeCalls += 1;
      },
    };

    const duplicateSameAsActive: PersistedNamespaceSnapshotSource = {
      namespace: "ns_active",
      outboxStore: activeOutbox,
      close: () => {
        closeCalls += 100;
      },
    };

    const report = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_active",
        outboxStore: activeOutbox,
        replicaStore: activeReplica,
        uncommittedDrafts: [
          { documentId: DOC_ID, incompatibleReason: "v2_missing_ancestor" },
          { documentId: DOC_ID, protocolVersion: 2 },
          { documentId: DOC_ID, baseContentSha256: null },
          { documentId: DOC_ID, baseContentSha256: "" },
          { documentId: DOC_ID, protocolVersion: LOCAL_SYNC_STORAGE_VERSION, baseContentSha256: "b".repeat(64) },
        ],
      },
      inactiveNamespaces: [duplicateSameAsActive, inactiveSource, inactiveSource],
    });

    expect(closeCalls).toBe(1);
    expect(report.blocked).toBe(true);
    expect(report.primaryReason).toBe("legacy_uncommitted_drafts");
    // Because activeReplica is stamped V2, forceVersionMismatch treats every draft in ns_active as incompatible.
    expect(report.totalUncommittedDrafts).toBe(5);
    expect(report.totalPendingBlobs).toBe(2);
    expect(report.needsDisposableReplicaReset).toBe(false);
    expect(report.namespaces[0]?.detectedProtocolVersion).toBe(2);
    expect(report.namespaces[0]?.blockedReasons).toEqual([
      "legacy_uncommitted_drafts",
      "legacy_pending_blobs",
      "protocol_version_mismatch",
    ]);
    expect(report.namespaces[1]?.detectedProtocolVersion).toBeNull();
    expect(report.namespaces[1]?.pendingBlobCount).toBe(1);
    expect(report.namespaces[1]?.blockedReasons).toEqual(["legacy_pending_blobs"]);

    // In a V3-stamped active namespace, valid drafts pass while empty/null SHA or V2 drafts still block.
    const v3Outbox = new MemoryOutboxStore("ns_v3_draft_check");
    const v3Replica = new MemoryReplicaStore("ns_v3_draft_check");
    await v3Replica.putMeta(makeMeta({ protocolVersion: LOCAL_SYNC_STORAGE_VERSION }));
    const v3DraftReport = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_v3_draft_check",
        outboxStore: v3Outbox,
        replicaStore: v3Replica,
        uncommittedDrafts: [
          { documentId: DOC_ID, protocolVersion: LOCAL_SYNC_STORAGE_VERSION, baseContentSha256: "b".repeat(64) },
          { documentId: DOC_ID, baseContentSha256: "" },
        ],
      },
    });
    expect(v3DraftReport.blocked).toBe(true);
    expect(v3DraftReport.totalUncommittedDrafts).toBe(1);
  });


  test("computes blocking state and totals strictly from the active namespace while preserving inactive diagnostics", async () => {
    const activeOutbox = new MemoryOutboxStore("ns_active_only");
    const activeReplica = new MemoryReplicaStore("ns_active_only");
    await activeReplica.putMeta(makeMeta({ protocolVersion: LOCAL_SYNC_STORAGE_VERSION }));
    const inactiveOutbox = new MemoryOutboxStore("ns_inactive_only");
    const inactiveReplica = new MemoryReplicaStore("ns_inactive_only");
    await inactiveOutbox.enqueue(
      makeOutboxMutation("mut_inactive_v2", {
        kind: "document.update_content",
        entityId: DOC_ID,
        baseVersion: 1,
        contentMarkdown: "old",
      } as unknown as OutboxMutationRecord["op"]),
    );
    await inactiveReplica.putMeta(makeMeta({ protocolVersion: 2 }));

    const report = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_active_only",
        outboxStore: activeOutbox,
        replicaStore: activeReplica,
      },
      inactiveNamespaces: [
        {
          namespace: "ns_inactive_only",
          protocolVersion: 2,
          outboxStore: inactiveOutbox,
          replicaStore: inactiveReplica,
        },
      ],
    });

    expect(report.blocked).toBe(false);
    expect(report.primaryReason).toBeNull();
    expect(report.recoveryActions).toEqual([]);
    expect(report.totalIncompatibleMutations).toBe(0);
    expect(report.totalIncompatibleConflicts).toBe(0);
    expect(report.totalUncommittedDrafts).toBe(0);
    expect(report.totalPendingBlobs).toBe(0);
    expect(report.namespaces).toHaveLength(2);
    expect(report.namespaces[1]).toMatchObject({
      namespace: "ns_inactive_only",
      active: false,
      incompatibleMutationCount: 1,
    });
    expect(report.namespaces[1]?.blockedReasons).toContain("legacy_outbox_mutations");
  });

  test("triggers disposable replica reset for clean mismatched or unversioned active replicas, but never for fresh uninitialized ones", async () => {
    const cleanOutbox = new MemoryOutboxStore("ns_clean_v3");
    const freshReplica = new MemoryReplicaStore("ns_clean_v3");
    await freshReplica.putMeta(
      makeMeta({
        protocolVersion: null,
        bootstrapComplete: false,
        lastSeq: 0,
        syncEpoch: null,
      }),
    );

    const freshReport = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_clean_v3",
        outboxStore: cleanOutbox,
        replicaStore: freshReplica,
      },
    });
    expect(freshReport.blocked).toBe(false);
    expect(freshReport.needsDisposableReplicaReset).toBe(false);

    await freshReplica.putMeta(
      makeMeta({
        protocolVersion: null,
        bootstrapComplete: false,
        lastSeq: 0,
        syncEpoch: "ep_old",
      }),
    );
    const legacyEpochReport = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_clean_v3",
        outboxStore: cleanOutbox,
        replicaStore: freshReplica,
      },
    });
    expect(legacyEpochReport.blocked).toBe(false);
    expect(legacyEpochReport.needsDisposableReplicaReset).toBe(true);
  });

  test("discardIncompatibleWorkInNamespaceAfterConfirmation preserves valid V3 ops and cleans mismatched work", async () => {
    const outbox = new MemoryOutboxStore("ns_discard");
    const validOp: OutboxMutationRecord["op"] = {
      op: "object.upsert",
      entityType: "space",
      entityId: SPC_ID,
      payload: { name: "Keep" },
    };
    const legacyOp = JSON.parse(
      JSON.stringify({ kind: "space.create", spaceId: SPC_ID, name: "Legacy" }),
    ) as OutboxMutationRecord["op"];

    await outbox.enqueue(makeOutboxMutation("mut_valid_v3", validOp));
    await outbox.enqueue(makeOutboxMutation("mut_legacy_v2", legacyOp, "conflict"));
    await outbox.putPendingBlob(makeBlob("att_01ARZ3NDEKTSV4RRFFQ69G5P10", "uploading"));
    await outbox.putPendingBlob(makeBlob("att_01ARZ3NDEKTSV4RRFFQ69G5P11", "uploaded"));

    const activeDrop = await discardIncompatibleWorkInNamespaceAfterConfirmation({
      source: {
        namespace: "ns_discard",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        outboxStore: outbox,
      },
      active: true,
    });
    expect(activeDrop).toEqual({ droppedMutationCount: 1, droppedBlobCount: 1 });
    const remaining = await outbox.listMutations();
    expect(remaining.map((m) => m.mutationId)).toEqual(["mut_valid_v3"]);
    expect(await outbox.getPendingBlob(asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5P11"))).not.toBeNull();

    // Inactive namespace without stamped protocolVersion triggers forceVersionMismatch=true and drops remaining work.
    await outbox.putPendingBlob(makeBlob("att_01ARZ3NDEKTSV4RRFFQ69G5P12", "pending_upload"));
    const inactiveDrop = await discardIncompatibleWorkInNamespaceAfterConfirmation({
      source: {
        namespace: "ns_discard",
        protocolVersion: null,
        outboxStore: outbox,
      },
      active: false,
    });
    expect(inactiveDrop).toEqual({ droppedMutationCount: 1, droppedBlobCount: 1 });
    expect(await outbox.listMutations()).toEqual([]);
  });

  test("C-P1-28: fails closed on storage version downgrade (future replica) even when outbox is empty", async () => {
    const futureVersion = LOCAL_SYNC_STORAGE_VERSION + 1;
    const outbox = new MemoryOutboxStore("ns_future_downgrade");
    const replica = new MemoryReplicaStore("ns_future_downgrade");
    await replica.putMeta(makeMeta({ protocolVersion: futureVersion }));

    const report = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_future_downgrade",
        protocolVersion: futureVersion,
        outboxStore: outbox,
        replicaStore: replica,
      },
    });
    expect(report.blocked).toBe(true);
    expect(report.primaryReason).toBe("protocol_version_mismatch");
    expect(report.needsDisposableReplicaReset).toBe(false);
    expect(report.recoveryActions).toEqual(["sync_with_legacy_client", "export_escape_bundle"]);
    expect(report.namespaces[0]?.blockedReasons).toEqual(["protocol_version_mismatch"]);

    // Also blocks when source claims current version but replica meta itself is stamped newer.
    const metaOnlyReport = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_future_downgrade",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        outboxStore: outbox,
        replicaStore: replica,
      },
    });
    expect(metaOnlyReport.blocked).toBe(true);
    expect(metaOnlyReport.primaryReason).toBe("protocol_version_mismatch");
    expect(metaOnlyReport.needsDisposableReplicaReset).toBe(false);
    expect(metaOnlyReport.recoveryActions).toEqual(["sync_with_legacy_client", "export_escape_bundle"]);

    // Downgrade must also refuse destructive discard so future-version outbox/dead-letters/blobs stay intact.
    await outbox.enqueue(
      makeOutboxMutation("mut_future_keep", {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_ID,
        patch: { title: "Future mutation" },
      }),
    );
    await outbox.putDeadLetter({
      mutationId: "dl_future_keep",
      clientId: "cli_v5",
      clientSeq: 2,
      partitionKey: `doc:${DOC_ID}`,
      dependsOn: [],
      op: { op: "object.patch", entityType: "document", entityId: DOC_ID, patch: { title: "Future DL" } },
      errorCode: "CONFLICT",
      errorMessage: "future",
      failedAt: "2026-12-12T00:00:00.000Z",
      retryable: true,
    });
    await outbox.putPendingBlob(makeBlob("att_01ARZ3NDEKTSV4RRFFQ69G5F01", "pending_upload"));

    let discardErr: unknown = null;
    try {
      await discardIncompatibleWorkInNamespaceAfterConfirmation({
        source: {
          namespace: "ns_future_downgrade",
          protocolVersion: futureVersion,
          outboxStore: outbox,
          replicaStore: replica,
        },
        active: true,
      });
    } catch (err) {
      discardErr = err;
    }
    expect(discardErr).toBeInstanceOf(Error);
    expect(await outbox.listMutations()).toHaveLength(1);
    expect(await outbox.listDeadLetters()).toHaveLength(1);
    expect(await outbox.listPendingBlobSummaries()).toHaveLength(1);
  });

  test("C-P2-27: counts incompatible dead letters during version mismatch preflight and discard", async () => {
    const legacyVersion = LOCAL_SYNC_STORAGE_VERSION - 1;
    const outbox = new MemoryOutboxStore("ns_dlq_mismatch");
    const replica = new MemoryReplicaStore("ns_dlq_mismatch");
    await replica.putMeta(makeMeta({ protocolVersion: legacyVersion }));
    await outbox.putDeadLetter({
      mutationId: "dl_legacy_1",
      clientId: "cli_legacy",
      clientSeq: 1,
      partitionKey: `doc:${DOC_ID}`,
      dependsOn: [],
      op: { kind: "legacy.document.update", documentId: DOC_ID } as never,
      errorCode: "CONFLICT",
      errorMessage: "Legacy dead letter",
      failedAt: "2026-12-12T00:00:00.000Z",
      retryable: true,
    });

    const report = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_dlq_mismatch",
        protocolVersion: legacyVersion,
        outboxStore: outbox,
        replicaStore: replica,
      },
    });
    expect(report.blocked).toBe(true);
    expect(report.totalIncompatibleMutations).toBe(1);
    expect(report.needsDisposableReplicaReset).toBe(false);
    expect(report.namespaces[0]?.blockedReasons).toEqual([
      "legacy_outbox_mutations",
      "protocol_version_mismatch",
    ]);

    const dropped = await discardIncompatibleWorkInNamespaceAfterConfirmation({
      source: {
        namespace: "ns_dlq_mismatch",
        protocolVersion: legacyVersion,
        outboxStore: outbox,
        replicaStore: replica,
      },
      active: true,
    });
    expect(dropped.droppedMutationCount).toBe(1);
    expect(await outbox.listDeadLetters()).toEqual([]);

    // Current-version valid dead letters do not falsely trigger mismatch block.
    const currentOutbox = new MemoryOutboxStore("ns_dlq_current");
    const currentReplica = new MemoryReplicaStore("ns_dlq_current");
    await currentReplica.putMeta(makeMeta({ protocolVersion: LOCAL_SYNC_STORAGE_VERSION }));
    await currentOutbox.putDeadLetter({
      mutationId: "dl_valid_v4",
      clientId: "cli_v4",
      clientSeq: 1,
      partitionKey: `doc:${DOC_ID}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_ID,
        patch: { title: "Valid V4" },
      },
      errorCode: "VALIDATION_ERROR",
      errorMessage: "Bad field",
      failedAt: "2026-12-12T00:00:00.000Z",
      retryable: false,
    });
    const currentReport = await scanPersistedNamespacesForProtocolMismatch({
      activeNamespace: {
        namespace: "ns_dlq_current",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        outboxStore: currentOutbox,
        replicaStore: currentReplica,
      },
    });
    expect(currentReport.blocked).toBe(false);
    expect(currentReport.totalIncompatibleMutations).toBe(0);

    // On current protocolVersion (forceVersionMismatch=false), discard deletes ONLY incompatible dead letters.
    await currentOutbox.putDeadLetter({
      mutationId: "dl_bad_in_current_v4",
      clientId: "cli_v4",
      clientSeq: 2,
      partitionKey: `doc:${DOC_ID}`,
      dependsOn: [],
      op: { kind: "legacy.bad.op", documentId: DOC_ID } as never,
      errorCode: "VALIDATION_ERROR",
      errorMessage: "Legacy op",
      failedAt: "2026-12-12T00:00:00.000Z",
      retryable: false,
    });
    const currentDrop = await discardIncompatibleWorkInNamespaceAfterConfirmation({
      source: {
        namespace: "ns_dlq_current",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        outboxStore: currentOutbox,
        replicaStore: currentReplica,
      },
      active: true,
    });
    expect(currentDrop.droppedMutationCount).toBe(1);
    expect((await currentOutbox.listDeadLetters()).map((d) => d.mutationId)).toEqual(["dl_valid_v4"]);
  });
});
