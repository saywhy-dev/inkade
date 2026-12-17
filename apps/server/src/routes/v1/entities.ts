import type { Hono } from "hono";
import {
  attachEntityTagEndpoint,
  deletePropertySchemaEndpoint,
  detachEntityTagEndpoint,
  discoverSchemaEndpoint,
  listEntityAttachmentsEndpoint,
  listEntityTagsEndpoint,
  listPropertySchemasEndpoint,
  postPropertySchemaEndpoint,
  putPropertySchemaEndpoint,
  queryEntitiesEndpoint,
  replaceEntityTagsEndpoint,
  resolveGuidanceEndpoint,
} from "@inkade/core/contracts";
import {
  attachEntityTagInputSchema,
  detachEntityTagInputSchema,
  discoverSchemaQuerySchema,
  entityPropertySchemaIdParamSchema,
  entityPropertySchemaQuerySchema,
  listEntityAttachmentsQuerySchema,
  listEntityTagsQuerySchema,
  queryEntitiesBodySchema,
  replaceEntityTagsBodySchema,
  resolveGuidanceQuerySchema,
  upsertEntityPropertySchemaInputSchema,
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

/** Entity tag and property-schema writes are sync-tracked cross-entity metadata. */
function createEntityTagRouteCommands(services: InkadeServices) {
  const { tag, entityPropertySchema } = services;

  return {
    attach: restWriteCommand<
      Parameters<InkadeServices["tag"]["attachTag"]>[1],
      { readonly tag: Awaited<ReturnType<InkadeServices["tag"]["attachTag"]>> }
    >({
      kind: "entity_tag.attach",
      auditAction: "attach_entity_tag",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        tag: await tag.attachTag(principal, input, execCtx),
      }),
    }),

    detach: restWriteCommand<
      Parameters<InkadeServices["tag"]["detachTag"]>[1],
      { readonly deleted: true; readonly detached: true }
    >({
      kind: "entity_tag.detach",
      auditAction: "detach_entity_tag",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        await tag.detachTag(principal, input, execCtx);
        return { deleted: true, detached: true };
      },
    }),

    replace: restWriteCommand<
      {
        readonly targetType: Parameters<InkadeServices["tag"]["replaceEntityTags"]>[1];
        readonly targetId: Parameters<InkadeServices["tag"]["replaceEntityTags"]>[2];
        readonly tags: Parameters<InkadeServices["tag"]["replaceEntityTags"]>[3];
      },
      { readonly tags: Awaited<ReturnType<InkadeServices["tag"]["listEntityTags"]>> }
    >({
      kind: "entity_tag.replace",
      auditAction: "replace_entity_tags",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        await tag.replaceEntityTags(
          principal,
          input.targetType,
          input.targetId,
          input.tags,
          execCtx,
        );
        return {
          tags: await tag.listEntityTags(principal, {
            entityType: input.targetType,
            entityId: input.targetId,
          }),
        };
      },
    }),

    upsertSchema: restWriteCommand<
      Parameters<InkadeServices["entityPropertySchema"]["upsertSchema"]>[1],
      { readonly schema: Awaited<ReturnType<InkadeServices["entityPropertySchema"]["upsertSchema"]>> }
    >({
      kind: "property_schema.upsert",
      auditAction: "upsert_property_schema",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        schema: await entityPropertySchema.upsertSchema(principal, input, execCtx),
      }),
    }),

    deleteSchema: restWriteCommand<
      { readonly schemaId: Parameters<InkadeServices["entityPropertySchema"]["deleteSchema"]>[1] },
      Awaited<ReturnType<InkadeServices["entityPropertySchema"]["deleteSchema"]>>
    >({
      kind: "property_schema.delete",
      auditAction: "delete_property_schema",
      mutatesSync: true,
      write: (principal, input, execCtx) =>
        entityPropertySchema.deleteSchema(principal, input.schemaId, execCtx),
    }),
  };
}

