import type { Hono } from "hono";
import {
  DELETE_TAG_ENDPOINT,
  GET_TAG_IMPACT_ENDPOINT,
  LIST_TAGS_ENDPOINT,
  UPDATE_TAG_ENDPOINT,
} from "@inkade/core/contracts";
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

  router.get(v1Subpath(LIST_TAGS_ENDPOINT), async (c) => {
    const tags = await services.tag.listTags(c.get("principal"));
    return contractJson(c, LIST_TAGS_ENDPOINT, { tags });
  });

  router.get(
    v1Subpath(GET_TAG_IMPACT_ENDPOINT),
    validateContractParam(GET_TAG_IMPACT_ENDPOINT, tagRouteParamSchema),
    async (c) => {
      const impact = await services.tag.getTagImpact(c.get("principal"), c.req.valid("param").tag);
      c.header("Cache-Control", "no-store");
      return contractJson(c, GET_TAG_IMPACT_ENDPOINT, impact);
    },
  );

  router.patch(
    v1Subpath(UPDATE_TAG_ENDPOINT),
    validateContractParam(UPDATE_TAG_ENDPOINT, tagRouteParamSchema),
    validateContractJson(UPDATE_TAG_ENDPOINT, upsertWorkspaceTagInputSchema),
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
      return contractJson(c, UPDATE_TAG_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_TAG_ENDPOINT),
    validateContractParam(DELETE_TAG_ENDPOINT, tagRouteParamSchema),
    async (c) => {
      const { tag } = c.req.valid("param");
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { tag },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_TAG_ENDPOINT, result);
    },
  );
}
