export type * from "./types/index.ts";
export * from "./core/namespace.ts";
export * from "./core/partitioner.ts";
export * from "./core/dependency-graph.ts";
export { createDeterministicMutationId } from "./core/compactor-merge.ts";
export * from "./core/compactor.ts";
export * from "./core/alias-rewriter.ts";
export * from "./core/rebase.ts";
export { extractReferencedAttachmentIds } from "./core/attachment-refs.ts";
export {
  extractDocumentPatchConflictEntries,
  extractObjectPatchConflictEntries,
  type DocumentPatchConflictEntry,
  type DocumentPatchConflictField,
  type ObjectPatchConflictEntry,
} from "./core/conflict-resolution-helpers.ts";
export * from "./core/attachment-gc.ts";
export * from "./core/base64.ts";
export * from "./core/memory-replica-store.ts";
export * from "./core/memory-outbox-store.ts";
export * from "./core/sdk-transport.ts";
export type {
  BlockedMutationDetail,
  BlockedMutationRecoveryAction,
  DeadLetterExportPayload,
  DiscardAffectedEntitySummary,
  DiscardBlockedMutationOptions,
  DiscardDeadLetterOptions,
  DiscardDependentAction,
  DiscardMutationOptions,
  DiscardMutationPreview,
  DiscardPreviewDiff,
  EnqueueDraftContentInput,
  EnqueueMutationGroupWithProjectionInput,
  EnqueueMutationWithProjectionInput,
  ResolveConflictDuplicateInput,
  StageOfflineAttachmentInput,
  StageOfflineAttachmentResult,
  SyncEngineOperationErrorCode,
  SyncEngineOperationErrorDetails,
  SyncEngineOptions,
  SyncLocalProjectionEvent,
  SyncReplicaDeltaEvent,
  SyncReplicaDeltaSource,
  SyncTabRpcForwarder,
  VerifyReplicaResult,
} from "./core/engine-types.ts";
export * from "./core/protocol-mismatch-guard.ts";
export {
  parseEntityDeleteRefShape,
  parseOutboxMutationStatus,
  parseReplicaSyncMetaPatch,
  parseStoredSyncEntityShape,
  parseSyncConflictDetailShape,
} from "./core/local-codecs.ts";
export {
  DEFAULT_MAX_WARM_DOCS,
  isQuotaExceededError,
  isReplicaCorruptionError,
  runQuotaDegradationChain,
  type QuotaDegradationDeps,
} from "./core/quota.ts";
export {
  readDiscardPreviewStaleFromError,
  SyncEngineOperationError,
  UnknownSyncEntityTypeError,
} from "./core/engine-helpers.ts";
export { SyncEngine } from "./core/engine.ts";
export {
  hasAtomicReplicaProjection,
  rebaseFollowUpEnqueueInput,
} from "./core/engine-drafts.ts";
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
