import type {
  AppliedMutationObservation,
  AttachmentId,
  DocumentId,
  DocumentKind,
  EntityRef,
  SpaceId,
  SyncMutationOp,
} from "@inkade/core";
import type {
  ActiveEditorRebaseBridge,
  AtomicReplicaProjection,
  EnqueueGroupWithProjectionResult,
  EnqueueWithProjectionResult,
  EntityDeleteRef,
  LeaderElector,
  LocalOutboxStore,
  LocalReplicaStore,
  MutationBatchAtomicity,
  OutboxMutationRecord,
  ReplicaSyncMeta,
  RunAtomicWriteTxFn,
  StoredSyncEntity,
  SyncAuthAction,
  SyncDiagnosticLevel,
  SyncDiagnosticPhase,
  SyncEnginePhase,
  SyncEngineState,
  SyncSearchDocInput,
  SyncSearchIndex,
  SyncTransport,
} from "../types/index.ts";
import type { AttachmentSyncManager } from "./attachment-gc.ts";
import type {
  PersistedNamespaceSnapshotSource,
  ProtocolMismatchBlockedReason,
  ProtocolMismatchReport,
  UncommittedDraftCompatibilityInfo,
} from "./protocol-mismatch-guard.ts";

export interface SyncLocalProjectionEvent {
  readonly kind: "conflict_resolution" | "merge_review_rollback";
  readonly action:
    | "keep_local"
    | "accept_server"
    | "manual_merge"
    | "duplicate_as_new"
    | "rollback_merge_review";
  readonly documentIds: readonly string[];
  readonly outlineNode?: {
    readonly documentId: string;
    readonly nodeId: string;
  } | undefined;
}

export type SyncReplicaDeltaSource =
  | "apply"
  | "delete"
  | "delete_root"
  | "clear"
  | "self_heal_reset";

export interface SyncReplicaDeltaEvent {
  readonly upserts: readonly EntityRef[];
  readonly deletes: readonly EntityRef[];
  readonly reset: boolean;
  readonly source: SyncReplicaDeltaSource;
}

export interface SyncEngineOptions {
  readonly clientId?: string | undefined;
  readonly namespace: string;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly runAtomicWriteTx?: RunAtomicWriteTxFn | undefined;
  readonly transport: SyncTransport;
  readonly leaderElector?: LeaderElector | undefined;
  readonly searchIndex?: SyncSearchIndex | undefined;
  readonly editorRebaseBridge?: ActiveEditorRebaseBridge | undefined;
  readonly onAuthAction?: ((action: SyncAuthAction) => void | Promise<void>) | undefined;
  readonly onRevokedCleanup?: (() => void | Promise<void>) | undefined;
  readonly onQuotaDegraded?:
    | ((level: 0 | 1 | 2 | 3, error: unknown) => void | Promise<void>)
    | undefined;
  readonly onAttachmentMetaReady?: ((attachmentId: AttachmentId) => void) | undefined;
  readonly onAttachmentEvicted?:
    | ((attachmentId: AttachmentId) => void | Promise<void>)
    | undefined;
  readonly now?: (() => number) | undefined;
  readonly localDebounceMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly fallbackPullIntervalMs?: number | undefined;
  readonly checksumCooldownMs?: number | undefined;
  readonly isAttachmentInUndoStack?: ((id: AttachmentId) => boolean) | undefined;
  readonly initialOnline?: boolean | undefined;
  readonly namespaceProtocolVersion?: number | null | undefined;
  readonly uncommittedDrafts?: readonly UncommittedDraftCompatibilityInfo[] | undefined;
  readonly persistedNamespaces?:
    | readonly PersistedNamespaceSnapshotSource[]
    | (() =>
        | Promise<readonly PersistedNamespaceSnapshotSource[]>
        | readonly PersistedNamespaceSnapshotSource[])
    | undefined;
  readonly tabRpcForwarder?: SyncTabRpcForwarder | undefined;
  readonly onLeaderChange?: ((isLeader: boolean) => void) | undefined;
  readonly onLocalProjection?:
    | ((event: SyncLocalProjectionEvent) => void | Promise<void>)
    | undefined;
}

export interface SyncTabRpcForwarder {
  enqueueMutation(input: {
    readonly clientId: string;
    readonly op: SyncMutationOp;
    readonly groupId?: string | undefined;
    readonly nowIso: string;
    readonly nowMs: number;
    readonly requestId?: string | undefined;
  }): Promise<OutboxMutationRecord>;
  enqueueMutationGroup(input: {
    readonly clientId: string;
    readonly ops: readonly SyncMutationOp[];
    readonly groupId?: string | undefined;
    readonly nowIso: string;
    readonly nowMs: number;
    readonly requestId?: string | undefined;
  }): Promise<readonly OutboxMutationRecord[]>;
  enqueueMutationWithProjection(input: {
    readonly clientId: string;
    readonly op: SyncMutationOp;
    readonly projection?: AtomicReplicaProjection | undefined;
    readonly groupId?: string | undefined;
    readonly nowIso: string;
    readonly nowMs: number;
    readonly requestId?: string | undefined;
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
  }): Promise<EnqueueGroupWithProjectionResult>;
}

export interface EnqueueMutationWithProjectionInput {
  readonly op: SyncMutationOp;
  readonly projection?: AtomicReplicaProjection | undefined;
  readonly groupId?: string | undefined;
  readonly requestId?: string | undefined;
}

export interface EnqueueMutationGroupWithProjectionInput {
  readonly ops: readonly SyncMutationOp[];
  readonly atomicity?: MutationBatchAtomicity | undefined;
  readonly projection?: AtomicReplicaProjection | undefined;
  readonly groupId?: string | undefined;
  readonly requestId?: string | undefined;
}

