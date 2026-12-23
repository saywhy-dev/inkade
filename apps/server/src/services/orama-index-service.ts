import { insert, insertMultiple, remove, removeMultiple } from "@orama/orama";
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
import { CORE_ENTITY_TYPES } from "@inkade/core";

export type { OramaChunkEntry, OramaChunkHit };

const MAX_ORAMA_SLOT_COUNT = 16;
const DEFAULT_MAX_ORAMA_TOTAL_CHUNKS = 50_000;
const ORAMA_REBUILD_BATCH_SIZE = 25;
const ORAMA_REMOVE_BATCH_SIZE = 20;

export interface OramaIndexServiceOptions {
  readonly maxTotalChunks?: number | undefined;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function assertSyncOramaResult<T>(result: T | Promise<T>, label: string): T {
  if (result instanceof Promise) {
    throw new Error(`Expected synchronous Orama ${label} on hookless vector index`);
  }
  return result;
}

function isDocumentAlreadyExistsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("DOCUMENT_ALREADY_EXISTS") || msg.includes("already exists");
}

function deduplicateValidEntries(
  entries: readonly OramaChunkEntry[],
  dimensions: number,
): OramaChunkEntry[] {
  const byId = new Map<string, OramaChunkEntry>();
  for (const entry of entries) {
    if (entry.vector.length !== dimensions) continue;
    byId.set(entry.chunk.id, entry);
  }
  return [...byId.values()];
}

/**
 * Pure-TS `@orama/orama` dense vector index partitioned by `(workspaceId, modelKey, dimensions)`.
 * Fulltext search runs solely in SQLite FTS5; this index enforces bounded slot count and a global
 * LRU chunk budget.
 */
export class OramaIndexService {
  private readonly slots = new Map<string, OramaBucketSlot>();
  private readonly maxTotalChunks: number;

  constructor(options?: OramaIndexServiceOptions) {
    this.maxTotalChunks = Math.max(
      1,
      Math.floor(options?.maxTotalChunks ?? DEFAULT_MAX_ORAMA_TOTAL_CHUNKS),
    );
  }

