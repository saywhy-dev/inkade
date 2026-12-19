import type { Hono } from "hono";
import {
  createIngestWebhookInputSchema,
  createRssFeedInputSchema,
  ingestWebhookIdParamSchema,
  InkadeError,
  rssFeedIdParamSchema,
  type IngestWebhookId,
  type RssFeedId,
  updateIngestWebhookInputSchema,
  updateRssFeedInputSchema,
  webhookIngestPayloadSchema,
  webhookTokenParamSchema,
} from "@inkade/core";
import {
  DELETE_INGEST_WEBHOOK_ENDPOINT,
  DELETE_RSS_FEED_ENDPOINT,
  GET_INGEST_WEBHOOKS_ENDPOINT,
  GET_RSS_FEEDS_ENDPOINT,
  PATCH_INGEST_WEBHOOK_ENDPOINT,
  PATCH_RSS_FEED_ENDPOINT,
  POST_INGEST_WEBHOOKS_ENDPOINT,
  POST_INGEST_WEBHOOK_ENDPOINT,
  POST_RSS_FEEDS_ENDPOINT,
  POST_RSS_FEEDS_SYNC_ALL_ENDPOINT,
  POST_RSS_FEED_SYNC_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { defineCommand } from "../../application/command-contract.ts";
import {
  contractJson,
  parseContractJsonValue,
  v1Subpath,
  validateContractJson,
  validateContractParam,
} from "../contract-route.ts";
import { readRequestTextWithLimit } from "../http-body-limit.ts";
import { restWriteCommand } from "./write-command.ts";

const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

export function registerPublicIngestRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.post(
    v1Subpath(POST_INGEST_WEBHOOK_ENDPOINT),
    validateContractParam(POST_INGEST_WEBHOOK_ENDPOINT, webhookTokenParamSchema),
    async (c, next) => {
    const { webhookToken } = c.req.valid("param");
    if (webhookToken === "audio") {
      return next();
    }
    // Authenticate the path token first: unauthenticated callers must never reach the body read,
    // and the body budget is enforced while streaming (chunked requests declare no length).
    await services.ingest.assertWebhookTokenActive(webhookToken);
    const rawText = await readRequestTextWithLimit(c.req.raw, MAX_WEBHOOK_BODY_BYTES);

    // Public webhook supports both JSON payloads and plain-text bodies normalized into
    // `{ contentMarkdown }`, so we validate after token auth & text normalization via `parseContractJsonValue`.
    const contentType = c.req.header("content-type") ?? "";
    let candidate: unknown;
    if (contentType.includes("application/json") || rawText.trim().startsWith("{")) {
      try {
        candidate = JSON.parse(rawText);
      } catch {
        throw new InkadeError("VALIDATION_ERROR", "Malformed JSON webhook body");
      }
    } else {
      candidate = { contentMarkdown: rawText };
    }

    const parsed = parseContractJsonValue(
      POST_INGEST_WEBHOOK_ENDPOINT,
      webhookIngestPayloadSchema,
      candidate,
      "Invalid webhook ingest payload",
    );

    const result = await services.ingest.ingestByWebhookToken(webhookToken, parsed);
    return contractJson(c, POST_INGEST_WEBHOOK_ENDPOINT, result, 201);
    },
  );
}

export function registerIngestFeedsAndWebhooksRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const { commandPipeline } = services;

  // Feed URLs are SSRF/DNS-validated in the lock-free `prepare`, so the short `commit` never
  // performs a resolver lookup while holding `BEGIN IMMEDIATE`.
  const createFeedCommand = defineCommand<
    Parameters<InkadeServices["ingest"]["createFeed"]>[1],
    void,
    { readonly feed: Awaited<ReturnType<InkadeServices["ingest"]["createFeed"]>> }
  >({
    kind: "rss_feed.create",
    auditAction: "create_rss_feed",
    mutating: true,
    mutatesSync: false,
    prepare: async ({ principal, input }) => {
      await services.ingest.assertFeedCreateScope(principal, input.targetSpaceId);
      await services.ingest.validateFeedUrl(input.url);
    },
    commit: async ({ principal, input, execCtx }) => ({
      feed: await services.ingest.createFeed(principal, input, execCtx, {
        skipUrlValidation: true,
      }),
    }),
  });

  const updateFeedCommand = restWriteCommand<
    { readonly feedId: Parameters<InkadeServices["ingest"]["updateFeed"]>[1] } & Parameters<
      InkadeServices["ingest"]["updateFeed"]
    >[2],
    { readonly feed: Awaited<ReturnType<InkadeServices["ingest"]["updateFeed"]>> }
  >({
    kind: "rss_feed.update",
    auditAction: "update_rss_feed",
    mutatesSync: false,
    write: async (principal, input, execCtx) => {
      const { feedId, ...patch } = input;
      return { feed: await services.ingest.updateFeed(principal, feedId, patch, execCtx) };
    },
  });

  const deleteFeedCommand = restWriteCommand<
    { readonly feedId: Parameters<InkadeServices["ingest"]["deleteFeed"]>[1] },
    { readonly deleted: true; readonly id: RssFeedId }
  >({
    kind: "rss_feed.delete",
    auditAction: "delete_rss_feed",
    mutatesSync: false,
    write: async (principal, input, execCtx) => {
      await services.ingest.deleteFeed(principal, input.feedId, execCtx);
      return { deleted: true, id: input.feedId };
    },
  });

  const createWebhookCommand = restWriteCommand<
    Parameters<InkadeServices["ingest"]["createWebhook"]>[1],
    Awaited<ReturnType<InkadeServices["ingest"]["createWebhook"]>>
  >({
    kind: "ingest_webhook.create",
    auditAction: "create_ingest_webhook",
    mutatesSync: false,
    write: (principal, input, execCtx) =>
      services.ingest.createWebhook(principal, input, execCtx),
  });

  const updateWebhookCommand = restWriteCommand<
    { readonly webhookId: Parameters<InkadeServices["ingest"]["updateWebhook"]>[1] } & Parameters<
      InkadeServices["ingest"]["updateWebhook"]
    >[2],
    { readonly webhook: Awaited<ReturnType<InkadeServices["ingest"]["updateWebhook"]>> }
  >({
    kind: "ingest_webhook.update",
    auditAction: "update_ingest_webhook",
    mutatesSync: false,
    write: async (principal, input, execCtx) => {
      const { webhookId, ...patch } = input;
      return { webhook: await services.ingest.updateWebhook(principal, webhookId, patch, execCtx) };
    },
  });

  const deleteWebhookCommand = restWriteCommand<
    { readonly webhookId: Parameters<InkadeServices["ingest"]["deleteWebhook"]>[1] },
    { readonly deleted: true; readonly id: IngestWebhookId }
  >({
    kind: "ingest_webhook.delete",
    auditAction: "delete_ingest_webhook",
    mutatesSync: false,
    write: async (principal, input, execCtx) => {
      await services.ingest.deleteWebhook(principal, input.webhookId, execCtx);
      return { deleted: true, id: input.webhookId };
    },
  });

  // RSS / Atom / JSON Feeds
  router.get(v1Subpath(GET_RSS_FEEDS_ENDPOINT), async (c) => {
    const feeds = await services.ingest.listFeeds(c.get("principal"));
    return contractJson(c, GET_RSS_FEEDS_ENDPOINT, { feeds });
  });

  router.post(
    v1Subpath(POST_RSS_FEEDS_ENDPOINT),
    validateContractJson(POST_RSS_FEEDS_ENDPOINT, createRssFeedInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        createFeedCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_RSS_FEEDS_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_RSS_FEED_ENDPOINT),
    validateContractParam(PATCH_RSS_FEED_ENDPOINT, rssFeedIdParamSchema),
    validateContractJson(PATCH_RSS_FEED_ENDPOINT, updateRssFeedInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        updateFeedCommand,
        c.get("principal"),
        {
          feedId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_RSS_FEED_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_RSS_FEED_ENDPOINT),
    validateContractParam(DELETE_RSS_FEED_ENDPOINT, rssFeedIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        deleteFeedCommand,
        c.get("principal"),
        { feedId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_RSS_FEED_ENDPOINT, result);
    },
  );

  // Already lock-free `DomainCommand`s internally: never wrap them in an outer `openTx: true`.
  router.post(
    v1Subpath(POST_RSS_FEED_SYNC_ENDPOINT),
    validateContractParam(POST_RSS_FEED_SYNC_ENDPOINT, rssFeedIdParamSchema),
    async (c) => {
      const result = await services.ingest.syncFeed(
        c.get("principal"),
        c.req.valid("param").id,
        c.get("execCtx"),
      );
      return contractJson(c, POST_RSS_FEED_SYNC_ENDPOINT, result);
    },
  );

  router.post(v1Subpath(POST_RSS_FEEDS_SYNC_ALL_ENDPOINT), async (c) => {
    const results = await services.ingest.syncAllEnabledFeeds(
      c.get("principal"),
      c.get("execCtx"),
    );
    return contractJson(c, POST_RSS_FEEDS_SYNC_ALL_ENDPOINT, { results });
  });

  // Private Ingest Webhooks
  router.get(v1Subpath(GET_INGEST_WEBHOOKS_ENDPOINT), async (c) => {
    const webhooks = await services.ingest.listWebhooks(c.get("principal"));
    return contractJson(c, GET_INGEST_WEBHOOKS_ENDPOINT, { webhooks });
  });

  router.post(
    v1Subpath(POST_INGEST_WEBHOOKS_ENDPOINT),
    validateContractJson(POST_INGEST_WEBHOOKS_ENDPOINT, createIngestWebhookInputSchema),
    async (c) => {
      const created = await commandPipeline.run(
        createWebhookCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_INGEST_WEBHOOKS_ENDPOINT, created, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_INGEST_WEBHOOK_ENDPOINT),
    validateContractParam(PATCH_INGEST_WEBHOOK_ENDPOINT, ingestWebhookIdParamSchema),
    validateContractJson(PATCH_INGEST_WEBHOOK_ENDPOINT, updateIngestWebhookInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        updateWebhookCommand,
        c.get("principal"),
        {
          webhookId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_INGEST_WEBHOOK_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_INGEST_WEBHOOK_ENDPOINT),
    validateContractParam(DELETE_INGEST_WEBHOOK_ENDPOINT, ingestWebhookIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        deleteWebhookCommand,
        c.get("principal"),
        { webhookId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_INGEST_WEBHOOK_ENDPOINT, result);
    },
  );
}
