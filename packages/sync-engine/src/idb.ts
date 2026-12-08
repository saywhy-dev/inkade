export {
  base64ToUint8Array,
  uint8ArrayToBase64,
  type DexieIdbDependencies,
  type DexieStoreOptions,
} from "./idb/dexie-options.ts";
export { DexieOutboxStore } from "./idb/outbox-db.ts";
export {
  buildOutboxDatabaseName,
  MAX_SYNC_DIAGNOSTICS_ENTRIES,
  OUTBOX_DB_PREFIX,
} from "./idb/outbox-schema.ts";
export { DexieReplicaStore } from "./idb/replica-db.ts";
export {
  buildReplicaDatabaseName,
  makeReplicaEntityKey,
  REPLICA_DB_PREFIX,
} from "./idb/replica-helpers.ts";
export {
  DEFAULT_MAX_WARM_DOCS,
  isQuotaExceededError,
  isReplicaCorruptionError,
  requestPersistentStorage,
  runQuotaDegradationChain,
  type PersistentStorageStatus,
  type QuotaDegradationDeps,
} from "./idb/quota.ts";
export {
  DEFAULT_NAMESPACE_REGISTRY_PREFIX,
  migrateOutboxBetweenNamespaces,
  resolveSyncNamespace,
  SyncNamespaceRegistry,
  type KeyValueStorageLike,
  type OutboxMigrationResult,
  type SyncNamespaceRegistryOptions,
} from "./idb/namespace-registry.ts";
export {
  LEADER_CHANNEL_PREFIX,
  LEADER_LOCK_PREFIX,
  WebLocksLeaderElector,
  type BroadcastChannelLike,
  type LifecycleTargetLike,
  type PageLifecycleEventLike,
  type WebLockManagerLike,
  type WebLocksLeaderElectorOptions,
} from "./idb/leader-elector.ts";
export type {
  AutoMergeReviewRecord,
  ClientAliasMapping,
  DeadLetterRecord,
  EntityDeleteRef,
  LeaderElectionEvent,
  LeaderElector,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalPendingBlobStatus,
  LocalReplicaStore,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  OutboxMutationStatus,
  OutboxTxContext,
  ReplicaSyncMeta,
  SearchIndexChunkRecord,
  StoredSyncEntity,
  SyncDiagnosticEntry,
  SyncDiagnosticLevel,
  SyncDiagnosticPhase,
  SyncNamespaceInput,
  SyncNamespaceMeta,
} from "./types/index.ts";
