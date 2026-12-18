import {
  resolveSyncOpMetadata,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncOpTier,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { utf8Length } from "./utf8.ts";

export type { SyncOpTier } from "@inkade/core";

export interface PackPushBatchOptions {
  readonly now: number;
  readonly maxItems?: number | undefined;
  readonly maxBytes?: number | undefined;
}

function getOpPrimaryEntityId(op: SyncMutationOp): string {
  return op.op === "prose.patch" ? op.documentId : op.entityId;
}

function deriveUpsertPartitionKey(op: Extract<SyncMutationOp, { op: "object.upsert" }>): string {
  switch (op.entityType) {
    case "document":
      return op.payload.dailyDate ? `daily:${op.payload.dailyDate}` : `doc:${op.entityId}`;
    case "project_milestone":
      return `prj:${op.payload.projectId}`;
    case "document_asset":
      return `doc:${op.payload.documentId}`;
    default:
      return `${op.entityType}:${op.entityId}`;
  }
}

function deriveLifecyclePartitionKey(
  op: Extract<SyncMutationOp, { op: "object.lifecycle" }>,
): string {
  if (op.entityType === "project_milestone") {
    return op.transitionParams?.projectId ? `prj:${op.transitionParams.projectId}` : `mls:${op.entityId}`;
  }
  if (op.entityType === "document_asset") {
    return op.transitionParams?.documentId ? `doc:${op.transitionParams.documentId}` : `ast:${op.entityId}`;
  }
  return `${op.entityType}:${op.entityId}`;
}

function deriveRelationPartitionKey(
  op: Extract<SyncMutationOp, { op: "relation.mutate" }>,
): string {
  if (op.relation === "entity_tag") {
    return `${op.targetType}:${op.targetId}:tag:${op.tagKey}`;
  }
  if (op.relation === "object_blob") {
    return `${op.targetType}:${op.targetId}:att:${op.blobId}`;
  }
  return `${op.relation}:${op.entityId}`;
}

/**
 * Derives the aggregate-root partition key for a sync mutation so related mutations
 * serialize per aggregate without blocking unrelated entities or partitions.
 */
export function derivePartitionKey(op: SyncMutationOp): string {
  const metadata = resolveSyncOpMetadata(op);
  if (metadata.staticPartitionKey !== undefined) return metadata.staticPartitionKey;

  const prefix = metadata.entityIdPartitionPrefix;
  if (prefix !== undefined) return `${prefix}:${getOpPrimaryEntityId(op)}`;

  switch (op.op) {
    case "object.upsert":
      return deriveUpsertPartitionKey(op);
    case "object.lifecycle":
      return deriveLifecyclePartitionKey(op);
    case "relation.mutate":
      return deriveRelationPartitionKey(op);
    case "daily.append":
      return `daily:${op.date}`;
    default:
      return `${metadata.entityType}:${getOpPrimaryEntityId(op)}`;
  }
}

/**
 * Returns the causal dependency tier (1 = topology/workflows, 2 = templates/projects, 3 = roots, 4 = children/edits).
 */
export function getOpTier(op: SyncMutationOp): SyncOpTier {
  return resolveSyncOpMetadata(op).tier;
}

/**
 * Converts an outbox mutation record into the wire `SyncMutationEnvelope` sent to `/sync/push`.
 */
export function toSyncMutationEnvelope(record: OutboxMutationRecord): SyncMutationEnvelope {
  const hasDerived =
    typeof record.derivedFromMutationId === "string" && record.derivedFromMutationId.length > 0;
  const hasGroup = typeof record.groupId === "string" && record.groupId.length > 0;
  return {
    mutationId: record.mutationId,
    clientId: record.clientId,
    clientSeq: record.clientSeq,
    partitionKey: record.partitionKey,
    ...(hasGroup ? { groupId: record.groupId } : {}),
    ...(hasDerived ? { derivedFromMutationId: record.derivedFromMutationId } : {}),
    ...(record.dependsOn.length > 0 ? { dependsOn: record.dependsOn } : {}),
    createdAt: record.createdAt,
    op: record.op,
  };
}

export function utf8ByteLength(text: string): number {
  return utf8Length(text);
}

const REQUEST_ENVELOPE_OVERHEAD_BYTES = 128;

interface GroupIndex {
  readonly blockedGroupIds: ReadonlySet<string>;
  readonly membersByGroup: ReadonlyMap<string, readonly OutboxMutationRecord[]>;
}

function buildGroupIndex(
  allMutations: readonly OutboxMutationRecord[],
  now: number,
): GroupIndex {
  const blockedGroupIds = new Set<string>();
  const membersByGroup = new Map<string, OutboxMutationRecord[]>();
  for (const m of allMutations) {
    if (!m.groupId) continue;
    const list = membersByGroup.get(m.groupId);
    if (list) list.push(m);
    else membersByGroup.set(m.groupId, [m]);
    if (m.status !== "pending" || m.nextRetryAt > now) {
      blockedGroupIds.add(m.groupId);
    }
  }
  for (const list of membersByGroup.values()) {
    list.sort((a, b) => a.clientSeq - b.clientSeq);
  }
  return { blockedGroupIds, membersByGroup };
}

function measureRecordBytes(record: OutboxMutationRecord): number {
  return utf8ByteLength(JSON.stringify(toSyncMutationEnvelope(record))) + 1;
}

function canCommitAtomicGroup(
  members: readonly OutboxMutationRecord[],
  byPartition: ReadonlyMap<string, readonly OutboxMutationRecord[]>,
  partitionCursors: ReadonlyMap<string, number>,
  includedIds: ReadonlySet<string>,
  knownIds: ReadonlySet<string>,
  remainingSlots: number,
  remainingBytes: number,
  batchIsEmpty: boolean,
): OutboxMutationRecord[] | null {
  const pendingMembers = members.filter((m) => !includedIds.has(m.mutationId));
  if (pendingMembers.length === 0 || remainingSlots <= 0) return null;
  if (batchIsEmpty) {
    if (pendingMembers.length > SYNC_MAX_PUSH_BATCH_SIZE) return null;
  } else if (pendingMembers.length > remainingSlots) {
    return null;
  }

  const groupIds = new Set(pendingMembers.map((m) => m.mutationId));
  for (const member of pendingMembers) {
    const items = byPartition.get(member.partitionKey) ?? [];
    const startCursor = partitionCursors.get(member.partitionKey) ?? 0;
    for (const curr of items.slice(startCursor)) {
      if (curr.mutationId === member.mutationId) break;
      if (!includedIds.has(curr.mutationId) && !groupIds.has(curr.mutationId)) {
        return null;
      }
    }
  }

  const ordered = topologicalSortGroup(pendingMembers, knownIds, includedIds);
  if (!ordered) return null;
  const totalBytes = ordered.reduce((sum, r) => sum + measureRecordBytes(r), 0);
  if (batchIsEmpty) {
    if (ordered.length > 1 && REQUEST_ENVELOPE_OVERHEAD_BYTES + totalBytes > SYNC_MAX_BATCH_BYTES) {
      return null;
    }
  } else if (totalBytes > remainingBytes) {
    return null;
  }
  return ordered;
}

function topologicalSortGroup(
  members: readonly OutboxMutationRecord[],
  knownIds: ReadonlySet<string>,
  includedIds: ReadonlySet<string>,
): OutboxMutationRecord[] | null {
  const remaining = [...members].sort((a, b) => {
    const tierDiff = getOpTier(a.op) - getOpTier(b.op);
    return tierDiff !== 0 ? tierDiff : a.clientSeq - b.clientSeq;
  });
  const ordered: OutboxMutationRecord[] = [];
  const emitted = new Set<string>(includedIds);

  while (remaining.length > 0) {
    const idx = remaining.findIndex((m) =>
      m.dependsOn.every((depId) => !knownIds.has(depId) || emitted.has(depId)),
    );
    if (idx === -1) return null;
    const [next] = remaining.splice(idx, 1);
    if (!next) return null;
    ordered.push(next);
    emitted.add(next.mutationId);
  }
  return ordered;
}

function isDocumentVersionMutatingOp(op: SyncMutationOp): boolean {
  return (
    op.op === "prose.patch" ||
    op.op === "outline.batch" ||
    (op.op === "object.patch" && op.entityType === "document") ||
    (op.op === "object.lifecycle" && op.entityType === "document")
  );
}

function isOptimisticLockedDocOp(op: SyncMutationOp): boolean {
  return (
    op.op === "prose.patch" ||
    (op.op === "object.patch" &&
      op.entityType === "document" &&
      op.expectedVersion !== undefined)
  );
}

function collectReadyPartitionHeads(
  byPartition: ReadonlyMap<string, readonly OutboxMutationRecord[]>,
  partitionCursors: Map<string, number>,
  exhaustedPartitions: Set<string>,
  versionMutatingPartitionsInBatch: ReadonlySet<string>,
  includedIds: ReadonlySet<string>,
  knownIds: ReadonlySet<string>,
  groupIndex: GroupIndex,
  now: number,
): Array<{ readonly partitionKey: string; readonly record: OutboxMutationRecord; readonly tier: SyncOpTier }> {
  const ready: Array<{ readonly partitionKey: string; readonly record: OutboxMutationRecord; readonly tier: SyncOpTier }> = [];
  for (const [partitionKey, items] of byPartition) {
    if (exhaustedPartitions.has(partitionKey)) continue;
    let cursor = partitionCursors.get(partitionKey) ?? 0;
    let head = items[cursor];
    while (head && includedIds.has(head.mutationId)) {
      cursor += 1;
      head = items[cursor];
    }
    partitionCursors.set(partitionKey, cursor);
    if (!head || head.status !== "pending" || head.nextRetryAt > now || (head.groupId && groupIndex.blockedGroupIds.has(head.groupId))) {
      exhaustedPartitions.add(partitionKey);
      continue;
    }
    if (
      !head.groupId &&
      versionMutatingPartitionsInBatch.has(partitionKey) &&
      isOptimisticLockedDocOp(head.op)
    ) {
      exhaustedPartitions.add(partitionKey);
      continue;
    }
    const depsSatisfied = head.dependsOn.every((depId) => !knownIds.has(depId) || includedIds.has(depId));
    if (depsSatisfied) ready.push({ partitionKey, record: head, tier: getOpTier(head.op) });
  }
  ready.sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : a.record.clientSeq - b.record.clientSeq));
  return ready;
}

