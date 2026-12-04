import type { Hono } from "hono";
import { asShareLinkId, createShareLinkInputSchema } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { listShareLinksQuerySchema } from "./schemas.ts";

export function registerShareLinkRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/share-links", zValidate("query", listShareLinksQuerySchema), async (c) => {
    const shareLinks = await services.share.listShareLinks(
      c.get("principal"),
      c.req.valid("query").documentId,
    );
    return c.json({ shareLinks });
  });

  router.post("/share-links", zValidate("json", createShareLinkInputSchema), async (c) => {
    const shareLink = await services.share.createShareLink(
      c.get("principal"),
      c.req.valid("json"),
    );
    return c.json({ shareLink }, 201);
  });

  router.delete("/share-links/:id", async (c) => {
    const shareLink = await services.share.revokeShareLink(
      c.get("principal"),
      asShareLinkId(c.req.param("id")),
    );
    return c.json({ shareLink });
  });
}
