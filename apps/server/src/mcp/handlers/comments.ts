import { InkadeError, type EntityCommentRecord, type InkadeToolArgsMap, type InkadeToolOutputMap } from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { Principal } from "../../types.ts";
import {
  projectEntityCommentForMcp,
  projectEntityCommentThreadForMcp,
} from "../projections-entities.ts";
import { resolveSpaceRefForMcp } from "../resolvers.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

function requireArg<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) {
    throw new InkadeError("VALIDATION_ERROR", message);
  }
  return value;
}

function stampCommentAudit(ctx: ExecutionContext, comment: Pick<EntityCommentRecord, "id" | "spaceId">): void {
  if (!ctx.auditSink) return;
  ctx.auditSink.spaceId = comment.spaceId;
  ctx.auditSink.resource = `entity_comment:${comment.id}`;
}

async function handleManageCommentList(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_comment"],
): Promise<InkadeToolOutputMap["manage_comment"]> {
  const resolvedSpaceId = args.spaceId ? await resolveSpaceRefForMcp(services, principal, args.spaceId) : undefined;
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
      ? await services.entityComment.listCommentThreads(principal, args.targetType, args.targetId, args.status ?? "all")
      : undefined;
  return {
    action: "list",
    comments: page.comments.map((c) => projectEntityCommentForMcp(c, "concise")),
    ...(threads ? { threads: threads.map((t) => projectEntityCommentThreadForMcp(t, "concise")) } : {}),
    total: page.total,
    hasMore: page.hasMore,
  };
}

async function handleManageCommentWrite(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_comment"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_comment"]> {
  if (args.action === "create") {
    const comment = await services.entityComment.createComment(
      principal,
      {
        targetType: requireArg(args.targetType, "targetType is required when action is 'create'"),
        targetId: requireArg(args.targetId, "targetId is required when action is 'create'"),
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
  const targetCommentId = requireArg(args.commentId ?? args.parentId, "commentId or parentId is required when action is 'reply'");
  const comment = await services.entityComment.replyComment(
    principal,
    targetCommentId,
    {
      bodyMarkdown: requireArg(args.bodyMarkdown, "bodyMarkdown is required when action is 'reply'"),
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

async function handleManageComment(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_comment"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_comment"]> {
  if (args.action === "list") return handleManageCommentList(services, principal, args);
  if (args.action === "create" || args.action === "reply") {
    return handleManageCommentWrite(services, principal, args, ctx);
  }
  const commentId = requireArg(args.commentId, `commentId is required when action is '${args.action}'`);
  if (args.action === "update") {
    const comment = await services.entityComment.updateComment(
      principal,
      commentId,
      {
        ...(args.color !== undefined ? { color: args.color } : {}),
        ...(args.anchor !== undefined ? { anchor: args.anchor } : {}),
        ...(args.bodyMarkdown !== undefined ? { bodyMarkdown: args.bodyMarkdown } : {}),
        ...(args.status === "open" || args.status === "resolved" ? { status: args.status } : {}),
        ...(args.mentionBindingId !== undefined ? { bindingId: args.mentionBindingId } : {}),
      },
      ctx,
    );
    stampCommentAudit(ctx, comment);
    return { action: "update", comment: projectEntityCommentForMcp(comment, "detailed") };
  }
  if (args.action === "resolve") {
    const comment = await services.entityComment.resolveComment(principal, commentId, ctx);
    stampCommentAudit(ctx, comment);
    return { action: "resolve", comment: projectEntityCommentForMcp(comment, "detailed") };
  }
  const res = await services.entityComment.deleteComment(principal, commentId, ctx);
  return { action: "delete", deleted: res.deleted };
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
        resolved: rootComment.status === "resolved",
      };
    },
  };
}
