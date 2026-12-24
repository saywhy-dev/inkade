import type { OutlineBatchOp, SyncMutationOp } from "@inkade/core";
import {
  assertValidSyncGroupId,
  CORE_ENTITY_TYPES,
  isCustomEntityType,
  isPlainRecord,
  sha256Hex,
  SYNC_JSON_BODY_MAX_BYTES,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
  utf8ByteLength,
  validateSyncMutationEnvelopePure,
  validateSyncMutationOpPure,
} from "@inkade/core/pure";
import type {
  LocalOutboxStore,
  MutationBatchAtomicity,
  OutboxMutationRecord,
  OutboxTxContext,
} from "../types/index.ts";
import { buildAliasMap, rewriteOpWithAliases } from "./alias-rewriter.ts";
import {
  buildPendingOutboxRecord,
  createDeterministicGroupId,
  mergeDependsOn,
  mergePatchMetaOp,
  mergePlainPatchObjects,
  tryChainInFlightDocPatch,
  tryCompactOrChainTaskUpdate,
  unionAttachmentIds,
  type DocumentPatchOp,
  type DocumentUpsertOp,
  type PreferencesPatchOp,
  type ProsePatchOpVariant,
} from "./compactor-merge.ts";
import { deriveMutationDependencies } from "./dependency-graph.ts";
import { SyncEngineOperationError } from "./engine-helpers.ts";
import { derivePartitionKey, evaluatePushUnitFeasibility, toSyncMutationEnvelope } from "./partitioner.ts";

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
  readonly atomicity?: MutationBatchAtomicity | undefined;
}

function assertFeasiblePushUnit(
  records: readonly OutboxMutationRecord[],
  clientId: string,
): void {
  const feasibility = evaluatePushUnitFeasibility(records, { clientId });
  if (!feasibility.ok) {
    throw new SyncEngineOperationError("PAYLOAD_TOO_LARGE", feasibility.message);
  }
}

function hasBothProseBodies(payload: {
  readonly contentMarkdown?: unknown;
  readonly contentBlobSha256?: unknown;
}): boolean {
  return payload.contentMarkdown !== undefined && payload.contentBlobSha256 !== undefined;
}

function hasNeitherProseBody(payload: {
  readonly contentMarkdown?: unknown;
  readonly contentBlobSha256?: unknown;
}): boolean {
  return payload.contentMarkdown === undefined && payload.contentBlobSha256 === undefined;
}

/**
 * Validates Sync operation invariants (protects against missing `prose.patch` bases,
 * dual inline/staged prose bodies, legacy `.kind` operations, and malformed schemas) before writing.
 */
export function assertValidSyncMutationOp(op: SyncMutationOp): void {
  const opName = op.op;
  if (!isPlainRecord(op) || "kind" in op) {
    throw new Error("Invalid Sync mutation operation: unrecognized or legacy format");
  }
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    if (typeof op.baseVersion !== "number" || !Number.isInteger(op.baseVersion) || op.baseVersion < 0) {
      throw new Error("Invalid prose.patch operation: missing or invalid baseVersion");
    }
    if (typeof op.baseContentSha256 !== "string" || op.baseContentSha256.trim().length === 0) {
      throw new Error("Invalid prose.patch operation: missing baseContentSha256");
    }
    if (hasBothProseBodies(op) || hasNeitherProseBody(op)) {
      throw new Error(
        "Invalid prose.patch operation: contentMarkdown and contentBlobSha256 are mutually exclusive and one is required",
      );
    }
  } else if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    if (hasBothProseBodies(op.payload) || hasNeitherProseBody(op.payload)) {
      throw new Error(
        "Invalid object.upsert(document) operation: contentMarkdown and contentBlobSha256 are mutually exclusive and one is required",
      );
    }
  }
  const parsed = validateSyncMutationOpPure(op);
  if (!parsed.ok) {
    const firstIssue = parsed.issues[0];
    const message = `Invalid Sync mutation operation (${opName}): ${firstIssue?.message ?? "schema validation failed"}`;
    if (parsed.isPayloadTooLarge) {
      throw new SyncEngineOperationError("PAYLOAD_TOO_LARGE", message);
    }
    throw new Error(message);
  }
}

