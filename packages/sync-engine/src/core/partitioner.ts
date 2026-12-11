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

/**
 * Derives the aggregate-root partition key for a sync mutation so related mutations
 * serialize per aggregate without blocking unrelated documents/partitions.
 */
export function derivePartitionKey(op: SyncMutationOp): string {
  switch (op.kind) {
    case "document.create": {
      const dailyDate = op.dailyDate ?? op.input.dailyDate;
      if (dailyDate && dailyDate.length > 0) {
        return `daily:${dailyDate}`;
      }
      if (op.singletonKind === "tasks_inbox") {
        return "singleton:tasks_inbox";
      }
      return `doc:${op.entityId}`;
    }
    case "document.update_content":
    case "document.patch_meta":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
    case "outline.batch":
      return `doc:${op.entityId}`;
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
    case "highlight_comment.create":
    case "highlight_comment.delete":
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      return `doc:${op.documentId}`;
    case "daily.append":
      return `daily:${op.date}`;
    case "space.upsert":
    case "space.archive":
    case "space.delete":
    case "space_property_schema.upsert":
      return "topo:spaces";
    case "document_template.upsert":
    case "document_template.delete":
      return `tpl:${op.entityId}`;
    case "saved_view.upsert":
    case "saved_view.delete":
      return `view:${op.entityId}`;
    case "preferences.patch":
      return "prefs:self";
    case "tag.upsert_meta":
      return `tag:${op.entityId}`;
    case "attachment.bind_document":
      return `doc:${op.documentId}`;
  }
}

/**
 * Returns the causal dependency tier (1 = topology, 2 = templates, 3 = doc creates, 4 = child ops).
 */
export function getOpTier(op: SyncMutationOp): SyncOpTier {
  switch (op.kind) {
    case "space.upsert":
    case "space.archive":
    case "space.delete":
    case "space_property_schema.upsert":
      return 1;
    case "document_template.upsert":
    case "document_template.delete":
      return 2;
    case "document.create":
    case "daily.append":
      return 3;
    case "document.update_content":
    case "document.patch_meta":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
    case "outline.batch":
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
    case "highlight_comment.create":
    case "highlight_comment.delete":
    case "saved_view.upsert":
    case "saved_view.delete":
    case "preferences.patch":
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
    case "tag.upsert_meta":
    case "attachment.bind_document":
      return 4;
  }
}

/**
 * Converts an outbox mutation record into the wire `SyncMutationEnvelope` sent to `/sync/push`.
 */
export function toSyncMutationEnvelope(record: OutboxMutationRecord): SyncMutationEnvelope {
  const hasDerived =
    typeof record.derivedFromMutationId === "string" && record.derivedFromMutationId.length > 0;
  return {
    mutationId: record.mutationId,
    clientId: record.clientId,
    clientSeq: record.clientSeq,
    partitionKey: record.partitionKey,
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

/**
 * Packs eligible mutations into a causally ordered batch respecting partition head-of-line
 * isolation, `nextRetryAt <= now`, `dependsOn` satisfaction, `(tier ASC, clientSeq ASC)` priority,
 * per-partition FIFO, and `maxItems` / `maxBytes` caps (always packing >= 1 item if eligible).
 */
export function packPushBatch(
  allMutations: readonly OutboxMutationRecord[],
  options: PackPushBatchOptions,
): OutboxMutationRecord[] {
  const maxItems = options.maxItems ?? SYNC_MAX_PUSH_BATCH_SIZE;
  const maxBytes = options.maxBytes ?? SYNC_MAX_BATCH_BYTES;
  if (maxItems <= 0 || allMutations.length === 0) {
    return [];
  }

  const knownIds = new Set<string>(allMutations.map((m) => m.mutationId));
  const byPartition = new Map<string, OutboxMutationRecord[]>();
  for (const m of allMutations) {
    const list = byPartition.get(m.partitionKey);
    if (list) {
      list.push(m);
    } else {
      byPartition.set(m.partitionKey, [m]);
    }
  }
  for (const list of byPartition.values()) {
    list.sort((a, b) => a.clientSeq - b.clientSeq);
  }

  const partitionCursors = new Map<string, number>();
  const exhaustedPartitions = new Set<string>();
  for (const [key] of byPartition) {
    partitionCursors.set(key, 0);
  }

  const batch: OutboxMutationRecord[] = [];
  const includedIds = new Set<string>();
  let currentBytes = REQUEST_ENVELOPE_OVERHEAD_BYTES;

  while (batch.length < maxItems) {
    const readyCandidates: Array<{
      readonly partitionKey: string;
      readonly record: OutboxMutationRecord;
      readonly tier: SyncOpTier;
    }> = [];

    for (const [partitionKey, items] of byPartition) {
      if (exhaustedPartitions.has(partitionKey)) continue;
      const cursor = partitionCursors.get(partitionKey) ?? 0;
      const head = items[cursor];
      if (!head) {
        exhaustedPartitions.add(partitionKey);
        continue;
      }
      // Head-of-line blocking: paused/conflicted/blocked/backoff head blocks only its own partition.
      if (head.status !== "pending" || head.nextRetryAt > options.now) {
        exhaustedPartitions.add(partitionKey);
        continue;
      }
      const depsSatisfied = head.dependsOn.every(
        (depId) => !knownIds.has(depId) || includedIds.has(depId),
      );
      if (!depsSatisfied) {
        continue;
      }
      readyCandidates.push({
        partitionKey,
        record: head,
        tier: getOpTier(head.op),
      });
    }

    if (readyCandidates.length === 0) {
      break;
    }

    readyCandidates.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.record.clientSeq - b.record.clientSeq;
    });

    let picked = false;
    for (const candidate of readyCandidates) {
      const itemBytes = utf8ByteLength(JSON.stringify(toSyncMutationEnvelope(candidate.record))) + 1;
      if (batch.length > 0 && currentBytes + itemBytes > maxBytes) {
        exhaustedPartitions.add(candidate.partitionKey);
        continue;
      }
      batch.push(candidate.record);
      includedIds.add(candidate.record.mutationId);
      currentBytes += itemBytes;
      partitionCursors.set(
        candidate.partitionKey,
        (partitionCursors.get(candidate.partitionKey) ?? 0) + 1,
      );
      picked = true;
      break;
    }

    if (!picked) {
      break;
    }
  }

  return batch;
}
