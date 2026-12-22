import { isSystemInternalDocument } from "../document-text.ts";
import { COMMENT_AUTHOR_TYPES, DOCUMENT_KINDS, type CommentAuthorType } from "../domain-constants-pure.ts";
import { DEFAULT_SPACE_SLUGS, type SpaceId } from "../ids-pure.ts";
import type { DocumentSummary, Space } from "../types/index.ts";
import { extractSourceDomain } from "../utils/url.ts";

export type InboxEligibleDocumentInput = Pick<
  DocumentSummary,
  "visibility" | "spaceId" | "kind" | "trashedAt" | "triage" | "unreadAgentUpdate"
>;

export interface FilterEligibleInboxDocumentsOptions {
  readonly inboxSpaceId?: SpaceId | undefined;
  readonly nowMs?: number | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly staleOnly?: boolean | undefined;
  readonly staleWindowMs?: number | undefined;
}

/** Default stale age threshold for Inbox documents: 14 days (336 hours). */
export const INBOX_STALE_DAYS = 14;
export const INBOX_STALE_WINDOW_MS = INBOX_STALE_DAYS * 24 * 60 * 60 * 1000;

export interface InboxDocumentProjectionItem<TDoc extends DocumentSummary = DocumentSummary> {
  readonly doc: TDoc;
  readonly isClip: boolean;
  readonly isUnread: boolean;
  readonly sourceHost: string | null;
}

function compareLexicalAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareLexicalDesc(a: string, b: string): number {
  if (a > b) return -1;
  if (a < b) return 1;
  return 0;
}

/**
 * Finds the workspace's canonical active Inbox Space ID by slug (`"inbox"`).
 */
export function resolveInboxSpaceId(
  spaces: readonly Pick<Space, "id" | "slug" | "archivedAt">[],
): SpaceId | undefined {
  return spaces.find((space) => !space.archivedAt && space.slug === DEFAULT_SPACE_SLUGS.inbox)?.id;
}

/**
 * Returns true when a document was explicitly triaged/archived out of Inbox.
 */
export function isInboxArchivedDocument(doc: Pick<DocumentSummary, "triage">): boolean {
  return doc.triage?.archived === true;
}

/**
 * Reads the trimmed ISO snooze deadline stored on a document's triage state, or `null`.
 */
