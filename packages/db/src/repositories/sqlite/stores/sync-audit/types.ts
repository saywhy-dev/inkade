import {
  defineLiteralSet,
  type ApiTokenId,
  type AuditBatchId,
  type AuditDecision,
  type AuditLogId,
  type AuditPrincipalKind,
  type AuditTransport,
  type AuditUndoPayload,
  type ContentTrustTier,
  type DiffPreview,
  type DocumentId,
  type DocumentKind,
  type DocumentVisibility,
  type EntityRef,
  type OpenEntityType,
  type EntityTypePattern,
  type ExecutionMode,
  type RevisionId,
  type SpaceId,
  type SyncChangelogOp,
  type SyncMutationStatus,
  type SyncPullCvrRootSlice,
  type WorkspaceId,
} from "@inkade/core";

/* ---------------------------------------------------------------- sync ---- */

export interface SyncWorkspaceStateRecord {
  readonly workspaceId: WorkspaceId;
  readonly syncEpoch: string;
  readonly currentSeq: number;
  readonly minRetainedSeq: number;
  readonly schemaVersion: number;
  readonly updatedAt: string;
}

export interface SyncChangeRecordInput {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly op: SyncChangelogOp;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly prevSpaceId?: SpaceId | null | undefined;
  readonly entitySubtype?: string | null | undefined;
  readonly visibility?: DocumentVisibility | null | undefined;
  readonly occurredAt?: string | undefined;
}

export interface SyncAppliedMutationRecord {
  readonly workspaceId: WorkspaceId;
  readonly clientId: string;
  readonly mutationId: string;
  readonly clientSeq: number;
  readonly status: SyncMutationStatus;
  readonly resultJson: string;
  readonly appliedAt: string;
}

export interface SaveSyncAppliedMutationInput {
  readonly clientId: string;
  readonly mutationId: string;
  readonly clientSeq: number;
  readonly status: SyncMutationStatus;
  readonly resultJson: string;
}

export interface SyncClientIdAliasKey {
  readonly principalKey: string;
  readonly deviceClientId: string;
  readonly scopeHash: string;
}

export interface SyncClientIdAliasRecord {
  readonly workspaceId: WorkspaceId;
  readonly principalKey: string;
  readonly deviceClientId: string;
  readonly scopeHash: string;
  readonly entityType: OpenEntityType;
  readonly clientEntityId: string;
  readonly canonicalEntityId: string;
  readonly createdAt: string;
}

export interface UpsertSyncClientAliasInput {
  readonly principalKey: string;
  readonly deviceClientId: string;
  readonly scopeHash: string;
  readonly entityType: OpenEntityType;
  readonly clientEntityId: string;
  readonly canonicalEntityId: string;
}

export interface SyncScopeFilter {
  readonly allowedSpaceIds: readonly SpaceId[] | "*";
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly principalKey: string;
}

export interface SyncHydratedEntityItem {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId | null;
  readonly data: unknown;
}

export interface SyncBootstrapCandidate {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId | null;
}

export interface SyncBootstrapSnapshotResult {
  readonly state: SyncWorkspaceStateRecord;
  readonly candidates: readonly SyncBootstrapCandidate[];
}

export interface SyncVisibleRootIds {
  readonly spaceIds: readonly SpaceId[];
  readonly roots: readonly SyncPullCvrRootSlice[];
}

export interface SyncChangelogRow {
  readonly workspaceId: WorkspaceId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId | null;
  readonly entitySubtype: string | null;
  readonly visibility: string | null;
  readonly prevSpaceId: SpaceId | null;
  readonly prevSpaceIds: readonly SpaceId[];
  readonly prevSubtypes: readonly string[];
  readonly prevTags: readonly string[];
  readonly prevTrustTiers?: readonly ContentTrustTier[] | null | undefined;
  readonly op: SyncChangelogOp;
  readonly occurredAt: string;
}

export type { SyncPullCvrRootSlice };

/* --------------------------------------------------------------- audit ---- */

