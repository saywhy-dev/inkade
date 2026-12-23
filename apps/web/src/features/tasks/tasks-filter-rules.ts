import {
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  extractInlineTags,
  FILTER_RULE_OPERATORS,
  isTaskCompleted,
  normalizeFilterRules,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  type CanonicalFilterRule,
  type ProjectId,
  type SavedViewFilterRule,
  type SpaceId,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateId,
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
import type { TaskFilterState } from "./task-filters.ts";
import type { TaskStatusFilter } from "./types.ts";

export const TASK_RULE_STATUS = "status";
export const TASK_RULE_WORKFLOW_STATE = "statusId";
export const TASK_RULE_PRIORITY = "priority";
export const TASK_RULE_PROJECT = "project";
export const TASK_RULE_SPACE = "space";
export const TASK_RULE_TAG = "tag";

export const TASK_PRIORITY_NONE_VALUE = "none";

/** Seeds scalar filters as rules; `open` is the neutral default and adds no status chip. */
export function buildTaskSeedRules(filterState: TaskFilterState): readonly ActiveFilterRule[] {
  const entries: ReadonlyArray<readonly [string, string | null]> = [
    [TASK_RULE_STATUS, filterState.status === SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open ? null : filterState.status],
    [TASK_RULE_WORKFLOW_STATE, filterState.statusId],
    [TASK_RULE_PRIORITY, filterState.priority],
    [TASK_RULE_PROJECT, filterState.projectId],
    [TASK_RULE_SPACE, filterState.spaceId],
    [TASK_RULE_TAG, filterState.tag],
  ];
  return entries
    .filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
    .map(([dimensionId, value]) => ({ dimensionId, operator: "is", values: [value] }));
}

export interface TaskRuleScalars {
  readonly statusFilter: TaskStatusFilter;
  readonly statusIdFilter: WorkflowStateId | null;
  readonly priorityFilter: TaskPriority | null;
  readonly projectFilter: ProjectId | null;
  readonly spaceFilter: SpaceId | null;
  readonly tagFilter: string;
  readonly extraRuleCount: number;
}

function deriveStatusFilter(rules: readonly FilterRuleInput[]): TaskStatusFilter {
  const rule = rules.find(
    (entry) =>
      ("dimId" in entry ? entry.dimId : entry.dimensionId) === TASK_RULE_STATUS &&
      entry.values.length > 0,
  );
  if (!rule) return SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open;
  if (rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot) {
    const excludesCompleted = rule.values.includes("completed");
    const excludesOpen = rule.values.includes("open");
    const excludesAll = rule.values.includes("all");
    if (excludesCompleted && !excludesOpen && !excludesAll) return SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open;
    return SAVED_VIEW_TASK_STATUS_FILTERS.byKey.All;
  }
  const value = resolveSingleInclusionValue([rule], TASK_RULE_STATUS);
  if (!value) return SAVED_VIEW_TASK_STATUS_FILTERS.byKey.All;
  return SAVED_VIEW_TASK_STATUS_FILTERS.is(value) ? value : SAVED_VIEW_TASK_STATUS_FILTERS.byKey.All;
}

export function hasTopBarStatusFilter(rules: readonly FilterRuleInput[]): boolean {
  return rules.some(
    (entry) =>
      ("dimId" in entry ? entry.dimId : entry.dimensionId) === TASK_RULE_STATUS &&
      entry.values.length > 0,
  );
}

export function resolveAgendaShowCompletedOverride(
  rules: readonly FilterRuleInput[],
): boolean | undefined {
  if (!hasTopBarStatusFilter(rules)) return undefined;
  return deriveStatusFilter(rules) !== SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open;
}

export function normalizeCanonicalTaskRules(
  rules: readonly CanonicalFilterRule[],
): CanonicalFilterRule[] {
  return normalizeFilterRules(rules).filter(
    (rule) =>
      !(
        rule.dimId === TASK_RULE_STATUS &&
        rule.operator === FILTER_RULE_OPERATORS.byKey.Is &&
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
  const rawStatusId = resolveSingleInclusionValue(rules, TASK_RULE_WORKFLOW_STATE);
  const rawProjectId = resolveSingleInclusionValue(rules, TASK_RULE_PROJECT);
  const rawSpaceId = resolveSingleInclusionValue(rules, TASK_RULE_SPACE);

  return {
    statusFilter: deriveStatusFilter(rules),
    statusIdFilter: rawStatusId ? asWorkflowStateId(rawStatusId) : null,
    priorityFilter,
    projectFilter: rawProjectId ? asProjectId(rawProjectId) : null,
    spaceFilter: rawSpaceId ? asSpaceId(rawSpaceId) : null,
    tagFilter: resolveSingleInclusionValue(rules, TASK_RULE_TAG) ?? "",
    extraRuleCount,
  };
}

export interface TaskFilterOptionCounts {
  readonly status: Record<TaskStatusFilter, number>;
  readonly statusId: Readonly<Record<string, number>>;
  readonly priority: Record<TaskPriority, number>;
  readonly project: Readonly<Record<string, number>>;
  readonly space: Readonly<Record<string, number>>;
}

export function computeTaskFilterOptionCounts(
  allTasks: readonly TaskRecord[],
): TaskFilterOptionCounts {
  let open = 0;
  let completed = 0;
  const statusId: Record<string, number> = {};
  const priority: Record<TaskPriority, number> = {
    p1: 0,
    p2: 0,
    p3: 0,
    p4: 0,
    none: 0,
  };
  const project: Record<string, number> = {};
  const space: Record<string, number> = {};

  for (const task of allTasks) {
    if (isTaskCompleted(task)) completed += 1;
    else open += 1;

    statusId[task.statusId] = (statusId[task.statusId] ?? 0) + 1;
    priority[task.priority] = (priority[task.priority] ?? 0) + 1;
    if (task.projectId) project[task.projectId] = (project[task.projectId] ?? 0) + 1;
    space[task.spaceId] = (space[task.spaceId] ?? 0) + 1;
  }

  return { status: { open, completed, all: allTasks.length }, statusId, priority, project, space };
}

/**
 * Single task-side implementation of `is` / `is_any_of` / `is_not` for every V2 filterable
 * dimension (status, workflow statusId, priority, project, space, tag).
 */
export function matchesTaskFilterRules(
  task: TaskRecord,
  rules: readonly FilterRuleInput[],
): boolean {
  if (rules.length === 0) return true;
  const ruleById = indexFilterRules(rules);
  const statusRule = ruleById.get(TASK_RULE_STATUS);
  const status = isTaskCompleted(task) ? "completed" : "open";
  if (!statusRule?.values.includes("all") && !matchesFilterValueRule(statusRule, status)) {
    return false;
  }
  if (!matchesFilterValueRule(ruleById.get(TASK_RULE_WORKFLOW_STATE), task.statusId)) return false;
  if (!matchesFilterValueRule(ruleById.get(TASK_RULE_PRIORITY), task.priority)) return false;
  if (!matchesFilterValueRule(ruleById.get(TASK_RULE_PROJECT), task.projectId)) return false;
  if (!matchesFilterValueRule(ruleById.get(TASK_RULE_SPACE), task.spaceId)) return false;
  const tags = [...new Set([...task.tags, ...extractInlineTags(task.descriptionMarkdown)])];
  return matchesTagHierarchyRule(tags, ruleById.get(TASK_RULE_TAG));
}
