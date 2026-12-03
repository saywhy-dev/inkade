import type {
  CreateIngestWebhookInput,
  CreateRssFeedInput,
  IngestWebhookId,
  IngestWebhookRecord,
  RssFeedId,
  RssFeedRecord,
  SpaceId,
  UpdateIngestWebhookInput,
  UpdateRssFeedInput,
} from "@inkade/core";

export interface IngestRepo {
  listRssFeeds(workspaceId: string): Promise<readonly RssFeedRecord[]>;
  getRssFeedById(workspaceId: string, feedId: RssFeedId | string): Promise<RssFeedRecord | null>;
  createRssFeed(
    workspaceId: string,
    input: Omit<CreateRssFeedInput, "targetSpaceId" | "title"> & {
      readonly title: string;
      readonly targetSpaceId: SpaceId;
    },
    options?: { readonly id?: string | undefined },
  ): Promise<RssFeedRecord>;
  updateRssFeed(
    workspaceId: string,
    feedId: RssFeedId | string,
    patch: UpdateRssFeedInput & {
      readonly etag?: string | null | undefined;
      readonly lastModified?: string | null | undefined;
      readonly lastFetchedAt?: string | null | undefined;
      readonly lastError?: string | null | undefined;
    },
  ): Promise<RssFeedRecord>;
  deleteRssFeed(workspaceId: string, feedId: RssFeedId | string): Promise<void>;

  listIngestWebhooks(workspaceId: string): Promise<readonly IngestWebhookRecord[]>;
  findIngestWebhookByTokenHash(tokenHash: string): Promise<IngestWebhookRecord | null>;
  createIngestWebhook(
    workspaceId: string,
    input: Omit<CreateIngestWebhookInput, "targetSpaceId"> & {
      readonly targetSpaceId: SpaceId;
      readonly tokenHash: string;
      readonly tokenPrefix: string;
    },
    options?: { readonly id?: string | undefined },
  ): Promise<IngestWebhookRecord>;
  updateIngestWebhook(
    workspaceId: string,
    webhookId: IngestWebhookId | string,
    patch: UpdateIngestWebhookInput,
  ): Promise<IngestWebhookRecord>;
  deleteIngestWebhook(workspaceId: string, webhookId: IngestWebhookId | string): Promise<void>;
  touchIngestWebhookLastUsed(webhookId: IngestWebhookId | string, timestamp: string): Promise<void>;
}
