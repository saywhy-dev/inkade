import {
  asSpaceId,
  COMMENT_STATUSES,
  CORE_ENTITY_TYPES,
  extractCaptureSourceMeta,
  getDocumentInboxSnoozedUntil,
  INBOX_FEED_KINDS,
  INBOX_TABS,
  isDocumentInboxUnread,
  isInboxArchivedDocument,
  isInboxSnoozeActive,
  isSystemInternalDocument,
  resolveCaptureOriginGroup,
  type AdeThreadBinding,
  type AgentBriefingRunRecord,
  type AuditBatchId,
  type BindingAttentionItem,
  type BindingAttentionReason,
  type DocumentId,
  type DocumentSummary,
  type InboxFeedCommentReplyItem,
  type InboxFeedItem,
  type InboxTabPref,
  type SpaceId,
  type ThreadBindingId,
  type ThreadConflictItem,
} from "@inkade/core";
import { getBindingDocumentId } from "./inbox-binding-helpers.ts";
import {
  collectBindingExceptions,
  collectBriefingRuns,
  collectInboxDocumentEntries,
} from "./inbox-engine-collectors.ts";

export type UnifiedInboxBucket = InboxTabPref;
export type UnifiedInboxActiveBucket = Exclude<UnifiedInboxBucket, "snoozed">;

export type UnifiedInboxKind =
  | "blocking_question"
  | "conflict"
  | "failed"
  | "briefing_failed"
  | "completed"
  | "attention"
  | "digest"
  | "comment_reply"
  | "clip";

export interface BindingCompletionEvidence {
  readonly batchId: AuditBatchId;
  readonly summary: string | null;
  readonly at: string;
}

export type { BindingAttentionItem, BindingAttentionReason };

export interface UnifiedInboxCounts {
  readonly all: number;
  readonly exceptions: number;
  readonly digest: number;
  readonly clips: number;
  readonly snoozed: number;
}

export interface InboxBatchDigestMetadata {
  readonly batchId: AuditBatchId;
  readonly summary?: string | null | undefined;
  readonly createdAt: string;
}

interface UnifiedInboxEntryBase {
  readonly id: string;
  readonly kind: UnifiedInboxKind;
  readonly bucket: UnifiedInboxActiveBucket;
  readonly priority: 0 | 1 | 2 | 3 | 4;
  readonly sortAt: string;
  readonly title: string;
  readonly subtitle: string;
  readonly unread: boolean;
  readonly snoozedUntil: string | null;
}

export type UnifiedInboxEntry =
  | (UnifiedInboxEntryBase & {
      readonly kind: "blocking_question";
      readonly bucket: "exceptions";
      readonly priority: 0;
      readonly binding: AdeThreadBinding;
    })
  | (UnifiedInboxEntryBase & {
      readonly kind: "conflict";
      readonly bucket: "exceptions";
      readonly priority: 1;
      readonly conflict: ThreadConflictItem;
    })
  | (UnifiedInboxEntryBase & {
      readonly kind: "failed";
      readonly bucket: "exceptions";
      readonly priority: 2;
      readonly binding: AdeThreadBinding;
    })
  | (UnifiedInboxEntryBase & {
      readonly kind: "briefing_failed";
      readonly bucket: "exceptions";
      readonly priority: 2;
      readonly briefingRun: AgentBriefingRunRecord;
    })
  | (UnifiedInboxEntryBase & {
      readonly kind: "completed";
      readonly bucket: "exceptions";
      readonly priority: 3;
      readonly binding: AdeThreadBinding;
      readonly evidence: BindingCompletionEvidence | null;
    })
  | (UnifiedInboxEntryBase & {
      readonly kind: "attention";
      readonly bucket: "exceptions";
      readonly priority: 3;
      readonly binding: AdeThreadBinding;
      readonly attentionReason: BindingAttentionReason;
    })
  | (UnifiedInboxEntryBase & {
      readonly kind: "digest";
      readonly bucket: "digest";
      readonly priority: 3;
      readonly doc: DocumentSummary;
      readonly batchId?: AuditBatchId | null | undefined;
      readonly batchSummary?: string | null | undefined;
    })
  | (UnifiedInboxEntryBase & {
      readonly kind: "comment_reply";
      readonly bucket: "digest";
      readonly priority: 3;
      readonly commentReply: InboxCommentReplyEntry;
    })
  | (UnifiedInboxEntryBase & {
      readonly kind: "clip";
      readonly bucket: "clips";
      readonly priority: 4;
      readonly doc: DocumentSummary;
    });

