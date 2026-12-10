import {
  extractInlineTags,
  tagMatchesHierarchyFilter,
  type TaskPriority,
  type TaskSourceEngine,
  type WorkspaceTaskItem,
} from "@inkade/core";
import {
  type ActiveFilterRule,
  matchesFilterValueRule,
} from "../shell/unified-filter-logic.ts";
import { isMarkdownTaskItem } from "../shared/task-presenters.ts";
import type { TaskFilterState } from "./task-filters.ts";
import type { TaskStatusFilter } from "./types.ts";

export const TASK_RULE_STATUS = "status";
export const TASK_RULE_PRIORITY = "priority";
export const TASK_RULE_SPACE = "space";
export const TASK_RULE_TAG = "tag";
export const TASK_RULE_ENGINE = "engine";

export const TASK_PRIORITY_NONE_VALUE = "none";
export const TASK_ENGINE_OUTLINE_VALUE: TaskSourceEngine = "outline";
export const TASK_ENGINE_MARKDOWN_VALUE: TaskSourceEngine = "markdown";

/** Seeds scalar filters as rules; `open` is the neutral default and adds no status chip. */
export function buildTaskSeedRules(filterState: TaskFilterState): readonly ActiveFilterRule[] {
  const rules: ActiveFilterRule[] = [];
  if (filterState.status !== "open") {
    rules.push({ dimensionId: TASK_RULE_STATUS, operator: "is", values: [filterState.status] });
  }
  if (filterState.priority) {
    rules.push({ dimensionId: TASK_RULE_PRIORITY, operator: "is", values: [filterState.priority] });
  }
  if (filterState.spaceId) {
    rules.push({ dimensionId: TASK_RULE_SPACE, operator: "is", values: [filterState.spaceId] });
  }
  if (filterState.tag) {
    rules.push({ dimensionId: TASK_RULE_TAG, operator: "is", values: [filterState.tag] });
  }
  if (filterState.sourceEngine) {
    rules.push({ dimensionId: TASK_RULE_ENGINE, operator: "is", values: [filterState.sourceEngine] });
  }
  return rules;
}

export interface TaskRuleScalars {
  readonly statusFilter: TaskStatusFilter;
  readonly priorityFilter: TaskPriority | null;
  readonly sourceEngineFilter: TaskSourceEngine | null;
  readonly spaceFilter: TaskFilterState["spaceId"];
  readonly tagFilter: string;
  readonly extraRuleCount: number;
}

function singleValue(rules: readonly ActiveFilterRule[], dimensionId: string): string | null {
  const rule = rules.find((entry) => entry.dimensionId === dimensionId);
  if (!rule || rule.operator !== "is" || rule.values.length !== 1) return null;
  return rule.values[0] ?? null;
}

/**
 * Scalar status the server understands. A single inclusion maps 1:1; multi-select or exclusion
 * widens to `all` so the server returns both open and completed rows for the client-side rule pass.
 */
function deriveStatusFilter(rules: readonly ActiveFilterRule[]): TaskStatusFilter {
  const rule = rules.find(
    (entry) => entry.dimensionId === TASK_RULE_STATUS && entry.values.length > 0,
  );
  if (!rule) return "open";
  if (rule.operator !== "is" || rule.values.length !== 1) return "all";
  const value = rule.values[0];
  return value === "open" || value === "completed" || value === "all" ? value : "all";
}

/**
 * Collapses the rule set back to the scalar contract the app still consumes (server task filter,
 * saved views, URL params). Multi-select / exclusion rules are enforced client-side instead.
 */
export function deriveTaskRuleScalars(rules: readonly ActiveFilterRule[]): TaskRuleScalars {
  let extraRuleCount = 0;
  for (const rule of rules) {
    if (rule.values.length === 0) continue;
    const scalarExpressible = rule.operator === "is" && rule.values.length === 1;
    if (!scalarExpressible) extraRuleCount += 1;
  }
  return {
    statusFilter: deriveStatusFilter(rules),
    priorityFilter: (singleValue(rules, TASK_RULE_PRIORITY) as TaskPriority | null) ?? null,
    sourceEngineFilter: (singleValue(rules, TASK_RULE_ENGINE) as TaskSourceEngine | null) ?? null,
    spaceFilter: (singleValue(rules, TASK_RULE_SPACE) as TaskFilterState["spaceId"]) ?? null,
    tagFilter: singleValue(rules, TASK_RULE_TAG) ?? "",
    extraRuleCount,
  };
}

function resolveTaskItemStatusValue(item: WorkspaceTaskItem): Exclude<TaskStatusFilter, "all"> {
  return item.node.checked === true ? "completed" : "open";
}

function resolveTaskItemEngine(item: WorkspaceTaskItem): TaskSourceEngine {
  return isMarkdownTaskItem(item) ? TASK_ENGINE_MARKDOWN_VALUE : TASK_ENGINE_OUTLINE_VALUE;
}

function collectTaskItemTags(item: WorkspaceTaskItem): readonly string[] {
  return [...new Set([...item.document.tags, ...extractInlineTags(item.node.contentMarkdown)])];
}

function matchesTagRule(item: WorkspaceTaskItem, rule: ActiveFilterRule | undefined): boolean {
  if (!rule || rule.values.length === 0) return true;
  const wanted = rule.values.map((value) => value.replace(/^#/u, "").trim()).filter(Boolean);
  const hit = collectTaskItemTags(item).some((tag) =>
    wanted.some((value) => tagMatchesHierarchyFilter(tag, value)),
  );
  return rule.operator === "is_not" ? !hit : hit;
}

function matchesStatusRule(
  item: WorkspaceTaskItem,
  rule: ActiveFilterRule | undefined,
): boolean {
  if (!rule || rule.values.length === 0) return true;
  if (rule.values.includes("all")) return true;
  const status = resolveTaskItemStatusValue(item);
  const hit = rule.values.includes(status);
  return rule.operator === "is_not" ? !hit : hit;
}

/**
 * Single task-side implementation of `is` / `is_any_of` / `is_not` for every filterable dimension
 * (status, priority, space, tag, source engine). Keeps multi-select parity with the Library.
 */
export function matchesTaskFilterRules(
  item: WorkspaceTaskItem,
  rules: readonly ActiveFilterRule[],
): boolean {
  if (rules.length === 0) return true;
  const ruleById = new Map(rules.map((rule) => [rule.dimensionId, rule]));
  if (!matchesStatusRule(item, ruleById.get(TASK_RULE_STATUS))) return false;
  if (
    !matchesFilterValueRule(
      ruleById.get(TASK_RULE_PRIORITY),
      item.node.priority ?? TASK_PRIORITY_NONE_VALUE,
    )
  ) {
    return false;
  }
  if (!matchesFilterValueRule(ruleById.get(TASK_RULE_SPACE), item.document.spaceId)) return false;
  if (!matchesFilterValueRule(ruleById.get(TASK_RULE_ENGINE), resolveTaskItemEngine(item))) {
    return false;
  }
  if (!matchesTagRule(item, ruleById.get(TASK_RULE_TAG))) return false;
  return true;
}
