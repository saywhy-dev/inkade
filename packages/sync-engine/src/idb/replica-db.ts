import type { DocumentId, SpaceId, SyncChecksumBucket, SyncEntityType } from "@inkade/core";
import type {
  EntityDeleteRef,
  LocalReplicaStore,
  ReplicaSyncMeta,
  SearchIndexChunkRecord,
  StoredSyncEntity,
} from "../types/index.ts";
import {
  collectCascadeDeleteKeys,
  resolveAppliedReplicaSyncSeq,
  shouldApplyIncomingReplicaEntity,
} from "../core/replica-consistency.ts";
import { deleteIndexedDbDatabase, type DexieStoreOptions } from "./dexie-options.ts";
import {
  accumulateReplicaChecksumBucket,
  buildReplicaDatabaseName,
  makeReplicaEntityKey,
  mergeReplicaSyncMeta,
  ReplicaDexieDb,
  sortChecksumBuckets,
  type MutableChecksumBucket,
} from "./replica-helpers.ts";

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
        if (shouldApplyIncomingReplicaEntity(existing, entry)) {
          const appliedSeq = resolveAppliedReplicaSyncSeq(entry, existing);
          const normalizedEntry = appliedSeq === entry.syncSeq ? entry : { ...entry, syncSeq: appliedSeq };
          await this.db.entities.put(normalizedEntry);
          inTxCache.set(entry.key, normalizedEntry);
          appliedCount += 1;
        } else {
          inTxCache.set(entry.key, existing);
          skippedStaleCount += 1;
        }
      }

      if (deletes !== undefined && deletes.length > 0) {
        // Root tombstones must cascade exactly like `MemoryReplicaStore` (test) and
        // `SqliteReplicaStore` (Mobile) so Web(IndexedDB) never keeps orphan child entities
        // (outline_node / document_highlight / highlight_comment / attachment_meta / ...).
        const keysToDelete = new Set<string>();
        for (const del of deletes) {
          for (const key of await this.resolveCascadeDeleteKeys(del)) {
            keysToDelete.add(key);
          }
        }
        await this.db.entities.bulkDelete([...keysToDelete]);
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
      const keysToDelete = await this.resolveCascadeDeleteKeys({ entityType, entityId });
      if (keysToDelete.size > 0) {
        await this.db.entities.bulkDelete([...keysToDelete]);
      }
      return keysToDelete.size;
    });
  }

  /**
   * Resolves the full cascade key set for one tombstone inside the caller's transaction using the
   * shared pure resolver, so Web (IndexedDB) behaves byte-for-byte like Mobile (SQLite) and the
   * in-memory store. The full entity set is only materialised for the cascade hop itself.
   */
  private async resolveCascadeDeleteKeys(del: EntityDeleteRef): Promise<Set<string>> {
    return collectCascadeDeleteKeys(del, await this.db.entities.toArray());
  }

  async deleteEntity(entityType: SyncEntityType, entityId: string): Promise<void> {
    await this.db.transaction("rw", [this.db.entities], async () => {
      const keysToDelete = await this.resolveCascadeDeleteKeys({ entityType, entityId });
      await this.db.entities.bulkDelete([...keysToDelete]);
    });
  }

  async computeLocalBucketChecksums(
    entityTypes?: readonly SyncEntityType[],
  ): Promise<SyncChecksumBucket[]> {
    const typeFilter =
      entityTypes !== undefined && entityTypes.length > 0 ? entityTypes : null;
    const aggregates = new Map<string, MutableChecksumBucket>();
    const accumulate = (row: StoredSyncEntity): void => {
      accumulateReplicaChecksumBucket(aggregates, row);
    };

    if (typeFilter !== null) {
      await this.db.entities.where("entityType").anyOf([...typeFilter]).each(accumulate);
    } else {
      await this.db.entities.each(accumulate);
    }

    return sortChecksumBuckets(aggregates);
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
