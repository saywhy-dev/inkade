import type { Hono } from "hono";
import {
  createEntityLinkInputSchema,
  entityLinkIdParamSchema,
  listEntityLinksQuerySchema,
  optionalBooleanQuerySchema,
  updateEntityLinkInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const listEntityLinksRouteQuerySchema = listEntityLinksQuerySchema.extend({
  includeUnresolved: optionalBooleanQuerySchema,
});

export function registerEntityLinkRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(
    "/entity-links",
    zValidate("query", listEntityLinksRouteQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const links = await services.entityLink.listLinks(c.get("principal"), {
        ...query,
        includeUnresolved: query.includeUnresolved ?? true,
      });
      return c.json({ links });
    },
  );

  router.post("/entity-links", zValidate("json", createEntityLinkInputSchema), async (c) => {
    const link = await services.entityLink.createLink(
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json({ link }, 201);
  });

  router.patch(
    "/entity-links/:id",
    zValidate("param", entityLinkIdParamSchema),
    zValidate("json", updateEntityLinkInputSchema),
    async (c) => {
      const linkId = c.req.valid("param").id;
      try {
        const link = await services.entityLink.updateLink(
          c.get("principal"),
          linkId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ link });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity link "${linkId}" not found`);
      }
    },
  );

  router.delete("/entity-links/:id", zValidate("param", entityLinkIdParamSchema), async (c) => {
    const linkId = c.req.valid("param").id;
    try {
      const result = await services.entityLink.deleteLink(
        c.get("principal"),
        linkId,
        c.get("execCtx"),
      );
      return c.json(result);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Entity link "${linkId}" not found`);
    }
  });
}
