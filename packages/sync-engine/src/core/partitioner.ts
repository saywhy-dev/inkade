import {
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  type SyncMutationEnvelope,
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { utf8Length } from "./utf8.ts";

export type SyncOpTier = 1 | 2 | 3 | 4;

export interface PackPushBatchOptions {
  readonly now: number;
  readonly maxItems?: number | undefined;
  readonly maxBytes?: number | undefined;
}

const STATIC_PARTITION_KEYS: Partial<Record<SyncMutationOp["kind"], string>> = {
  "space.upsert": "topo:spaces",
  "space.archive": "topo:spaces",
  "space.delete": "topo:spaces",
  "preferences.patch": "prefs:self",
};

const ENTITY_ID_PARTITION_PREFIX: Partial<Record<SyncMutationOp["kind"], string>> = {
  "document.update_content": "doc",
  "document.patch_meta": "doc",
  "document.trash": "doc",
  "document.restore": "doc",
  "outline.batch": "doc",
  "workflow_state.upsert": "wf",
  "workflow_state.delete": "wf",
  "project.create": "prj",
  "project.update": "prj",
  "project.delete": "prj",
  "task.create": "tsk",
  "task.update": "tsk",
  "task.delete": "tsk",
  "entity_comment.create": "cmt",
  "entity_comment.update": "cmt",
  "entity_comment.delete": "cmt",
  "entity_link.create": "lnk",
  "entity_link.update": "lnk",
  "entity_link.delete": "lnk",
  "entity_property_schema.upsert": "eps",
  "entity_property_schema.delete": "eps",
  "document_template.upsert": "tpl",
  "document_template.delete": "tpl",
  "saved_view.upsert": "view",
  "saved_view.delete": "view",
  "tag.upsert_meta": "tag",
};

/**
 * Derives the aggregate-root partition key for a sync mutation so related mutations
 * serialize per aggregate without blocking unrelated entities or partitions.
 */
export function derivePartitionKey(op: SyncMutationOp): string {
  const staticKey = STATIC_PARTITION_KEYS[op.kind];
  if (staticKey !== undefined) return staticKey;

  const prefix = ENTITY_ID_PARTITION_PREFIX[op.kind];
  if (prefix !== undefined) return `${prefix}:${op.entityId}`;

  switch (op.kind) {
    case "document.create": {
      const dailyDate = op.dailyDate ?? op.input.dailyDate;
      return dailyDate ? `daily:${dailyDate}` : `doc:${op.entityId}`;
    }
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      return `doc:${op.documentId}`;
    case "daily.append":
      return `daily:${op.date}`;
    case "project_milestone.upsert":
    case "project_milestone.delete":
      return `prj:${op.projectId}`;
    case "tag.attach":
    case "tag.detach":
      return `${op.targetType}:${op.targetId}:tag:${op.tagKey}`;
    case "attachment.bind_entity":
    case "attachment.unbind_entity":
      return `${op.targetType}:${op.targetId}:att:${op.attachmentId}`;
    default:
      return `${op.kind}:${op.entityId}`;
  }
}

const OP_TIERS: { readonly [K in SyncMutationOp["kind"]]: SyncOpTier } = {
  "space.upsert": 1,
  "space.archive": 1,
  "space.delete": 1,
  "workflow_state.upsert": 1,
  "workflow_state.delete": 1,
  "entity_property_schema.upsert": 2,
  "entity_property_schema.delete": 2,
  "document_template.upsert": 2,
  "document_template.delete": 2,
  "project.create": 2,
  "project_milestone.upsert": 2,
  "tag.upsert_meta": 2,
  "document.create": 3,
  "daily.append": 3,
  "task.create": 3,
  "project.update": 3,
  "project.delete": 3,
  "project_milestone.delete": 3,
  "document.update_content": 4,
  "document.patch_meta": 4,
  "document.trash": 4,
  "document.restore": 4,
  "outline.batch": 4,
  "task.update": 4,
  "task.delete": 4,
  "entity_comment.create": 4,
  "entity_comment.update": 4,
  "entity_comment.delete": 4,
  "entity_link.create": 4,
  "entity_link.update": 4,
  "entity_link.delete": 4,
  "tag.attach": 4,
  "tag.detach": 4,
  "attachment.bind_entity": 4,
  "attachment.unbind_entity": 4,
  "saved_view.upsert": 4,
  "saved_view.delete": 4,
  "preferences.patch": 4,
  "pdf_annotation.upsert": 4,
  "pdf_annotation.delete": 4,
};

/**
 * Returns the causal dependency tier (1 = topology/workflows, 2 = templates/projects, 3 = roots, 4 = children/edits).
 */
export function getOpTier(op: SyncMutationOp): SyncOpTier {
  return OP_TIERS[op.kind];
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

function collectReadyPartitionHeads(
  byPartition: ReadonlyMap<string, readonly OutboxMutationRecord[]>,
  partitionCursors: Map<string, number>,
  exhaustedPartitions: Set<string>,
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
  const batch: OutboxMutationRecord[] = [];
  const includedIds = new Set<string>();
  let currentBytes = REQUEST_ENVELOPE_OVERHEAD_BYTES;

  while (batch.length < maxItems) {
    const readyCandidates = collectReadyPartitionHeads(
      byPartition, partitionCursors, exhaustedPartitions, includedIds, knownIds, groupIndex, options.now,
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
