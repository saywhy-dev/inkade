import {
  CORE_ENTITY_TYPES,
  type DocumentId,
  type EntityRef,
  type WorkspaceId,
} from "@inkade/core";
import {
  compareScoredEntries,
  compileSearchFilters,
  computeGuardedCosine,
  computeVectorMagnitude,
  deduplicateValidEntries,
  DEFAULT_MAX_VECTOR_SLOTS,
  DEFAULT_VECTOR_INDEX_BUDGET_BYTES,
  DEGRADED_RECOVERY_RATIO,
  deleteEntryFromBucket,
  estimateVectorEntryBytes,
  formatVectorEntityKey,
  getOrBuildBucketSnapshot,
  invalidateBucketSnapshot,
  matchesCompiledFilters,
  MAX_VECTOR_SEARCH_LIMIT,
  REBUILD_BATCH_SIZE,
  REMOVE_BATCH_SIZE,
  SEARCH_YIELD_INTERVAL,
  setEntryInBucket,
  toStoredVectorEntry,
  toVectorChunkHit,
  VECTOR_INDEX_FIXED_OVERHEAD_BYTES,
  VECTOR_MIN_COSINE_SIMILARITY,
  yieldToEventLoop,
  type CompactVectorBucket,
  type CompactVectorIndexOptions,
  type DegradedVectorSlotInfo,
  type ExecuteVectorSearchParams,
  type StoredVectorEntry,
  type VectorChunkEntry,
  type VectorChunkHit,
  type VectorChunkMeta,
  type VectorIndexStats,
} from "./compact-vector-bucket.ts";

export {
  computeGuardedCosine,
  computeVectorMagnitude,
  DEGRADED_RECOVERY_RATIO,
  estimateVectorEntryBytes,
  formatVectorEntityKey,
  MAX_VECTOR_SEARCH_LIMIT,
  VECTOR_INDEX_FIXED_OVERHEAD_BYTES,
  VECTOR_MIN_COSINE_SIMILARITY,
  type CompactVectorIndexOptions,
  type DegradedVectorSlotInfo,
  type ExecuteVectorSearchParams,
  type VectorChunkEntry,
  type VectorChunkHit,
  type VectorChunkMeta,
  type VectorIndexStats,
};

interface BufferedVectorWrite {
  readonly type: "upsert" | "remove";
  readonly entityKey: string;
  readonly entries?: readonly VectorChunkEntry[] | undefined;
}

interface CompactVectorSlot {
  readonly key: string;
  readonly workspaceId: WorkspaceId;
  readonly modelKey: string;
  readonly dimensions: number;
  liveBucket: CompactVectorBucket | null;
  opTail: Promise<void>;
  rebuildTail: Promise<void>;
  readonly activeRebuildBuffers: Set<BufferedVectorWrite[]>;
  stagingBytes: number;
  overBudgetDegraded: boolean;
  degradedReason: string | null;
  degradedEstimatedBytes: number;
  lastUsedAt: number;
}

/**
 * Compact typed-array dense vector index partitioned by `(workspaceId, modelKey, dimensions)`.
 * Fulltext search runs solely in SQLite FTS5; this index preserves atomic bucket snapshots,
 * `opTail`/`rebuildTail` replay, bidirectional chunk ownership, global byte/chunk LRU eviction,
 * and sticky `overBudgetDegraded` hysteresis.
 */
export class CompactVectorIndex {
  private readonly slots = new Map<string, CompactVectorSlot>();
  readonly maxBudgetBytes: number;
  private readonly maxTotalChunks: number;
  private readonly maxSlots: number;
  private readonly recoveryRatio: number;

  constructor(options?: CompactVectorIndexOptions) {
    this.maxBudgetBytes = Math.max(
      1,
      Math.floor(options?.maxBudgetBytes ?? DEFAULT_VECTOR_INDEX_BUDGET_BYTES),
    );
    this.maxTotalChunks =
      options?.maxTotalChunks !== undefined
        ? Math.max(1, Math.floor(options.maxTotalChunks))
        : Number.POSITIVE_INFINITY;
    this.maxSlots = Math.max(1, Math.floor(options?.maxSlots ?? DEFAULT_MAX_VECTOR_SLOTS));
    const ratio = options?.recoveryRatio ?? DEGRADED_RECOVERY_RATIO;
    this.recoveryRatio = Number.isFinite(ratio) && ratio > 0 && ratio <= 1 ? ratio : DEGRADED_RECOVERY_RATIO;
  }