function isDocumentUpsertRecord(
  m: OutboxMutationRecord,
): m is OutboxMutationRecord & { readonly op: DocumentUpsertOp } {
  return m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document;
}

function buildProseBodyFields(
  op: { readonly contentMarkdown?: string | undefined; readonly contentBlobSha256?: string | undefined },
): { readonly contentMarkdown: string } | { readonly contentBlobSha256: string } {
  if (op.contentMarkdown !== undefined) {
    return { contentMarkdown: op.contentMarkdown };
  }
  return { contentBlobSha256: op.contentBlobSha256 ?? "" };
}

function resolveExistingProseContentSha(
  op: ProsePatchOpVariant | DocumentUpsertOp,
): string | null {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    const p = op.payload;
    if (p.contentMarkdown !== undefined) return sha256Hex(p.contentMarkdown).toLowerCase();
    return p.contentBlobSha256 ? p.contentBlobSha256.toLowerCase() : null;
  }
  if (op.contentSha256) return op.contentSha256.toLowerCase();
  if (op.contentMarkdown !== undefined) return sha256Hex(op.contentMarkdown).toLowerCase();
  return op.contentBlobSha256 ? op.contentBlobSha256.toLowerCase() : null;
}

/**
 * Single coalescing guard shared by pending folding, pending coalescing, in-flight chaining, and
 * redirect merging. Cross-client edits or non-contiguous baselines must never overwrite an earlier
 * tab's prose patch; they stay separate and depend on the predecessor so the server raises 409.
 */
export function canCoalesceProsePatch(
  existing: Pick<OutboxMutationRecord, "clientId"> & {
    readonly op: ProsePatchOpVariant | DocumentUpsertOp;
  },
  incoming: Pick<OutboxMutationRecord, "clientId"> & {
    readonly op: ProsePatchOpVariant;
  },
): boolean {
  if (existing.clientId !== incoming.clientId) return false;
  const incomingBaseSha = incoming.op.baseContentSha256.toLowerCase();
  const existingContentSha = resolveExistingProseContentSha(existing.op);
  if (existing.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    return (
      incoming.op.baseVersion === 1 &&
      existingContentSha !== null &&
      incomingBaseSha === existingContentSha
    );
  }
  const sameBase =
    incoming.op.baseVersion === existing.op.baseVersion &&
    incomingBaseSha === existing.op.baseContentSha256.toLowerCase();
  if (sameBase) return true;
  return (
    (incoming.op.baseVersion === existing.op.baseVersion ||
      incoming.op.baseVersion === existing.op.baseVersion + 1) &&
    existingContentSha !== null &&
    incomingBaseSha === existingContentSha
  );
}

async function tryFoldUpdateIntoPendingCreate(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: ProsePatchOpVariant,
  input: EnqueueWithCompactionInput,
): Promise<OutboxMutationRecord | null> {
  const pendingCreate = existing.find(
    (m): m is OutboxMutationRecord & { readonly op: DocumentUpsertOp } =>
      m.status === "pending" &&
      !m.groupId &&
      isDocumentUpsertRecord(m) &&
      m.op.entityId === op.documentId,
  );
  if (!pendingCreate || !canCoalesceProsePatch(pendingCreate, { clientId: input.clientId, op })) {
    return null;
  }

  const mergedRefs = unionAttachmentIds(
    pendingCreate.op.payload.referencedAttachmentIds,
    op.referencedAttachmentIds,
  );
  const { contentMarkdown: _prevMd, contentBlobSha256: _prevBlob, ...restPayload } =
    pendingCreate.op.payload;
  const nextPayload = {
    ...restPayload,
    ...buildProseBodyFields(op),
    ...(mergedRefs !== undefined ? { referencedAttachmentIds: mergedRefs } : {}),
  } as DocumentUpsertOp["payload"];

  const nextCreateOp: DocumentUpsertOp = {
    op: "object.upsert",
    entityType: "document",
    entityId: pendingCreate.op.entityId,
    payload: nextPayload,
  };
  const updatedCreate: OutboxMutationRecord = {
    ...pendingCreate,
    op: nextCreateOp,
    updatedAt: input.nowIso,
  };
  await tx.putMutation(updatedCreate);
  return updatedCreate;
}

