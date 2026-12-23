import { z } from "zod";
import { isClientDeterministicId } from "../sync/deterministic-ids.ts";
import {
  bridgeSessionIdSchema,
  entityCommentIdSchema,
  ID_PREFIXES,
  outlineNodeIdSchema,
  spaceIdSchema,
  threadBindingIdSchema,
  type EntityCommentId,
  type SpaceId,
  type ThreadBindingId,
  type WakeEventId,
  type WorkspaceId,
} from "../ids.ts";
import type { ActorType } from "./common.ts";
import { entityLinkReanchorStatusSchema } from "./entity-link.ts";
import { openEntityTypeSchema, type OpenEntityType } from "../open-objects/types.ts";
import type { ContentTrustTier } from "./trust.ts";
import {
  COMMENT_AUTHOR_TYPES,
  COMMENT_COLORS,
  COMMENT_STATUS_FILTERS,
  COMMENT_STATUSES,
  type CommentAuthorType,
  type CommentColor,
  type CommentStatus,
} from "../domain-constants-pure.ts";
import { defineLiteralSubset } from "../domain-literals.ts";
import { WAKE_SENDER_KINDS } from "../wake.ts";
import { COMMENT_ANCHOR_KINDS, type CommentAnchorKind } from "./entity-comment-pure.ts";

export {
  COMMENT_ANCHOR_KINDS,
  COMMENT_AUTHOR_TYPES,
  COMMENT_COLORS,
  COMMENT_STATUSES,
  type CommentAnchorKind,
  type CommentAuthorType,
  type CommentColor,
  type CommentStatus,
};

export const commentAnchorKindSchema = z.enum(COMMENT_ANCHOR_KINDS.values);

export const commentStatusSchema = z.enum(COMMENT_STATUSES.values);

export const commentColorSchema = z.enum(COMMENT_COLORS.values);

export const commentAuthorTypeSchema = z.enum(COMMENT_AUTHOR_TYPES.values);

export const commentPdfRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

export const commentAnchorSchema = z.object({
  quote: z.string().max(4000).optional(),
  prefixContext: z.string().max(1000).optional(),
  suffixContext: z.string().max(1000).optional(),
  anchorStatus: entityLinkReanchorStatusSchema.optional(),
  headingSlug: z.string().max(300).nullable().optional(),
  nodeId: outlineNodeIdSchema.nullable().optional(),
  page: z.number().int().min(1).max(10_000).optional(),
  rects: z.array(commentPdfRectSchema).max(50).optional(),
});
export type CommentAnchor = z.infer<typeof commentAnchorSchema>;

export interface EntityCommentRecord {
  readonly id: EntityCommentId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly parentId: EntityCommentId | null;
  readonly anchorKind: CommentAnchorKind;
  readonly color: CommentColor;
  readonly anchor: CommentAnchor | null;
  readonly bodyMarkdown: string;
  readonly status: CommentStatus;
  readonly trustTier: ContentTrustTier;
  readonly authorType: CommentAuthorType;
  readonly authorId: string | null;
  readonly authorName: string;
  readonly bindingId: ThreadBindingId | null;
  readonly wakeEventId: WakeEventId | null;
  readonly sentToAgentAt: string | null;
  readonly resolvedAt: string | null;
  readonly resolvedByType: ActorType | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface EntityCommentThread {
  readonly root: EntityCommentRecord;
  readonly replies: readonly EntityCommentRecord[];
}

export interface EntityCommentListItem extends EntityCommentRecord {
  readonly targetTitle?: string | undefined;
  readonly targetTags?: readonly string[] | undefined;
}

export interface PaginatedEntityCommentsResponse {
  readonly comments: readonly EntityCommentListItem[];
  readonly total: number;
  readonly hasMore: boolean;
}

export const createEntityCommentInputSchema = z
  .object({
    targetType: openEntityTypeSchema,
    targetId: z.string().trim().min(1).max(160),
    parentId: entityCommentIdSchema.nullable().optional(),
    anchorKind: commentAnchorKindSchema.default("entity"),
    color: commentColorSchema.default("amber"),
    anchor: commentAnchorSchema.nullable().optional(),
    bodyMarkdown: z.string().max(20_000).default(""),
    authorType: commentAuthorTypeSchema.optional(),
    authorName: z.string().trim().min(1).max(120).optional(),
    bindingId: threadBindingIdSchema.nullable().optional(),
    bridgeSessionId: bridgeSessionIdSchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && !data.anchor?.quote?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["anchor", "quote"],
        message: "anchor.quote is required when anchorKind is 'text_quote'",
      });
    }
    if (
      data.anchorKind === COMMENT_ANCHOR_KINDS.byKey.PdfRegion &&
      (data.anchor?.page === undefined || !data.anchor.rects?.length)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["anchor"],
        message: "anchor.page and anchor.rects are required when anchorKind is 'pdf_region'",
      });
    }
    if (data.anchorKind === COMMENT_ANCHOR_KINDS.byKey.Entity && data.bodyMarkdown.trim().length < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["bodyMarkdown"],
        message: "bodyMarkdown is required when anchorKind is 'entity'",
      });
    }
  });
