import type { Hono } from "hono";
import { contextualRelatedInputSchema, semanticSearchInputSchema } from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { searchRouteQuerySchema } from "./schemas.ts";

export function registerSearchRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/search", zValidate("query", searchRouteQuerySchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "search_documents",
      principal: c.get("principal"),
      input: c.req.valid("query"),
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post("/search/semantic", zValidate("json", semanticSearchInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "semantic_search",
      principal: c.get("principal"),
      input: c.req.valid("json"),
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post(
    "/search/contextual-related",
    zValidate("json", contextualRelatedInputSchema),
    async (c) => {
      const result = await services.semanticSearch.findContextualRelated(
        c.get("principal"),
        c.req.valid("json"),
      );
      return c.json(result);
    },
  );

  router.get("/search/index-status", async (c) => {
    const status = await services.semanticSearch.getIndexStatus(c.get("principal"));
    return c.json({ status });
  });

  router.post("/search/reindex", async (c) => {
    const result = await services.semanticSearch.reindexWorkspace(c.get("principal"));
    return c.json(result);
  });
}
