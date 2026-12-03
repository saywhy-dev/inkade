import type { DocumentId, StorageBucketsResponse } from "@inkade/core";

export interface GetStorageBucketsOptions {
  readonly visibleDocumentIds?: ReadonlySet<DocumentId | string> | "*" | undefined;
  readonly quotaLimitBytes?: number | undefined;
}

export interface StorageStatsRepo {
  getStorageBuckets(
    workspaceId: string,
    options?: GetStorageBucketsOptions,
  ): Promise<StorageBucketsResponse>;
}
