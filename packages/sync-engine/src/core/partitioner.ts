import {
  CORE_ENTITY_TYPES,
  evaluateStagedUploadBudget,
  evaluateSyncPushRequestBudget,
  measureSyncPushHeaderBaseBytes,
  projectSyncOpForWire,
  resolveSyncOpMetadata,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_OP_NAMES,
  utf8ByteLength,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncOpTier,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";

export { utf8ByteLength, type SyncOpTier } from "@inkade/core";

export interface PackPushBatchOptions {
  readonly now: number;
  readonly maxItems?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly clientId?: string | undefined;
  readonly protocolVersion?: number | undefined;
}

export interface PushUnitFeasibilityOptions {
  readonly clientId?: string | undefined;
  readonly protocolVersion?: number | undefined;
}

export type PushUnitFeasibilityResult =
  | { readonly ok: true; readonly wireBytes: number }
  | {
      readonly ok: false;
      readonly reason:
        | "too_many_items"
        | "too_many_bytes"
        | "staged_blob_too_large"
        | "too_many_staged_blobs"
        | "principal_staged_bytes_exceeded"
        | "group_expanded_bytes_exceeded";
      readonly message: string;
    };

function getOpPrimaryEntityId(op: SyncMutationOp): string {
  return op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
}

function deriveUpsertPartitionKey(op: Extract<SyncMutationOp, { op: "object.upsert" }>): string {
  switch (op.entityType) {
    case CORE_ENTITY_TYPES.byKey.Document:
      return op.payload.dailyDate ? `daily:${op.payload.dailyDate}` : `doc:${op.entityId}`;
    case CORE_ENTITY_TYPES.byKey.ProjectMilestone:
      return `prj:${op.payload.projectId}`;
    case CORE_ENTITY_TYPES.byKey.DocumentAsset:
      return `doc:${op.payload.documentId}`;
    default:
      return `${op.entityType}:${op.entityId}`;
  }
}

function deriveLifecyclePartitionKey(
  op: Extract<SyncMutationOp, { op: "object.lifecycle" }>,
): string {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone) {
    return op.transitionParams?.projectId ? `prj:${op.transitionParams.projectId}` : `mls:${op.entityId}`;
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) {
    return op.transitionParams?.documentId ? `doc:${op.transitionParams.documentId}` : `ast:${op.entityId}`;
  }
  return `${op.entityType}:${op.entityId}`;
}

