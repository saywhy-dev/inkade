import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPullResponse,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type OutboxMutationRecord,
  type SyncTransport,
} from "../index.ts";
import { getSyncOpContainerEntityId } from "./engine-helpers.ts";
import { isQuotaExceededError } from "./quota.ts";
import { settlePushResult } from "./rebase.ts";

const FIXED_ISO = "2026-12-10T10:00:00.000Z";
const WS_ID = asWorkspaceId("ws_resilience");
const SPC_ID = asSpaceId("spc_resilience");

function makePullResponse(overrides: Partial<SyncPullResponse> = {}): SyncPullResponse {
  const base = {
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1,
    serverInstanceId: "srv_1",
    syncEpoch: "epoch_1",
    serverCurrentSeq: 1,
    bootstrapStartSeq: null,
    scopeHash: "scope_resilience",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 1,
  };
  if (overrides.rebootstrapRequired) {
    return {
      ...base,
      ...overrides,
      rebootstrapRequired: true,
      rebootstrapReason: overrides.rebootstrapReason ?? "epoch_mismatch",
    };
  }
  return {
    ...base,
    ...overrides,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

function makeTransport(overrides: Partial<SyncTransport> = {}): SyncTransport {
  return {
    whoami: () =>
      Promise.resolve({
        workspaceId: WS_ID,
        actorKey: "owner",
        serverInstanceId: "srv_1",
      }),
    pull: () => Promise.resolve(makePullResponse()),
    push: (req) =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        syncEpoch: "epoch_1",
        serverCurrentSeq: 1,
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied" as const,
          canonicalEntityId: getSyncOpContainerEntityId(m.op),
          newVersion: 1,
          syncSeq: 1,
        })),
      }),
    checksums: (req) =>
      Promise.resolve({
        syncEpoch: req.syncEpoch,
        serverCurrentSeq: req.clientSyncSeq,
        stale: false,
        buckets: [],
      }),
    uploadBlobChunk: (sha256, chunkIndex, totalChunks, bytes) =>
      Promise.resolve({
        sha256,
        chunkIndex,
        totalChunks,
        receivedChunks: chunkIndex + 1,
        complete: chunkIndex + 1 === totalChunks,
        byteSize: bytes.byteLength,
      }),
    getOversizeEntity: () => Promise.reject(new Error("Unexpected getOversizeEntity call")),
    uploadAttachment: () => Promise.reject(new Error("unused")),
    ...overrides,
  };
}

