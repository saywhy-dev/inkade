import {
  INKADE_ERROR_CODES,
  InkadeError,
  todayLocalDateString,
  type CreateOutlineNodeInput,
} from "@inkade/core";
import { projectDocumentReceiptForMcp, projectOutlineNodeForMcp } from "../projections.ts";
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
    if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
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
  "get_daily_outline" | "append_outline_node" | "batch_mutate_outline"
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
      const doc = await deps.kernel.proseTree.getDocumentById(
        principal.workspaceId,
        node.documentId,
      );
      if (doc) {
        stampAuditSinkDocument(ctx, doc);
      } else if (ctx.auditSink) {
        ctx.auditSink.documentId = node.documentId;
      }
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
  };
}
