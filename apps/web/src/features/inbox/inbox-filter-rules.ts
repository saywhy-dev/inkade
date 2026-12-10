import type { DocumentKind, SpaceId } from "@inkade/core";
import { matchesFilterValueRule, type ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";

export const INBOX_RULE_UNREAD = "unread";
export const INBOX_RULE_SPACE = "space";
export const INBOX_RULE_KIND = "kind";
export const INBOX_RULE_CATEGORY = "category";

export const INBOX_UNREAD_VALUE = "unread";
export const INBOX_READ_VALUE = "read";

export const INBOX_CATEGORY_VALUES = [
  "blocking_question",
  "conflict",
  "failed",
  "briefing_failed",
  "completed",
  "attention",
  "digest",
  "clip",
] as const;

function resolveEntrySpaceId(item: UnifiedInboxEntry): SpaceId | null {
  return item.kind === "digest" || item.kind === "clip" ? item.doc.spaceId : null;
}

function resolveEntryKind(item: UnifiedInboxEntry): DocumentKind | null {
  return item.kind === "digest" || item.kind === "clip" ? item.doc.kind : null;
}

/**
 * Inbox rule pipeline for `is` / `is_any_of` / `is_not` on unread state, Space, document kind, and
 * notification category. Non-document entries (thread/briefing rows) simply never match a Space or
 * kind inclusion rule, but they still honour exclusion rules.
 */
export function matchesInboxFilterRules(
  item: UnifiedInboxEntry,
  rules: readonly ActiveFilterRule[],
): boolean {
  if (rules.length === 0) return true;
  const ruleById = new Map(rules.map((rule) => [rule.dimensionId, rule]));

  const unreadRule = ruleById.get(INBOX_RULE_UNREAD);
  if (unreadRule && unreadRule.values.length > 0) {
    const wantsUnread = unreadRule.values.includes(INBOX_UNREAD_VALUE);
    const wantsRead = unreadRule.values.includes(INBOX_READ_VALUE);
    const match = (wantsUnread && item.unread) || (wantsRead && !item.unread);
    if (unreadRule.operator === "is_not") {
      if (match) return false;
    } else if (!match) {
      return false;
    }
  }

  if (!matchesFilterValueRule(ruleById.get(INBOX_RULE_SPACE), resolveEntrySpaceId(item))) return false;
  if (!matchesFilterValueRule(ruleById.get(INBOX_RULE_KIND), resolveEntryKind(item))) return false;
  if (!matchesFilterValueRule(ruleById.get(INBOX_RULE_CATEGORY), item.kind)) return false;
  return true;
}

/** Independent "unread only" projection — never repurposes the active bucket/tab. */
export function filterInboxUnreadOnly(
  items: readonly UnifiedInboxEntry[],
  unreadOnly: boolean,
): readonly UnifiedInboxEntry[] {
  return unreadOnly ? items.filter((item) => item.unread) : items;
}
