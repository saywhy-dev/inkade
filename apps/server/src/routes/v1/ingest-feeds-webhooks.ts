import type { Hono } from "hono";
import {
  asIngestWebhookId,
  asRssFeedId,
  createIngestWebhookInputSchema,
  createRssFeedInputSchema,
  InkadeError,
  updateIngestWebhookInputSchema,
  updateRssFeedInputSchema,
  webhookIngestPayloadSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

export function registerPublicIngestRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.post("/ingest/:webhookToken", async (c, next) => {
    const webhookToken = c.req.param("webhookToken");
    if (webhookToken === "audio") {
      return next();
    }
    const contentLength = Number(c.req.header("content-length") ?? 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BODY_BYTES) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Webhook payload exceeds maximum ${MAX_WEBHOOK_BODY_BYTES} bytes`,
      );
    }

    const rawText = await c.req.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_WEBHOOK_BODY_BYTES) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Webhook payload exceeds maximum ${MAX_WEBHOOK_BODY_BYTES} bytes`,
      );
    }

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

    const parsed = webhookIngestPayloadSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid webhook ingest payload", {
        issues: parsed.error.issues,
      });
    }

    const result = await services.ingest.ingestByWebhookToken(webhookToken, parsed.data);
    return c.json(result, 201);
  });
}

export function registerIngestFeedsAndWebhooksRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  // RSS / Atom / JSON Feeds
  router.get("/rss-feeds", async (c) => {
    const feeds = await services.ingest.listFeeds(c.get("principal"));
    return c.json({ feeds });
  });

  router.post("/rss-feeds", zValidate("json", createRssFeedInputSchema), async (c) => {
    const feed = await services.ingest.createFeed(c.get("principal"), c.req.valid("json"));
    return c.json({ feed }, 201);
  });

  router.patch("/rss-feeds/:id", zValidate("json", updateRssFeedInputSchema), async (c) => {
    const feed = await services.ingest.updateFeed(
      c.get("principal"),
      asRssFeedId(c.req.param("id")),
      c.req.valid("json"),
    );
    return c.json({ feed });
  });

  router.delete("/rss-feeds/:id", async (c) => {
    const id = asRssFeedId(c.req.param("id"));
    await services.ingest.deleteFeed(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.post("/rss-feeds/:id/sync", async (c) => {
    const result = await services.ingest.syncFeed(
      c.get("principal"),
      asRssFeedId(c.req.param("id")),
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post("/rss-feeds/sync", async (c) => {
    const results = await services.ingest.syncAllEnabledFeeds(
      c.get("principal"),
      c.get("execCtx"),
    );
    return c.json({ results });
  });

  // Private Ingest Webhooks
  router.get("/ingest-webhooks", async (c) => {
    const webhooks = await services.ingest.listWebhooks(c.get("principal"));
    return c.json({ webhooks });
  });

  router.post(
    "/ingest-webhooks",
    zValidate("json", createIngestWebhookInputSchema),
    async (c) => {
      const created = await services.ingest.createWebhook(c.get("principal"), c.req.valid("json"));
      return c.json(created, 201);
    },
  );

  router.patch(
    "/ingest-webhooks/:id",
    zValidate("json", updateIngestWebhookInputSchema),
    async (c) => {
      const webhook = await services.ingest.updateWebhook(
        c.get("principal"),
        asIngestWebhookId(c.req.param("id")),
        c.req.valid("json"),
      );
      return c.json({ webhook });
    },
  );

  router.delete("/ingest-webhooks/:id", async (c) => {
    const id = asIngestWebhookId(c.req.param("id"));
    await services.ingest.deleteWebhook(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });
}