  getTotalIndexedChunks(): number {
    let total = 0;
    for (const slot of this.slots.values()) {
      total += slot.liveBucket?.chunkIdToEntityKey.size ?? 0;
    }
    return total;
  }

  getTotalEstimatedBytes(): number {
    let total = 0;
    for (const slot of this.slots.values()) {
      total += (slot.liveBucket?.estBytes ?? 0) + slot.stagingBytes;
    }
    return total;
  }

  /**
   * Projects the post-swap memory total across all slots: a slot rebuilding concurrently counts
   * only its final generation (staging once populated, otherwise its retained live bucket), never
   * both generations at once.
   */
  private getProjectedTotalEstimatedBytes(
    overrideSlotKey?: string,
    overrideBytes?: number,
  ): number {
    let total = 0;
    for (const slot of this.slots.values()) {
      if (slot.key === overrideSlotKey) {
        total += overrideBytes ?? 0;
      } else if (slot.activeRebuildBuffers.size > 0) {
        total +=
          slot.stagingBytes > 0 ? slot.stagingBytes : (slot.liveBucket?.estBytes ?? 0);
      } else {
        total += slot.liveBucket?.estBytes ?? 0;
      }
    }
    return total;
  }

  getStats(): VectorIndexStats {
    let chunks = 0;
    let estBytes = 0;
    const degradedReasons: string[] = [];
    for (const slot of this.slots.values()) {
      chunks += slot.liveBucket?.chunkIdToEntityKey.size ?? 0;
      estBytes += (slot.liveBucket?.estBytes ?? 0) + slot.stagingBytes;
      if (slot.overBudgetDegraded) {
        degradedReasons.push(`${slot.key}:${slot.degradedReason ?? "over_budget"}`);
      }
    }
    return {
      slots: this.slots.size,
      chunks,
      estBytes,
      maxBytes: this.maxBudgetBytes,
      degradedCount: degradedReasons.length,
      degradedReasons,
    };
  }

  private bucketKey(workspaceId: WorkspaceId, modelKey: string, dimensions: number): string {
    return `${workspaceId}::${modelKey}::${Math.max(1, Math.floor(dimensions))}`;
  }

  clearAll(): void {
    this.slots.clear();
  }

  private createEmptyBucket(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
  ): CompactVectorBucket {
    const dim = Math.max(1, Math.floor(dimensions));
    return {
      key: this.bucketKey(workspaceId, modelKey, dim),
      workspaceId,
      modelKey,
      dimensions: dim,
      entriesByChunkId: new Map<string, StoredVectorEntry>(),
      entityChunkIds: new Map<string, string[]>(),
      chunkIdToEntityKey: new Map<string, string>(),
      estBytes: 0,
      epoch: 0,
      snapshot: Object.freeze([]),
      hydrated: false,
    };
  }

  private getOrCreateSlot(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
  ): CompactVectorSlot {
    const dim = Math.max(1, Math.floor(dimensions));
    const key = this.bucketKey(workspaceId, modelKey, dim);
    const existing = this.slots.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    const slot: CompactVectorSlot = {
      key,
      workspaceId,
      modelKey,
      dimensions: dim,
      liveBucket: null,
      opTail: Promise.resolve(),
      rebuildTail: Promise.resolve(),
      activeRebuildBuffers: new Set<BufferedVectorWrite[]>(),
      stagingBytes: 0,
      overBudgetDegraded: false,
      degradedReason: null,
      degradedEstimatedBytes: 0,
      lastUsedAt: Date.now(),
    };
    this.slots.set(key, slot);
    this.evictColdSlots(key);
    return slot;
  }

  private evictColdSlots(protectedKey: string): void {
    while (this.slots.size > this.maxSlots) {
      let oldestKey: string | null = null;
      let oldestUsedAt = Number.POSITIVE_INFINITY;
      for (const [key, slot] of this.slots) {
        if (key === protectedKey) continue;
        if (slot.lastUsedAt < oldestUsedAt) {
          oldestUsedAt = slot.lastUsedAt;
          oldestKey = key;
        }
      }
      if (oldestKey === null) return;
      this.slots.delete(oldestKey);
    }
  }

