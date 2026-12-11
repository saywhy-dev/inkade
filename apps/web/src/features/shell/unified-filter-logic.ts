import type React from "react";

export type FilterRuleOperator = "is" | "is_not" | "is_any_of";

export interface FilterDimensionOption {
  readonly value: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  readonly count?: number | undefined;
}

export interface FilterDimensionDefinition {
  readonly id: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  readonly multiple?: boolean | undefined;
  readonly allowExclude?: boolean | undefined;
  readonly options: readonly FilterDimensionOption[];
}

export interface ActiveFilterRule {
  readonly dimensionId: string;
  readonly operator: FilterRuleOperator;
  readonly values: readonly string[];
}

function resolveRuleOperator(
  valuesCount: number,
  current: FilterRuleOperator = "is",
  allowMultiple = true,
): FilterRuleOperator {
  if (current === "is_not") return "is_not";
  if (!allowMultiple) return "is";
  return valuesCount > 1 ? "is_any_of" : "is";
}

export function findFilterRule(
  rules: readonly ActiveFilterRule[],
  dimensionId: string,
): ActiveFilterRule | undefined {
  return rules.find((rule) => rule.dimensionId === dimensionId);
}

export function toggleFilterRuleValue(
  rules: readonly ActiveFilterRule[],
  dimension: FilterDimensionDefinition,
  value: string,
  preferredOperator: "include" | "is_not" = "include",
): readonly ActiveFilterRule[] {
  const existing = findFilterRule(rules, dimension.id);
  const allowMulti = dimension.multiple !== false;

  if (!existing) {
    const initialOperator: FilterRuleOperator =
      preferredOperator === "is_not" && dimension.allowExclude !== false ? "is_not" : "is";
    return [...rules, { dimensionId: dimension.id, operator: initialOperator, values: [value] }];
  }

  let nextValues: string[];
  if (allowMulti) {
    nextValues = existing.values.includes(value)
      ? existing.values.filter((v) => v !== value)
      : [...existing.values, value];
  } else {
    nextValues = existing.values[0] === value ? [] : [value];
  }

  if (nextValues.length === 0) {
    return rules.filter((r) => r.dimensionId !== dimension.id);
  }

  const nextOperator = resolveRuleOperator(nextValues.length, existing.operator, allowMulti);
  return rules.map((r) =>
    r.dimensionId === dimension.id ? { ...r, operator: nextOperator, values: nextValues } : r,
  );
}

export function toggleFilterRuleOperator(
  rules: readonly ActiveFilterRule[],
  dimensionId: string,
): readonly ActiveFilterRule[] {
  return rules.map((rule) => {
    if (rule.dimensionId !== dimensionId) return rule;
    const nextOp: FilterRuleOperator =
      rule.operator === "is_not" ? resolveRuleOperator(rule.values.length, "is") : "is_not";
    return { ...rule, operator: nextOp };
  });
}

/**
 * Explicit operator assignment (Linear's `is` / `is any of` / `is not` segmented control).
 * Collapses to `is` for single-value selections so chips never read "is any of 1".
 */
export function setFilterRuleOperator(
  rules: readonly ActiveFilterRule[],
  dimensionId: string,
  operator: FilterRuleOperator,
  allowMultiple = true,
): readonly ActiveFilterRule[] {
  return rules.map((rule) => {
    if (rule.dimensionId !== dimensionId) return rule;
    const resolved = resolveRuleOperator(rule.values.length, operator, allowMultiple);
    return { ...rule, operator: resolved };
  });
}

/**
 * Single matching contract shared by Library, Tasks, and Inbox filter pipelines:
 * `is` / `is_any_of` require membership, `is_not` requires absence.
 */
export function matchesFilterValueRule(
  rule: ActiveFilterRule | undefined,
  value: string | null | undefined,
): boolean {
  if (!rule || rule.values.length === 0) return true;
  const hasValue = typeof value === "string" && rule.values.includes(value);
  if (rule.operator === "is_not") return !hasValue;
  return hasValue;
}

export function formatRuleValuesSummary(
  dimension: FilterDimensionDefinition,
  values: readonly string[],
): string {
  const labels = values.map(
    (v) => dimension.options.find((opt) => opt.value === v)?.label ?? v,
  );
  if (labels.length <= 2) return labels.join(", ");
  return `${labels[0]} +${labels.length - 1}`;
}

export function serializeFilterRules(rules: readonly ActiveFilterRule[]): string {
  return rules
    .filter((rule) => rule.values.length > 0)
    .map((rule) => `${rule.dimensionId}:${rule.operator}:${rule.values.join(",")}`)
    .join(";");
}

export function parseFilterRules(raw: string | null | undefined): readonly ActiveFilterRule[] {
  if (!raw) return [];
  const parsed: ActiveFilterRule[] = [];
  for (const chunk of raw.split(";")) {
    const [dimensionId, operator, valuesRaw] = chunk.split(":");
    if (!dimensionId || !operator || !valuesRaw) continue;
    if (operator !== "is" && operator !== "is_not" && operator !== "is_any_of") continue;
    const values = valuesRaw
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (values.length === 0) continue;
    parsed.push({ dimensionId, operator, values });
  }
  return parsed;
}
