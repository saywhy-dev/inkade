import type {
  AttachmentId,
  DocumentId,
  EntityCommentId,
  EntityRef,
  ObjectQueryAST,
  ObjectQueryScopeFilter,
  OpenEntityType,
  OutlineBatchConflict,
  OutlineNodeId,
  SpaceId,
  SyncChecksumBucket,
  SyncMutationOp,
  WorkspaceId,
} from "@inkade/core";

export interface SyncNamespaceInput {
  readonly serverInstanceId?: string | null | undefined;
  readonly serverOrigin: string;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly storageVersion?: number | undefined;
}

export interface SyncNamespaceMeta {
  readonly namespace: string;
  readonly serverInstanceId: string | null;
  readonly serverOrigin: string;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly updatedAt: string;
  readonly protocolVersion?: number | null | undefined;
}

export interface StoredSyncEntity<T = unknown> {
  readonly key: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly spaceId: SpaceId | null;
  readonly scopeRootType: OpenEntityType | null;
  readonly scopeRootId: string | null;
  readonly syncSeq: number;
  readonly version: number | null;
  readonly updatedAt: string;
  readonly data: T;
  readonly oversize?: boolean | undefined;
  readonly contentSha256?: string | undefined;
  readonly byteSize?: number | undefined;
}

export type BootstrapPhase = "idle" | "hot" | "full" | "ready";

export interface ReplicaSyncMeta {
  readonly key: "primary";
  readonly syncEpoch: string | null;
  readonly lastSeq: number;
  readonly scopeHash: string | null;
  readonly bootstrapComplete: boolean;
  readonly bootstrapPhase: BootstrapPhase;
  readonly bootstrapStartSeq: number | null;
  readonly bootstrapCursor: string | null;
  readonly lastChecksumAt: number | null;
  readonly lastPullAt: number | null;
  readonly lastPushAt: number | null;
  readonly serverInstanceId: string | null;
  readonly protocolVersion?: number | null | undefined;
  readonly workspaceSchemaVersion?: number | null | undefined;
}

export type OutboxMutationStatus =
  | "pending"
  | "in_flight"
  | "conflict"
  | "blocked_by_dependency";

export interface SyncConflictDetail {
  readonly entityId: DocumentId;
  readonly serverVersion: number;
  readonly serverContentMarkdown: string;
  readonly localContentMarkdown: string;
  readonly baseVersion: number;
  readonly reason: string;
  readonly detectedAt: string;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly outline?: OutlineBatchConflict | undefined;
  readonly serverSyncSeq?: number | undefined;
  readonly serverEntity?: Readonly<Record<string, unknown>> | undefined;
}

export interface OutboxMutationRecord {
  readonly mutationId: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly partitionKey: string;
  readonly groupId: string | null;
  readonly dependsOn: readonly string[];
  readonly op: SyncMutationOp;
  readonly status: OutboxMutationStatus;
  readonly retryCount: number;
  readonly nextRetryAt: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly derivedFromMutationId: string | null;
  readonly sentContentSnapshot: string | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly conflictDetail: SyncConflictDetail | null;
}

export interface DeadLetterRecord {
  readonly mutationId: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly partitionKey: string;
  readonly groupId?: string | null | undefined;
  readonly dependsOn: readonly string[];
  readonly derivedFromMutationId?: string | null | undefined;
  readonly op: SyncMutationOp;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly failedAt: string;
  readonly retryable: boolean;
}

export type LocalPendingBlobStatus = "pending_upload" | "uploading" | "uploaded";

export interface LocalPendingBlobRecord {
  readonly attachmentId: AttachmentId;
  readonly documentId: DocumentId | null;
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly bytes: Uint8Array;
  readonly status: LocalPendingBlobStatus;
  readonly createdAt: string;
  readonly orphanedAt: string | null;
  readonly lastError?: string | null | undefined;
}