describe("Wave 1 Sync-Engine resilience", () => {
  test("M-P1-11: isQuotaExceededError recognizes SQLITE_FULL, code 13, ENOSPC, and nested disk-full errors", () => {
    expect(isQuotaExceededError(Object.assign(new Error("write failed"), { code: "SQLITE_FULL" }))).toBe(true);
    expect(isQuotaExceededError(Object.assign(new Error("sqlite"), { code: 13 }))).toBe(true);
    expect(isQuotaExceededError(Object.assign(new Error("sqlite"), { errno: 13 }))).toBe(true);
    expect(isQuotaExceededError(Object.assign(new Error("disk"), { code: "ENOSPC" }))).toBe(true);
    expect(isQuotaExceededError(new Error("database or disk is full (code 13)"))).toBe(true);
    expect(
      isQuotaExceededError({ cause: new Error("no space left on device") }),
    ).toBe(true);
    expect(isQuotaExceededError(new Error("ordinary network timeout"))).toBe(false);
  });

  test("M-P1-07: settlePushResult rolls back rejected optimistic entities, prunes failed creates, resets checksum on partial failure, and rebases project LWW patches", async () => {
    const replica = new MemoryReplicaStore("se_rejected_rollback");
    const outbox = new MemoryOutboxStore("se_rejected_rollback");
    await replica.putMeta({
      key: "primary",
      syncEpoch: "epoch_1",
      lastSeq: 5,
      scopeHash: "scope_1",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: 1_700_000_000_000,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });

    const docId = asDocumentId("doc_rejected_server_truth");
    await replica.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 0,
        version: 2,
        updatedAt: "2026-12-10T12:00:00.000Z",
        data: { id: docId, workspaceId: WS_ID, spaceId: SPC_ID, kind: "article", title: "Speculative Bad Title", version: 2 },
      },
    ]);

    const rejectedMetaMut: OutboxMutationRecord = {
      mutationId: "mut_doc_rej",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        expectedVersion: 2,
        patch: { title: "Speculative Bad Title" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(rejectedMetaMut);
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: rejectedMetaMut,
      result: {
        mutationId: rejectedMetaMut.mutationId,
        status: "rejected",
        errorCode: "FORBIDDEN",
        errorMessage: "Read-only space",
        entityType: "document",
        entityId: docId,
      },
      nowIso: FIXED_ISO,
    });
    expect((await outbox.listDeadLetters()).some((d) => d.mutationId === rejectedMetaMut.mutationId)).toBe(true);
    expect((await replica.getMeta())?.lastChecksumAt).toBeNull();

    const nodeId = asOutlineNodeId("nod_failed_daily");
    await replica.applyEntriesMonotonic([
      {
        key: `outline_node:${nodeId}`,
        entityType: "outline_node",
        entityId: nodeId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: nodeId, documentId: docId, contentMarkdown: "orphan" },
      },
    ]);
    const dailyFailMut: OutboxMutationRecord = {
      mutationId: "mut_daily_rej",
      clientId: "cli_1",
      clientSeq: 2,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: {
        op: "daily.append",
        entityId: docId,
        date: "2026-12-10",
        nodeId,
        input: { contentMarkdown: "orphan" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(dailyFailMut);
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: dailyFailMut,
      result: { mutationId: dailyFailMut.mutationId, status: "rejected", errorCode: "FORBIDDEN", errorMessage: "Denied" },
      nowIso: FIXED_ISO,
    });
    expect(await replica.getEntity("outline_node", nodeId)).toBeNull();

    const projId = asProjectId("prj_rebase");
    const projPatchMut: OutboxMutationRecord = {
      mutationId: "mut_proj_stale",
      clientId: "cli_1",
      clientSeq: 3,
      partitionKey: `proj:${projId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "project",
        entityId: projId,
        expectedVersion: 1,
        patch: { name: "Updated Name" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(projPatchMut);
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: projPatchMut,
      result: {
        mutationId: projPatchMut.mutationId,
        status: "rejected",
        errorCode: "VERSION_CONFLICT",
        errorMessage: "stale",
      },
      nowIso: FIXED_ISO,
    });
    const pendingRebased = (await outbox.listMutations()).find((m) => m.mutationId === "mut_proj_stale");
    expect(pendingRebased?.status).toBe("pending");
    expect(pendingRebased?.op.op === "object.patch" ? pendingRebased.op.expectedVersion : "bad").toBeUndefined();

    const existingDocId = asDocumentId("doc_drift_repair");
    const patchFailMut: OutboxMutationRecord = {
      mutationId: "mut_patch_drift",
      clientId: "cli_1",
      clientSeq: 4,
      partitionKey: `doc:${existingDocId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: existingDocId,
        expectedVersion: 4,
        patch: { title: "Bad" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(patchFailMut);
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: patchFailMut,
      result: {
        mutationId: patchFailMut.mutationId,
        status: "rejected",
        errorCode: "VERSION_CONFLICT",
        errorMessage: "stale",
      },
      nowIso: FIXED_ISO,
    });
    expect((await replica.getMeta())?.lastChecksumAt).toBeNull();
  });

  test("M-P1-10: blocked_by_dependency conflict dependents are counted, listable, retryable, and discardable", async () => {
    const replica = new MemoryReplicaStore("se_blocked_deps");
    const outbox = new MemoryOutboxStore("se_blocked_deps");
    const docId = asDocumentId("doc_conflict_dep");
    const nodeId = asOutlineNodeId("nod_dep");
    const engine = new SyncEngine({
      namespace: "se_blocked_deps",
      clientId: "cli_blocked",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      transport: makeTransport(),
      initialOnline: false,
    });

    await outbox.enqueue({
      mutationId: "mut_conflict_root",
      clientId: "cli_blocked",
      clientSeq: 1,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: docId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        contentMarkdown: "local draft",
        referencedAttachmentIds: [],
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      conflictDetail: {
        entityId: docId,
        serverVersion: 2,
        serverContentMarkdown: "server draft",
        localContentMarkdown: "local draft",
        baseVersion: 1,
        reason: "VERSION_CONFLICT",
        detectedAt: FIXED_ISO,
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    await outbox.enqueue({
      mutationId: "mut_dep_child",
      clientId: "cli_blocked",
      clientSeq: 2,
      partitionKey: `doc:${docId}`,
      dependsOn: ["mut_conflict_root"],
      op: {
        op: "daily.append",
        entityId: docId,
        date: "2026-12-10",
        nodeId,
        input: { contentMarkdown: "Followup blocked node" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await replica.applyEntriesMonotonic([
      {
        key: `outline_node:${nodeId}`,
        entityType: "outline_node",
        entityId: nodeId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: nodeId, documentId: docId, contentMarkdown: "Followup blocked node" },
      },
    ]);

    await engine.resolveConflictAcceptServer("mut_conflict_root");
    expect(engine.getState().blockedCount).toBe(1);
    const blocked = await engine.listBlockedMutations();
    expect(blocked.map((m) => m.mutationId)).toEqual(["mut_dep_child"]);
    expect(blocked[0]?.lastErrorCode).toBe("CONFLICT_DISCARDED_DEPENDENCY");

    await engine.discardBlockedMutation("mut_dep_child");
    expect(engine.getState().blockedCount).toBe(0);
    expect(await engine.listBlockedMutations()).toEqual([]);
    expect(await replica.getEntity("outline_node", nodeId)).toBeNull();

    await outbox.enqueue({
      mutationId: "mut_blocked_retry",
      clientId: "cli_blocked",
      clientSeq: 3,
      partitionKey: `doc:${docId}`,
      dependsOn: ["mut_conflict_root"],
      op: {
        op: "daily.append",
        entityId: docId,
        date: "2026-12-10",
        nodeId,
        input: { contentMarkdown: "Retryable note" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
      lastErrorMessage: "Paused",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      conflictDetail: null,
    });
    await engine.retryBlockedMutation("mut_blocked_retry");
    expect(engine.getState().blockedCount).toBe(0);
    expect(engine.getState().pendingCount).toBe(1);
    const retried = (await outbox.listMutations()).find((m) => m.mutationId === "mut_blocked_retry");
    expect(retried?.status).toBe("pending");
    expect(retried?.dependsOn).toEqual([]);
  });

  test("MA2-12: recheckProtocolCompatibility automatically triggers syncNow when protocol unblock clears", async () => {
    const replica = new MemoryReplicaStore("se_protocol_recheck");
    const outbox = new MemoryOutboxStore("se_protocol_recheck");
    let pullCalls = 0;

    await outbox.enqueue({
      mutationId: "mut_v2_active_legacy",
      clientId: "cli_p2",
      clientSeq: 1,
      partitionKey: "task:tsk_1",
      dependsOn: [],
      op: {
        kind: "task.update",
        entityId: asTaskId("tsk_1"),
        patch: { title: "v2" },
      } as never,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const engine = new SyncEngine({
      namespace: "se_protocol_recheck",
      namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      clientId: "cli_p2",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      transport: makeTransport({
        pull: () => {
          pullCalls += 1;
          return Promise.resolve(makePullResponse());
        },
      }),
      initialOnline: true,
    });

    await engine.start();
    expect(engine.getState().protocolMismatchBlocked).toBe(true);
    expect(pullCalls).toBe(0);

    await outbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation("mut_v2_active_legacy");
    });

    const report = await engine.recheckProtocolCompatibility();
    expect(report.blocked).toBe(false);
    expect(engine.getState().protocolMismatchBlocked).toBe(false);
    expect(pullCalls).toBeGreaterThanOrEqual(1);
    await engine.stop();
  });

  test("discardBlockedMutation cascades M1->M2->M3 cleanup, strips retained shared dependencies, and discardDeadLetter repairs cascade checksums", async () => {
    const replica = new MemoryReplicaStore("se_blocked_chain");
    const outbox = new MemoryOutboxStore("se_blocked_chain");
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD1");
    const nodeM2 = asOutlineNodeId("nd_01ARZ3NDEKTSV4RRFFQ69G5FD2");
    const nodeM3 = asOutlineNodeId("nd_01ARZ3NDEKTSV4RRFFQ69G5FD3");
    const existingDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD4");

    const engine = new SyncEngine({
      namespace: "se_blocked_chain",
      clientId: "cli_chain",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      transport: makeTransport(),
      initialOnline: false,
    });

    await replica.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "epoch_1",
      lastSeq: 5,
      scopeHash: "scope_resilience",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: 1_700_000_000_000,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });

    await replica.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: docId, kind: "article", title: "Optimistic", spaceId: SPC_ID },
      },
      {
        key: `document:${existingDocId}`,
        entityType: "document",
        entityId: existingDocId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: existingDocId,
        syncSeq: 5,
        version: 2,
        updatedAt: FIXED_ISO,
        data: { id: existingDocId, kind: "article", title: "Server synced", spaceId: SPC_ID },
      },
      {
        key: `outline_node:${nodeM2}`,
        entityType: "outline_node",
        entityId: nodeM2,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: nodeM2, documentId: docId, contentMarkdown: "M2 node" },
      },
      {
        key: `outline_node:${nodeM3}`,
        entityType: "outline_node",
        entityId: nodeM3,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: nodeM3, documentId: docId, contentMarkdown: "M3 node" },
      },
    ]);

    // Case 1: M1 -> M2 -> M3 all blocked (CONFLICT_DISCARDED_DEPENDENCY); discarding M1 drops M1, M2, M3 & prunes M2/M3 entities
    await outbox.enqueue({
      mutationId: "mut_chain_m1",
      clientId: "cli_chain",
      clientSeq: 1,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { kind: "article", title: "Optimistic", spaceId: SPC_ID, contentMarkdown: "" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
      lastErrorMessage: "Paused root",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      conflictDetail: null,
    });
    await outbox.enqueue({
      mutationId: "mut_chain_m2",
      clientId: "cli_chain",
      clientSeq: 2,
      partitionKey: `doc:${docId}`,
      dependsOn: ["mut_chain_m1"],
      op: {
        op: "daily.append",
        entityId: docId,
        date: "2026-12-10",
        nodeId: nodeM2,
        input: { contentMarkdown: "M2" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
      lastErrorMessage: "Paused child",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      conflictDetail: null,
    });
    await outbox.enqueue({
      mutationId: "mut_chain_m3",
      clientId: "cli_chain",
      clientSeq: 3,
      partitionKey: `doc:${docId}`,
      dependsOn: ["mut_chain_m2"],
      op: {
        op: "daily.append",
        entityId: docId,
        date: "2026-12-10",
        nodeId: nodeM3,
        input: { contentMarkdown: "M3" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
      lastErrorMessage: "Paused grandchild",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      conflictDetail: null,
    });

    const chainPreview = await engine.previewDiscardBlockedMutation("mut_chain_m1");
    await engine.discardBlockedMutation("mut_chain_m1", {
      dependentAction: "drop",
      expectedAffectedIds: chainPreview.affectedMutationIds,
    });
    expect(await engine.listBlockedMutations()).toEqual([]);
    expect(await replica.getEntity("document", docId)).toBeNull();
    expect(await replica.getEntity("outline_node", nodeM2)).toBeNull();
    expect(await replica.getEntity("outline_node", nodeM3)).toBeNull();

    // Case 2: Shared blocker M2 (dependsOn [M1_shared, DL_ext]), with M3 and M4 both depending on M2.
    // Discarding M1_shared must delete M1_shared ONLY, keep M2/M3/M4 intact, and strip M1_shared from M2.dependsOn.
    await outbox.runAtomicOutboxTx(async (tx) => {
      await tx.putDeadLetter({
        mutationId: "dl_ext_blocker",
        clientId: "cli_chain",
        clientSeq: 4,
        partitionKey: `doc:${existingDocId}`,
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: existingDocId,
          patch: { title: "Server synced" },
        },
        errorCode: "FORBIDDEN",
        errorMessage: "No permission",
        failedAt: FIXED_ISO,
        retryable: false,
        groupId: null,
        derivedFromMutationId: null,
      });
    });
    await outbox.enqueue({
      mutationId: "mut_shared_m1",
      clientId: "cli_chain",
      clientSeq: 5,
      partitionKey: `doc:${existingDocId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: existingDocId,
        patch: { title: "Branch M1" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outbox.enqueue({
      mutationId: "mut_shared_m2",
      clientId: "cli_chain",
      clientSeq: 6,
      partitionKey: `doc:${existingDocId}`,
      dependsOn: ["mut_shared_m1", "dl_ext_blocker"],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: existingDocId,
        patch: { title: "Shared M2" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outbox.enqueue({
      mutationId: "mut_shared_m3",
      clientId: "cli_chain",
      clientSeq: 7,
      partitionKey: `doc:${existingDocId}`,
      dependsOn: ["mut_shared_m2"],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: existingDocId,
        patch: { title: "Branch M3" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outbox.enqueue({
      mutationId: "mut_shared_m4",
      clientId: "cli_chain",
      clientSeq: 8,
      partitionKey: `doc:${existingDocId}`,
      dependsOn: ["mut_shared_m2"],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: existingDocId,
        patch: { title: "Branch M4" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const sharedPreview = await engine.previewDiscardBlockedMutation("mut_shared_m1");
    await engine.discardBlockedMutation("mut_shared_m1", {
      dependentAction: "keep_detached",
      expectedAffectedIds: sharedPreview.affectedMutationIds,
    });
    const survivingBlocked = await engine.listBlockedMutations();
    expect(survivingBlocked.map((m) => m.mutationId).sort()).toEqual([
      "mut_shared_m2",
      "mut_shared_m3",
      "mut_shared_m4",
    ]);
    const keptM2 = survivingBlocked.find((m) => m.mutationId === "mut_shared_m2");
    expect(keptM2?.dependsOn).toEqual(["dl_ext_blocker"]);

    // Case 3: discardDeadLetter where dead-letter target IS an optimistic create (pruned = true)
    // while cascaded dependent M2/M3/M4 touched an already-synced server entity (pruned = false):
    // lastChecksumAt MUST be reset to null for checksum repair.
    await outbox.runAtomicOutboxTx(async (tx) => {
      await tx.putDeadLetter({
        mutationId: "dl_opt_root",
        clientId: "cli_chain",
        clientSeq: 9,
        partitionKey: `doc:${docId}`,
        dependsOn: [],
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: { kind: "article", title: "Optimistic Dead", spaceId: SPC_ID, contentMarkdown: "" },
        },
        errorCode: "FORBIDDEN",
        errorMessage: "Denied",
        failedAt: FIXED_ISO,
        retryable: false,
        groupId: null,
        derivedFromMutationId: null,
      });
    });
    await replica.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: docId, kind: "article", title: "Optimistic Dead", spaceId: SPC_ID },
      },
    ]);
    await outbox.enqueue({
      mutationId: "mut_cascade_synced_patch",
      clientId: "cli_chain",
      clientSeq: 10,
      partitionKey: `doc:${existingDocId}`,
      dependsOn: ["dl_opt_root"],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: existingDocId,
        patch: { title: "Dirty synced entity" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const metaBeforeDl = await replica.getMeta();
    await replica.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: metaBeforeDl?.syncEpoch ?? "epoch_1",
      lastSeq: metaBeforeDl?.lastSeq ?? 5,
      scopeHash: metaBeforeDl?.scopeHash ?? "scope_resilience",
      bootstrapComplete: metaBeforeDl?.bootstrapComplete ?? true,
      bootstrapPhase: metaBeforeDl?.bootstrapPhase ?? "full",
      bootstrapStartSeq: metaBeforeDl?.bootstrapStartSeq ?? 0,
      bootstrapCursor: metaBeforeDl?.bootstrapCursor ?? null,
      lastChecksumAt: 1_700_000_000_000,
      lastPullAt: metaBeforeDl?.lastPullAt ?? 1_700_000_000_000,
      lastPushAt: metaBeforeDl?.lastPushAt ?? null,
      serverInstanceId: metaBeforeDl?.serverInstanceId ?? "srv_1",
    });
    expect((await replica.getMeta())?.lastChecksumAt).toBe(1_700_000_000_000);
    const dlOptPreview = await engine.previewDiscardDeadLetter("dl_opt_root");
    await engine.discardDeadLetter("dl_opt_root", {
      dependentAction: "drop",
      expectedAffectedIds: dlOptPreview.affectedMutationIds,
    });
    expect(await replica.getEntity("document", docId)).toBeNull();
    expect((await replica.getMeta())?.lastChecksumAt).toBeNull();
  });

  test("daily.append offline placeholder doc is evicted on settle, pull, reject, and dead-letter discard", async () => {
    const replica = new MemoryReplicaStore("se_daily_placeholder");
    const outbox = new MemoryOutboxStore("se_daily_placeholder");
    const searchDeleted: string[] = [];
    const searchUpserted: string[] = [];
    const fakeSearchIndex = {
      upsertDocuments: (docs: ReadonlyArray<{ readonly id: string }>) => {
        for (const d of docs) searchUpserted.push(d.id);
        return Promise.resolve();
      },
      removeDocuments: (ids: readonly string[]) => {
        for (const id of ids) searchDeleted.push(id);
        return Promise.resolve();
      },
      clear: () => Promise.resolve(),
    };

    const dailyDate = "2026-12-15";
    const canonicalDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE1");
    const placeholderSettleId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE2");
    const placeholderPullId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE3");
    const placeholderRejectId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE4");
    const placeholderDiscardId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE5");
    const node1 = asOutlineNodeId("nd_01ARZ3NDEKTSV4RRFFQ69G5FE6");
    const node2 = asOutlineNodeId("nd_01ARZ3NDEKTSV4RRFFQ69G5FE7");
    const nodePull = asOutlineNodeId("nd_01ARZ3NDEKTSV4RRFFQ69G5FE8");
    const nodeRej = asOutlineNodeId("nd_01ARZ3NDEKTSV4RRFFQ69G5FE9");
    const nodeDisc = asOutlineNodeId("nd_01ARZ3NDEKTSV4RRFFQ69G5FEA");

    // 1. Settle path: two offline nodes on placeholderSettleId; node1 settles -> canonicalDocId replaces placeholder and node2 is re-pointed
    await replica.applyEntriesMonotonic([
      {
        key: `document:${placeholderSettleId}`,
        entityType: "document",
        entityId: placeholderSettleId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderSettleId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: placeholderSettleId, spaceId: SPC_ID, kind: "outline", dailyDate, title: dailyDate },
      },
      {
        key: `outline_node:${node1}`,
        entityType: "outline_node",
        entityId: node1,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderSettleId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: node1, documentId: placeholderSettleId, contentMarkdown: "First offline note" },
      },
      {
        key: `outline_node:${node2}`,
        entityType: "outline_node",
        entityId: node2,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderSettleId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: node2, documentId: placeholderSettleId, contentMarkdown: "Second offline note" },
      },
    ]);

    await replica.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "epoch_1",
      lastSeq: 10,
      scopeHash: "scope_resilience",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: Date.now(),
      lastPullAt: Date.now(),
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });

    let pullPayload: unknown[] = [];
    let pushMode: "apply" | "reject" = "apply";
    const engine = new SyncEngine({
      namespace: "se_daily_placeholder",
      clientId: "cli_daily",
      replicaStore: replica,
      outboxStore: outbox,
      searchIndex: fakeSearchIndex as never,
      leaderElector: new SingleTabLeaderElector(),
      transport: makeTransport({
        push: () => {
          if (pushMode === "reject") {
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              syncEpoch: "epoch_1",
              serverCurrentSeq: 18,
              results: [
                {
                  mutationId: "mut_daily_reject",
                  status: "rejected",
                  errorCode: "FORBIDDEN",
                  errorMessage: "No permission",
                },
              ],
            });
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 12,
            results: [
              {
                mutationId: "mut_daily_settle",
                status: "applied",
                syncSeq: 12,
                canonicalEntityId: canonicalDocId,
                entityType: "document",
                entity: {
                  id: canonicalDocId,
                  spaceId: SPC_ID,
                  kind: "outline",
                  dailyDate,
                  title: dailyDate,
                  version: 1,
                  updatedAt: FIXED_ISO,
                },
              },
            ],
          });
        },
        pull: () =>
          Promise.resolve(
            makePullResponse({
              entries: pullPayload as never,
              serverCurrentSeq: pullPayload.length > 0 ? 25 : 12,
              appliedSeq: pullPayload.length > 0 ? 25 : 12,
            }),
          ),
      }),
      initialOnline: false,
    });

    await engine.start();
    await outbox.enqueue({
      mutationId: "mut_daily_settle",
      clientId: "cli_daily",
      clientSeq: 1,
      partitionKey: `daily:${dailyDate}`,
      dependsOn: [],
      op: { op: "daily.append", entityId: `daily:${dailyDate}`, date: dailyDate, nodeId: node1, input: { contentMarkdown: "First offline note" } },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    engine.setOnline(true);
    await engine.syncNow();
    expect(await replica.getEntity("document", placeholderSettleId)).toBeNull();
    expect(await replica.getEntity("document", canonicalDocId)).not.toBeNull();
    const repointedNode2 = await replica.getEntity<{ documentId?: string }>("outline_node", node2);
    expect(repointedNode2?.scopeRootId).toBe(canonicalDocId);
    expect(repointedNode2?.data.documentId).toBe(canonicalDocId);
    expect(searchDeleted).toContain(placeholderSettleId);

    // 2. Pull path: pulling canonical daily doc evicts offline placeholder for that date and re-points its node
    const pullDate = "2026-12-16";
    const canonicalPullId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FEB");
    await replica.applyEntriesMonotonic([
      {
        key: `document:${placeholderPullId}`,
        entityType: "document",
        entityId: placeholderPullId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderPullId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: placeholderPullId, spaceId: SPC_ID, kind: "outline", dailyDate: pullDate, title: pullDate },
      },
      {
        key: `outline_node:${nodePull}`,
        entityType: "outline_node",
        entityId: nodePull,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderPullId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: nodePull, documentId: placeholderPullId, contentMarkdown: "Pending pull note" },
      },
    ]);
    pullPayload = [
      {
        op: "put",
        entityType: "document",
        entityId: canonicalPullId,
        spaceId: SPC_ID,
        syncSeq: 25,
        data: { id: canonicalPullId, spaceId: SPC_ID, kind: "outline", dailyDate: pullDate, title: pullDate, version: 1, updatedAt: FIXED_ISO },
      },
    ];
    await engine.syncNow();
    expect(await replica.getEntity("document", placeholderPullId)).toBeNull();
    expect((await replica.getEntity<{ documentId?: string }>("outline_node", nodePull))?.data.documentId).toBe(canonicalPullId);
    expect(searchDeleted).toContain(placeholderPullId);
    pullPayload = [];

    // 3. Reject path: rejected sole daily.append removes node AND orphaned placeholder doc
    const rejDate = "2026-12-17";
    await replica.applyEntriesMonotonic([
      {
        key: `document:${placeholderRejectId}`,
        entityType: "document",
        entityId: placeholderRejectId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderRejectId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: placeholderRejectId, spaceId: SPC_ID, kind: "outline", dailyDate: rejDate, title: rejDate },
      },
      {
        key: `outline_node:${nodeRej}`,
        entityType: "outline_node",
        entityId: nodeRej,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderRejectId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: nodeRej, documentId: placeholderRejectId, contentMarkdown: "Rejected note" },
      },
    ]);
    pushMode = "reject";
    await outbox.enqueue({
      mutationId: "mut_daily_reject",
      clientId: "cli_daily",
      clientSeq: 2,
      partitionKey: `daily:${rejDate}`,
      dependsOn: [],
      op: { op: "daily.append", entityId: `daily:${rejDate}`, date: rejDate, nodeId: nodeRej, input: { contentMarkdown: "Rejected note" } },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await engine.syncNow();
    expect(await replica.getEntity("outline_node", nodeRej)).toBeNull();
    expect(await replica.getEntity("document", placeholderRejectId)).toBeNull();
    expect(searchDeleted).toContain(placeholderRejectId);

    // 4. Discard dead-letter path: discarding dead-lettered daily.append prunes node AND orphaned placeholder doc
    const discDate = "2026-12-18";
    await replica.applyEntriesMonotonic([
      {
        key: `document:${placeholderDiscardId}`,
        entityType: "document",
        entityId: placeholderDiscardId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderDiscardId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: placeholderDiscardId, spaceId: SPC_ID, kind: "outline", dailyDate: discDate, title: discDate },
      },
      {
        key: `outline_node:${nodeDisc}`,
        entityType: "outline_node",
        entityId: nodeDisc,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: placeholderDiscardId,
        syncSeq: 0,
        version: null,
        updatedAt: FIXED_ISO,
        data: { id: nodeDisc, documentId: placeholderDiscardId, contentMarkdown: "Dead letter note" },
      },
    ]);
    await outbox.runAtomicOutboxTx(async (tx) => {
      await tx.putDeadLetter({
        mutationId: "dl_daily_discard",
        clientId: "cli_daily",
        clientSeq: 3,
        partitionKey: `daily:${discDate}`,
        dependsOn: [],
        op: { op: "daily.append", entityId: `daily:${discDate}`, date: discDate, nodeId: nodeDisc, input: { contentMarkdown: "Dead letter note" } },
        errorCode: "FORBIDDEN",
        errorMessage: "Denied",
        failedAt: FIXED_ISO,
        retryable: false,
        groupId: null,
        derivedFromMutationId: null,
      });
    });
    await engine.discardDeadLetter("dl_daily_discard");
    expect(await replica.getEntity("outline_node", nodeDisc)).toBeNull();
    expect(await replica.getEntity("document", placeholderDiscardId)).toBeNull();
    expect(searchDeleted).toContain(placeholderDiscardId);
    expect(searchUpserted).toContain(canonicalDocId);
    await engine.stop();
  });
});
