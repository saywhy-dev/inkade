import { tagMatchesHierarchyFilter, type DocumentId, type DocumentKind, type DocumentSummary, type SpaceId } from "@inkade/core";
import {
  type ActiveFilterRule,
  matchesFilterValueRule,
  parseFilterRules,
} from "../shell/unified-filter-logic.ts";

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

export interface LibraryFilterSingles {
  readonly kindFilter: "all" | DocumentKind;
  readonly tagFilter: string | null;
  readonly spaceFilterId: SpaceId | undefined;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  /** Count of rules that legacy single-value params/saved views cannot express (multi/exclude). */
  readonly extraRuleCount: number;
}

export interface LibraryFilterSeedInput {
  readonly kindFilter: "all" | DocumentKind;
  readonly tagFilter: string | null;
  readonly spaceFilterId: SpaceId | undefined;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
}

/** Builds the canonical rule list from URL props / saved-view / sidebar seed values. */
export function buildLibrarySeedRules(seed: LibraryFilterSeedInput): readonly ActiveFilterRule[] {
  const rules: ActiveFilterRule[] = [];
  if (seed.kindFilter !== "all") {
    rules.push({ dimensionId: LIBRARY_RULE_KIND, operator: "is", values: [seed.kindFilter] });
  }
  if (seed.spaceFilterId) {
    rules.push({ dimensionId: LIBRARY_RULE_SPACE, operator: "is", values: [seed.spaceFilterId] });
  }
  if (seed.tagFilter) {
    rules.push({ dimensionId: LIBRARY_RULE_TAG, operator: "is", values: [seed.tagFilter] });
  }
  if (seed.pinnedOnly) {
    rules.push({ dimensionId: LIBRARY_RULE_PINNED, operator: "is", values: [LIBRARY_PINNED_VALUE] });
  }
  if (seed.unreadOnly) {
    rules.push({ dimensionId: LIBRARY_RULE_UNREAD, operator: "is", values: [LIBRARY_UNREAD_VALUE] });
  }
  return rules;
}

function resolveSingle(rules: readonly ActiveFilterRule[], dimensionId: string): string | null {
  const rule = rules.find((entry) => entry.dimensionId === dimensionId);
  if (!rule || rule.operator !== "is" || rule.values.length !== 1) return null;
  return rule.values[0] ?? null;
}

function resolveExcluded(rules: readonly ActiveFilterRule[], dimensionId: string): boolean {
  const rule = rules.find((entry) => entry.dimensionId === dimensionId);
  return Boolean(rule && rule.operator === "is_not" && rule.values.length > 0);
}

/**
 * Derives the scalar filter values the broader app still consumes (saved views, server pushdown,
 * URL params). Multi-select / exclusion rules intentionally collapse to their neutral value and
 * are enforced by {@link applyLibraryFilterRules} instead.
 */
