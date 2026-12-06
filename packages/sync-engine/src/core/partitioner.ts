import {
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  type DocumentId,
  type SpaceId,
  type SyncMutationEnvelope,
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types.ts";

const textEncoder = new TextEncoder();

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
      return 4;
  }
}

function addDocumentCreateDeps(
  deps: Set<string>,
  documentId: DocumentId,
  existingMutations: readonly OutboxMutationRecord[],
): void {
  for (const m of existingMutations) {
    if (m.op.kind === "document.create" && m.op.entityId === documentId) {
      deps.add(m.mutationId);
    }
  }
}

function addSpaceDeps(
  deps: Set<string>,
  spaceId: SpaceId,
  existingMutations: readonly OutboxMutationRecord[],
  includeSchemas: boolean,
): void {
  for (const m of existingMutations) {
    if (m.op.kind === "space.upsert" && m.op.entityId === spaceId) {
      deps.add(m.mutationId);
    }
    if (
      includeSchemas &&
      m.op.kind === "space_property_schema.upsert" &&
      m.op.spaceId === spaceId
    ) {
      deps.add(m.mutationId);
    }
  }
}

function addOutlineMirrorAndTargetDocDeps(
  deps: Set<string>,
  op: Extract<SyncMutationOp, { kind: "outline.batch" }>,
  existingMutations: readonly OutboxMutationRecord[],
): void {
  const mirrorNodeIds = new Set<string>();
  for (const subOp of op.operations) {
    if (subOp.documentId) {
      addDocumentCreateDeps(deps, subOp.documentId, existingMutations);
    }
    if (subOp.op === "update" && subOp.rolledOverToDocId) {
      addDocumentCreateDeps(deps, subOp.rolledOverToDocId, existingMutations);
    }
    if ((subOp.op === "create" || subOp.op === "update") && subOp.mirrorOfNodeId) {
      mirrorNodeIds.add(subOp.mirrorOfNodeId);
    }
  }
  if (mirrorNodeIds.size === 0) return;

  for (const m of existingMutations) {
    if (m.op.kind === "outline.batch") {
      const createsMirror = m.op.operations.some(
        (sub) => sub.op === "create" && sub.id !== undefined && mirrorNodeIds.has(sub.id),
      );
      if (createsMirror) {
        deps.add(m.mutationId);
        addDocumentCreateDeps(deps, m.op.entityId, existingMutations);
        for (const sub of m.op.operations) {
          if (sub.op === "create" && sub.id && mirrorNodeIds.has(sub.id) && sub.documentId) {
            addDocumentCreateDeps(deps, sub.documentId, existingMutations);
          }
        }
      }
    } else if (m.op.kind === "daily.append" && mirrorNodeIds.has(m.op.nodeId)) {
      deps.add(m.mutationId);
      for (const docMut of existingMutations) {
        if (
          docMut.op.kind === "document.create" &&
          (docMut.op.dailyDate ?? docMut.op.input.dailyDate) === m.op.date
        ) {
          deps.add(docMut.mutationId);
        }
      }
    }
  }
}

export interface DeriveDependenciesOptions {
  readonly excludeMutationId?: string | undefined;
  readonly maxClientSeq?: number | undefined;
}

/**
 * Automatically computes causal `dependsOn` mutation IDs against existing unsettled outbox records.
 */
export function deriveMutationDependencies(
  op: SyncMutationOp,
  existingMutations: readonly OutboxMutationRecord[],
  excludeOrOptions?: string | DeriveDependenciesOptions,
): readonly string[] {
  const opts: DeriveDependenciesOptions =
    typeof excludeOrOptions === "string"
      ? { excludeMutationId: excludeOrOptions }
      : (excludeOrOptions ?? {});
  const candidates = existingMutations.filter((m) => {
    if (opts.excludeMutationId !== undefined && m.mutationId === opts.excludeMutationId) {
      return false;
    }
    if (opts.maxClientSeq !== undefined && m.clientSeq >= opts.maxClientSeq) {
      return false;
    }
    return true;
  });
  const deps = new Set<string>();

  switch (op.kind) {
    case "document.create": {
      addSpaceDeps(deps, op.input.spaceId, candidates, true);
      break;
    }
    case "document.patch_meta": {
      addDocumentCreateDeps(deps, op.entityId, candidates);
      if (op.patch.spaceId !== undefined) {
        addSpaceDeps(deps, op.patch.spaceId, candidates, true);
      }
      break;
    }
    case "document.update_content":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch": {
      addDocumentCreateDeps(deps, op.entityId, candidates);
      break;
    }
    case "outline.batch": {
      addDocumentCreateDeps(deps, op.entityId, candidates);
      addOutlineMirrorAndTargetDocDeps(deps, op, candidates);
      break;
    }
    case "highlight.create": {
      addDocumentCreateDeps(deps, op.documentId, candidates);
      break;
    }
    case "highlight.patch":
    case "highlight.delete": {
      addDocumentCreateDeps(deps, op.documentId, candidates);
      for (const m of candidates) {
        if (m.op.kind === "highlight.create" && m.op.entityId === op.entityId) {
          deps.add(m.mutationId);
        }
      }
      break;
    }
    case "highlight_comment.create": {
      addDocumentCreateDeps(deps, op.documentId, candidates);
      for (const m of candidates) {
        if (m.op.kind === "highlight.create" && m.op.entityId === op.highlightId) {
          deps.add(m.mutationId);
        }
      }
      break;
    }
    case "highlight_comment.delete": {
      addDocumentCreateDeps(deps, op.documentId, candidates);
      for (const m of candidates) {
        if (m.op.kind === "highlight_comment.create" && m.op.entityId === op.entityId) {
          deps.add(m.mutationId);
        }
      }
      break;
    }
    case "pdf_annotation.upsert": {
      addDocumentCreateDeps(deps, op.documentId, candidates);
      break;
    }
    case "pdf_annotation.delete": {
      addDocumentCreateDeps(deps, op.documentId, candidates);
      for (const m of candidates) {
        if (m.op.kind === "pdf_annotation.upsert" && m.op.entityId === op.entityId) {
          deps.add(m.mutationId);
        }
      }
      break;
    }
    case "space.upsert": {
      const parentId = op.input.parentId;
      if (parentId !== undefined && parentId !== null && parentId !== op.entityId) {
        addSpaceDeps(deps, parentId, candidates, false);
      }
      break;
    }
    case "space.archive":
    case "space.delete": {
      for (const m of candidates) {
        if (m.op.kind === "space.upsert" && m.op.entityId === op.entityId) {
          deps.add(m.mutationId);
        }
      }
      break;
    }
    case "space_property_schema.upsert": {
      if (op.spaceId !== undefined) {
        addSpaceDeps(deps, op.spaceId, candidates, false);
      }
      if (op.templateId !== undefined) {
        for (const m of candidates) {
          if (m.op.kind === "document_template.upsert" && m.op.entityId === op.templateId) {
            deps.add(m.mutationId);
          }
        }
      }
      break;
    }
    case "saved_view.upsert": {
      const spaceId = op.input.filter?.spaceId;
      if (spaceId !== undefined) {
        addSpaceDeps(deps, spaceId, candidates, false);
      }
      const taskSpaceId = op.input.filter?.taskFilter?.spaceId;
      if (taskSpaceId !== undefined) {
        addSpaceDeps(deps, taskSpaceId, candidates, false);
      }
      break;
    }
    case "document_template.upsert":
    case "document_template.delete":
    case "saved_view.delete":
    case "daily.append":
    case "preferences.patch":
      break;
  }

  return [...deps];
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
  return textEncoder.encode(text).byteLength;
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
