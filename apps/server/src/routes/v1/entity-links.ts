import type { Hono } from "hono";
import { asLinkId, openEntityTypeSchema } from "@inkade/core";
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
import { defineCommand } from "../../application/command-contract.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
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
import { replayOrNull, restWriteCommand } from "./write-command.ts";

interface EntityLinkCreateRestInput {
  readonly input: Parameters<InkadeServices["entityLink"]["createLink"]>[1];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

interface EntityLinkCreateOutcome {
  readonly link: Awaited<ReturnType<InkadeServices["entityLink"]["createLink"]>>;
  readonly replayed: boolean;
}

function readLinkReplayKeys(response: unknown): {
  readonly srcType: ReturnType<typeof openEntityTypeSchema.parse>;
  readonly srcId: string;
} | null {
  if (!response || typeof response !== "object") return null;
  const record = response as Record<string, unknown>;
  const parsedType = openEntityTypeSchema.safeParse(record.srcType);
  if (!parsedType.success || typeof record.srcId !== "string" || record.srcId.length === 0) {
    return null;
  }
  return { srcType: parsedType.data, srcId: record.srcId };
}

function createEntityLinkRouteCommands(services: InkadeServices) {
  const { entityLink } = services;

  return {
    create: defineCommand<EntityLinkCreateRestInput, undefined, EntityLinkCreateOutcome>({
      kind: "entity_link.create",
      auditAction: "create_entity_link",
      mutatesSync: true,
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "create_entity_link",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: EntityLinkCreateOutcome) => outcome.link.id,
          serializeResponse: (outcome: EntityLinkCreateOutcome) => ({
            resourceId: outcome.link.id,
            version: outcome.link.version,
            srcType: outcome.link.srcType,
            srcId: outcome.link.srcId,
          }),
          replay: async (record: {
            readonly resourceId: string | null;
            readonly response: unknown;
          }) => {
            const resourceId = record.resourceId;
            if (resourceId === null) return null;
            const targetId = asLinkId(resourceId);
            const keys = readLinkReplayKeys(record.response);
            const srcType = keys?.srcType ?? input.input.srcType;
            const srcId = keys?.srcId ?? input.input.srcId;
            const links = await replayOrNull(() =>
              entityLink.listLinks(principal, {
                srcType,
                srcId,
                includeUnresolved: true,
                limit: 500,
              }),
            );
            const existing = links?.find((item) => item.id === targetId) ?? null;
            return existing === null ? null : { link: existing, replayed: true };
          },
        };
      },
      commit: async ({ principal, input, execCtx }) => ({
        link: await entityLink.createLink(principal, input.input, execCtx),
        replayed: false,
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
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      const outcome = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        {
          input,
          ...(idempotencyKey !== null
            ? { idempotencyKey, requestHash: computeRequestHash(input) }
            : {}),
        },
        c.get("execCtx"),
      );
      return contractJson(
        c,
        CREATE_ENTITY_LINK_ENDPOINT,
        { link: outcome.link },
        outcome.replayed ? 200 : 201,
      );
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
