import type { OutboxEscapeBundle } from "@inkade/sync-engine";

export type SessionLifecyclePhase =
  | "active"
  | "voluntary_exit_frozen"
  | "voluntary_exit_blocked"
  | "syncing_for_exit"
  | "exporting_backup"
  | "signed_out"
  | "paused_session_expired"
  | "revoked"
  | "cleanup_failed";

export type SessionExitAuditKind =
  | "user_sign_out"
  | "user_confirmed_discard"
  | "forced_revocation"
  | "identity_switch_purged"
  | "identity_switch_deferred"
  | "exit_blocked"
  | "backup_exported";

export type SessionExitAuditReason =
  | "token_revoked"
  | "session_revoked"
  | "permission_revoked"
  | "user_confirmed"
  | "identity_switch";

export interface SessionExitAuditCounts {
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
  readonly localDrafts: number;
}

export interface SessionLifecycleAuditEvent {
  readonly at: string;
  readonly kind: SessionExitAuditKind;
  readonly reason: SessionExitAuditReason | null;
  readonly counts: SessionExitAuditCounts;
  readonly generation: number;
}

export interface SessionIdentity {
  readonly endpoint: string;
  readonly accountId: string;
  readonly sessionId: string;
  readonly workspaceId?: string | undefined;
  readonly ownerKey: string;
}

export interface NamespaceInspectionResult {
  readonly namespace: string;
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
  readonly blockedDependencies?: number | undefined;
}

export interface SupplementalInspectionResult {
  readonly localDrafts: number;
  readonly createQueueItems: number;
}

export interface SupplementalEscapeDraft {
  readonly id: string;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly updatedAt: string;
}

export interface SessionExitNamespaceRisk {
  readonly namespace: string;
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
  readonly blockedDependencies: number;
  readonly total: number;
}

export interface SessionExitRiskTotals {
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
  readonly blockedDependencies: number;
  readonly localDrafts: number;
  readonly createQueueItems: number;
  readonly inspectionErrors: number;
  readonly all: number;
}

export interface SessionExitRiskReport {
  readonly checkedAt: string;
  readonly generation: number;
  readonly namespaces: readonly SessionExitNamespaceRisk[];
  readonly failedNamespaces: readonly string[];
  readonly totals: SessionExitRiskTotals;
  readonly blocked: boolean;
  readonly fingerprint: string;
  readonly syncError?: string | undefined;
  readonly inspectionErrorMessages?: readonly string[] | undefined;
}

export interface ArchiveCodec {
  zip(files: Readonly<Record<string, Uint8Array>>): Uint8Array;
  unzip(bytes: Uint8Array): Readonly<Record<string, Uint8Array>>;
}

export interface SessionExitBackupReceipt {
  readonly filename: string;
  readonly byteSize: number;
  readonly namespaces: number;
  readonly mutations: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly supplementalDrafts: number;
  readonly verifiedAt: string;
}

export interface PersistedGenerationFence {
  readonly generation: number;
  readonly endpoint: string;
  readonly accountId: string;
  readonly sessionId: string;
  readonly ownerKey: string;
  readonly reason: SessionExitAuditReason;
  readonly retryPending: boolean;
  readonly quarantinedNamespaces: readonly string[];
  readonly fencedAt: string;
  readonly localError?: string | undefined;
}

export type DraftProvenanceOrigin =
  | "local_standalone"
  | "server_replica_edit"
  | "server_readonly_replica"
  | "cached_attachment"
  | "credential";

export interface RevocationDraftCandidate {
  readonly id: string;
  readonly ownerKey: string;
  readonly origin: DraftProvenanceOrigin;
  readonly derivedFromServerReplica: boolean;
  readonly serverEntityId?: string | null | undefined;
  readonly baseVersion?: number | null | undefined;
  readonly containsCredentials?: boolean | undefined;
  readonly containsAttachments?: boolean | undefined;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly updatedAt: string;
  readonly spaceId?: string | undefined;
}

export interface IsolatedOwnerDraft {
  readonly id: string;
  readonly ownerKey: string;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly updatedAt: string;
  readonly isolatedAt: string;
  readonly spaceId?: string | undefined;
}

export interface IsolateOwnerDraftsInput {
  readonly ownerKey: string;
  readonly generation: number;
  readonly drafts: readonly IsolatedOwnerDraft[];
}

export interface IsolatedOwnerEscapeBundleNamespace {
  readonly namespace: string;
  readonly bundle: OutboxEscapeBundle;
}

