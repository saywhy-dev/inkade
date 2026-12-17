import type { Hono } from "hono";
import { z } from "zod";
import {
  bridgeSessionIdSchema,
  commentAuthorTypeSchema,
  createEntityCommentInputSchema,
  dispatchEntityCommentInputSchema,
  entityCommentIdParamSchema,
  listEntityCommentsQuerySchema,
  openEntityTypeSchema,
  threadBindingIdSchema,
  updateEntityCommentInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

const listCommentThreadsRouteQuerySchema = z.object({
  targetType: openEntityTypeSchema,
  targetId: z.string().trim().min(1).max(160),
  status: z.enum(["open", "resolved", "all"]).default("all"),
});

const replyEntityCommentBodySchema = z.object({
  bodyMarkdown: z.string().trim().min(1).max(20_000),
  authorType: commentAuthorTypeSchema.optional(),
  authorName: z.string().trim().min(1).max(120).optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  mentionBindingId: threadBindingIdSchema.nullable().optional(),
  bridgeSessionId: bridgeSessionIdSchema.nullable().optional(),
});

/** Entity comments are sync-tracked across every target entity type. */
function createEntityCommentRouteCommands(services: InkadeServices) {
  const { entityComment } = services;

  return {
    create: restWriteCommand<
      Parameters<InkadeServices["entityComment"]["createComment"]>[1],
      { readonly comment: Awaited<ReturnType<InkadeServices["entityComment"]["createComment"]>> }
    >({
      kind: "comment.create",
      auditAction: "create_comment",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        comment: await entityComment.createComment(principal, input, execCtx),
      }),
    }),

    update: restWriteCommand<
      { readonly commentId: Parameters<InkadeServices["entityComment"]["updateComment"]>[1] } & Parameters<
        InkadeServices["entityComment"]["updateComment"]
      >[2],
      { readonly comment: Awaited<ReturnType<InkadeServices["entityComment"]["updateComment"]>> }
    >({
      kind: "comment.update",
      auditAction: "update_comment",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { commentId, ...patch } = input;
        return { comment: await entityComment.updateComment(principal, commentId, patch, execCtx) };
      },
    }),

    remove: restWriteCommand<
      { readonly commentId: Parameters<InkadeServices["entityComment"]["deleteComment"]>[1] },
      Awaited<ReturnType<InkadeServices["entityComment"]["deleteComment"]>>
    >({
      kind: "comment.delete",
      auditAction: "delete_comment",
      mutatesSync: true,
      write: (principal, input, execCtx) =>
        entityComment.deleteComment(principal, input.commentId, execCtx),
    }),

    reply: restWriteCommand<
      { readonly commentId: Parameters<InkadeServices["entityComment"]["replyComment"]>[1] } & Parameters<
        InkadeServices["entityComment"]["replyComment"]
      >[2],
      { readonly comment: Awaited<ReturnType<InkadeServices["entityComment"]["replyComment"]>> }
    >({
      kind: "comment.reply",
      auditAction: "reply_comment",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { commentId, ...reply } = input;
        return { comment: await entityComment.replyComment(principal, commentId, reply, execCtx) };
      },
    }),

    dispatch: restWriteCommand<
      { readonly commentId: Parameters<InkadeServices["entityComment"]["dispatchCommentToAgent"]>[1] } & Parameters<
        InkadeServices["entityComment"]["dispatchCommentToAgent"]
      >[2],
      Awaited<ReturnType<InkadeServices["entityComment"]["dispatchCommentToAgent"]>>
    >({
      kind: "comment.dispatch",
      auditAction: "dispatch_comment",
      mutatesSync: true,
      write: (principal, input, execCtx) => {
        const { commentId, ...dispatchInput } = input;
        return entityComment.dispatchCommentToAgent(principal, commentId, dispatchInput, execCtx);
      },
    }),
  };
}

export function registerEntityCommentRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createEntityCommentRouteCommands(services);
  const { commandPipeline } = services;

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
    const result = await commandPipeline.run(
      commands.create,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.patch(
    "/comments/:id",
    zValidate("param", entityCommentIdParamSchema),
    zValidate("json", updateEntityCommentInputSchema),
    async (c) => {
      const commentId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.update,
          c.get("principal"),
          {
            commentId,
            ...c.req.valid("json"),
          },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
      }
    },
  );

  router.delete("/comments/:id", zValidate("param", entityCommentIdParamSchema), async (c) => {
    const commentId = c.req.valid("param").id;
    try {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { commentId },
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
        const result = await commandPipeline.run(
          commands.reply,
          c.get("principal"),
          {
            commentId,
            ...c.req.valid("json"),
          },
          c.get("execCtx"),
        );
        return c.json(result, 201);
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
        const result = await commandPipeline.run(
          commands.dispatch,
          c.get("principal"),
          {
            commentId,
            ...c.req.valid("json"),
          },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
      }
    },
  );
}
