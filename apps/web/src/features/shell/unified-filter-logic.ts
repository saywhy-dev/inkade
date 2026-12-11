import type { FilterRuleOperator } from "@inkade/core";
import type React from "react";
import {
  resolveCanonicalRuleOperator,
  setCanonicalRuleOperator,
  toActiveFilterRules,
  toCanonicalFilterRules,
  toggleCanonicalRuleValue,
} from "./use-view-filter-controller.ts";

export type { FilterRuleOperator };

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
  return toActiveFilterRules(
    toggleCanonicalRuleValue(toCanonicalFilterRules(rules), dimension.id, value, {
      multiple: dimension.multiple,
      allowExclude: dimension.allowExclude,
      preferredOperator,
    }),
  );
}

export function toggleFilterRuleOperator(
  rules: readonly ActiveFilterRule[],
  dimensionId: string,
): readonly ActiveFilterRule[] {
  return rules.map((rule) => {
    if (rule.dimensionId !== dimensionId) return rule;
    const nextOp: FilterRuleOperator =
      rule.operator === "is_not" ? resolveCanonicalRuleOperator(rule.values.length, "is") : "is_not";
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
  return toActiveFilterRules(
    setCanonicalRuleOperator(toCanonicalFilterRules(rules), dimensionId, operator, allowMultiple),
  );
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