export interface BuildUnifiedInboxOptions {
  readonly docs: readonly DocumentSummary[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly briefingRuns?: readonly AgentBriefingRunRecord[] | undefined;
  readonly commentReplies?: readonly InboxCommentReplyEntry[] | undefined;
  readonly inboxSpaceId?: SpaceId | undefined;
  readonly nowMs?: number | undefined;
  readonly recentApprovalIds?: ReadonlySet<ThreadBindingId | string> | undefined;
  readonly bindingSnoozeMap?: Readonly<Record<string, string>> | undefined;
  readonly bindingUnreadMap?: Readonly<Record<string, boolean>> | undefined;
  readonly docLatestBatchMap?: Readonly<Record<string, InboxBatchDigestMetadata>> | undefined;
}

export interface UnifiedInboxResult {
  readonly active: readonly UnifiedInboxEntry[];
  readonly snoozed: readonly UnifiedInboxEntry[];
  readonly counts: UnifiedInboxCounts;
}

export const isInboxArchivedDoc = isInboxArchivedDocument;
export const getDocInboxSnoozedUntil = getDocumentInboxSnoozedUntil;
export const isSnoozeActive = isInboxSnoozeActive;

export function isDocInboxUnread(
  doc: Pick<DocumentSummary, "triage"> & { readonly unreadAgentUpdate?: boolean },
): boolean {
  return isDocumentInboxUnread({
    unreadAgentUpdate: doc.unreadAgentUpdate ?? false,
    triage: doc.triage,
  });
}

function sortInboxEntries(items: UnifiedInboxEntry[]): UnifiedInboxEntry[] {
  return items.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.sortAt.localeCompare(a.sortAt);
  });
}

export function buildUnifiedInboxEntries(options: BuildUnifiedInboxOptions): UnifiedInboxResult {
  const {
    docs,
    bindings,
    briefingRuns = [],
    commentReplies = [],
    inboxSpaceId = asSpaceId("spc_inbox"),
    nowMs = Date.now(),
    recentApprovalIds,
    bindingSnoozeMap,
    bindingUnreadMap,
    docLatestBatchMap,
  } = options;

  const visibleDocs = docs.filter((d) => !isSystemInternalDocument(d));
  const docsById = new Map(visibleDocs.map((d) => [d.id, d]));
  const active: UnifiedInboxEntry[] = [];
  const snoozed: UnifiedInboxEntry[] = [];

  const pushEntry = (entry: UnifiedInboxEntry): void => {
    if (isInboxSnoozeActive(entry.snoozedUntil, nowMs)) snoozed.push(entry);
    else active.push(entry);
  };

  const collectorCtx = {
    docsById,
    nowMs,
    recentApprovalIds,
    bindingSnoozeMap,
    bindingUnreadMap,
    docLatestBatchMap,
    pushEntry,
  };

  collectBindingExceptions(bindings, collectorCtx);
  const succeededBriefingBatchByDoc = collectBriefingRuns(briefingRuns, collectorCtx);
  collectInboxDocumentEntries(visibleDocs, inboxSpaceId, succeededBriefingBatchByDoc, collectorCtx);
  for (const reply of commentReplies) {
    if (reply.commentStatus === COMMENT_STATUSES.byKey.Resolved) continue;
    pushEntry({
      id: reply.id,
      kind: "comment_reply",
      bucket: "digest",
      priority: 3,
      sortAt: reply.updatedAt,
      title: reply.targetTitle,
      subtitle: reply.bodyMarkdown || reply.quote,
      unread: !reply.isRead,
      snoozedUntil: null,
      commentReply: reply,
    });
  }

  const digestedDocIds = new Set(
    active.filter((entry) => entry.kind === "digest").map((entry) => entry.doc.id),
  );
  const finalActive = active.filter((entry) => {
    if (entry.kind !== "completed") return true;
    const bindingDocId = getBindingDocumentId(entry.binding);
    return !bindingDocId || !digestedDocIds.has(bindingDocId);
  });

  sortInboxEntries(finalActive);
  sortInboxEntries(snoozed);

  let exceptions = 0;
  let digest = 0;
  let clips = 0;
  for (const item of finalActive) {
    if (item.bucket === INBOX_TABS.byKey.Exceptions) exceptions += 1;
    else if (item.bucket === INBOX_TABS.byKey.Digest) digest += 1;
    else clips += 1;
  }

  return {
    active: finalActive,
    snoozed,
    counts: { all: finalActive.length, exceptions, digest, clips, snoozed: snoozed.length },
  };
}

/**
 * Single reconciliation rule for the unread-digest count.
 *
 * The client can only build entries from the documents it has loaded (one page), so a digest outside
 * that page is invisible to it. The server summary is authoritative; snoozed digest entries are
 * already excluded from the tab/badge surface.
 */
