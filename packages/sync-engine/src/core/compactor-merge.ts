import type { AttachmentId, SyncMutationOp } from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type { OutboxMutationRecord, OutboxTxContext } from "../types/index.ts";

export type DocumentUpsertOp = Extract<SyncMutationOp, { op: "object.upsert" }> & {
  readonly entityType: "document";
};
export type DocumentPatchOp = Extract<SyncMutationOp, { op: "object.patch" }> & {
  readonly entityType: "document";
};
export type TaskPatchOp = Extract<SyncMutationOp, { op: "object.patch" }> & {
  readonly entityType: "task";
};
export type PreferencesPatchOp = Extract<SyncMutationOp, { op: "object.patch" }> & {
  readonly entityType: "user_preferences";
};
export type ProsePatchOpVariant = Extract<SyncMutationOp, { op: "prose.patch" }>;

/**
 * Generates a client-unique mutation ID backed by monotonic ULID entropy.
 */
export function createDeterministicMutationId(): string {
  return `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

/**
 * Generates a client-unique atomic mutation group ID.
 */
export function createDeterministicGroupId(): string {
  return `grp_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

export function unionAttachmentIds(
  a: readonly AttachmentId[] | undefined,
  b: readonly AttachmentId[] | undefined,
): readonly AttachmentId[] | undefined {
  const merged = [...new Set([...(a ?? []), ...(b ?? [])])];
  return merged.length > 0 ? merged : undefined;
}

export function mergePatchMetaOp(
  existing: DocumentPatchOp,
  incoming: DocumentPatchOp,
): DocumentPatchOp {
  const p1 = existing.patch;
  const p2 = incoming.patch;

  const addSet = new Set(p1.addTags ?? []);
  const removeSet = new Set(p1.removeTags ?? []);
  for (const tag of p2.removeTags ?? []) {
    addSet.delete(tag);
    removeSet.add(tag);
  }
  for (const tag of p2.addTags ?? []) {
    removeSet.delete(tag);
    addSet.add(tag);
  }

  const nextProperties =
    p1.propertiesPatch !== undefined || p2.propertiesPatch !== undefined
      ? { ...(p1.propertiesPatch ?? {}), ...(p2.propertiesPatch ?? {}) }
      : undefined;

  const nextTriage =
    p1.triagePatch !== undefined || p2.triagePatch !== undefined
      ? { ...(p1.triagePatch ?? {}), ...(p2.triagePatch ?? {}) }
      : undefined;

  const nextTitle = p2.title ?? p1.title;
  const nextIcon = p2.icon !== undefined ? p2.icon : p1.icon;
  const nextDocStatus = p2.docStatus !== undefined ? p2.docStatus : p1.docStatus;
  const nextSpaceId = p2.spaceId ?? p1.spaceId;
  const nextPinned = p2.pinned ?? p1.pinned;
  const nextSyncBacklinks = p2.syncBacklinks ?? p1.syncBacklinks;

  const expectedVersion = existing.expectedVersion ?? incoming.expectedVersion;
  return {
    op: "object.patch",
    entityType: "document",
    entityId: existing.entityId,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    patch: {
      ...(nextTitle !== undefined ? { title: nextTitle } : {}),
      ...(nextIcon !== undefined ? { icon: nextIcon } : {}),
      ...(nextDocStatus !== undefined ? { docStatus: nextDocStatus } : {}),
      ...(nextSpaceId !== undefined ? { spaceId: nextSpaceId } : {}),
      ...(nextPinned !== undefined ? { pinned: nextPinned } : {}),
      ...(addSet.size > 0 ? { addTags: [...addSet] } : {}),
      ...(removeSet.size > 0 ? { removeTags: [...removeSet] } : {}),
      ...(nextProperties !== undefined ? { propertiesPatch: nextProperties } : {}),
      ...(nextTriage !== undefined ? { triagePatch: nextTriage } : {}),
      ...(nextSyncBacklinks !== undefined ? { syncBacklinks: nextSyncBacklinks } : {}),
    },
  };
}

export function mergePlainPatchObjects(
  base: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    const prev = result[key];
    if (isPlainRecord(value) && isPlainRecord(prev)) {
      result[key] = mergePlainPatchObjects(prev, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function mergeDependsOn(
  existingDeps: readonly string[],
  derivedDeps: readonly string[],
): readonly string[] {
  return [...new Set([...existingDeps, ...derivedDeps])];
}

export function buildPendingOutboxRecord(params: {
  readonly clientId: string;
  readonly clientSeq: number;
  readonly partitionKey: string;
  readonly groupId?: string | undefined;
  readonly dependsOn: readonly string[];
  readonly op: SyncMutationOp;
  readonly nowIso: string;
  readonly derivedFromMutationId?: string | undefined;
}): OutboxMutationRecord {
  return {
    mutationId: createDeterministicMutationId(),
    clientId: params.clientId,
    clientSeq: params.clientSeq,
    partitionKey: params.partitionKey,
    groupId: params.groupId ?? null,
    dependsOn: params.dependsOn,
    op: params.op,
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: params.nowIso,
    updatedAt: params.nowIso,
    derivedFromMutationId: params.derivedFromMutationId ?? null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function mergeTaskUpdateOp(existing: TaskPatchOp, incoming: TaskPatchOp): TaskPatchOp {
  const expectedVersion = existing.expectedVersion ?? incoming.expectedVersion;
  return {
    op: "object.patch",
    entityType: "task",
    entityId: existing.entityId,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    patch: { ...existing.patch, ...incoming.patch },
  };
}

function isTaskDeleteLifecycle(op: SyncMutationOp, taskId: string): boolean {
  return (
    op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle &&
    op.entityType === CORE_ENTITY_TYPES.byKey.Task &&
    op.entityId === taskId &&
    (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete || op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete || op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash)
  );
}

export async function tryCompactOrChainTaskUpdate(params: {
  readonly tx: OutboxTxContext;
  readonly existing: readonly OutboxMutationRecord[];
  readonly op: TaskPatchOp;
  readonly partitionKey: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly nowIso: string;
  readonly deriveDeps: (
    nextOp: SyncMutationOp,
    opts?: { readonly excludeMutationId?: string | undefined; readonly maxClientSeq?: number | undefined },
  ) => readonly string[];
}): Promise<OutboxMutationRecord | null> {
  const { tx, existing, op, partitionKey, clientId, clientSeq, nowIso, deriveDeps } = params;
  const sameTask = existing.filter(
    (m) => m.partitionKey === partitionKey && m.op.op !== SYNC_OP_NAMES.byKey.ProsePatch && m.op.entityId === op.entityId,
  );
  let lastPending: (OutboxMutationRecord & { readonly op: TaskPatchOp }) | undefined;
  for (let i = sameTask.length - 1; i >= 0; i -= 1) {
    const candidate = sameTask[i];
    if (
      candidate &&
      candidate.status === "pending" &&
      !candidate.groupId &&
      candidate.op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
      candidate.op.entityType === CORE_ENTITY_TYPES.byKey.Task
    ) {
      lastPending = candidate as OutboxMutationRecord & { readonly op: TaskPatchOp };
      break;
    }
  }
  if (lastPending) {
    const hasInterveningDelete = sameTask.some(
      (m) => m.clientSeq > lastPending.clientSeq && isTaskDeleteLifecycle(m.op, op.entityId),
    );
    if (!hasInterveningDelete) {
      const mergedOp = mergeTaskUpdateOp(lastPending.op, op);
      const updatedRecord: OutboxMutationRecord = {
        ...lastPending,
        dependsOn: mergeDependsOn(
          lastPending.dependsOn,
          deriveDeps(mergedOp, { excludeMutationId: lastPending.mutationId, maxClientSeq: lastPending.clientSeq }),
        ),
        op: mergedOp,
        updatedAt: nowIso,
      };
      await tx.putMutation(updatedRecord);
      return updatedRecord;
    }
  }
  const inFlight = sameTask.find(
    (m) =>
      m.status === "in_flight" &&
      ((m.op.op === SYNC_OP_NAMES.byKey.ObjectPatch || m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) && m.op.entityType === CORE_ENTITY_TYPES.byKey.Task),
  );
  if (!inFlight) return null;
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

function isInFlightDocMutationForEntity(m: OutboxMutationRecord, entityId: string): boolean {
  if (m.status !== "in_flight" || m.groupId) return false;
  if (m.op.op === SYNC_OP_NAMES.byKey.ProsePatch) return m.op.documentId === entityId;
  if (m.op.entityId !== entityId) return false;
  return (
    (m.op.op === SYNC_OP_NAMES.byKey.ObjectPatch && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document) ||
    m.op.op === SYNC_OP_NAMES.byKey.OutlineBatch ||
    (m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document) ||
    (m.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document)
  );
}

export async function tryChainInFlightDocPatch(params: {
  readonly tx: OutboxTxContext;
  readonly existing: readonly OutboxMutationRecord[];
  readonly op: DocumentPatchOp;
  readonly partitionKey: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly nowIso: string;
  readonly deriveDeps: (
    nextOp: SyncMutationOp,
    opts?: { readonly excludeMutationId?: string | undefined; readonly maxClientSeq?: number | undefined },
  ) => readonly string[];
}): Promise<OutboxMutationRecord | null> {
  const { tx, existing, op, partitionKey, clientId, clientSeq, nowIso, deriveDeps } = params;
  const inFlightPatch = [...existing]
    .reverse()
    .find(
      (m) => m.partitionKey === partitionKey && isInFlightDocMutationForEntity(m, op.entityId),
    );
  if (!inFlightPatch) return null;

  const hasInterveningLifecycle = existing.some(
    (m) =>
      m.partitionKey === partitionKey &&
      m.clientSeq > inFlightPatch.clientSeq &&
      m.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle &&
      m.op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
      m.op.entityId === op.entityId,
  );
  if (hasInterveningLifecycle) return null;

  const chainedRecord = buildPendingOutboxRecord({
    clientId,
    clientSeq,
    partitionKey,
    dependsOn: mergeDependsOn([inFlightPatch.mutationId], deriveDeps(op)),
    op,
    nowIso,
    derivedFromMutationId: inFlightPatch.mutationId,
  });
  await tx.putMutation(chainedRecord);
  return chainedRecord;
}
