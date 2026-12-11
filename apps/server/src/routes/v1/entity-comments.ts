import type { Hono } from "hono";
import { z } from "zod";
import {
  commentAuthorTypeSchema,
  createEntityCommentInputSchema,
  dispatchEntityCommentInputSchema,
  entityCommentIdParamSchema,
  entityTypeSchema,
  listEntityCommentsQuerySchema,
  threadBindingIdSchema,
  updateEntityCommentInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const listCommentThreadsRouteQuerySchema = z.object({
  targetType: entityTypeSchema,
  targetId: z.string().trim().min(1).max(160),
  status: z.enum(["open", "resolved", "all"]).default("all"),
});

const replyEntityCommentBodySchema = z.object({
  bodyMarkdown: z.string().trim().min(1).max(20_000),
  authorType: commentAuthorTypeSchema.optional(),
  authorName: z.string().trim().min(1).max(120).optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  mentionBindingId: threadBindingIdSchema.nullable().optional(),
});

export function registerEntityCommentRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/comments", zValidate("query", listEntityCommentsQuerySchema), async (c) => {
    const result = await services.entityComment.listComments(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json(result);
  });

  router.get(
    "/comments/threads",
    zValidate("query", listCommentThreadsRouteQuerySchema),
    async (c) => {
      const { targetType, targetId, status } = c.req.valid("query");
      const threads = await services.entityComment.listCommentThreads(
        c.get("principal"),
        targetType,
        targetId,
        status,
      );
      return c.json({ threads });
    },
  );

  router.get("/comments/:id", zValidate("param", entityCommentIdParamSchema), async (c) => {
    const commentId = c.req.valid("param").id;
    try {
      const comment = await services.entityComment.getComment(c.get("principal"), commentId);
      return c.json({ comment });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
    }
  });

  router.post("/comments", zValidate("json", createEntityCommentInputSchema), async (c) => {
    const comment = await services.entityComment.createComment(
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json({ comment }, 201);
  });

  router.patch(
    "/comments/:id",
    zValidate("param", entityCommentIdParamSchema),
    zValidate("json", updateEntityCommentInputSchema),
    async (c) => {
      const commentId = c.req.valid("param").id;
      try {
        const comment = await services.entityComment.updateComment(
          c.get("principal"),
          commentId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ comment });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
      }
    },
  );

  router.delete("/comments/:id", zValidate("param", entityCommentIdParamSchema), async (c) => {
    const commentId = c.req.valid("param").id;
    try {
      const result = await services.entityComment.deleteComment(
        c.get("principal"),
        commentId,
        c.get("execCtx"),
      );
      return c.json(result);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
    }
  });

  router.post(
    "/comments/:id/replies",
    zValidate("param", entityCommentIdParamSchema),
    zValidate("json", replyEntityCommentBodySchema),
    async (c) => {
      const commentId = c.req.valid("param").id;
      try {
        const comment = await services.entityComment.replyComment(
          c.get("principal"),
          commentId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ comment }, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
      }
    },
  );

  router.post(
    "/comments/:id/dispatch",
    zValidate("param", entityCommentIdParamSchema),
    zValidate("json", dispatchEntityCommentInputSchema),
    async (c) => {
      const commentId = c.req.valid("param").id;
      try {
        const result = await services.entityComment.dispatchCommentToAgent(
          c.get("principal"),
          commentId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
      }
    },
  );
}
