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
): FilterRuleOperator {
  if (current === "is_not") return "is_not";
  return valuesCount > 1 ? "is_any_of" : "is";
}

export function toggleFilterRuleValue(
  rules: readonly ActiveFilterRule[],
  dimension: FilterDimensionDefinition,
  value: string,
): readonly ActiveFilterRule[] {
  const existing = rules.find((r) => r.dimensionId === dimension.id);
  const allowMulti = dimension.multiple !== false;

  if (!existing) {
    return [...rules, { dimensionId: dimension.id, operator: "is", values: [value] }];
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

  const nextOperator = resolveRuleOperator(nextValues.length, existing.operator);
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
