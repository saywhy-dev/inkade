import { z } from "zod";
import {
  bridgeSessionIdSchema,
  highlightIdSchema,
  spaceIdSchema,
  threadBindingIdSchema,
  type AuditBatchId,
  type DocumentId,
  type HighlightCommentId,
  type HighlightId,
  type SpaceId,
  type ThreadBindingId,
  type WakeEventId,
  type WorkspaceId,
} from "../ids.ts";
import type { WakeEnvelope } from "../wake.ts";
import {
  actorTypeSchema,
  documentKindSchema,
  highlightColorSchema,
  isoTimestampSchema,
  type ActorType,
  type DocumentKind,
  type HighlightColor,
} from "./common.ts";
import type { DocumentRecord } from "./document.ts";

export const HIGHLIGHT_STATUSES = ["open", "resolved"] as const;
export type HighlightStatus = (typeof HIGHLIGHT_STATUSES)[number];
export const highlightStatusSchema = z.enum(HIGHLIGHT_STATUSES);

export const HIGHLIGHT_ANCHOR_KINDS = ["quote", "document"] as const;
export type HighlightAnchorKind = (typeof HIGHLIGHT_ANCHOR_KINDS)[number];
export const highlightAnchorKindSchema = z.enum(HIGHLIGHT_ANCHOR_KINDS);

export const HIGHLIGHT_ANCHOR_STATUSES = ["anchored", "orphaned"] as const;
export type HighlightAnchorStatus = (typeof HIGHLIGHT_ANCHOR_STATUSES)[number];
export const highlightAnchorStatusSchema = z.enum(HIGHLIGHT_ANCHOR_STATUSES);

export const HIGHLIGHT_COMMENT_AUTHOR_TYPES = ["human", "agent", "collaborator"] as const;
export type HighlightCommentAuthorType = (typeof HIGHLIGHT_COMMENT_AUTHOR_TYPES)[number];
export const highlightCommentAuthorTypeSchema = z.enum(HIGHLIGHT_COMMENT_AUTHOR_TYPES);

export interface DocumentHighlight {
  readonly id: HighlightId;
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId;
  readonly anchorKind: HighlightAnchorKind;
  readonly quote: string;
  readonly prefixContext: string;
  readonly suffixContext: string;
  readonly color: HighlightColor;
  readonly noteMarkdown: string;
  readonly bindingId: ThreadBindingId | null;
  readonly status: HighlightStatus;
  readonly anchorStatus?: HighlightAnchorStatus | undefined;
  readonly resolvedAt: string | null;
  readonly resolvedByType: ActorType | null;
  readonly commentCount?: number | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HighlightComment {
  readonly id: HighlightCommentId;
  readonly workspaceId: WorkspaceId;
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
  readonly authorType: HighlightCommentAuthorType;
  readonly authorId: string | null;
  readonly authorName: string;
  readonly bodyMarkdown: string;
  readonly sentToAgentAt: string | null;
  readonly wakeEventId: WakeEventId | null;
  readonly createdAt: string;
}

export interface HighlightCommentThread {
  readonly highlight: DocumentHighlight;
  readonly comments: readonly HighlightComment[];
}

export interface WorkspaceHighlightItem extends DocumentHighlight {
  readonly documentTitle: string;
  readonly documentKind: DocumentKind;
  readonly spaceId: SpaceId;
  readonly documentTags: readonly string[];
}

export interface WorkspaceHighlightsPageResponse {
  readonly highlights: readonly WorkspaceHighlightItem[];
  readonly total: number;
  readonly hasMore: boolean;
}

export const listWorkspaceHighlightsQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  tag: z.string().trim().min(1).max(120).optional(),
  color: highlightColorSchema.optional(),
  status: z.enum(["all", "open", "resolved"]).optional(),
  kind: documentKindSchema.optional(),
  query: z.string().trim().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(50_000).optional(),
});
export type ListWorkspaceHighlightsQuery = z.input<typeof listWorkspaceHighlightsQuerySchema>;
export type ParsedListWorkspaceHighlightsQuery = z.infer<typeof listWorkspaceHighlightsQuerySchema>;

export type HighlightWakeDeliveryTarget = "bound_session" | "bridge_session" | "unowned";

export interface SendHighlightToAgentResult {
  readonly highlight: DocumentHighlight;
  readonly comments: readonly HighlightComment[];
  readonly wakeEvent: WakeEnvelope;
  readonly deliveryTarget: HighlightWakeDeliveryTarget;
}