  private markSlotDegraded(slot: CompactVectorSlot, reason: string, estimatedBytes: number): void {
    slot.overBudgetDegraded = true;
    slot.degradedReason = reason;
    slot.degradedEstimatedBytes = Math.max(0, Math.floor(estimatedBytes));
    slot.liveBucket = null;
    slot.stagingBytes = 0;
  }

  markOverBudgetDegraded(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    reason: string,
    estimatedBytes: number,
  ): void {
    const slot = this.getOrCreateSlot(workspaceId, modelKey, dimensions);
    this.evictSupersededModelSlots(workspaceId, modelKey);
    this.markSlotDegraded(slot, reason, estimatedBytes);
  }

  isOverBudgetDegraded(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
  ): boolean {
    const slot = this.slots.get(this.bucketKey(workspaceId, modelKey, dimensions));
    return slot?.overBudgetDegraded ?? false;
  }

  getDegradedSlotsForWorkspace(workspaceId: WorkspaceId): readonly DegradedVectorSlotInfo[] {
    const results: DegradedVectorSlotInfo[] = [];
    for (const slot of this.slots.values()) {
      if (slot.workspaceId === workspaceId && slot.overBudgetDegraded) {
        results.push({
          key: slot.key,
          workspaceId: slot.workspaceId,
          modelKey: slot.modelKey,
          dimensions: slot.dimensions,
          reason: slot.degradedReason ?? "over_budget",
          estimatedBytes: slot.degradedEstimatedBytes,
        });
      }
    }
    return results;
  }

  resetDegradedForReindex(
    workspaceId: WorkspaceId,
    modelKey?: string,
    dimensions?: number,
  ): void {
    for (const slot of this.slots.values()) {
      if (slot.workspaceId !== workspaceId) continue;
      if (modelKey !== undefined && slot.modelKey !== modelKey) continue;
      if (dimensions !== undefined && slot.dimensions !== Math.max(1, Math.floor(dimensions))) continue;
      slot.overBudgetDegraded = false;
      slot.degradedReason = null;
      slot.degradedEstimatedBytes = 0;
    }
  }

  reconcileDegradedBudget(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    currentEstimatedBytes: number,
  ): boolean {
    const slot = this.slots.get(this.bucketKey(workspaceId, modelKey, dimensions));
    if (!slot || !slot.overBudgetDegraded) return false;
    slot.degradedEstimatedBytes = Math.max(0, Math.floor(currentEstimatedBytes));
    const recoveryThresholdBytes = Math.floor(this.maxBudgetBytes * this.recoveryRatio);
    if (slot.degradedEstimatedBytes <= recoveryThresholdBytes) {
      slot.overBudgetDegraded = false;
      slot.degradedReason = null;
      return true;
    }
    return false;
  }

  private async enforceGlobalBudget(
    protectedSlot: CompactVectorSlot,
    protectedBucket: CompactVectorBucket | null,
  ): Promise<boolean> {
    while (
      this.getTotalIndexedChunks() > this.maxTotalChunks ||
      this.getProjectedTotalEstimatedBytes() > this.maxBudgetBytes
    ) {
      let oldestKey: string | null = null;
      let oldestUsedAt = Number.POSITIVE_INFINITY;
      for (const [key, slot] of this.slots) {
        if (
          key === protectedSlot.key ||
          !slot.liveBucket ||
          slot.liveBucket.chunkIdToEntityKey.size === 0
        ) {
          continue;
        }
        if (slot.lastUsedAt < oldestUsedAt) {
          oldestUsedAt = slot.lastUsedAt;
          oldestKey = key;
        }
      }
      if (oldestKey !== null) {
        this.slots.delete(oldestKey);
        continue;
      }

      const totalBytes = this.getProjectedTotalEstimatedBytes();
      if (totalBytes > this.maxBudgetBytes) {
        if (protectedBucket && (protectedBucket.estBytes > this.maxBudgetBytes || totalBytes > this.maxBudgetBytes)) {
          this.markSlotDegraded(protectedSlot, "write_over_budget", totalBytes);
          return false;
        }
        break;
      }

      if (!protectedBucket || protectedBucket.entityChunkIds.size === 0) {
        break;
      }
      const oldestEntity = protectedBucket.entityChunkIds.keys().next();
      if (oldestEntity.done) break;
      await this.removeEntityFromBucket(protectedBucket, oldestEntity.value);
    }
    return true;
  }

