import type { Hono } from "hono";
import {
  createObjectEndpoint,
  createObjectTypeEndpoint,
  deleteObjectTypeEndpoint,
  getObjectEndpoint,
  getObjectTypeEndpoint,
  hardDeleteObjectEndpoint,
  listObjectTypesEndpoint,
  listObjectsEndpoint,
  restoreObjectEndpoint,
  trashObjectEndpoint,
  updateObjectEndpoint,
  updateObjectTypeEndpoint,
} from "@inkade/core/contracts";
import {
  createObjectInputSchema,
  createObjectTypeInputSchema,
  deleteTypeQuerySchema,
  listObjectsRouteQuerySchema,
  objectIdParamSchema,
  typeIdParamSchema,
  updateObjectInputSchema,
  updateObjectTypeInputSchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";

/** Generic open-object REST surface. Every write is a decentralized pipeline command. */
export function registerObjectRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const { commandPipeline, objectCommands, objectTypes, objects } = services;

  router.get(v1Subpath(listObjectTypesEndpoint), async (c) =>
    contractJson(c, listObjectTypesEndpoint, {
      objectTypes: await objectTypes.listTypes(c.get("principal")),
    }),
  );

  router.get(
    v1Subpath(getObjectTypeEndpoint),
    validateContractParam(typeIdParamSchema),
    async (c) => {
      const objectType = await objectTypes.getType(c.get("principal"), c.req.valid("param").typeId);
      return contractJson(c, getObjectTypeEndpoint, { objectType });
    },
  );

  router.post(
    v1Subpath(createObjectTypeEndpoint),
    validateContractJson(createObjectTypeInputSchema),
    async (c) => {
      const objectType = await commandPipeline.run(
        objectCommands.createObjectType,
        c.get("principal"),
        { input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, createObjectTypeEndpoint, { objectType }, 201);
    },
  );

  router.patch(
    v1Subpath(updateObjectTypeEndpoint),
    validateContractParam(typeIdParamSchema),
    validateContractJson(updateObjectTypeInputSchema),
    async (c) => {
      const objectType = await commandPipeline.run(
        objectCommands.updateObjectType,
        c.get("principal"),
        { typeId: c.req.valid("param").typeId, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, updateObjectTypeEndpoint, { objectType });
    },
  );

  router.delete(
    v1Subpath(deleteObjectTypeEndpoint),
    validateContractParam(typeIdParamSchema),
    validateContractQuery(deleteTypeQuerySchema),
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
      return contractJson(c, deleteObjectTypeEndpoint, { deleted });
    },
  );

  router.get(
    v1Subpath(listObjectsEndpoint),
    validateContractQuery(listObjectsRouteQuerySchema),
    async (c) => {
      const result = await objects.listObjects(c.get("principal"), c.req.valid("query"));
      return contractJson(c, listObjectsEndpoint, result);
    },
  );

  router.get(
    v1Subpath(getObjectEndpoint),
    validateContractParam(objectIdParamSchema),
    async (c) => {
      const object = await objects.getObject(c.get("principal"), c.req.valid("param").id);
      return contractJson(c, getObjectEndpoint, { object });
    },
  );

  router.post(
    v1Subpath(createObjectEndpoint),
    validateContractJson(createObjectInputSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.createObject,
        c.get("principal"),
        { input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, createObjectEndpoint, { object }, 201);
    },
  );

  router.patch(
    v1Subpath(updateObjectEndpoint),
    validateContractParam(objectIdParamSchema),
    validateContractJson(updateObjectInputSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.updateObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, updateObjectEndpoint, { object });
    },
  );

  router.delete(
    v1Subpath(trashObjectEndpoint),
    validateContractParam(objectIdParamSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.trashObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, trashObjectEndpoint, { object });
    },
  );

  router.post(
    v1Subpath(restoreObjectEndpoint),
    validateContractParam(objectIdParamSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.restoreObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, restoreObjectEndpoint, { object });
    },
  );

  router.post(
    v1Subpath(hardDeleteObjectEndpoint),
    validateContractParam(objectIdParamSchema),
    async (c) => {
      const deleted = await commandPipeline.run(
        objectCommands.hardDeleteObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, hardDeleteObjectEndpoint, { deleted });
    },
  );
}