/**
 * Payload-free view of a staged blob for state refreshes.
 *
 * `refreshEngineState` only needs the status / document / orphan flags, so it must never force the
 * store to materialise (or structured-clone, on IndexedDB) the `bytes` of every staged blob.
 */
export interface LocalPendingBlobSummary {
  readonly attachmentId: AttachmentId;
  readonly documentId: DocumentId | null;
  readonly byteSize: number;
  readonly status: LocalPendingBlobStatus;
  readonly createdAt: string;
  readonly orphanedAt: string | null;
}

export type SyncDiagnosticLevel = "info" | "warn" | "error";

export type SyncDiagnosticPhase =
  | "bootstrap"
  | "push"
  | "pull"
  | "checksum"
  | "rebase"
  | "blob"
  | "auth"
  | "leader"
  | "storage"
  | "gc";

export interface SyncDiagnosticEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly level: SyncDiagnosticLevel;
  readonly phase: SyncDiagnosticPhase;
  readonly message: string;
  readonly detail?: Readonly<Record<string, unknown>> | undefined;
}

export interface AutoMergeReviewRecord {
  readonly id: string;
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly mergedVersion: number;
  readonly baseContentMarkdown: string;
  readonly mergedContentMarkdown: string;
  readonly orphanedCommentIds: readonly EntityCommentId[];
  readonly mergedAt: string;
  readonly dismissed: boolean;
}

/**
 * Payload-free view of an auto-merge review for state refreshes and retention pruning. Reviews store
 * two full copies of the document body, so counting them must never read those bodies.
 */
export interface AutoMergeReviewSummary {
  readonly id: string;
  readonly documentId: DocumentId;
  readonly mergedAt: string;
  readonly dismissed: boolean;
}

export interface ClientAliasMapping {
  readonly entityType: OpenEntityType;
  readonly clientEntityId: string;
  readonly canonicalEntityId: string;
}

export interface OutboxEscapeBundle {
  readonly exportedAt: string;
  readonly namespace: string;
  readonly mutations: readonly OutboxMutationRecord[];
  readonly deadLetters: readonly DeadLetterRecord[];
  readonly pendingBlobs: ReadonlyArray<
    Omit<LocalPendingBlobRecord, "bytes"> & { readonly base64: string }
  >;
}

export interface EntityDeleteRef {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
}

export type ReplicaDeleteRef = EntityDeleteRef;

export interface ApplyEntriesMonotonicOptions {
  /** Bypass monotonic version/seq skip guards for server-authoritative repair writes. */
  readonly authoritative?: boolean | undefined;
}

export interface ApplyEntriesMonotonicResult {
  readonly appliedCount: number;
  readonly skippedStaleCount: number;
  readonly appliedEntities: readonly EntityRef[];
  readonly deletedEntities: readonly EntityRef[];
}

/**
 * Serializable optimistic replica projection applied atomically alongside one or more
 * outbox mutations inside the same SQLite transaction (and forwarded cleanly over Tab RPC).
 */
export interface AtomicReplicaProjection {
  readonly puts?: readonly StoredSyncEntity[] | undefined;
  readonly deletes?: readonly EntityDeleteRef[] | undefined;
  readonly metaUpdate?: Partial<ReplicaSyncMeta> | undefined;
}

/**
 * Platform-neutral transaction-scoped Outbox + Replica handles sharing one underlying
 * exclusive database transaction so SDK/engine callers never touch `SqliteExecutor`.
 */
export interface AtomicSyncWriteTxContext {
  readonly outbox: Pick<
    LocalOutboxStore,
    | "listAliases"
    | "nextClientSeq"
    | "runAtomicOutboxTx"
    | "getRpcDedup"
    | "putRpcDedup"
    | "getRpcDedupPrunedBeforeMs"
  >;
  readonly replica: Pick<
    LocalReplicaStore,
    "getEntity" | "listEntities" | "applyEntriesMonotonic" | "deleteByRoot" | "deleteEntity"
  >;
}

export type RunAtomicWriteTxFn = <T>(
  fn: (tx: AtomicSyncWriteTxContext) => Promise<T>,
) => Promise<T>;