/**
 * Packs eligible mutations into a causally ordered batch respecting partition head-of-line
 * isolation, `nextRetryAt <= now`, `dependsOn` satisfaction, atomic `groupId` grouping,
 * `(tier ASC, clientSeq ASC)` priority, and `maxItems` / `maxBytes` caps (always >= 1 item if eligible).
 */
export function packPushBatch(
  allMutations: readonly OutboxMutationRecord[],
  options: PackPushBatchOptions,
): OutboxMutationRecord[] {
  const maxItems = options.maxItems ?? SYNC_MAX_PUSH_BATCH_SIZE;
  const maxBytes = options.maxBytes ?? SYNC_MAX_BATCH_BYTES;

  const knownIds = new Set<string>(allMutations.map((m) => m.mutationId));
  const groupIndex = buildGroupIndex(allMutations, options.now);
  const byPartition = new Map<string, OutboxMutationRecord[]>();
  for (const m of allMutations) {
    const list = byPartition.get(m.partitionKey);
    if (list) list.push(m);
    else byPartition.set(m.partitionKey, [m]);
  }
  for (const list of byPartition.values()) list.sort((a, b) => a.clientSeq - b.clientSeq);

  const partitionCursors = new Map<string, number>();
  const exhaustedPartitions = new Set<string>();
  const versionMutatingPartitionsInBatch = new Set<string>();
  const batch: OutboxMutationRecord[] = [];
  const includedIds = new Set<string>();
  let currentBytes = REQUEST_ENVELOPE_OVERHEAD_BYTES;

  while (batch.length < maxItems) {
    const readyCandidates = collectReadyPartitionHeads(
      byPartition,
      partitionCursors,
      exhaustedPartitions,
      versionMutatingPartitionsInBatch,
      includedIds,
      knownIds,
      groupIndex,
      options.now,
    );
    if (readyCandidates.length === 0) break;

    let picked = false;
    for (const candidate of readyCandidates) {
      if (candidate.record.groupId) {
        const groupMembers = groupIndex.membersByGroup.get(candidate.record.groupId) ?? [];
        const groupBatch = canCommitAtomicGroup(
          groupMembers, byPartition, partitionCursors, includedIds, knownIds,
          maxItems - batch.length, maxBytes - currentBytes, batch.length === 0,
        );
        if (!groupBatch || groupBatch.length === 0) {
          exhaustedPartitions.add(candidate.partitionKey);
          continue;
        }
        for (const rec of groupBatch) {
          batch.push(rec);
          includedIds.add(rec.mutationId);
          if (isDocumentVersionMutatingOp(rec.op)) {
            versionMutatingPartitionsInBatch.add(rec.partitionKey);
          }
          currentBytes += measureRecordBytes(rec);
        }
        picked = true;
        break;
      }

      const itemBytes = measureRecordBytes(candidate.record);
      if (batch.length > 0 && currentBytes + itemBytes > maxBytes) {
        exhaustedPartitions.add(candidate.partitionKey);
        continue;
      }
      batch.push(candidate.record);
      includedIds.add(candidate.record.mutationId);
      if (isDocumentVersionMutatingOp(candidate.record.op)) {
        versionMutatingPartitionsInBatch.add(candidate.partitionKey);
      }
      currentBytes += itemBytes;
      partitionCursors.set(candidate.partitionKey, (partitionCursors.get(candidate.partitionKey) ?? 0) + 1);
      picked = true;
      break;
    }
    if (!picked) break;
  }

  return batch;
}

