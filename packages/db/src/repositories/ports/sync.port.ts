import type {
  DocumentId,
  DocumentKind,
  SpaceId,
  SyncChangelogOp,
  SyncChecksumBucket,
  SyncEntityType,
  SyncMutationStatus,
  SyncPullBucketFilter,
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
  ensureWorkspaceState(workspaceId: string): Promise<SyncWorkspaceStateRecord>;
  getWorkspaceState(workspaceId: string): Promise<SyncWorkspaceStateRecord | null>;
  bumpSyncEpoch(workspaceId: string): Promise<SyncWorkspaceStateRecord>;
  setMinRetainedSeq(workspaceId: string, minRetainedSeq: number): Promise<SyncWorkspaceStateRecord>;

  recordChanges(
    workspaceId: string,
    entries: readonly SyncChangeRecordInput[],
  ): Promise<number>;

  getAppliedMutation(
    workspaceId: string,
    clientId: string,
    mutationId: string,
  ): Promise<SyncAppliedMutationRecord | null>;
  saveAppliedMutation(
    workspaceId: string,
    input: SaveSyncAppliedMutationInput,
  ): Promise<void>;
  pruneAppliedMutationsOlderThan(workspaceId: string, cutoffIso: string): Promise<number>;

  resolveClientAlias(
    workspaceId: string,
    clientId: string,
    entityType: SyncEntityType,
    clientEntityId: string,
  ): Promise<string | null>;
  listClientAliases(
    workspaceId: string,
    clientId: string,
  ): Promise<readonly SyncClientIdAliasRecord[]>;
  upsertClientAlias(
    workspaceId: string,
    input: UpsertSyncClientAliasInput,
  ): Promise<void>;

  listChangelogSince(
    workspaceId: string,
    afterSeq: number,
    options?: {
      readonly limit?: number | undefined;
      readonly entityTypes?: readonly SyncEntityType[] | undefined;
    },
  ): Promise<readonly SyncChangelogRow[]>;

  getBootstrapSnapshot(
    workspaceId: string,
    scope: SyncScopeFilter,
    options: {
      readonly mode: "bootstrap_hot" | "bootstrap_full";
      readonly hotLimit?: number | undefined;
      readonly bucketFilter?: SyncPullBucketFilter | undefined;
    },
  ): Promise<SyncBootstrapSnapshotResult>;

  listVisibleRootIds(
    workspaceId: string,
    scope: SyncScopeFilter,
  ): Promise<SyncVisibleRootIds>;

  computeScopedChecksumBuckets(
    workspaceId: string,
    scope: SyncScopeFilter,
    entityTypes?: readonly SyncEntityType[],
  ): Promise<readonly SyncChecksumBucket[]>;

  listEntityIdsInBuckets(
    workspaceId: string,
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
    workspaceId: string,
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<number | null>;

  hydrateEntitiesForSync(
    workspaceId: string,
    scope: SyncScopeFilter,
    items: readonly { readonly entityType: SyncEntityType; readonly entityId: string; readonly syncSeq: number }[],
  ): Promise<readonly SyncHydratedEntityItem[]>;

  backfillChecksumsIfEmpty(workspaceId: string): Promise<number>;
}
