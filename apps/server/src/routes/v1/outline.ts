import type { Hono } from "hono";
import {
  asDocumentId,
  INKADE_ERROR_CODES,
  isInkadeError,
  isPlainRecord,
  type OutlineNode,
} from "@inkade/core";
import {
  BATCH_OUTLINE_NODES_ENDPOINT,
  CREATE_OUTLINE_NODE_ENDPOINT,
  DELETE_OUTLINE_NODE_ENDPOINT,
  LIST_DOCUMENT_NODES_ENDPOINT,
  MIRROR_OUTLINE_NODE_ENDPOINT,
  MOVE_OUTLINE_NODE_ENDPOINT,
  PROMOTE_OUTLINE_NODE_ENDPOINT,
  ROLLOVER_OUTLINE_NODES_ENDPOINT,
  SEARCH_OUTLINE_NODES_ENDPOINT,
  UPDATE_OUTLINE_NODE_ENDPOINT,
} from "@inkade/core/contracts";
import {
  batchOutlineNodesInputSchema,
  createMirrorNodeInputSchema,
  createOutlineNodeInputSchema,
  documentIdParamSchema,
  moveOutlineNodeInputSchema,
  outlineNodeIdParamSchema,
  outlineNodeSearchQuerySchema,
  promoteOutlineNodeBodySchema,
  rolloverOutlineNodesBodySchema,
  updateOutlineNodeInputSchema,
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
import { restWriteCommand } from "./write-command.ts";

interface OutlineCreateRestInput {
  readonly input: Parameters<InkadeServices["outline"]["createNode"]>[1];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

interface OutlineCreateOutcome {
  readonly node: Awaited<ReturnType<InkadeServices["outline"]["createNode"]>>;
  readonly replayed: boolean;
}

interface OutlineBatchRestInput {
  readonly input: Parameters<InkadeServices["outline"]["batchMutate"]>[1];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

type OutlineBatchResult = Awaited<ReturnType<InkadeServices["outline"]["batchMutate"]>>;

interface OutlineBatchOutcome {
  readonly result: OutlineBatchResult;
  readonly replayed: boolean;
}

function isStoredOutlineNode(value: unknown): value is OutlineNode {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.documentId === "string" &&
    value.documentId.length > 0 &&
    typeof value.orderKey === "string" &&
    typeof value.contentMarkdown === "string" &&
    (value.deletedAt === null || typeof value.deletedAt === "string")
  );
}

function isStoredBatchResult(value: unknown): value is OutlineBatchResult {
  if (!isPlainRecord(value)) return false;
  if (typeof value.documentId !== "string" || value.documentId.length === 0) return false;
  if (!isPlainRecord(value.tempIdMap)) return false;
  if (
    !Object.values(value.tempIdMap).every(
      (mappedId) => typeof mappedId === "string" && mappedId.length > 0,
    )
  ) {
    return false;
  }
  if (
    !Array.isArray(value.created) ||
    !value.created.every(isStoredOutlineNode) ||
    !Array.isArray(value.updated) ||
    !value.updated.every(isStoredOutlineNode) ||
    !Array.isArray(value.moved) ||
    !value.moved.every(isStoredOutlineNode) ||
    !Array.isArray(value.nodes) ||
    !value.nodes.every(isStoredOutlineNode) ||
    !Array.isArray(value.deletedIds) ||
    !value.deletedIds.every((id) => typeof id === "string" && id.length > 0)
  ) {
    return false;
  }
  return true;
}

/** Only resource-level misses/denials map to the idempotency CONFLICT path; infra errors propagate. */
async function loadOutlineReplayNodes(
  outline: InkadeServices["outline"],
  principal: Parameters<InkadeServices["outline"]["listNodes"]>[0],
  documentId: string,
): Promise<readonly OutlineNode[] | null> {
  try {
    return await outline.listNodes(principal, asDocumentId(documentId));
  } catch (err) {
    if (
      isInkadeError(err) &&
      (err.code === INKADE_ERROR_CODES.byKey.NotFound ||
        err.code === INKADE_ERROR_CODES.byKey.Forbidden ||
        err.code === INKADE_ERROR_CODES.byKey.Conflict)
    ) {
      return null;
    }
    throw err;
  }
}

/**
 * Outline writes always mutate a document's prose tree, so each command asks the pipeline for a
 * single coalesced `sync.poke`; the service keeps ownership of scope, mirrors and wakes.
 */
function createOutlineRouteCommands(services: InkadeServices) {
  const { outline, document } = services;

  return {
    append: defineCommand<OutlineCreateRestInput, undefined, OutlineCreateOutcome>({
      kind: "outline.append",
      auditAction: "append_outline_node",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input.input.documentId }),
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "create_outline_node",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: OutlineCreateOutcome) => outcome.node.id,
          serializeResponse: (outcome: OutlineCreateOutcome) => ({
            resourceId: outcome.node.id,
          }),
          replay: async (record: { readonly resourceId: string | null }) => {
            const resourceId = record.resourceId;
            if (resourceId === null) return null;
            const nodes = await loadOutlineReplayNodes(
              outline,
              principal,
              input.input.documentId,
            );
            const existing =
              nodes?.find((node) => node.id === resourceId && node.deletedAt === null) ?? null;
            return existing === null ? null : { node: existing, replayed: true };
          },
        };
      },
      commit: async ({ principal, input, execCtx }) => ({
        node: await outline.createNode(
          principal,
          { ...input.input, authorType: input.input.authorType ?? "human" },
          execCtx,
        ),
        replayed: false,
      }),
    }),

    batch: defineCommand<OutlineBatchRestInput, undefined, OutlineBatchOutcome>({
      kind: "outline.batch_mutate",
      auditAction: "batch_mutate_outline",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ documentId: input.input.documentId ?? null }),
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "batch_outline_nodes",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: OutlineBatchOutcome) => outcome.result.documentId,
          serializeResponse: (outcome: OutlineBatchOutcome) => ({
            result: outcome.result,
          }),
          replay: async (record: {
            readonly resourceId: string | null;
            readonly response: unknown;
          }) => {
            const stored =
              record.response && typeof record.response === "object"
                ? (record.response as { readonly result?: unknown }).result
                : undefined;
            if (!isStoredBatchResult(stored)) return null;
            const visibleNodes = await loadOutlineReplayNodes(
              outline,
              principal,
              stored.documentId,
            );
            if (visibleNodes === null) return null;
            const liveNodeIds = new Set<string>(
              visibleNodes.filter((node) => node.deletedAt === null).map((node) => node.id),
            );
            const batchDeletedIds = new Set<string>(stored.deletedIds);
            for (const deletedId of batchDeletedIds) {
              if (liveNodeIds.has(deletedId)) return null;
            }
            const requiredLiveIds = new Set<string>();
            for (const node of stored.created) requiredLiveIds.add(node.id);
            for (const node of stored.updated) requiredLiveIds.add(node.id);
            for (const node of stored.moved) requiredLiveIds.add(node.id);
            for (const mappedId of Object.values(stored.tempIdMap)) {
              requiredLiveIds.add(mappedId);
            }
            for (const nodeId of requiredLiveIds) {
              if (!batchDeletedIds.has(nodeId) && !liveNodeIds.has(nodeId)) {
                return null;
              }
            }
            return { result: stored, replayed: true };
          },
        };
      },
      commit: async ({ principal, input, execCtx }) => ({
        result: await outline.batchMutate(principal, input.input, execCtx),
        replayed: false,
      }),
    }),

    rollover: restWriteCommand<
      {
        readonly fromDocumentId: Parameters<
          InkadeServices["outline"]["rolloverUncheckedNodes"]
        >[1];
        readonly toDocumentId: Parameters<InkadeServices["outline"]["rolloverUncheckedNodes"]>[2];
      },
      {
        readonly nodes: Awaited<
          ReturnType<InkadeServices["outline"]["rolloverUncheckedNodes"]>
        >;
      }
    >({
      kind: "outline.rollover",
      auditAction: "rollover_outline_nodes",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.toDocumentId }),
      write: async (principal, input, execCtx) => ({
        nodes: await outline.rolloverUncheckedNodes(
          principal,
          input.fromDocumentId,
          input.toDocumentId,
          execCtx,
        ),
      }),
    }),

    mirror: restWriteCommand<
      {
        readonly nodeId: Parameters<InkadeServices["outline"]["createMirrorNode"]>[1];
        readonly input: Parameters<InkadeServices["outline"]["createMirrorNode"]>[2];
      },
      Awaited<ReturnType<InkadeServices["outline"]["createMirrorNode"]>>
    >({
      kind: "outline.mirror",
      auditAction: "mirror_outline_node",
      mutatesSync: true,
      write: (principal, input, execCtx) =>
        outline.createMirrorNode(principal, input.nodeId, input.input, execCtx),
    }),

    update: restWriteCommand<
      {
        readonly nodeId: Parameters<InkadeServices["outline"]["updateNodeWithResult"]>[1];
        readonly documentId?: Parameters<
          InkadeServices["outline"]["updateNodeWithResult"]
        >[3];
      } & Parameters<InkadeServices["outline"]["updateNodeWithResult"]>[2],
      {
        readonly node: Awaited<
          ReturnType<InkadeServices["outline"]["updateNodeWithResult"]>
        >["node"];
      }
    >({
      kind: "outline.update",
      auditAction: "update_outline_node",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId ?? null }),
      write: async (principal, input, execCtx) => {
        const { nodeId, documentId, ...patch } = input;
        const result = await outline.updateNodeWithResult(
          principal,
          nodeId,
          patch,
          documentId,
          execCtx,
        );
        return { node: result.node };
      },
    }),

    softDelete: restWriteCommand<
      {
        readonly nodeId: Parameters<InkadeServices["outline"]["softDeleteNode"]>[1];
        readonly documentId?: Parameters<InkadeServices["outline"]["softDeleteNode"]>[2];
      },
      { readonly deleted: Awaited<ReturnType<InkadeServices["outline"]["softDeleteNode"]>> }
    >({
      kind: "outline.delete",
      auditAction: "delete_outline_node",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId ?? null }),
      write: async (principal, input, execCtx) => ({
        deleted: await outline.softDeleteNode(
          principal,
          input.nodeId,
          input.documentId,
          execCtx,
        ),
      }),
    }),

    move: restWriteCommand<
      {
        readonly nodeId: Parameters<InkadeServices["outline"]["moveNode"]>[1];
        readonly documentId?: Parameters<InkadeServices["outline"]["moveNode"]>[3];
        readonly input: Parameters<InkadeServices["outline"]["moveNode"]>[2];
      },
      { readonly node: Awaited<ReturnType<InkadeServices["outline"]["moveNode"]>> }
    >({
      kind: "outline.move",
      auditAction: "move_outline_node",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId ?? null }),
      write: async (principal, input, execCtx) => ({
        node: await outline.moveNode(
          principal,
          input.nodeId,
          input.input,
          input.documentId,
          execCtx,
        ),
      }),
    }),

    promote: restWriteCommand<
      {
        readonly nodeId: Parameters<
          InkadeServices["document"]["promoteOutlineSubtreeToArticle"]
        >[1];
      } & Parameters<InkadeServices["document"]["promoteOutlineSubtreeToArticle"]>[2],
      Awaited<ReturnType<InkadeServices["document"]["promoteOutlineSubtreeToArticle"]>>
    >({
      kind: "outline.promote",
      auditAction: "promote_outline_node",
      mutatesSync: true,
      write: (principal, input, execCtx) => {
        const { nodeId, ...promotion } = input;
        return document.promoteOutlineSubtreeToArticle(principal, nodeId, promotion, execCtx);
      },
    }),
  };
}

