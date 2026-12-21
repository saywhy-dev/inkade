export type {
  ApplyEntriesMonotonicResult,
  AtomicReplicaProjection,
  AtomicSyncWriteTxContext,
  EnqueueGroupWithProjectionResult,
  EnqueueWithProjectionResult,
  ExternalBlobStorage,
  LocalOutboxStore,
  LocalReplicaStore,
  ObjectQueryIdPage,
  RpcDedupRecord,
  RunAtomicWriteTxFn,
  SqliteBatchResult,
  SqliteBatchStatement,
  SqliteBatchStatementKind,
  SqliteExecutor,
  SqliteIntegrityCheckResult,
  SqliteJournalMode,
  SqlitePragmaOptions,
  SqlitePragmaSnapshot,
  SqliteStatementResult,
  SqliteSynchronousMode,
  SyncSearchDocInput,
  SyncSearchEnrichedHit,
  SyncSearchEnrichedQueryOptions,
  SyncSearchHit,
  SyncSearchIndex,
  SyncSearchQueryOptions,
} from "./types/index.ts";

export {
  applySqlitePragmas,
  checkSqliteIntegrity,
  DROP_REPLICA_ZONE_SQL,
  ensurePendingBlobColumns,
  ensureSqliteSyncSchema,
  initializeSqliteSyncSchema,
  OUTBOX_ZONE_SCHEMA_SQL,
  readSqlitePragmaSnapshot,
  REPLICA_ZONE_SCHEMA_SQL,
  resetReplicaZoneSchema,
  runIncrementalVacuum,
} from "./sqlite/schema.ts";

export {
  augmentTextForSqliteFts,
  buildSqliteFtsQueryPlan,
  type SqliteFtsQueryPlan,
} from "./sqlite/fts-tokenizer.ts";

export { SqliteFtsSearchIndex } from "./sqlite/fts-search.ts";
export {
  createTxScopedReplicaStore,
  runSqliteAtomicWriteTx,
  SqliteReplicaStore,
} from "./sqlite/replica-store.ts";
export { executeSqliteBatchStatementsSequentially, runInSqliteTransaction } from "./sqlite/tx.ts";
export { uint8ArrayToBase64 as encodeUint8ArrayToBase64 } from "./core/base64.ts";
export {
  createTxScopedOutboxStore,
  DEFAULT_EXTERNAL_BLOB_SPILLOVER_BYTES,
  DEFAULT_INCREMENTAL_VACUUM_PAGES,
  SqliteOutboxStore,
  type SqliteOutboxStoreOptions,
} from "./sqlite/outbox-store.ts";
export { nextClientSeqSql, upsertOutboxMutationSql } from "./sqlite/outbox-sql.ts";
export {
  DEFAULT_RPC_DEDUP_RETENTION_MS,
  executeWithRpcDedupInTx,
  getRpcDedupRecordSql,
  pruneRpcDedupSql,
  putRpcDedupRecordSql,
  runWithRpcDedup,
  SqliteRpcError,
  type RpcDedupErrorCode,
  type RpcDedupExecuteOptions,
  type RpcDedupExecuteResult,
} from "./sqlite/outbox-dedup.ts";
export {
  assertSyncStorageWriterCurrent,
  discoverSyncStorageSourceNamespaces,
  runSyncSqliteStorageMigration,
  SyncStorageMigrationError,
  type DiscoverSyncSourceNamespacesInput,
  type RunSyncSqliteStorageMigrationInput,
  type SyncSqliteStorageMigrationResult,
  type SyncStorageMigrationErrorCode,
  type SyncStorageMigrationPointerStore,
  type SyncStorageMigrationStageHookEvent,
} from "./sqlite/storage-migration.ts";

import type { SqliteExecutor } from "./types/index.ts";
import { SqliteFtsSearchIndex } from "./sqlite/fts-search.ts";
import { SqliteOutboxStore, type SqliteOutboxStoreOptions } from "./sqlite/outbox-store.ts";
import { SqliteReplicaStore } from "./sqlite/replica-store.ts";

export interface SqliteSyncAdapters {
  readonly replica: SqliteReplicaStore;
  readonly outbox: SqliteOutboxStore;
  readonly search: SqliteFtsSearchIndex;
}

export function createSqliteSyncAdapters(
  executor: SqliteExecutor,
  namespace = "default",
  outboxOptions?: SqliteOutboxStoreOptions,
): SqliteSyncAdapters {
  return {
    replica: new SqliteReplicaStore(executor, namespace),
    outbox: new SqliteOutboxStore(executor, namespace, outboxOptions),
    search: new SqliteFtsSearchIndex(executor),
  };
}
