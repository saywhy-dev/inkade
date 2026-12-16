import {
  computeTomorrowMorningIso,
  getDocumentInboxSnoozedUntil,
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
  isInboxEligibleDocument,
  isInboxSnoozeActive,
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
  items: readonly MobileInboxItem[],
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
 * Counts agent threads that need human attention: waiting input / pending approval plus failed
 * runs. Failed bindings are counted exactly once so removing the Threads tab never drops alerts.
 */
export function countThreadAttention(bindings: readonly AdeThreadBinding[]): ThreadAttentionCounts {
  let waiting = 0;
  let failed = 0;
  for (const binding of bindings) {
    if (binding.status === "failed") {
      failed += 1;
      continue;
    }
    const hasPendingApproval = Boolean(
      binding.pendingApproval && !binding.pendingApproval.decision,
    );
    if (binding.status === "waiting_input" || hasPendingApproval) {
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
