import type { Hono } from "hono";
import {
  createEntityCommentInputSchema,
  dispatchEntityCommentInputSchema,
  entityCommentIdParamSchema,
  listEntityCommentsQuerySchema,
  updateEntityCommentInputSchema,
} from "@inkade/core";
import {
  ENTITY_COMMENT_DISPATCH_ENDPOINT,
  ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT,
  ENTITY_COMMENT_THREADS_LIST_ENDPOINT,
  ENTITY_COMMENTS_CREATE_ENDPOINT,
  ENTITY_COMMENTS_DELETE_ENDPOINT,
  ENTITY_COMMENTS_GET_ENDPOINT,
  ENTITY_COMMENTS_LIST_ENDPOINT,
  ENTITY_COMMENTS_UPDATE_ENDPOINT,
} from "@inkade/core/contracts";
import {
  listCommentThreadsRouteQuerySchema,
  replyEntityCommentBodySchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
  v1Subpath,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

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

  router.get(
    v1Subpath(ENTITY_COMMENTS_LIST_ENDPOINT),
    validateContractQuery(ENTITY_COMMENTS_LIST_ENDPOINT, listEntityCommentsQuerySchema),
    async (c) => {
    const result = await services.entityComment.listComments(
      c.get("principal"),
      c.req.valid("query"),
    );
    return contractJson(c, ENTITY_COMMENTS_LIST_ENDPOINT, result);
  });

  router.get(
    v1Subpath(ENTITY_COMMENT_THREADS_LIST_ENDPOINT),
    validateContractQuery(ENTITY_COMMENT_THREADS_LIST_ENDPOINT, listCommentThreadsRouteQuerySchema),
    async (c) => {
      const { targetType, targetId, status } = c.req.valid("query");
      const threads = await services.entityComment.listCommentThreads(
        c.get("principal"),
        targetType,
        targetId,
        status,
      );
      return contractJson(c, ENTITY_COMMENT_THREADS_LIST_ENDPOINT, { threads });
    },
  );

  router.get(
    v1Subpath(ENTITY_COMMENTS_GET_ENDPOINT),
    validateContractParam(ENTITY_COMMENTS_GET_ENDPOINT, entityCommentIdParamSchema),
    async (c) => {
    const commentId = c.req.valid("param").id;
    try {
      const comment = await services.entityComment.getComment(c.get("principal"), commentId);
      return contractJson(c, ENTITY_COMMENTS_GET_ENDPOINT, { comment });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
    }
  });

  router.post(
    v1Subpath(ENTITY_COMMENTS_CREATE_ENDPOINT),
    validateContractJson(ENTITY_COMMENTS_CREATE_ENDPOINT, createEntityCommentInputSchema),
    async (c) => {
    const result = await commandPipeline.run(
      commands.create,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return contractJson(c, ENTITY_COMMENTS_CREATE_ENDPOINT, result, 201);
  });

  router.patch(
    v1Subpath(ENTITY_COMMENTS_UPDATE_ENDPOINT),
    validateContractParam(ENTITY_COMMENTS_UPDATE_ENDPOINT, entityCommentIdParamSchema),
    validateContractJson(ENTITY_COMMENTS_UPDATE_ENDPOINT, updateEntityCommentInputSchema),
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
        return contractJson(c, ENTITY_COMMENTS_UPDATE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
      }
    },
  );

  router.delete(
    v1Subpath(ENTITY_COMMENTS_DELETE_ENDPOINT),
    validateContractParam(ENTITY_COMMENTS_DELETE_ENDPOINT, entityCommentIdParamSchema),
    async (c) => {
    const commentId = c.req.valid("param").id;
    try {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { commentId },
        c.get("execCtx"),
      );
      return contractJson(c, ENTITY_COMMENTS_DELETE_ENDPOINT, result);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
    }
  });

  router.post(
    v1Subpath(ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT),
    validateContractParam(ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT, entityCommentIdParamSchema),
    validateContractJson(ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT, replyEntityCommentBodySchema),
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
        return contractJson(c, ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT, result, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(ENTITY_COMMENT_DISPATCH_ENDPOINT),
    validateContractParam(ENTITY_COMMENT_DISPATCH_ENDPOINT, entityCommentIdParamSchema),
    validateContractJson(ENTITY_COMMENT_DISPATCH_ENDPOINT, dispatchEntityCommentInputSchema),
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
        return contractJson(c, ENTITY_COMMENT_DISPATCH_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Entity comment "${commentId}" not found`);
      }
    },
  );
}
