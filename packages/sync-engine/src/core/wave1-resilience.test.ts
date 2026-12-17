import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_SCHEMA_VERSION,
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
import { getSyncOpEntityId } from "./engine-helpers.ts";
import { isQuotaExceededError } from "./quota.ts";
import { settlePushResult } from "./rebase.ts";

const FIXED_ISO = "2026-12-10T10:00:00.000Z";
const WS_ID = asWorkspaceId("ws_resilience");
const SPC_ID = asSpaceId("spc_resilience");

function makePullResponse(overrides: Partial<SyncPullResponse> = {}): SyncPullResponse {
  return {
    protocolVersion: SYNC_SCHEMA_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1,
    serverInstanceId: "srv_1",
    syncEpoch: "epoch_1",
    serverCurrentSeq: 1,
    scopeHash: "scope_resilience",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 1,
    ...overrides,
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
        protocolVersion: SYNC_SCHEMA_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        syncEpoch: "epoch_1",
        serverCurrentSeq: 1,
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied" as const,
          canonicalEntityId: getSyncOpEntityId(m.op),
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
        entity: {
          id: docId,
          workspaceId: WS_ID,
          spaceId: SPC_ID,
          kind: "article",
          title: "Server Authoritative Title",
          version: 3,
          updatedAt: "2026-12-09T10:00:00.000Z",
        },
      },
      nowIso: FIXED_ISO,
    });
    const restored = await replica.getEntity<{ title: string; version: number }>("document", docId);
    expect(restored?.data.title).toBe("Server Authoritative Title");
    expect(restored?.data.version).toBe(3);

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
    const inactiveReplica = new MemoryReplicaStore("se_protocol_recheck_v2");
    const inactiveOutbox = new MemoryOutboxStore("se_protocol_recheck_v2");
    let pullCalls = 0;

    await inactiveOutbox.enqueue({
      mutationId: "mut_v2",
      clientId: "cli_p2",
      clientSeq: 1,
      partitionKey: "task:tsk_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_1"),
        patch: { title: "v2" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    });

    let v2Blocked = true;
    const engine = new SyncEngine({
      namespace: "se_protocol_recheck",
      namespaceProtocolVersion: 3,
      clientId: "cli_p2",
      replicaStore: replica,
      outboxStore: outbox,
      persistedNamespaces: () =>
        v2Blocked
          ? [
              {
                namespace: "se_protocol_recheck_v2",
                protocolVersion: 2,
                outboxStore: inactiveOutbox,
                replicaStore: inactiveReplica,
              },
            ]
          : [],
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

    await inactiveOutbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation("mut_v2");
    });
    v2Blocked = false;

    const report = await engine.recheckProtocolCompatibility();
    expect(report.blocked).toBe(false);
    expect(engine.getState().protocolMismatchBlocked).toBe(false);
    expect(pullCalls).toBeGreaterThanOrEqual(1);
    await engine.stop();
  });
});
