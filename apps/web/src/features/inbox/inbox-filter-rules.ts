import { isInboxDocumentStale, type DocumentKind, type SpaceId } from "@inkade/core";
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
export const INBOX_RULE_STALE = "stale";

export const INBOX_UNREAD_VALUE = "unread";
export const INBOX_READ_VALUE = "read";
export const INBOX_STALE_14D_VALUE = "gt_14d";
const INBOX_RECENT_VALUE = "recent";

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
  nowMs: number,
): {
  readonly spaceId: SpaceId | null;
  readonly kind: DocumentKind | null;
  readonly staleState: string | null;
} {
  return item.kind === "digest" || item.kind === "clip"
    ? {
        spaceId: item.doc.spaceId,
        kind: item.doc.kind,
        staleState: isInboxDocumentStale(item.doc, nowMs)
          ? INBOX_STALE_14D_VALUE
          : INBOX_RECENT_VALUE,
      }
    : { spaceId: null, kind: null, staleState: null };
}

/**
 * Inbox rule pipeline for `is` / `is_any_of` / `is_not` on unread state, Space, document kind,
 * stale age (>14d), and notification category. Non-document entries (thread/briefing rows) never
 * match a Space, kind, or stale inclusion rule, while still honouring exclusion rules.
 */
export function matchesInboxFilterRules(
  item: UnifiedInboxEntry,
  rules: readonly FilterRuleInput[],
  nowMs: number = Date.now(),
): boolean {
  if (rules.length === 0) return true;
  const ruleById = indexFilterRules(rules);
  const { spaceId, kind, staleState } = resolveEntryDocMeta(item, nowMs);
  return (
    matchesFilterValueRule(
      ruleById.get(INBOX_RULE_UNREAD),
      item.unread ? INBOX_UNREAD_VALUE : INBOX_READ_VALUE,
    ) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_SPACE), spaceId) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_KIND), kind) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_CATEGORY), item.kind) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_STALE), staleState)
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