export function deriveLibraryFilterSingles(
  rules: readonly ActiveFilterRule[],
): LibraryFilterSingles {
  const kindValue = resolveSingle(rules, LIBRARY_RULE_KIND);
  const tagValue = resolveSingle(rules, LIBRARY_RULE_TAG);
  const spaceValue = resolveSingle(rules, LIBRARY_RULE_SPACE);
  const pinnedValue = resolveSingle(rules, LIBRARY_RULE_PINNED);
  const unreadValue = resolveSingle(rules, LIBRARY_RULE_UNREAD);

  const kindFilter: "all" | DocumentKind = (kindValue as DocumentKind | null) ?? "all";
  const tagFilter = tagValue ? tagValue.replace(/^#/u, "") : null;
  const spaceFilterId = (spaceValue as SpaceId | null) ?? undefined;
  const pinnedOnly = pinnedValue === LIBRARY_PINNED_VALUE && !resolveExcluded(rules, LIBRARY_RULE_PINNED);
  const unreadOnly = unreadValue === LIBRARY_UNREAD_VALUE && !resolveExcluded(rules, LIBRARY_RULE_UNREAD);

  let extraRuleCount = 0;
  for (const rule of rules) {
    if (rule.values.length === 0) continue;
    const expressible =
      (rule.dimensionId === LIBRARY_RULE_KIND && rule.operator === "is" && rule.values.length === 1) ||
      (rule.dimensionId === LIBRARY_RULE_SPACE && rule.operator === "is" && rule.values.length === 1) ||
      (rule.dimensionId === LIBRARY_RULE_TAG && rule.operator === "is" && rule.values.length === 1) ||
      (rule.dimensionId === LIBRARY_RULE_PINNED &&
        rule.operator === "is" &&
        rule.values[0] === LIBRARY_PINNED_VALUE) ||
      (rule.dimensionId === LIBRARY_RULE_UNREAD &&
        rule.operator === "is" &&
        rule.values[0] === LIBRARY_UNREAD_VALUE);
    if (!expressible) extraRuleCount += 1;
  }

  return { kindFilter, tagFilter, spaceFilterId, pinnedOnly, unreadOnly, extraRuleCount };
}

function matchesTagRule(doc: DocumentSummary, rule: ActiveFilterRule | undefined): boolean {
  if (!rule || rule.values.length === 0) return true;
  const normalized = rule.values.map((value) => value.replace(/^#/u, "").trim()).filter(Boolean);
  const hit = doc.tags.some((docTag) =>
    normalized.some((value) => tagMatchesHierarchyFilter(docTag, value)),
  );
  return rule.operator === "is_not" ? !hit : hit;
}

function matchesPinnedRule(doc: DocumentSummary, rule: ActiveFilterRule | undefined): boolean {
  if (!rule || rule.values.length === 0) return true;
  const wantsPinned = rule.values.includes(LIBRARY_PINNED_VALUE);
  const wantsUnpinned = rule.values.includes(LIBRARY_UNPINNED_VALUE);
  const matches = (wantsPinned && doc.pinned) || (wantsUnpinned && !doc.pinned);
  if (rule.operator === "is_not") return !matches;
  if (!wantsPinned && !wantsUnpinned) return true;
  return matches;
}

function matchesUnreadRule(doc: DocumentSummary, rule: ActiveFilterRule | undefined): boolean {
  if (!rule || rule.values.length === 0) return true;
  const isUnread = doc.unreadAgentUpdate || doc.triage?.markedUnread === true;
  const matches = rule.values.includes(LIBRARY_UNREAD_VALUE) ? isUnread : true;
  return rule.operator === "is_not" ? !isUnread : matches;
}

function matchesAdeRule(
  doc: DocumentSummary,
  rule: ActiveFilterRule | undefined,
  docIdsWithBindings: ReadonlySet<DocumentId>,
): boolean {
  if (!rule || rule.values.length === 0) return true;
  const hasBinding = docIdsWithBindings.has(doc.id);
  const wantsHas = rule.values.includes(LIBRARY_ADE_HAS_VALUE);
  const wantsNone = rule.values.includes(LIBRARY_ADE_NONE_VALUE);
  if (rule.operator === "is_not") {
    if (wantsHas && hasBinding) return false;
    if (wantsNone && !hasBinding) return false;
    return true;
  }
  return (wantsHas && hasBinding) || (wantsNone && !hasBinding);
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
  const ruleById = new Map(rules.map((rule) => [rule.dimensionId, rule]));
  const docIdsWithBindings = options.docIdsWithBindings ?? new Set<DocumentId>();

  return docs.filter((doc) => {
    if (!matchesFilterValueRule(ruleById.get(LIBRARY_RULE_KIND), doc.kind)) return false;
    if (!matchesFilterValueRule(ruleById.get(LIBRARY_RULE_SPACE), doc.spaceId)) return false;
    if (!matchesTagRule(doc, ruleById.get(LIBRARY_RULE_TAG))) return false;
    if (!matchesPinnedRule(doc, ruleById.get(LIBRARY_RULE_PINNED))) return false;
    if (!matchesUnreadRule(doc, ruleById.get(LIBRARY_RULE_UNREAD))) return false;
    if (!matchesAdeRule(doc, ruleById.get(LIBRARY_RULE_ADE), docIdsWithBindings)) return false;
    return true;
  });
}

export function decodeLibraryFilterRules(raw: string | null | undefined): readonly ActiveFilterRule[] {
  return parseFilterRules(raw);
}
