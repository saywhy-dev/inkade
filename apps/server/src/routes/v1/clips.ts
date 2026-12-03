import type { Hono } from "hono";
import { clipLookupQuerySchema, ingestClipUrlInputSchema } from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export function registerClipRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/clips/lookup", zValidate("query", clipLookupQuerySchema), async (c) => {
    const { url } = c.req.valid("query");
    const result = await services.clipper.lookupByUrl(c.get("principal"), url);
    return c.json(result);
  });

  router.post("/clips/ingest-url", zValidate("json", ingestClipUrlInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "clip_url",
      principal: c.get("principal"),
      input: c.req.valid("json"),
      ctx: c.get("execCtx"),
    });
    return c.json(result, 201);
  });
}
