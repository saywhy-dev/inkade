import type { Hono } from "hono";
import { z } from "zod";
import { safeDecodeUriComponent, tagParamSchema, upsertWorkspaceTagInputSchema } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const tagRouteParamSchema = z.object({
  tag: z.string().transform(safeDecodeUriComponent).pipe(tagParamSchema),
});

export function registerTagRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/tags", async (c) => {
    const tags = await services.tag.listTags(c.get("principal"));
    return c.json({ tags });
  });

  router.patch(
    "/tags/:tag",
    zValidate("param", tagRouteParamSchema),
    zValidate("json", upsertWorkspaceTagInputSchema),
    async (c) => {
      const { tag } = c.req.valid("param");
      const result = await services.tag.updateTag(
        c.get("principal"),
        tag,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete("/tags/:tag", zValidate("param", tagRouteParamSchema), async (c) => {
    const { tag } = c.req.valid("param");
    const result = await services.tag.deleteTag(
      c.get("principal"),
      tag,
      c.get("execCtx"),
    );
    return c.json(result);
  });
}
