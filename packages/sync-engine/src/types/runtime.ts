import type {
  AttachmentId,
  AttachmentRecord,
  DocumentId,
  DocumentKind,
  EntityCommentId,
  OpenEntityType,
  SpaceId,
  SyncBlobChunkUploadResult,
  SyncChecksumsRequest,
  SyncChecksumsResponse,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  WorkspaceId,
} from "@inkade/core";
import type {
  ProtocolMismatchBlockedReason,
  ProtocolMismatchNamespaceReport,
  ProtocolMismatchReport,
} from "../core/protocol-mismatch-guard.ts";

export interface SyncOversizeEntityPayload {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly contentSha256: string;
  readonly data: unknown;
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
    entityType: OpenEntityType,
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
  readonly orphanedCommentIds: readonly EntityCommentId[];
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
  readonly blockedCount?: number | undefined;
  readonly deadLetterCount: number;
  readonly pendingBlobCount: number;
  readonly mergeReviewCount: number;
  readonly lastSyncAt: string | null;
  readonly lastError: string | null;
  readonly quotaDegradedLevel: 0 | 1 | 2 | 3;
  readonly droppedLegacyMutationsCount: number;
  readonly protocolMismatchBlocked?: boolean | undefined;
  readonly blockedReason?: ProtocolMismatchBlockedReason | null | undefined;
  readonly protocolMismatch?: ProtocolMismatchReport | null | undefined;
  readonly inactiveNamespaceDiagnostics?:
    | readonly ProtocolMismatchNamespaceReport[]
    | undefined;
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

export interface SyncSearchEnrichedQueryOptions extends SyncSearchQueryOptions {
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | undefined;
}

export interface SyncSearchEnrichedHit extends SyncSearchHit {
  readonly title: string;
  readonly slug: string;
  readonly kind: DocumentKind;
  readonly excerpt: string;
  readonly tags: readonly string[];
}

export interface SyncSearchIndex {
  upsertDocuments(docs: readonly SyncSearchDocInput[]): Promise<void>;
  removeDocuments(docIds: readonly DocumentId[]): Promise<void>;
  replaceAll(docs: readonly SyncSearchDocInput[]): Promise<void>;
  search(query: string, options?: SyncSearchQueryOptions): Promise<SyncSearchHit[]>;
  searchEnriched?(
    query: string,
    options?: SyncSearchEnrichedQueryOptions,
  ): Promise<SyncSearchEnrichedHit[]>;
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

export type SqliteBatchStatementKind = "exec" | "run" | "get" | "all";

export interface SqliteBatchStatement {
  readonly kind?: SqliteBatchStatementKind | undefined;
  readonly sql: string;
  readonly params?: readonly unknown[] | undefined;
}

export interface SqliteBatchResult {
  readonly changes?: number | undefined;
  readonly lastInsertRowid?: number | bigint | undefined;
  readonly row?: Record<string, unknown> | null | undefined;
  readonly rows?: readonly Record<string, unknown>[] | undefined;
}

export interface SqliteExecutor {
  exec(sql: string): Promise<void> | void;
  run(sql: string, params?: readonly unknown[]): Promise<SqliteStatementResult> | SqliteStatementResult;
  get<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T | null | undefined> | T | null | undefined;
  all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]> | T[];
  /**
   * Executes a sequence of parameterized statements in one round-trip.
   * - Top-level `executor.batch`: opens a single atomic transaction and rolls back on any error.
   * - Transaction-bound `tx.batch`: executes sequentially on that active transaction without
   *   starting a nested transaction or re-entering queue locks.
   */
  batch?(statements: readonly SqliteBatchStatement[]): Promise<readonly SqliteBatchResult[]>;
  /**
   * Opens one exclusive transaction and hands `fn` the dedicated handle every in-transaction
   * statement must use.
   */
  transaction?<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T>;
}