export const BATCH_SEND_HIGHLIGHTS_MODES = ["agent_dispatch", "ai_rewrite"] as const;
export type BatchSendHighlightsMode = (typeof BATCH_SEND_HIGHLIGHTS_MODES)[number];
export const batchSendHighlightsModeSchema = z.enum(BATCH_SEND_HIGHLIGHTS_MODES);

export interface BatchSendHighlightsResult {
  readonly mode: BatchSendHighlightsMode;
  readonly documentId: DocumentId;
  readonly matchedHighlightIds: readonly HighlightId[];
  readonly markdownSummary: string;
  readonly wakeEvent?: WakeEnvelope | undefined;
  readonly deliveryTarget?: HighlightWakeDeliveryTarget | undefined;
  readonly batchId?: AuditBatchId | undefined;
  readonly updatedDocument?: DocumentRecord | undefined;
}

export const createDocumentHighlightInputSchema = z
  .object({
    anchorKind: highlightAnchorKindSchema.default("quote"),
    quote: z.string().max(4000).default(""),
    prefixContext: z.string().max(1000).default(""),
    suffixContext: z.string().max(1000).default(""),
    color: highlightColorSchema.default("amber"),
    noteMarkdown: z.string().max(10000).default(""),
    bindingId: threadBindingIdSchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.anchorKind === "quote" && data.quote.trim().length < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["quote"],
        message: "Quote is required when anchorKind is 'quote'",
      });
    }
    if (data.anchorKind === "document" && data.noteMarkdown.trim().length < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["noteMarkdown"],
        message: "noteMarkdown is required when anchorKind is 'document'",
      });
    }
  });
export type CreateDocumentHighlightInput = z.input<typeof createDocumentHighlightInputSchema>;
export type ParsedCreateDocumentHighlightInput = z.infer<typeof createDocumentHighlightInputSchema>;

export const updateDocumentHighlightInputSchema = z.object({
  color: highlightColorSchema.optional(),
  noteMarkdown: z.string().max(10000).optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  status: highlightStatusSchema.optional(),
  anchorStatus: highlightAnchorStatusSchema.optional(),
  resolvedAt: isoTimestampSchema.nullable().optional(),
  resolvedByType: actorTypeSchema.nullable().optional(),
});
export type UpdateDocumentHighlightInput = z.infer<typeof updateDocumentHighlightInputSchema>;

export const createHighlightCommentInputSchema = z.object({
  bodyMarkdown: z.string().trim().min(1).max(10000),
  authorType: highlightCommentAuthorTypeSchema.optional(),
  authorName: z.string().trim().min(1).max(120).optional(),
  resolve: z.boolean().optional(),
});
export type CreateHighlightCommentInput = z.input<typeof createHighlightCommentInputSchema>;
export type ParsedCreateHighlightCommentInput = z.infer<typeof createHighlightCommentInputSchema>;

export const sendHighlightToAgentInputSchema = z.object({
  bindingId: threadBindingIdSchema.nullable().optional(),
  bridgeSessionId: bridgeSessionIdSchema.nullable().optional(),
  promptOverride: z.string().trim().min(1).max(10000).optional(),
  bodyMarkdown: z.string().trim().min(1).max(10000).optional(),
  senderType: z.enum(["owner", "collaborator"]).optional(),
  senderName: z.string().trim().min(1).max(120).optional(),
});
export type SendHighlightToAgentInput = z.input<typeof sendHighlightToAgentInputSchema>;
export type ParsedSendHighlightToAgentInput = z.infer<typeof sendHighlightToAgentInputSchema>;

export const batchSendHighlightsInputSchema = z.object({
  highlightIds: z.array(highlightIdSchema).min(1).max(50),
  mode: batchSendHighlightsModeSchema.default("agent_dispatch"),
  bindingId: threadBindingIdSchema.nullable().optional(),
  bridgeSessionId: bridgeSessionIdSchema.nullable().optional(),
  instruction: z.string().trim().max(4000).optional(),
  senderType: z.enum(["owner", "collaborator"]).optional(),
  senderName: z.string().trim().min(1).max(120).optional(),
});
export type BatchSendHighlightsInput = z.input<typeof batchSendHighlightsInputSchema>;
export type ParsedBatchSendHighlightsInput = z.infer<typeof batchSendHighlightsInputSchema>;
