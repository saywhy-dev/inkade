import {
  computeSyncEntityChecksum,
  type DocumentId,
  type SpaceId,
  type SyncChecksumBucket,
  type SyncEntityType,
} from "@inkade/core";
import Dexie, { type Table } from "dexie";
import type {
  EntityDeleteRef,
  LocalReplicaStore,
  ReplicaSyncMeta,
  SearchIndexChunkRecord,
  StoredSyncEntity,
} from "../types.ts";
import {
  attachDexieLifecycleHandlers,
  buildDexieOptions,
  deleteIndexedDbDatabase,
  type DexieStoreOptions,
} from "./dexie-options.ts";

export const REPLICA_DB_PREFIX = "inkade_replica_" as const;

const DEFAULT_REPLICA_SYNC_META: ReplicaSyncMeta = {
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

export function buildReplicaDatabaseName(namespace: string): string {
  return `${REPLICA_DB_PREFIX}${namespace}`;
}

export function makeReplicaEntityKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function shouldApplyIncomingEntry(
  existing: StoredSyncEntity | undefined,
  incoming: StoredSyncEntity,
): boolean {
  if (existing === undefined) {
    return true;
  }
  if (existing.version !== null && incoming.version !== null) {
    if (incoming.version < existing.version) {
      return false;
    }
    if (incoming.version === existing.version && incoming.syncSeq < existing.syncSeq) {
      return false;
    }
    return true;
  }
  return incoming.syncSeq >= existing.syncSeq;
}

function mergeReplicaSyncMeta(
  prev: ReplicaSyncMeta | undefined,
  patch: Partial<ReplicaSyncMeta>,
): ReplicaSyncMeta {
  const base = prev ?? DEFAULT_REPLICA_SYNC_META;
  return {
    key: "primary",
    syncEpoch: patch.syncEpoch !== undefined ? patch.syncEpoch : base.syncEpoch,
    lastSeq: patch.lastSeq !== undefined ? patch.lastSeq : base.lastSeq,
    scopeHash: patch.scopeHash !== undefined ? patch.scopeHash : base.scopeHash,
    bootstrapComplete:
      patch.bootstrapComplete !== undefined ? patch.bootstrapComplete : base.bootstrapComplete,
    bootstrapPhase:
      patch.bootstrapPhase !== undefined ? patch.bootstrapPhase : base.bootstrapPhase,
    bootstrapStartSeq:
      patch.bootstrapStartSeq !== undefined ? patch.bootstrapStartSeq : base.bootstrapStartSeq,
    bootstrapCursor:
      patch.bootstrapCursor !== undefined ? patch.bootstrapCursor : base.bootstrapCursor,
    lastChecksumAt:
      patch.lastChecksumAt !== undefined ? patch.lastChecksumAt : base.lastChecksumAt,
    lastPullAt: patch.lastPullAt !== undefined ? patch.lastPullAt : base.lastPullAt,
    lastPushAt: patch.lastPushAt !== undefined ? patch.lastPushAt : base.lastPushAt,
    serverInstanceId:
      patch.serverInstanceId !== undefined ? patch.serverInstanceId : base.serverInstanceId,
  };
}

class ReplicaDexieDb extends Dexie {
  declare syncMeta: Table<ReplicaSyncMeta, "primary">;
  declare entities: Table<StoredSyncEntity, string>;
  declare searchIndexChunks: Table<SearchIndexChunkRecord, string>;

  constructor(dbName: string, options: DexieStoreOptions | undefined) {
    super(dbName, buildDexieOptions(options));
    this.version(1).stores({
      sync_meta: "key",
      entities:
        "key, entityType, entityId, spaceId, documentId, syncSeq, [entityType+spaceId], [entityType+documentId], [entityType+syncSeq]",
      search_index_chunks: "chunkId, generation, index",
    });

    this.syncMeta = this.table<ReplicaSyncMeta, "primary">("sync_meta");
    this.entities = this.table<StoredSyncEntity, string>("entities");
    this.searchIndexChunks = this.table<SearchIndexChunkRecord, string>(
      "search_index_chunks",
    );

    attachDexieLifecycleHandlers(this, options);
  }
}

/**
 * Physical Dexie Replica database (`inkade_replica_${namespace}`).
 * Independently self-healable via `selfHealReset()` without touching `inkade_outbox_${namespace}`.
 */
export class DexieReplicaStore implements LocalReplicaStore {
  readonly namespace: string;
  readonly dbName: string;
  private readonly options: DexieStoreOptions | undefined;
  private db: ReplicaDexieDb;

  constructor(namespace: string, options?: DexieStoreOptions) {
    this.namespace = namespace;
    this.dbName = buildReplicaDatabaseName(namespace);
    this.options = options;
    this.db = new ReplicaDexieDb(this.dbName, options);
  }

  async open(): Promise<void> {
    await this.db.open();
  }

  isOpen(): boolean {
    return this.db.isOpen();
  }

  async getMeta(): Promise<ReplicaSyncMeta | null> {
    const row = await this.db.syncMeta.get("primary");
    return row ?? null;
  }

  async putMeta(meta: ReplicaSyncMeta): Promise<void> {
    await this.db.transaction("rw", [this.db.syncMeta], async () => {
      await this.db.syncMeta.put(meta);
    });
  }

  async getEntity<T = unknown>(
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<StoredSyncEntity<T> | null> {
    const row = await this.db.entities.get(makeReplicaEntityKey(entityType, entityId));
    return row === undefined ? null : (row as StoredSyncEntity<T>);
  }

  async listEntities<T = unknown>(
    entityType: SyncEntityType,
    filter?: {
      readonly spaceId?: SpaceId | undefined;
      readonly documentId?: DocumentId | undefined;
    },
  ): Promise<StoredSyncEntity<T>[]> {
    let rows: StoredSyncEntity[];
    if (filter?.documentId !== undefined) {
      const collection = this.db.entities
        .where("[entityType+documentId]")
        .equals([entityType, filter.documentId]);
      rows =
        filter.spaceId !== undefined
          ? await collection.and((row) => row.spaceId === filter.spaceId).toArray()
          : await collection.toArray();
    } else if (filter?.spaceId !== undefined) {
      rows = await this.db.entities
        .where("[entityType+spaceId]")
        .equals([entityType, filter.spaceId])
        .toArray();
    } else {
      rows = await this.db.entities.where("entityType").equals(entityType).toArray();
    }
    return rows as StoredSyncEntity<T>[];
  }

  async listAllEntities(): Promise<StoredSyncEntity[]> {
    return this.db.entities.toArray();
  }

  async applyEntriesMonotonic(
    entries: readonly StoredSyncEntity[],
    deletes?: readonly EntityDeleteRef[],
    metaUpdate?: Partial<ReplicaSyncMeta>,
  ): Promise<{ readonly appliedCount: number; readonly skippedStaleCount: number }> {
    return this.db.transaction("rw", [this.db.entities, this.db.syncMeta], async () => {
      let appliedCount = 0;
      let skippedStaleCount = 0;
      const inTxCache = new Map<string, StoredSyncEntity | null>();

      for (const entry of entries) {
        let existing = inTxCache.get(entry.key);
        if (existing === undefined) {
          const loaded = await this.db.entities.get(entry.key);
          existing = loaded ?? null;
        }
        if (shouldApplyIncomingEntry(existing ?? undefined, entry)) {
          await this.db.entities.put(entry);
          inTxCache.set(entry.key, entry);
          appliedCount += 1;
        } else {
          inTxCache.set(entry.key, existing);
          skippedStaleCount += 1;
        }
      }

      if (deletes !== undefined && deletes.length > 0) {
        const deleteKeys = deletes.map((d) => makeReplicaEntityKey(d.entityType, d.entityId));
        await this.db.entities.bulkDelete(deleteKeys);
      }

      if (metaUpdate !== undefined) {
        const prevMeta = await this.db.syncMeta.get("primary");
        await this.db.syncMeta.put(mergeReplicaSyncMeta(prevMeta, metaUpdate));
      }

      return { appliedCount, skippedStaleCount };
    });
  }

  async deleteByRoot(entityType: "space" | "document", entityId: string): Promise<number> {
    return this.db.transaction("rw", [this.db.entities], async () => {
      const keysToDelete = new Set<string>();
      const rootKey = makeReplicaEntityKey(entityType, entityId);
      const rootRow = await this.db.entities.get(rootKey);
      if (rootRow !== undefined) {
        keysToDelete.add(rootKey);
      }

      if (entityType === "space") {
        const spaceChildren = await this.db.entities
          .where("spaceId")
          .equals(entityId)
          .toArray();
        const docIds: string[] = [];
        for (const row of spaceChildren) {
          keysToDelete.add(row.key);
          if (row.entityType === "document") {
            docIds.push(row.entityId);
          }
        }
        for (const docId of docIds) {
          const docChildKeys = await this.db.entities
            .where("documentId")
            .equals(docId)
            .primaryKeys();
          for (const key of docChildKeys) {
            keysToDelete.add(key);
          }
        }
      } else {
        const docChildKeys = await this.db.entities
          .where("documentId")
          .equals(entityId)
          .primaryKeys();
        for (const key of docChildKeys) {
          keysToDelete.add(key);
        }
      }

      if (keysToDelete.size > 0) {
        await this.db.entities.bulkDelete([...keysToDelete]);
      }
      return keysToDelete.size;
    });
  }

  async deleteEntity(entityType: SyncEntityType, entityId: string): Promise<void> {
    await this.db.transaction("rw", [this.db.entities], async () => {
      await this.db.entities.delete(makeReplicaEntityKey(entityType, entityId));
    });
  }

  async computeLocalBucketChecksums(
    entityTypes?: readonly SyncEntityType[],
  ): Promise<SyncChecksumBucket[]> {
    const typeFilter =
      entityTypes !== undefined && entityTypes.length > 0 ? entityTypes : null;

    const aggregates = new Map<
      string,
      {
        readonly entityType: SyncEntityType;
        readonly bucket: number;
        count: number;
        hashHiSum: number;
        hashLoSum: number;
      }
    >();

    const accumulate = (row: StoredSyncEntity): void => {
      const { bucket, hashHi, hashLo } = computeSyncEntityChecksum(row.entityId, row.syncSeq);
      const mapKey = `${row.entityType}:${bucket}`;
      const existing = aggregates.get(mapKey);
      if (existing === undefined) {
        aggregates.set(mapKey, {
          entityType: row.entityType,
          bucket,
          count: 1,
          hashHiSum: hashHi,
          hashLoSum: hashLo,
        });
      } else {
        existing.count += 1;
        existing.hashHiSum += hashHi;
        existing.hashLoSum += hashLo;
      }
    };

    if (typeFilter !== null) {
      await this.db.entities.where("entityType").anyOf([...typeFilter]).each(accumulate);
    } else {
      await this.db.entities.each(accumulate);
    }

    const result: SyncChecksumBucket[] = [...aggregates.values()];
    result.sort((a, b) => {
      if (a.entityType < b.entityType) return -1;
      if (a.entityType > b.entityType) return 1;
      return a.bucket - b.bucket;
    });
    return result;
  }

  async saveSearchIndexChunks(
    generation: string,
    seq: number,
    chunks: readonly string[],
  ): Promise<void> {
    const updatedAt = new Date().toISOString();
    await this.db.transaction("rw", [this.db.searchIndexChunks], async () => {
      await this.db.searchIndexChunks.clear();
      if (chunks.length === 0) {
        return;
      }
      const records: SearchIndexChunkRecord[] = chunks.map((data, index) => ({
        chunkId: `${generation}:${index}`,
        generation,
        seq,
        index,
        totalChunks: chunks.length,
        data,
        updatedAt,
      }));
      await this.db.searchIndexChunks.bulkPut(records);
    });
  }

  async loadSearchIndexChunks(): Promise<{
    readonly generation: string;
    readonly seq: number;
    readonly chunks: readonly string[];
  } | null> {
    const rows = await this.db.searchIndexChunks.orderBy("index").toArray();
    const first = rows[0];
    if (first === undefined) {
      return null;
    }
    rows.sort((a, b) => a.index - b.index);
    return {
      generation: first.generation,
      seq: first.seq,
      chunks: rows.map((row) => row.data),
    };
  }

  async clearSearchIndexChunks(): Promise<void> {
    await this.db.transaction("rw", [this.db.searchIndexChunks], async () => {
      await this.db.searchIndexChunks.clear();
    });
  }

  async clearAll(): Promise<void> {
    await this.db.transaction(
      "rw",
      [this.db.syncMeta, this.db.entities, this.db.searchIndexChunks],
      async () => {
        await Promise.all([
          this.db.syncMeta.clear(),
          this.db.entities.clear(),
          this.db.searchIndexChunks.clear(),
        ]);
      },
    );
  }

  /**
   * Self-heals a corrupted replica by deleting ONLY `inkade_replica_${namespace}`
   * and reopening a fresh DB handle. Never touches `inkade_outbox_${namespace}`.
   */
  async selfHealReset(): Promise<void> {
    this.db.close({ disableAutoOpen: true });
    await deleteIndexedDbDatabase(this.dbName, this.options?.indexedDB);
    this.db = new ReplicaDexieDb(this.dbName, this.options);
    await this.db.open();
  }

  close(): Promise<void> {
    this.db.close({ disableAutoOpen: true });
    return Promise.resolve();
  }
}
