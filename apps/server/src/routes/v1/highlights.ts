import type { Hono } from "hono";
import {
  batchSendHighlightsInputSchema,
  createDocumentHighlightInputSchema,
  createHighlightCommentInputSchema,
  documentIdParamSchema,
  highlightIdParamSchema,
  listCommentThreadsQuerySchema,
  listWorkspaceHighlightsQuerySchema,
  sendHighlightToAgentInputSchema,
  updateDocumentHighlightInputSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export function registerHighlightRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get(
    "/highlights",
    zValidate("query", listWorkspaceHighlightsQuerySchema),
    async (c) => {
      const result = await services.highlight.listWorkspaceHighlights(
        c.get("principal"),
        c.req.valid("query"),
      );
      return c.json(result);
    },
  );

  router.get(
    "/documents/:id/highlights",
    zValidate("param", documentIdParamSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "list_highlights",
        principal: c.get("principal"),
        input: { documentId: c.req.valid("param").id },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.post(
    "/documents/:id/highlights",
    zValidate("param", documentIdParamSchema),
    zValidate("json", createDocumentHighlightInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "create_highlight",
        principal: c.get("principal"),
        input: {
          documentId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result, 201);
    },
  );

  router.patch(
    "/highlights/:id",
    zValidate("param", highlightIdParamSchema),
    zValidate("json", updateDocumentHighlightInputSchema),
    async (c) => {
      const highlight = await services.highlight.updateHighlight(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ highlight });
    },
  );

  router.delete("/highlights/:id", zValidate("param", highlightIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await services.highlight.deleteHighlight(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.get(
    "/documents/:id/comment-threads",
    zValidate("param", documentIdParamSchema),
    zValidate("query", listCommentThreadsQuerySchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "list_comment_threads",
        principal: c.get("principal"),
        input: {
          documentId: c.req.valid("param").id,
          status: c.req.valid("query").status,
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.get("/highlights/:id/comments", zValidate("param", highlightIdParamSchema), async (c) => {
    const highlightId = c.req.valid("param").id;
    try {
      const thread = await services.highlight.listComments(c.get("principal"), highlightId);
      return c.json(thread);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Highlight "${highlightId}" not found`);
    }
  });

  router.post(
    "/highlights/:id/comments",
    zValidate("param", highlightIdParamSchema),
    zValidate("json", createHighlightCommentInputSchema),
    async (c) => {
      const result = await services.highlight.addComment(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json(result, 201);
    },
  );

  router.post(
    "/documents/:id/highlights/batch-send",
    zValidate("param", documentIdParamSchema),
    zValidate("json", batchSendHighlightsInputSchema),
    async (c) => {
      const result = await services.highlight.batchSendHighlights(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/highlights/:id/send-to-agent",
    zValidate("param", highlightIdParamSchema),
    zValidate("json", sendHighlightToAgentInputSchema),
    async (c) => {
      const result = await services.highlight.sendHighlightToAgent(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json(result);
    },
  );

  router.post("/highlights/:id/resolve", zValidate("param", highlightIdParamSchema), async (c) => {
    const highlight = await services.highlight.resolveHighlight(
      c.get("principal"),
      c.req.valid("param").id,
    );
    return c.json({ highlight });
  });

  router.post("/highlights/:id/reopen", zValidate("param", highlightIdParamSchema), async (c) => {
    const highlight = await services.highlight.reopenHighlight(
      c.get("principal"),
      c.req.valid("param").id,
    );
    return c.json({ highlight });
  });
}
