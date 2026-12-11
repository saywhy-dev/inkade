import {
  extractInlineTags,
  safeDecodeUriComponent,
  tagMatchesHierarchyFilter,
  type SavedViewFilterRule,
  type TaskPriority,
  type TaskSourceEngine,
  type WorkspaceTaskItem,
} from "@inkade/core";
import {
  type ActiveFilterRule,
  matchesFilterValueRule,
  parseFilterRules,
  serializeFilterRules,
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

/** `open` is the Tasks default status, so an explicit single `is open` rule is the same as no rule. */
export function normalizeTaskRules(rules: readonly ActiveFilterRule[]): readonly ActiveFilterRule[] {
  return rules.filter(
    (rule) =>
      rule.values.length > 0 &&
      !(
        rule.dimensionId === TASK_RULE_STATUS &&
        rule.operator === "is" &&
        rule.values.length === 1 &&
        rule.values[0] === "open"
      ),
  );
}

export function toSavedViewFilterRules(rules: readonly ActiveFilterRule[]): SavedViewFilterRule[] {
  return normalizeTaskRules(rules).map((rule) => ({
    dimId: rule.dimensionId,
    operator: rule.operator,
    values: [...rule.values],
  }));
}

export function fromSavedViewFilterRules(
  rules: readonly SavedViewFilterRule[] | undefined,
): readonly ActiveFilterRule[] {
  if (!rules || rules.length === 0) return [];
  return normalizeTaskRules(
    rules.map((rule) => ({
      dimensionId: rule.dimId,
      operator: rule.operator,
      values: [...rule.values],
    })),
  );
}

function safeDecodeRuleValue(raw: string): string {
  return safeDecodeUriComponent(raw) ?? raw;
}

export function serializeTaskFilterUrlParam(
  rules: readonly ActiveFilterRule[],
): string | undefined {
  const normalized = normalizeTaskRules(rules);
  if (normalized.length === 0) return undefined;
  const encoded = serializeFilterRules(
    normalized.map((rule) => ({
      ...rule,
      values: rule.values.map((value) => encodeURIComponent(value)),
    })),
  );
  return encoded.length > 0 ? encoded : undefined;
}

export function parseTaskFilterUrlParam(
  raw: string | null | undefined,
): readonly ActiveFilterRule[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const json: unknown = JSON.parse(trimmed);
      if (Array.isArray(json)) {
        const mapped: ActiveFilterRule[] = [];
        for (const entry of json) {
          if (!entry || typeof entry !== "object") continue;
          const record = entry as Record<string, unknown>;
          const dimensionId =
            typeof record.dimensionId === "string"
              ? record.dimensionId
              : typeof record.dimId === "string"
                ? record.dimId
                : "";
          const operator = record.operator;
          const rawValues = Array.isArray(record.values) ? record.values : [];
          const values = rawValues.filter((v): v is string => typeof v === "string" && v.length > 0);
          if (
            dimensionId &&
            (operator === "is" || operator === "is_any_of" || operator === "is_not") &&
            values.length > 0
          ) {
            mapped.push({ dimensionId, operator, values });
          }
        }
        return normalizeTaskRules(mapped);
      }
    } catch {
      return [];
    }
  }
  const parsed = parseFilterRules(trimmed);
  return normalizeTaskRules(
    parsed.map((rule) => ({
      ...rule,
      values: rule.values.map(safeDecodeRuleValue),
    })),
  );
}

/**
 * Collapses the rule set back to the scalar contract the app still consumes (server task filter,
 * saved views, URL params). Multi-select / exclusion rules and `priority=none` stay in `rules` / `?filter=`.
 */
export function deriveTaskRuleScalars(rules: readonly ActiveFilterRule[]): TaskRuleScalars {
  let extraRuleCount = 0;
  for (const rule of rules) {
    if (rule.values.length === 0) continue;
    const isPriorityNone =
      rule.dimensionId === TASK_RULE_PRIORITY && rule.values[0] === TASK_PRIORITY_NONE_VALUE;
    const scalarExpressible = rule.operator === "is" && rule.values.length === 1 && !isPriorityNone;
    if (!scalarExpressible) extraRuleCount += 1;
  }
  const rawPriority = singleValue(rules, TASK_RULE_PRIORITY);
  const priorityFilter: TaskPriority | null =
    rawPriority === "p1" || rawPriority === "p2" || rawPriority === "p3" || rawPriority === "p4"
      ? rawPriority
      : null;
  return {
    statusFilter: deriveStatusFilter(rules),
    priorityFilter,
    sourceEngineFilter: (singleValue(rules, TASK_RULE_ENGINE) as TaskSourceEngine | null) ?? null,
    spaceFilter: (singleValue(rules, TASK_RULE_SPACE) as TaskFilterState["spaceId"]) ?? null,
    tagFilter: singleValue(rules, TASK_RULE_TAG) ?? "",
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

    const itemEngine = isMarkdownTaskItem(item)
      ? TASK_ENGINE_MARKDOWN_VALUE
      : TASK_ENGINE_OUTLINE_VALUE;
    engine[itemEngine] += 1;
  }

  return {
    status: { open, completed, all: allTasks.length },
    priority,
    space,
    engine,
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
