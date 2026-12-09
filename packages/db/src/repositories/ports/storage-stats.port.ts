import type {
  DocumentId,
  DocumentKind,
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
  readonly allowedKinds?: readonly DocumentKind[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
}

export interface WorkspaceSummaryDocRow {
  readonly id: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly dailyDate: string | null;
  readonly unreadAgentUpdate: boolean;
  readonly tags: readonly string[];
  readonly nodeCount: number;
  readonly openTaskCount: number;
  readonly completedTaskCount: number;
}

export interface WorkspaceAttentionItemRow {
  readonly itemType: "binding" | "briefing";
  readonly documentId: DocumentId | null;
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
  getWorkspaceAttentionItems(workspaceId: string): Promise<readonly WorkspaceAttentionItemRow[]>;
}
