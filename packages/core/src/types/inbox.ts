import { z } from "zod";
import type {
  DocumentId,
  HighlightCommentId,
  HighlightId,
  SpaceId,
  ThreadBindingId,
} from "../ids.ts";
import { coercedBooleanSchema } from "../normalizers.ts";
import type { AdeKind, AdeThreadStatus, DocumentKind } from "./common.ts";
import type { DocumentSummary } from "./document.ts";
import type {
  HighlightAnchorKind,
  HighlightCommentAuthorType,
  HighlightStatus,
} from "./highlights.ts";
import type { AdeThreadBinding, AgentPendingApproval } from "./thread.ts";

export const INBOX_FEED_KINDS = [
  "triage",
  "agent_update",
  "thread_waiting",
  "highlight_reply",
] as const;
export type InboxFeedKind = (typeof INBOX_FEED_KINDS)[number];
export const inboxFeedKindSchema = z.enum(INBOX_FEED_KINDS);

export const inboxFeedQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().trim().min(1).max(500).optional(),
  includeRead: coercedBooleanSchema.default(false),
  kind: inboxFeedKindSchema.optional(),
});
export const InboxFeedQuerySchema = inboxFeedQuerySchema;
export interface InboxFeedQuery {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly includeRead?: boolean | undefined;
  readonly kind?: InboxFeedKind | undefined;
}
export type ParsedInboxFeedQuery = z.infer<typeof inboxFeedQuerySchema>;

export interface InboxFeedTriageItem {
  readonly kind: "triage";
  readonly id: string;
  readonly documentId: DocumentId;
  readonly spaceId: SpaceId;
  readonly documentKind: DocumentKind;
  readonly title: string;
  readonly updatedAt: string;
  readonly isRead: boolean;
  readonly document: DocumentSummary;
}

export interface InboxFeedAgentUpdateItem {
  readonly kind: "agent_update";
  readonly id: string;
  readonly documentId: DocumentId;
  readonly spaceId: SpaceId;
  readonly documentKind: DocumentKind;
  readonly title: string;
  readonly updatedAt: string;
  readonly isRead: boolean;
  readonly document: DocumentSummary;
}

export interface InboxFeedThreadWaitingItem {
  readonly kind: "thread_waiting";
  readonly id: string;
  readonly bindingId: ThreadBindingId;
  readonly documentId: DocumentId;
  readonly spaceId: SpaceId;
  readonly documentTitle: string;
  readonly documentKind: DocumentKind;
  readonly title: string;
  readonly adeKind: AdeKind;
  readonly status: AdeThreadStatus;
  readonly lastSummary: string | null;
  readonly pendingApproval: AgentPendingApproval | null;
  readonly updatedAt: string;
  readonly isRead: boolean;
  readonly binding: AdeThreadBinding;
}

export interface InboxFeedHighlightReplyItem {
  readonly kind: "highlight_reply";
  readonly id: string;
  readonly highlightId: HighlightId;
  readonly commentId: HighlightCommentId;
  readonly documentId: DocumentId;
  readonly spaceId: SpaceId;
  readonly documentTitle: string;
  readonly documentKind: DocumentKind;
  readonly anchorKind: HighlightAnchorKind;
  readonly quote: string;
  readonly authorType: HighlightCommentAuthorType;
  readonly authorName: string;
  readonly bodyMarkdown: string;
  readonly highlightStatus: HighlightStatus;
  readonly updatedAt: string;
  readonly isRead: boolean;
}

export type InboxFeedItem =
  | InboxFeedTriageItem
  | InboxFeedAgentUpdateItem
  | InboxFeedThreadWaitingItem
  | InboxFeedHighlightReplyItem;

export interface InboxFeedCounts {
  readonly total: number;
  readonly unread: number;
  readonly triage: number;
  readonly agent_update: number;
  readonly thread_waiting: number;
  readonly highlight_reply: number;
}

export interface InboxFeedResponse {
  readonly items: readonly InboxFeedItem[];
  readonly nextCursor: string | null;
  readonly counts: InboxFeedCounts;
}
