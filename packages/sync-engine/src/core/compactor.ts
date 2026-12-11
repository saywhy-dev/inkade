import type { SyncMutationOp } from "@inkade/core";
import type { LocalOutboxStore, OutboxMutationRecord, OutboxTxContext } from "../types/index.ts";
import { buildAliasMap, rewriteOpWithAliases } from "./alias-rewriter.ts";
import {
  buildPendingOutboxRecord,
  createDeterministicGroupId,
  mergeDependsOn,
  mergePatchMetaOp,
  mergePlainPatchObjects,
  tryCompactOrChainTaskUpdate,
  unionAttachmentIds,
} from "./compactor-merge.ts";
import { deriveMutationDependencies } from "./dependency-graph.ts";
import { derivePartitionKey } from "./partitioner.ts";

export interface EnqueueWithCompactionInput {
  readonly clientId: string;
  readonly op: SyncMutationOp;
  readonly nowIso: string;
  readonly nowMs: number;
  readonly groupId?: string | undefined;
}

export interface EnqueueGroupWithCompactionInput {
  readonly clientId: string;
  readonly ops: readonly SyncMutationOp[];
  readonly nowIso: string;
  readonly nowMs: number;
  readonly groupId?: string | undefined;
}

async function tryFoldUpdateIntoPendingCreate(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: Extract<SyncMutationOp, { kind: "document.update_content" }>,
  nowIso: string,
): Promise<OutboxMutationRecord | null> {
  const pendingCreate = existing.find(
    (m): m is OutboxMutationRecord & {
      readonly op: Extract<SyncMutationOp, { kind: "document.create" }>;
    } =>
      m.status === "pending" &&
      !m.groupId &&
      m.op.kind === "document.create" &&
      m.op.entityId === op.entityId,
  );
  if (!pendingCreate) return null;

  const mergedRefs = unionAttachmentIds(
    pendingCreate.op.referencedAttachmentIds,
    op.referencedAttachmentIds,
  );
  const nextCreateOp: Extract<SyncMutationOp, { kind: "document.create" }> = {
    kind: "document.create",
    entityId: pendingCreate.op.entityId,
    ...(pendingCreate.op.dailyDate !== undefined
      ? { dailyDate: pendingCreate.op.dailyDate }
      : {}),
    ...(mergedRefs !== undefined ? { referencedAttachmentIds: mergedRefs } : {}),
    ...(op.contentMarkdown === undefined && op.contentBlobSha256 !== undefined
      ? { contentBlobSha256: op.contentBlobSha256 }
      : {}),
    input: {
      ...pendingCreate.op.input,
      ...(op.contentMarkdown !== undefined ? { contentMarkdown: op.contentMarkdown } : {}),
    },
  };
  const updatedCreate: OutboxMutationRecord = {
    ...pendingCreate,
    op: nextCreateOp,
    updatedAt: nowIso,
  };
  await tx.putMutation(updatedCreate);
  return updatedCreate;
}

async function tryCoalescePendingContentUpdate(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: Extract<SyncMutationOp, { kind: "document.update_content" }>,
  nowIso: string,
): Promise<OutboxMutationRecord | null> {
  const pendingUpdate = existing.find(
    (m): m is OutboxMutationRecord & {
      readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
    } =>
      m.status === "pending" &&
      !m.groupId &&
      m.op.kind === "document.update_content" &&
      m.op.entityId === op.entityId,
  );
  if (!pendingUpdate) return null;

  const mergedRefs = unionAttachmentIds(
    pendingUpdate.op.referencedAttachmentIds,
    op.referencedAttachmentIds,
  );
  const nextUpdateOp: Extract<SyncMutationOp, { kind: "document.update_content" }> = {
    kind: "document.update_content",
    entityId: pendingUpdate.op.entityId,
    baseVersion: pendingUpdate.op.baseVersion,
    ...(op.contentMarkdown !== undefined ? { contentMarkdown: op.contentMarkdown } : {}),
    ...(op.contentBlobSha256 !== undefined ? { contentBlobSha256: op.contentBlobSha256 } : {}),
    contentSha256: op.contentSha256,
    ...(mergedRefs !== undefined ? { referencedAttachmentIds: mergedRefs } : {}),
  };
  const derivedDeps = deriveMutationDependencies(nextUpdateOp, existing, {
    excludeMutationId: pendingUpdate.mutationId,
    maxClientSeq: pendingUpdate.clientSeq,
  });
  const updatedRecord: OutboxMutationRecord = {
    ...pendingUpdate,
    dependsOn: mergeDependsOn(pendingUpdate.dependsOn, derivedDeps),
    op: nextUpdateOp,
    updatedAt: nowIso,
  };
  await tx.putMutation(updatedRecord);
  return updatedRecord;
}

