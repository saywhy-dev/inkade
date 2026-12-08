import {
  computeTomorrowMorningIso,
  getDocumentInboxSnoozedUntil,
  isDocumentInboxUnread,
  isInboxArchivedDocument,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  projectInboxDocuments,
  resolveInboxSpaceId,
  type AdeThreadBinding,
  type DocumentSummary,
  type FilterEligibleInboxDocumentsOptions,
  type InboxDocumentProjectionItem,
} from "@inkade/core";
import { formatDocumentExcerptPreview } from "../../components/native/native-primitive-helpers.ts";

export {
  computeTomorrowMorningIso,
  formatDocumentExcerptPreview as formatInboxExcerptPreview,
  getDocumentInboxSnoozedUntil,
  isDocumentInboxUnread,
  isInboxArchivedDocument,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  projectInboxDocuments,
  resolveInboxSpaceId,
};

export type MobileInboxSegment = "all" | "clips" | "sync";
export type MobileInboxItem = InboxDocumentProjectionItem<DocumentSummary>;
export type BuildMobileInboxOptions = FilterEligibleInboxDocumentsOptions;

/**
 * Builds and sorts active mobile Inbox items using `@inkade/core`'s canonical Inbox projection.
 */
export function buildMobileInboxItems(
  docs: readonly DocumentSummary[],
  options: BuildMobileInboxOptions = {},
): readonly MobileInboxItem[] {
  return projectInboxDocuments(docs, options);
}

/**
 * Filters inbox items for the active segmented control tab (`all` / `clips` / `sync`).
 */
export function filterInboxItemsBySegment(
  items: readonly MobileInboxItem[],
  segment: MobileInboxSegment,
): readonly MobileInboxItem[] {
  if (segment === "clips") return items.filter((item) => item.isClip);
  if (segment === "sync") return [];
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
