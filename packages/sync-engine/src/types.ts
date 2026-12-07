import type {
  AttachmentId,
  AttachmentRecord,
  DocumentId,
  HighlightId,
  SpaceId,
  SyncBlobChunkUploadResult,
  SyncChecksumBucket,
  SyncChecksumsRequest,
  SyncChecksumsResponse,
  SyncEntityType,
  SyncMutationOp,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  WorkspaceId,
} from "@inkade/core";

export interface SyncOversizeEntityPayload {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly contentSha256: string;
  readonly data: unknown;
}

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
  readonly documentId: DocumentId | null;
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
}

export interface OutboxMutationRecord {
  readonly mutationId: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly partitionKey: string;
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
  readonly dependsOn: readonly string[];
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
  readonly orphanedHighlightIds: readonly HighlightId[];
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
      readonly documentId?: DocumentId | undefined;
    },
  ): Promise<StoredSyncEntity<T>[]>;
  listAllEntities(): Promise<StoredSyncEntity[]>;
  applyEntriesMonotonic(
    entries: readonly StoredSyncEntity[],
    deletes?: readonly EntityDeleteRef[],
    metaUpdate?: Partial<ReplicaSyncMeta>,
  ): Promise<{ readonly appliedCount: number; readonly skippedStaleCount: number }>;
  deleteByRoot(entityType: "space" | "document", entityId: string): Promise<number>;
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
  updatePendingBlob(
    attachmentId: AttachmentId,
    patch: Partial<LocalPendingBlobRecord>,
  ): Promise<void>;
  deletePendingBlob(attachmentId: AttachmentId): Promise<void>;
  appendDiagnostic(entry: SyncDiagnosticEntry): Promise<void>;
  listDiagnostics(): Promise<SyncDiagnosticEntry[]>;
  putMergeReview(review: AutoMergeReviewRecord): Promise<void>;
  listMergeReviews(): Promise<AutoMergeReviewRecord[]>;
  dismissMergeReview(reviewId: string): Promise<void>;
  putAlias(entityType: SyncEntityType, clientEntityId: string, canonicalEntityId: string): Promise<void>;
  listAliases(): Promise<readonly ClientAliasMapping[]>;
  nextClientSeq(): Promise<number>;
  getPendingCount(): Promise<number>;
  exportEscapeBundle(): Promise<OutboxEscapeBundle>;
  clearAll(): Promise<void>;
  close(): Promise<void>;
}

export interface SyncTransportWhoAmI {
  readonly workspaceId: WorkspaceId;
  readonly actorKey: string;
  readonly serverInstanceId?: string | undefined;
}