/**
 * Returns the first ready `groupId` atomic group that exceeds hard protocol caps
 * (`SYNC_MAX_PUSH_BATCH_SIZE` items or `SYNC_MAX_BATCH_BYTES` across >= 2 members)
 * so the push phase can dead-letter it atomically instead of splitting or starving.
 */
export function findOversizedAtomicGroup(
  allMutations: readonly OutboxMutationRecord[],
  now: number,
): OutboxMutationRecord[] | null {
  const knownIds = new Set<string>(allMutations.map((m) => m.mutationId));
  const { blockedGroupIds, membersByGroup } = buildGroupIndex(allMutations, now);
  for (const [groupId, members] of membersByGroup) {
    if (blockedGroupIds.has(groupId)) continue;
    const totalBytes = members.reduce((sum, r) => sum + measureRecordBytes(r), 0);
    const tooManyItems = members.length > SYNC_MAX_PUSH_BATCH_SIZE;
    const tooManyBytes =
      members.length > 1 && REQUEST_ENVELOPE_OVERHEAD_BYTES + totalBytes > SYNC_MAX_BATCH_BYTES;
    if (!tooManyItems && !tooManyBytes) continue;
    const ordered = topologicalSortGroup(members, knownIds, new Set());
    if (ordered) return ordered;
  }
  return null;
}
