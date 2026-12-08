import {
  computeSyncEntityChecksum,
  isPlainRecord,
  type DocumentId,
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

function shouldSkipStaleEntity(
  incoming: StoredSyncEntity,
  current: StoredSyncEntity,
): boolean {
  if (incoming.version !== null && current.version !== null) {
    if (incoming.version < current.version) {
      return true;
    }
    if (
      incoming.version === current.version &&
      incoming.syncSeq > 0 &&
      current.syncSeq > 0 &&
      incoming.syncSeq < current.syncSeq
    ) {
      return true;
    }
    return false;
  }
  if (
    incoming.syncSeq > 0 &&
    current.syncSeq > 0 &&
    incoming.syncSeq < current.syncSeq
  ) {
    return true;
  }
  return false;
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
      readonly documentId?: DocumentId | undefined;
    },
  ): Promise<StoredSyncEntity<T>[]> {
    const out: StoredSyncEntity<T>[] = [];
    for (const entity of this.entities.values()) {
      if (entity.entityType !== entityType) continue;
      if (filter?.spaceId !== undefined && entity.spaceId !== filter.spaceId) continue;
      if (filter?.documentId !== undefined && entity.documentId !== filter.documentId) continue;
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
      if (current && shouldSkipStaleEntity(incoming, current)) {
        skippedStaleCount += 1;
        continue;
      }
      const normalizedSyncSeq =
        incoming.syncSeq === 0 && current && current.syncSeq > 0
          ? current.syncSeq
          : incoming.syncSeq;
      this.entities.set(key, {
        ...incoming,
        key,
        syncSeq: normalizedSyncSeq,
      });
      appliedCount += 1;
    }

    for (const del of deletes ?? []) {
      if (del.entityType === "space") {
        this.deleteByRootSync("space", del.entityId);
      } else if (del.entityType === "document") {
        this.deleteByRootSync("document", del.entityId);
      } else if (del.entityType === "document_highlight") {
        this.deleteHighlightAndCommentsSync(del.entityId);
      } else {
        this.entities.delete(entityStoreKey(del.entityType, del.entityId));
      }
    }

    if (metaUpdate) {
      const base = this.meta ?? createDefaultReplicaMeta();
      this.meta = { ...base, ...metaUpdate, key: "primary" };
    }

    return Promise.resolve({ appliedCount, skippedStaleCount });
  }

  private deleteHighlightAndCommentsSync(highlightId: string): number {
    let deleted = 0;
    const hlKey = entityStoreKey("document_highlight", highlightId);
    if (this.entities.delete(hlKey)) {
      deleted += 1;
    }
    for (const [key, entity] of this.entities) {
      if (
        entity.entityType === "highlight_comment" &&
        isPlainRecord(entity.data) &&
        entity.data.highlightId === highlightId
      ) {
        this.entities.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }

  private deleteByRootSync(entityType: "space" | "document", entityId: string): number {
    let deleted = 0;
    if (entityType === "document") {
      for (const [key, entity] of this.entities) {
        const isTargetDoc = entity.entityType === "document" && entity.entityId === entityId;
        const isChild = entity.documentId === entityId;
        if (isTargetDoc || isChild) {
          this.entities.delete(key);
          deleted += 1;
        }
      }
      return deleted;
    }

    const docIdsInSpace = new Set<string>();
    for (const entity of this.entities.values()) {
      if (entity.entityType === "document" && entity.spaceId === entityId) {
        docIdsInSpace.add(entity.entityId);
      }
    }

    for (const [key, entity] of this.entities) {
      const isTargetSpace = entity.entityType === "space" && entity.entityId === entityId;
      const belongsToSpace = entity.spaceId === entityId;
      const belongsToSpaceDoc =
        entity.documentId !== null && docIdsInSpace.has(entity.documentId);
      if (isTargetSpace || belongsToSpace || belongsToSpaceDoc) {
        this.entities.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }

  deleteByRoot(entityType: "space" | "document", entityId: string): Promise<number> {
    return Promise.resolve(this.deleteByRootSync(entityType, entityId));
  }

  deleteEntity(entityType: SyncEntityType, entityId: string): Promise<void> {
    if (entityType === "document_highlight") {
      this.deleteHighlightAndCommentsSync(entityId);
    } else {
      this.entities.delete(entityStoreKey(entityType, entityId));
    }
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