async function tryCoalescePendingContentUpdate(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: ProsePatchOpVariant,
  input: EnqueueWithCompactionInput,
): Promise<OutboxMutationRecord | null> {
  const pendingUpdate = [...existing].reverse().find(
    (m): m is OutboxMutationRecord & { readonly op: ProsePatchOpVariant } =>
      m.status === "pending" &&
      !m.groupId &&
      m.op.op === SYNC_OP_NAMES.byKey.ProsePatch &&
      m.op.documentId === op.documentId,
  );
  if (!pendingUpdate || !canCoalesceProsePatch(pendingUpdate, { clientId: input.clientId, op })) {
    return null;
  }

  const mergedRefs = [...(unionAttachmentIds(
    pendingUpdate.op.referencedAttachmentIds,
    op.referencedAttachmentIds,
  ) ?? [])];
  const nextUpdateOp: ProsePatchOpVariant = {
    op: "prose.patch",
    documentId: pendingUpdate.op.documentId,
    baseVersion: pendingUpdate.op.baseVersion,
    baseContentSha256: pendingUpdate.op.baseContentSha256,
    ...(op.contentSha256 !== undefined ? { contentSha256: op.contentSha256 } : {}),
    referencedAttachmentIds: mergedRefs,
    ...buildProseBodyFields(op),
  };
  const derivedDeps = deriveMutationDependencies(nextUpdateOp, existing, {
    excludeMutationId: pendingUpdate.mutationId,
    maxClientSeq: pendingUpdate.clientSeq,
  });
  const updatedRecord: OutboxMutationRecord = {
    ...pendingUpdate,
    dependsOn: mergeDependsOn(pendingUpdate.dependsOn, derivedDeps),
    op: nextUpdateOp,
    updatedAt: input.nowIso,
  };
  await tx.putMutation(updatedRecord);
  return updatedRecord;
}

function findPriorPendingProsePatchDeps(
  existing: readonly OutboxMutationRecord[],
  op: SyncMutationOp,
): readonly string[] {
  if (op.op !== SYNC_OP_NAMES.byKey.ProsePatch) return [];
  const deps: string[] = [];
  for (const m of existing) {
    if (
      m.status === "pending" &&
      !m.groupId &&
      m.op.op === SYNC_OP_NAMES.byKey.ProsePatch &&
      m.op.documentId === op.documentId
    ) {
      deps.push(m.mutationId);
    }
  }
  return deps;
}

async function tryChainInFlightDocumentUpdate(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: ProsePatchOpVariant,
  input: EnqueueWithCompactionInput,
  allocatedSeq: number,
  partitionKey: string,
): Promise<OutboxMutationRecord | null> {
  const inFlightUpdate = existing.find(
    (m): m is OutboxMutationRecord & { readonly op: ProsePatchOpVariant } =>
      m.status === "in_flight" &&
      m.op.op === SYNC_OP_NAMES.byKey.ProsePatch &&
      m.op.documentId === op.documentId,
  );
  if (inFlightUpdate) {
    const canChain = canCoalesceProsePatch(inFlightUpdate, { clientId: input.clientId, op });
    const nextOp: ProsePatchOpVariant = canChain
      ? {
          ...op,
          baseVersion: inFlightUpdate.op.baseVersion,
          baseContentSha256: inFlightUpdate.op.baseContentSha256,
        }
      : op;
    const derivedDeps = deriveMutationDependencies(nextOp, existing);
    const priorPendingDeps = findPriorPendingProsePatchDeps(existing, nextOp);
    const newRecord = buildPendingOutboxRecord({
      clientId: input.clientId,
      clientSeq: allocatedSeq,
      partitionKey,
      dependsOn: mergeDependsOn([inFlightUpdate.mutationId, ...priorPendingDeps], derivedDeps),
      op: nextOp,
      nowIso: input.nowIso,
      ...(canChain ? { derivedFromMutationId: inFlightUpdate.mutationId } : {}),
      groupId: input.groupId,
    });
    await tx.putMutation(newRecord);
    return newRecord;
  }

  const inFlightCreate = existing.find(
    (m): m is OutboxMutationRecord & { readonly op: DocumentUpsertOp } =>
      m.status === "in_flight" &&
      isDocumentUpsertRecord(m) &&
      m.op.entityId === op.documentId,
  );
  if (!inFlightCreate) return null;

  const canChain = canCoalesceProsePatch(inFlightCreate, { clientId: input.clientId, op });
  const derivedDeps = deriveMutationDependencies(op, existing);
  const priorPendingDeps = findPriorPendingProsePatchDeps(existing, op);
  const newRecord = buildPendingOutboxRecord({
    clientId: input.clientId,
    clientSeq: allocatedSeq,
    partitionKey,
    dependsOn: mergeDependsOn([inFlightCreate.mutationId, ...priorPendingDeps], derivedDeps),
    op,
    nowIso: input.nowIso,
    ...(canChain ? { derivedFromMutationId: inFlightCreate.mutationId } : {}),
    groupId: input.groupId,
  });
  await tx.putMutation(newRecord);
  return newRecord;
}