export function registerOutlineRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createOutlineRouteCommands(services);
  const { commandPipeline } = services;

  router.get(
    v1Subpath(LIST_DOCUMENT_NODES_ENDPOINT),
    validateContractParam(LIST_DOCUMENT_NODES_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const nodes = await services.outline.listNodes(c.get("principal"), c.req.valid("param").id);
      return contractJson(c, LIST_DOCUMENT_NODES_ENDPOINT, { nodes });
    },
  );

  router.post(
    v1Subpath(CREATE_OUTLINE_NODE_ENDPOINT),
    validateContractJson(CREATE_OUTLINE_NODE_ENDPOINT, createOutlineNodeInputSchema),
    async (c) => {
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      const outcome = await commandPipeline.run(
        commands.append,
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
        CREATE_OUTLINE_NODE_ENDPOINT,
        { node: outcome.node },
        outcome.replayed ? 200 : 201,
      );
    },
  );

  router.post(
    v1Subpath(BATCH_OUTLINE_NODES_ENDPOINT),
    validateContractJson(BATCH_OUTLINE_NODES_ENDPOINT, batchOutlineNodesInputSchema),
    async (c) => {
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      const outcome = await commandPipeline.run(
        commands.batch,
        c.get("principal"),
        {
          input,
          ...(idempotencyKey !== null
            ? { idempotencyKey, requestHash: computeRequestHash(input) }
            : {}),
        },
        c.get("execCtx"),
      );
      return contractJson(c, BATCH_OUTLINE_NODES_ENDPOINT, outcome.result);
    },
  );

  router.post(
    v1Subpath(ROLLOVER_OUTLINE_NODES_ENDPOINT),
    validateContractJson(ROLLOVER_OUTLINE_NODES_ENDPOINT, rolloverOutlineNodesBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.rollover,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, ROLLOVER_OUTLINE_NODES_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(SEARCH_OUTLINE_NODES_ENDPOINT),
    validateContractQuery(SEARCH_OUTLINE_NODES_ENDPOINT, outlineNodeSearchQuerySchema),
    async (c) => {
      const { q, limit, cursor } = c.req.valid("query");
      const page = await services.outline.searchWorkspaceNodesPage(c.get("principal"), q, {
        limit,
        cursor,
      });
      return contractJson(c, SEARCH_OUTLINE_NODES_ENDPOINT, page);
    },
  );

  router.post(
    v1Subpath(MIRROR_OUTLINE_NODE_ENDPOINT),
    validateContractParam(MIRROR_OUTLINE_NODE_ENDPOINT, outlineNodeIdParamSchema),
    validateContractJson(MIRROR_OUTLINE_NODE_ENDPOINT, createMirrorNodeInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.mirror,
        c.get("principal"),
        { nodeId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, MIRROR_OUTLINE_NODE_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(UPDATE_OUTLINE_NODE_ENDPOINT),
    validateContractParam(UPDATE_OUTLINE_NODE_ENDPOINT, outlineNodeIdParamSchema),
    validateContractJson(UPDATE_OUTLINE_NODE_ENDPOINT, updateOutlineNodeInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.update,
        c.get("principal"),
        {
          nodeId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, UPDATE_OUTLINE_NODE_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_OUTLINE_NODE_ENDPOINT),
    validateContractParam(DELETE_OUTLINE_NODE_ENDPOINT, outlineNodeIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.softDelete,
        c.get("principal"),
        { nodeId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_OUTLINE_NODE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(MOVE_OUTLINE_NODE_ENDPOINT),
    validateContractParam(MOVE_OUTLINE_NODE_ENDPOINT, outlineNodeIdParamSchema),
    validateContractJson(MOVE_OUTLINE_NODE_ENDPOINT, moveOutlineNodeInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.move,
        c.get("principal"),
        { nodeId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, MOVE_OUTLINE_NODE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(PROMOTE_OUTLINE_NODE_ENDPOINT),
    validateContractParam(PROMOTE_OUTLINE_NODE_ENDPOINT, outlineNodeIdParamSchema),
    validateContractJson(PROMOTE_OUTLINE_NODE_ENDPOINT, promoteOutlineNodeBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.promote,
        c.get("principal"),
        {
          nodeId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PROMOTE_OUTLINE_NODE_ENDPOINT, result, 201);
    },
  );
}