export interface EnqueueDraftContentInput {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly baseContentSha256?: string | undefined;
  readonly contentMarkdown: string;
  readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
}

export interface StageOfflineAttachmentInput {
  readonly documentId: DocumentId | null;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface StageOfflineAttachmentResult {
  readonly attachmentId: AttachmentId;
  readonly downloadUrl: string;
  readonly sha256: string;
}

export interface ResolveConflictDuplicateInput {
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly kind: DocumentKind;
}

export interface DiscardDeadLetterOptions {
  readonly dependentAction?: "drop" | "unblock" | undefined;
}

export interface VerifyReplicaResult {
  readonly verifiedAt: string;
  readonly lastSeq: number;
  readonly syncEpoch: string;
  readonly driftedBuckets: number;
  readonly repaired: boolean;
}

export type SyncEngineOperationErrorCode =
  | "OFFLINE"
  | "REPLICA_NOT_BOOTSTRAPPED"
  | "NOT_LEADER"
  | "PENDING_MUTATIONS"
  | "REPLICA_STALE"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "PROTOCOL_MISMATCH_BLOCKED";

export interface PendingDraftEntry {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly baseContentSha256?: string | undefined;
  readonly contentMarkdown: string;
  readonly referencedAttachmentIds: readonly AttachmentId[];
}

export interface EngineHydratedPullBatch {
  readonly puts: StoredSyncEntity[];
  readonly deletes: EntityDeleteRef[];
  readonly searchUpserts: SyncSearchDocInput[];
  readonly searchDeletes: DocumentId[];
}

export interface EngineCachedCounts {
  pendingCount: number;
  inFlightCount: number;
  conflictCount: number;
  blockedCount?: number | undefined;
  deadLetterCount: number;
  pendingBlobCount: number;
  mergeReviewCount: number;
}

export interface EngineMutableState {
  started: boolean;
  online: boolean;
  phase: SyncEnginePhase;
  isLeader: boolean;
  currentPushBatchSize: number;
  lastSyncAt: string | null;
  lastError: string | null;
  quotaDegradedLevel: 0 | 1 | 2 | 3;
  droppedLegacyMutationsCount: number;
  protocolMismatchBlocked: boolean;
  blockedReason: ProtocolMismatchBlockedReason | null;
  protocolMismatchReport: ProtocolMismatchReport | null;
  cachedMeta: ReplicaSyncMeta | null;
  cachedStateSnapshot: SyncEngineState | null;
  cachedCounts: EngineCachedCounts;
  stopController: AbortController;
  onlineController: AbortController;
}

export interface EngineRuntimeContext {
  readonly clientId: string;
  readonly namespace: string;
  readonly replicaStore: LocalReplicaStore;
  readonly rawReplicaStore?: LocalReplicaStore | undefined;
  readonly outboxStore: LocalOutboxStore;
  readonly runAtomicWriteTx?: RunAtomicWriteTxFn | undefined;
  readonly transport: SyncTransport;
  readonly leaderElector: LeaderElector;
  readonly searchIndex: SyncSearchIndex | undefined;
  readonly editorRebaseBridge: ActiveEditorRebaseBridge | undefined;
  readonly onAuthAction: ((action: SyncAuthAction) => void | Promise<void>) | undefined;
  readonly onRevokedCleanup: (() => void | Promise<void>) | undefined;
  readonly onQuotaDegraded:
    | ((level: 0 | 1 | 2 | 3, error: unknown) => void | Promise<void>)
    | undefined;
  readonly onAttachmentMetaReady: ((attachmentId: AttachmentId) => void) | undefined;
  readonly onAttachmentEvicted:
    | ((attachmentId: AttachmentId) => void | Promise<void>)
    | undefined;
  readonly now: () => number;
  readonly localDebounceMs: number;
  readonly requestTimeoutMs: number;
  readonly fallbackPullIntervalMs: number;
  readonly checksumCooldownMs: number;
  readonly isAttachmentInUndoStack: ((id: AttachmentId) => boolean) | undefined;
  readonly attachmentManager: AttachmentSyncManager;
  readonly namespaceProtocolVersion: number | null | undefined;
  uncommittedDrafts: readonly UncommittedDraftCompatibilityInfo[] | undefined;
  readonly persistedNamespaces: SyncEngineOptions["persistedNamespaces"];
  readonly tabRpcForwarder: SyncTabRpcForwarder | undefined;
  readonly onLeaderChange: ((isLeader: boolean) => void) | undefined;
  readonly onLocalProjection:
    | ((event: SyncLocalProjectionEvent) => void | Promise<void>)
    | undefined;
  readonly state: EngineMutableState;
  getLocalDraftCompatibilityInfos(): readonly UncommittedDraftCompatibilityInfo[];
  discardLocalDrafts?: (() => void) | undefined;
  canHitNetwork(): boolean;
  nowIso(): string;
  serializeOutboxOp<T>(fn: () => Promise<T>): Promise<T>;
  recordDiagnostic(
    level: SyncDiagnosticLevel,
    phase: SyncDiagnosticPhase,
    message: string,
    detail?: Readonly<Record<string, unknown>>,
  ): Promise<void>;
  refreshState(): Promise<void>;
  onAppliedMutationObservation?: ((observation: AppliedMutationObservation) => void) | undefined;
  emitLocalProjection(event: SyncLocalProjectionEvent): Promise<void>;
  clearTimers(): void;
  stopFallbackPullTimer(): void;
  schedulePushOrPoke(): void;
  flushLocalDraftsNow(): Promise<void>;
  enqueueMutation(
    op: SyncMutationOp,
    options?: { readonly groupId?: string | undefined },
  ): Promise<OutboxMutationRecord>;
  callWithTimeout<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T>;
}
