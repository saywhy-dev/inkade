import type { Hono } from "hono";
import { z } from "zod";
import {
  attachEntityTagInputSchema,
  attachmentIdSchema,
  detachEntityTagInputSchema,
  entityPropertySchemaIdParamSchema,
  entityPropertySchemaQuerySchema,
  listEntityTagsQuerySchema,
  openEntityTypeSchema,
  optionalBooleanQuerySchema,
  projectIdSchema,
  spaceIdSchema,
  upsertEntityPropertySchemaInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

const replaceEntityTagsBodySchema = z.object({
  targetType: openEntityTypeSchema,
  targetId: z.string().trim().min(1).max(160),
  tags: z.array(z.string().trim().min(1).max(120)).max(200),
});

const listEntityAttachmentsQuerySchema = z.object({
  entityType: openEntityTypeSchema.optional(),
  entityId: z.string().trim().min(1).max(160).optional(),
  attachmentId: attachmentIdSchema.optional(),
});

const queryEntitiesBodySchema = z.object({
  entityTypes: z.array(openEntityTypeSchema).min(1).max(20).optional(),
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  statusId: z.string().trim().min(1).max(128).optional(),
  tags: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  q: z.string().trim().max(300).optional(),
  propertyFilters: z.record(z.string(), z.unknown()).optional(),
  sortBy: z.string().trim().min(1).max(64).optional(),
  sortDir: z.enum(["asc", "desc"]).optional(),
  cursor: z.string().trim().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const discoverSchemaQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  entityType: openEntityTypeSchema.optional(),
  includeGuidanceMeta: optionalBooleanQuerySchema,
  includeWorkflowStates: optionalBooleanQuerySchema,
  includePropertySchemas: optionalBooleanQuerySchema,
});

const resolveGuidanceQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  maxTokensPerLayer: z.coerce.number().int().positive().max(10_000).optional(),
  maxTotalTokens: z.coerce.number().int().positive().max(50_000).optional(),
});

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

  router.get("/entity-tags", zValidate("query", listEntityTagsQuerySchema), async (c) => {
    const tags = await services.tag.listEntityTags(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json({ tags });
  });

  router.post("/entity-tags", zValidate("json", attachEntityTagInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.attach,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.delete("/entity-tags", zValidate("json", detachEntityTagInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.detach,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.put(
    "/entity-tags/replace",
    zValidate("json", replaceEntityTagsBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.replace,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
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
    "/property-schemas",
    zValidate("query", entityPropertySchemaQuerySchema),
    async (c) => {
      const schemas = await services.entityPropertySchema.listSchemas(
        c.get("principal"),
        c.req.valid("query"),
      );
      return c.json({ schemas });
    },
  );

  router.put(
    "/property-schemas",
    zValidate("json", upsertEntityPropertySchemaInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.upsertSchema,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/property-schemas",
    zValidate("json", upsertEntityPropertySchemaInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.upsertSchema,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );

  router.delete(
    "/property-schemas/:id",
    zValidate("param", entityPropertySchemaIdParamSchema),
    async (c) => {
      const schemaId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.deleteSchema,
          c.get("principal"),
          { schemaId },
          c.get("execCtx"),
        );
        return c.json(result);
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
    "/entity-attachments",
    zValidate("query", listEntityAttachmentsQuerySchema),
    async (c) => {
      const attachments = await services.attachment.listEntityAttachments(
        c.get("principal"),
        c.req.valid("query"),
      );
      return c.json({ attachments });
    },
  );

  router.post("/entities/query", zValidate("json", queryEntitiesBodySchema), async (c) => {
    const result = await services.viewQuery.queryEntities(
      c.get("principal"),
      c.req.valid("json"),
    );
    return c.json(result);
  });

  router.get("/schema/discover", zValidate("query", discoverSchemaQuerySchema), async (c) => {
    const result = await services.viewQuery.discoverSchema(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json(result);
  });

  router.get(
    "/guidance/resolve",
    zValidate("query", resolveGuidanceQuerySchema),
    async (c) => {
      const { spaceId, projectId, maxTotalTokens } = c.req.valid("query");
      const result = await services.guidance.resolveGuidance(c.get("principal"), {
        ...(spaceId !== undefined ? { spaceId } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(maxTotalTokens !== undefined ? { maxTotalTokens } : {}),
      });
      return c.json(result);
    },
  );
}