export interface IsolatedOwnerEscapeBundle {
  readonly ownerKey: string;
  readonly generation: number;
  readonly capturedAt: string;
  readonly namespaces: readonly IsolatedOwnerEscapeBundleNamespace[];
  readonly serverReplicaDrafts: readonly IsolatedOwnerDraft[];
}

export interface IsolatedDraftBackupReceipt {
  readonly filename: string;
  readonly byteSize: number;
  readonly draftCount: number;
  readonly verifiedAt: string;
}

export interface RemoteRevocationResult {
  readonly status: "revoked" | "owner_required" | "offline_or_timeout" | "failed" | "skipped";
  readonly error?: string | undefined;
}

export interface ResourceDenialScope {
  readonly resourceType?: string | undefined;
  readonly resourceId?: string | undefined;
  readonly spaceId?: string | undefined;
}

export interface PlatformSessionAdapter {
  readonly ephemeralIsolated?: boolean | undefined;
  readonly peerAckTimeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly archiveCodec: ArchiveCodec;
  listNamespaces(): Promise<readonly string[]> | readonly string[];
  listNamespacesForIdentity?(identity: SessionIdentity): Promise<readonly string[]> | readonly string[];
  freezeWrites(generation: number): Promise<void> | void;
  releaseWrites(generation: number): Promise<void> | void;
  flushAllDrafts(): Promise<void>;
  inspectNamespace(namespace: string): Promise<NamespaceInspectionResult>;
  inspectSupplementalDraftsAndCreateQueues?(): Promise<SupplementalInspectionResult>;
  syncActive(): Promise<void>;
  exportEscapeBundle(namespace: string): Promise<OutboxEscapeBundle>;
  exportSupplementalEscapeDrafts?(): Promise<readonly SupplementalEscapeDraft[]>;
  deliverBackup(bytes: Uint8Array, filename: string): Promise<void> | void;
  revokeRemoteSession(): Promise<RemoteRevocationResult | void>;
  clearCredentialsAndCaches(identity: SessionIdentity): Promise<void> | void;
  deleteNamespaceStoragePhysically?: ((namespace: string) => Promise<void>) | undefined;
  persistGenerationFence(fence: PersistedGenerationFence): Promise<void>;
  readPersistedGenerationFence(): Promise<PersistedGenerationFence | null>;
  broadcastGenerationFence(generation: number): Promise<void>;
  collectRevocationDraftCandidates?(
    identity: SessionIdentity,
  ): Promise<readonly RevocationDraftCandidate[]>;
  isolateOwnerPersonalDrafts?(input: IsolateOwnerDraftsInput): Promise<void>;
  readOwnerIsolatedDrafts?(ownerKey: string): Promise<readonly IsolatedOwnerDraft[]>;
  persistIsolatedOwnerEscapeBundle?(input: IsolatedOwnerEscapeBundle): Promise<void>;
  readIsolatedOwnerEscapeBundle?(ownerKey: string): Promise<IsolatedOwnerEscapeBundle | null>;
  pauseTransport?(reason: "session_expired"): Promise<void> | void;
  abortResourceOperation?(scope: ResourceDenialScope): Promise<void> | void;
  reconcileScopeAccess?(scope: ResourceDenialScope): Promise<void> | void;
  recordClosedSetAudit(event: SessionLifecycleAuditEvent): Promise<void> | void;
}

export type VoluntaryExitAuthorization =
  | {
      readonly kind: "guard_cleared";
      readonly report: SessionExitRiskReport;
      readonly generation?: number | undefined;
    }
  | {
      readonly kind: "user_confirmed_discard";
      readonly report: SessionExitRiskReport;
      readonly generation?: number | undefined;
    };

export interface VoluntaryExitResult {
  readonly remoteStatus: RemoteRevocationResult["status"];
  readonly remoteError?: string | undefined;
  readonly localCleared: boolean;
  readonly retryRequired: boolean;
  readonly localError?: string | undefined;
  readonly failedNamespaces: readonly string[];
  readonly report: SessionExitRiskReport;
  readonly generation: number;
}

export interface WorkspaceSwitchInput {
  readonly targetWorkspaceId: string;
  readonly expectedGeneration?: number | undefined;
  readonly verifyWorkspace: (
    targetWorkspaceId: string,
    generation: number,
  ) => Promise<SessionIdentity | null>;
  readonly onActivateWorkspace?: (
    identity: SessionIdentity,
    nextGeneration: number,
  ) => Promise<void> | void;
}

