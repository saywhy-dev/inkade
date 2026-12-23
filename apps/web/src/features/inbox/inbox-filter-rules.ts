import {
  extractCaptureSourceMeta,
  FILTER_RULE_OPERATORS,
  isInboxDocumentStale,
  resolveCaptureOriginGroup,
  type CaptureOriginGroup,
  type DocumentKind,
  type SpaceId,
} from "@inkade/core";
import { useCallback, useMemo } from "react";
import {
  indexFilterRules,
  matchesFilterValueRule,
  type ActiveFilterRule,
} from "../shell/unified-filter-logic.ts";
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
export const INBOX_RULE_ORIGIN = "origin";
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
  "comment_reply",
  "clip",
] as const;

function resolveEntryDocMeta(
  item: UnifiedInboxEntry,
  nowMs: number,
): {
  readonly spaceId: SpaceId | null;
  readonly kind: DocumentKind | null;
  readonly staleState: string | null;
  readonly captureOriginGroup: CaptureOriginGroup | null;
} {
  if (item.kind === "comment_reply") {
    return {
      spaceId: item.commentReply.spaceId,
      kind: null,
      staleState: null,
      captureOriginGroup: null,
    };
  }
  if (item.kind !== "digest" && item.kind !== "clip") {
    return { spaceId: null, kind: null, staleState: null, captureOriginGroup: null };
  }
  const captureMeta = extractCaptureSourceMeta(item.doc.sourceMeta, item.doc.sourceUrl);
  return {
    spaceId: item.doc.spaceId,
    kind: item.doc.kind,
    staleState: isInboxDocumentStale(item.doc, nowMs)
      ? INBOX_STALE_14D_VALUE
      : INBOX_RECENT_VALUE,
    captureOriginGroup: captureMeta ? resolveCaptureOriginGroup(captureMeta.captureSource) : null,
  };
}

/** Checks whether a single inclusion filter rule currently selects `value`. */
export function hasInboxFilterRuleValue(
  rules: readonly ActiveFilterRule[],
  dimensionId: string,
  value: string,
): boolean {
  return rules.some(
    (rule) =>
      rule.dimensionId === dimensionId &&
      rule.operator !== FILTER_RULE_OPERATORS.byKey.IsNot &&
      rule.values.includes(value),
  );
}

/** Toggles a single inclusion filter rule value while clearing prior rules for that dimension. */
export function toggleInboxFilterRuleValue(
  rules: readonly ActiveFilterRule[],
  dimensionId: string,
  value: string,
): readonly ActiveFilterRule[] {
  const withoutDimension = rules.filter((rule) => rule.dimensionId !== dimensionId);
  if (hasInboxFilterRuleValue(rules, dimensionId, value)) {
    return withoutDimension;
  }
  return [...withoutDimension, { dimensionId, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [value] }];
}

/**
 * Inbox rule pipeline for `is` / `is_any_of` / `is_not` on unread state, Space, document kind,
 * capture origin, stale age (>14d), and notification category. Non-document entries never match a
 * Space, kind, origin, or stale inclusion rule, while still honouring exclusion rules.
 */
export function matchesInboxFilterRules(
  item: UnifiedInboxEntry,
  rules: readonly FilterRuleInput[],
  nowMs: number = Date.now(),
): boolean {
  if (rules.length === 0) return true;
  const ruleById = indexFilterRules(rules);
  const { spaceId, kind, staleState, captureOriginGroup } = resolveEntryDocMeta(item, nowMs);
  return (
    matchesFilterValueRule(
      ruleById.get(INBOX_RULE_UNREAD),
      item.unread ? INBOX_UNREAD_VALUE : INBOX_READ_VALUE,
    ) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_SPACE), spaceId) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_KIND), kind) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_CATEGORY), item.kind) &&
    matchesFilterValueRule(ruleById.get(INBOX_RULE_ORIGIN), captureOriginGroup) &&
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
