import type { Hono } from "hono";
import {
  createShareLinkInputSchema,
  listShareLinksQuerySchema,
  shareLinkIdParamSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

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

  router.delete("/share-links/:id", zValidate("param", shareLinkIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const shareLink = await services.share.revokeShareLink(c.get("principal"), id);
    return c.json({ shareLink });
  });
}
