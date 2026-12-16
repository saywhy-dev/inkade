import { reconcileUnreadDigestCount, type UnifiedInboxCounts, type UnifiedInboxEntry } from "./inbox-engine.ts";
import type { InboxFilterTab } from "./types.ts";

function countForInboxTab(tab: InboxFilterTab, tabCounts: UnifiedInboxCounts): number {
  if (tab === "exceptions") return tabCounts.exceptions;
  if (tab === "digest") return tabCounts.digest;
  if (tab === "clips") return tabCounts.clips;
  if (tab === "system") return 0;
  return tabCounts.snoozed;
}

/**
 * Picks the landing inbox bucket when neither the URL nor a session tab click overrides it:
 * urgent exceptions always surface first, otherwise prefer the configured default if non-empty,
 * else fall through to the first actionable bucket (`clips` -> `digest`) so fresh captures never
 * hide behind an empty exceptions screen.
 */
export function resolveDefaultInboxTab(
  defaultTab: InboxFilterTab,
  tabCounts: UnifiedInboxCounts,
): InboxFilterTab {
  if (tabCounts.exceptions > 0) return "exceptions";
  if (countForInboxTab(defaultTab, tabCounts) > 0) return defaultTab;
  if (tabCounts.clips > 0) return "clips";
  if (tabCounts.digest > 0) return "digest";
  return defaultTab;
}

/**
 * The server is the authority on unread digests; local snoozed digests must not be double counted.
 * `all` is rebuilt from the adjusted parts so the tab badge never drifts from its own rows.
 */
export function adjustTabCountsWithServerDigest(
  rawTabCounts: UnifiedInboxCounts,
  snoozedItems: readonly UnifiedInboxEntry[],
  serverUnreadDigest: number | undefined,
): UnifiedInboxCounts {
  if (typeof serverUnreadDigest !== "number") return rawTabCounts;
  const snoozedDigestCount = snoozedItems.filter((item) => item.kind === "digest").length;
  const adjustedDigest = reconcileUnreadDigestCount({
    rawDigestCount: rawTabCounts.digest,
    snoozedDigestCount,
    serverUnreadDigest,
  });
  if (adjustedDigest === rawTabCounts.digest) return rawTabCounts;
  return {
    ...rawTabCounts,
    digest: adjustedDigest,
    all: rawTabCounts.exceptions + adjustedDigest + rawTabCounts.clips,
  };
}
