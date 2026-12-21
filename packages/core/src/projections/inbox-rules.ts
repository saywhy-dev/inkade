import { isSystemInternalDocument } from "../document-text.ts";
import { DOCUMENT_KINDS } from "../domain-constants-pure.ts";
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
