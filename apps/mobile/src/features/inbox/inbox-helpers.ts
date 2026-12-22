import {
  ADE_THREAD_STATUSES,
  BRIEFING_RUN_STATUSES,
  computeTomorrowMorningIso,
  CORE_ENTITY_TYPES,
  detectBindingConflicts,
  DOCUMENT_KINDS,
  extractSourceDomain,
  getDocumentInboxSnoozedUntil,
  INBOX_FEED_KINDS,
  isDocumentInboxUnread,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  isSelfAuthoredInboxComment,
  isSystemInternalDocument,
  projectInboxDocuments,
  resolveInboxSpaceId,
  type AdeThreadBinding,
  type AgentBriefingRunRecord,
  type AuditBatchDigestSummary,
  type AuditBatchId,
  type DocumentSummary,
  type FilterEligibleInboxDocumentsOptions,
  type InboxDocumentProjectionItem,
  type InboxFeedCommentReplyItem,
  type InboxFeedItem,
  type InboxFeedResponse,
  type SpaceId,
  type ThreadConflictItem,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import { formatDocumentExcerptPreview } from "../../components/native/native-primitive-helpers.ts";
import { hasPendingActionableApproval } from "../../components/threads/threads-helpers.ts";

export {
  computeTomorrowMorningIso,
  formatDocumentExcerptPreview as formatInboxExcerptPreview,
  getDocumentInboxSnoozedUntil,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  resolveInboxSpaceId,
};

export type MobileInboxSegment = "clips" | "pending" | "snoozed";
export type MobileInboxBucket = MobileInboxSegment;

const INTERNAL_ID_PATTERN =
  /^(?:doc|tsk|prj|spc|thr|usr|tok|mut|cmt|bat|apr|brf|nod|ws|bjob|viw|obj|blb|ent)_[A-Za-z0-9_-]{3,}$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLikelyInternalInboxId(value: string | null | undefined): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return INTERNAL_ID_PATTERN.test(trimmed) || UUID_PATTERN.test(trimmed);
}

export function formatInboxHumanLabel(
  raw: string | null | undefined,
  fallback: string,
): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed || isLikelyInternalInboxId(trimmed)) return fallback;
  return trimmed;
}
export type MobileInboxItem = InboxDocumentProjectionItem<DocumentSummary>;
export type BuildMobileInboxOptions = FilterEligibleInboxDocumentsOptions;

export type MobileInboxPendingKind =
  | "approval"
  | "conflict"
  | "failed_binding"
  | "briefing_failed"
  | "digest"
  | "comment_reply";

interface MobileInboxEntryBase {
  readonly id: string;
  readonly kind: MobileInboxPendingKind | "clip";
  readonly bucket: MobileInboxBucket;
  readonly priority: number;
  readonly sortAt: string;
  readonly unread: boolean;
  readonly snoozedUntil: string | null;
}

export interface MobileInboxApprovalEntry extends MobileInboxEntryBase {
  readonly kind: "approval";
  readonly binding: AdeThreadBinding;
}

export interface MobileInboxConflictEntry extends MobileInboxEntryBase {
  readonly kind: "conflict";
  readonly origin: "sync" | "thread";
  readonly conflict: ThreadConflictItem | null;
  readonly mutation: OutboxMutationRecord | null;
  readonly title: string;
  readonly subtitle: string;
}

export interface MobileInboxFailedBindingEntry extends MobileInboxEntryBase {
  readonly kind: "failed_binding";
  readonly binding: AdeThreadBinding;
  readonly title: string;
  readonly subtitle: string;
}

export interface MobileInboxBriefingFailureEntry extends MobileInboxEntryBase {
  readonly kind: "briefing_failed";
  readonly briefingRun: AgentBriefingRunRecord;
  readonly title: string;
  readonly subtitle: string;
}

export interface MobileInboxDigestEntry extends MobileInboxEntryBase {
  readonly kind: "digest";
  readonly doc: DocumentSummary;
  readonly batchId: AuditBatchId | null;
  readonly batchSummary: string | null;
}