export type MutationBatchAtomicity = "atomic" | "independent" | "outline_sequence";

export interface EnqueueWithProjectionResult {
  readonly record: OutboxMutationRecord;
  readonly appliedEntities: readonly EntityRef[];
  readonly deletedEntities: readonly EntityRef[];
}

export interface EnqueueGroupWithProjectionResult {
  readonly records: readonly OutboxMutationRecord[];
  readonly appliedEntities: readonly EntityRef[];
  readonly deletedEntities: readonly EntityRef[];
}

export type ReplicaQueryEntity<T = unknown> = StoredSyncEntity<T>;

export interface ObjectQueryResult<T = ReplicaQueryEntity> {
  readonly items: readonly T[];
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface LocalReplicaStore {
  readonly namespace: string;
  getMeta(): Promise<ReplicaSyncMeta | null>;
  putMeta(meta: ReplicaSyncMeta): Promise<void>;
  getEntity<T = unknown>(
    entityType: OpenEntityType,
    entityId: string,
  ): Promise<StoredSyncEntity<T> | null>;
  listEntities<T = unknown>(
    entityType: OpenEntityType,
    filter?: {
      readonly spaceId?: SpaceId | undefined;
      readonly scopeRootType?: OpenEntityType | undefined;
      readonly scopeRootId?: string | undefined;
    },
  ): Promise<StoredSyncEntity<T>[]>;
  listAllEntities(): Promise<StoredSyncEntity[]>;
  /**
   * Applies a monotonic batch of puts + tombstones.
   *
   * Tombstone cascade contract (identical for every implementation — Memory / SQLite /
   * IndexedDB — so Web and Native-First Mobile never diverge), driven from `ENTITY_REGISTRY`:
   * - `space`, `project`, `document`, `task`, `outline_node`, `entity_comment`, `attachment_meta`,
   *   etc. cascade deterministically across multi-hop relations (`cascadeOnDelete`,
   *   `scopeRootType`/`scopeRootId`, and `spaceId`) with cycle protection.
   * - Leaf entity types delete their own key.
   *
   * Servers may emit a single root tombstone when an entity leaves a scope or is deleted,
   * so implementations that skip transitive closure leak orphans and drift against server
   * bucket checksums.
   */
  applyEntriesMonotonic(
    entries: readonly StoredSyncEntity[],
    deletes?: readonly EntityDeleteRef[],
    metaUpdate?: Partial<ReplicaSyncMeta>,
    options?: ApplyEntriesMonotonicOptions,
  ): Promise<ApplyEntriesMonotonicResult>;
  hasAnyEntities?(entityTypes?: readonly OpenEntityType[]): Promise<boolean>;
  deleteByRoot(entityType: OpenEntityType, entityId: string): Promise<number>;
  deleteEntity(entityType: OpenEntityType, entityId: string): Promise<void>;
  computeLocalBucketChecksums(
    entityTypes?: readonly OpenEntityType[],
  ): Promise<SyncChecksumBucket[]>;
  clearSearchIndex?(): Promise<number>;
  clearAll(): Promise<void>;
  queryEntitiesByAst?(
    ast: ObjectQueryAST,
    scopeFilter: ObjectQueryScopeFilter,
  ): Promise<ObjectQueryResult<ReplicaQueryEntity>>;
  queryEntityIdsByAst?(
    ast: ObjectQueryAST,
    scopeFilter: ObjectQueryScopeFilter,
  ): Promise<ObjectQueryIdPage>;
  getEntitiesByKeys?(entityKeys: readonly string[]): Promise<StoredSyncEntity[]>;
  selfHealReset(): Promise<void>;
  close(): Promise<void>;
}

export interface ObjectQueryIdPage {
  readonly entityKeys: readonly string[];
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface ExternalBlobStorage {
  put(namespace: string, attachmentId: AttachmentId, bytes: Uint8Array): Promise<string>;
  get(ref: string): Promise<Uint8Array>;
  delete(ref: string): Promise<void>;
  clearNamespace(namespace: string): Promise<void>;
  listNamespaceRefs?(namespace: string): Promise<readonly string[]>;
}

export interface RpcDedupRecord {
  readonly requestId: string;
  readonly sessionGeneration: number;
  readonly resultJson: string;
  readonly createdAt: number;
}

export type RpcDedupErrorCode =
  | "RPC_REQUEST_EXPIRED"
  | "RPC_STALE_GENERATION"
  | "RPC_DEDUP_CACHE_CORRUPT";

export type SqliteJournalMode = "DELETE" | "WAL" | "TRUNCATE" | "PERSIST" | "MEMORY" | "OFF";
export type SqliteSynchronousMode = "OFF" | "NORMAL" | "FULL" | "EXTRA";

export interface SqlitePragmaOptions {
  readonly journalMode?: SqliteJournalMode | undefined;
  readonly synchronous?: SqliteSynchronousMode | undefined;
  readonly cacheSizeKiB?: number | undefined;
  readonly ensureIncrementalVacuumViaVacuum?: boolean | undefined;
}

export interface SqlitePragmaSnapshot {
  readonly foreignKeys: number;
  readonly autoVacuum: number;
  readonly cacheSize: number;
  readonly tempStore: number;
  readonly journalMode: string;
  readonly synchronous: number;
}

export interface SqliteIntegrityCheckResult {
  readonly ok: boolean;
  readonly messages: readonly string[];
}

export interface OutboxTxContext {
  /** Allocate each final envelope inside the current write transaction, never via a nested BEGIN. */
  nextClientSeq(): Promise<number>;
  getAllMutations(): Promise<OutboxMutationRecord[]>;
  putMutation(record: OutboxMutationRecord): Promise<void>;
  deleteMutation(mutationId: string): Promise<void>;
  deleteMutations?(mutationIds: readonly string[]): Promise<void>;
  putDeadLetter(record: DeadLetterRecord): Promise<void>;
  deleteDeadLetter(mutationId: string): Promise<void>;
  putAlias(entityType: OpenEntityType, clientEntityId: string, canonicalEntityId: string): Promise<void>;
  putMergeReview(review: AutoMergeReviewRecord): Promise<void>;
  getRpcDedup?(requestId: string): Promise<RpcDedupRecord | null>;
  putRpcDedup?(record: RpcDedupRecord): Promise<void>;
  getRpcDedupPrunedBeforeMs?(): Promise<number | null>;
}

export interface LocalOutboxStore {
  readonly namespace: string;
  enqueue(record: OutboxMutationRecord): Promise<void>;
  listMutations(filter?: {
    readonly status?: OutboxMutationStatus | readonly OutboxMutationStatus[] | undefined;
    readonly partitionKey?: string | undefined;
  }): Promise<OutboxMutationRecord[]>;
  getMutation(mutationId: string): Promise<OutboxMutationRecord | null>;
  updateMutation(
    mutationId: string,
    updater: (prev: OutboxMutationRecord) => OutboxMutationRecord,
  ): Promise<OutboxMutationRecord | null>;
  runAtomicOutboxTx<T>(fn: (tx: OutboxTxContext) => Promise<T>): Promise<T>;
  listDeadLetters(): Promise<DeadLetterRecord[]>;
  putDeadLetter(record: DeadLetterRecord): Promise<void>;
  deleteDeadLetter(mutationId: string): Promise<void>;
  putPendingBlob(blob: LocalPendingBlobRecord): Promise<void>;
  getPendingBlob(attachmentId: AttachmentId): Promise<LocalPendingBlobRecord | null>;
  listPendingBlobs(): Promise<LocalPendingBlobRecord[]>;
  /** Lightweight projection of `listPendingBlobs` without the staged `bytes` payload. */
  listPendingBlobSummaries(): Promise<LocalPendingBlobSummary[]>;
  updatePendingBlob(
    attachmentId: AttachmentId,
    patch: Partial<LocalPendingBlobRecord>,
  ): Promise<void>;
  deletePendingBlob(attachmentId: AttachmentId): Promise<void>;
  listActiveBlobStorageRefs?(): Promise<ReadonlySet<string>>;
  /**
   * Returns true while any external sidecar `stageBlobBytes` -> SQLite commit sequence is in flight
   * on this store instance so orphan sidecar reaping never races an uncommitted upload.
   */
  hasInFlightBlobStaging?(): boolean;
  appendDiagnostic(entry: SyncDiagnosticEntry): Promise<void>;
  listDiagnostics(): Promise<SyncDiagnosticEntry[]>;
  putMergeReview(review: AutoMergeReviewRecord): Promise<void>;
  listMergeReviews(): Promise<AutoMergeReviewRecord[]>;
  /** Lightweight projection of `listMergeReviews` without either document body copy. */
  listMergeReviewSummaries(): Promise<AutoMergeReviewSummary[]>;
  dismissMergeReview(reviewId: string): Promise<void>;
  putAlias(entityType: OpenEntityType, clientEntityId: string, canonicalEntityId: string): Promise<void>;
  listAliases(): Promise<readonly ClientAliasMapping[]>;
  nextClientSeq(): Promise<number>;
  getPendingCount(): Promise<number>;
  exportEscapeBundle(): Promise<OutboxEscapeBundle>;
  getRpcDedup?(requestId: string): Promise<RpcDedupRecord | null>;
  putRpcDedup?(record: RpcDedupRecord): Promise<void>;
  getRpcDedupPrunedBeforeMs?(): Promise<number | null>;
  pruneRpcDedup?(cutoffMs: number): Promise<number>;
  clearAll(): Promise<void>;
  close(): Promise<void>;
}

declare module "../core/engine-types.ts" {
  interface EnqueueMutationWithProjectionInput {
    readonly sessionGeneration?: number | undefined;
    readonly sentAtMs?: number | undefined;
  }

