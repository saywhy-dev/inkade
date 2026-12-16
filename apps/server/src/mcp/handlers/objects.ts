import { InkadeError, type InkadeToolArgsMap, type InkadeToolOutputMap } from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { Principal } from "../../types.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

function requireArg<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) {
    throw new InkadeError("VALIDATION_ERROR", message);
  }
  return value;
}

const MCP_OBJECT_TYPE_FIELDS = [
  "typeId",
  "name",
  "pluralName",
  "icon",
  "description",
  "capabilities",
  "defaultLayout",
  "allowAgentWrite",
] as const;

/** Project MCP arguments onto the strict create/update input shapes (drops `action`). */
function objectTypeWriteInput(
  args: InkadeToolArgsMap["manage_object_type"],
  action: "create" | "update",
): Record<string, unknown> {
  const source: Record<string, unknown> = args;
  const input: Record<string, unknown> = {};
  for (const key of MCP_OBJECT_TYPE_FIELDS) {
    if (action === "update" && key === "typeId") continue;
    const value = source[key];
    if (value !== undefined) input[key] = value;
  }
  if (action === "update" && args.expectedVersion !== undefined) {
    input.expectedVersion = args.expectedVersion;
  }
  return input;
}

async function handleManageObjectType(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_object_type"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_object_type"]> {
  switch (args.action) {
    case "list": {
      const objectTypes = await services.objectTypes.listTypes(principal);
      return {
        action: "list",
        objectTypes: objectTypes.map((type) => ({ ...type })),
      };
    }
    case "get": {
      const typeId = requireArg(args.typeId, "typeId is required when action is 'get'");
      return {
        action: "get",
        objectType: { ...(await services.objectTypes.getType(principal, typeId)) },
      };
    }
    case "create": {
      const created = await services.commandPipeline.run(
        services.objectCommands.createObjectType,
        principal,
        { input: objectTypeWriteInput(args, "create") },
        ctx,
      );
      return { action: "create", objectType: { ...created } };
    }
    case "update": {
      const typeId = requireArg(args.typeId, "typeId is required when action is 'update'");
      const updated = await services.commandPipeline.run(
        services.objectCommands.updateObjectType,
        principal,
        { typeId, input: objectTypeWriteInput(args, "update") },
        ctx,
      );
      return { action: "update", objectType: { ...updated } };
    }
    case "delete": {
      const typeId = requireArg(args.typeId, "typeId is required when action is 'delete'");
      const deleted = await services.commandPipeline.run(
        services.objectCommands.deleteObjectType,
        principal,
        { typeId, expectedVersion: args.expectedVersion },
        ctx,
      );
      return { action: "delete", deleted };
    }
  }
}

const MCP_OBJECT_FIELDS = [
  "typeId",
  "spaceId",
  "title",
  "summary",
  "icon",
  "coverBlobId",
  "trustTier",
  "visibility",
  "data",
  "expectedVersion",
] as const;

function objectWriteInput(
  args: InkadeToolArgsMap["manage_object"],
  action: "create" | "update",
): Record<string, unknown> {
  const source: Record<string, unknown> = args;
  const input: Record<string, unknown> = {};
  for (const key of MCP_OBJECT_FIELDS) {
    if (action === "create" && key === "expectedVersion") continue;
    const value = source[key];
    if (value !== undefined) input[key] = value;
  }
  return input;
}

async function handleManageObject(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_object"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_object"]> {
  switch (args.action) {
    case "list": {
      const result = await services.objects.listObjects(principal, {
        ...(args.typeId !== undefined ? { typeId: args.typeId } : {}),
        ...(args.spaceId !== undefined ? { spaceId: args.spaceId } : {}),
        ...(args.trustTier !== undefined ? { trustTier: args.trustTier } : {}),
        limit: 50,
      });
      return {
        action: "list",
        objects: result.objects.map((object) => ({ ...object })),
      };
    }
    case "get": {
      const objectId = requireArg(args.objectId, "objectId is required when action is 'get'");
      return { action: "get", object: { ...(await services.objects.getObject(principal, objectId)) } };
    }
    case "create": {
      const created = await services.commandPipeline.run(
        services.objectCommands.createObject,
        principal,
        { input: objectWriteInput(args, "create") },
        ctx,
      );
      return { action: "create", object: { ...created } };
    }
    case "update": {
      const objectId = requireArg(args.objectId, "objectId is required when action is 'update'");
      const updated = await services.commandPipeline.run(
        services.objectCommands.updateObject,
        principal,
        { objectId, input: objectWriteInput(args, "update") },
        ctx,
      );
      return { action: "update", object: { ...updated } };
    }
    case "trash": {
      const objectId = requireArg(args.objectId, "objectId is required when action is 'trash'");
      const object = await services.commandPipeline.run(
        services.objectCommands.trashObject,
        principal,
        { objectId },
        ctx,
      );
      return { action: "trash", object: { ...object } };
    }
    case "restore": {
      const objectId = requireArg(args.objectId, "objectId is required when action is 'restore'");
      const object = await services.commandPipeline.run(
        services.objectCommands.restoreObject,
        principal,
        { objectId },
        ctx,
      );
      return { action: "restore", object: { ...object }, restored: true };
    }
    case "hard_delete": {
      const objectId = requireArg(args.objectId, "objectId is required when action is 'hard_delete'");
      const deleted = await services.commandPipeline.run(
        services.objectCommands.hardDeleteObject,
        principal,
        { objectId },
        ctx,
      );
      return { action: "hard_delete", deleted };
    }
  }
}

export function createObjectHandlers(
  deps: McpToolExecutionDeps,
): Pick<McpToolHandlerMap, "manage_object_type" | "manage_object"> {
  const { services } = deps;
  return {
    manage_object_type: (principal, args, ctx) =>
      handleManageObjectType(services, principal, args, ctx),
    manage_object: (principal, args, ctx) => handleManageObject(services, principal, args, ctx),
  };
}
