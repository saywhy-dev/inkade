import type { Hono } from "hono";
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
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

/**
 * Outline writes always mutate a document's prose tree, so each command asks the pipeline for a
 * single coalesced `sync.poke`; the service keeps ownership of scope, mirrors and wakes.
 */
function createOutlineRouteCommands(services: InkadeServices) {
  const { outline, document } = services;

  return {
    append: restWriteCommand<
      Parameters<InkadeServices["outline"]["createNode"]>[1],
      { readonly node: Awaited<ReturnType<InkadeServices["outline"]["createNode"]>> }
    >({
      kind: "outline.append",
      auditAction: "append_outline_node",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId }),
      write: async (principal, input, execCtx) => ({
        node: await outline.createNode(
          principal,
          { ...input, authorType: input.authorType ?? "human" },
          execCtx,
        ),
      }),
    }),

    batch: restWriteCommand<
      Parameters<InkadeServices["outline"]["batchMutate"]>[1],
      Awaited<ReturnType<InkadeServices["outline"]["batchMutate"]>>
    >({
      kind: "outline.batch_mutate",
      auditAction: "batch_mutate_outline",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId ?? null }),
      write: (principal, input, execCtx) => outline.batchMutate(principal, input, execCtx),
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

  router.get("/documents/:id/nodes", zValidate("param", documentIdParamSchema), async (c) => {
    const nodes = await services.outline.listNodes(c.get("principal"), c.req.valid("param").id);
    return c.json({ nodes });
  });

  router.post("/outline-nodes", zValidate("json", createOutlineNodeInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.append,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.post("/outline-nodes/batch", zValidate("json", batchOutlineNodesInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.batch,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post(
    "/outline-nodes/rollover",
    zValidate("json", rolloverOutlineNodesBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.rollover,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.get(
    "/outline-nodes/search",
    zValidate("query", outlineNodeSearchQuerySchema),
    async (c) => {
      const { q, limit } = c.req.valid("query");
      const matches = await services.outline.searchWorkspaceNodes(c.get("principal"), q, limit);
      return c.json({ matches });
    },
  );

  router.post(
    "/outline-nodes/:id/mirror",
    zValidate("param", outlineNodeIdParamSchema),
    zValidate("json", createMirrorNodeInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.mirror,
        c.get("principal"),
        { nodeId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );

  router.patch(
    "/outline-nodes/:id",
    zValidate("param", outlineNodeIdParamSchema),
    zValidate("json", updateOutlineNodeInputSchema),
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
      return c.json(result);
    },
  );

  router.delete("/outline-nodes/:id", zValidate("param", outlineNodeIdParamSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.softDelete,
      c.get("principal"),
      { nodeId: c.req.valid("param").id },
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post(
    "/outline-nodes/:id/move",
    zValidate("param", outlineNodeIdParamSchema),
    zValidate("json", moveOutlineNodeInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.move,
        c.get("principal"),
        { nodeId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/outline-nodes/:id/promote",
    zValidate("param", outlineNodeIdParamSchema),
    zValidate("json", promoteOutlineNodeBodySchema),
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
      return c.json(result, 201);
    },
  );
}
