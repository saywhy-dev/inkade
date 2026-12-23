import { z } from "zod";
import { ID_PREFIXES, bridgeSessionIdSchema, entityCommentIdSchema, threadBindingIdSchema } from "../../ids.ts";
import { COMMENT_STATUS_FILTERS, TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";
import {
  COMMENT_ANCHOR_KINDS,
  COMMENT_COLORS,
  commentAnchorKindSchema,
  commentAnchorSchema,
  commentColorSchema,
} from "../../types/index.ts";
import { openEntityTypeSchema } from "../../open-objects/types.ts";
import { mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS } from "../toolsets.ts";

const ANCHOR_KINDS_LABEL = COMMENT_ANCHOR_KINDS.values.map((k) => `'${k}'`).join("|");
const COMMENT_COLORS_LABEL = COMMENT_COLORS.values.map((c) => `'${c}'`).join("|");

/**
 * Strict handler-boundary schema for `manage_comment` enforcing action and anchorKind constraints
 * while keeping the exported MCP tool `inputSchema` flat for broad host JSON-Schema compatibility.
 */
export const manageCommentStrictSchema = z
  .discriminatedUnion("action", [
    z.object({
      action: z.literal("list"),
      targetType: openEntityTypeSchema.optional(),
      targetId: z.string().trim().min(1).max(160).optional(),
      spaceId: mcpSpaceRefSchema.optional(),
      anchorKind: commentAnchorKindSchema.optional(),
      color: commentColorSchema.optional(),
      status: z.enum(COMMENT_STATUS_FILTERS.values).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    z.object({
      action: z.literal("create"),
      targetType: openEntityTypeSchema,
      targetId: z.string().trim().min(1).max(160),
      parentId: entityCommentIdSchema.nullable().optional(),
      anchorKind: commentAnchorKindSchema.optional(),
      color: commentColorSchema.optional(),
      anchor: commentAnchorSchema.nullable().optional(),
      bodyMarkdown: z.string().max(20_000).optional(),
      mentionBindingId: threadBindingIdSchema.nullable().optional(),
      bridgeSessionId: bridgeSessionIdSchema.nullable().optional(),
    }),
    z.object({
      action: z.literal("reply"),
      commentId: entityCommentIdSchema.optional(),
      parentId: entityCommentIdSchema.nullable().optional(),
      bodyMarkdown: z.string().max(20_000),
      mentionBindingId: threadBindingIdSchema.nullable().optional(),
      bridgeSessionId: bridgeSessionIdSchema.nullable().optional(),
    }),
    z.object({
      action: z.literal("update"),
      commentId: entityCommentIdSchema,
      color: commentColorSchema.optional(),
      anchor: commentAnchorSchema.nullable().optional(),
      bodyMarkdown: z.string().max(20_000).optional(),
      status: z.enum(COMMENT_STATUS_FILTERS.values).optional(),
      mentionBindingId: threadBindingIdSchema.nullable().optional(),
    }),
    z.object({
      action: z.literal("resolve"),
      commentId: entityCommentIdSchema,
    }),
    z.object({
      action: z.literal("delete"),
      commentId: entityCommentIdSchema,
    }),
  ])
  .superRefine((val, ctx) => {
    if (val.action === "create") {
      const anchorKind = val.anchorKind ?? "entity";
      if (anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && !val.anchor?.quote?.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["anchor"],
          message: "anchor.quote is required when anchorKind is 'text_quote'",
        });
      }
      if (anchorKind === COMMENT_ANCHOR_KINDS.byKey.PdfRegion && (val.anchor?.page === undefined || !val.anchor.rects?.length)) {
        ctx.addIssue({
          code: "custom",
          path: ["anchor"],
          message: "anchor.page and anchor.rects are required when anchorKind is 'pdf_region'",
        });
      }
      if (anchorKind === COMMENT_ANCHOR_KINDS.byKey.Entity && !val.bodyMarkdown?.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["bodyMarkdown"],
          message: "bodyMarkdown is required when anchorKind is 'entity'",
        });
      }
      return;
    }
    if (val.action === "reply") {
      if (!val.commentId && !val.parentId) {
        ctx.addIssue({
          code: "custom",
          path: ["commentId"],
          message: "commentId or parentId is required when action is 'reply'",
        });
      }
      if (!val.bodyMarkdown.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["bodyMarkdown"],
          message: "bodyMarkdown is required when action is 'reply'",
        });
      }
    }
  });
export type ManageCommentStrictInput = z.infer<typeof manageCommentStrictSchema>;

