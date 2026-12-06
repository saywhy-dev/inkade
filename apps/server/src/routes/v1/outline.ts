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
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export function registerOutlineRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/documents/:id/nodes", zValidate("param", documentIdParamSchema), async (c) => {
    const nodes = await services.outline.listNodes(c.get("principal"), c.req.valid("param").id);
    return c.json({ nodes });
  });

  router.post("/outline-nodes", zValidate("json", createOutlineNodeInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "append_outline_node",
      principal: c.get("principal"),
      input: c.req.valid("json"),
      ctx: c.get("execCtx"),
    });
    return c.json(result, 201);
  });

  router.post("/outline-nodes/batch", zValidate("json", batchOutlineNodesInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "batch_mutate_outline",
      principal: c.get("principal"),
      input: c.req.valid("json"),
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post(
    "/outline-nodes/rollover",
    zValidate("json", rolloverOutlineNodesBodySchema),
    async (c) => {
      const { fromDocumentId, toDocumentId } = c.req.valid("json");
      const nodes = await services.outline.rolloverUncheckedNodes(
        c.get("principal"),
        fromDocumentId,
        toDocumentId,
      );
      return c.json({ nodes });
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
      const result = await services.outline.createMirrorNode(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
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
      const result = await dispatcher.dispatch({
        op: "update_outline_node",
        principal: c.get("principal"),
        input: {
          nodeId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.delete("/outline-nodes/:id", zValidate("param", outlineNodeIdParamSchema), async (c) => {
    const deleted = await services.outline.softDeleteNode(
      c.get("principal"),
      c.req.valid("param").id,
      undefined,
      c.get("execCtx"),
    );
    return c.json({ deleted });
  });

  router.post(
    "/outline-nodes/:id/move",
    zValidate("param", outlineNodeIdParamSchema),
    zValidate("json", moveOutlineNodeInputSchema),
    async (c) => {
      const node = await services.outline.moveNode(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
        undefined,
        c.get("execCtx"),
      );
      return c.json({ node });
    },
  );

  router.post(
    "/outline-nodes/:id/promote",
    zValidate("param", outlineNodeIdParamSchema),
    zValidate("json", promoteOutlineNodeBodySchema),
    async (c) => {
      const result = await services.document.promoteOutlineSubtreeToArticle(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );
}
