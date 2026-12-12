import type {
  ContentTrustTier,
  DocumentId,
  DocumentKind,
  EntityRef,
  EntityTypePattern,
  SpaceId,
  StorageBucketsResponse,
  WorkspaceId,
} from "@inkade/core";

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
  readonly trustTier: ContentTrustTier;
  readonly dailyDate: string | null;
  readonly unreadAgentUpdate: boolean;
  readonly tags: readonly string[];
  readonly nodeCount: number;
}

export interface WorkspaceAttentionItemRow {
  readonly itemType: "binding" | "briefing";
  readonly target: EntityRef | null;
  readonly status: string;
  readonly unreadResult: boolean;
  readonly hasPendingApproval: boolean;
}

export interface StorageStatsRepo {
  getStorageBuckets(
    workspaceId: WorkspaceId,
    options?: GetStorageBucketsOptions,
  ): Promise<StorageBucketsResponse>;
  getWorkspaceSummaryDocuments(
    workspaceId: WorkspaceId,
    filter?: WorkspaceSummaryDocFilter,
  ): Promise<readonly WorkspaceSummaryDocRow[]>;
  getWorkspaceAttentionItems(workspaceId: WorkspaceId): Promise<readonly WorkspaceAttentionItemRow[]>;
  countOpenTasksByWorkspace(
    workspaceId: WorkspaceId,
    filter?: {
      readonly spaceIds?: readonly SpaceId[] | undefined;
      readonly tagAllowlist?: readonly string[] | undefined;
    },
  ): Promise<number>;
}
