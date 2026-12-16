import type { Hono } from "hono";
import { z } from "zod";
import {
  createObjectInputSchema,
  createObjectTypeInputSchema,
  objectIdSchema,
  openEntityTypeSchema,
  queryObjectsInputSchema,
  updateObjectInputSchema,
  updateObjectTypeInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const typeIdParamSchema = z.object({ typeId: openEntityTypeSchema });
const objectIdParamSchema = z.object({ id: objectIdSchema });
const deleteTypeQuerySchema = z.object({ expectedVersion: z.coerce.number().int().positive().optional() });

const queryBooleanSchema = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}, z.boolean());

const queryTagsSchema = z.preprocess((value) => {
  if (value === undefined) return undefined;
  const rawItems = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of rawItems) {
    if (typeof item !== "string") return value;
    for (const part of item.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) out.push(trimmed);
    }
  }
  return out.length > 0 ? out : [""];
}, z.array(z.string().trim().min(1).max(120)).max(20));

const listObjectsRouteQuerySchema = queryObjectsInputSchema
  .extend({
    includeTrashed: queryBooleanSchema.default(false),
    limit: z.coerce.number().int().min(1).max(500).default(50),
    tags: queryTagsSchema.optional(),
  })
  .strict();

/** Generic open-object REST surface. Every write is a decentralized pipeline command. */
export function registerObjectRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const { commandPipeline, objectCommands, objectTypes, objects } = services;

  router.get(
    "/object-types",
    async (c) => c.json({ objectTypes: await objectTypes.listTypes(c.get("principal")) }),
  );

  router.get("/object-types/:typeId", zValidate("param", typeIdParamSchema), async (c) => {
    const objectType = await objectTypes.getType(c.get("principal"), c.req.valid("param").typeId);
    return c.json({ objectType });
  });

  router.post(
    "/object-types",
    zValidate("json", createObjectTypeInputSchema),
    async (c) => {
      const objectType = await commandPipeline.run(
        objectCommands.createObjectType,
        c.get("principal"),
        { input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return c.json({ objectType }, 201);
    },
  );

  router.patch(
    "/object-types/:typeId",
    zValidate("param", typeIdParamSchema),
    zValidate("json", updateObjectTypeInputSchema),
    async (c) => {
      const objectType = await commandPipeline.run(
        objectCommands.updateObjectType,
        c.get("principal"),
        { typeId: c.req.valid("param").typeId, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return c.json({ objectType });
    },
  );

  router.delete(
    "/object-types/:typeId",
    zValidate("param", typeIdParamSchema),
    zValidate("query", deleteTypeQuerySchema),
    async (c) => {
      const deleted = await commandPipeline.run(
        objectCommands.deleteObjectType,
        c.get("principal"),
        {
          typeId: c.req.valid("param").typeId,
          expectedVersion: c.req.valid("query").expectedVersion,
        },
        c.get("execCtx"),
      );
      return c.json({ deleted });
    },
  );

  router.get("/objects", zValidate("query", listObjectsRouteQuerySchema), async (c) => {
    const result = await objects.listObjects(c.get("principal"), c.req.valid("query"));
    return c.json(result);
  });

  router.get("/objects/:id", zValidate("param", objectIdParamSchema), async (c) => {
    const object = await objects.getObject(c.get("principal"), c.req.valid("param").id);
    return c.json({ object });
  });

  router.post(
    "/objects",
    zValidate("json", createObjectInputSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.createObject,
        c.get("principal"),
        { input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return c.json({ object }, 201);
    },
  );

  router.patch(
    "/objects/:id",
    zValidate("param", objectIdParamSchema),
    zValidate("json", updateObjectInputSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.updateObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return c.json({ object });
    },
  );

  router.delete("/objects/:id", zValidate("param", objectIdParamSchema), async (c) => {
    const object = await commandPipeline.run(
      objectCommands.trashObject,
      c.get("principal"),
      { objectId: c.req.valid("param").id },
      c.get("execCtx"),
    );
    return c.json({ object });
  });

  router.post(
    "/objects/:id/restore",
    zValidate("param", objectIdParamSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.restoreObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return c.json({ object });
    },
  );

  router.post(
    "/objects/:id/hard-delete",
    zValidate("param", objectIdParamSchema),
    async (c) => {
      const deleted = await commandPipeline.run(
        objectCommands.hardDeleteObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return c.json({ deleted });
    },
  );
}