function isDocumentPatchRecord(
  m: OutboxMutationRecord,
): m is OutboxMutationRecord & { readonly op: DocumentPatchOp } {
  return m.op.op === SYNC_OP_NAMES.byKey.ObjectPatch && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document;
}

function isInterveningDocLifecycle(m: OutboxMutationRecord, documentId: string): boolean {
  return (
    m.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle &&
    m.op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    m.op.entityId === documentId &&
    (m.op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash ||
      m.op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore ||
      m.op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete ||
      m.op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete)
  );
}

async function tryCoalescePendingPatchMeta(
  tx: OutboxTxContext,
  existing: readonly OutboxMutationRecord[],
  op: DocumentPatchOp,
  partitionKey: string,
  nowIso: string,
): Promise<OutboxMutationRecord | null> {
  const sameDocMutations = existing.filter(
    (m) =>
      m.partitionKey === partitionKey &&
      (m.op.op === SYNC_OP_NAMES.byKey.ProsePatch ? m.op.documentId === op.entityId : m.op.entityId === op.entityId),
  );
  let lastPendingPatch: (OutboxMutationRecord & { readonly op: DocumentPatchOp }) | undefined;
  for (let i = sameDocMutations.length - 1; i >= 0; i -= 1) {
    const candidate = sameDocMutations[i];
    if (
      candidate &&
      candidate.status === "pending" &&
      !candidate.groupId &&
      isDocumentPatchRecord(candidate)
    ) {
      lastPendingPatch = candidate;
      break;
    }
  }
  if (!lastPendingPatch) return null;

  const hasInterveningLifecycle = sameDocMutations.some(
    (m) => m.clientSeq > lastPendingPatch.clientSeq && isInterveningDocLifecycle(m, op.entityId),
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
  op: PreferencesPatchOp,
  nowIso: string,
): Promise<OutboxMutationRecord | null> {
  const pendingPref = existing.find(
    (m): m is OutboxMutationRecord & { readonly op: PreferencesPatchOp } =>
      m.status === "pending" &&
      !m.groupId &&
      m.op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
      m.op.entityType === CORE_ENTITY_TYPES.byKey.UserPreferences &&
      m.op.entityId === op.entityId,
  );
  if (!pendingPref) return null;

  const expectedVersion = pendingPref.op.expectedVersion ?? op.expectedVersion;
  const updatedRecord: OutboxMutationRecord = {
    ...pendingPref,
    op: {
      op: "object.patch",
      entityType: "user_preferences",
      entityId: pendingPref.op.entityId,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      patch: mergePlainPatchObjects(pendingPref.op.patch, op.patch),
    },
    updatedAt: nowIso,
  };
  await tx.putMutation(updatedRecord);
  return updatedRecord;
}

type CompactableEntityPatchOp = Extract<SyncMutationOp, { readonly op: "object.patch" }> & {
  readonly entityType: "task" | "project" | `custom:${string}`;
};

function isCompactableEntityPatchOp(op: SyncMutationOp): op is CompactableEntityPatchOp {
  return (
    op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
    (op.entityType === CORE_ENTITY_TYPES.byKey.Task || op.entityType === CORE_ENTITY_TYPES.byKey.Project || isCustomEntityType(op.entityType))
  );
}

function replaceOrAppendRecord(list: OutboxMutationRecord[], record: OutboxMutationRecord): void {
  const existingIdx = list.findIndex((item) => item.mutationId === record.mutationId);
  if (existingIdx >= 0) {
    list[existingIdx] = record;
  } else {
    list.push(record);
  }
}

function mergeGenericEntityPatchOp(
  existing: CompactableEntityPatchOp,
  incoming: CompactableEntityPatchOp,
): CompactableEntityPatchOp {
  const expectedVersion = existing.expectedVersion ?? incoming.expectedVersion;
  return {
    ...existing,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    patch: {
      ...(isPlainRecord(existing.patch) ? existing.patch : {}),
      ...(isPlainRecord(incoming.patch) ? incoming.patch : {}),
    },
  };
}

function isEntityLifecycleBarrier(
  op: SyncMutationOp,
  entityType: CompactableEntityPatchOp["entityType"],
  entityId: string,
): boolean {
  return (
    op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle &&
    op.entityType === entityType &&
    op.entityId === entityId
  );
}

async function tryCompactOrChainEntityPatch(params: {
  readonly tx: OutboxTxContext;
  readonly existing: readonly OutboxMutationRecord[];
  readonly op: CompactableEntityPatchOp;
  readonly partitionKey: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly nowIso: string;
}): Promise<OutboxMutationRecord | null> {
  const { tx, existing, op, partitionKey, clientId, clientSeq, nowIso } = params;
  const deriveDeps = (
    nextOp: SyncMutationOp,
    opts?: { readonly excludeMutationId?: string | undefined; readonly maxClientSeq?: number | undefined },
  ) => deriveMutationDependencies(nextOp, existing, opts);

  if (op.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return tryCompactOrChainTaskUpdate({
      tx,
      existing,
      op,
      partitionKey,
      clientId,
      clientSeq,
      nowIso,
      deriveDeps,
    });
  }

  const sameEntity = existing.filter(
    (m) =>
      m.partitionKey === partitionKey &&
      (m.op.op === SYNC_OP_NAMES.byKey.ObjectPatch ||
        m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert ||
        m.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) &&
      m.op.entityType === op.entityType &&
      m.op.entityId === op.entityId,
  );
  let lastPending: (OutboxMutationRecord & { readonly op: CompactableEntityPatchOp }) | undefined;
  for (let i = sameEntity.length - 1; i >= 0; i -= 1) {
    const candidate = sameEntity[i];
    if (
      candidate &&
      candidate.status === "pending" &&
      !candidate.groupId &&
      candidate.op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
      candidate.op.entityType === op.entityType
    ) {
      lastPending = candidate as OutboxMutationRecord & { readonly op: CompactableEntityPatchOp };
      break;
    }
  }
  if (lastPending) {
    const hasInterveningLifecycle = sameEntity.some(
      (m) =>
        m.clientSeq > lastPending.clientSeq &&
        isEntityLifecycleBarrier(m.op, op.entityType, op.entityId),
    );
    if (!hasInterveningLifecycle) {
      const mergedOp = mergeGenericEntityPatchOp(lastPending.op, op);
      const updatedRecord: OutboxMutationRecord = {
        ...lastPending,
        dependsOn: mergeDependsOn(
          lastPending.dependsOn,
          deriveDeps(mergedOp, {
            excludeMutationId: lastPending.mutationId,
            maxClientSeq: lastPending.clientSeq,
          }),
        ),
        op: mergedOp,
        updatedAt: nowIso,
      };
      await tx.putMutation(updatedRecord);
      return updatedRecord;
    }
  }

  const inFlight = [...sameEntity]
    .reverse()
    .find(
      (m) =>
        m.status === "in_flight" &&
        (m.op.op === SYNC_OP_NAMES.byKey.ObjectPatch ||
          m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert ||
          m.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) &&
        m.op.entityType === op.entityType,
    );
  if (!inFlight) return null;
  const hasInterveningLifecycle = sameEntity.some(
    (m) =>
      m.clientSeq > inFlight.clientSeq &&
      isEntityLifecycleBarrier(m.op, op.entityType, op.entityId),
  );
  if (hasInterveningLifecycle) return null;
  const chainedRecord = buildPendingOutboxRecord({
    clientId,
    clientSeq,
    partitionKey,
    dependsOn: mergeDependsOn([inFlight.mutationId], deriveDeps(op)),
    op,
    nowIso,
    derivedFromMutationId: inFlight.mutationId,
  });
  await tx.putMutation(chainedRecord);
  return chainedRecord;
}

export type CompactionOutboxTarget = Pick<
  LocalOutboxStore,
  "listAliases" | "nextClientSeq" | "runAtomicOutboxTx"
>;

/**
 * Atomically enqueues a mutation into the outbox while enforcing cross-operation compaction.
 */
export async function enqueueWithCompaction(
  outbox: CompactionOutboxTarget,
  input: EnqueueWithCompactionInput,
): Promise<OutboxMutationRecord> {
  assertValidSyncGroupId(input.groupId, "Atomic mutation groupId");
  assertValidSyncMutationOp(input.op);
  const [aliases, allocatedSeq] = await Promise.all([
    outbox.listAliases(),
    outbox.nextClientSeq(),
  ]);
  const rewrittenOp = rewriteOpWithAliases(input.op, buildAliasMap(aliases));
  const partitionKey = derivePartitionKey(rewrittenOp);

  return outbox.runAtomicOutboxTx(async (tx) => {
    const existing = (await tx.getAllMutations()).sort((a, b) => a.clientSeq - b.clientSeq);

    if (!input.groupId) {
      if (rewrittenOp.op === SYNC_OP_NAMES.byKey.ProsePatch) {
        const compacted =
          (await tryFoldUpdateIntoPendingCreate(tx, existing, rewrittenOp, input)) ??
          (await tryCoalescePendingContentUpdate(tx, existing, rewrittenOp, input)) ??
          (await tryChainInFlightDocumentUpdate(
            tx,
            existing,
            rewrittenOp,
            input,
            allocatedSeq,
            partitionKey,
          ));
        if (compacted) {
          assertFeasiblePushUnit([compacted], input.clientId);
          return compacted;
        }
      } else if (rewrittenOp.op === SYNC_OP_NAMES.byKey.ObjectPatch && rewrittenOp.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        const compacted =
          (await tryCoalescePendingPatchMeta(
            tx,
            existing,
            rewrittenOp,
            partitionKey,
            input.nowIso,
          )) ??
          (await tryChainInFlightDocPatch({
            tx,
            existing,
            op: rewrittenOp,
            partitionKey,
            clientId: input.clientId,
            clientSeq: allocatedSeq,
            nowIso: input.nowIso,
            deriveDeps: (nextOp, opts) => deriveMutationDependencies(nextOp, existing, opts),
          }));
        if (compacted) {
          assertFeasiblePushUnit([compacted], input.clientId);
          return compacted;
        }
      } else if (rewrittenOp.op === SYNC_OP_NAMES.byKey.ObjectPatch && rewrittenOp.entityType === CORE_ENTITY_TYPES.byKey.UserPreferences) {
        const compacted = await tryCoalescePendingPreferencesPatch(
          tx,
          existing,
          rewrittenOp,
          input.nowIso,
        );
        if (compacted) {
          assertFeasiblePushUnit([compacted], input.clientId);
          return compacted;
        }
      } else if (isCompactableEntityPatchOp(rewrittenOp)) {
        const compacted = await tryCompactOrChainEntityPatch({
          tx,
          existing,
          op: rewrittenOp,
          partitionKey,
          clientId: input.clientId,
          clientSeq: allocatedSeq,
          nowIso: input.nowIso,
        });
        if (compacted) {
          assertFeasiblePushUnit([compacted], input.clientId);
          return compacted;
        }
      }
    }

    const record = buildPendingOutboxRecord({
      clientId: input.clientId,
      clientSeq: allocatedSeq,
      partitionKey,
      dependsOn: mergeDependsOn(
        findPriorPendingProsePatchDeps(existing, rewrittenOp),
        deriveMutationDependencies(rewrittenOp, existing),
      ),
      op: rewrittenOp,
      nowIso: input.nowIso,
      groupId: input.groupId,
    });
    if (input.groupId !== undefined) {
      const groupMembers = existing.filter((m) => m.groupId === input.groupId);
      if (groupMembers.some((m) => m.status === "in_flight")) {
        throw new Error(
          `Cannot append to atomic mutation group "${input.groupId}" while it has in-flight mutations`,
        );
      }
      assertFeasiblePushUnit([...groupMembers, record], input.clientId);
    } else {
      assertFeasiblePushUnit([record], input.clientId);
    }
    await tx.putMutation(record);
    return record;
  });
}

/** Only a lower bound: do not serialize a whole huge paste when finding the first prefix. */
function outlinePrefixEnd(page: OutlineBatchOp, start: number): number {
  let bytes = 0;
  let end = start;
  for (; end < page.operations.length; end += 1) {
    bytes += utf8ByteLength(JSON.stringify(page.operations[end]));
    if (bytes > SYNC_JSON_BODY_MAX_BYTES) break;
  }
  return end;
}

function fitOutlinePrefix(
  page: OutlineBatchOp,
  start: number,
  envelope: OutboxMutationRecord,
  existing: readonly OutboxMutationRecord[],
): OutboxMutationRecord & { readonly op: OutlineBatchOp } {
  // Most pages fit on the first try. Only bisect when the actual envelope (including
  // escaped aliases and dependencies) or dependency count rules out that prefix.
  let high = outlinePrefixEnd(page, start);
  let low = start + 1;
  let end = high;
  let best: (OutboxMutationRecord & { readonly op: OutlineBatchOp }) | undefined;
  while (low <= high) {
    const op = { ...page, operations: page.operations.slice(start, end) };
    const dependsOn = mergeDependsOn(envelope.dependsOn, deriveMutationDependencies(op, existing));
    const candidate = { ...envelope, op, dependsOn };
    if (evaluatePushUnitFeasibility([candidate]).ok &&
        validateSyncMutationEnvelopePure(toSyncMutationEnvelope(candidate)).ok) {
      best = candidate;
      low = end + 1;
    } else {
      high = end - 1;
    }
    end = Math.floor((low + high) / 2);
  }
  if (!best) throw new SyncEngineOperationError("PAYLOAD_TOO_LARGE", "Outline operation cannot fit a single sync envelope");
  return best;
}

async function planOutlineSequence(
  tx: OutboxTxContext,
  input: EnqueueGroupWithCompactionInput,
  existing: readonly OutboxMutationRecord[],
  aliases: ReadonlyMap<string, string>,
): Promise<OutboxMutationRecord[]> {
  const records: OutboxMutationRecord[] = [];
  const previousWrites = new Set<string>();
  let first: OutlineBatchOp | undefined;
  for (const raw of input.ops) {
    const page = rewriteOpWithAliases(raw, aliases);
    if (page.op !== SYNC_OP_NAMES.byKey.OutlineBatch || (first && (page.entityId !== first.entityId || page.dailyDate !== first.dailyDate))) {
      throw new Error("An outline sequence must target one document");
    }
    if (!first) first = page;
    for (let start = 0; start < page.operations.length;) {
      const predecessor = records.at(-1);
      const envelope = buildPendingOutboxRecord({
        clientId: input.clientId,
        clientSeq: await tx.nextClientSeq(),
        partitionKey: derivePartitionKey(page),
        dependsOn: predecessor ? [predecessor.mutationId] : [],
        nowIso: input.nowIso,
        op: page,
      });
      // The predecessor transitively covers all earlier pages, including node creates.
      const record = fitOutlinePrefix(page, start, envelope, existing);
      if (record.op.operations.some((item) => item.op === "delete" && previousWrites.has(item.nodeId))) {
        throw new SyncEngineOperationError("PAYLOAD_TOO_LARGE", "Cannot split an outline delete from its prior edit");
      }
      for (const item of record.op.operations) {
        const id = item.op === "create" ? item.id : item.nodeId;
        if (id) previousWrites.add(id);
      }
      records.push(record);
      start += record.op.operations.length;
    }
  }
  return records;
}

/**
 * Atomically enqueues a batch of mutations in a single outbox transaction.
 * When `atomicity` is `"atomic"` (default), all ops share one `groupId` and are validated as a
 * single un-splittable push unit (including any pre-existing members sharing `groupId`).
 * Independent operations settle separately; outline sequences additionally chain their pages.
 * Rejects the entire batch atomically (zero partial rows persisted) on validation or budget overflow.
 */
export async function enqueueGroupWithCompaction(
  outbox: CompactionOutboxTarget,
  input: EnqueueGroupWithCompactionInput,
): Promise<OutboxMutationRecord[]> {
  const atomicity: MutationBatchAtomicity = input.atomicity ?? "atomic";
  if (atomicity === "outline_sequence" && (input.groupId !== undefined || !input.ops.length)) {
    throw new Error("An outline sequence needs operations and cannot specify a groupId");
  }
  if (atomicity === "independent" && input.groupId !== undefined) {
    throw new Error("Independent mutation batch cannot specify a groupId");
  }
  assertValidSyncGroupId(input.groupId, "Atomic mutation groupId");
  if (input.ops.length === 0) return [];
  for (const op of input.ops) {
    assertValidSyncMutationOp(op);
  }
  const groupId = atomicity === "atomic" ? (input.groupId ?? createDeterministicGroupId()) : undefined;
  const aliases = buildAliasMap(await outbox.listAliases());
  return outbox.runAtomicOutboxTx(async (tx) => {
    const existing = (await tx.getAllMutations()).sort((a, b) => a.clientSeq - b.clientSeq);
    if (atomicity === "outline_sequence") {
      const pages = await planOutlineSequence(tx, input, existing, aliases);
      for (const page of pages) await tx.putMutation(page);
      return pages;
    }
    const working = [...existing];
    const created: OutboxMutationRecord[] = [];
    const stagedById = new Map<string, OutboxMutationRecord>();
    const stagingTx: OutboxTxContext = {
      ...tx,
      putMutation: (record) => {
        stagedById.set(record.mutationId, record);
        return Promise.resolve();
      },
    };

    for (const rawOp of input.ops) {
      const rewrittenOp = rewriteOpWithAliases(rawOp, aliases);
      const partitionKey = derivePartitionKey(rewrittenOp);
      if (atomicity === "independent" && isCompactableEntityPatchOp(rewrittenOp)) {
        const compacted = await tryCompactOrChainEntityPatch({
          tx: stagingTx,
          existing: working,
          op: rewrittenOp,
          partitionKey,
          clientId: input.clientId,
          clientSeq: await tx.nextClientSeq(),
          nowIso: input.nowIso,
        });
        if (compacted) {
          replaceOrAppendRecord(working, compacted);
          replaceOrAppendRecord(created, compacted);
          continue;
        }
      }
      const record = buildPendingOutboxRecord({
        clientId: input.clientId,
        clientSeq: await tx.nextClientSeq(),
        partitionKey,
        dependsOn: deriveMutationDependencies(rewrittenOp, working),
        op: rewrittenOp,
        nowIso: input.nowIso,
        groupId,
      });
      working.push(record);
      created.push(record);
      stagedById.set(record.mutationId, record);
    }

    if (atomicity === "atomic" && groupId !== undefined) {
      const existingGroupMembers = existing.filter((m) => m.groupId === groupId);
      if (existingGroupMembers.some((m) => m.status === "in_flight")) {
        throw new Error(
          `Cannot append to atomic mutation group "${groupId}" while it has in-flight mutations`,
        );
      }
      assertFeasiblePushUnit([...existingGroupMembers, ...created], input.clientId);
    } else {
      for (const record of created) {
        assertFeasiblePushUnit([record], input.clientId);
      }
    }

    for (const record of created) {
      await tx.putMutation(stagedById.get(record.mutationId) ?? record);
    }
    return created;
  });
}
