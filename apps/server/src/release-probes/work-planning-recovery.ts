import { randomUUID } from "node:crypto";
import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  SYNC_OP_NAMES,
  TASK_SCHEDULE_SLOTS,
  type SyncMutationOp,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import type { InkadeClient } from "@inkade/sdk";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  SyncEngineOperationError,
  type OutboxMutationRecord,
} from "@inkade/sync-engine";

function isEngineOpError(err: unknown, code: SyncEngineOperationError["code"]): boolean {
  return err instanceof SyncEngineOperationError && err.code === code;
}

async function listAllSpaceTasks(owner: InkadeClient, spaceId: string): Promise<TaskRecord[]> {
  const collected: TaskRecord[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await owner.tasks.listPage({
      spaceId: spaceId as TaskRecord["spaceId"],
      includeCompleted: true,
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    collected.push(...page.tasks);
    if (!page.hasMore || !page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return collected;
}

async function createProbeSpace(owner: InkadeClient) {
  const created = await owner.spaces.create({
    name: `WorkPlanning-${randomUUID().slice(0, 6)}`,
    slug: `wp-probe-${randomUUID().slice(0, 8)}`,
  });
  return created;
}

async function seedTasksInBatches(
  owner: InkadeClient,
  spaceId: Awaited<ReturnType<typeof createProbeSpace>>["id"],
  count: number,
): Promise<TaskRecord[]> {
  const created: TaskRecord[] = [];
  for (let start = 0; start < count; start += 10) {
    const end = Math.min(count, start + 10);
    const batch = await Promise.all(
      Array.from({ length: end - start }, (_, offset) =>
        owner.tasks.create({
          spaceId,
          title: `WP Task ${String(start + offset + 1).padStart(3, "0")}`,
        }),
      ),
    );
    created.push(...batch);
  }
  return created;
}

export async function verifyWorkPlanning120(owner: InkadeClient) {
  const space = await createProbeSpace(owner);
  const seeded = await seedTasksInBatches(owner, space.id, 120);
  const seededIds = new Set<TaskId>(seeded.map((t) => t.id));
  const outboxStore = new MemoryOutboxStore("ns_probe_wp_120");
  const replicaStore = new MemoryReplicaStore("ns_probe_wp_120");
  const engine = new SyncEngine({
    namespace: "ns_probe_wp_120",
    outboxStore,
    replicaStore,
    transport: createSdkSyncTransport(owner),
    initialOnline: true,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 60 * 60 * 1000,
  });
  await engine.start();
  await engine.syncNow();

  try {
    // 1. Bulk schedule all 120 tasks independently (spans push batch 100 + 20)
    const scheduleOps1: SyncMutationOp[] = seeded.map((task) => ({
      op: "object.patch" as const,
      entityType: "task" as const,
      entityId: task.id,
      expectedVersion: task.version,
      patch: { scheduledDate: "2026-12-21", scheduledSlot: "evening" as const },
    }));
    await engine.enqueueMutationGroupWithProjection({
      ops: scheduleOps1,
      atomicity: "independent",
    });
    await engine.syncNow();

    const allAfter1 = await listAllSpaceTasks(owner, space.id);
    const remoteById1 = new Map(allAfter1.map((t) => [t.id, t]));
    let bulk120AllSynced =
      allAfter1.length === 120 &&
      remoteById1.size === 120 &&
      (await outboxStore.listMutations()).length === 0 &&
      (await outboxStore.listDeadLetters()).length === 0;
    for (const id of seededIds) {
      const remote = remoteById1.get(id);
      const local = await replicaStore.getEntity<TaskRecord>("task", id);
      if (
        !remote ||
        !local ||
        remote.scheduledDate !== "2026-12-21" ||
        remote.scheduledSlot !== TASK_SCHEDULE_SLOTS.byKey.Evening ||
        remote.version !== 2 ||
        local.version !== 2
      ) {
        bulk120AllSynced = false;
        break;
      }
    }

    // 2. Follow-up single task edit from the second push batch uses bumped version=2
    const followUpTarget = seeded[119];
    if (!followUpTarget) throw new Error("Missing follow-up target task");
    const localBeforeFollowUp = await replicaStore.getEntity<TaskRecord>("task", followUpTarget.id);
    if (!localBeforeFollowUp || localBeforeFollowUp.version === null) {
      return {
        control: true,
        checks: { bulk120AllSynced: false, followUpEditSynced: false, singleFailureIsolated: false },
      };
    }
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "task",
      entityId: followUpTarget.id,
      expectedVersion: localBeforeFollowUp.version,
      patch: { title: "WP Follow-up Synced" },
    });
    await engine.syncNow();
    const readFollowUp = await owner.tasks.get(followUpTarget.id);
    const followUpEditSynced =
      localBeforeFollowUp?.version === 2 &&
      readFollowUp.title === "WP Follow-up Synced" &&
      readFollowUp.version === 3 &&
      (await outboxStore.listMutations({ status: "conflict" })).length === 0;

    // 3. Inject single task concurrent modification so 1 of 120 conflicts while 119 succeed
    const conflictTarget = seeded[0];
    if (!conflictTarget) throw new Error("Missing conflict target task");
    await owner.tasks.update(conflictTarget.id, { title: "Server Concurrent Title" });

    const scheduleOps2: SyncMutationOp[] = [];
    for (const task of seeded) {
      const local = await replicaStore.getEntity<TaskRecord>("task", task.id);
      const expectedVersion = local && local.version !== null ? local.version : task.version;
      scheduleOps2.push({
        op: "object.patch",
        entityType: "task",
        entityId: task.id,
        expectedVersion,
        patch: { scheduledDate: "2026-12-22", scheduledSlot: "morning" },
      });
    }
    await engine.enqueueMutationGroupWithProjection({
      ops: scheduleOps2,
      atomicity: "independent",
    });
    await engine.syncNow();

    const allAfter2 = await listAllSpaceTasks(owner, space.id);
    const remoteById2 = new Map(allAfter2.map((t) => [t.id, t]));
    const conflicts = await outboxStore.listMutations({ status: "conflict" });
    let singleFailureIsolated =
      conflicts.length === 1 &&
      conflicts[0]?.op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
      conflicts[0].op.entityId === conflictTarget.id;

    for (const task of seeded) {
      const remote = remoteById2.get(task.id);
      if (!remote) {
        singleFailureIsolated = false;
        break;
      }
      if (task.id === conflictTarget.id) {
        if (
          remote.title !== "Server Concurrent Title" ||
          remote.scheduledDate !== "2026-12-21" ||
          remote.scheduledSlot !== TASK_SCHEDULE_SLOTS.byKey.Evening
        ) {
          singleFailureIsolated = false;
          break;
        }
      } else if (remote.scheduledDate !== "2026-12-22" || remote.scheduledSlot !== TASK_SCHEDULE_SLOTS.byKey.Morning) {
        singleFailureIsolated = false;
        break;
      }
    }

    return {
      control: true,
      checks: {
        bulk120AllSynced,
        followUpEditSynced,
        singleFailureIsolated,
      },
    };
  } finally {
    await engine.stop();
  }
}

export async function verifyRecoveryR1(owner: InkadeClient) {
  const outboxStore = new MemoryOutboxStore("ns_probe_r1");
  const replicaStore = new MemoryReplicaStore("ns_probe_r1");
  const engine = new SyncEngine({
    namespace: "ns_probe_r1",
    outboxStore,
    replicaStore,
    transport: createSdkSyncTransport(owner),
    initialOnline: true,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 60 * 60 * 1000,
  });
  await engine.start();
  await engine.syncNow();

  try {
    const nowIso = new Date().toISOString();
    const docOverA = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const docOverB = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    // 1. Oversized atomic group lands in dead letters as PAYLOAD_TOO_LARGE and cannot retry verbatim
    await outboxStore.enqueue({
      mutationId: "mut_r1_over",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: `doc:${docOverA}`,
      groupId: "grp_r1_over",
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: docOverA,
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "x".repeat(280 * 1024),
        referencedAttachmentIds: [],
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outboxStore.enqueue({
      mutationId: "mut_r1_over_sib",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: `doc:${docOverB}`,
      groupId: "grp_r1_over",
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: docOverB,
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "y".repeat(280 * 1024),
        referencedAttachmentIds: [],
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await engine.syncNow();
    const dlAfterOver = (await outboxStore.listDeadLetters()).find(
      (d) => d.mutationId === "mut_r1_over",
    );
    let oversizedRejectedRetry = false;
    if (dlAfterOver && dlAfterOver.errorCode === "PAYLOAD_TOO_LARGE" && dlAfterOver.retryable === false) {
      try {
        await engine.retryDeadLetter(dlAfterOver.mutationId);
      } catch (err) {
        oversizedRejectedRetry = isEngineOpError(err, "PAYLOAD_TOO_LARGE");
      }
    }
    const oversizedNoInfiniteRetry =
      oversizedRejectedRetry &&
      (await outboxStore.listDeadLetters()).some((d) => d.mutationId === "mut_r1_over");

    // 2. Preview exact closure, reject default cascade, reject detach on atomic group, enforce stale guard
    const mkDocOp = (id: string): SyncMutationOp => ({
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId(id),
      patch: { title: `R1 ${id}` },
    });
    await outboxStore.putDeadLetter({
      mutationId: "dl_r1_grp_root",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: "doc:doc_r1_grp_1",
      groupId: "grp_r1_atom",
      dependsOn: [],
      op: mkDocOp("doc_r1_grp_1"),
      errorCode: "VALIDATION_ERROR",
      errorMessage: "Failed group root",
      failedAt: nowIso,
      retryable: false,
    });
    const grpSib: OutboxMutationRecord = {
      mutationId: "m_r1_grp_sib",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: "doc:doc_r1_grp_2",
      groupId: "grp_r1_atom",
      dependsOn: [],
      op: mkDocOp("doc_r1_grp_2"),
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outboxStore.enqueue(grpSib);

    const grpPreview = await engine.previewDiscardDeadLetter("dl_r1_grp_root");
    const noConfirmErr = await engine
      .discardDeadLetter("dl_r1_grp_root")
      .then(() => null, (err: unknown) => err);
    const detachAtomicErr = await engine
      .discardDeadLetter("dl_r1_grp_root", {
        dependentAction: "keep_detached",
        expectedAffectedIds: grpPreview.affectedMutationIds,
      })
      .then(() => null, (err: unknown) => err);

    await outboxStore.enqueue({
      mutationId: "m_r1_grp_late",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: "doc:doc_r1_grp_3",
      groupId: null,
      dependsOn: ["m_r1_grp_sib"],
      op: mkDocOp("doc_r1_grp_3"),
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    const staleErr = await engine
      .discardDeadLetter("dl_r1_grp_root", {
        dependentAction: "drop",
        expectedAffectedIds: grpPreview.affectedMutationIds,
      })
      .then(() => null, (err: unknown) => err);
    const refreshedPreview = await engine.previewDiscardDeadLetter("dl_r1_grp_root");
    await engine.discardDeadLetter("dl_r1_grp_root", {
      dependentAction: "drop",
      expectedAffectedIds: refreshedPreview.affectedMutationIds,
    });

    // Non-atomic chain supports keep_detached without cascading
    await outboxStore.putDeadLetter({
      mutationId: "dl_r1_chain_root",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: "doc:doc_r1_ch_1",
      dependsOn: [],
      op: mkDocOp("doc_r1_ch_1"),
      errorCode: "VALIDATION_ERROR",
      errorMessage: "Chain root",
      failedAt: nowIso,
      retryable: false,
    });
    await outboxStore.enqueue({
      mutationId: "m_r1_chain_mid",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: "doc:doc_r1_ch_2",
      groupId: null,
      dependsOn: ["dl_r1_chain_root"],
      op: mkDocOp("doc_r1_ch_2"),
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outboxStore.enqueue({
      mutationId: "m_r1_chain_leaf",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: "doc:doc_r1_ch_3",
      groupId: null,
      dependsOn: ["m_r1_chain_mid"],
      op: mkDocOp("doc_r1_ch_3"),
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    const chainPreview = await engine.previewDiscardDeadLetter("dl_r1_chain_root");
    await engine.discardDeadLetter("dl_r1_chain_root", {
      dependentAction: "keep_detached",
      expectedAffectedIds: chainPreview.affectedMutationIds,
    });
    const afterDetachMutations = await outboxStore.listMutations();
    const previewExactClosureAndStaleGuard =
      grpPreview.isAtomicGroup &&
      grpPreview.totalCount === 2 &&
      isEngineOpError(noConfirmErr, "DISCARD_CONFIRMATION_REQUIRED") &&
      isEngineOpError(detachAtomicErr, "ATOMIC_GROUP_CANNOT_DETACH") &&
      isEngineOpError(staleErr, "DISCARD_PREVIEW_STALE") &&
      refreshedPreview.totalCount === 3 &&
      chainPreview.totalCount === 3 &&
      chainPreview.transitiveDependentCount === 2 &&
      afterDetachMutations.some((m) => m.mutationId === "m_r1_chain_mid" && m.status === "pending") &&
      afterDetachMutations.some((m) => m.mutationId === "m_r1_chain_leaf" && m.status === "pending");

    // 3. Redacted JSON export removes credentials
    await outboxStore.putDeadLetter({
      mutationId: "dl_r1_secret",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: "doc:doc_r1_secret",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_r1_secret"),
        patch: { title: "Bearer secret-r1-token apiKey=sk-test-secret" },
      },
      errorCode: "FORBIDDEN",
      errorMessage: "Authorization: Bearer secret-r1-msg",
      failedAt: nowIso,
      retryable: false,
    });
    const exported = await engine.exportDeadLetterPayload("dl_r1_secret");
    const serializedExport = JSON.stringify(exported);
    const exportRedactedPayload =
      exported.schemaVersion === 1 &&
      serializedExport.includes("[REDACTED]") &&
      !serializedExport.includes("secret-r1-token") &&
      !serializedExport.includes("sk-test-secret") &&
      !serializedExport.includes("secret-r1-msg");

    // 4. Blocked mutation listing, retry recovery, and preview-verified discard
    const liveTaskId = createClientDeterministicId(ID_PREFIXES.task);
    await outboxStore.enqueue({
      mutationId: "blk_r1_ready",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: `task:${liveTaskId}`,
      groupId: null,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: liveTaskId,
        payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "R1 Recovered Task" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outboxStore.enqueue({
      mutationId: "blk_r1_waiting",
      clientId: engine.getState().clientId,
      clientSeq: await outboxStore.nextClientSeq(),
      partitionKey: "doc:doc_r1_wait",
      groupId: null,
      dependsOn: ["dl_r1_secret"],
      op: mkDocOp("doc_r1_wait"),
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const details = await engine.listBlockedMutationDetails();
    const readyDetail = details.find((d) => d.mutation.mutationId === "blk_r1_ready");
    const waitingDetail = details.find((d) => d.mutation.mutationId === "blk_r1_waiting");
    await engine.retryBlockedMutation("blk_r1_ready");
    await engine.syncNow();
    const recoveredTask = await owner.tasks.get(liveTaskId);

    const blkPreview = await engine.previewDiscardBlockedMutation("blk_r1_waiting");
    await engine.discardBlockedMutation("blk_r1_waiting", {
      dependentAction: "drop",
      expectedAffectedIds: blkPreview.affectedMutationIds,
    });
    const afterBlkDiscard = await engine.listBlockedMutationDetails();
    const blockedListAndRecovery =
      readyDetail?.canRetryDirectly === true &&
      readyDetail.allowedActions.includes("retry") &&
      waitingDetail?.canRetryDirectly === false &&
      waitingDetail.deadLetterBlockerIds.includes("dl_r1_secret") &&
      recoveredTask.title === "R1 Recovered Task" &&
      !afterBlkDiscard.some((d) => d.mutation.mutationId === "blk_r1_waiting");

    return {
      control: true,
      checks: {
        oversizedNoInfiniteRetry,
        previewExactClosureAndStaleGuard,
        exportRedactedPayload,
        blockedListAndRecovery,
      },
    };
  } finally {
    await engine.stop();
  }
}
