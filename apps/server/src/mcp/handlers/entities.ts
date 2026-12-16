import {
  InkadeError,
  type DocumentSummary,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type InkadeToolArgsMap,
  type InkadeToolOutputMap,
  type McpResponseFormat,
  type ProjectRecord,
  type TaskRecord,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { buildSpacePathIndex } from "../../lib/space-tree-utils.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { Principal } from "../../types.ts";
import { projectDocumentSummaryForMcp, projectSpaceForMcp } from "../projections.ts";
import {
  projectEntityCommentForMcp,
  projectEntityLinkForMcp,
  projectEntityPropertySchemaForMcp,
  projectProjectForMcp,
  projectTaskForMcp,
  projectWorkflowStateForMcp,
} from "../projections-entities.ts";
import { resolveSpaceRefForMcp } from "../resolvers.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

function requireArg<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) {
    throw new InkadeError("VALIDATION_ERROR", message);
  }
  return value;
}

function isQueriedDocumentSummary(
  item: Readonly<Record<string, unknown>>,
): item is Readonly<Record<string, unknown>> & DocumentSummary {
  return item.entityType === "document" && typeof item.id === "string" && typeof item.spaceId === "string" && typeof item.title === "string";
}

function isQueriedTaskRecord(
  item: Readonly<Record<string, unknown>>,
): item is Readonly<Record<string, unknown>> & TaskRecord {
  return item.entityType === "task" && typeof item.id === "string" && typeof item.spaceId === "string" && typeof item.title === "string";
}

function isQueriedProjectRecord(
  item: Readonly<Record<string, unknown>>,
): item is Readonly<Record<string, unknown>> & ProjectRecord {
  return item.entityType === "project" && typeof item.id === "string" && typeof item.spaceId === "string" && typeof item.name === "string";
}

function isQueriedEntityCommentRecord(
  item: Readonly<Record<string, unknown>>,
): item is Readonly<Record<string, unknown>> & EntityCommentRecord {
  return item.entityType === "entity_comment" && typeof item.id === "string" && typeof item.spaceId === "string" && typeof item.targetId === "string";
}

function isQueriedEntityLinkRecord(
  item: Readonly<Record<string, unknown>>,
): item is Readonly<Record<string, unknown>> & EntityLinkRecord {
  return item.entityType === "entity_link" && typeof item.id === "string" && typeof item.srcSpaceId === "string" && typeof item.srcId === "string";
}

function projectQueriedItemForMcp(
  item: Readonly<Record<string, unknown>>,
  format: McpResponseFormat,
): Record<string, unknown> {
  if (isQueriedDocumentSummary(item)) {
    return { entityType: "document", ...projectDocumentSummaryForMcp(item, format) };
  }
  if (isQueriedTaskRecord(item)) {
    return { entityType: "task", ...projectTaskForMcp(item, format) };
  }
  if (isQueriedProjectRecord(item)) {
    return { entityType: "project", ...projectProjectForMcp(item, format) };
  }
  if (isQueriedEntityCommentRecord(item)) {
    return { entityType: "entity_comment", ...projectEntityCommentForMcp(item, format) };
  }
  if (isQueriedEntityLinkRecord(item)) {
    return { entityType: "entity_link", ...projectEntityLinkForMcp(item, format) };
  }
  const { workspaceId: _omitWorkspace, ...safe } = item;
  return safe;
}

