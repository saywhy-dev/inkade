import {
  computeSyncEntityChecksum,
  SYNC_SCHEMA_VERSION,
  type EntityRef,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
  type OpenEntityType,
  type SpaceId,
  type SyncChecksumBucket,
} from "@inkade/core";
import type {
  ApplyEntriesMonotonicResult,
  EntityDeleteRef,
  LocalReplicaStore,
  ObjectQueryResult,
  ReplicaQueryEntity,
  ReplicaSyncMeta,
  StoredSyncEntity,
} from "../types/index.ts";
import { evaluateMemoryQueryByAst } from "./memory-query-evaluator.ts";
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
    protocolVersion: SYNC_SCHEMA_VERSION,
    workspaceSchemaVersion: null,
  };
}

function entityStoreKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export interface MemoryReplicaStoreOptions {
  readonly enableFts?: boolean | undefined;
}

/**
 * Pure in-memory `LocalReplicaStore` with monotonic version/seq guards,
 * cascade root deletion, server-compatible bucket checksum computation,
 * and AST query parity (`queryEntitiesByAst`).
 */
export class MemoryReplicaStore implements LocalReplicaStore {
  readonly namespace: string;
  private readonly enableFts: boolean;
  private meta: ReplicaSyncMeta | null = null;
  private readonly entities = new Map<string, ReplicaQueryEntity>();
  private searchChunks: {
    readonly generation: string;
    readonly seq: number;
    readonly chunks: readonly string[];
  } | null = null;

  constructor(namespace: string, options?: MemoryReplicaStoreOptions) {
    this.namespace = namespace;
    this.enableFts = options?.enableFts ?? true;
  }

  getMeta(): Promise<ReplicaSyncMeta | null> {
    return Promise.resolve(this.meta ? { ...this.meta } : null);
  }

  putMeta(meta: ReplicaSyncMeta): Promise<void> {
    this.meta = { ...meta };
    return Promise.resolve();
  }

  getEntity<T = unknown>(
    entityType: OpenEntityType,
    entityId: string,
  ): Promise<StoredSyncEntity<T> | null> {
    const found = this.entities.get(entityStoreKey(entityType, entityId));
    return Promise.resolve(found ? (found as StoredSyncEntity<T>) : null);
  }

  listEntities<T = unknown>(
    entityType: OpenEntityType,
    filter?: {
      readonly spaceId?: SpaceId | undefined;
      readonly scopeRootType?: OpenEntityType | undefined;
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

  queryEntitiesByAst(
    ast: ObjectQueryAST,
    scopeFilter: ObjectQueryScopeFilter,
  ): Promise<ObjectQueryResult<ReplicaQueryEntity>> {
    return Promise.resolve().then(() =>
      evaluateMemoryQueryByAst([...this.entities.values()], ast, scopeFilter, {
        enableFts: this.enableFts,
      }),
    );
  }

  applyEntriesMonotonic(
    entries: readonly StoredSyncEntity[],
    deletes?: readonly EntityDeleteRef[],
    metaUpdate?: Partial<ReplicaSyncMeta>,
  ): Promise<ApplyEntriesMonotonicResult> {
    let appliedCount = 0;
    let skippedStaleCount = 0;
    const appliedByKey = new Map<string, EntityRef>();
    const deletedByKey = new Map<string, EntityRef>();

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
      appliedByKey.set(key, { entityType: incoming.entityType, entityId: incoming.entityId });
      appliedCount += 1;
    }

    for (const del of deletes ?? []) {
      const deletedRefs = this.deleteCascadeSync(del);
      for (const ref of deletedRefs) {
        const key = entityStoreKey(ref.entityType, ref.entityId);
        deletedByKey.set(key, ref);
        appliedByKey.delete(key);
      }
    }

    if (metaUpdate) {
      const base = this.meta ?? createDefaultReplicaMeta();
      this.meta = { ...base, ...metaUpdate, key: "primary" };
    }

    return Promise.resolve({
      appliedCount,
      skippedStaleCount,
      appliedEntities: [...appliedByKey.values()],
      deletedEntities: [...deletedByKey.values()],
    });
  }

  hasAnyEntities(entityTypes?: readonly OpenEntityType[]): Promise<boolean> {
    if (!entityTypes) {
      return Promise.resolve(this.entities.size > 0);
    }
    const allowed = new Set<OpenEntityType>(entityTypes);
    for (const entity of this.entities.values()) {
      if (allowed.has(entity.entityType)) {
        return Promise.resolve(true);
      }
    }
    return Promise.resolve(false);
  }

  private deleteCascadeSync(del: EntityDeleteRef): EntityRef[] {
    const keysToDelete = collectCascadeDeleteKeys(del, [...this.entities.values()]);
    const deletedRefs: EntityRef[] = [];
    for (const key of keysToDelete) {
      const existing = this.entities.get(key);
      if (existing && this.entities.delete(key)) {
        deletedRefs.push({
          entityType: existing.entityType,
          entityId: existing.entityId,
        });
      }
    }
    return deletedRefs;
  }

  deleteByRoot(entityType: OpenEntityType, entityId: string): Promise<number> {
    return Promise.resolve(this.deleteCascadeSync({ entityType, entityId }).length);
  }

  deleteEntity(entityType: OpenEntityType, entityId: string): Promise<void> {
    this.deleteCascadeSync({ entityType, entityId });
    return Promise.resolve();
  }

  computeLocalBucketChecksums(
    entityTypes?: readonly OpenEntityType[],
  ): Promise<SyncChecksumBucket[]> {
    const typeFilter = entityTypes && entityTypes.length > 0 ? new Set(entityTypes) : null;
    const accum = new Map<
      string,
      {
        readonly entityType: OpenEntityType;
        readonly bucket: number;
        count: number;
        hashHiSum: number;
        hashLoSum: number;
      }
    >();

    for (const entity of this.entities.values()) {
      if (entity.entityType === "entity_property_index") {
        continue;
      }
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
