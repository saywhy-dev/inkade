import type {
  AudioTranscribeResult,
  AuditBatchId,
  CreateIngestWebhookInput,
  CreateIngestWebhookResponse,
  CreateRssFeedInput,
  DocumentRecord,
  IngestWebhookId,
  IngestWebhookRecord,
  ParsedWebhookIngestPayload,
  RssFeedId,
  RssFeedRecord,
  RssSyncResult,
  UpdateIngestWebhookInput,
  UpdateRssFeedInput,
} from "@inkade/core";
import type { ExecutionContext } from "../application/execution-context.ts";
import { SlidingWindowRateLimiter } from "../lib/rate-limiter.ts";
import { applySafeFetchTransport, createSafeFetchTransport } from "../lib/ssrf-fetch.ts";
import type { Principal } from "../types.ts";
import { transcribeAudioAndSaveOp } from "./ingest/audio.ts";
import {
  createFeedOp,
  deleteFeedOp,
  listFeedsOp,
  syncAllEnabledFeedsOp,
  syncFeedOp,
  updateFeedOp,
} from "./ingest/feeds.ts";
import {
  WEBHOOK_RATE_LIMIT,
  WEBHOOK_RATE_WINDOW_MS,
  type IngestServiceExternalDeps,
  type IngestServiceRuntimeDeps,
  type IngestServiceTransport,
  type TranscribeAudioInput,
} from "./ingest/types.ts";
import {
  createWebhookOp,
  deleteWebhookOp,
  ingestByWebhookTokenOp,
  listWebhooksOp,
  resolveWebhookByTokenOp,
  updateWebhookOp,
} from "./ingest/webhooks.ts";

export type { IngestServiceTransport };

export class IngestService {
  private readonly deps: IngestServiceRuntimeDeps;

  constructor(deps: IngestServiceExternalDeps, transport?: IngestServiceTransport) {
    this.deps = {
      ...deps,
      transport: createSafeFetchTransport(transport),
      webhookRateLimiter: new SlidingWindowRateLimiter({
        maxRequests: WEBHOOK_RATE_LIMIT,
        windowMs: WEBHOOK_RATE_WINDOW_MS,
        errorCode: "RATE_LIMITED",
        message: "Webhook rate limit exceeded; retry in 60 seconds",
      }),
    };
  }

  setTestTransport(transport: IngestServiceTransport): void {
    applySafeFetchTransport(this.deps.transport, transport);
  }

  async listWebhooks(principal: Principal): Promise<readonly IngestWebhookRecord[]> {
    return listWebhooksOp(this.deps, principal);
  }

  async createWebhook(
    principal: Principal,
    input: CreateIngestWebhookInput,
  ): Promise<CreateIngestWebhookResponse> {
    return createWebhookOp(this.deps, principal, input);
  }

  async updateWebhook(
    principal: Principal,
    webhookId: IngestWebhookId,
    patch: UpdateIngestWebhookInput,
  ): Promise<IngestWebhookRecord> {
    return updateWebhookOp(this.deps, principal, webhookId, patch);
  }

  async deleteWebhook(principal: Principal, webhookId: IngestWebhookId): Promise<void> {
    return deleteWebhookOp(this.deps, principal, webhookId);
  }

  /**
   * Validates a public webhook token *before* any request body is read, so an unauthenticated
   * caller cannot force the server to buffer arbitrary bytes.
   */
  async assertWebhookTokenActive(rawToken: string): Promise<void> {
    await resolveWebhookByTokenOp(this.deps, rawToken);
  }

  async ingestByWebhookToken(
    rawToken: string,
    payload: ParsedWebhookIngestPayload,
  ): Promise<{
    readonly webhookId: IngestWebhookId;
    readonly document: DocumentRecord;
    readonly batchId: AuditBatchId;
  }> {
    return ingestByWebhookTokenOp(this.deps, rawToken, payload);
  }

  async listFeeds(principal: Principal): Promise<readonly RssFeedRecord[]> {
    return listFeedsOp(this.deps, principal);
  }

  async createFeed(principal: Principal, input: CreateRssFeedInput): Promise<RssFeedRecord> {
    return createFeedOp(this.deps, principal, input);
  }

  async updateFeed(
    principal: Principal,
    feedId: RssFeedId,
    patch: UpdateRssFeedInput,
  ): Promise<RssFeedRecord> {
    return updateFeedOp(this.deps, principal, feedId, patch);
  }

  async deleteFeed(principal: Principal, feedId: RssFeedId): Promise<void> {
    return deleteFeedOp(this.deps, principal, feedId);
  }

  async syncFeed(
    principal: Principal,
    feedId: RssFeedId,
    ctx?: ExecutionContext,
  ): Promise<RssSyncResult> {
    return syncFeedOp(this.deps, principal, feedId, ctx);
  }

  async syncAllEnabledFeeds(
    principal: Principal,
    ctx?: ExecutionContext,
  ): Promise<readonly RssSyncResult[]> {
    return syncAllEnabledFeedsOp(this.deps, principal, ctx);
  }

  async transcribeAudioAndSave(
    principal: Principal,
    input: TranscribeAudioInput,
    ctx?: ExecutionContext,
  ): Promise<AudioTranscribeResult> {
    return transcribeAudioAndSaveOp(this.deps, principal, input, ctx);
  }
}
