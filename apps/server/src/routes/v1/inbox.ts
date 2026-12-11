import type { Hono } from "hono";
import { inboxFeedQuerySchema } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export function registerInboxRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/inbox/feed", zValidate("query", inboxFeedQuerySchema), async (c) => {
    const result = await services.inboxFeed.getInboxFeed(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json(result);
  });
}
