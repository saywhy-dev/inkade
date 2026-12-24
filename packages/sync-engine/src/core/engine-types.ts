import type {
  AppliedMutationObservation,
  AttachmentId,
  DocumentId,
  DocumentKind,
  EntityRef,
  OpenEntityType,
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
  OutboxMutationStatus,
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

export type ConfirmedBaselineSlot =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly entity: StoredSyncEntity };

export interface PersistedDiscardedMutationEntry {
  readonly namespace: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly mutationId: string;
  readonly reason: "accepted_server" | "explicit_discard";
}

export type ReplicaSyncMetaWithProjectionState = ReplicaSyncMeta & {
  readonly confirmedBaselines?: Readonly<Record<string, ConfirmedBaselineSlot>> | undefined;
  readonly discardedMutations?: readonly PersistedDiscardedMutationEntry[] | undefined;
};

export interface SyncReplicaDeltaEvent {
  readonly upserts: readonly EntityRef[];
  readonly deletes: readonly EntityRef[];
  readonly reset: boolean;
  readonly source: SyncReplicaDeltaSource;
  readonly replaceKeys?: readonly string[] | undefined;
  readonly authoritativeReplace?: boolean | undefined;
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
    readonly followUpMutationId?: string | null | undefined;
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
  /**
   * Optional immediately preceding mutation ID on the same entity. Resolved atomically inside
   * `serializeOutboxOp` so if that mutation settled between caller inspection and outbox lock
   * acquisition, an `object.patch`'s `expectedVersion` (and matching projection version) advances
   * to the settled server version instead of triggering a self-inflicted `metadata_version_conflict`.
   */
  readonly followUpMutationId?: string | null | undefined;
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

export type DiscardDependentAction = "drop" | "keep_detached";

export interface DiscardAffectedEntitySummary {
  readonly mutationId: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly op: SyncMutationOp["op"];
  readonly relation: "target" | "same_group" | "transitive_dependent";
  readonly status: OutboxMutationStatus | "dead_letter";
  readonly groupId: string | null;
}

export interface DiscardMutationPreview {
  readonly kind: "dead_letter" | "blocked_mutation";
  readonly targetMutationId: string;
  readonly groupId: string | null;
  readonly isAtomicGroup: boolean;
  readonly hasDependents: boolean;
  readonly affectedMutationIds: readonly string[];
  readonly totalCount: number;
  readonly sameGroupCount: number;
  readonly transitiveDependentCount: number;
  readonly entitySummaries: readonly DiscardAffectedEntitySummary[];
  readonly allowedDependentActions: readonly DiscardDependentAction[];
}

export interface DiscardPreviewDiff {
  readonly expectedMutationIds: readonly string[];
  readonly actualMutationIds: readonly string[];
  readonly addedMutationIds: readonly string[];
  readonly removedMutationIds: readonly string[];
}

export interface DiscardMutationOptions {
  readonly dependentAction?: DiscardDependentAction | undefined;
  readonly expectedAffectedIds?: readonly string[] | undefined;
}

export type DiscardDeadLetterOptions = DiscardMutationOptions;
export type DiscardBlockedMutationOptions = DiscardMutationOptions;

export interface DeadLetterExportPayload {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly mutationId: string;
  readonly groupId: string | null;
  readonly partitionKey: string;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly failedAt: string;
  readonly retryable: boolean;
  readonly dependsOn: readonly string[];
  readonly derivedFromMutationId: string | null;
  readonly op: SyncMutationOp;
}

export type BlockedMutationRecoveryAction = "retry" | "discard";

export interface BlockedMutationDetail {
  readonly mutation: OutboxMutationRecord;
  readonly deadLetterBlockerIds: readonly string[];
  readonly conflictBlockerIds: readonly string[];
  readonly canRetryDirectly: boolean;
  readonly allowedActions: readonly BlockedMutationRecoveryAction[];
}

export interface SyncEngineOperationErrorDetails {
  readonly latestPreview?: DiscardMutationPreview | undefined;
  readonly diff?: DiscardPreviewDiff | undefined;
}

export interface VerifyReplicaResult {
  readonly verifiedAt: string;
  readonly lastSeq: number;
  readonly syncEpoch: string;
  readonly driftedBuckets: number;
  readonly repaired: boolean;
  readonly rebootstrapped?: boolean | undefined;
}

export type SyncEngineOperationErrorCode =
  | "OFFLINE"
  | "REPLICA_NOT_BOOTSTRAPPED"
  | "NOT_LEADER"
  | "PENDING_MUTATIONS"
  | "REPLICA_STALE"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "PROTOCOL_MISMATCH_BLOCKED"
  | "INVALID_SYNC_RESPONSE"
  | "DISCARD_CONFIRMATION_REQUIRED"
  | "DISCARD_PREVIEW_STALE"
  | "ATOMIC_GROUP_CANNOT_DETACH"
  | "DEPENDENT_MUTATION_IN_FLIGHT";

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
  notifyReplicaDelta?: ((delta: SyncReplicaDeltaEvent) => void) | undefined;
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