export interface SyncTransportUploadAttachmentInput {
  readonly id: AttachmentId;
  readonly documentId?: DocumentId | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface SyncTransport {
  whoami?(options?: { readonly signal?: AbortSignal | undefined }): Promise<SyncTransportWhoAmI>;
  push(
    req: SyncPushRequest,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<SyncPushResponse>;
  pull(
    req: SyncPullRequest,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<SyncPullResponse>;
  checksums(
    req: SyncChecksumsRequest,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<SyncChecksumsResponse>;
  uploadBlobChunk(
    sha256: string,
    index: number,
    totalChunks: number,
    bytes: Uint8Array,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<SyncBlobChunkUploadResult>;
  getOversizeEntity(
    entityType: SyncEntityType,
    entityId: string,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<SyncOversizeEntityPayload>;
  uploadAttachment(
    input: SyncTransportUploadAttachmentInput,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<{ readonly attachment: AttachmentRecord }>;
}

export type LeaderElectionEvent =
  | { readonly type: "leader_changed"; readonly isLeader: boolean }
  | { readonly type: "sync_poke"; readonly sourceClientId: string }
  | { readonly type: "state_updated"; readonly state: SyncEngineState }
  | { readonly type: "db_closing" };

export interface LeaderElector {
  readonly isLeader: boolean;
  start(
    onLeaderChange: (isLeader: boolean) => void,
    onPeerMessage?: (event: LeaderElectionEvent) => void,
  ): Promise<void>;
  broadcast(event: LeaderElectionEvent): void;
  release(): Promise<void>;
}

export interface ActiveEditorRebaseEvent {
  readonly documentId: DocumentId;
  readonly expectedBaseSha256: string;
  readonly mergedContentMarkdown: string;
  readonly mergedVersion: number;
  readonly orphanedHighlightIds: readonly HighlightId[];
}

export interface ActiveEditorRebaseBridge {
  applyNonDestructiveRebase(
    event: ActiveEditorRebaseEvent,
  ): Promise<{ readonly applied: boolean; readonly currentSha256?: string | undefined }>;
}

export type SyncAuthAction =
  | { readonly kind: "session_expired"; readonly message: string }
  | { readonly kind: "token_revoked"; readonly message: string };

export type SyncEnginePhase =
  | "idle"
  | "bootstrapping"
  | "syncing"
  | "offline"
  | "paused_session_expired"
  | "revoked"
  | "degraded_quota";

export interface SyncEngineState {
  readonly phase: SyncEnginePhase;
  readonly online: boolean;
  readonly isLeader: boolean;
  readonly namespace: string;
  readonly clientId: string;
  readonly serverInstanceId: string | null;
  readonly syncEpoch: string | null;
  readonly lastSeq: number;
  readonly bootstrapComplete: boolean;
  readonly pendingCount: number;
  readonly inFlightCount: number;
  readonly conflictCount: number;
  readonly deadLetterCount: number;
  readonly pendingBlobCount: number;
  readonly mergeReviewCount: number;
  readonly lastSyncAt: string | null;
  readonly lastError: string | null;
  readonly quotaDegradedLevel: 0 | 1 | 2 | 3;
}

export interface SyncSearchDocInput {
  readonly id: DocumentId;
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly contentText: string;
  readonly tags: readonly string[];
  readonly updatedAt: string;
}

export interface SyncSearchHit {
  readonly id: DocumentId;
  readonly spaceId: SpaceId;
  readonly updatedAt: string;
  readonly score: number;
  readonly terms: readonly string[];
}

export interface SyncSearchQueryOptions {
  readonly limit?: number | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SyncSearchIndex {
  upsertDocuments(docs: readonly SyncSearchDocInput[]): Promise<void>;
  removeDocuments(docIds: readonly DocumentId[]): Promise<void>;
  replaceAll(docs: readonly SyncSearchDocInput[]): Promise<void>;
  search(query: string, options?: SyncSearchQueryOptions): Promise<SyncSearchHit[]>;
  exportChunks(maxChunkBytes?: number): Promise<readonly string[]>;
  importChunks(chunks: readonly string[]): Promise<void>;
  clear(): Promise<void>;
  getStats(): Promise<{ readonly docCount: number; readonly estimatedBytes: number }>;
}

export type AttachmentResolveResult =
  | { readonly status: "ready"; readonly url: string; readonly release: () => void }
  | { readonly status: "uploading" }
  | { readonly status: "unavailable"; readonly reason: string };

export interface AttachmentResolver {
  resolve(
    attachmentId: AttachmentId,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<AttachmentResolveResult>;
  invalidate(attachmentId?: AttachmentId): void;
  dispose(): void;
}

export interface SqliteStatementResult {
  readonly changes?: number | undefined;
  readonly lastInsertRowid?: number | bigint | undefined;
}

export interface SqliteExecutor {
  exec(sql: string): Promise<void> | void;
  run(sql: string, params?: readonly unknown[]): Promise<SqliteStatementResult> | SqliteStatementResult;
  get<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T | null | undefined> | T | null | undefined;
  all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]> | T[];
  transaction?<T>(fn: () => Promise<T> | T): Promise<T>;
}