async function handleManageEntityLink(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_entity_link"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_entity_link"]> {
  switch (args.action) {
    case "list": {
      const links = await services.entityLink.listLinks(principal, {
        ...(args.srcType !== undefined ? { srcType: args.srcType } : {}),
        ...(args.srcId !== undefined ? { srcId: args.srcId } : {}),
        ...(args.dstType !== undefined ? { dstType: args.dstType } : {}),
        ...(args.dstId !== undefined && args.dstId !== null ? { dstId: args.dstId } : {}),
        ...(args.relationKind !== undefined ? { relationKind: args.relationKind } : {}),
        ...(args.includeUnresolved !== undefined ? { includeUnresolved: args.includeUnresolved } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      });
      return { action: "list", links: links.map((link) => projectEntityLinkForMcp(link, "concise")) };
    }
    case "create": {
      const link = await services.entityLink.createLink(
        principal,
        {
          srcType: requireArg(args.srcType, "srcType is required when action is 'create'"),
          srcId: requireArg(args.srcId, "srcId is required when action is 'create'"),
          dstType: requireArg(args.dstType, "dstType is required when action is 'create'"),
          ...(args.dstId !== undefined ? { dstId: args.dstId } : {}),
          ...(args.dstUnresolvedKey !== undefined ? { dstUnresolvedKey: args.dstUnresolvedKey } : {}),
          ...(args.relationKind !== undefined ? { relationKind: args.relationKind } : {}),
          ...(args.anchor !== undefined ? { anchor: args.anchor } : {}),
        },
        ctx,
      );
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = link.srcSpaceId;
        ctx.auditSink.resource = `entity_link:${link.id}`;
      }
      return { action: "create", link: projectEntityLinkForMcp(link, "detailed") };
    }
    case "update": {
      const linkId = requireArg(args.linkId, "linkId is required when action is 'update'");
      const link = await services.entityLink.updateLink(
        principal,
        linkId,
        {
          ...(args.dstId !== undefined ? { dstId: args.dstId } : {}),
          ...(args.dstUnresolvedKey !== undefined ? { dstUnresolvedKey: args.dstUnresolvedKey } : {}),
          ...(args.relationKind !== undefined ? { relationKind: args.relationKind } : {}),
          ...(args.anchor !== undefined ? { anchor: args.anchor } : {}),
          ...(args.reanchorStatus !== undefined ? { reanchorStatus: args.reanchorStatus } : {}),
          ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion } : {}),
        },
        ctx,
      );
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = link.srcSpaceId;
        ctx.auditSink.resource = `entity_link:${link.id}`;
      }
      return { action: "update", link: projectEntityLinkForMcp(link, "detailed") };
    }
    case "delete": {
      const linkId = requireArg(args.linkId, "linkId is required when action is 'delete'");
      const res = await services.entityLink.deleteLink(principal, linkId, ctx);
      return { action: "delete", deleted: res.deleted };
    }
  }
}

export function createEntityHandlers(
  deps: McpToolExecutionDeps,
): Pick<McpToolHandlerMap, "discover_schema" | "query_entities" | "manage_entity_link"> {
  const { services } = deps;

  return {
    discover_schema: async (principal, args) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const schema = await services.viewQuery.discoverSchema(principal, {
        ...(resolvedSpaceId !== undefined ? { spaceId: resolvedSpaceId } : {}),
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.entityType !== undefined ? { entityType: args.entityType } : {}),
        includeGuidanceMeta: args.includeGuidanceMeta,
        includeWorkflowStates: args.includeWorkflowStates,
        includePropertySchemas: args.includePropertySchemas,
      });
      const pathById = buildSpacePathIndex(schema.spaces);
      return {
        spaces: schema.spaces.map((s) => projectSpaceForMcp(s, pathById, "concise")),
        entityTypes: schema.entityTypes.map((descriptor) => ({ ...descriptor })),
        ...(schema.workflowStates !== undefined
          ? { workflowStates: schema.workflowStates.map(projectWorkflowStateForMcp) }
          : {}),
        ...(schema.propertySchemas !== undefined
          ? { propertySchemas: schema.propertySchemas.map(projectEntityPropertySchemaForMcp) }
          : {}),
        ...(schema.guidanceDocs !== undefined
          ? { guidanceDocs: schema.guidanceDocs.map((meta) => ({ ...meta })) }
          : {}),
      };
    },

    query_entities: async (principal, args) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const result = await services.viewQuery.queryEntities(principal, {
        ...(args.entityTypes !== undefined ? { entityTypes: args.entityTypes } : {}),
        ...(resolvedSpaceId !== undefined ? { spaceId: resolvedSpaceId } : {}),
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.statusId !== undefined ? { statusId: args.statusId } : {}),
        ...(args.tags !== undefined ? { tags: args.tags } : {}),
        ...(args.q !== undefined ? { q: args.q } : {}),
        ...(args.propertyFilters !== undefined ? { propertyFilters: args.propertyFilters } : {}),
        ...(args.sortBy !== undefined ? { sortBy: args.sortBy } : {}),
        ...(args.sortDir !== undefined ? { sortDir: args.sortDir } : {}),
        ...(args.cursor !== undefined ? { cursor: args.cursor } : {}),
        limit: args.limit,
      });
      return {
        items: result.items.map((item) => projectQueriedItemForMcp(item, args.responseFormat)),
        hasMore: result.hasMore,
        nextCursor: result.nextCursor,
        ...(result.trustTier !== undefined ? { trustTier: result.trustTier } : {}),
        ...(result.untrustedDataNotice !== undefined
          ? { untrustedDataNotice: result.untrustedDataNotice }
          : {}),
      };
    },

    manage_entity_link: (principal, args, ctx) => handleManageEntityLink(services, principal, args, ctx),
  };
}
