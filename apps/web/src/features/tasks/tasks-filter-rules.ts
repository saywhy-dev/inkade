import {
  extractInlineTags,
  normalizeFilterRules,
  type CanonicalFilterRule,
  type SavedViewFilterRule,
  type TaskPriority,
  type TaskSourceEngine,
  type WorkspaceTaskItem,
} from "@inkade/core";
import {
  type ActiveFilterRule,
  indexFilterRules,
  matchesFilterValueRule,
  matchesTagHierarchyRule,
} from "../shell/unified-filter-logic.ts";
import {
  countNonScalarRules,
  decodeViewFilterParam,
  encodeViewFilterParam,
  type FilterRuleInput,
  resolveSingleInclusionValue,
  toActiveFilterRules,
  toCanonicalFilterRule,
  toCanonicalFilterRules,
} from "../shell/use-view-filter-controller.ts";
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
  const entries: ReadonlyArray<readonly [string, string | null]> = [
    [TASK_RULE_STATUS, filterState.status === "open" ? null : filterState.status],
    [TASK_RULE_PRIORITY, filterState.priority],
    [TASK_RULE_SPACE, filterState.spaceId],
    [TASK_RULE_TAG, filterState.tag],
    [TASK_RULE_ENGINE, filterState.sourceEngine],
  ];
  return entries
    .filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
    .map(([dimensionId, value]) => ({ dimensionId, operator: "is", values: [value] }));
}

export interface TaskRuleScalars {
  readonly statusFilter: TaskStatusFilter;
  readonly priorityFilter: TaskPriority | null;
  readonly sourceEngineFilter: TaskSourceEngine | null;
  readonly spaceFilter: TaskFilterState["spaceId"];
  readonly tagFilter: string;
  readonly extraRuleCount: number;
}

/**
 * Scalar status the server understands. A single inclusion maps 1:1; multi-select or exclusion
 * widens to `all` so the server returns both open and completed rows for the client-side rule pass.
 */
function deriveStatusFilter(rules: readonly FilterRuleInput[]): TaskStatusFilter {
  const rule = rules.find(
    (entry) => ("dimId" in entry ? entry.dimId : entry.dimensionId) === TASK_RULE_STATUS && entry.values.length > 0,
  );
  if (!rule) return "open";
  const value = resolveSingleInclusionValue([rule], TASK_RULE_STATUS);
  if (!value) return "all";
  return value === "open" || value === "completed" || value === "all" ? value : "all";
}

export function normalizeCanonicalTaskRules(
  rules: readonly CanonicalFilterRule[],
): CanonicalFilterRule[] {
  return normalizeFilterRules(rules).filter(
    (rule) =>
      !(
        rule.dimId === TASK_RULE_STATUS &&
        rule.operator === "is" &&
        rule.values.length === 1 &&
        rule.values[0] === "open"
      ),
  );
}

/** `open` is the Tasks default status, so an explicit single `is open` rule is the same as no rule. */
export function normalizeTaskRules(rules: readonly ActiveFilterRule[]): readonly ActiveFilterRule[] {
  return toActiveFilterRules(normalizeCanonicalTaskRules(toCanonicalFilterRules(rules)));
}

export function toSavedViewFilterRules(rules: readonly ActiveFilterRule[]): SavedViewFilterRule[] {
  return normalizeCanonicalTaskRules(toCanonicalFilterRules(rules));
}

export function fromSavedViewFilterRules(
  rules: readonly SavedViewFilterRule[] | undefined,
): readonly ActiveFilterRule[] {
  if (!rules || rules.length === 0) return [];
  return toActiveFilterRules(normalizeCanonicalTaskRules(rules));
}

export function serializeTaskFilterUrlParam(
  rules: readonly FilterRuleInput[],
): string | undefined {
  return encodeViewFilterParam(normalizeCanonicalTaskRules(rules.map(toCanonicalFilterRule)));
}

export function parseTaskFilterUrlParam(
  raw: string | null | undefined,
): readonly ActiveFilterRule[] {
  return toActiveFilterRules(normalizeCanonicalTaskRules(decodeViewFilterParam(raw)));
}

/**
 * Collapses the rule set back to the scalar contract the app still consumes (server task filter,
 * saved views, URL params). Multi-select / exclusion rules and `priority=none` stay in `rules` / `?filter=`.
 */