export interface WorkspaceSwitchResult {
  readonly switched: boolean;
  readonly reason: "switched" | "invalid_target" | "verification_failed" | "stale_generation" | "revoked";
  readonly generation: number;
  readonly identity: SessionIdentity | null;
  readonly error?: string | undefined;
}

export interface AccountSwitchInput {
  readonly nextIdentity: SessionIdentity;
  readonly expectedGeneration?: number | undefined;
  readonly verifyAccount?: (
    nextIdentity: SessionIdentity,
    generation: number,
  ) => Promise<SessionIdentity | null>;
  readonly purgePreviousNamespaces?: boolean | undefined;
  readonly authorization?: VoluntaryExitAuthorization | undefined;
  readonly onActivateAccount?: (
    identity: SessionIdentity,
    nextGeneration: number,
  ) => Promise<void> | void;
}

export interface AccountSwitchResult {
  readonly switched: boolean;
  readonly reason: "switched" | "verification_failed" | "stale_generation" | "revoked";
  readonly previousPurgeStatus: "none" | "purged" | "deferred_blocked" | "purge_failed";
  readonly generation: number;
  readonly identity: SessionIdentity | null;
  readonly error?: string | undefined;
}

export type AuthLifecycleEvent =
  | {
      readonly kind: "session_expired";
      readonly status?: number | undefined;
      readonly code?: string | undefined;
      readonly message?: string | undefined;
      readonly generation?: number | undefined;
      readonly identity?: Partial<SessionIdentity> | undefined;
    }
  | {
      readonly kind: "resource_forbidden";
      readonly status?: number | undefined;
      readonly code?: string | undefined;
      readonly message?: string | undefined;
      readonly resourceType?: string | undefined;
      readonly resourceId?: string | undefined;
      readonly spaceId?: string | undefined;
      readonly generation?: number | undefined;
      readonly identity?: Partial<SessionIdentity> | undefined;
    }
  | {
      readonly kind: "token_revoked";
      readonly status?: number | undefined;
      readonly code: string;
      readonly reason?: SessionExitAuditReason | undefined;
      readonly message?: string | undefined;
      readonly generation: number;
      readonly identity: Pick<SessionIdentity, "endpoint" | "accountId" | "sessionId">;
      readonly coldStart?: boolean | undefined;
    };

export interface AuthEventOutcome {
  readonly handled: boolean;
  readonly action:
    | "paused_session_expired"
    | "resource_denied"
    | "token_revoked"
    | "token_revoked_cleanup_failed"
    | "ignored";
  readonly ignoredReason?: "stale_generation" | "identity_mismatch" | "no_active_session" | undefined;
  readonly generation: number;
  readonly localCleared: boolean;
  readonly preservedLocalWork: boolean;
  readonly retryRequired: boolean;
  readonly peerAckTimedOut?: boolean | undefined;
  readonly localError?: string | undefined;
  readonly failedNamespaces: readonly string[];
  readonly isolatedDraftCount: number;
  readonly isolatedDraftsVerified: boolean;
  readonly isolatedDraftIds: readonly string[];
  readonly rejectedCandidateCount: number;
  readonly isolationError?: string | undefined;
}

export interface FenceReconciliationResult {
  readonly fenced: boolean;
  readonly retryPending: boolean;
  readonly generation: number;
  readonly quarantinedNamespaces: readonly string[];
  readonly fence: PersistedGenerationFence | null;
}

export interface SessionLifecycleSnapshot {
  readonly phase: SessionLifecyclePhase;
  readonly generation: number;
  readonly identity: SessionIdentity | null;
  readonly writesFrozen: boolean;
  readonly sharedWritesBlocked: boolean;
  readonly quarantinedNamespaces: readonly string[];
  readonly lastRiskReport: SessionExitRiskReport | null;
  readonly lastBackupReceipt: SessionExitBackupReceipt | null;
  readonly lastError: string | null;
  readonly retryRequired: boolean;
}

export interface SessionLifecycleControllerOptions {
  readonly adapter: PlatformSessionAdapter;
  readonly initialIdentity?: SessionIdentity | null | undefined;
  readonly initialGeneration?: number | undefined;
}

export interface PurgeNamespacesOutcome {
  readonly localCleared: boolean;
  readonly retryRequired: boolean;
  readonly failedNamespaces: readonly string[];
  readonly localError?: string | undefined;
}
