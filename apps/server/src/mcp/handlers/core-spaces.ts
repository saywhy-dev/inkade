import { buildSpacePathIndex } from "../../lib/space-tree-utils.ts";
import { projectSpaceForMcp } from "../projections.ts";
import { projectWhoAmIScopeForMcp } from "../projections-docs.ts";
import { executeEnsureSpacePath, resolveSpaceRefForMcp } from "../resolvers.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

export function createCoreSpaceHandlers(
  deps: McpToolExecutionDeps,
): Pick<
  McpToolHandlerMap,
  "whoami_scope" | "list_spaces" | "ensure_space_path" | "update_space"
> {
  const { services, activeToolsets } = deps;

  return {
    whoami_scope: async (principal) => {
      const info = await services.token.whoamiScope(principal);
      return projectWhoAmIScopeForMcp(info, activeToolsets);
    },

    list_spaces: async (principal, args) => {
      const spaces = await services.space.listSpaces(principal, {
        includeArchived: args.includeArchived,
      });
      const pathById = buildSpacePathIndex(spaces);
      return {
        spaces: spaces.map((space) => projectSpaceForMcp(space, pathById, args.responseFormat)),
      };
    },

    ensure_space_path: async (principal, args, ctx) => {
      const result = await executeEnsureSpacePath(services, principal, args, ctx);
      const pathById = buildSpacePathIndex(result.allVisibleSpaces);
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = result.leafSpace.id;
        ctx.auditSink.resource = `space:${result.leafSpace.id}`;
        ctx.auditSink.summary =
          result.createdCount > 0
            ? `Ensured space path "${args.path.join("/")}" (created ${result.createdCount})`
            : `Resolved existing space path "${args.path.join("/")}"`;
      }
      return {
        leafSpace: projectSpaceForMcp(result.leafSpace, pathById, "detailed"),
        spaces: result.spaces.map((space) => projectSpaceForMcp(space, pathById, "concise")),
        createdCount: result.createdCount,
      };
    },

    update_space: async (principal, args, ctx) => {
      const targetSpaceId = await resolveSpaceRefForMcp(services, principal, args.spaceId);
      const resolvedParentId =
        args.parentId === undefined
          ? undefined
          : args.parentId === null
            ? null
            : await resolveSpaceRefForMcp(services, principal, args.parentId);

      const updated = await services.space.updateSpace(
        principal,
        targetSpaceId,
        {
          ...(resolvedParentId !== undefined ? { parentId: resolvedParentId } : {}),
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.slug !== undefined ? { slug: args.slug } : {}),
          ...(args.icon !== undefined ? { icon: args.icon } : {}),
          ...(args.color !== undefined ? { color: args.color } : {}),
          ...(args.defaultKind !== undefined ? { defaultKind: args.defaultKind } : {}),
          ...(args.guidanceDocId !== undefined ? { guidanceDocId: args.guidanceDocId } : {}),
          ...(args.sortOrder !== undefined ? { sortOrder: args.sortOrder } : {}),
        },
        ctx,
      );
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = updated.id;
        ctx.auditSink.resource = `space:${updated.id}`;
        ctx.auditSink.summary = `Updated space "${updated.name}"`;
      }
      const visibleSpaces = await services.space.listSpaces(principal, { includeArchived: true });
      const pathById = buildSpacePathIndex(visibleSpaces);
      return {
        space: projectSpaceForMcp(updated, pathById, "detailed"),
      };
    },
  };
}