export function deriveTaskRuleScalars(rules: readonly FilterRuleInput[]): TaskRuleScalars {
  const extraRuleCount = countNonScalarRules(
    rules,
    (dimId, value) => !(dimId === TASK_RULE_PRIORITY && value === TASK_PRIORITY_NONE_VALUE),
  );
  const rawPriority = resolveSingleInclusionValue(rules, TASK_RULE_PRIORITY);
  const priorityFilter: TaskPriority | null =
    rawPriority === "p1" || rawPriority === "p2" || rawPriority === "p3" || rawPriority === "p4"
      ? rawPriority
      : null;
  return {
    statusFilter: deriveStatusFilter(rules),
    priorityFilter,
    sourceEngineFilter: (resolveSingleInclusionValue(rules, TASK_RULE_ENGINE) as TaskSourceEngine | undefined) ?? null,
    spaceFilter: (resolveSingleInclusionValue(rules, TASK_RULE_SPACE) as TaskFilterState["spaceId"] | undefined) ?? null,
    tagFilter: resolveSingleInclusionValue(rules, TASK_RULE_TAG) ?? "",
    extraRuleCount,
  };
}

export interface TaskFilterOptionCounts {
  readonly status: Record<TaskStatusFilter, number>;
  readonly priority: Record<TaskPriority | typeof TASK_PRIORITY_NONE_VALUE, number>;
  readonly space: Readonly<Record<string, number>>;
  readonly engine: Record<TaskSourceEngine, number>;
}

export function computeTaskFilterOptionCounts(
  allTasks: readonly WorkspaceTaskItem[],
): TaskFilterOptionCounts {
  let open = 0;
  let completed = 0;
  const priority: Record<TaskPriority | typeof TASK_PRIORITY_NONE_VALUE, number> = {
    p1: 0,
    p2: 0,
    p3: 0,
    p4: 0,
    [TASK_PRIORITY_NONE_VALUE]: 0,
  };
  const space: Record<string, number> = {};
  const engine: Record<TaskSourceEngine, number> = { outline: 0, markdown: 0 };

  for (const item of allTasks) {
    if (item.node.checked === true) completed += 1;
    else open += 1;

    const prio = item.node.priority ?? TASK_PRIORITY_NONE_VALUE;
    priority[prio] = (priority[prio] ?? 0) + 1;
    space[item.document.spaceId] = (space[item.document.spaceId] ?? 0) + 1;
    engine[isMarkdownTaskItem(item) ? TASK_ENGINE_MARKDOWN_VALUE : TASK_ENGINE_OUTLINE_VALUE] += 1;
  }

  return { status: { open, completed, all: allTasks.length }, priority, space, engine };
}

/**
 * Single task-side implementation of `is` / `is_any_of` / `is_not` for every filterable dimension
 * (status, priority, space, tag, source engine). Keeps multi-select parity with the Library.
 */
export function matchesTaskFilterRules(
  item: WorkspaceTaskItem,
  rules: readonly FilterRuleInput[],
): boolean {
  if (rules.length === 0) return true;
  const ruleById = indexFilterRules(rules);
  const statusRule = ruleById.get(TASK_RULE_STATUS);
  const status = item.node.checked === true ? "completed" : "open";
  if (!statusRule?.values.includes("all") && !matchesFilterValueRule(statusRule, status)) {
    return false;
  }
  if (
    !matchesFilterValueRule(
      ruleById.get(TASK_RULE_PRIORITY),
      item.node.priority ?? TASK_PRIORITY_NONE_VALUE,
    )
  ) {
    return false;
  }
  if (!matchesFilterValueRule(ruleById.get(TASK_RULE_SPACE), item.document.spaceId)) return false;
  const engine = isMarkdownTaskItem(item) ? TASK_ENGINE_MARKDOWN_VALUE : TASK_ENGINE_OUTLINE_VALUE;
  if (!matchesFilterValueRule(ruleById.get(TASK_RULE_ENGINE), engine)) return false;
  const tags = [...new Set([...item.document.tags, ...extractInlineTags(item.node.contentMarkdown)])];
  return matchesTagHierarchyRule(tags, ruleById.get(TASK_RULE_TAG));
}