export interface CreateAuditLogInput {
  readonly principalKind: AuditPrincipalKind;
  readonly tokenId?: ApiTokenId | null | undefined;
  readonly tokenName?: string | null | undefined;
  readonly transport: AuditTransport;
  readonly action: string;
  readonly resource: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly documentId?: DocumentId | null | undefined;
  readonly entityType?: OpenEntityType | null | undefined;
  readonly entityId?: string | null | undefined;
  readonly entityVersionBefore?: number | null | undefined;
  readonly entityVersionAfter?: number | null | undefined;
  readonly decision: AuditDecision;
  readonly reason?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly beforeRevisionId?: RevisionId | null | undefined;
  readonly afterRevisionId?: RevisionId | null | undefined;
  readonly diffPreview?: DiffPreview | null | undefined;
  readonly reversible?: boolean | undefined;
  readonly irreversibleReason?: string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly reversedByAuditId?: AuditLogId | null | undefined;
  readonly undoPayload?: AuditUndoPayload | null | undefined;
}

export interface EnsureMutationBatchInput {
  readonly batchId: AuditBatchId | string;
  readonly principalKind: AuditPrincipalKind;
  readonly tokenId?: ApiTokenId | null | undefined;
  readonly tokenName?: string | null | undefined;
  readonly transport: AuditTransport;
  readonly executionMode?: ExecutionMode | undefined;
  readonly summary?: string | null | undefined;
}

export interface ListAuditLogsOptions {
  readonly tokenId?: ApiTokenId | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly batchId?: AuditBatchId | undefined;
  readonly decision?: AuditDecision | undefined;
  readonly transport?: AuditTransport | undefined;
  readonly action?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}


/* --------------------------------------------------------- idempotency ---- */

export const IDEMPOTENCY_KEY_STATUSES = /*#__PURE__*/ defineLiteralSet(["pending", "completed"]);
export type IdempotencyKeyStatus = (typeof IDEMPOTENCY_KEY_STATUSES.values)[number];

export interface IdempotencyKeyRecord {
  readonly id: string;
  readonly requestHash: string | null;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly scope: string;
  readonly key: string;
  readonly resourceId: string | null;
  readonly responseJson: string | null;
  readonly status: IdempotencyKeyStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly pendingExpiresAt: string | null;
  readonly claimToken: string | null;
}

export interface IdempotencyScope {
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly scope: string;
  readonly key: string;
}

export interface ClaimIdempotencyKeyInput extends IdempotencyScope {
  readonly requestHash: string;
  readonly id: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly pendingExpiresAt: string;
  readonly claimToken: string;
  readonly staleBeforeIso: string;
}

export interface ClaimIdempotencyKeyResult {
  readonly claimed: boolean;
  readonly record: IdempotencyKeyRecord;
}

export interface CompleteIdempotencyKeyInput extends IdempotencyScope {
  readonly requestHash: string;
  readonly claimToken: string;
  readonly resourceId: string;
  readonly responseJson: string;
}

/* ------------------------------------------------------- storage stats ---- */

export interface GetStorageBucketsOptions {
  readonly visibleDocumentIds?: ReadonlySet<DocumentId | string> | "*" | undefined;
  readonly quotaLimitBytes?: number | undefined;
}

export interface WorkspaceSummaryDocFilter {
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly entitySubtypes?: readonly DocumentKind[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
}

export interface WorkspaceSummaryDocRow {
  readonly id: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly pinned: boolean;
  readonly trustTier: ContentTrustTier;
  readonly dailyDate: string | null;
  readonly unreadAgentUpdate: boolean;
  readonly tags: readonly string[];
  readonly nodeCount: number;
  readonly updatedAt: string;
}

export interface WorkspaceAttentionItemRow {
  readonly itemType: "binding" | "briefing";
  readonly target: EntityRef | null;
  readonly status: string;
  readonly unreadResult: boolean;
  readonly hasPendingApproval: boolean;
}