export type CreateEntityCommentInput = z.input<typeof createEntityCommentInputSchema>;
export type ParsedCreateEntityCommentInput = z.infer<typeof createEntityCommentInputSchema>;

/**
 * REST/HTTP create input additionally accepts a client-generated deterministic `cmt_*` id
 * (e.g. offline-first sync replay) after validating its prefix/suffix entropy floor.
 */
export const createEntityCommentHttpInputSchema = createEntityCommentInputSchema
  .extend({ id: entityCommentIdSchema.optional() })
  .superRefine((data, ctx) => {
    if (
      data.id !== undefined &&
      !isClientDeterministicId(ID_PREFIXES.entityComment, data.id)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["id"],
        message:
          'id must be a deterministic "cmt_<12 or 16+ chars>" identifier when provided',
      });
    }
  });
export type CreateEntityCommentHttpInput = z.input<typeof createEntityCommentHttpInputSchema>;

export const updateEntityCommentInputSchema = z.object({
  color: commentColorSchema.optional(),
  anchor: commentAnchorSchema.nullable().optional(),
  bodyMarkdown: z.string().max(20_000).optional(),
  status: commentStatusSchema.optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
});
export type UpdateEntityCommentInput = z.infer<typeof updateEntityCommentInputSchema>;

export const listEntityCommentsQuerySchema = z.object({
  targetType: openEntityTypeSchema.optional(),
  targetId: z.string().trim().min(1).max(160).optional(),
  spaceId: spaceIdSchema.optional(),
  anchorKind: commentAnchorKindSchema.optional(),
  color: commentColorSchema.optional(),
  status: z.enum(COMMENT_STATUS_FILTERS.values).optional(),
  tag: z.string().trim().min(1).max(120).optional(),
  query: z.string().trim().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(50_000).optional(),
});
export type ListEntityCommentsQuery = z.input<typeof listEntityCommentsQuerySchema>;
export type ParsedListEntityCommentsQuery = z.infer<typeof listEntityCommentsQuerySchema>;

const COMMENT_DISPATCH_SENDER_TYPES = /*#__PURE__*/ defineLiteralSubset(WAKE_SENDER_KINDS, [
  "owner",
  "collaborator",
]);

export const dispatchEntityCommentInputSchema = z.object({
  bindingId: threadBindingIdSchema.nullable().optional(),
  bridgeSessionId: bridgeSessionIdSchema.nullable().optional(),
  promptOverride: z.string().trim().min(1).max(10_000).optional(),
  bodyMarkdown: z.string().trim().min(1).max(10_000).optional(),
  senderType: z.enum(COMMENT_DISPATCH_SENDER_TYPES.values).optional(),
  senderName: z.string().trim().min(1).max(120).optional(),
});
export type DispatchEntityCommentInput = z.input<typeof dispatchEntityCommentInputSchema>;
export type ParsedDispatchEntityCommentInput = z.infer<typeof dispatchEntityCommentInputSchema>;