  interface EnqueueMutationGroupWithProjectionInput {
    readonly sessionGeneration?: number | undefined;
    readonly sentAtMs?: number | undefined;
  }

  interface SyncTabRpcForwarder {
    enqueueMutation(input: {
      readonly clientId: string;
      readonly op: SyncMutationOp;
      readonly groupId?: string | undefined;
      readonly nowIso: string;
      readonly nowMs: number;
      readonly requestId?: string | undefined;
      readonly sessionGeneration?: number | undefined;
      readonly sentAtMs?: number | undefined;
    }): Promise<OutboxMutationRecord>;
    enqueueMutationGroup(input: {
      readonly clientId: string;
      readonly ops: readonly SyncMutationOp[];
      readonly groupId?: string | undefined;
      readonly nowIso: string;
      readonly nowMs: number;
      readonly requestId?: string | undefined;
      readonly sessionGeneration?: number | undefined;
      readonly sentAtMs?: number | undefined;
    }): Promise<readonly OutboxMutationRecord[]>;
    enqueueMutationWithProjection(input: {
      readonly clientId: string;
      readonly op: SyncMutationOp;
      readonly projection?: AtomicReplicaProjection | undefined;
      readonly groupId?: string | undefined;
      readonly nowIso: string;
      readonly nowMs: number;
      readonly requestId?: string | undefined;
      readonly followUpMutationId?: string | null | undefined;
      readonly sessionGeneration?: number | undefined;
      readonly sentAtMs?: number | undefined;
    }): Promise<EnqueueWithProjectionResult>;
    enqueueMutationGroupWithProjection(input: {
      readonly clientId: string;
      readonly ops: readonly SyncMutationOp[];
      readonly atomicity: MutationBatchAtomicity;
      readonly projection?: AtomicReplicaProjection | undefined;
      readonly groupId?: string | undefined;
      readonly nowIso: string;
      readonly nowMs: number;
      readonly requestId?: string | undefined;
      readonly sessionGeneration?: number | undefined;
      readonly sentAtMs?: number | undefined;
    }): Promise<EnqueueGroupWithProjectionResult>;
  }
}