export interface MobileInboxCommentReplyEntry extends MobileInboxEntryBase {
  readonly kind: "comment_reply";
  readonly reply: InboxFeedCommentReplyItem;
  readonly title: string;
  readonly subtitle: string;
}

export interface MobileInboxClipEntry extends MobileInboxEntryBase {
  readonly kind: "clip";
  readonly doc: DocumentSummary;
  readonly item: MobileInboxItem;
}

export type MobileInboxPendingEntry =
  | MobileInboxApprovalEntry
  | MobileInboxConflictEntry
  | MobileInboxFailedBindingEntry
  | MobileInboxBriefingFailureEntry
  | MobileInboxDigestEntry
  | MobileInboxCommentReplyEntry;

export type MobileInboxEntry = MobileInboxPendingEntry | MobileInboxClipEntry;

export interface MobileInboxCounts {
  readonly pending: number;
  readonly clips: number;
  readonly snoozed: number;
  readonly exceptions: number;
  readonly digest: number;
  readonly commentReplies: number;
}

export interface MobileUnifiedInbox {
  readonly pending: readonly MobileInboxPendingEntry[];
  readonly clips: readonly MobileInboxClipEntry[];
  readonly snoozed: readonly MobileInboxEntry[];
  readonly counts: MobileInboxCounts;
}

export interface BuildMobileUnifiedInboxOptions {
  readonly docs: readonly DocumentSummary[];
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly briefingRuns?: readonly AgentBriefingRunRecord[] | undefined;
  readonly commentReplies?: readonly InboxFeedCommentReplyItem[] | undefined;
  readonly syncConflicts?: readonly OutboxMutationRecord[] | undefined;
  readonly auditBatches?: readonly AuditBatchDigestSummary[] | undefined;
  readonly recentApprovalIds?: ReadonlySet<string> | undefined;
  readonly inboxSpaceId?: SpaceId | undefined;
  readonly viewerUserId?: string | null | undefined;
  readonly nowMs?: number | undefined;
}

interface InboxBatchMetadata {
  readonly batchId: AuditBatchId;
  readonly summary: string | null;
  readonly createdAt: string;
}

/**
 * Builds and sorts active mobile Inbox items using `@inkade/core`'s canonical Inbox projection.
 */
export function buildMobileInboxItems(
  docs: readonly DocumentSummary[],
  options: BuildMobileInboxOptions = {},
): readonly MobileInboxItem[] {
  return projectInboxDocuments(docs, options);
}

function toInboxProjectionItem(doc: DocumentSummary): MobileInboxItem {
  return {
    doc,
    isClip: doc.kind === DOCUMENT_KINDS.byKey.Clip,
    isUnread: isDocumentInboxUnread(doc),
    sourceHost: extractSourceDomain(doc.sourceUrl),
  };
}

