import type { Hono } from "hono";
import { deleteTagEndpoint, listTagsEndpoint, updateTagEndpoint } from "@inkade/core/contracts";
import { tagRouteParamSchema, upsertWorkspaceTagInputSchema } from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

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

  router.get(v1Subpath(listTagsEndpoint), async (c) => {
    const tags = await services.tag.listTags(c.get("principal"));
    return contractJson(c, listTagsEndpoint, { tags });
  });

  router.patch(
    v1Subpath(updateTagEndpoint),
    validateContractParam(tagRouteParamSchema),
    validateContractJson(upsertWorkspaceTagInputSchema),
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
      return contractJson(c, updateTagEndpoint, result);
    },
  );

  router.delete(
    v1Subpath(deleteTagEndpoint),
    validateContractParam(tagRouteParamSchema),
    async (c) => {
      const { tag } = c.req.valid("param");
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { tag },
        c.get("execCtx"),
      );
      return contractJson(c, deleteTagEndpoint, result);
    },
  );
}