type EntityTagRouteCommands = ReturnType<typeof createEntityTagRouteCommands>;

function registerEntityTagRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: EntityTagRouteCommands,
): void {
  const { commandPipeline } = services;

  router.get(
    v1Subpath(listEntityTagsEndpoint),
    validateContractQuery(listEntityTagsQuerySchema),
    async (c) => {
      const tags = await services.tag.listEntityTags(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, listEntityTagsEndpoint, { tags });
    },
  );

  router.post(
    v1Subpath(attachEntityTagEndpoint),
    validateContractJson(attachEntityTagInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.attach,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, attachEntityTagEndpoint, result, 201);
    },
  );

  router.delete(
    v1Subpath(detachEntityTagEndpoint),
    validateContractJson(detachEntityTagInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.detach,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, detachEntityTagEndpoint, result);
    },
  );

  router.put(
    v1Subpath(replaceEntityTagsEndpoint),
    validateContractJson(replaceEntityTagsBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.replace,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, replaceEntityTagsEndpoint, result);
    },
  );
}

function registerPropertySchemaRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: EntityTagRouteCommands,
): void {
  const { commandPipeline } = services;

  router.get(
    v1Subpath(listPropertySchemasEndpoint),
    validateContractQuery(entityPropertySchemaQuerySchema),
    async (c) => {
      const schemas = await services.entityPropertySchema.listSchemas(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, listPropertySchemasEndpoint, { schemas });
    },
  );

  router.put(
    v1Subpath(putPropertySchemaEndpoint),
    validateContractJson(upsertEntityPropertySchemaInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.upsertSchema,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, putPropertySchemaEndpoint, result);
    },
  );

  router.post(
    v1Subpath(postPropertySchemaEndpoint),
    validateContractJson(upsertEntityPropertySchemaInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.upsertSchema,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, postPropertySchemaEndpoint, result, 201);
    },
  );

  router.delete(
    v1Subpath(deletePropertySchemaEndpoint),
    validateContractParam(entityPropertySchemaIdParamSchema),
    async (c) => {
      const schemaId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.deleteSchema,
          c.get("principal"),
          { schemaId },
          c.get("execCtx"),
        );
        return contractJson(c, deletePropertySchemaEndpoint, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Property schema "${schemaId}" not found`);
      }
    },
  );
}

export function registerEntityRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createEntityTagRouteCommands(services);
  registerEntityTagRoutes(router, services, commands);
  registerPropertySchemaRoutes(router, services, commands);

  router.get(
    v1Subpath(listEntityAttachmentsEndpoint),
    validateContractQuery(listEntityAttachmentsQuerySchema),
    async (c) => {
      const attachments = await services.attachment.listEntityAttachments(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, listEntityAttachmentsEndpoint, { attachments });
    },
  );

  router.post(
    v1Subpath(queryEntitiesEndpoint),
    validateContractJson(queryEntitiesBodySchema),
    async (c) => {
      const result = await services.viewQuery.queryEntities(
        c.get("principal"),
        c.req.valid("json"),
      );
      return contractJson(c, queryEntitiesEndpoint, result);
    },
  );

  router.get(
    v1Subpath(discoverSchemaEndpoint),
    validateContractQuery(discoverSchemaQuerySchema),
    async (c) => {
      const result = await services.viewQuery.discoverSchema(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, discoverSchemaEndpoint, result);
    },
  );

  router.get(
    v1Subpath(resolveGuidanceEndpoint),
    validateContractQuery(resolveGuidanceQuerySchema),
    async (c) => {
      const { spaceId, projectId, maxTotalTokens } = c.req.valid("query");
      const result = await services.guidance.resolveGuidance(c.get("principal"), {
        ...(spaceId !== undefined ? { spaceId } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(maxTotalTokens !== undefined ? { maxTotalTokens } : {}),
      });
      return contractJson(c, resolveGuidanceEndpoint, result);
    },
  );
}
