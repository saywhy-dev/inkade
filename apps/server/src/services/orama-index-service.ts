import { insertMultiple, removeMultiple } from "@orama/orama";
import type { DocumentId, EntityRef, WorkspaceId } from "@inkade/core";
import {
  createChunkOramaDb,
  executeOramaChunkSearch,
  formatOramaEntityKey,
  toOramaDocShape,
  type BufferedOramaWrite,
  type ExecuteOramaSearchParams,
  type OramaBucket,
  type OramaBucketSlot,
  type OramaChunkEntry,
  type OramaChunkHit,
  type OramaDocShape,
} from "./semantic/orama-schema.ts";

export type { OramaChunkEntry, OramaChunkHit };

const MAX_ORAMA_SLOT_COUNT = 16;

/**
 * Pure-TS `@orama/orama` hybrid BM25 + dense vector index partitioned by
 * `(workspaceId, modelKey, dimensions)`. Works cleanly across OS platforms with zero native extensions.
 */
export class OramaIndexService {
  private readonly slots = new Map<string, OramaBucketSlot>();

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
  ): OramaBucket {
    const dim = Math.max(1, Math.floor(dimensions));
    return {
      key: this.bucketKey(workspaceId, modelKey, dim),
      workspaceId,
      modelKey,
      dimensions: dim,
      db: createChunkOramaDb(dim),
      entityChunkIds: new Map<string, string[]>(),
      hydrated: false,
    };
  }

  private getOrCreateSlot(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
  ): OramaBucketSlot {
    const dim = Math.max(1, Math.floor(dimensions));
    const key = this.bucketKey(workspaceId, modelKey, dim);
    const existing = this.slots.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    const slot: OramaBucketSlot = {
      key,
      workspaceId,
      modelKey,
      dimensions: dim,
      liveBucket: null,
      opTail: Promise.resolve(),
      rebuildTail: Promise.resolve(),
      activeRebuildBuffers: new Set<BufferedOramaWrite[]>(),
      lastUsedAt: Date.now(),
    };
    this.slots.set(key, slot);
    this.evictColdSlots(key);
    return slot;
  }

  private evictColdSlots(protectedKey: string): void {
    while (this.slots.size > MAX_ORAMA_SLOT_COUNT) {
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

  private evictSupersededModelSlots(workspaceId: WorkspaceId, modelKey: string): void {
    for (const [key, slot] of this.slots) {
      if (slot.workspaceId === workspaceId && slot.modelKey !== modelKey) {
        this.slots.delete(key);
      }
    }
  }

  private runOnSlotOpTail<T>(slot: OramaBucketSlot, fn: () => Promise<T>): Promise<T> {
    const next = slot.opTail.then(fn, fn);
    slot.opTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private runOnSlotRebuildTail<T>(slot: OramaBucketSlot, fn: () => Promise<T>): Promise<T> {
    const next = slot.rebuildTail.then(fn, fn);
    slot.rebuildTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async removeEntityFromBucket(bucket: OramaBucket, entityKey: string): Promise<void> {
    const oldIds = bucket.entityChunkIds.get(entityKey);
    if (oldIds && oldIds.length > 0) {
      await removeMultiple(bucket.db, oldIds);
      bucket.entityChunkIds.delete(entityKey);
    }
  }

  private async applyUpsertToBucket(
    bucket: OramaBucket,
    entityKey: string,
    entries: readonly OramaChunkEntry[],
  ): Promise<void> {
    await this.removeEntityFromBucket(bucket, entityKey);
    const valid = entries.filter((e) => e.vector.length === bucket.dimensions);
    if (valid.length > 0) {
      const docs = valid.map(toOramaDocShape);
      await insertMultiple(bucket.db, docs, 100);
      bucket.entityChunkIds.set(
        entityKey,
        valid.map((e) => e.chunk.id),
      );
    }
  }

  isBucketHydrated(workspaceId: WorkspaceId, modelKey: string, dimensions: number): boolean {
    const key = this.bucketKey(workspaceId, modelKey, dimensions);
    return this.slots.get(key)?.liveBucket?.hydrated ?? false;
  }

  hasAnyHydratedForModel(workspaceId: WorkspaceId, modelKey: string): boolean {
    const prefix = `${workspaceId}::${modelKey}::`;
    for (const [key, slot] of this.slots) {
      if (key.startsWith(prefix) && slot.liveBucket?.hydrated) {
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
    entries: readonly OramaChunkEntry[],
  ): Promise<void> {
    const slot = this.getOrCreateSlot(workspaceId, modelKey, dimensions);
    this.evictSupersededModelSlots(workspaceId, modelKey);
    await this.runOnSlotRebuildTail(slot, async () => {
      const writeBuffer: BufferedOramaWrite[] = [];
      slot.activeRebuildBuffers.add(writeBuffer);
      try {
        const stagingBucket = this.createEmptyBucket(workspaceId, modelKey, slot.dimensions);
        const valid = entries.filter((e) => e.vector.length === stagingBucket.dimensions);
        if (valid.length > 0) {
          const docs: OramaDocShape[] = valid.map(toOramaDocShape);
          await insertMultiple(stagingBucket.db, docs, 250);
          for (const e of valid) {
            const entityKey = formatOramaEntityKey(e.chunk.entityType, e.chunk.entityId);
            const list = stagingBucket.entityChunkIds.get(entityKey);
            if (list) list.push(e.chunk.id);
            else stagingBucket.entityChunkIds.set(entityKey, [e.chunk.id]);
          }
        }

        await this.runOnSlotOpTail(slot, async () => {
          while (writeBuffer.length > 0) {
            const batch = writeBuffer.splice(0, writeBuffer.length);
            for (const op of batch) {
              if (op.type === "remove") {
                await this.removeEntityFromBucket(stagingBucket, op.entityKey);
              } else {
                await this.applyUpsertToBucket(stagingBucket, op.entityKey, op.entries ?? []);
              }
            }
          }
          stagingBucket.hydrated = true;
          slot.liveBucket = stagingBucket;
          slot.activeRebuildBuffers.delete(writeBuffer);
        });
      } finally {
        slot.activeRebuildBuffers.delete(writeBuffer);
      }
    });
  }

  async upsertEntityEntries(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    target: EntityRef,
    entries: readonly OramaChunkEntry[],
  ): Promise<void> {
    const entityKey = formatOramaEntityKey(target.entityType, target.entityId);
    const dim = Math.max(1, Math.floor(dimensions));
    const staleSlotTasks: Promise<void>[] = [];
    for (const slot of this.slots.values()) {
      if (
        slot.workspaceId === workspaceId &&
        slot.modelKey === modelKey &&
        slot.dimensions !== dim
      ) {
        staleSlotTasks.push(this.removeFromSlot(slot, entityKey));
      }
    }
    if (staleSlotTasks.length > 0) {
      await Promise.all(staleSlotTasks);
    }

    const slot = this.getOrCreateSlot(workspaceId, modelKey, dim);
    await this.runOnSlotOpTail(slot, async () => {
      for (const buffer of slot.activeRebuildBuffers) {
        buffer.push({ type: "upsert", entityKey, entries });
      }
      const bucket =
        slot.liveBucket ??
        (slot.liveBucket = this.createEmptyBucket(workspaceId, modelKey, dim));
      await this.applyUpsertToBucket(bucket, entityKey, entries);
    });
  }

  upsertDocumentEntries(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    docId: DocumentId,
    entries: readonly OramaChunkEntry[],
  ): Promise<void> {
    return this.upsertEntityEntries(
      workspaceId,
      modelKey,
      dimensions,
      { entityType: "document", entityId: docId },
      entries,
    );
  }

  private async removeFromSlot(slot: OramaBucketSlot, entityKey: string): Promise<void> {
    await this.runOnSlotOpTail(slot, async () => {
      for (const buffer of slot.activeRebuildBuffers) {
        buffer.push({ type: "remove", entityKey });
      }
      if (slot.liveBucket) {
        await this.removeEntityFromBucket(slot.liveBucket, entityKey);
      }
    });
  }

  async removeEntity(workspaceId: WorkspaceId, target: EntityRef): Promise<void> {
    const entityKey = formatOramaEntityKey(target.entityType, target.entityId);
    const tasks: Promise<void>[] = [];
    for (const slot of this.slots.values()) {
      if (slot.workspaceId === workspaceId) {
        tasks.push(this.removeFromSlot(slot, entityKey));
      }
    }
    await Promise.all(tasks);
  }

  removeDocument(workspaceId: WorkspaceId, docId: DocumentId): Promise<void> {
    return this.removeEntity(workspaceId, { entityType: "document", entityId: docId });
  }

  async searchChunks(
    params: ExecuteOramaSearchParams & {
      readonly workspaceId: WorkspaceId;
      readonly modelKey: string;
      readonly dimensions: number;
    },
  ): Promise<readonly OramaChunkHit[]> {
    if (params.authorizedEntityKeys.length === 0) {
      return [];
    }

    const slot = this.slots.get(
      this.bucketKey(params.workspaceId, params.modelKey, params.dimensions),
    );
    if (!slot) {
      return [];
    }
    slot.lastUsedAt = Date.now();

    return this.runOnSlotOpTail(slot, async () => {
      const bucket = slot.liveBucket;
      if (!bucket) return [];
      return executeOramaChunkSearch(bucket, params);
    });
  }
}
