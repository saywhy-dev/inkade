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
  SpaceId,
  UpdateIngestWebhookInput,
  UpdateRssFeedInput,
} from "@inkade/core";
import {
  createCommandPipeline,
  type CommandPipeline,
} from "../application/command-pipeline.ts";
import type { ExecutionContext } from "../application/execution-context.ts";
import { createBlobProcessorRegistry } from "./blob/processor-registry.ts";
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
  validateFeedUrlOp,
  type RssFeedWriteOptions,
} from "./ingest/feeds.ts";
import {
  resolveDefaultCaptureSpaceId,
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
import { INKADE_ERROR_CODES } from "@inkade/core";

export type { IngestServiceTransport, RssFeedWriteOptions };

export class IngestService {
  private readonly deps: IngestServiceRuntimeDeps;

  constructor(deps: IngestServiceExternalDeps, transport?: IngestServiceTransport) {
    const commandPipeline = IngestService.resolvePipeline(deps);
    this.deps = {
      ...deps,
      transport: createSafeFetchTransport(transport),
      commandPipeline,
      blobProcessors:
        deps.blobProcessors ??
        createBlobProcessorRegistry({ kernel: deps.kernel, commandPipeline }),
      webhookRateLimiter: new SlidingWindowRateLimiter({
        maxRequests: WEBHOOK_RATE_LIMIT,
        windowMs: WEBHOOK_RATE_WINDOW_MS,
        errorCode: INKADE_ERROR_CODES.byKey.RateLimited,
        message: "Webhook rate limit exceeded; retry in 60 seconds",
      }),
    };
  }

  /** Shared pipeline wins; a local one over the same kernel keeps ingest transactional standalone. */
  private static resolvePipeline(deps: IngestServiceExternalDeps): CommandPipeline {
    return (
      deps.commandPipeline ??
      createCommandPipeline({
        kernel: deps.kernel,
        sseHub: deps.sseHub,
        auditService: deps.auditService,
        ...(deps.onDocumentChanged !== undefined
          ? { onDocumentChanged: deps.onDocumentChanged }
          : {}),
      })
    );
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
    ctx?: ExecutionContext,
  ): Promise<CreateIngestWebhookResponse> {
    return createWebhookOp(this.deps, principal, input, ctx);
  }

  async updateWebhook(
    principal: Principal,
    webhookId: IngestWebhookId,
    patch: UpdateIngestWebhookInput,
    ctx?: ExecutionContext,
  ): Promise<IngestWebhookRecord> {
    return updateWebhookOp(this.deps, principal, webhookId, patch, ctx);
  }

  async deleteWebhook(
    principal: Principal,
    webhookId: IngestWebhookId,
    ctx?: ExecutionContext,
  ): Promise<void> {
    return deleteWebhookOp(this.deps, principal, webhookId, ctx);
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

  /**
   * Lock-free write-scope preflight for feed creation: routes call this in `prepare` before the
   * URL/DNS guard so an unauthorized token never triggers resolver lookups.
   */
  async assertFeedCreateScope(
    principal: Principal,
    targetSpaceId?: SpaceId,
  ): Promise<void> {
    await resolveDefaultCaptureSpaceId(this.deps, principal, targetSpaceId);
  }

  /**
   * Lock-free RSS feed URL guard (SSRF/DNS). REST routes call it from their command `prepare` so no
   * DNS lookup ever runs inside `BEGIN IMMEDIATE`; the write methods then skip re-validating.
   */
  async validateFeedUrl(url: string): Promise<void> {
    return validateFeedUrlOp(this.deps, url);
  }

  async createFeed(
    principal: Principal,
    input: CreateRssFeedInput,
    ctx?: ExecutionContext,
    options?: RssFeedWriteOptions,
  ): Promise<RssFeedRecord> {
    return createFeedOp(this.deps, principal, input, ctx, options);
  }

  async updateFeed(
    principal: Principal,
    feedId: RssFeedId,
    patch: UpdateRssFeedInput,
    ctx?: ExecutionContext,
    options?: RssFeedWriteOptions,
  ): Promise<RssFeedRecord> {
    return updateFeedOp(this.deps, principal, feedId, patch, ctx, options);
  }

  async deleteFeed(
    principal: Principal,
    feedId: RssFeedId,
    ctx?: ExecutionContext,
  ): Promise<void> {
    return deleteFeedOp(this.deps, principal, feedId, ctx);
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