async function tryChainInFlightDocumentUpdate(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: Extract<SyncMutationOp, { kind: "document.update_content" }>,
  input: EnqueueWithCompactionInput,
  allocatedSeq: number,
  partitionKey: string,
): Promise<OutboxMutationRecord | null> {
  const inFlightUpdate = existing.find(
    (m): m is OutboxMutationRecord & {
      readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
    } =>
      m.status === "in_flight" &&
      m.op.kind === "document.update_content" &&
      m.op.entityId === op.entityId,
  );
  if (inFlightUpdate) {
    const chainedOp: Extract<SyncMutationOp, { kind: "document.update_content" }> = {
      ...op,
      baseVersion: inFlightUpdate.op.baseVersion,
    };
    const derivedDeps = deriveMutationDependencies(chainedOp, existing);
    const newRecord = buildPendingOutboxRecord({
      clientId: input.clientId,
      clientSeq: allocatedSeq,
      partitionKey,
      dependsOn: mergeDependsOn([inFlightUpdate.mutationId], derivedDeps),
      op: chainedOp,
      nowIso: input.nowIso,
      derivedFromMutationId: inFlightUpdate.mutationId,
      groupId: input.groupId,
    });
    await tx.putMutation(newRecord);
    return newRecord;
  }

  const inFlightCreate = existing.find(
    (m) =>
      m.status === "in_flight" &&
      m.op.kind === "document.create" &&
      m.op.entityId === op.entityId,
  );
  if (!inFlightCreate) return null;

  const derivedDeps = deriveMutationDependencies(op, existing);
  const newRecord = buildPendingOutboxRecord({
    clientId: input.clientId,
    clientSeq: allocatedSeq,
    partitionKey,
    dependsOn: mergeDependsOn([inFlightCreate.mutationId], derivedDeps),
    op,
    nowIso: input.nowIso,
    derivedFromMutationId: inFlightCreate.mutationId,
    groupId: input.groupId,
  });
  await tx.putMutation(newRecord);
  return newRecord;
}

async function tryCoalescePendingPatchMeta(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: Extract<SyncMutationOp, { kind: "document.patch_meta" }>,
  partitionKey: string,
  nowIso: string,
): Promise<OutboxMutationRecord | null> {
  const sameDocMutations = existing.filter(
    (m) => m.partitionKey === partitionKey && "entityId" in m.op && m.op.entityId === op.entityId,
  );
  let lastPendingPatch:
    | (OutboxMutationRecord & {
        readonly op: Extract<SyncMutationOp, { kind: "document.patch_meta" }>;
      })
    | undefined;
  for (let i = sameDocMutations.length - 1; i >= 0; i -= 1) {
    const candidate = sameDocMutations[i];
    if (
      candidate &&
      candidate.status === "pending" &&
      !candidate.groupId &&
      candidate.op.kind === "document.patch_meta"
    ) {
      lastPendingPatch = candidate as OutboxMutationRecord & {
        readonly op: Extract<SyncMutationOp, { kind: "document.patch_meta" }>;
      };
      break;
    }
  }
  if (!lastPendingPatch) return null;

  const hasInterveningLifecycle = sameDocMutations.some(
    (m) =>
      m.clientSeq > lastPendingPatch.clientSeq &&
      (m.op.kind === "document.trash" || m.op.kind === "document.restore"),
  );
  if (hasInterveningLifecycle) return null;

  const mergedOp = mergePatchMetaOp(lastPendingPatch.op, op);
  const derivedDeps = deriveMutationDependencies(mergedOp, existing, {
    excludeMutationId: lastPendingPatch.mutationId,
    maxClientSeq: lastPendingPatch.clientSeq,
  });
  const updatedRecord: OutboxMutationRecord = {
    ...lastPendingPatch,
    dependsOn: mergeDependsOn(lastPendingPatch.dependsOn, derivedDeps),
    op: mergedOp,
    updatedAt: nowIso,
  };
  await tx.putMutation(updatedRecord);
  return updatedRecord;
}

async function tryCoalescePendingPreferencesPatch(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: Extract<SyncMutationOp, { kind: "preferences.patch" }>,
  nowIso: string,
): Promise<OutboxMutationRecord | null> {
  const pendingPref = existing.find(
    (m): m is OutboxMutationRecord & {
      readonly op: Extract<SyncMutationOp, { kind: "preferences.patch" }>;
    } =>
      m.status === "pending" &&
      !m.groupId &&
      m.op.kind === "preferences.patch" &&
      m.op.entityId === op.entityId,
  );
  if (!pendingPref) return null;

  const updatedRecord: OutboxMutationRecord = {
    ...pendingPref,
    op: {
      kind: "preferences.patch",
      entityId: pendingPref.op.entityId,
      patch: mergePlainPatchObjects(pendingPref.op.patch, op.patch),
    },
    updatedAt: nowIso,
  };
  await tx.putMutation(updatedRecord);
  return updatedRecord;
}

