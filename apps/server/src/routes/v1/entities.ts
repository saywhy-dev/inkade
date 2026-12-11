import type { Hono } from "hono";
import { z } from "zod";
import {
  attachEntityTagInputSchema,
  attachmentIdSchema,
  detachEntityTagInputSchema,
  entityPropertySchemaIdParamSchema,
  entityPropertySchemaQuerySchema,
  entityTypeSchema,
  listEntityTagsQuerySchema,
  optionalBooleanQuerySchema,
  projectIdSchema,
  spaceIdSchema,
  upsertEntityPropertySchemaInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const replaceEntityTagsBodySchema = z.object({
  targetType: entityTypeSchema,
  targetId: z.string().trim().min(1).max(160),
  tags: z.array(z.string().trim().min(1).max(120)).max(200),
});

const listEntityAttachmentsQuerySchema = z.object({
  entityType: entityTypeSchema.optional(),
  entityId: z.string().trim().min(1).max(160).optional(),
  attachmentId: attachmentIdSchema.optional(),
});

const queryEntitiesBodySchema = z.object({
  entityTypes: z.array(entityTypeSchema).min(1).max(20).optional(),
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
  entityType: entityTypeSchema.optional(),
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

function registerEntityTagRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/entity-tags", zValidate("query", listEntityTagsQuerySchema), async (c) => {
    const tags = await services.tag.listEntityTags(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json({ tags });
  });

  router.post("/entity-tags", zValidate("json", attachEntityTagInputSchema), async (c) => {
    const tag = await services.tag.attachTag(
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json({ tag }, 201);
  });

  router.delete("/entity-tags", zValidate("json", detachEntityTagInputSchema), async (c) => {
    await services.tag.detachTag(
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json({ deleted: true, detached: true });
  });

  router.put(
    "/entity-tags/replace",
    zValidate("json", replaceEntityTagsBodySchema),
    async (c) => {
      const principal = c.get("principal");
      const { targetType, targetId, tags } = c.req.valid("json");
      await services.tag.replaceEntityTags(
        principal,
        targetType,
        targetId,
        tags,
        c.get("execCtx"),
      );
      const updatedTags = await services.tag.listEntityTags(principal, {
        entityType: targetType,
        entityId: targetId,
      });
      return c.json({ tags: updatedTags });
    },
  );
}

function registerPropertySchemaRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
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
      const schema = await services.entityPropertySchema.upsertSchema(
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json({ schema });
    },
  );

  router.post(
    "/property-schemas",
    zValidate("json", upsertEntityPropertySchemaInputSchema),
    async (c) => {
      const schema = await services.entityPropertySchema.upsertSchema(
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json({ schema }, 201);
    },
  );

  router.delete(
    "/property-schemas/:id",
    zValidate("param", entityPropertySchemaIdParamSchema),
    async (c) => {
      const schemaId = c.req.valid("param").id;
      try {
        const result = await services.entityPropertySchema.deleteSchema(
          c.get("principal"),
          schemaId,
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
  registerEntityTagRoutes(router, services);
  registerPropertySchemaRoutes(router, services);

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
