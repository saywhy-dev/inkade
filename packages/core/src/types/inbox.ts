import { z } from "zod";
import type { OpenEntityType } from "../open-objects/types.ts";
import type {
  DocumentId,
  EntityCommentId,
  SpaceId,
  ThreadBindingId,
} from "../ids.ts";
import { coercedBooleanSchema } from "../normalizers.ts";
import type {
  AdeKind,
  AdeThreadStatus,
  DocumentKind,
  EntityRef,
} from "./common.ts";
import type { DocumentSummary } from "./document.ts";
import type {
  CommentAnchorKind,
  CommentAuthorType,
  CommentStatus,
} from "./entity-comment.ts";
import type { AdeThreadBinding, AgentPendingApproval } from "./thread.ts";
import { INBOX_FEED_KINDS, type InboxFeedKind } from "../domain-constants-pure.ts";

export { INBOX_FEED_KINDS, type InboxFeedKind };
export const inboxFeedKindSchema = z.enum(INBOX_FEED_KINDS.values);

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
  readonly target: EntityRef;
  readonly targetTitle: string;
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly adeKind: AdeKind;
  readonly status: AdeThreadStatus;
  readonly lastSummary: string | null;
  readonly pendingApproval: AgentPendingApproval | null;
  readonly updatedAt: string;
  readonly isRead: boolean;
  readonly binding: AdeThreadBinding;
}

export interface InboxFeedCommentReplyItem {
  readonly kind: "comment_reply";
  readonly id: string;
  readonly commentId: EntityCommentId;
  readonly parentId: EntityCommentId | null;
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly targetTitle: string;
  readonly spaceId: SpaceId;
  readonly anchorKind: CommentAnchorKind;
  readonly quote: string;
  readonly authorType: CommentAuthorType;
  readonly authorId?: string | null | undefined;
  readonly authorName: string;
  readonly bodyMarkdown: string;
  readonly commentStatus: CommentStatus;
  readonly updatedAt: string;
  readonly isRead: boolean;
}

export type InboxFeedItem =
  | InboxFeedTriageItem
  | InboxFeedAgentUpdateItem
  | InboxFeedThreadWaitingItem
  | InboxFeedCommentReplyItem;

export interface InboxFeedCounts {
  readonly total: number;
  readonly unread: number;
  readonly triage: number;
  readonly agent_update: number;
  readonly thread_waiting: number;
  readonly comment_reply: number;
  readonly actionableCount?: number | undefined;
  readonly commentUnread?: number | undefined;
}

export interface InboxFeedResponse {
  readonly items: readonly InboxFeedItem[];
  readonly nextCursor: string | null;
  readonly counts: InboxFeedCounts;
  readonly hasMoreAfterScanCap?: boolean | undefined;
}
