import type { Hono } from "hono";
import { z } from "zod";
import { safeDecodeUriComponent, tagParamSchema, upsertWorkspaceTagInputSchema } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

const tagRouteParamSchema = z.object({
  tag: z.string().transform(safeDecodeUriComponent).pipe(tagParamSchema),
});

/** Workspace tag writes rewrite `entity_tags`, so peers must re-pull. */
function createTagRouteCommands(services: InkadeServices) {
  const { tag } = services;

  return {
    update: restWriteCommand<
      { readonly tag: string } & Parameters<InkadeServices["tag"]["updateTag"]>[2],
      Awaited<ReturnType<InkadeServices["tag"]["updateTag"]>>
    >({
      kind: "tag.update",
      auditAction: "update_tag",
      mutatesSync: true,
      write: (principal, input, execCtx) => {
        const { tag: tagName, ...patch } = input;
        return tag.updateTag(principal, tagName, patch, execCtx);
      },
    }),

    remove: restWriteCommand<
      { readonly tag: string },
      Awaited<ReturnType<InkadeServices["tag"]["deleteTag"]>>
    >({
      kind: "tag.delete",
      auditAction: "delete_tag",
      mutatesSync: true,
      write: (principal, input, execCtx) => tag.deleteTag(principal, input.tag, execCtx),
    }),
  };
}

export function registerTagRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createTagRouteCommands(services);
  const { commandPipeline } = services;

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
      const result = await commandPipeline.run(
        commands.update,
        c.get("principal"),
        {
          tag,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete("/tags/:tag", zValidate("param", tagRouteParamSchema), async (c) => {
    const { tag } = c.req.valid("param");
    const result = await commandPipeline.run(
      commands.remove,
      c.get("principal"),
      { tag },
      c.get("execCtx"),
    );
    return c.json(result);
  });
}
