import {
  InkadeError,
  type InkadeToolOutputMap,
  type InkadeToolStrictArgsMap,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { Principal } from "../../types.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

async function handleManageObjectType(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolStrictArgsMap["manage_object_type"],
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
      return {
        action: "get",
        objectType: { ...(await services.objectTypes.getType(principal, args.typeId)) },
      };
    }
    case "create": {
      const created = await services.commandPipeline.run(
        services.objectCommands.createObjectType,
        principal,
        {
          input: {
            typeId: args.typeId,
            name: args.name,
            pluralName: args.pluralName,
            ...(args.icon !== undefined ? { icon: args.icon } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.capabilities !== undefined ? { capabilities: args.capabilities } : {}),
            ...(args.defaultLayout !== undefined ? { defaultLayout: args.defaultLayout } : {}),
            ...(args.allowAgentWrite !== undefined
              ? { allowAgentWrite: args.allowAgentWrite }
              : {}),
          },
        },
        ctx,
      );
      return { action: "create", objectType: { ...created } };
    }
    case "update": {
      const updated = await services.commandPipeline.run(
        services.objectCommands.updateObjectType,
        principal,
        {
          typeId: args.typeId,
          input: {
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.pluralName !== undefined ? { pluralName: args.pluralName } : {}),
            ...(args.icon !== undefined ? { icon: args.icon } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.capabilities !== undefined ? { capabilities: args.capabilities } : {}),
            ...(args.defaultLayout !== undefined ? { defaultLayout: args.defaultLayout } : {}),
            ...(args.allowAgentWrite !== undefined
              ? { allowAgentWrite: args.allowAgentWrite }
              : {}),
            ...(args.expectedVersion !== undefined
              ? { expectedVersion: args.expectedVersion }
              : {}),
          },
        },
        ctx,
      );
      return { action: "update", objectType: { ...updated } };
    }
    case "delete": {
      const deleted = await services.commandPipeline.run(
        services.objectCommands.deleteObjectType,
        principal,
        { typeId: args.typeId, expectedVersion: args.expectedVersion },
        ctx,
      );
      return { action: "delete", deleted };
    }
    default: {
      const _exhaustive: never = args;
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Unsupported manage_object_type action: ${String(_exhaustive)}`,
      );
    }
  }
}

async function handleManageObject(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolStrictArgsMap["manage_object"],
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
      return { action: "get", object: { ...(await services.objects.getObject(principal, args.objectId)) } };
    }
    case "create": {
      const created = await services.commandPipeline.run(
        services.objectCommands.createObject,
        principal,
        {
          input: {
            typeId: args.typeId,
            title: args.title,
            ...(args.spaceId !== undefined ? { spaceId: args.spaceId } : {}),
            ...(args.summary !== undefined ? { summary: args.summary } : {}),
            ...(args.icon !== undefined ? { icon: args.icon } : {}),
            ...(args.coverBlobId !== undefined ? { coverBlobId: args.coverBlobId } : {}),
            ...(args.trustTier !== undefined ? { trustTier: args.trustTier } : {}),
            ...(args.visibility !== undefined ? { visibility: args.visibility } : {}),
            ...(args.data !== undefined ? { data: args.data } : {}),
          },
        },
        ctx,
      );
      return { action: "create", object: { ...created } };
    }
    case "update": {
      const updated = await services.commandPipeline.run(
        services.objectCommands.updateObject,
        principal,
        {
          objectId: args.objectId,
          input: {
            ...(args.spaceId !== undefined ? { spaceId: args.spaceId } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.summary !== undefined ? { summary: args.summary } : {}),
            ...(args.icon !== undefined ? { icon: args.icon } : {}),
            ...(args.coverBlobId !== undefined ? { coverBlobId: args.coverBlobId } : {}),
            ...(args.trustTier !== undefined ? { trustTier: args.trustTier } : {}),
            ...(args.visibility !== undefined ? { visibility: args.visibility } : {}),
            ...(args.data !== undefined ? { data: args.data } : {}),
            ...(args.expectedVersion !== undefined
              ? { expectedVersion: args.expectedVersion }
              : {}),
          },
        },
        ctx,
      );
      return { action: "update", object: { ...updated } };
    }
    case "trash": {
      const object = await services.commandPipeline.run(
        services.objectCommands.trashObject,
        principal,
        { objectId: args.objectId },
        ctx,
      );
      return { action: "trash", object: { ...object } };
    }
    case "restore": {
      const object = await services.commandPipeline.run(
        services.objectCommands.restoreObject,
        principal,
        { objectId: args.objectId },
        ctx,
      );
      return { action: "restore", object: { ...object }, restored: true };
    }
    case "hard_delete": {
      const deleted = await services.commandPipeline.run(
        services.objectCommands.hardDeleteObject,
        principal,
        { objectId: args.objectId },
        ctx,
      );
      return { action: "hard_delete", deleted };
    }
    default: {
      const _exhaustive: never = args;
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Unsupported manage_object action: ${String(_exhaustive)}`,
      );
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