export const COMMENTS_MCP_TOOL_DEFINITIONS = {
  manage_comment: defineToolDefinition({
    mcpName: "manage_comment",
    title: "Manage Entity Comments & Marginalia",
    toolset: MCP_TOOLSETS.byKey.Comments,
    description:
      "List, create, reply, update, resolve, or delete entity comments and quote/PDF marginalia (`cmt_*`), with optional @agent binding mention.",
    whenToUse:
      "Read or annotate documents, tasks, or projects with threaded comments and text_quote/pdf_region marginalia.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Append,
    requiredEntityTypes: ["entity_comment"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    strictInputSchema: manageCommentStrictSchema,
    inputShape: {
      action: z
        .enum(["list", "create", "reply", "update", "resolve", "delete"])
        .describe("'list', 'create', 'reply', 'update', 'resolve', or 'delete'."),
      commentId: entityCommentIdSchema
        .optional()
        .describe(`Comment ID (${ID_PREFIXES.entityComment}_*); required for update/resolve/delete or root for reply.`),
      targetType: openEntityTypeSchema.optional().describe("Target entity type (required for create; filter on list; supports `custom:<slug>`)."),
      targetId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe(
          `Target entity ID (${ID_PREFIXES.document}_*, ${ID_PREFIXES.task}_*, ${ID_PREFIXES.project}_*, ${ID_PREFIXES.outlineNode}_*); required for create.`,
        ),
      parentId: entityCommentIdSchema
        .nullable()
        .optional()
        .describe(`Parent comment ID (${ID_PREFIXES.entityComment}_*) for threaded reply.`),
      spaceId: mcpSpaceRefSchema.optional(),
      anchorKind: commentAnchorKindSchema
        .optional()
        .describe(`Anchor kind: ${ANCHOR_KINDS_LABEL} (default 'entity' on create).`),
      color: commentColorSchema.optional().describe(`Highlight/comment color: ${COMMENT_COLORS_LABEL}.`),
      anchor: commentAnchorSchema
        .nullable()
        .optional()
        .describe("Quote or PDF region anchor ({ quote, prefixContext, suffixContext, page, rects, nodeId })."),
      bodyMarkdown: z.string().max(20_000).optional().describe("Comment or reply Markdown body."),
      status: z
        .enum(COMMENT_STATUS_FILTERS.values)
        .optional()
        .describe("Status filter on list ('all'|'open'|'resolved') or target status on update."),
      mentionBindingId: threadBindingIdSchema
        .nullable()
        .optional()
        .describe(`Structured @agent target binding ID (${ID_PREFIXES.threadBinding}_*) to notify.`),
      bridgeSessionId: bridgeSessionIdSchema
        .nullable()
        .optional()
        .describe(`Online ADE bridge session ID (${ID_PREFIXES.bridgeSession}_*) to wake when no binding is targeted.`),
      limit: z.number().int().min(1).max(200).optional().describe("Page size on list (1–200; default 50)."),
    },
    refineInput: (schema) =>
      schema.superRefine((val, ctx) => {
        if (val.action === "create") {
          if (!val.targetType || !val.targetId) {
            ctx.addIssue({
              code: "custom",
              path: ["targetType"],
              message: "targetType and targetId are required when action is 'create'",
            });
          }
          const anchorKind = val.anchorKind ?? "entity";
          if (anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && !val.anchor?.quote?.trim()) {
            ctx.addIssue({
              code: "custom",
              path: ["anchor"],
              message: "anchor.quote is required when anchorKind is 'text_quote'",
            });
          }
          if (anchorKind === COMMENT_ANCHOR_KINDS.byKey.PdfRegion && (val.anchor?.page === undefined || !val.anchor.rects?.length)) {
            ctx.addIssue({
              code: "custom",
              path: ["anchor"],
              message: "anchor.page and anchor.rects are required when anchorKind is 'pdf_region'",
            });
          }
          if (anchorKind === COMMENT_ANCHOR_KINDS.byKey.Entity && !val.bodyMarkdown?.trim()) {
            ctx.addIssue({
              code: "custom",
              path: ["bodyMarkdown"],
              message: "bodyMarkdown is required when anchorKind is 'entity'",
            });
          }
          return;
        }
        if (val.action === "reply") {
          if (!val.commentId && !val.parentId) {
            ctx.addIssue({
              code: "custom",
              path: ["commentId"],
              message: "commentId or parentId is required when action is 'reply'",
            });
          }
          if (!val.bodyMarkdown?.trim()) {
            ctx.addIssue({
              code: "custom",
              path: ["bodyMarkdown"],
              message: "bodyMarkdown is required when action is 'reply'",
            });
          }
          return;
        }
        if ((val.action === "update" || val.action === "resolve" || val.action === "delete") && !val.commentId) {
          ctx.addIssue({
            code: "custom",
            path: ["commentId"],
            message: `commentId is required when action is '${val.action}'`,
          });
        }
      }),
    outputShape: {
      action: z.enum(["list", "create", "reply", "update", "resolve", "delete"]),
      comment: mcpGenericRecordSchema.optional(),
      comments: z.array(mcpGenericRecordSchema).optional(),
      threads: z.array(mcpGenericRecordSchema).optional(),
      total: z.number().optional(),
      hasMore: z.boolean().optional(),
      deleted: z.boolean().optional(),
    },
  }),

  reply_comment_thread: defineToolDefinition({
    mcpName: "reply_comment_thread",
    title: "Reply Comment Thread",
    toolset: MCP_TOOLSETS.byKey.Comments,
    description: "Post an agent reply to an entity comment thread (`cmt_*`), optionally resolving it.",
    whenToUse: "Answer human marginalia or comment feedback after inspecting or patching the target.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Append,
    requiredEntityTypes: ["entity_comment"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    openWorldHint: false,
    inputShape: {
      commentId: entityCommentIdSchema.describe(`Root comment ID (${ID_PREFIXES.entityComment}_*).`),
      bodyMarkdown: z.string().trim().min(1).max(10_000).describe("Reply Markdown."),
      resolve: z.boolean().optional().describe("Resolve thread after replying."),
    },
    outputShape: {
      comment: mcpGenericRecordSchema.optional(),
      rootComment: mcpGenericRecordSchema.optional(),
      resolved: z.boolean().optional(),
    },
  }),
} as const;
