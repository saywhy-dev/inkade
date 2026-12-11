import { InkadeError, todayLocalDateString, type CreateOutlineNodeInput } from "@inkade/core";
import {
  projectDocumentReceiptForMcp,
  projectOutlineNodeForMcp,
  projectTaskItemForMcp,
} from "../projections.ts";
import { resolveSpaceRefForMcp } from "../resolvers.ts";
import { stampAuditSinkDocument, type McpToolExecutionDeps, type McpToolHandlerMap } from "./types.ts";

async function handleGetDailyOutlineForMcp(
  services: McpToolExecutionDeps["services"],
  principal: Parameters<McpToolHandlerMap["get_daily_outline"]>[0],
  args: Parameters<McpToolHandlerMap["get_daily_outline"]>[1],
) {
  let daily;
  try {
    daily = await services.outline.getDailyOutline(
      principal,
      args.date ?? todayLocalDateString(),
    );
  } catch (err) {
    if (err instanceof InkadeError && err.code === "NOT_FOUND") {
      return { document: null, nodes: [], created: false };
    }
    throw err;
  }
  return {
    document: projectDocumentReceiptForMcp(daily.document),
    nodes: daily.nodes.map((n) => projectOutlineNodeForMcp(n, args.responseFormat)),
    created: daily.created,
  };
}

export function createOutlineTaskHandlers(
  deps: McpToolExecutionDeps,
): Pick<
  McpToolHandlerMap,
  | "get_daily_outline"
  | "append_outline_node"
  | "batch_mutate_outline"
  | "list_tasks"
  | "upsert_task"
> {
  const { services } = deps;

  return {
    get_daily_outline: (principal, args) => handleGetDailyOutlineForMcp(services, principal, args),

    append_outline_node: async (principal, args, ctx) => {
      const input: CreateOutlineNodeInput = {
        ...args,
        authorType: "agent",
      };
      const node = await services.outline.createNode(principal, input, ctx);
      return {
        node: projectOutlineNodeForMcp(node, "concise"),
      };
    },

    batch_mutate_outline: async (principal, args, ctx) => {
      const result = await services.outline.batchMutate(principal, args, ctx);
      return {
        documentId: result.documentId,
        createdIds: result.tempIdMap,
        nodes: result.nodes.map((n) => projectOutlineNodeForMcp(n, "concise")),
        appliedCount:
          result.created.length +
          result.updated.length +
          result.moved.length +
          result.deletedIds.length,
      };
    },

    list_tasks: async (principal, args) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const page = await services.task.listTasksPage(principal, {
        status: args.status,
        sourceEngine: args.sourceEngine,
        docId: args.docId,
        spaceId: resolvedSpaceId,
        tag: args.tag,
        priority: args.priority,
        bucket: args.bucket,
        scheduledDate: args.scheduledDate,
        dueDate: args.dueDate,
        includeAnytime: args.includeAnytime,
        limit: args.limit,
        offset: args.offset,
      });
      const nextOffset = page.hasMore ? args.offset + page.tasks.length : null;
      return {
        tasks: page.tasks.map((item) => projectTaskItemForMcp(item, args.responseFormat)),
        total: page.total,
        hasMore: page.hasMore,
        nextOffset,
      };
    },

    upsert_task: async (principal, args, ctx) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const result = await services.task.upsertTask(
        principal,
        {
          ...args,
          spaceId: resolvedSpaceId,
        },
        ctx,
      );
      if ("bindings" in result) {
        stampAuditSinkDocument(ctx, {
          id: result.document.id,
          spaceId: result.document.spaceId,
          kind: result.document.kind ?? "outline",
          tags: result.document.tags,
        });
        return {
          task: projectTaskItemForMcp(result, "concise"),
          node: projectOutlineNodeForMcp(result.node, "concise"),
        };
      }
      if (result.document) {
        stampAuditSinkDocument(ctx, result.document);
      }
      return {
        node: projectOutlineNodeForMcp(result.node, "concise"),
        ...(result.task ? { task: { ...result.task } } : {}),
        ...(result.document ? { document: projectDocumentReceiptForMcp(result.document) } : {}),
        ...(result.spawnedNextNode
          ? { spawnedNextNode: projectOutlineNodeForMcp(result.spawnedNextNode, "concise") }
          : {}),
        ...(result.deletedSpawnedNodeId !== undefined
          ? { deletedSpawnedNodeId: result.deletedSpawnedNodeId }
          : {}),
      };
    },
  };
}
