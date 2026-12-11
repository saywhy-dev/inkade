import type { DocumentKind, SpaceId } from "@inkade/core";
import { useCallback, useMemo } from "react";
import { indexFilterRules, matchesFilterValueRule } from "../shell/unified-filter-logic.ts";
import {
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

function resolveEntryDocMeta(
  item: UnifiedInboxEntry,
): { readonly spaceId: SpaceId | null; readonly kind: DocumentKind | null } {
  return item.kind === "digest" || item.kind === "clip"
    ? { spaceId: item.doc.spaceId, kind: item.doc.kind }
    : { spaceId: null, kind: null };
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
  const ruleById = indexFilterRules(rules);
  const { spaceId, kind } = resolveEntryDocMeta(item);
  return (
    matchesFilterValueRule(
      ruleById.get(INBOX_RULE_UNREAD),
      item.unread ? INBOX_UNREAD_VALUE : INBOX_READ_VALUE,
    ) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_SPACE), spaceId) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_KIND), kind) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_CATEGORY), item.kind)
  );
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
      if (isUrlControlled) onUrlPatch?.({ filter: commit.encodedFilterParam || undefined });
    },
    [isUrlControlled, onUrlPatch],
  );

  const controller = useViewFilterController({
    isUrlControlled,
    filterParam,
    legacyScalars,
    onSyncUrl: handleSyncUrl,
  });

  return {
    ...controller,
    filterRules: controller.activeRules,
    setFilterRules: controller.replaceRules,
  };
}