  getTotalIndexedChunks(): number {
    let total = 0;
    for (const slot of this.slots.values()) {
      total += slot.liveBucket?.chunkIdToEntityKey.size ?? 0;
    }
    return total;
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
  ): OramaBucket {
    const dim = Math.max(1, Math.floor(dimensions));
    return {
      key: this.bucketKey(workspaceId, modelKey, dim),
      workspaceId,
      modelKey,
      dimensions: dim,
      db: createChunkOramaDb(dim),
      entityChunkIds: new Map<string, string[]>(),
      chunkIdToEntityKey: new Map<string, string>(),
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

  private async enforceGlobalChunkBudget(
    protectedKey: string,
    protectedBucket: OramaBucket | null,
  ): Promise<void> {
    while (this.getTotalIndexedChunks() > this.maxTotalChunks) {
      let oldestKey: string | null = null;
      let oldestUsedAt = Number.POSITIVE_INFINITY;
      for (const [key, slot] of this.slots) {
        if (key === protectedKey || !slot.liveBucket || slot.liveBucket.chunkIdToEntityKey.size === 0) {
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
      if (!protectedBucket || protectedBucket.entityChunkIds.size === 0) {
        break;
      }
      const oldestEntity = protectedBucket.entityChunkIds.keys().next();
      if (oldestEntity.done) break;
      await this.removeEntityFromBucket(protectedBucket, oldestEntity.value);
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
    if (!oldIds || oldIds.length === 0) return;
    bucket.entityChunkIds.delete(entityKey);
    for (const id of oldIds) {
      if (bucket.chunkIdToEntityKey.get(id) === entityKey) {
        bucket.chunkIdToEntityKey.delete(id);
      }
    }
    for (let offset = 0; offset < oldIds.length; offset += ORAMA_REMOVE_BATCH_SIZE) {
      const batch = oldIds.slice(offset, offset + ORAMA_REMOVE_BATCH_SIZE);
      await removeMultiple(bucket.db, batch);
      await yieldToEventLoop();
    }
  }

  private detachConflictingChunkOwners(
    bucket: OramaBucket,
    entityKey: string,
    entries: readonly OramaChunkEntry[],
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

  private async insertBatchRecoveringDuplicates(
    bucket: OramaBucket,
    docs: readonly OramaDocShape[],
  ): Promise<void> {
    try {
      await insertMultiple(bucket.db, [...docs], docs.length);
    } catch (err) {
      if (!isDocumentAlreadyExistsError(err)) throw err;
      // Recover from any pre-existing orphaned chunk ID inside Orama without losing batch atomicity.
      await removeMultiple(
        bucket.db,
        docs.map((doc) => doc.id),
      );
      await insertMultiple(bucket.db, [...docs], docs.length);
    }
  }

  private insertDocRecoveringDuplicateSync(bucket: OramaBucket, doc: OramaDocShape): void {
    try {
      assertSyncOramaResult(insert(bucket.db, doc), "insert");
    } catch (err) {
      if (!isDocumentAlreadyExistsError(err)) throw err;
      // Recover from any pre-existing orphaned chunk ID inside Orama synchronously.
      assertSyncOramaResult(remove(bucket.db, doc.id), "remove");
      assertSyncOramaResult(insert(bucket.db, doc), "insert");
    }
  }

  private applyUpsertToBucket(
    bucket: OramaBucket,
    entityKey: string,
    entries: readonly OramaChunkEntry[],
  ): void {
    const valid = deduplicateValidEntries(entries, bucket.dimensions);
    const oldIds = bucket.entityChunkIds.get(entityKey);
    const conflictingIds =
      valid.length > 0 ? this.detachConflictingChunkOwners(bucket, entityKey, valid) : [];
    const docs = valid.map(toOramaDocShape);

    // Clear ownership maps, remove stale/conflicting vectors, and insert replacement vectors in
    // one unbroken synchronous turn (zero `await` / `yieldToEventLoop`) so concurrent `searchChunks`
    // reads against `slot.liveBucket` never observe a missing or partially updated entity.
    if (oldIds && oldIds.length > 0) {
      bucket.entityChunkIds.delete(entityKey);
      for (const id of oldIds) {
        if (bucket.chunkIdToEntityKey.get(id) === entityKey) {
          bucket.chunkIdToEntityKey.delete(id);
        }
        assertSyncOramaResult(remove(bucket.db, id), "remove");
      }
    }
    for (const id of conflictingIds) {
      assertSyncOramaResult(remove(bucket.db, id), "remove");
    }
    if (docs.length === 0) return;

    const insertedIds: string[] = [];
    try {
      for (const doc of docs) {
        this.insertDocRecoveringDuplicateSync(bucket, doc);
        insertedIds.push(doc.id);
        bucket.chunkIdToEntityKey.set(doc.id, entityKey);
      }
    } finally {
      if (insertedIds.length > 0) {
        bucket.entityChunkIds.set(entityKey, insertedIds);
      } else {
        bucket.entityChunkIds.delete(entityKey);
      }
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
        const valid = deduplicateValidEntries(entries, stagingBucket.dimensions);
        const docs: OramaDocShape[] = valid.map(toOramaDocShape);
        for (let offset = 0; offset < docs.length; offset += ORAMA_REBUILD_BATCH_SIZE) {
          const batchDocs = docs.slice(offset, offset + ORAMA_REBUILD_BATCH_SIZE);
          const batchEntries = valid.slice(offset, offset + ORAMA_REBUILD_BATCH_SIZE);
          await this.insertBatchRecoveringDuplicates(stagingBucket, batchDocs);
          for (const e of batchEntries) {
            const entityKey = formatOramaEntityKey(e.chunk.entityType, e.chunk.entityId);
            stagingBucket.chunkIdToEntityKey.set(e.chunk.id, entityKey);
            const list = stagingBucket.entityChunkIds.get(entityKey);
            if (list) list.push(e.chunk.id);
            else stagingBucket.entityChunkIds.set(entityKey, [e.chunk.id]);
          }
          await yieldToEventLoop();
        }

        await this.runOnSlotOpTail(slot, async () => {
          while (writeBuffer.length > 0) {
            const batch = writeBuffer.splice(0, writeBuffer.length);
            for (const op of batch) {
              if (op.type === "remove") {
                await this.removeEntityFromBucket(stagingBucket, op.entityKey);
              } else {
                this.applyUpsertToBucket(stagingBucket, op.entityKey, op.entries ?? []);
              }
            }
          }
          stagingBucket.hydrated = true;
          slot.liveBucket = stagingBucket;
          slot.activeRebuildBuffers.delete(writeBuffer);
          await this.enforceGlobalChunkBudget(slot.key, stagingBucket);
        });
      } finally {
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
    entries: readonly OramaChunkEntry[],
  ): Promise<void> {
    const entityKey = formatOramaEntityKey(target.entityType, target.entityId);
    const dim = Math.max(1, Math.floor(dimensions));
    await this.evictEntityFromOtherDimensionSlots(workspaceId, modelKey, dim, entityKey);

    const slot = this.getOrCreateSlot(workspaceId, modelKey, dim);
    await this.runOnSlotOpTail(slot, async () => {
      for (const buffer of slot.activeRebuildBuffers) {
        buffer.push({ type: "upsert", entityKey, entries });
      }
      const bucket =
        slot.liveBucket ??
        (slot.liveBucket = this.createEmptyBucket(workspaceId, modelKey, dim));
      this.applyUpsertToBucket(bucket, entityKey, entries);
      await this.enforceGlobalChunkBudget(slot.key, bucket);
    });
  }

  /**
   * Updates Orama only when the target bucket is already hydrated or actively rebuilding.
   * Avoids materializing unhydrated shadow buckets during write-heavy ingestion (SQLite holds
   * canonical chunks and embeddings, and first semantic search hydrates lazily).
   */
  async upsertEntityEntriesIfActive(
    workspaceId: WorkspaceId,
    modelKey: string,
    dimensions: number,
    target: EntityRef,
    entries: readonly OramaChunkEntry[],
  ): Promise<boolean> {
    const entityKey = formatOramaEntityKey(target.entityType, target.entityId);
    const dim = Math.max(1, Math.floor(dimensions));
    await this.evictEntityFromOtherDimensionSlots(workspaceId, modelKey, dim, entityKey);

    const slot = this.slots.get(this.bucketKey(workspaceId, modelKey, dim));
    if (!slot || (!slot.liveBucket?.hydrated && slot.activeRebuildBuffers.size === 0)) {
      return false;
    }
    slot.lastUsedAt = Date.now();
    return this.runOnSlotOpTail(slot, async () => {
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
        await this.enforceGlobalChunkBudget(slot.key, slot.liveBucket);
      }
      return true;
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
      { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId },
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
    return this.removeEntity(workspaceId, { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId });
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
    const bucket = slot?.liveBucket;
    if (!slot || !bucket) {
      return [];
    }
    slot.lastUsedAt = Date.now();
    // Read the published liveBucket directly so queries never queue behind yielding write batches.
    return executeOramaChunkSearch(bucket, params);
  }
}
