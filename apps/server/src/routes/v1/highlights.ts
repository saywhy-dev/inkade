import type { Hono } from "hono";
import {
  asDocumentId,
  asHighlightId,
  batchSendHighlightsInputSchema,
  createDocumentHighlightInputSchema,
  createHighlightCommentInputSchema,
  listWorkspaceHighlightsQuerySchema,
  sendHighlightToAgentInputSchema,
  updateDocumentHighlightInputSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { listCommentThreadsQuerySchema } from "./schemas.ts";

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

  router.get("/documents/:id/highlights", async (c) => {
    const result = await dispatcher.dispatch({
      op: "list_highlights",
      principal: c.get("principal"),
      input: { documentId: asDocumentId(c.req.param("id")) },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post(
    "/documents/:id/highlights",
    zValidate("json", createDocumentHighlightInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "create_highlight",
        principal: c.get("principal"),
        input: {
          documentId: asDocumentId(c.req.param("id")),
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result, 201);
    },
  );

  router.patch(
    "/highlights/:id",
    zValidate("json", updateDocumentHighlightInputSchema),
    async (c) => {
      const highlight = await services.highlight.updateHighlight(
        c.get("principal"),
        asHighlightId(c.req.param("id")),
        c.req.valid("json"),
      );
      return c.json({ highlight });
    },
  );

  router.delete("/highlights/:id", async (c) => {
    const id = asHighlightId(c.req.param("id"));
    await services.highlight.deleteHighlight(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.get(
    "/documents/:id/comment-threads",
    zValidate("query", listCommentThreadsQuerySchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "list_comment_threads",
        principal: c.get("principal"),
        input: {
          documentId: asDocumentId(c.req.param("id")),
          status: c.req.valid("query").status,
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.get("/highlights/:id/comments", async (c) => {
    const thread = await services.highlight.listComments(
      c.get("principal"),
      asHighlightId(c.req.param("id")),
    );
    return c.json(thread);
  });

  router.post(
    "/highlights/:id/comments",
    zValidate("json", createHighlightCommentInputSchema),
    async (c) => {
      const result = await services.highlight.addComment(
        c.get("principal"),
        asHighlightId(c.req.param("id")),
        c.req.valid("json"),
      );
      return c.json(result, 201);
    },
  );

  router.post(
    "/documents/:id/highlights/batch-send",
    zValidate("json", batchSendHighlightsInputSchema),
    async (c) => {
      const result = await services.highlight.batchSendHighlights(
        c.get("principal"),
        asDocumentId(c.req.param("id")),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/highlights/:id/send-to-agent",
    zValidate("json", sendHighlightToAgentInputSchema),
    async (c) => {
      const result = await services.highlight.sendHighlightToAgent(
        c.get("principal"),
        asHighlightId(c.req.param("id")),
        c.req.valid("json"),
      );
      return c.json(result);
    },
  );

  router.post("/highlights/:id/resolve", async (c) => {
    const highlight = await services.highlight.resolveHighlight(
      c.get("principal"),
      asHighlightId(c.req.param("id")),
    );
    return c.json({ highlight });
  });

  router.post("/highlights/:id/reopen", async (c) => {
    const highlight = await services.highlight.reopenHighlight(
      c.get("principal"),
      asHighlightId(c.req.param("id")),
    );
    return c.json({ highlight });
  });
}
