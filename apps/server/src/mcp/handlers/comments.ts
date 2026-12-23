import {
  assertNever,
  COMMENT_STATUS_FILTERS,
  COMMENT_STATUSES,
  InkadeError,
  type EntityCommentRecord,
  type InkadeToolOutputMap,
  type InkadeToolStrictArgsMap,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { Principal } from "../../types.ts";
import {
  projectEntityCommentForMcp,
  projectEntityCommentThreadForMcp,
} from "../projections-entities.ts";
import { resolveSpaceRefForMcp } from "../resolvers.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

function stampCommentAudit(ctx: ExecutionContext, comment: Pick<EntityCommentRecord, "id" | "spaceId">): void {
  if (!ctx.auditSink) return;
  ctx.auditSink.spaceId = comment.spaceId;
  ctx.auditSink.resource = `entity_comment:${comment.id}`;
}

async function handleManageCommentList(
  services: InkadeServices,
  principal: Principal,
  args: Extract<InkadeToolStrictArgsMap["manage_comment"], { readonly action: "list" }>,
): Promise<InkadeToolOutputMap["manage_comment"]> {
  const resolvedSpaceId = args.spaceId
    ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
    : undefined;
  const page = await services.entityComment.listComments(principal, {
    ...(args.targetType !== undefined ? { targetType: args.targetType } : {}),
    ...(args.targetId !== undefined ? { targetId: args.targetId } : {}),
    ...(resolvedSpaceId !== undefined ? { spaceId: resolvedSpaceId } : {}),
    ...(args.anchorKind !== undefined ? { anchorKind: args.anchorKind } : {}),
    ...(args.color !== undefined ? { color: args.color } : {}),
    ...(args.status !== undefined ? { status: args.status } : {}),
    ...(args.limit !== undefined ? { limit: args.limit } : {}),
  });
  const threads =
    args.targetType && args.targetId
      ? await services.entityComment.listCommentThreads(
          principal,
          args.targetType,
          args.targetId,
          args.status ?? COMMENT_STATUS_FILTERS.byKey.All,
        )
      : undefined;
  return {
    action: "list",
    comments: page.comments.map((c) => projectEntityCommentForMcp(c, "concise")),
    ...(threads
      ? { threads: threads.map((t) => projectEntityCommentThreadForMcp(t, "concise")) }
      : {}),
    total: page.total,
    hasMore: page.hasMore,
  };
}

async function handleManageComment(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolStrictArgsMap["manage_comment"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_comment"]> {
  switch (args.action) {
    case "list":
      return handleManageCommentList(services, principal, args);
    case "create": {
      const comment = await services.entityComment.createComment(
        principal,
        {
          targetType: args.targetType,
          targetId: args.targetId,
          ...(args.parentId !== undefined ? { parentId: args.parentId } : {}),
          anchorKind: args.anchorKind ?? "entity",
          ...(args.color !== undefined ? { color: args.color } : {}),
          ...(args.anchor !== undefined ? { anchor: args.anchor } : {}),
          bodyMarkdown: args.bodyMarkdown ?? "",
          ...(args.mentionBindingId !== undefined
            ? { bindingId: args.mentionBindingId, mentionBindingId: args.mentionBindingId }
            : {}),
          ...(args.bridgeSessionId !== undefined ? { bridgeSessionId: args.bridgeSessionId } : {}),
        },
        ctx,
      );
      stampCommentAudit(ctx, comment);
      return { action: "create", comment: projectEntityCommentForMcp(comment, "detailed") };
    }
    case "reply": {
      const targetCommentId = args.commentId ?? args.parentId;
      if (!targetCommentId) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "commentId or parentId is required when action is 'reply'",
        );
      }
      const comment = await services.entityComment.replyComment(
        principal,
        targetCommentId,
        {
          bodyMarkdown: args.bodyMarkdown,
          ...(args.mentionBindingId !== undefined
            ? { bindingId: args.mentionBindingId, mentionBindingId: args.mentionBindingId }
            : {}),
          ...(args.bridgeSessionId !== undefined ? { bridgeSessionId: args.bridgeSessionId } : {}),
        },
        ctx,
      );
      stampCommentAudit(ctx, comment);
      return { action: "reply", comment: projectEntityCommentForMcp(comment, "detailed") };
    }
    case "update": {
      const comment = await services.entityComment.updateComment(
        principal,
        args.commentId,
        {
          ...(args.color !== undefined ? { color: args.color } : {}),
          ...(args.anchor !== undefined ? { anchor: args.anchor } : {}),
          ...(args.bodyMarkdown !== undefined ? { bodyMarkdown: args.bodyMarkdown } : {}),
          ...(args.status === COMMENT_STATUS_FILTERS.byKey.Open || args.status === COMMENT_STATUS_FILTERS.byKey.Resolved ? { status: args.status } : {}),
          ...(args.mentionBindingId !== undefined ? { bindingId: args.mentionBindingId } : {}),
        },
        ctx,
      );
      stampCommentAudit(ctx, comment);
      return { action: "update", comment: projectEntityCommentForMcp(comment, "detailed") };
    }
    case "resolve": {
      const comment = await services.entityComment.resolveComment(principal, args.commentId, ctx);
      stampCommentAudit(ctx, comment);
      return { action: "resolve", comment: projectEntityCommentForMcp(comment, "detailed") };
    }
    case "delete": {
      const res = await services.entityComment.deleteComment(principal, args.commentId, ctx);
      return { action: "delete", deleted: res.deleted };
    }
    default:
      return assertNever(args, "manage_comment");
  }
}

export function createCommentHandlers(
  deps: McpToolExecutionDeps,
): Pick<McpToolHandlerMap, "manage_comment" | "reply_comment_thread"> {
  const { services } = deps;

  return {
    manage_comment: (principal, args, ctx) => handleManageComment(services, principal, args, ctx),

    reply_comment_thread: async (principal, args, ctx) => {
      const reply = await services.entityComment.replyComment(
        principal,
        args.commentId,
        { bodyMarkdown: args.bodyMarkdown },
        ctx,
      );
      const rootComment = args.resolve
        ? await services.entityComment.resolveComment(principal, args.commentId, ctx)
        : await services.entityComment.getComment(principal, args.commentId);
      stampCommentAudit(ctx, rootComment);
      return {
        comment: projectEntityCommentForMcp(reply, "detailed"),
        rootComment: projectEntityCommentForMcp(rootComment, "detailed"),
        resolved: rootComment.status === COMMENT_STATUSES.byKey.Resolved,
      };
    },
  };
}
