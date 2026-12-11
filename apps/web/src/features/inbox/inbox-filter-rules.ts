import type { DocumentKind, SpaceId } from "@inkade/core";
import { useCallback, useMemo } from "react";
import { matchesFilterValueRule, type ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import {
  toActiveFilterRules,
  toCanonicalFilterRule,
  toCanonicalFilterRules,
  useViewFilterController,
  type FilterRuleInput,
  type ViewFilterControllerCommit,
} from "../shell/use-view-filter-controller.ts";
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
  rules: readonly FilterRuleInput[],
): boolean {
  if (rules.length === 0) return true;
  const canonicalRules = rules.map(toCanonicalFilterRule);
  const ruleById = new Map(canonicalRules.map((rule) => [rule.dimId, rule]));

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

  const toActive = (dimId: string): ActiveFilterRule | undefined => {
    const rule = ruleById.get(dimId);
    return rule ? { dimensionId: rule.dimId, operator: rule.operator, values: rule.values } : undefined;
  };

  if (!matchesFilterValueRule(toActive(INBOX_RULE_SPACE), resolveEntrySpaceId(item))) return false;
  if (!matchesFilterValueRule(toActive(INBOX_RULE_KIND), resolveEntryKind(item))) return false;
  if (!matchesFilterValueRule(toActive(INBOX_RULE_CATEGORY), item.kind)) return false;
  return true;
}

/** Independent "unread only" projection — never repurposes the active bucket/tab. */
export function filterInboxUnreadOnly(
  items: readonly UnifiedInboxEntry[],
  unreadOnly: boolean,
): readonly UnifiedInboxEntry[] {
  return unreadOnly ? items.filter((item) => item.unread) : items;
}

/**
 * Single-source Inbox filter controller backed by `@inkade/core` `CanonicalFilterRule` codec
 * via `useViewFilterController`.
 */
export function useInboxFilterController(options: {
  readonly isUrlControlled: boolean;
  readonly filterParam?: string | null | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly onUrlPatch?: ((patch: { readonly filter: string | undefined }) => void) | undefined;
}) {
  const { filterParam, isUrlControlled, kind, onUrlPatch, spaceId } = options;
  const legacyScalars = useMemo(() => ({ spaceId, kind }), [kind, spaceId]);
  const handleSyncUrl = useCallback(
    (commit: ViewFilterControllerCommit) => {
      if (isUrlControlled) {
        onUrlPatch?.({ filter: commit.encodedFilterParam || undefined });
      }
    },
    [isUrlControlled, onUrlPatch],
  );

  const controller = useViewFilterController({
    isUrlControlled,
    filterParam,
    legacyScalars,
    onSyncUrl: handleSyncUrl,
  });

  const filterRules = useMemo(() => toActiveFilterRules(controller.rules), [controller.rules]);
  const setFilterRules = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      controller.replaceRules(toCanonicalFilterRules(next));
    },
    [controller],
  );

  return {
    ...controller,
    filterRules,
    setFilterRules,
  };
}
