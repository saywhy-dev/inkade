import {
  computeSyncEntityChecksum,
  type SpaceId,
  type SyncChecksumBucket,
  type SyncEntityType,
} from "@inkade/core";
import type {
  EntityDeleteRef,
  LocalReplicaStore,
  ReplicaSyncMeta,
  StoredSyncEntity,
} from "../types/index.ts";
import {
  collectCascadeDeleteKeys,
  resolveAppliedReplicaSyncSeq,
  shouldApplyIncomingReplicaEntity,
} from "./replica-consistency.ts";

function createDefaultReplicaMeta(): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: null,
    lastSeq: 0,
    scopeHash: null,
    bootstrapComplete: false,
    bootstrapPhase: "idle",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: null,
  };
}

function entityStoreKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

/**
 * Pure in-memory `LocalReplicaStore` with monotonic version/seq guards,
 * cascade root deletion, and server-compatible bucket checksum computation.
 */
export class MemoryReplicaStore implements LocalReplicaStore {
  readonly namespace: string;
  private meta: ReplicaSyncMeta | null = null;
  private readonly entities = new Map<string, StoredSyncEntity>();
  private searchChunks: {
    readonly generation: string;
    readonly seq: number;
    readonly chunks: readonly string[];
  } | null = null;

  constructor(namespace: string) {
    this.namespace = namespace;
  }

  getMeta(): Promise<ReplicaSyncMeta | null> {
    return Promise.resolve(this.meta ? { ...this.meta } : null);
  }

  putMeta(meta: ReplicaSyncMeta): Promise<void> {
    this.meta = { ...meta };
    return Promise.resolve();
  }

  getEntity<T = unknown>(
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<StoredSyncEntity<T> | null> {
    const found = this.entities.get(entityStoreKey(entityType, entityId));
    return Promise.resolve(found ? (found as StoredSyncEntity<T>) : null);
  }

  listEntities<T = unknown>(
    entityType: SyncEntityType,
    filter?: {
      readonly spaceId?: SpaceId | undefined;
      readonly scopeRootType?: SyncEntityType | undefined;
      readonly scopeRootId?: string | undefined;
    },
  ): Promise<StoredSyncEntity<T>[]> {
    const out: StoredSyncEntity<T>[] = [];
    for (const entity of this.entities.values()) {
      if (entity.entityType !== entityType) continue;
      if (filter?.spaceId !== undefined && entity.spaceId !== filter.spaceId) continue;
      if (filter?.scopeRootType !== undefined && entity.scopeRootType !== filter.scopeRootType) {
        continue;
      }
      if (filter?.scopeRootId !== undefined && entity.scopeRootId !== filter.scopeRootId) continue;
      out.push(entity as StoredSyncEntity<T>);
    }
    return Promise.resolve(out);
  }

  listAllEntities(): Promise<StoredSyncEntity[]> {
    return Promise.resolve([...this.entities.values()]);
  }

  applyEntriesMonotonic(
    entries: readonly StoredSyncEntity[],
    deletes?: readonly EntityDeleteRef[],
    metaUpdate?: Partial<ReplicaSyncMeta>,
  ): Promise<{ readonly appliedCount: number; readonly skippedStaleCount: number }> {
    let appliedCount = 0;
    let skippedStaleCount = 0;

    for (const incoming of entries) {
      const key = entityStoreKey(incoming.entityType, incoming.entityId);
      const current = this.entities.get(key);
      if (!shouldApplyIncomingReplicaEntity(current, incoming)) {
        skippedStaleCount += 1;
        continue;
      }
      this.entities.set(key, {
        ...incoming,
        key,
        syncSeq: resolveAppliedReplicaSyncSeq(incoming, current),
      });
      appliedCount += 1;
    }

    for (const del of deletes ?? []) {
      this.deleteCascadeSync(del);
    }

    if (metaUpdate) {
      const base = this.meta ?? createDefaultReplicaMeta();
      this.meta = { ...base, ...metaUpdate, key: "primary" };
    }

    return Promise.resolve({ appliedCount, skippedStaleCount });
  }

  private deleteCascadeSync(del: EntityDeleteRef): number {
    const keysToDelete = collectCascadeDeleteKeys(del, [...this.entities.values()]);
    let deleted = 0;
    for (const key of keysToDelete) {
      if (this.entities.delete(key)) deleted += 1;
    }
    return deleted;
  }

  deleteByRoot(entityType: SyncEntityType, entityId: string): Promise<number> {
    return Promise.resolve(this.deleteCascadeSync({ entityType, entityId }));
  }

  deleteEntity(entityType: SyncEntityType, entityId: string): Promise<void> {
    this.deleteCascadeSync({ entityType, entityId });
    return Promise.resolve();
  }

  computeLocalBucketChecksums(
    entityTypes?: readonly SyncEntityType[],
  ): Promise<SyncChecksumBucket[]> {
    const typeFilter = entityTypes && entityTypes.length > 0 ? new Set(entityTypes) : null;
    const accum = new Map<
      string,
      {
        readonly entityType: SyncEntityType;
        readonly bucket: number;
        count: number;
        hashHiSum: number;
        hashLoSum: number;
      }
    >();

    for (const entity of this.entities.values()) {
      if (typeFilter && !typeFilter.has(entity.entityType)) {
        continue;
      }
      const { bucket, hashHi, hashLo } = computeSyncEntityChecksum(
        entity.entityId,
        entity.syncSeq,
      );
      const mapKey = `${entity.entityType}:${bucket}`;
      const prev = accum.get(mapKey);
      if (prev) {
        prev.count += 1;
        prev.hashHiSum += hashHi;
        prev.hashLoSum += hashLo;
      } else {
        accum.set(mapKey, {
          entityType: entity.entityType,
          bucket,
          count: 1,
          hashHiSum: hashHi,
          hashLoSum: hashLo,
        });
      }
    }

    const sorted = [...accum.values()].sort((a, b) => {
      if (a.entityType < b.entityType) return -1;
      if (a.entityType > b.entityType) return 1;
      return a.bucket - b.bucket;
    });
    return Promise.resolve(sorted);
  }

  saveSearchIndexChunks(
    generation: string,
    seq: number,
    chunks: readonly string[],
  ): Promise<void> {
    this.searchChunks = { generation, seq, chunks: [...chunks] };
    return Promise.resolve();
  }

  loadSearchIndexChunks(): Promise<{
    readonly generation: string;
    readonly seq: number;
    readonly chunks: readonly string[];
  } | null> {
    if (!this.searchChunks) return Promise.resolve(null);
    return Promise.resolve({
      generation: this.searchChunks.generation,
      seq: this.searchChunks.seq,
      chunks: [...this.searchChunks.chunks],
    });
  }

  clearSearchIndexChunks(): Promise<void> {
    this.searchChunks = null;
    return Promise.resolve();
  }

  clearAll(): Promise<void> {
    this.entities.clear();
    this.meta = null;
    this.searchChunks = null;
    return Promise.resolve();
  }

  selfHealReset(): Promise<void> {
    this.entities.clear();
    this.meta = null;
    this.searchChunks = null;
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
