import type { Hono } from "hono";
import {
  asEntityCommentId,
  createEntityCommentHttpInputSchema,
  dispatchEntityCommentInputSchema,
  entityCommentIdParamSchema,
  listEntityCommentsQuerySchema,
  updateEntityCommentInputSchema,
  type EntityCommentRecord,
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
import { defineCommand } from "../../application/command-contract.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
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
import { replayOrNull, restWriteCommand } from "./write-command.ts";

interface EntityCommentCreateRestInput {
  readonly input: Parameters<InkadeServices["entityComment"]["createComment"]>[1];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

interface EntityCommentCreateOutcome {
  readonly comment: Awaited<ReturnType<InkadeServices["entityComment"]["createComment"]>>;
  readonly replayed: boolean;
}

interface EntityCommentReplyRestInput {
  readonly commentId: Parameters<InkadeServices["entityComment"]["replyComment"]>[1];
  readonly input: Parameters<InkadeServices["entityComment"]["replyComment"]>[2];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

interface EntityCommentReplyOutcome {
  readonly comment: Awaited<ReturnType<InkadeServices["entityComment"]["replyComment"]>>;
  readonly replayed: boolean;
}

function buildCommentReplay(
  entityComment: InkadeServices["entityComment"],
  principal: Parameters<InkadeServices["entityComment"]["getComment"]>[0],
  record: { readonly resourceId: string | null },
  replayedOutcome: (comment: EntityCommentRecord) => EntityCommentCreateOutcome | EntityCommentReplyOutcome,
): Promise<EntityCommentCreateOutcome | EntityCommentReplyOutcome | null> {
  const resourceId = record.resourceId;
  if (resourceId === null) return Promise.resolve(null);
  return replayOrNull(async () => {
    const existing = await entityComment.getComment(principal, asEntityCommentId(resourceId));
    return replayedOutcome(existing);
  });
}

/** Entity comments are sync-tracked across every target entity type. */
function createEntityCommentRouteCommands(services: InkadeServices) {
  const { entityComment } = services;

  return {
    create: defineCommand<EntityCommentCreateRestInput, undefined, EntityCommentCreateOutcome>({
      kind: "comment.create",
      auditAction: "create_comment",
      mutatesSync: true,
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "create_comment",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: EntityCommentCreateOutcome) => outcome.comment.id,
          serializeResponse: (outcome: EntityCommentCreateOutcome) => ({
            resourceId: outcome.comment.id,
            version: outcome.comment.version,
          }),
          replay: (record) =>
            buildCommentReplay(entityComment, principal, record, (comment) => ({
              comment,
              replayed: true,
            })),
        };
      },
      commit: async ({ principal, input, execCtx }) => ({
        comment: await entityComment.createComment(principal, input.input, execCtx),
        replayed: false,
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

    reply: defineCommand<EntityCommentReplyRestInput, undefined, EntityCommentReplyOutcome>({
      kind: "comment.reply",
      auditAction: "reply_comment",
      mutatesSync: true,
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "reply_comment",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: EntityCommentReplyOutcome) => outcome.comment.id,
          serializeResponse: (outcome: EntityCommentReplyOutcome) => ({
            resourceId: outcome.comment.id,
            version: outcome.comment.version,
          }),
          replay: (record) =>
            buildCommentReplay(entityComment, principal, record, (comment) => ({
              comment,
              replayed: true,
            })),
        };
      },
      commit: async ({ principal, input, execCtx }) => ({
        comment: await entityComment.replyComment(
          principal,
          input.commentId,
          input.input,
          execCtx,
        ),
        replayed: false,
      }),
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
    validateContractJson(ENTITY_COMMENTS_CREATE_ENDPOINT, createEntityCommentHttpInputSchema),
    async (c) => {
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      const outcome = await commandPipeline.run(
        commands.create,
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
        ENTITY_COMMENTS_CREATE_ENDPOINT,
        { comment: outcome.comment },
        outcome.replayed ? 200 : 201,
      );
    },
  );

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
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      try {
        const outcome = await commandPipeline.run(
          commands.reply,
          c.get("principal"),
          {
            commentId,
            input,
            ...(idempotencyKey !== null
              ? { idempotencyKey, requestHash: computeRequestHash({ commentId, input }) }
              : {}),
          },
          c.get("execCtx"),
        );
        return contractJson(
          c,
          ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT,
          { comment: outcome.comment },
          outcome.replayed ? 200 : 201,
        );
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
