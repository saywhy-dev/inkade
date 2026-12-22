import type { Hono } from "hono";
import { asObjectId, type ObjectRecord } from "@inkade/core";
import {
  CREATE_OBJECT_ENDPOINT,
  CREATE_OBJECT_TYPE_ENDPOINT,
  DELETE_OBJECT_TYPE_ENDPOINT,
  GET_OBJECT_ENDPOINT,
  GET_OBJECT_TYPE_ENDPOINT,
  HARD_DELETE_OBJECT_ENDPOINT,
  LIST_OBJECT_TYPES_ENDPOINT,
  LIST_OBJECTS_ENDPOINT,
  RESTORE_OBJECT_ENDPOINT,
  TRASH_OBJECT_ENDPOINT,
  UPDATE_OBJECT_ENDPOINT,
  UPDATE_OBJECT_TYPE_ENDPOINT,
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
import { defineCommand } from "../../application/command-contract.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { replayOrNull } from "./write-command.ts";

interface ObjectCreateRestInput {
  readonly input: unknown;
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

interface ObjectCreateOutcome {
  readonly object: ObjectRecord;
  readonly replayed: boolean;
}

/** Generic open-object REST surface. Every write is a decentralized pipeline command. */
export function registerObjectRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const { commandPipeline, objectCommands, objectTypes, objects } = services;
  const createObjectIdempotent = defineCommand<
    ObjectCreateRestInput,
    Awaited<ReturnType<InkadeServices["objects"]["prepareCreateObject"]>>,
    ObjectCreateOutcome
  >({
    kind: "object.create",
    mutatesSync: true,
    auditAction: "create_object",
    auditTarget: () => ({}),
    prepare: ({ principal, input }) => objects.prepareCreateObject(principal, input.input),
    idempotency: ({ principal, input }) => {
      if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
      return {
        key: input.idempotencyKey,
        scope: "create_object",
        ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
        resourceId: (outcome: ObjectCreateOutcome) => outcome.object.id,
        serializeResponse: (outcome: ObjectCreateOutcome) => ({
          resourceId: outcome.object.id,
          version: outcome.object.version,
        }),
        replay: async (record: { readonly resourceId: string | null }) => {
          const resourceId = record.resourceId;
          if (resourceId === null) return null;
          const existing = await replayOrNull(() =>
            objects.getObject(principal, asObjectId(resourceId)),
          );
          return existing === null || existing.trashedAt !== null
            ? null
            : { object: existing, replayed: true };
        },
      };
    },
    commit: async ({ principal, prepared, execCtx }) => ({
      object: await objects.commitCreateObject(principal, prepared, execCtx),
      replayed: false,
    }),
  });

  router.get(v1Subpath(LIST_OBJECT_TYPES_ENDPOINT), async (c) =>
    contractJson(c, LIST_OBJECT_TYPES_ENDPOINT, {
      objectTypes: await objectTypes.listTypes(c.get("principal")),
    }),
  );

  router.get(
    v1Subpath(GET_OBJECT_TYPE_ENDPOINT),
    validateContractParam(GET_OBJECT_TYPE_ENDPOINT, typeIdParamSchema),
    async (c) => {
      const objectType = await objectTypes.getType(c.get("principal"), c.req.valid("param").typeId);
      return contractJson(c, GET_OBJECT_TYPE_ENDPOINT, { objectType });
    },
  );

  router.post(
    v1Subpath(CREATE_OBJECT_TYPE_ENDPOINT),
    validateContractJson(CREATE_OBJECT_TYPE_ENDPOINT, createObjectTypeInputSchema),
    async (c) => {
      const objectType = await commandPipeline.run(
        objectCommands.createObjectType,
        c.get("principal"),
        { input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, CREATE_OBJECT_TYPE_ENDPOINT, { objectType }, 201);
    },
  );

  router.patch(
    v1Subpath(UPDATE_OBJECT_TYPE_ENDPOINT),
    validateContractParam(UPDATE_OBJECT_TYPE_ENDPOINT, typeIdParamSchema),
    validateContractJson(UPDATE_OBJECT_TYPE_ENDPOINT, updateObjectTypeInputSchema),
    async (c) => {
      const objectType = await commandPipeline.run(
        objectCommands.updateObjectType,
        c.get("principal"),
        { typeId: c.req.valid("param").typeId, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, UPDATE_OBJECT_TYPE_ENDPOINT, { objectType });
    },
  );

  router.delete(
    v1Subpath(DELETE_OBJECT_TYPE_ENDPOINT),
    validateContractParam(DELETE_OBJECT_TYPE_ENDPOINT, typeIdParamSchema),
    validateContractQuery(DELETE_OBJECT_TYPE_ENDPOINT, deleteTypeQuerySchema),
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
      return contractJson(c, DELETE_OBJECT_TYPE_ENDPOINT, { deleted });
    },
  );

  router.get(
    v1Subpath(LIST_OBJECTS_ENDPOINT),
    validateContractQuery(LIST_OBJECTS_ENDPOINT, listObjectsRouteQuerySchema),
    async (c) => {
      const result = await objects.listObjects(c.get("principal"), c.req.valid("query"));
      return contractJson(c, LIST_OBJECTS_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_OBJECT_ENDPOINT),
    validateContractParam(GET_OBJECT_ENDPOINT, objectIdParamSchema),
    async (c) => {
      const object = await objects.getObject(c.get("principal"), c.req.valid("param").id);
      return contractJson(c, GET_OBJECT_ENDPOINT, { object });
    },
  );

  router.post(
    v1Subpath(CREATE_OBJECT_ENDPOINT),
    validateContractJson(CREATE_OBJECT_ENDPOINT, createObjectInputSchema),
    async (c) => {
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      const outcome = await commandPipeline.run(
        createObjectIdempotent,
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
        CREATE_OBJECT_ENDPOINT,
        { object: outcome.object },
        outcome.replayed ? 200 : 201,
      );
    },
  );

  router.patch(
    v1Subpath(UPDATE_OBJECT_ENDPOINT),
    validateContractParam(UPDATE_OBJECT_ENDPOINT, objectIdParamSchema),
    validateContractJson(UPDATE_OBJECT_ENDPOINT, updateObjectInputSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.updateObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, UPDATE_OBJECT_ENDPOINT, { object });
    },
  );

  router.delete(
    v1Subpath(TRASH_OBJECT_ENDPOINT),
    validateContractParam(TRASH_OBJECT_ENDPOINT, objectIdParamSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.trashObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, TRASH_OBJECT_ENDPOINT, { object });
    },
  );

  router.post(
    v1Subpath(RESTORE_OBJECT_ENDPOINT),
    validateContractParam(RESTORE_OBJECT_ENDPOINT, objectIdParamSchema),
    async (c) => {
      const object = await commandPipeline.run(
        objectCommands.restoreObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, RESTORE_OBJECT_ENDPOINT, { object });
    },
  );

  router.post(
    v1Subpath(HARD_DELETE_OBJECT_ENDPOINT),
    validateContractParam(HARD_DELETE_OBJECT_ENDPOINT, objectIdParamSchema),
    async (c) => {
      const deleted = await commandPipeline.run(
        objectCommands.hardDeleteObject,
        c.get("principal"),
        { objectId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, HARD_DELETE_OBJECT_ENDPOINT, { deleted });
    },
  );
}
