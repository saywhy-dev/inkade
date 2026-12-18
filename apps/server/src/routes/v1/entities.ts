import type { Hono } from "hono";
import {
  ATTACH_ENTITY_TAG_ENDPOINT,
  DELETE_PROPERTY_SCHEMA_ENDPOINT,
  DETACH_ENTITY_TAG_ENDPOINT,
  DISCOVER_SCHEMA_ENDPOINT,
  LIST_ENTITY_ATTACHMENTS_ENDPOINT,
  LIST_ENTITY_TAGS_ENDPOINT,
  LIST_PROPERTY_SCHEMAS_ENDPOINT,
  POST_PROPERTY_SCHEMA_ENDPOINT,
  PUT_PROPERTY_SCHEMA_ENDPOINT,
  QUERY_ENTITIES_ENDPOINT,
  REPLACE_ENTITY_TAGS_ENDPOINT,
  RESOLVE_GUIDANCE_ENDPOINT,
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
    v1Subpath(LIST_ENTITY_TAGS_ENDPOINT),
    validateContractQuery(LIST_ENTITY_TAGS_ENDPOINT, listEntityTagsQuerySchema),
    async (c) => {
      const tags = await services.tag.listEntityTags(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, LIST_ENTITY_TAGS_ENDPOINT, { tags });
    },
  );

  router.post(
    v1Subpath(ATTACH_ENTITY_TAG_ENDPOINT),
    validateContractJson(ATTACH_ENTITY_TAG_ENDPOINT, attachEntityTagInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.attach,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, ATTACH_ENTITY_TAG_ENDPOINT, result, 201);
    },
  );

  router.delete(
    v1Subpath(DETACH_ENTITY_TAG_ENDPOINT),
    validateContractJson(DETACH_ENTITY_TAG_ENDPOINT, detachEntityTagInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.detach,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, DETACH_ENTITY_TAG_ENDPOINT, result);
    },
  );

  router.put(
    v1Subpath(REPLACE_ENTITY_TAGS_ENDPOINT),
    validateContractJson(REPLACE_ENTITY_TAGS_ENDPOINT, replaceEntityTagsBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.replace,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, REPLACE_ENTITY_TAGS_ENDPOINT, result);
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
    v1Subpath(LIST_PROPERTY_SCHEMAS_ENDPOINT),
    validateContractQuery(LIST_PROPERTY_SCHEMAS_ENDPOINT, entityPropertySchemaQuerySchema),
    async (c) => {
      const schemas = await services.entityPropertySchema.listSchemas(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, LIST_PROPERTY_SCHEMAS_ENDPOINT, { schemas });
    },
  );

  router.put(
    v1Subpath(PUT_PROPERTY_SCHEMA_ENDPOINT),
    validateContractJson(PUT_PROPERTY_SCHEMA_ENDPOINT, upsertEntityPropertySchemaInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.upsertSchema,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, PUT_PROPERTY_SCHEMA_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_PROPERTY_SCHEMA_ENDPOINT),
    validateContractJson(POST_PROPERTY_SCHEMA_ENDPOINT, upsertEntityPropertySchemaInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.upsertSchema,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_PROPERTY_SCHEMA_ENDPOINT, result, 201);
    },
  );

  router.delete(
    v1Subpath(DELETE_PROPERTY_SCHEMA_ENDPOINT),
    validateContractParam(DELETE_PROPERTY_SCHEMA_ENDPOINT, entityPropertySchemaIdParamSchema),
    async (c) => {
      const schemaId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.deleteSchema,
          c.get("principal"),
          { schemaId },
          c.get("execCtx"),
        );
        return contractJson(c, DELETE_PROPERTY_SCHEMA_ENDPOINT, result);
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
    v1Subpath(LIST_ENTITY_ATTACHMENTS_ENDPOINT),
    validateContractQuery(LIST_ENTITY_ATTACHMENTS_ENDPOINT, listEntityAttachmentsQuerySchema),
    async (c) => {
      const attachments = await services.attachment.listEntityAttachments(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, LIST_ENTITY_ATTACHMENTS_ENDPOINT, { attachments });
    },
  );

  router.post(
    v1Subpath(QUERY_ENTITIES_ENDPOINT),
    validateContractJson(QUERY_ENTITIES_ENDPOINT, queryEntitiesBodySchema),
    async (c) => {
      const result = await services.viewQuery.queryEntities(
        c.get("principal"),
        c.req.valid("json"),
      );
      return contractJson(c, QUERY_ENTITIES_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(DISCOVER_SCHEMA_ENDPOINT),
    validateContractQuery(DISCOVER_SCHEMA_ENDPOINT, discoverSchemaQuerySchema),
    async (c) => {
      const result = await services.viewQuery.discoverSchema(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, DISCOVER_SCHEMA_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(RESOLVE_GUIDANCE_ENDPOINT),
    validateContractQuery(RESOLVE_GUIDANCE_ENDPOINT, resolveGuidanceQuerySchema),
    async (c) => {
      const { spaceId, projectId, maxTotalTokens } = c.req.valid("query");
      const result = await services.guidance.resolveGuidance(c.get("principal"), {
        ...(spaceId !== undefined ? { spaceId } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(maxTotalTokens !== undefined ? { maxTotalTokens } : {}),
      });
      return contractJson(c, RESOLVE_GUIDANCE_ENDPOINT, result);
    },
  );
}
