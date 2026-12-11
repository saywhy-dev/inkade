import {
  projectHighlightCommentThreadForMcp,
  projectHighlightForMcp,
  projectReplyCommentThreadResultForMcp,
  projectWorkspaceHighlightForMcp,
} from "../projections.ts";
import { resolveDocumentRefForMcp, resolveSpaceRefForMcp } from "../resolvers.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

export function createHighlightHandlers(
  deps: McpToolExecutionDeps,
): Pick<McpToolHandlerMap, "list_highlights" | "create_highlight" | "reply_comment_thread"> {
  const { services } = deps;

  return {
    list_highlights: async (principal, args, ctx) => {
      if (args.documentId) {
        const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
        if (ctx.auditSink) {
          ctx.auditSink.documentId = resolvedDocId;
        }
        const [highlights, threads] = await Promise.all([
          services.highlight.listHighlights(principal, resolvedDocId, {
            status: args.status,
          }),
          args.includeComments
            ? services.highlight.listCommentThreads(principal, resolvedDocId, args.status)
            : Promise.resolve(undefined),
        ]);
        return {
          highlights: highlights.map((h) => projectHighlightForMcp(h, args.responseFormat)),
          ...(threads
            ? {
                threads: threads.map((t) =>
                  projectHighlightCommentThreadForMcp(t, args.responseFormat),
                ),
              }
            : {}),
        };
      }

      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      if (resolvedSpaceId && ctx.auditSink) {
        ctx.auditSink.spaceId = resolvedSpaceId;
      }
      const res = await services.highlight.listWorkspaceHighlights(principal, {
        spaceId: resolvedSpaceId,
        tag: args.tag,
        color: args.color,
        status: args.status,
        kind: args.kind,
        query: args.query,
        limit: args.limit,
        offset: args.offset,
      });
      return {
        highlights: res.highlights.map((h) =>
          projectWorkspaceHighlightForMcp(h, args.responseFormat),
        ),
        total: res.total,
        hasMore: res.hasMore,
      };
    },

    create_highlight: async (principal, args, ctx) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      if (ctx.auditSink) {
        ctx.auditSink.documentId = resolvedDocId;
      }
      const highlight = await services.highlight.createHighlight(principal, resolvedDocId, {
        anchorKind: args.anchorKind,
        quote: args.quote,
        prefixContext: args.prefixContext,
        suffixContext: args.suffixContext,
        color: args.color,
        noteMarkdown: args.noteMarkdown,
        bindingId: args.bindingId,
      });
      return {
        highlight: projectHighlightForMcp(highlight, "concise"),
      };
    },

    reply_comment_thread: async (principal, args) => {
      const res = await services.highlight.replyFromAgent(principal, args);
      return projectReplyCommentThreadResultForMcp(res);
    },
  };
}
