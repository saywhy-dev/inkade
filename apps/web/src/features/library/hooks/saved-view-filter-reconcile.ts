import { FILTER_RULE_OPERATORS, stripTagPrefix, type CanonicalFilterRule } from "@inkade/core";

/** Scalar fields exposed by the SavedView dialog and the Library filter snapshot. */
export interface SavedViewScalarFilterForm {
  readonly spaceId?: string | null | undefined;
  readonly kind?: string | null | undefined;
  readonly tag?: string | null | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
}

const SCALAR_DIM_IDS = new Set(["space", "kind", "tag", "pinned", "unread"]);

function normalizeTag(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = stripTagPrefix(value);
  return clean.length > 0 ? clean : null;
}

function scalarFormValueForDim(
  dimId: string,
  form: SavedViewScalarFilterForm,
): string | null {
  switch (dimId) {
    case "space":
      return form.spaceId?.trim() || null;
    case "kind":
      return form.kind?.trim() || null;
    case "tag":
      return normalizeTag(form.tag);
    case "pinned":
      return form.pinnedOnly ? "pinned" : null;
    case "unread":
      return form.unreadOnly ? "unread" : null;
    default:
      return null;
  }
}

/** Returns the scalar inclusion value represented by a plain `is` rule, or null for extras. */
function scalarRuleValueForDim(
  dimId: string,
  rule: CanonicalFilterRule,
): string | null {
  if (rule.operator !== FILTER_RULE_OPERATORS.byKey.Is || rule.values.length !== 1) return null;
  const value = rule.values[0] ?? "";
  switch (dimId) {
    case "space":
      return value.trim() || null;
    case "kind":
      return value.trim() || null;
    case "tag":
      return normalizeTag(value);
    case "pinned":
      return value === "pinned" ? "pinned" : null;
    case "unread":
      return value === "unread" ? "unread" : null;
    default:
      return null;
  }
}

/**
 * Removes scalar inclusion rules that are already represented by the scalar filter fields.
 * Multi-select (`is_any_of`) and exclusion (`is_not`) rules — plus scalar rules that cannot be
 * expressed by the form (`pinned=unpinned`, a space rule while the form is blank, etc.) — survive.
 */
export function stripSavedViewScalarRules(
  rules: readonly CanonicalFilterRule[],
  form: SavedViewScalarFilterForm,
): CanonicalFilterRule[] {
  return rules.filter((rule) => {
    if (!SCALAR_DIM_IDS.has(rule.dimId)) return true;
    const ruleValue = scalarRuleValueForDim(rule.dimId, rule);
    if (ruleValue === null) return true;
    return ruleValue !== scalarFormValueForDim(rule.dimId, form);
  });
}

/**
 * Reconciles live-filter rules against the dialog's submitted scalar fields.
 * Any dimension the user changed (or cleared/toggled off) becomes scalar-authoritative, while
 * untouched multi-select/exclusion rules keep their full semantics.
 */
export function reconcileSavedViewScalarRules(params: {
  readonly rules: readonly CanonicalFilterRule[];
  readonly initial: SavedViewScalarFilterForm;
  readonly current: SavedViewScalarFilterForm;
}): CanonicalFilterRule[] {
  const changedDims = new Set<string>();
  for (const dimId of SCALAR_DIM_IDS) {
    if (
      scalarFormValueForDim(dimId, params.initial) !==
      scalarFormValueForDim(dimId, params.current)
    ) {
      changedDims.add(dimId);
    }
  }
  return stripSavedViewScalarRules(
    params.rules.filter((rule) => !changedDims.has(rule.dimId)),
    params.current,
  );
}
