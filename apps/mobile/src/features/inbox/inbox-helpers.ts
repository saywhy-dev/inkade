import {
  DEFAULT_SPACE_SLUGS,
  extractSourceDomain,
  isSystemInternalDocument,
  type AdeThreadBinding,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { formatDocumentExcerptPreview } from "../../components/native/native-primitive-helpers.ts";

export { formatDocumentExcerptPreview as formatInboxExcerptPreview };

export type MobileInboxSegment = "all" | "clips" | "sync";

export interface MobileInboxItem {
  readonly doc: DocumentSummary;
  readonly isClip: boolean;
  readonly isUnread: boolean;
  readonly sourceHost: string | null;
}

export interface BuildMobileInboxOptions {
  readonly inboxSpaceId?: SpaceId | undefined;
  readonly nowMs?: number | undefined;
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
 * Finds the workspace's canonical Inbox Space ID (by slug `"inbox"`).
 */
export function resolveInboxSpaceId(spaces: readonly Space[]): SpaceId | undefined {
  return spaces.find((space) => !space.archivedAt && space.slug === DEFAULT_SPACE_SLUGS.inbox)?.id;
}

/**
 * Returns true if a document's snooze timestamp is strictly in the future relative to `nowMs`.
 */
export function isInboxSnoozeActive(
  snoozedUntil: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!snoozedUntil) return false;
  const parsed = Date.parse(snoozedUntil);
  return Number.isFinite(parsed) && parsed > nowMs;
}

/**
 * Computes tomorrow morning 09:00 local time as an ISO-8601 timestamp for 1-tap "Read later" snooze.
 */
export function computeTomorrowMorningIso(now: Date = new Date()): string {
  const next = new Date(now.getTime());
  next.setDate(next.getDate() + 1);
  next.setHours(9, 0, 0, 0);
  return next.toISOString();
}

/**
 * Determines whether a document belongs in the active mobile Inbox triage queue.
 * Excludes system-internal docs, trashed docs, archived triage items, and actively snoozed items.
 */
export function isInboxEligibleDocument(
  doc: DocumentSummary,
  inboxSpaceId: SpaceId | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (isSystemInternalDocument(doc)) {
    return false;
  }
  if (typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) {
    return false;
  }
  if (doc.triage?.archived === true) {
    return false;
  }
  if (isInboxSnoozeActive(doc.triage?.snoozedUntil, nowMs)) {
    return false;
  }

  const inInboxSpace = inboxSpaceId !== undefined && doc.spaceId === inboxSpaceId;
  const isClip = doc.kind === "clip";
  const isUnread = doc.unreadAgentUpdate || doc.triage?.markedUnread === true;
  return inInboxSpace || isClip || isUnread;
}

/**
 * Builds and sorts active mobile Inbox items (unread items first, then most recently updated).
 */
export function buildMobileInboxItems(
  docs: readonly DocumentSummary[],
  options: BuildMobileInboxOptions = {},
): readonly MobileInboxItem[] {
  const nowMs = options.nowMs ?? Date.now();
  const items: MobileInboxItem[] = [];

  for (const doc of docs) {
    if (!isInboxEligibleDocument(doc, options.inboxSpaceId, nowMs)) {
      continue;
    }
    const isUnread = doc.unreadAgentUpdate || doc.triage?.markedUnread === true;
    items.push({
      doc,
      isClip: doc.kind === "clip",
      isUnread,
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

/**
 * Filters inbox items for the active segmented control tab (`all` / `clips` / `sync`).
 */
export function filterInboxItemsBySegment(
  items: readonly MobileInboxItem[],
  segment: MobileInboxSegment,
): readonly MobileInboxItem[] {
  if (segment === "clips") {
    return items.filter((item) => item.isClip);
  }
  if (segment === "sync") {
    return [];
  }
  return items;
}

/**
 * Computes the total live badge count for the Inbox tab (triage queue + sync conflicts/dead letters).
 */
export function computeInboxBadgeCount(
  items: readonly MobileInboxItem[],
  conflictCount: number,
  deadLetterCount: number,
): number {
  return items.length + Math.max(0, conflictCount) + Math.max(0, deadLetterCount);
}

/**
 * Counts agent threads currently waiting on human input or pending approval decision.
 */
export function countWaitingThreads(bindings: readonly AdeThreadBinding[]): number {
  let count = 0;
  for (const binding of bindings) {
    const hasPendingApproval = Boolean(
      binding.pendingApproval && !binding.pendingApproval.decision,
    );
    if (binding.status === "waiting_input" || hasPendingApproval) {
      count += 1;
    }
  }
  return count;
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
    meta.push({
      key: "source",
      label: input.sourceHost,
      tone: "accent",
    });
  } else if (input.spaceName) {
    meta.push({
      key: "space",
      label: input.spaceName,
      tone: "default",
    });
  }

  meta.push({
    key: "time",
    label: input.relativeTime,
    tone: "default",
  });

  if (!input.isUnread) {
    meta.push({
      key: "kind",
      label: input.kindLabel,
      tone: "default",
    });
  }

  return meta.slice(0, input.isUnread ? 2 : 3);
}