function deriveRelationPartitionKey(
  op: Extract<SyncMutationOp, { op: "relation.mutate" }>,
): string {
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityTag) {
    return `${op.targetType}:${op.targetId}:tag:${op.tagKey}`;
  }
  if (op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob) {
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
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      return deriveUpsertPartitionKey(op);
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      return deriveLifecyclePartitionKey(op);
    case SYNC_OP_NAMES.byKey.RelationMutate:
      return deriveRelationPartitionKey(op);
    case SYNC_OP_NAMES.byKey.DailyAppend:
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

interface MeasuredCandidate {
  readonly wireBytes: number;
  readonly stagedMarkdown: string | null;
  readonly stagedUtf8Bytes: number;
}

function measureCandidate(
  record: OutboxMutationRecord,
  cache: Map<string, MeasuredCandidate>,
): MeasuredCandidate {
  const cached = cache.get(record.mutationId);
  if (cached !== undefined) return cached;

  // Planning uses the fixed 64-char placeholder SHA (zero SHA-256 hashing / UTF-8 buffer alloc)
  // because wire byte length depends only on the 64-hex length; real digests are computed once per
  // distinct selected body in `prepareWireEnvelopes`.
  const projected = projectSyncOpForWire(record.op);
  const wireBytes = utf8ByteLength(
    JSON.stringify(toSyncMutationEnvelope({ ...record, op: projected.op })),
  );
  const measured: MeasuredCandidate = {
    wireBytes,
    stagedMarkdown: projected.stagedMarkdown,
    stagedUtf8Bytes: projected.stagedUtf8Bytes,
  };
  cache.set(record.mutationId, measured);
  return measured;
}

function assignPlanningKey(markdown: string, keyByMarkdown: Map<string, string>): string {
  const existing = keyByMarkdown.get(markdown);
  if (existing !== undefined) return existing;
  const next = `plan_${keyByMarkdown.size}`;
  keyByMarkdown.set(markdown, next);
  return next;
}

function collectStagedItems(
  records: readonly OutboxMutationRecord[],
  cache: Map<string, MeasuredCandidate>,
  keyByMarkdown: Map<string, string>,
  includeGroupId: boolean,
): Array<{
  readonly sha256: string;
  readonly byteLength: number;
  readonly groupId?: string | undefined;
}> {
  const items: Array<{
    readonly sha256: string;
    readonly byteLength: number;
    readonly groupId?: string | undefined;
  }> = [];
  for (const record of records) {
    const measured = measureCandidate(record, cache);
    if (measured.stagedMarkdown !== null && measured.stagedUtf8Bytes > 0) {
      items.push({
        sha256: assignPlanningKey(measured.stagedMarkdown, keyByMarkdown),
        byteLength: measured.stagedUtf8Bytes,
        ...(includeGroupId && typeof record.groupId === "string" && record.groupId.length > 0
          ? { groupId: record.groupId }
          : {}),
      });
    }
  }
  return items;
}

function computeNextBatchWireBytes(
  headerBaseBytes: number,
  currentItemCount: number,
  currentEnvelopesBytes: number,
  addedItemBytes: readonly number[],
): number {
  const nextCount = currentItemCount + addedItemBytes.length;
  let addedSum = 0;
  for (const size of addedItemBytes) addedSum += size;
  const separators = Math.max(0, nextCount - 1);
  return headerBaseBytes + currentEnvelopesBytes + addedSum + separators;
}

function canAddStagedItemsToBatch(
  batchStagedKeys: ReadonlyMap<string, number>,
  addedItems: readonly { readonly sha256: string; readonly byteLength: number }[],
  isAtomicGroup: boolean,
): boolean {
  if (addedItems.length === 0) return true;
  if (isAtomicGroup) {
    const groupCheck = evaluateStagedUploadBudget({ items: addedItems, isAtomicGroup: true });
    if (!groupCheck.ok) return false;
  }
  const combined: Array<{ readonly sha256: string; readonly byteLength: number }> = [];
  for (const [sha256, byteLength] of batchStagedKeys) {
    combined.push({ sha256, byteLength });
  }
  for (const item of addedItems) {
    combined.push(item);
  }
  return evaluateStagedUploadBudget({ items: combined, isAtomicGroup: false }).ok;
}

function describeStagedBudgetFailure(
  reason: Exclude<ReturnType<typeof evaluateStagedUploadBudget>, { readonly ok: true }>["reason"],
): string {
  switch (reason) {
    case "staged_blob_too_large":
      return "Staged document body exceeds maximum single-blob upload size (32 MiB)";
    case "too_many_staged_blobs":
      return "Push unit requires more than 64 distinct staged blobs in a single request";
    case "principal_staged_bytes_exceeded":
      return "Push unit exceeds 128 MiB of distinct staged uploads in a single request";
    case "group_expanded_bytes_exceeded":
      return "Atomic group exceeds 32 MiB expanded staged preparation budget";
  }
}

function evaluateRecordsWithCache(
  records: readonly OutboxMutationRecord[],
  cache: Map<string, MeasuredCandidate>,
  keyByMarkdown: Map<string, string>,
  mode: "single_unit" | "post_batch",
  options?: PushUnitFeasibilityOptions,
): PushUnitFeasibilityResult {
  if (records.length === 0) return { ok: true, wireBytes: 0 };
  const clientId = options?.clientId ?? records[0]?.clientId ?? "";
  const protocolVersion = options?.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION;
  const headerBaseBytes = measureSyncPushHeaderBaseBytes(clientId, protocolVersion);
  const itemSizes = records.map((record) => measureCandidate(record, cache).wireBytes);
  const wireBytes = computeNextBatchWireBytes(headerBaseBytes, 0, 0, itemSizes);
  const wireBudget = evaluateSyncPushRequestBudget({ mutationCount: records.length, wireBytes });
  if (!wireBudget.ok) {
    const message =
      wireBudget.reason === "too_many_items"
        ? `Atomic mutation group (${wireBudget.mutationCount} ops) exceeds maximum batch size (${wireBudget.maxItems})`
        : `Sync push unit (${wireBudget.wireBytes} bytes) exceeds hard wire limit (${wireBudget.maxBytes} bytes)`;
    return { ok: false, reason: wireBudget.reason, message };
  }
  const stagedItems = collectStagedItems(records, cache, keyByMarkdown, mode === "post_batch");
  const stagedBudget = evaluateStagedUploadBudget({
    items: stagedItems,
    isAtomicGroup: mode === "single_unit" && records.length > 1,
  });
  if (!stagedBudget.ok) {
    return {
      ok: false,
      reason: stagedBudget.reason,
      message: describeStagedBudgetFailure(stagedBudget.reason),
    };
  }
  return { ok: true, wireBytes };
}

/**
 * Checks whether a single mutation or complete atomic group is deterministically sendable
 * under exact post-wire-projection JSON UTF-8 limits and known staged upload budgets.
 */
export function evaluatePushUnitFeasibility(
  records: readonly OutboxMutationRecord[],
  options?: PushUnitFeasibilityOptions,
): PushUnitFeasibilityResult {
  return evaluateRecordsWithCache(records, new Map(), new Map(), "single_unit", options);
}

/**
 * Checks a frozen POST batch containing independent mutations and/or separate atomic groups:
 * sums wire bytes and distinct staged blob slots/bytes across the whole POST while enforcing
 * the 32 MiB expanded staged budget independently per non-empty `groupId`.
 */
export function evaluatePushBatchFeasibility(
  records: readonly OutboxMutationRecord[],
  options?: PushUnitFeasibilityOptions,
): PushUnitFeasibilityResult {
  return evaluateRecordsWithCache(records, new Map(), new Map(), "post_batch", options);
}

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

function canCommitAtomicGroup(args: {
  readonly members: readonly OutboxMutationRecord[];
  readonly byPartition: ReadonlyMap<string, readonly OutboxMutationRecord[]>;
  readonly partitionCursors: ReadonlyMap<string, number>;
  readonly includedIds: ReadonlySet<string>;
  readonly knownIds: ReadonlySet<string>;
  readonly cache: Map<string, MeasuredCandidate>;
  readonly keyByMarkdown: Map<string, string>;
  readonly headerBaseBytes: number;
  readonly currentEnvelopesBytes: number;
  readonly batchStagedKeys: ReadonlyMap<string, number>;
  readonly remainingSlots: number;
  readonly softMultiMaxBytes: number;
  readonly batchIsEmpty: boolean;
}): OutboxMutationRecord[] | null {
  const {
    members,
    byPartition,
    partitionCursors,
    includedIds,
    knownIds,
    cache,
    keyByMarkdown,
    headerBaseBytes,
    currentEnvelopesBytes,
    batchStagedKeys,
    remainingSlots,
    softMultiMaxBytes,
    batchIsEmpty,
  } = args;
  const pendingMembers = members.filter((m) => !includedIds.has(m.mutationId));
  if (pendingMembers.length === 0) return null;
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

  const itemSizes = ordered.map((record) => measureCandidate(record, cache).wireBytes);
  const currentCount = includedIds.size;
  const projectedWireBytes = computeNextBatchWireBytes(
    headerBaseBytes,
    currentCount,
    currentEnvelopesBytes,
    itemSizes,
  );
  if (!evaluateSyncPushRequestBudget({ mutationCount: currentCount + ordered.length, wireBytes: projectedWireBytes }).ok) {
    return null;
  }
  if (!batchIsEmpty && projectedWireBytes > softMultiMaxBytes) {
    return null;
  }
  const stagedItems = collectStagedItems(ordered, cache, keyByMarkdown, false);
  if (!canAddStagedItemsToBatch(batchStagedKeys, stagedItems, ordered.length > 1)) {
    return null;
  }
  return ordered;
}

function isVersionMutatingOp(op: SyncMutationOp): boolean {
  return (
    op.op === SYNC_OP_NAMES.byKey.ProsePatch ||
    op.op === SYNC_OP_NAMES.byKey.OutlineBatch ||
    op.op === SYNC_OP_NAMES.byKey.ObjectPatch ||
    op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle
  );
}

function isOptimisticLockedOp(op: SyncMutationOp): boolean {
  // Success of an earlier version-mutating op in this partition must be observed before
  // a follow-up optimistic-locked op is sent. Different units of one POST can fail independently.
  return (
    op.op === SYNC_OP_NAMES.byKey.OutlineBatch ||
    op.op === SYNC_OP_NAMES.byKey.ProsePatch ||
    ((op.op === SYNC_OP_NAMES.byKey.ObjectPatch || op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) &&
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
      isOptimisticLockedOp(head.op)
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

function commitMeasuredRecordsIntoBatch(args: {
  readonly records: readonly OutboxMutationRecord[];
  readonly batch: OutboxMutationRecord[];
  readonly includedIds: Set<string>;
  readonly versionMutatingPartitionsInBatch: Set<string>;
  readonly batchStagedKeys: Map<string, number>;
  readonly cache: Map<string, MeasuredCandidate>;
  readonly keyByMarkdown: Map<string, string>;
}): number {
  let addedEnvelopesBytes = 0;
  for (const rec of args.records) {
    const measured = measureCandidate(rec, args.cache);
    args.batch.push(rec);
    args.includedIds.add(rec.mutationId);
    if (isVersionMutatingOp(rec.op)) {
      args.versionMutatingPartitionsInBatch.add(rec.partitionKey);
    }
    addedEnvelopesBytes += measured.wireBytes;
    if (measured.stagedMarkdown !== null && measured.stagedUtf8Bytes > 0) {
      const planKey = assignPlanningKey(measured.stagedMarkdown, args.keyByMarkdown);
      if (!args.batchStagedKeys.has(planKey)) {
        args.batchStagedKeys.set(planKey, measured.stagedUtf8Bytes);
      }
    }
  }
  return addedEnvelopesBytes;
}

/**
 * Packs eligible mutations into a causally ordered batch respecting partition head-of-line
 * isolation, `nextRetryAt <= now`, `dependsOn` satisfaction, atomic `groupId` grouping,
 * `(tier ASC, clientSeq ASC)` priority, exact post-wire-projection compact JSON UTF-8 budgets
 * (512 KiB multi-op / 3 MiB solo / 100 items), and known staged upload slot/byte budgets.
 * Soft `maxItems`/`maxBytes` never split a legal atomic group, block a legal solo op, or raise hard caps.
 */
export function packPushBatch(
  allMutations: readonly OutboxMutationRecord[],
  options: PackPushBatchOptions,
): OutboxMutationRecord[] {
  const requestedMaxItems = options.maxItems ?? SYNC_MAX_PUSH_BATCH_SIZE;
  if (requestedMaxItems <= 0) return [];
  const effectiveMaxItems = Math.min(requestedMaxItems, SYNC_MAX_PUSH_BATCH_SIZE);
  const softMultiMaxBytes = Math.min(
    options.maxBytes ?? SYNC_MAX_BATCH_BYTES,
    SYNC_MAX_BATCH_BYTES,
  );
  const protocolVersion = options.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION;
  const fixedHeaderBaseBytes =
    options.clientId !== undefined
      ? measureSyncPushHeaderBaseBytes(options.clientId, protocolVersion)
      : null;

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
  const measureCache = new Map<string, MeasuredCandidate>();
  const keyByMarkdown = new Map<string, string>();
  const batchStagedKeys = new Map<string, number>();
  const batch: OutboxMutationRecord[] = [];
  const includedIds = new Set<string>();
  let currentEnvelopesBytes = 0;
  let activeHeaderBaseBytes = fixedHeaderBaseBytes;

  while (batch.length < effectiveMaxItems) {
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
      const headerBaseBytes =
        activeHeaderBaseBytes ??
        measureSyncPushHeaderBaseBytes(candidate.record.clientId, protocolVersion);
      if (candidate.record.groupId) {
        const groupMembers = groupIndex.membersByGroup.get(candidate.record.groupId) ?? [];
        const groupBatch = canCommitAtomicGroup({
          members: groupMembers,
          byPartition,
          partitionCursors,
          includedIds,
          knownIds,
          cache: measureCache,
          keyByMarkdown,
          headerBaseBytes,
          currentEnvelopesBytes,
          batchStagedKeys,
          remainingSlots: effectiveMaxItems - batch.length,
          softMultiMaxBytes,
          batchIsEmpty: batch.length === 0,
        });
        if (!groupBatch || groupBatch.length === 0) {
          exhaustedPartitions.add(candidate.partitionKey);
          continue;
        }
        activeHeaderBaseBytes = headerBaseBytes;
        currentEnvelopesBytes += commitMeasuredRecordsIntoBatch({
          records: groupBatch,
          batch,
          includedIds,
          versionMutatingPartitionsInBatch,
          batchStagedKeys,
          cache: measureCache,
          keyByMarkdown,
        });
        picked = true;
        break;
      }

      const measured = measureCandidate(candidate.record, measureCache);
      const projectedWireBytes = computeNextBatchWireBytes(
        headerBaseBytes,
        batch.length,
        currentEnvelopesBytes,
        [measured.wireBytes],
      );
      if (!evaluateSyncPushRequestBudget({ mutationCount: batch.length + 1, wireBytes: projectedWireBytes }).ok) {
        exhaustedPartitions.add(candidate.partitionKey);
        continue;
      }
      if (batch.length > 0 && projectedWireBytes > softMultiMaxBytes) {
        exhaustedPartitions.add(candidate.partitionKey);
        continue;
      }
      const stagedItems =
        measured.stagedMarkdown !== null && measured.stagedUtf8Bytes > 0
          ? [
              {
                sha256: assignPlanningKey(measured.stagedMarkdown, keyByMarkdown),
                byteLength: measured.stagedUtf8Bytes,
              },
            ]
          : [];
      if (!canAddStagedItemsToBatch(batchStagedKeys, stagedItems, false)) {
        exhaustedPartitions.add(candidate.partitionKey);
        continue;
      }

      activeHeaderBaseBytes = headerBaseBytes;
      currentEnvelopesBytes += commitMeasuredRecordsIntoBatch({
        records: [candidate.record],
        batch,
        includedIds,
        versionMutatingPartitionsInBatch,
        batchStagedKeys,
        cache: measureCache,
        keyByMarkdown,
      });
      partitionCursors.set(candidate.partitionKey, (partitionCursors.get(candidate.partitionKey) ?? 0) + 1);
      picked = true;
      break;
    }
    if (!picked) break;
  }

  return batch;
}

/**
 * Returns the first ready unsendable unit (atomic group or standalone mutation) whose projected
 * wire envelope or staged upload plan exceeds hard protocol limits.
 */
export function findOversizedPushUnit(
  allMutations: readonly OutboxMutationRecord[],
  now: number,
  options?: PushUnitFeasibilityOptions,
): { readonly records: OutboxMutationRecord[]; readonly reason: string; readonly message: string } | null {
  const knownIds = new Set<string>(allMutations.map((m) => m.mutationId));
  const { blockedGroupIds, membersByGroup } = buildGroupIndex(allMutations, now);
  const cache = new Map<string, MeasuredCandidate>();
  const keyByMarkdown = new Map<string, string>();

  for (const [groupId, members] of membersByGroup) {
    if (blockedGroupIds.has(groupId)) continue;
    const feasibility = evaluateRecordsWithCache(members, cache, keyByMarkdown, "single_unit", options);
    if (feasibility.ok) continue;
    const ordered = topologicalSortGroup(members, knownIds, new Set());
    return {
      records: ordered ?? [...members].sort((a, b) => a.clientSeq - b.clientSeq),
      reason: feasibility.reason,
      message: feasibility.message,
    };
  }

  const standalone = [...allMutations]
    .filter((m) => !m.groupId && m.status === "pending" && m.nextRetryAt <= now)
    .sort((a, b) => a.clientSeq - b.clientSeq);
  for (const record of standalone) {
    const feasibility = evaluateRecordsWithCache([record], cache, keyByMarkdown, "single_unit", options);
    if (!feasibility.ok) {
      return { records: [record], reason: feasibility.reason, message: feasibility.message };
    }
  }
  return null;
}