export function getDocumentInboxSnoozedUntil(doc: Pick<DocumentSummary, "triage">): string | null {
  const raw = doc.triage?.snoozedUntil;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Returns true when an ISO snooze deadline is strictly in the future relative to `nowMs`.
 */
export function isInboxSnoozeActive(
  snoozedUntil: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (typeof snoozedUntil !== "string") return false;
  const trimmed = snoozedUntil.trim();
  if (!trimmed) return false;
  const parsedMs = Date.parse(trimmed);
  return Number.isFinite(parsedMs) && parsedMs > nowMs;
}

/**
 * Returns true when a document has an unread agent update or was manually marked unread in Inbox.
 */
export function isDocumentInboxUnread(
  doc: Pick<DocumentSummary, "unreadAgentUpdate" | "triage">,
): boolean {
  return doc.unreadAgentUpdate === true || doc.triage?.markedUnread === true;
}

/**
 * Computes tomorrow morning (default 09:00 local time) as an ISO-8601 timestamp for 1-tap snooze.
 */
export function computeTomorrowMorningIso(now: Date = new Date(), hourLocal = 9): string {
  const safeHour = Number.isFinite(hourLocal)
    ? Math.max(0, Math.min(23, Math.floor(hourLocal)))
    : 9;
  const next = new Date(now.getTime());
  next.setDate(next.getDate() + 1);
  next.setHours(safeHour, 0, 0, 0);
  return next.toISOString();
}

/**
 * Returns true when a document was last updated strictly earlier than `nowMs - staleWindowMs`
 * (default 14 days / 336 hours). Exact boundary (`updatedAt === nowMs - 336h`) is not stale.
 */
export function isInboxDocumentStale(
  doc: Pick<DocumentSummary, "updatedAt">,
  nowMs: number = Date.now(),
  staleWindowMs: number = INBOX_STALE_WINDOW_MS,
): boolean {
  const updatedMs = Date.parse(doc.updatedAt);
  if (!Number.isFinite(updatedMs)) return false;
  return updatedMs < nowMs - staleWindowMs;
}

/**
 * Determines whether a document belongs in the active Inbox triage queue across Web and Mobile.
 * Excludes system-internal docs, trashed docs, archived triage items, and actively snoozed items.
 */
export function isInboxEligibleDocument(
  doc: InboxEligibleDocumentInput,
  inboxSpaceId: SpaceId | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (isSystemInternalDocument(doc)) return false;
  if (typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) return false;
  if (isInboxArchivedDocument(doc)) return false;
  if (isInboxSnoozeActive(doc.triage?.snoozedUntil, nowMs)) return false;

  const inInboxSpace = inboxSpaceId !== undefined && doc.spaceId === inboxSpaceId;
  const isClip = doc.kind === DOCUMENT_KINDS.byKey.Clip;
  const isUnread = isDocumentInboxUnread(doc);
  return inInboxSpace || isClip || isUnread;
}

/**
 * Filters and deterministically orders active Inbox triage documents
 * (unread first, then most recently updated, tie-breaking by ID ascending).
 */
export function projectInboxDocuments<TDoc extends DocumentSummary>(
  docs: readonly TDoc[],
  options: FilterEligibleInboxDocumentsOptions = {},
): readonly InboxDocumentProjectionItem<TDoc>[] {
  const nowMs = options.nowMs ?? Date.now();
  const items: InboxDocumentProjectionItem<TDoc>[] = [];

  for (const doc of docs) {
    if (!isInboxEligibleDocument(doc, options.inboxSpaceId, nowMs)) {
      continue;
    }
    if (options.spaceId !== undefined && doc.spaceId !== options.spaceId) {
      continue;
    }
    if (options.staleOnly === true && !isInboxDocumentStale(doc, nowMs, options.staleWindowMs)) {
      continue;
    }
    items.push({
      doc,
      isClip: doc.kind === DOCUMENT_KINDS.byKey.Clip,
      isUnread: isDocumentInboxUnread(doc),
      sourceHost: extractSourceDomain(doc.sourceUrl),
    });
  }

  return items.sort((a, b) => {
    if (a.isUnread !== b.isUnread) {
      return a.isUnread ? -1 : 1;
    }
    const updatedCmp = compareLexicalDesc(a.doc.updatedAt, b.doc.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    return compareLexicalAsc(a.doc.id, b.doc.id);
  });
}

export type InboxActionableKind = "capture" | "decision" | "exception";

export interface InboxActionableEntry {
  readonly key: string;
  readonly kind: InboxActionableKind;
  readonly archived?: boolean | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly needsAction?: boolean | undefined;
  readonly running?: boolean | undefined;
}

export interface InboxActionCountSummary {
  readonly actionableCount: number;
  readonly captureCount: number;
  readonly decisionCount: number;
  readonly exceptionCount: number;
  readonly snoozedCount: number;
}

const ACTIONABLE_KIND_PRIORITY: Readonly<Record<InboxActionableKind, number>> = {
  capture: 1,
  decision: 2,
  exception: 3,
};

/**
 * Computes the deduplicated union of active, non-snoozed, actionable Inbox items across
 * captures, decisions/blockers, and exceptions. Running items never inflate urgency counts.
 */
export function computeInboxActionCount(
  entries: readonly InboxActionableEntry[],
  nowMs: number = Date.now(),
): InboxActionCountSummary {
  const merged = new Map<
    string,
    {
      kind: InboxActionableKind;
      archived: boolean;
      snoozed: boolean;
      needsAction: boolean;
      running: boolean;
    }
  >();

  for (const entry of entries) {
    const snoozed = isInboxSnoozeActive(entry.snoozedUntil, nowMs);
    const prev = merged.get(entry.key);
    if (!prev) {
      merged.set(entry.key, {
        kind: entry.kind,
        archived: entry.archived === true,
        snoozed,
        needsAction: entry.needsAction !== false,
        running: entry.running === true,
      });
      continue;
    }
    if (ACTIONABLE_KIND_PRIORITY[entry.kind] > ACTIONABLE_KIND_PRIORITY[prev.kind]) {
      prev.kind = entry.kind;
    }
    if (entry.archived === true) prev.archived = true;
    if (snoozed) prev.snoozed = true;
    if (entry.needsAction === false) prev.needsAction = false;
    if (entry.running === true) prev.running = true;
  }

  let captureCount = 0;
  let decisionCount = 0;
  let exceptionCount = 0;
  let snoozedCount = 0;

  for (const item of merged.values()) {
    if (item.archived) continue;
    if (item.snoozed) {
      snoozedCount += 1;
      continue;
    }
    if (item.running || !item.needsAction) continue;
    if (item.kind === "exception") exceptionCount += 1;
    else if (item.kind === "decision") decisionCount += 1;
    else captureCount += 1;
  }

  return {
    actionableCount: captureCount + decisionCount + exceptionCount,
    captureCount,
    decisionCount,
    exceptionCount,
    snoozedCount,
  };
}

/**
 * Identifies whether a comment/reply was authored by the current viewer (whether workspace
 * owner `human` or non-owner member `collaborator`), so self-authored annotations stay on the
 * source document without polluting the viewer's Inbox queue or unread counts.
 * Unknown legacy records (`authorId` missing) are never dropped so other users' replies cannot
 * be swallowed in multi-user workspaces.
 */
export function isSelfAuthoredInboxComment(
  comment: {
    readonly authorType: CommentAuthorType;
    readonly authorId?: string | null | undefined;
    readonly parentId?: string | null | undefined;
  },
  viewerUserId: string | null | undefined,
): boolean {
  if (!viewerUserId || comment.authorType === COMMENT_AUTHOR_TYPES.byKey.Agent) return false;
  return comment.authorId === viewerUserId;
}
