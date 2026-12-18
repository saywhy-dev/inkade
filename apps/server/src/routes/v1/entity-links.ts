import type { Hono } from "hono";
import {
  CREATE_ENTITY_LINK_ENDPOINT,
  DELETE_ENTITY_LINK_ENDPOINT,
  LIST_ENTITY_LINKS_ENDPOINT,
  UPDATE_ENTITY_LINK_ENDPOINT,
} from "@inkade/core/contracts";
import {
  createEntityLinkInputSchema,
  entityLinkIdParamSchema,
  listEntityLinksRouteQuerySchema,
  updateEntityLinkInputSchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

function createEntityLinkRouteCommands(services: InkadeServices) {
  const { entityLink } = services;

  return {
    create: restWriteCommand<
      Parameters<InkadeServices["entityLink"]["createLink"]>[1],
      { readonly link: Awaited<ReturnType<InkadeServices["entityLink"]["createLink"]>> }
    >({
      kind: "entity_link.create",
      auditAction: "create_entity_link",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        link: await entityLink.createLink(principal, input, execCtx),
      }),
    }),

    update: restWriteCommand<
      { readonly linkId: Parameters<InkadeServices["entityLink"]["updateLink"]>[1] } & Parameters<
        InkadeServices["entityLink"]["updateLink"]
      >[2],
      { readonly link: Awaited<ReturnType<InkadeServices["entityLink"]["updateLink"]>> }
    >({
      kind: "entity_link.update",
      auditAction: "update_entity_link",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { linkId, ...patch } = input;
        return { link: await entityLink.updateLink(principal, linkId, patch, execCtx) };
      },
    }),

    remove: restWriteCommand<
      { readonly linkId: Parameters<InkadeServices["entityLink"]["deleteLink"]>[1] },
      Awaited<ReturnType<InkadeServices["entityLink"]["deleteLink"]>>
    >({
      kind: "entity_link.delete",
      auditAction: "delete_entity_link",
      mutatesSync: true,
      write: (principal, input, execCtx) =>
        entityLink.deleteLink(principal, input.linkId, execCtx),
    }),
  };
}

export function registerEntityLinkRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createEntityLinkRouteCommands(services);
  const { commandPipeline } = services;

  router.get(
    v1Subpath(LIST_ENTITY_LINKS_ENDPOINT),
    validateContractQuery(LIST_ENTITY_LINKS_ENDPOINT, listEntityLinksRouteQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const links = await services.entityLink.listLinks(c.get("principal"), {
        ...query,
        includeUnresolved: query.includeUnresolved ?? true,
      });
      return contractJson(c, LIST_ENTITY_LINKS_ENDPOINT, { links });
    },
  );

  router.post(
    v1Subpath(CREATE_ENTITY_LINK_ENDPOINT),
    validateContractJson(CREATE_ENTITY_LINK_ENDPOINT, createEntityLinkInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, CREATE_ENTITY_LINK_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(UPDATE_ENTITY_LINK_ENDPOINT),
    validateContractParam(UPDATE_ENTITY_LINK_ENDPOINT, entityLinkIdParamSchema),
    validateContractJson(UPDATE_ENTITY_LINK_ENDPOINT, updateEntityLinkInputSchema),
    async (c) => {
      const linkId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.update,
          c.get("principal"),
          {
            linkId,
            ...c.req.valid("json"),
          },
          c.get("execCtx"),
        );
        return contractJson(c, UPDATE_ENTITY_LINK_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity link "${linkId}" not found`);
      }
    },
  );

  router.delete(
    v1Subpath(DELETE_ENTITY_LINK_ENDPOINT),
    validateContractParam(DELETE_ENTITY_LINK_ENDPOINT, entityLinkIdParamSchema),
    async (c) => {
      const linkId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.remove,
          c.get("principal"),
          { linkId },
          c.get("execCtx"),
        );
        return contractJson(c, DELETE_ENTITY_LINK_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity link "${linkId}" not found`);
      }
    },
  );
}
