import {
  asSpaceId,
  getDocumentInboxSnoozedUntil,
  isDocumentInboxUnread,
  isInboxArchivedDocument,
  isInboxSnoozeActive,
  isSystemInternalDocument,
  type AdeThreadBinding,
  type AgentBriefingRunRecord,
  type AuditBatchId,
  type DocumentSummary,
  type SpaceId,
  type ThreadBindingId,
  type ThreadConflictItem,
} from "@inkade/core";
import {
  ATTENTION_QUIET_MS,
  ATTENTION_STALLED_MS,
  ATTENTION_STUCK_MS,
  collectBindingExceptions,
  collectBriefingRuns,
  collectInboxDocumentEntries,
  deriveBindingAttention,
} from "./inbox-engine-collectors.ts";

export const UNIFIED_INBOX_BUCKETS = ["exceptions", "digest", "clips", "snoozed"] as const;
export type UnifiedInboxBucket = (typeof UNIFIED_INBOX_BUCKETS)[number];
export type UnifiedInboxActiveBucket = Exclude<UnifiedInboxBucket, "snoozed">;

export type UnifiedInboxKind =
  | "blocking_question"
  | "conflict"
  | "failed"
  | "briefing_failed"
  | "completed"
  | "attention"
  | "digest"
  | "clip";

export type BindingAttentionReason = "stalled" | "stuck" | "quiet";

export interface BindingCompletionEvidence {
  readonly batchId: AuditBatchId;
  readonly summary: string | null;
  readonly at: string;
}

export interface BindingAttentionItem {
  readonly binding: AdeThreadBinding;
  readonly reason: BindingAttentionReason;
}

export { ATTENTION_QUIET_MS, ATTENTION_STALLED_MS, ATTENTION_STUCK_MS, deriveBindingAttention };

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
      readonly kind: "clip";
      readonly bucket: "clips";
      readonly priority: 4;
      readonly doc: DocumentSummary;
    });

export interface BuildUnifiedInboxOptions {
  readonly docs: readonly DocumentSummary[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly briefingRuns?: readonly AgentBriefingRunRecord[] | undefined;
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

  const digestedDocIds = new Set(
    active.filter((entry) => entry.kind === "digest").map((entry) => entry.doc.id),
  );
  const finalActive = active.filter(
    (entry) => entry.kind !== "completed" || !digestedDocIds.has(entry.binding.documentId),
  );

  sortInboxEntries(finalActive);
  sortInboxEntries(snoozed);

  let exceptions = 0;
  let digest = 0;
  let clips = 0;
  for (const item of finalActive) {
    if (item.bucket === "exceptions") exceptions += 1;
    else if (item.bucket === "digest") digest += 1;
    else clips += 1;
  }

  return {
    active: finalActive,
    snoozed,
    counts: { all: finalActive.length, exceptions, digest, clips, snoozed: snoozed.length },
  };
}

export function countUnifiedInboxActive(options: BuildUnifiedInboxOptions): number {
  return buildUnifiedInboxEntries(options).active.length;
}

export function countUnifiedInboxBadge(options: BuildUnifiedInboxOptions): number {
  return buildUnifiedInboxEntries(options).counts.exceptions;
}