export function reconcileUnreadDigestCount(params: {
  readonly rawDigestCount: number;
  readonly snoozedDigestCount: number;
  readonly serverUnreadDigest: number | undefined;
}): number {
  const { rawDigestCount, snoozedDigestCount, serverUnreadDigest } = params;
  if (typeof serverUnreadDigest !== "number") return rawDigestCount;
  return Math.max(rawDigestCount, Math.max(0, serverUnreadDigest - snoozedDigestCount));
}

export function countUnifiedInboxActive(options: BuildUnifiedInboxOptions): number {
  return buildUnifiedInboxEntries(options).active.length;
}

export function countUnifiedInboxBadge(options: BuildUnifiedInboxOptions): number {
  return buildUnifiedInboxEntries(options).counts.exceptions;
}

export type InboxCommentReplyEntry = InboxFeedCommentReplyItem;

/** Splits unified `/api/v1/inbox/feed` payload into document summaries and `comment_reply` items. */
export function extractDocsAndCommentRepliesFromFeed(
  feedItems: readonly InboxFeedItem[] | undefined,
): {
  readonly docs: readonly DocumentSummary[];
  readonly commentReplies: readonly InboxCommentReplyEntry[];
} {
  if (!feedItems || feedItems.length === 0) {
    return { docs: [], commentReplies: [] };
  }
  const docsById = new Map<DocumentId, DocumentSummary>();
  const commentReplies: InboxCommentReplyEntry[] = [];
  for (const item of feedItems) {
    if ((item.kind === INBOX_FEED_KINDS.byKey.Triage || item.kind === INBOX_FEED_KINDS.byKey.AgentUpdate) && !docsById.has(item.document.id)) {
      docsById.set(item.document.id, item.document);
    } else if (item.kind === INBOX_FEED_KINDS.byKey.CommentReply) {
      commentReplies.push(item);
    }
  }
  return { docs: [...docsById.values()], commentReplies };
}

/** Filters `comment_reply` feed events under active unread-only, query string, and filter rules. */
export function filterCommentReplyEntries(
  entries: readonly InboxCommentReplyEntry[],
  options: {
    readonly filterText?: string | undefined;
    readonly unreadOnly?: boolean | undefined;
    readonly spaceIds?: readonly string[] | undefined;
    readonly excludeSpaceIds?: readonly string[] | undefined;
    readonly docKinds?: readonly string[] | undefined;
    readonly excludeDocKinds?: readonly string[] | undefined;
    readonly originGroups?: readonly string[] | undefined;
    readonly excludeOriginGroups?: readonly string[] | undefined;
    readonly docsById?: ReadonlyMap<DocumentId, DocumentSummary> | undefined;
  } = {},
): readonly InboxCommentReplyEntry[] {
  const q = (options.filterText ?? "").trim().toLowerCase();
  const list = entries.filter((item) => {
    if (options.unreadOnly && item.isRead) return false;
    if (options.spaceIds?.length && !options.spaceIds.includes(item.spaceId)) return false;
    if (options.excludeSpaceIds?.includes(item.spaceId)) return false;
    const targetDoc =
      item.targetType === CORE_ENTITY_TYPES.byKey.Document ? options.docsById?.get(item.targetId as DocumentId) : undefined;
    const targetDocKind = targetDoc?.kind;
    if (options.docKinds?.length && (!targetDocKind || !options.docKinds.includes(targetDocKind))) {
      return false;
    }
    if (targetDocKind && options.excludeDocKinds?.includes(targetDocKind)) return false;
    const captureMeta = targetDoc
      ? extractCaptureSourceMeta(targetDoc.sourceMeta, targetDoc.sourceUrl)
      : null;
    const targetOriginGroup = captureMeta
      ? resolveCaptureOriginGroup(captureMeta.captureSource)
      : undefined;
    if (
      options.originGroups?.length &&
      (!targetOriginGroup || !options.originGroups.includes(targetOriginGroup))
    ) {
      return false;
    }
    if (targetOriginGroup && options.excludeOriginGroups?.includes(targetOriginGroup)) {
      return false;
    }
    if (!q) return true;
    return (
      item.targetTitle.toLowerCase().includes(q) ||
      item.quote.toLowerCase().includes(q) ||
      item.bodyMarkdown.toLowerCase().includes(q) ||
      item.authorName.toLowerCase().includes(q)
    );
  });
  return [...list].sort((a, b) => {
    if (a.isRead !== b.isRead) return a.isRead ? 1 : -1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}
