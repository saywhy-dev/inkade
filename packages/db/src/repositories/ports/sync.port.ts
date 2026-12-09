import type {
  DocumentId,
  DocumentKind,
  SpaceId,
  SyncChangelogOp,
  SyncChecksumBucket,
  SyncEntityType,
  SyncMutationStatus,
  SyncPullBucketFilter,
  WorkspaceId,
} from "@inkade/core";

export interface SyncWorkspaceStateRecord {
  readonly workspaceId: string;
  readonly syncEpoch: string;
  readonly currentSeq: number;
  readonly minRetainedSeq: number;
  readonly updatedAt: string;
}

export interface SyncChangeRecordInput {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly op: SyncChangelogOp;
  readonly spaceId?: string | null | undefined;
  readonly documentId?: string | null | undefined;
  readonly kind?: string | null | undefined;
  readonly visibility?: string | null | undefined;
  readonly occurredAt?: string | undefined;
}

export interface SyncChangelogRow {
  readonly workspaceId: string;
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly spaceId: string | null;
  /** Previous entity space, used to avoid leaking never-owned document ids as tombstones. */
  readonly prevSpaceId: string | null;
  /**
   * Cumulative set of every space this entity has ever occupied. A token scoped to any historical
   * space must still receive a revocation tombstone after a chained A->B->C move.
   * Optional for backwards compatibility with older callers/tests; falls back to `prevSpaceId`.
   */
  readonly prevSpaceIds?: readonly string[] | undefined;
  /** Document kind visible before the latest change (scoped `allowedKinds` tombstone safety). */
  readonly prevKind?: string | null | undefined;
  /** Cumulative tags the document ever carried (scoped `tagAllowlist` tombstone safety). */
  readonly prevTags?: readonly string[] | null | undefined;
  readonly op: SyncChangelogOp;
  readonly occurredAt: string;
}

export interface SyncAppliedMutationRecord {
  readonly workspaceId: string;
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
  readonly workspaceId: string;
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
  readonly allowedKinds?: readonly DocumentKind[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly principalKey: string;
}

export interface SyncHydratedEntityItem {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly spaceId: SpaceId | null;
  readonly documentId: DocumentId | null;
  readonly data: unknown;
}

export interface SyncBootstrapCandidate {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
  readonly spaceId: string | null;
  readonly documentId: string | null;
}

export interface SyncBootstrapSnapshotResult {
  readonly state: SyncWorkspaceStateRecord;
  readonly candidates: readonly SyncBootstrapCandidate[];
}

export interface SyncVisibleRootIds {
  readonly spaceIds: readonly SpaceId[];
  readonly documentIds: readonly DocumentId[];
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
    workspaceId: WorkspaceId | string,
    scope: SyncScopeFilter,
    options: {
      readonly mode: "bootstrap_hot" | "bootstrap_full";
      readonly hotLimit?: number | undefined;
      readonly bucketFilter?: SyncPullBucketFilter | undefined;
    },
  ): Promise<SyncBootstrapSnapshotResult>;

  listVisibleRootIds(
    workspaceId: WorkspaceId | string,
    scope: SyncScopeFilter,
  ): Promise<SyncVisibleRootIds>;

  computeScopedChecksumBuckets(
    workspaceId: WorkspaceId,
    scope: SyncScopeFilter,
    entityTypes?: readonly SyncEntityType[],
  ): Promise<readonly SyncChecksumBucket[]>;

  listEntityIdsInBuckets(
    workspaceId: WorkspaceId | string,
    scope: SyncScopeFilter,
    filter: SyncPullBucketFilter,
  ): Promise<readonly SyncBootstrapCandidate[]>;

  /**
   * Returns the authoritative `sync_entity_checksums.entity_seq` for one entity, or `null` when
   * the entity has no checksum row (deleted / never synced / hidden system entity).
   *
   * Push responses must echo this value as `result.syncSeq` so a client replica stores exactly the
   * seq the server hashes into its bucket checksums (`xxhash64(entityId:entity_seq)`); using the
   * workspace-global `currentSeq` instead drifts forever whenever a mutation writes more than one
   * entity (e.g. `outline.batch` -> N nodes + the document).
   */
  getEntityChecksumSeq(
    workspaceId: WorkspaceId,
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<number | null>;

  hydrateEntitiesForSync(
    workspaceId: WorkspaceId | string,
    scope: SyncScopeFilter,
    items: readonly { readonly entityType: SyncEntityType; readonly entityId: string; readonly syncSeq: number }[],
  ): Promise<readonly SyncHydratedEntityItem[]>;

  backfillChecksumsIfEmpty(workspaceId: WorkspaceId): Promise<number>;
}