/**
 * Atomically enqueues a mutation into the outbox while enforcing cross-operation compaction.
 */
export async function enqueueWithCompaction(
  outbox: LocalOutboxStore,
  input: EnqueueWithCompactionInput,
): Promise<OutboxMutationRecord> {
  const [aliases, allocatedSeq] = await Promise.all([
    outbox.listAliases(),
    outbox.nextClientSeq(),
  ]);
  const rewrittenOp = rewriteOpWithAliases(input.op, buildAliasMap(aliases));
  const partitionKey = derivePartitionKey(rewrittenOp);

  return outbox.runAtomicOutboxTx(async (tx) => {
    const existing = (await tx.getAllMutations()).sort((a, b) => a.clientSeq - b.clientSeq);

    if (!input.groupId) {
      if (rewrittenOp.kind === "document.update_content") {
        const compacted =
          (await tryFoldUpdateIntoPendingCreate(tx, existing, rewrittenOp, input.nowIso)) ??
          (await tryCoalescePendingContentUpdate(tx, existing, rewrittenOp, input.nowIso)) ??
          (await tryChainInFlightDocumentUpdate(
            tx,
            existing,
            rewrittenOp,
            input,
            allocatedSeq,
            partitionKey,
          ));
        if (compacted) return compacted;
      } else if (rewrittenOp.kind === "document.patch_meta") {
        const compacted = await tryCoalescePendingPatchMeta(
          tx,
          existing,
          rewrittenOp,
          partitionKey,
          input.nowIso,
        );
        if (compacted) return compacted;
      } else if (rewrittenOp.kind === "preferences.patch") {
        const compacted = await tryCoalescePendingPreferencesPatch(
          tx,
          existing,
          rewrittenOp,
          input.nowIso,
        );
        if (compacted) return compacted;
      } else if (rewrittenOp.kind === "task.update") {
        const compacted = await tryCompactOrChainTaskUpdate({
          tx,
          existing,
          op: rewrittenOp,
          partitionKey,
          clientId: input.clientId,
          clientSeq: allocatedSeq,
          nowIso: input.nowIso,
          deriveDeps: (nextOp, opts) => deriveMutationDependencies(nextOp, existing, opts),
        });
        if (compacted) return compacted;
      }
    }

    const record = buildPendingOutboxRecord({
      clientId: input.clientId,
      clientSeq: allocatedSeq,
      partitionKey,
      dependsOn: deriveMutationDependencies(rewrittenOp, existing),
      op: rewrittenOp,
      nowIso: input.nowIso,
      groupId: input.groupId,
    });
    await tx.putMutation(record);
    return record;
  });
}

/**
 * Atomically enqueues a coordinated group of mutations sharing one `groupId` in a single outbox transaction.
 */
export async function enqueueGroupWithCompaction(
  outbox: LocalOutboxStore,
  input: EnqueueGroupWithCompactionInput,
): Promise<OutboxMutationRecord[]> {
  if (input.ops.length === 0) return [];
  const groupId = input.groupId ?? createDeterministicGroupId();
  const aliases = buildAliasMap(await outbox.listAliases());
  const allocatedSeqs: number[] = [];
  for (let i = 0; i < input.ops.length; i += 1) {
    allocatedSeqs.push(await outbox.nextClientSeq());
  }

  return outbox.runAtomicOutboxTx(async (tx) => {
    const existing = (await tx.getAllMutations()).sort((a, b) => a.clientSeq - b.clientSeq);
    const working = [...existing];
    const created: OutboxMutationRecord[] = [];

    for (let i = 0; i < input.ops.length; i += 1) {
      const rawOp = input.ops[i];
      const seq = allocatedSeqs[i];
      if (!rawOp || seq === undefined) continue;
      const rewrittenOp = rewriteOpWithAliases(rawOp, aliases);
      const partitionKey = derivePartitionKey(rewrittenOp);
      const record = buildPendingOutboxRecord({
        clientId: input.clientId,
        clientSeq: seq,
        partitionKey,
        dependsOn: deriveMutationDependencies(rewrittenOp, working),
        op: rewrittenOp,
        nowIso: input.nowIso,
        groupId,
      });
      await tx.putMutation(record);
      working.push(record);
      created.push(record);
    }
    return created;
  });
}
