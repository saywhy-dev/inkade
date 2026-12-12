import type {
  ContentTrustTier,
  EntityTypePattern,
  SpaceId,
  SyncChangelogOp,
  SyncChecksumBucket,
  SyncEntityType,
  SyncMutationStatus,
  SyncPullBucketFilter,
  SyncPullCvrRootSlice,
  WorkspaceId,
} from "@inkade/core";

export interface SyncWorkspaceStateRecord {
  readonly workspaceId: WorkspaceId;
  readonly syncEpoch: string;
  readonly currentSeq: number;
  readonly minRetainedSeq: number;
  readonly updatedAt: string;
}

export interface SyncChangeRecordInput {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly op: SyncChangelogOp;
  readonly scopeRootType: SyncEntityType;
  readonly scopeRootId: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly prevSpaceId?: SpaceId | null | undefined;
  readonly entitySubtype?: string | null | undefined;
  readonly visibility?: string | null | undefined;
  readonly occurredAt?: string | undefined;
}

export interface SyncChangelogRow {
  readonly workspaceId: WorkspaceId;
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly scopeRootType: SyncEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId | null;
  readonly entitySubtype: string | null;
  readonly visibility: string | null;
  /** Previous entity space, used to avoid leaking never-owned entity ids as tombstones. */
  readonly prevSpaceId: SpaceId | null;
  /** Cumulative set of every space this entity has ever occupied across chained moves. */
  readonly prevSpaceIds: readonly SpaceId[];
  /** Cumulative subtypes observed before/during mutations (scoped revocation tombstone safety). */
  readonly prevSubtypes: readonly string[];
  /** Cumulative tags this entity ever carried (scoped `tagAllowlist` tombstone safety). */
  readonly prevTags: readonly string[];
  readonly op: SyncChangelogOp;
  readonly occurredAt: string;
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

export interface SyncClientIdAliasRecord {
  readonly workspaceId: WorkspaceId;
  readonly clientId: string;
  readonly entityType: SyncEntityType;
  readonly clientEntityId: string;
  readonly canonicalEntityId: string;
  readonly createdAt: string;
}

export interface UpsertSyncClientAliasInput {
  readonly clientId: string;
  readonly entityType: SyncEntityType;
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
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly scopeRootType: SyncEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId | null;
  readonly data: unknown;
}

export interface SyncBootstrapCandidate {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly scopeRootType: SyncEntityType;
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

export interface SyncRepo {
  ensureWorkspaceState(workspaceId: WorkspaceId): Promise<SyncWorkspaceStateRecord>;
  getWorkspaceState(workspaceId: WorkspaceId): Promise<SyncWorkspaceStateRecord | null>;
  bumpSyncEpoch(workspaceId: WorkspaceId): Promise<SyncWorkspaceStateRecord>;
  setMinRetainedSeq(workspaceId: WorkspaceId, minRetainedSeq: number): Promise<SyncWorkspaceStateRecord>;

  recordChanges(
    workspaceId: WorkspaceId,
    entries: readonly SyncChangeRecordInput[],
  ): Promise<number>;

  getAppliedMutation(
    workspaceId: WorkspaceId,
    clientId: string,
    mutationId: string,
  ): Promise<SyncAppliedMutationRecord | null>;
  saveAppliedMutation(
    workspaceId: WorkspaceId,
    input: SaveSyncAppliedMutationInput,
  ): Promise<void>;
  pruneAppliedMutationsOlderThan(workspaceId: WorkspaceId, cutoffIso: string): Promise<number>;

  resolveClientAlias(
    workspaceId: WorkspaceId,
    clientId: string,
    entityType: SyncEntityType,
    clientEntityId: string,
  ): Promise<string | null>;
  listClientAliases(
    workspaceId: WorkspaceId,
    clientId: string,
  ): Promise<readonly SyncClientIdAliasRecord[]>;
  upsertClientAlias(
    workspaceId: WorkspaceId,
    input: UpsertSyncClientAliasInput,
  ): Promise<void>;

  listChangelogSince(
    workspaceId: WorkspaceId,
    afterSeq: number,
    options?: {
      readonly limit?: number | undefined;
      readonly entityTypes?: readonly SyncEntityType[] | undefined;
    },
  ): Promise<readonly SyncChangelogRow[]>;

  getBootstrapSnapshot(
    workspaceId: WorkspaceId,
    scope: SyncScopeFilter,
    options: {
      readonly mode: "bootstrap_hot" | "bootstrap_full";
      readonly hotLimit?: number | undefined;
      readonly bucketFilter?: SyncPullBucketFilter | undefined;
    },
  ): Promise<SyncBootstrapSnapshotResult>;

  listVisibleRootIds(
    workspaceId: WorkspaceId,
    scope: SyncScopeFilter,
  ): Promise<SyncVisibleRootIds>;

  computeScopedChecksumBuckets(
    workspaceId: WorkspaceId,
    scope: SyncScopeFilter,
    entityTypes?: readonly SyncEntityType[],
  ): Promise<readonly SyncChecksumBucket[]>;

  listEntityIdsInBuckets(
    workspaceId: WorkspaceId,
    scope: SyncScopeFilter,
    filter: SyncPullBucketFilter,
  ): Promise<readonly SyncBootstrapCandidate[]>;

  getEntityChecksumSeq(
    workspaceId: WorkspaceId,
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<number | null>;

  hydrateEntitiesForSync(
    workspaceId: WorkspaceId,
    scope: SyncScopeFilter,
    items: readonly {
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly syncSeq: number;
    }[],
  ): Promise<readonly SyncHydratedEntityItem[]>;

  backfillChecksumsIfEmpty(workspaceId: WorkspaceId): Promise<number>;
}