function hasDocumentValue(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

function getBindingDocumentId(binding: AdeThreadBinding): string | null {
  return binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document ? binding.target.entityId : null;
}

function getConflictDocumentId(conflict: ThreadConflictItem): string | null {
  return conflict.target.entityType === CORE_ENTITY_TYPES.byKey.Document ? conflict.target.entityId : null;
}

function collectLatestAuditBatches(
  auditBatches: readonly AuditBatchDigestSummary[],
): ReadonlyMap<string, InboxBatchMetadata> {
  const byDoc = new Map<string, InboxBatchMetadata>();
  for (const batch of auditBatches) {
    for (const target of batch.targets) {
      if (target.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
      const existing = byDoc.get(target.entityId);
      if (!existing || batch.createdAt > existing.createdAt) {
        byDoc.set(target.entityId, {
          batchId: batch.batchId,
          summary: batch.summary,
          createdAt: batch.createdAt,
        });
      }
    }
  }
  return byDoc;
}

function resolveLatestBatchMetadata(input: {
  readonly docId: string;
  readonly latestAuditBatchByDoc: ReadonlyMap<string, InboxBatchMetadata>;
  readonly succeededBriefingBatchByDoc: ReadonlyMap<string, InboxBatchMetadata>;
}): InboxBatchMetadata | null {
  let latest = input.latestAuditBatchByDoc.get(input.docId) ?? null;
  const briefing = input.succeededBriefingBatchByDoc.get(input.docId);
  if (briefing && (!latest || briefing.createdAt > latest.createdAt)) {
    latest = briefing;
  }
  return latest;
}

function collectSucceededBriefingBatches(
  runs: readonly AgentBriefingRunRecord[],
): ReadonlyMap<string, InboxBatchMetadata> {
  const map = new Map<string, InboxBatchMetadata>();
  for (const run of runs) {
    if (run.status !== BRIEFING_RUN_STATUSES.byKey.Succeeded || !run.documentId || !run.batchId) continue;
    const createdAt = run.finishedAt ?? run.startedAt;
    const existing = map.get(run.documentId);
    if (!existing || createdAt > existing.createdAt) {
      map.set(run.documentId, {
        batchId: run.batchId,
        summary: run.summary ?? run.jobName,
        createdAt,
      });
    }
  }
  return map;
}

function collectApprovalEntry(
  binding: AdeThreadBinding,
  recentApprovalIds: ReadonlySet<string> | undefined,
  nowIso: string,
): MobileInboxApprovalEntry | null {
  const approval = binding.pendingApproval;
  if (!approval) return null;
  if (binding.status === ADE_THREAD_STATUSES.byKey.Archived || binding.status === ADE_THREAD_STATUSES.byKey.Failed) return null;
  const undecided = approval.decision == null;
  const recentlyDecided = Boolean(approval.decision && recentApprovalIds?.has(binding.id));
  if (!undecided && !recentlyDecided) return null;
  return {
    id: `apr:${binding.id}`,
    kind: "approval",
    bucket: "pending",
    priority: 0,
    sortAt: binding.lastSyncedAt || binding.createdAt || nowIso,
    unread: true,
    snoozedUntil: null,
    binding,
  };
}

function collectFailedBindingEntry(
  binding: AdeThreadBinding,
  docsById: ReadonlyMap<string, DocumentSummary>,
  nowIso: string,
): MobileInboxFailedBindingEntry | null {
  if (binding.status !== ADE_THREAD_STATUSES.byKey.Failed) return null;
  const targetDocId = getBindingDocumentId(binding);
  const targetDoc = targetDocId ? docsById.get(targetDocId) : undefined;
  const targetTitle = targetDoc?.title || binding.targetTitle;
  return {
    id: `fail:${binding.id}`,
    kind: "failed_binding",
    bucket: "pending",
    priority: 2,
    sortAt: binding.lastSyncedAt || binding.createdAt || nowIso,
    unread: true,
    snoozedUntil: null,
    binding,
    title: formatInboxHumanLabel(binding.title || targetTitle, binding.adeKind),
    subtitle: formatInboxHumanLabel(binding.lastSummary || targetTitle, binding.adeKind),
  };
}

function collectThreadConflictEntry(
  conflict: ThreadConflictItem,
  docsById: ReadonlyMap<string, DocumentSummary>,
): MobileInboxConflictEntry {
  const targetDocId = getConflictDocumentId(conflict);
  const targetDoc = targetDocId ? docsById.get(targetDocId) : undefined;
  const bindingTitle = conflict.bindings.find((binding) => binding.targetTitle?.trim())?.targetTitle;
  const latestAt = conflict.bindings.reduce(
    (max, binding) => (binding.lastSyncedAt > max ? binding.lastSyncedAt : max),
    "",
  );
  return {
    id: `cfl:${conflict.entityKey}:${conflict.nodeId ?? conflict.scope}`,
    kind: "conflict",
    bucket: "pending",
    priority: 1,
    sortAt: latestAt,
    unread: true,
    snoozedUntil: null,
    origin: "thread",
    conflict,
    mutation: null,
    title: formatInboxHumanLabel(targetDoc?.title || bindingTitle?.trim(), conflict.reason),
    subtitle: conflict.reason,
  };
}

function collectSyncConflictEntry(
  mutation: OutboxMutationRecord,
  docsById: ReadonlyMap<string, DocumentSummary>,
): MobileInboxConflictEntry {
  const detail = mutation.conflictDetail;
  const targetDoc = detail?.entityId ? docsById.get(detail.entityId) : undefined;
  let fallbackReason = "";
  if (detail?.reason) fallbackReason = detail.reason;
  else if (mutation.lastErrorMessage) fallbackReason = mutation.lastErrorMessage;
  return {
    id: `sync:${mutation.mutationId}`,
    kind: "conflict",
    bucket: "pending",
    priority: 1,
    sortAt: detail?.detectedAt ?? mutation.updatedAt,
    unread: true,
    snoozedUntil: null,
    origin: "sync",
    conflict: null,
    mutation,
    title: formatInboxHumanLabel(targetDoc?.title, fallbackReason),
    subtitle: fallbackReason,
  };
}

function collectBriefingFailureEntry(
  run: AgentBriefingRunRecord,
): MobileInboxBriefingFailureEntry | null {
  if (run.status !== BRIEFING_RUN_STATUSES.byKey.Failed || run.dismissedAt !== null) return null;
  return {
    id: `brf:${run.id}`,
    kind: "briefing_failed",
    bucket: "pending",
    priority: 2,
    sortAt: run.finishedAt ?? run.startedAt,
    unread: true,
    snoozedUntil: null,
    briefingRun: run,
    title: run.jobName,
    subtitle: run.errorMessage ?? "",
  };
}

function compareInboxEntries(a: MobileInboxEntry, b: MobileInboxEntry): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  const sortCompare = b.sortAt.localeCompare(a.sortAt);
  if (sortCompare !== 0) return sortCompare;
  return a.id.localeCompare(b.id);
}

function sortInboxEntries<T extends MobileInboxEntry>(entries: T[]): readonly T[] {
  return entries.sort(compareInboxEntries);
}

function collectDocumentEntries(input: {
  readonly docs: readonly DocumentSummary[];
  readonly inboxSpaceId: SpaceId | undefined;
  readonly nowMs: number;
  readonly latestAuditBatchByDoc: ReadonlyMap<string, InboxBatchMetadata>;
  readonly succeededBriefingBatchByDoc: ReadonlyMap<string, InboxBatchMetadata>;
}): {
  readonly pending: MobileInboxDigestEntry[];
  readonly clips: MobileInboxClipEntry[];
  readonly snoozed: MobileInboxEntry[];
} {
  const pending: MobileInboxDigestEntry[] = [];
  const clips: MobileInboxClipEntry[] = [];
  const snoozed: MobileInboxEntry[] = [];
  const digestDocIds = new Set<string>();

  for (const doc of input.docs) {
    if (isSystemInternalDocument(doc) || !doc.unreadAgentUpdate || hasDocumentValue(doc.trashedAt)) {
      continue;
    }
    digestDocIds.add(doc.id);
    const rawSnooze = getDocumentInboxSnoozedUntil(doc);
    const activeSnooze = isInboxSnoozeActive(rawSnooze, input.nowMs);
    const batch = resolveLatestBatchMetadata({
      docId: doc.id,
      latestAuditBatchByDoc: input.latestAuditBatchByDoc,
      succeededBriefingBatchByDoc: input.succeededBriefingBatchByDoc,
    });
    const entry: MobileInboxDigestEntry = {
      id: `rev:${doc.id}`,
      kind: "digest",
      bucket: activeSnooze ? "snoozed" : "pending",
      priority: 3,
      sortAt: doc.updatedAt,
      unread: true,
      snoozedUntil: activeSnooze ? rawSnooze : null,
      doc,
      batchId: batch?.batchId ?? null,
      batchSummary: batch?.summary ?? null,
    };
    if (activeSnooze) snoozed.push(entry);
    else pending.push(entry);
  }

  const activeProjected = projectInboxDocuments(input.docs, {
    inboxSpaceId: input.inboxSpaceId,
    nowMs: input.nowMs,
  });
  const emittedClipIds = new Set<string>();
  for (const item of activeProjected) {
    if (digestDocIds.has(item.doc.id)) continue;
    if (item.doc.spaceId !== input.inboxSpaceId && item.doc.kind !== DOCUMENT_KINDS.byKey.Clip) continue;
    emittedClipIds.add(item.doc.id);
    clips.push({
      id: `clip:${item.doc.id}`,
      kind: "clip",
      bucket: "clips",
      priority: 4,
      sortAt: item.doc.updatedAt,
      unread: item.isUnread,
      snoozedUntil: null,
      doc: item.doc,
      item,
    });
  }

  for (const doc of input.docs) {
    if (digestDocIds.has(doc.id) || emittedClipIds.has(doc.id)) continue;
    const rawSnooze = getDocumentInboxSnoozedUntil(doc);
    if (!rawSnooze || !isInboxSnoozeActive(rawSnooze, input.nowMs)) continue;
    const snoozeEndMs = Date.parse(rawSnooze);
    if (!Number.isFinite(snoozeEndMs)) continue;
    if (!isInboxEligibleDocument(doc, input.inboxSpaceId, snoozeEndMs + 1)) continue;
    if (doc.spaceId !== input.inboxSpaceId && doc.kind !== DOCUMENT_KINDS.byKey.Clip) continue;
    snoozed.push({
      id: `clip:${doc.id}`,
      kind: "clip",
      bucket: "snoozed",
      priority: 4,
      sortAt: doc.updatedAt,
      unread: isDocumentInboxUnread(doc),
      snoozedUntil: rawSnooze,
      doc,
      item: toInboxProjectionItem(doc),
    });
  }

  return { pending, clips, snoozed };
}

/**
 * Builds the unified four-segment mobile Inbox: pending ADE/sync exceptions + Agent digests +
 * comment replies, clips, and snoozed items. Mirrors Web `inbox-engine.ts` bucket semantics.
 */
export function buildMobileUnifiedInbox(
  options: BuildMobileUnifiedInboxOptions,
): MobileUnifiedInbox {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const docs = options.docs.filter((doc) => !isSystemInternalDocument(doc));
  const docsById = new Map<string, DocumentSummary>(docs.map((doc) => [doc.id, doc]));
  const bindings = options.bindings ?? [];
  const briefingRuns = options.briefingRuns ?? [];
  const recentApprovalIds = options.recentApprovalIds;
  const pending: MobileInboxPendingEntry[] = [];
  const claimedBindingIds = new Set<string>();

  for (const binding of bindings) {
    const approval = collectApprovalEntry(binding, recentApprovalIds, nowIso);
    if (!approval) continue;
    claimedBindingIds.add(binding.id);
    pending.push(approval);
  }

  for (const conflict of detectBindingConflicts(bindings)) {
    for (const binding of conflict.bindings) claimedBindingIds.add(binding.id);
    pending.push(collectThreadConflictEntry(conflict, docsById));
  }

  for (const mutation of options.syncConflicts ?? []) {
    pending.push(collectSyncConflictEntry(mutation, docsById));
  }

  for (const binding of bindings) {
    if (claimedBindingIds.has(binding.id)) continue;
    const failed = collectFailedBindingEntry(binding, docsById, nowIso);
    if (failed) pending.push(failed);
  }

  for (const run of briefingRuns) {
    const failure = collectBriefingFailureEntry(run);
    if (failure) pending.push(failure);
  }

  const latestAuditBatchByDoc = collectLatestAuditBatches(options.auditBatches ?? []);
  const succeededBriefingBatchByDoc = collectSucceededBriefingBatches(briefingRuns);
  const documentEntries = collectDocumentEntries({
    docs,
    inboxSpaceId: options.inboxSpaceId,
    nowMs,
    latestAuditBatchByDoc,
    succeededBriefingBatchByDoc,
  });
  pending.push(...documentEntries.pending);

  for (const reply of options.commentReplies ?? []) {
    if (isSelfAuthoredInboxComment(reply, options.viewerUserId)) continue;
    pending.push({
      id: `cmt:${reply.id}`,
      kind: "comment_reply",
      bucket: "pending",
      priority: 3,
      sortAt: reply.updatedAt,
      unread: !reply.isRead,
      snoozedUntil: null,
      reply,
      title: formatInboxHumanLabel(reply.targetTitle, formatInboxHumanLabel(reply.authorName, "")),
      subtitle: reply.bodyMarkdown.trim() || reply.quote,
    });
  }

  const sortedPending = sortInboxEntries(pending);
  const sortedClips = sortInboxEntries(documentEntries.clips);
  const sortedSnoozed = sortInboxEntries(documentEntries.snoozed);

  let exceptions = 0;
  let digest = 0;
  let commentReplies = 0;
  for (const entry of sortedPending) {
    if (entry.kind === "digest") digest += 1;
    else if (entry.kind === "comment_reply") commentReplies += 1;
    else exceptions += 1;
  }

  return {
    pending: sortedPending,
    clips: sortedClips,
    snoozed: sortedSnoozed,
    counts: {
      pending: sortedPending.length,
      clips: sortedClips.length,
      snoozed: sortedSnoozed.length,
      exceptions,
      digest,
      commentReplies,
    },
  };
}

export function countMobileInboxPending(
  options: Omit<BuildMobileUnifiedInboxOptions, "inboxSpaceId" | "auditBatches">,
): number {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const bindings = options.bindings ?? [];
  const claimedBindingIds = new Set<string>();
  let count = 0;

  for (const binding of bindings) {
    if (!collectApprovalEntry(binding, options.recentApprovalIds, nowIso)) continue;
    claimedBindingIds.add(binding.id);
    count += 1;
  }

  for (const conflict of detectBindingConflicts(bindings)) {
    for (const binding of conflict.bindings) claimedBindingIds.add(binding.id);
    count += 1;
  }

  count += options.syncConflicts?.length ?? 0;

  for (const binding of bindings) {
    if (!claimedBindingIds.has(binding.id) && binding.status === ADE_THREAD_STATUSES.byKey.Failed) {
      count += 1;
    }
  }

  for (const run of options.briefingRuns ?? []) {
    if (run.status === BRIEFING_RUN_STATUSES.byKey.Failed && run.dismissedAt === null) {
      count += 1;
    }
  }

  for (const doc of options.docs) {
    if (isSystemInternalDocument(doc) || !doc.unreadAgentUpdate || hasDocumentValue(doc.trashedAt)) {
      continue;
    }
    if (!isInboxSnoozeActive(getDocumentInboxSnoozedUntil(doc), nowMs)) {
      count += 1;
    }
  }

  for (const reply of options.commentReplies ?? []) {
    if (!isSelfAuthoredInboxComment(reply, options.viewerUserId)) {
      count += 1;
    }
  }
  return count;
}

export function mergeMobileInboxDocs(
  docs: readonly DocumentSummary[],
  feedDocs: readonly DocumentSummary[],
): readonly DocumentSummary[] {
  const byId = new Map<string, DocumentSummary>();
  for (const doc of docs) {
    if (!byId.has(doc.id)) byId.set(doc.id, doc);
  }
  for (const doc of feedDocs) {
    if (!byId.has(doc.id)) byId.set(doc.id, doc);
  }
  return [...byId.values()];
}

/**
 * Filters unified Inbox entries for the active segmented control tab.
 */
export function filterInboxItemsBySegment(
  entries: readonly MobileInboxEntry[],
  segment: MobileInboxSegment,
): readonly MobileInboxEntry[] {
  return entries.filter((entry) => entry.bucket === segment);
}

/** Splits `/api/v1/inbox/feed` payload into document summaries and `comment_reply` items. */
export function extractMobileInboxFeed(
  feed: InboxFeedResponse | null | undefined,
): {
  readonly docs: readonly DocumentSummary[];
  readonly commentReplies: readonly InboxFeedCommentReplyItem[];
} {
  const items: readonly InboxFeedItem[] = feed?.items ?? [];
  if (items.length === 0) return { docs: [], commentReplies: [] };
  const docsById = new Map<string, DocumentSummary>();
  const commentReplies: InboxFeedCommentReplyItem[] = [];
  for (const item of items) {
    if (item.kind === INBOX_FEED_KINDS.byKey.CommentReply) {
      commentReplies.push(item);
      continue;
    }
    if ((item.kind === INBOX_FEED_KINDS.byKey.Triage || item.kind === INBOX_FEED_KINDS.byKey.AgentUpdate) && !docsById.has(item.document.id)) {
      docsById.set(item.document.id, item.document);
    }
  }
  return { docs: [...docsById.values()], commentReplies };
}

const SNOOZE_TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getSnoozeTimeFormatter(locale: string): Intl.DateTimeFormat {
  const key = locale || "";
  const cached = SNOOZE_TIME_FORMATTERS.get(key);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat(locale || undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  SNOOZE_TIME_FORMATTERS.set(key, formatter);
  return formatter;
}

/** Formats an ISO snooze wake deadline with the active locale for the `已延后` bucket. */
export function formatInboxSnoozeWakeTime(iso: string, locale: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  try {
    return getSnoozeTimeFormatter(locale).format(parsed);
  } catch {
    // intentional-fallback: invalid locale configuration should never hide the wake deadline
    return iso;
  }
}

export interface ThreadAttentionCounts {
  readonly waiting: number;
  readonly failed: number;
  readonly total: number;
}

export interface ThreadAlertPresentation {
  readonly tone: "waiting" | "failed" | "mixed";
  readonly backgroundColor: "warningSubtle" | "destructiveSubtle";
  readonly accentColor: "warning" | "destructive";
  readonly messageKey:
    | "mobile.tabs.threadAlertWaiting"
    | "mobile.tabs.threadAlertFailed"
    | "mobile.tabs.threadAlertWaitingAndFailed";
}

export function resolveThreadAlertPresentation(
  attention: ThreadAttentionCounts,
): ThreadAlertPresentation {
  const hasWaiting = attention.waiting > 0;
  const hasFailed = attention.failed > 0;
  if (hasFailed && hasWaiting) {
    return {
      tone: "mixed",
      backgroundColor: "destructiveSubtle",
      accentColor: "destructive",
      messageKey: "mobile.tabs.threadAlertWaitingAndFailed",
    };
  }
  if (hasFailed) {
    return {
      tone: "failed",
      backgroundColor: "destructiveSubtle",
      accentColor: "destructive",
      messageKey: "mobile.tabs.threadAlertFailed",
    };
  }
  return {
    tone: "waiting",
    backgroundColor: "warningSubtle",
    accentColor: "warning",
    messageKey: "mobile.tabs.threadAlertWaiting",
  };
}

/**
 * Computes the total live badge count for the Inbox tab (triage queue + sync conflicts/dead
 * letters + agent thread attention items that would otherwise lose their dedicated tab badge).
 */
export function computeInboxBadgeCount(
  items: readonly unknown[],
  conflictCount: number,
  deadLetterCount: number,
  threadAttentionCount = 0,
): number {
  return (
    items.length +
    Math.max(0, conflictCount) +
    Math.max(0, deadLetterCount) +
    Math.max(0, threadAttentionCount)
  );
}

/**
 * Counts agent threads currently waiting on human input or pending approval decision.
 */
export function countWaitingThreads(bindings: readonly AdeThreadBinding[]): number {
  let count = 0;
  for (const binding of bindings) {
    if (binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput || hasPendingActionableApproval(binding)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Counts agent threads that need human attention: waiting input / pending approval plus failed
 * runs. Failed bindings are counted exactly once so removing the Threads tab never drops alerts.
 */
export function countThreadAttention(bindings: readonly AdeThreadBinding[]): ThreadAttentionCounts {
  let waiting = 0;
  let failed = 0;
  for (const binding of bindings) {
    if (binding.status === ADE_THREAD_STATUSES.byKey.Failed) {
      failed += 1;
      continue;
    }
    if (binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput || hasPendingActionableApproval(binding)) {
      waiting += 1;
    }
  }
  return { waiting, failed, total: waiting + failed };
}

/**
 * Formats a tab bar badge value cleanly (`undefined` when 0, `"99+"` above 99).
 */
export function formatTabBadge(count: number): string | number | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  if (count > 99) return "99+";
  return Math.floor(count);
}

export type InboxRowMetaSignalKey = "source" | "space" | "time" | "kind";

export interface InboxRowMetaDescriptor {
  readonly key: InboxRowMetaSignalKey;
  readonly label: string;
  readonly tone: "default" | "accent";
}

/**
 * Builds concise Things 3-density metadata items for an Inbox triage row:
 * - When `isUnread` is true (leading unread dot visible), omits any redundant "Unread" text label
 *   so leading dot + metadata stay strictly `<= 3` visual signals.
 * - When `isUnread` is false, appends the document kind label for up to 3 total signals.
 */
export function buildInboxRowMetaDescriptors(input: {
  readonly isUnread: boolean;
  readonly sourceHost: string | null;
  readonly spaceName: string | undefined;
  readonly relativeTime: string;
  readonly kindLabel: string;
}): readonly InboxRowMetaDescriptor[] {
  const meta: InboxRowMetaDescriptor[] = [];

  if (input.sourceHost) {
    meta.push({ key: "source", label: input.sourceHost, tone: "accent" });
  } else if (input.spaceName) {
    meta.push({ key: "space", label: input.spaceName, tone: "default" });
  }

  meta.push({ key: "time", label: input.relativeTime, tone: "default" });

  if (!input.isUnread) {
    meta.push({ key: "kind", label: input.kindLabel, tone: "default" });
  }

  return meta.slice(0, input.isUnread ? 2 : 3);
}

const MOBILE_BRIEFING_ERROR_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly key:
    | "errors.tokenRevoked"
    | "errors.unauthorized"
    | "errors.forbidden"
    | "errors.notFound"
    | "errors.rateLimited"
    | "errors.timeout"
    | "errors.conflict"
    | "errors.validationError"
    | "errors.networkError"
    | "errors.internalError";
}> = [
  { pattern: /\btoken\b.*(?:revoked|expired)|revoked token/i, key: "errors.tokenRevoked" },
  { pattern: /\b401\b|unauthorized|invalid api key|authentication required/i, key: "errors.unauthorized" },
  {
    pattern: /\b403\b|forbidden|permission denied|insufficient scope|scope violation|access denied/i,
    key: "errors.forbidden",
  },
  { pattern: /\b404\b|not found/i, key: "errors.notFound" },
  { pattern: /\b429\b|rate[- ]?limit|too many requests|quota exceeded/i, key: "errors.rateLimited" },
  { pattern: /\b408\b|\b504\b|timed out|timeout|aborted/i, key: "errors.timeout" },
  { pattern: /\b409\b|conflict/i, key: "errors.conflict" },
  {
    pattern: /\b400\b|\b422\b|validation error|invalid request|bad request/i,
    key: "errors.validationError",
  },
  {
    pattern: /econnrefused|enotfound|econnreset|network ?error|failed to fetch|fetch failed|socket hang up/i,
    key: "errors.networkError",
  },
  {
    pattern: /\b50[023]\b|internal server error|service unavailable|bad gateway|empty response/i,
    key: "errors.internalError",
  },
];

/**
 * Translates raw briefing error codes/messages into localized user-facing text and
 * falls back cleanly without leaking raw stack traces or unlocalized server errors.
 */
export function formatMobileBriefingError(
  errorMessage: string | null | undefined,
  fallback: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const raw = errorMessage?.trim() ?? "";
  if (!raw) return fallback;
  for (const rule of MOBILE_BRIEFING_ERROR_PATTERNS) {
    if (rule.pattern.test(raw)) {
      return t(rule.key);
    }
  }
  return fallback;
}
