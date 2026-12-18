import type { Hono } from "hono";
import { inboxFeedQuerySchema } from "@inkade/core";
import { INBOX_FEED_ENDPOINT } from "@inkade/core/contracts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { contractJson, validateContractQuery, v1Subpath } from "../contract-route.ts";

export function registerInboxRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(
    v1Subpath(INBOX_FEED_ENDPOINT),
    validateContractQuery(INBOX_FEED_ENDPOINT, inboxFeedQuerySchema),
    async (c) => {
      const result = await services.inboxFeed.getInboxFeed(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, INBOX_FEED_ENDPOINT, result);
    },
  );
}