  private evictSupersededModelSlots(workspaceId: WorkspaceId, modelKey: string): void {
    for (const [key, slot] of this.slots) {
      if (slot.workspaceId === workspaceId && slot.modelKey !== modelKey) {
        this.slots.delete(key);
      }
    }
  }

  private runOnSlotOpTail<T>(slot: CompactVectorSlot, fn: () => Promise<T>): Promise<T> {
    const next = slot.opTail.then(fn, fn);
    slot.opTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private runOnSlotRebuildTail<T>(slot: CompactVectorSlot, fn: () => Promise<T>): Promise<T> {
    const next = slot.rebuildTail.then(fn, fn);
    slot.rebuildTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async removeEntityFromBucket(
    bucket: CompactVectorBucket,
    entityKey: string,
  ): Promise<void> {
    const oldIds = bucket.entityChunkIds.get(entityKey);
    if (!oldIds || oldIds.length === 0) return;
    bucket.entityChunkIds.delete(entityKey);
    invalidateBucketSnapshot(bucket);

    for (let offset = 0; offset < oldIds.length; offset += REMOVE_BATCH_SIZE) {
      const end = Math.min(offset + REMOVE_BATCH_SIZE, oldIds.length);
      for (let i = offset; i < end; i += 1) {
        const id = oldIds[i]!;
        if (bucket.chunkIdToEntityKey.get(id) === entityKey) {
          bucket.chunkIdToEntityKey.delete(id);
          deleteEntryFromBucket(bucket, id);
        }
      }
      if (end < oldIds.length) {
        invalidateBucketSnapshot(bucket);
        await yieldToEventLoop();
      }
    }
    invalidateBucketSnapshot(bucket);
  }

  private detachConflictingChunkOwners(
    bucket: CompactVectorBucket,
    entityKey: string,
    entries: readonly VectorChunkEntry[],
  ): string[] {
    const staleIds: string[] = [];
    for (const entry of entries) {
      const id = entry.chunk.id;
      const owner = bucket.chunkIdToEntityKey.get(id);
      if (!owner || owner === entityKey) continue;
      staleIds.push(id);
      bucket.chunkIdToEntityKey.delete(id);
      const ownerIds = bucket.entityChunkIds.get(owner);
      if (!ownerIds) continue;
      const filtered = ownerIds.filter((existingId) => existingId !== id);
      if (filtered.length > 0) bucket.entityChunkIds.set(owner, filtered);
      else bucket.entityChunkIds.delete(owner);
    }
    return staleIds;
  }

  private applyUpsertToBucket(
    bucket: CompactVectorBucket,
    entityKey: string,
    entries: readonly VectorChunkEntry[],
  ): void {
    const valid = deduplicateValidEntries(entries, bucket.dimensions);
    const docs = valid.map(toStoredVectorEntry);
    const oldIds = bucket.entityChunkIds.get(entityKey);
    const conflictingIds =
      valid.length > 0 ? this.detachConflictingChunkOwners(bucket, entityKey, valid) : [];

    // Update ownership maps, remove stale/conflicting vectors, and insert replacement vectors in
    // one unbroken synchronous turn (zero `await`) so concurrent `searchChunks` readers never see
    // a missing or partially updated entity.
    if (oldIds && oldIds.length > 0) {
      bucket.entityChunkIds.delete(entityKey);
      for (const id of oldIds) {
        if (bucket.chunkIdToEntityKey.get(id) === entityKey) {
          bucket.chunkIdToEntityKey.delete(id);
          deleteEntryFromBucket(bucket, id);
        }
      }
    }
    for (const id of conflictingIds) {
      deleteEntryFromBucket(bucket, id);
    }
    if (docs.length === 0) {
      invalidateBucketSnapshot(bucket);
      return;
    }

    const insertedIds: string[] = [];
    try {
      for (const doc of docs) {
        setEntryInBucket(bucket, doc);
        insertedIds.push(doc.id);
        bucket.chunkIdToEntityKey.set(doc.id, entityKey);
      }
    } finally {
      if (insertedIds.length > 0) {
        bucket.entityChunkIds.set(entityKey, insertedIds);
      } else {
        bucket.entityChunkIds.delete(entityKey);
      }
      invalidateBucketSnapshot(bucket);
    }
  }

  isBucketHydrated(workspaceId: WorkspaceId, modelKey: string, dimensions: number): boolean {
    const slot = this.slots.get(this.bucketKey(workspaceId, modelKey, dimensions));
    return !slot?.overBudgetDegraded && (slot?.liveBucket?.hydrated ?? false);
  }

  hasAnyHydratedForModel(workspaceId: WorkspaceId, modelKey: string): boolean {
    const prefix = `${workspaceId}::${modelKey}::`;
    for (const [key, slot] of this.slots) {
      if (key.startsWith(prefix) && !slot.overBudgetDegraded && slot.liveBucket?.hydrated) {
        return true;
      }
    }
    return false;
  }

  getActiveDimensionsForModel(workspaceId: WorkspaceId, modelKey: string): number | null {
    const prefix = `${workspaceId}::${modelKey}::`;
    for (const [key, slot] of this.slots) {
      if (key.startsWith(prefix) && slot.liveBucket?.hydrated) {
        return slot.dimensions;
      }
    }
    return null;
  }

  async replaceWorkspaceIndex(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    entries: readonly VectorChunkEntry[],
  ): Promise<boolean> {
    const slot = this.getOrCreateSlot(workspaceId, modelKey, dimensions);
    this.evictSupersededModelSlots(workspaceId, modelKey);
    if (slot.overBudgetDegraded) return false;

    return this.runOnSlotRebuildTail(slot, async () => {
      if (this.slots.get(slot.key) !== slot || slot.overBudgetDegraded) return false;

      const valid = deduplicateValidEntries(entries, slot.dimensions);
      const quickEstimatedBytes = valid.reduce(
        (sum, entry) => sum + estimateVectorEntryBytes(entry.vector.length * 4),
        0,
      );
      if (quickEstimatedBytes > this.maxBudgetBytes) {
        this.markSlotDegraded(slot, "rebuild_over_budget", quickEstimatedBytes);
        return false;
      }

      const writeBuffer: BufferedVectorWrite[] = [];
      slot.activeRebuildBuffers.add(writeBuffer);
      try {
        const stagingBucket = this.createEmptyBucket(workspaceId, modelKey, slot.dimensions);
        for (let offset = 0; offset < valid.length; offset += REBUILD_BATCH_SIZE) {
          const batchEntries = valid.slice(offset, offset + REBUILD_BATCH_SIZE);
          for (const entry of batchEntries) {
            const stored = toStoredVectorEntry(entry);
            setEntryInBucket(stagingBucket, stored);
            stagingBucket.chunkIdToEntityKey.set(stored.id, stored.entityKey);
            const list = stagingBucket.entityChunkIds.get(stored.entityKey);
            if (list) list.push(stored.id);
            else stagingBucket.entityChunkIds.set(stored.entityKey, [stored.id]);
          }
          slot.stagingBytes = stagingBucket.estBytes;
          // Project every slot's final generation so a concurrent rebuild elsewhere does not
          // double-count old live + new staging and degrade a healthy slot.
          const projectedTotalBytes = this.getProjectedTotalEstimatedBytes(
            slot.key,
            stagingBucket.estBytes,
          );
          if (
            stagingBucket.estBytes > this.maxBudgetBytes ||
            projectedTotalBytes > this.maxBudgetBytes
          ) {
            this.markSlotDegraded(
              slot,
              "rebuild_over_budget",
              Math.max(stagingBucket.estBytes, projectedTotalBytes),
            );
            return false;
          }
          await yieldToEventLoop();
        }
        invalidateBucketSnapshot(stagingBucket);

        return await this.runOnSlotOpTail(slot, async () => {
          if (this.slots.get(slot.key) !== slot || slot.overBudgetDegraded) return false;
          while (writeBuffer.length > 0) {
            const batch = writeBuffer.splice(0, writeBuffer.length);
            for (const op of batch) {
              if (op.type === "remove") {
                await this.removeEntityFromBucket(stagingBucket, op.entityKey);
              } else {
                this.applyUpsertToBucket(stagingBucket, op.entityKey, op.entries ?? []);
              }
            }
            slot.stagingBytes = stagingBucket.estBytes;
          }
          const projectedTotalBytes = this.getProjectedTotalEstimatedBytes(
            slot.key,
            stagingBucket.estBytes,
          );
          if (
            stagingBucket.estBytes > this.maxBudgetBytes ||
            projectedTotalBytes > this.maxBudgetBytes
          ) {
            this.markSlotDegraded(
              slot,
              "rebuild_over_budget",
              Math.max(stagingBucket.estBytes, projectedTotalBytes),
            );
            return false;
          }
          stagingBucket.hydrated = true;
          slot.liveBucket = stagingBucket;
          slot.stagingBytes = 0;
          slot.activeRebuildBuffers.delete(writeBuffer);
          return this.enforceGlobalBudget(slot, stagingBucket);
        });
      } finally {
        slot.stagingBytes = 0;
        slot.activeRebuildBuffers.delete(writeBuffer);
      }
    });
  }

  private async evictEntityFromOtherDimensionSlots(
    workspaceId: WorkspaceId,
    modelKey: string,
    activeDimensions: number,
    entityKey: string,
  ): Promise<void> {
    const staleSlotTasks: Promise<void>[] = [];
    for (const slot of this.slots.values()) {
      if (
        slot.workspaceId === workspaceId &&
        slot.modelKey === modelKey &&
        slot.dimensions !== activeDimensions
      ) {
        staleSlotTasks.push(this.removeFromSlot(slot, entityKey));
      }
    }
    await Promise.all(staleSlotTasks);
  }

  async upsertEntityEntries(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    target: EntityRef,
    entries: readonly VectorChunkEntry[],
  ): Promise<void> {
    const entityKey = formatVectorEntityKey(target.entityType, target.entityId);
    const dim = Math.max(1, Math.floor(dimensions));
    await this.evictEntityFromOtherDimensionSlots(workspaceId, modelKey, dim, entityKey);

    const existingSlot = this.slots.get(this.bucketKey(workspaceId, modelKey, dim));
    if (existingSlot?.overBudgetDegraded) {
      return;
    }

    const slot = this.getOrCreateSlot(workspaceId, modelKey, dim);
    await this.runOnSlotOpTail(slot, async () => {
      if (this.slots.get(slot.key) !== slot || slot.overBudgetDegraded) return;
      for (const buffer of slot.activeRebuildBuffers) {
        buffer.push({ type: "upsert", entityKey, entries });
      }
      const bucket =
        slot.liveBucket ??
        (slot.liveBucket = this.createEmptyBucket(workspaceId, modelKey, dim));
      this.applyUpsertToBucket(bucket, entityKey, entries);
      // While a rebuild owns a staging generation, the live bucket is transient; the post-swap
      // enforceGlobalBudget pass converges final-generation budget instead of double-counting.
      if (slot.activeRebuildBuffers.size === 0) {
        await this.enforceGlobalBudget(slot, bucket);
      }
    });
  }

  /**
   * Updates memory only when the target bucket is already hydrated or actively rebuilding and not
   * degraded. Avoids materializing unhydrated shadow buckets during write-heavy ingestion.
   */
  async upsertEntityEntriesIfActive(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    target: EntityRef,
    entries: readonly VectorChunkEntry[],
  ): Promise<boolean> {
    const entityKey = formatVectorEntityKey(target.entityType, target.entityId);
    const dim = Math.max(1, Math.floor(dimensions));
    await this.evictEntityFromOtherDimensionSlots(workspaceId, modelKey, dim, entityKey);

    const slot = this.slots.get(this.bucketKey(workspaceId, modelKey, dim));
    if (
      !slot ||
      slot.overBudgetDegraded ||
      (!slot.liveBucket?.hydrated && slot.activeRebuildBuffers.size === 0)
    ) {
      return false;
    }
    slot.lastUsedAt = Date.now();
    return this.runOnSlotOpTail(slot, async () => {
      if (this.slots.get(slot.key) !== slot || slot.overBudgetDegraded) {
        return false;
      }
      const hasRebuild = slot.activeRebuildBuffers.size > 0;
      const isHydrated = slot.liveBucket?.hydrated === true;
      if (!hasRebuild && !isHydrated) {
        return false;
      }
      for (const buffer of slot.activeRebuildBuffers) {
        buffer.push({ type: "upsert", entityKey, entries });
      }
      if (slot.liveBucket?.hydrated) {
        this.applyUpsertToBucket(slot.liveBucket, entityKey, entries);
        if (!hasRebuild) {
          return this.enforceGlobalBudget(slot, slot.liveBucket);
        }
        return true;
      }
      return true;
    });
  }

  upsertDocumentEntries(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    docId: DocumentId,
    entries: readonly VectorChunkEntry[],
  ): Promise<void> {
    return this.upsertEntityEntries(
      workspaceId,
      modelKey,
      dimensions,
      { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId },
      entries,
    );
  }

  private async removeFromSlot(slot: CompactVectorSlot, entityKey: string): Promise<void> {
    await this.runOnSlotOpTail(slot, async () => {
      if (slot.overBudgetDegraded) return;
      for (const buffer of slot.activeRebuildBuffers) {
        buffer.push({ type: "remove", entityKey });
      }
      if (slot.liveBucket) {
        await this.removeEntityFromBucket(slot.liveBucket, entityKey);
      }
    });
  }

  async removeEntity(workspaceId: WorkspaceId, target: EntityRef): Promise<void> {
    const entityKey = formatVectorEntityKey(target.entityType, target.entityId);
    const tasks: Promise<void>[] = [];
    for (const slot of this.slots.values()) {
      if (slot.workspaceId === workspaceId) {
        tasks.push(this.removeFromSlot(slot, entityKey));
      }
    }
    await Promise.all(tasks);
  }

  removeDocument(workspaceId: WorkspaceId, docId: DocumentId): Promise<void> {
    return this.removeEntity(workspaceId, {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: docId,
    });
  }

  async searchChunks(
    params: ExecuteVectorSearchParams & {
      readonly workspaceId: WorkspaceId;
      readonly modelKey: string;
      readonly dimensions: number;
    },
  ): Promise<readonly VectorChunkHit[]> {
    if (params.authorizedEntityKeys.length === 0) {
      return [];
    }

    const slot = this.slots.get(
      this.bucketKey(params.workspaceId, params.modelKey, params.dimensions),
    );
    const bucket = slot?.liveBucket;
    if (
      !slot ||
      slot.overBudgetDegraded ||
      !bucket ||
      bucket.entityChunkIds.size === 0 ||
      params.queryVector.length !== bucket.dimensions
    ) {
      return [];
    }

    const queryMag = computeVectorMagnitude(params.queryVector);
    if (queryMag <= 0) {
      return [];
    }

    const filters = compileSearchFilters(params);
    if (!filters) {
      return [];
    }
    slot.lastUsedAt = Date.now();
    // Read an immutable snapshot so yielding scans never expose half-updated entity state.
    const snapshot = getOrBuildBucketSnapshot(bucket);
    const startEpoch = bucket.epoch;
    const scored: Array<{ readonly entry: StoredVectorEntry; readonly score: number }> = [];

    for (let i = 0; i < snapshot.length; i += 1) {
      if (i > 0 && i % SEARCH_YIELD_INTERVAL === 0) {
        await yieldToEventLoop();
        // `snapshot` is immutable; continuing over it preserves a consistent view even if
        // `bucket.epoch !== startEpoch` due to concurrent writes committed while yielding.
        void startEpoch;
      }
      const entry = snapshot[i]!;
      if (!matchesCompiledFilters(entry, filters)) continue;
      const score = computeGuardedCosine(
        params.queryVector,
        queryMag,
        entry.vector,
        entry.magnitude,
      );
      if (score >= VECTOR_MIN_COSINE_SIMILARITY) {
        scored.push({ entry, score });
      }
    }

    scored.sort(compareScoredEntries);
    const limit = Math.max(1, Math.min(Math.floor(params.limit), MAX_VECTOR_SEARCH_LIMIT));
    return scored.slice(0, limit).map(({ entry, score }) => toVectorChunkHit(entry, score));
  }
}
