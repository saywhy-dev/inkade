import type {
  AttachmentId,
  DocumentId,
  EntityCommentId,
  OutlineBatchConflict,
  OutlineNodeId,
  SpaceId,
  SyncChecksumBucket,
  SyncEntityType,
  SyncMutationOp,
  WorkspaceId,
} from "@inkade/core";

export interface SyncNamespaceInput {
  readonly serverInstanceId?: string | null | undefined;
  readonly serverOrigin: string;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
}

export interface SyncNamespaceMeta {
  readonly namespace: string;
  readonly serverInstanceId: string | null;
  readonly serverOrigin: string;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly updatedAt: string;
}

export interface StoredSyncEntity<T = unknown> {
  readonly key: string;
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly spaceId: SpaceId | null;
  readonly scopeRootType: SyncEntityType | null;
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
}

export interface SearchIndexChunkRecord {
  readonly chunkId: string;
  readonly generation: string;
  readonly seq: number;
  readonly index: number;
  readonly totalChunks: number;
  readonly data: string;
  readonly updatedAt: string;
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
}

export interface OutboxMutationRecord {
  readonly mutationId: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly partitionKey: string;
  readonly groupId?: string | null | undefined;
  readonly dependsOn: readonly string[];
  readonly op: SyncMutationOp;
  readonly status: OutboxMutationStatus;
  readonly retryCount: number;
  readonly nextRetryAt: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly derivedFromMutationId?: string | null | undefined;
  readonly sentContentSnapshot?: string | null | undefined;
  readonly lastErrorCode?: string | null | undefined;
  readonly lastErrorMessage?: string | null | undefined;
  readonly conflictDetail?: SyncConflictDetail | null | undefined;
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
  readonly entityType: SyncEntityType;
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
  readonly entityType: SyncEntityType;
  readonly entityId: string;
}

export interface LocalReplicaStore {
  readonly namespace: string;
  getMeta(): Promise<ReplicaSyncMeta | null>;
  putMeta(meta: ReplicaSyncMeta): Promise<void>;
  getEntity<T = unknown>(
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<StoredSyncEntity<T> | null>;
  listEntities<T = unknown>(
    entityType: SyncEntityType,
    filter?: {
      readonly spaceId?: SpaceId | undefined;
      readonly scopeRootType?: SyncEntityType | undefined;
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
  ): Promise<{ readonly appliedCount: number; readonly skippedStaleCount: number }>;
  deleteByRoot(entityType: SyncEntityType, entityId: string): Promise<number>;
  deleteEntity(entityType: SyncEntityType, entityId: string): Promise<void>;
  computeLocalBucketChecksums(
    entityTypes?: readonly SyncEntityType[],
  ): Promise<SyncChecksumBucket[]>;
  saveSearchIndexChunks(generation: string, seq: number, chunks: readonly string[]): Promise<void>;
  loadSearchIndexChunks(): Promise<{
    readonly generation: string;
    readonly seq: number;
    readonly chunks: readonly string[];
  } | null>;
  clearSearchIndexChunks(): Promise<void>;
  clearAll(): Promise<void>;
  selfHealReset(): Promise<void>;
  close(): Promise<void>;
}

export interface OutboxTxContext {
  getAllMutations(): Promise<OutboxMutationRecord[]>;
  putMutation(record: OutboxMutationRecord): Promise<void>;
  deleteMutation(mutationId: string): Promise<void>;
  putDeadLetter(record: DeadLetterRecord): Promise<void>;
  deleteDeadLetter(mutationId: string): Promise<void>;
  putAlias(entityType: SyncEntityType, clientEntityId: string, canonicalEntityId: string): Promise<void>;
  putMergeReview(review: AutoMergeReviewRecord): Promise<void>;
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
  appendDiagnostic(entry: SyncDiagnosticEntry): Promise<void>;
  listDiagnostics(): Promise<SyncDiagnosticEntry[]>;
  putMergeReview(review: AutoMergeReviewRecord): Promise<void>;
  listMergeReviews(): Promise<AutoMergeReviewRecord[]>;
  /** Lightweight projection of `listMergeReviews` without either document body copy. */
  listMergeReviewSummaries(): Promise<AutoMergeReviewSummary[]>;
  dismissMergeReview(reviewId: string): Promise<void>;
  putAlias(entityType: SyncEntityType, clientEntityId: string, canonicalEntityId: string): Promise<void>;
  listAliases(): Promise<readonly ClientAliasMapping[]>;
  nextClientSeq(): Promise<number>;
  getPendingCount(): Promise<number>;
  exportEscapeBundle(): Promise<OutboxEscapeBundle>;
  clearAll(): Promise<void>;
  close(): Promise<void>;
}
