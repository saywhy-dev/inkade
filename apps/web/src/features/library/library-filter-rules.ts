import {
  encodeFilterRulesToParam,
  type CanonicalFilterRule,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type SpaceId,
} from "@inkade/core";
import {
  type ActiveFilterRule,
  indexFilterRules,
  matchesFilterValueRule,
  matchesTagHierarchyRule,
} from "../shell/unified-filter-logic.ts";
import {
  countNonScalarRules,
  type FilterRuleInput,
  resolveSingleInclusionValue,
} from "../shell/use-view-filter-controller.ts";

export const LIBRARY_RULE_KIND = "kind";
export const LIBRARY_RULE_SPACE = "space";
export const LIBRARY_RULE_TAG = "tag";
export const LIBRARY_RULE_PINNED = "pinned";
export const LIBRARY_RULE_UNREAD = "unread";
export const LIBRARY_RULE_ADE = "ade";

export const LIBRARY_PINNED_VALUE = "pinned";
export const LIBRARY_UNPINNED_VALUE = "unpinned";
export const LIBRARY_UNREAD_VALUE = "unread";
export const LIBRARY_ADE_HAS_VALUE = "has";
export const LIBRARY_ADE_NONE_VALUE = "none";

const LIBRARY_SCALAR_DIMS = new Set([LIBRARY_RULE_KIND, LIBRARY_RULE_SPACE, LIBRARY_RULE_TAG]);

export interface LibraryFilterSingles {
  readonly kindFilter: "all" | DocumentKind;
  readonly tagFilter: string | null;
  readonly spaceFilterId: SpaceId | undefined;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  /** Count of rules that legacy single-value params/saved views cannot express (multi/exclude). */
  readonly extraRuleCount: number;
}

/**
 * Derives the scalar filter values the broader app still consumes (saved views, server pushdown,
 * URL params). Multi-select / exclusion rules intentionally collapse to their neutral value and
 * are enforced by {@link applyLibraryFilterRules} instead.
 */
export function deriveLibraryFilterSingles(
  rules: readonly FilterRuleInput[],
): LibraryFilterSingles {
  const kindFilter =
    (resolveSingleInclusionValue(rules, LIBRARY_RULE_KIND) as DocumentKind | undefined) ?? "all";
  const rawTag = resolveSingleInclusionValue(rules, LIBRARY_RULE_TAG);
  const tagFilter = rawTag ? rawTag.replace(/^#/u, "") : null;
  const spaceFilterId = resolveSingleInclusionValue(rules, LIBRARY_RULE_SPACE) as SpaceId | undefined;
  const pinnedOnly = resolveSingleInclusionValue(rules, LIBRARY_RULE_PINNED) === LIBRARY_PINNED_VALUE;
  const unreadOnly = resolveSingleInclusionValue(rules, LIBRARY_RULE_UNREAD) === LIBRARY_UNREAD_VALUE;
  const extraRuleCount = countNonScalarRules(
    rules,
    (dimId, value) =>
      LIBRARY_SCALAR_DIMS.has(dimId) ||
      (dimId === LIBRARY_RULE_PINNED && value === LIBRARY_PINNED_VALUE) ||
      (dimId === LIBRARY_RULE_UNREAD && value === LIBRARY_UNREAD_VALUE),
  );

  return { kindFilter, tagFilter, spaceFilterId, pinnedOnly, unreadOnly, extraRuleCount };
}

/**
 * Applies every active Library rule (`is` / `is_any_of` / `is_not`) client-side on top of the shared
 * core projection, so multi-select and exclusion stay correct even when the server can only accept
 * one scalar per dimension.
 */
export function applyLibraryFilterRules<TDoc extends DocumentSummary>(
  docs: readonly TDoc[],
  rules: readonly ActiveFilterRule[],
  options: { readonly docIdsWithBindings?: ReadonlySet<DocumentId> | undefined },
): readonly TDoc[] {
  if (rules.length === 0) return docs;
  const ruleById = indexFilterRules(rules);
  const docIdsWithBindings = options.docIdsWithBindings ?? new Set<DocumentId>();

  return docs.filter((doc) => {
    const isUnread = doc.unreadAgentUpdate || doc.triage?.markedUnread === true;
    return (
      matchesFilterValueRule(ruleById.get(LIBRARY_RULE_KIND), doc.kind) &&
      matchesFilterValueRule(ruleById.get(LIBRARY_RULE_SPACE), doc.spaceId) &&
      matchesTagHierarchyRule(doc.tags, ruleById.get(LIBRARY_RULE_TAG)) &&
      matchesFilterValueRule(
        ruleById.get(LIBRARY_RULE_PINNED),
        doc.pinned ? LIBRARY_PINNED_VALUE : LIBRARY_UNPINNED_VALUE,
      ) &&
      matchesFilterValueRule(
        ruleById.get(LIBRARY_RULE_UNREAD),
        isUnread ? LIBRARY_UNREAD_VALUE : null,
      ) &&
      matchesFilterValueRule(
        ruleById.get(LIBRARY_RULE_ADE),
        docIdsWithBindings.has(doc.id) ? LIBRARY_ADE_HAS_VALUE : LIBRARY_ADE_NONE_VALUE,
      )
    );
  });
}

export const encodeLibraryFilterParam: (rules: readonly CanonicalFilterRule[]) => string =
  encodeFilterRulesToParam;
