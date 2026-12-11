import {
  computeSyncEntityChecksum,
  type SyncChecksumBucket,
  type SyncEntityType,
} from "@inkade/core";
import Dexie, { type Table } from "dexie";
import type {
  ReplicaSyncMeta,
  SearchIndexChunkRecord,
  StoredSyncEntity,
} from "../types/index.ts";
import {
  attachDexieLifecycleHandlers,
  buildDexieOptions,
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

export function shouldApplyIncomingEntry(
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

export function mergeReplicaSyncMeta(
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

export interface MutableChecksumBucket {
  readonly entityType: SyncEntityType;
  readonly bucket: number;
  count: number;
  hashHiSum: number;
  hashLoSum: number;
}

export function accumulateReplicaChecksumBucket(
  aggregates: Map<string, MutableChecksumBucket>,
  row: StoredSyncEntity,
): void {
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
}

export function sortChecksumBuckets(
  aggregates: Map<string, MutableChecksumBucket>,
): SyncChecksumBucket[] {
  const result: SyncChecksumBucket[] = [...aggregates.values()];
  result.sort((a, b) => {
    if (a.entityType < b.entityType) return -1;
    if (a.entityType > b.entityType) return 1;
    return a.bucket - b.bucket;
  });
  return result;
}

export class ReplicaDexieDb extends Dexie {
  declare syncMeta: Table<ReplicaSyncMeta, "primary">;
  declare entities: Table<StoredSyncEntity, string>;
  declare searchIndexChunks: Table<SearchIndexChunkRecord, string>;

  constructor(dbName: string, options: DexieStoreOptions | undefined) {
    super(dbName, buildDexieOptions(options));
    this.version(2).stores({
      sync_meta: "key",
      entities:
        "key, entityType, entityId, spaceId, scopeRootType, scopeRootId, syncSeq, [entityType+spaceId], [entityType+scopeRootId], [entityType+syncSeq]",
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
