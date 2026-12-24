import { defineLiteralSet } from "./domain-literals.ts";
import {
  FILTER_RULE_OPERATORS,
  TASK_FILTER_DATE_BUCKETS,
  TASK_SCHEDULED_STATES,
  WORKFLOW_STATE_CATEGORIES,
  type TaskScheduledState,
  type WorkflowStateCategory,
} from "./domain-constants-pure.ts";
import {
  decodeFilterRulesFromParam,
  normalizeFilterRules,
  type CanonicalFilterRule,
} from "./filter-rules-pure.ts";
import { classifyTaskBucket, isTaskCompleted } from "./task-timing-pure.ts";

/** Task dimensions that can be normalized into SQL/replica predicates before pagination. */
export const TASK_FILTER_RULE_DIMENSIONS = /*#__PURE__*/ defineLiteralSet([
  "space",
  "project",
  "statusId",
  "status",
  "priority",
  "assignee",
  "tag",
  "date",
  "ade",
]);
export type TaskFilterRuleDimension = (typeof TASK_FILTER_RULE_DIMENSIONS.values)[number];

export interface TaskQuerySpecInput {
  readonly spaceId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly statusId?: string | null | undefined;
  readonly statusCategory?: WorkflowStateCategory | null | undefined;
  readonly priority?: string | null | undefined;
  readonly assigneeId?: string | null | undefined;
  readonly tag?: string | null | undefined;
  readonly milestoneId?: string | null | undefined;
  readonly parentTaskId?: string | null | undefined;
  readonly delegatedBindingId?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledState?: TaskScheduledState | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly dateBucket?: string | null | undefined;
  readonly today?: string | null | undefined;
  readonly filterRules?: string | null | undefined;
  readonly q?: string | null | undefined;
  readonly includeCompleted?: boolean | null | undefined;
  readonly includeTrashed?: boolean | null | undefined;
  readonly trashedOnly?: boolean | null | undefined;
}

/** Canonical task query: every filter is resolved before SQL/replica pagination and counting. */
export interface TaskQuerySpec {
  readonly q: string | null;
  readonly rules: readonly CanonicalFilterRule[];
  readonly includeCompleted: boolean;
  readonly includeTrashed: boolean;
  readonly trashedOnly: boolean;
  readonly today: string | null;
  readonly statusCategory: WorkflowStateCategory | null;
  readonly milestoneId: string | null;
  readonly parentTaskId: string | null;
  readonly delegatedBindingId: string | null;
  readonly scheduledDate: string | null;
  readonly scheduledState: Exclude<TaskScheduledState, "all"> | null;
  readonly dueDate: string | null;
}

export interface TaskQueryMatchContext {
  readonly tags?: readonly string[] | undefined;
  readonly statusCategory?: WorkflowStateCategory | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly hasAdeBinding?: boolean | undefined;
  readonly today?: string | null | undefined;
}

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function pushScalarRule(
  rules: CanonicalFilterRule[],
  dimId: TaskFilterRuleDimension,
  value: string | null | undefined,
): void {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed) rules.push({ dimId, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [trimmed] });
}

function resolveStatusCategoryRule(
  statusCategory: WorkflowStateCategory | null | undefined,
): CanonicalFilterRule | null {
  if (statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed || statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled) {
    return { dimId: "status", operator: FILTER_RULE_OPERATORS.byKey.Is, values: ["completed"] };
  }
  return null;
}

function collectScalarRules(input: TaskQuerySpecInput): CanonicalFilterRule[] {
  const rules: CanonicalFilterRule[] = [];
  pushScalarRule(rules, "space", input.spaceId);
  pushScalarRule(rules, "project", input.projectId);
  pushScalarRule(rules, "statusId", input.statusId);
  pushScalarRule(rules, "priority", input.priority);
  pushScalarRule(rules, "assignee", input.assigneeId);
  pushScalarRule(rules, "tag", input.tag);
  const statusRule = resolveStatusCategoryRule(input.statusCategory);
  if (statusRule) rules.push(statusRule);
  if (input.dateBucket && input.dateBucket !== ("all" as string)) {
    pushScalarRule(rules, "date", input.dateBucket);
  }
  return rules;
}

function normalizeTaskStatusAllRule(rules: readonly CanonicalFilterRule[]): {
  readonly rules: CanonicalFilterRule[];
  readonly impliesIncludeCompleted: boolean;
} {
  let impliesIncludeCompleted = false;
  const nextRules: CanonicalFilterRule[] = [];
  for (const rule of rules) {
    const isPositiveStatus =
      rule.dimId === "status" &&
      (rule.operator === FILTER_RULE_OPERATORS.byKey.Is ||
        rule.operator === FILTER_RULE_OPERATORS.byKey.IsAnyOf);
    const matchesAll =
      isPositiveStatus &&
      (rule.values.includes("all") ||
        (rule.values.includes("open") && rule.values.includes("completed")));
    if (matchesAll) {
      impliesIncludeCompleted = true;
      continue;
    }
    nextRules.push(rule);
  }
  return { rules: nextRules, impliesIncludeCompleted };
}

/** Normalizes scalar task filters and encoded canonical rules into a single executable spec. */
export function buildTaskQuerySpec(input: TaskQuerySpecInput): TaskQuerySpec {
  const decoded = decodeFilterRulesFromParam(input.filterRules);
  const rawRules = normalizeFilterRules([...decoded, ...collectScalarRules(input)]).filter((rule) =>
    TASK_FILTER_RULE_DIMENSIONS.is(rule.dimId),
  );
  const { rules, impliesIncludeCompleted } = normalizeTaskStatusAllRule(rawRules);
  const trashedOnly = input.trashedOnly === true;
  const q = typeof input.q === "string" ? input.q.trim().toLowerCase() : "";
  return {
    q: q || null,
    rules,
    includeCompleted: input.includeCompleted === true || impliesIncludeCompleted,
    includeTrashed: input.includeTrashed === true || trashedOnly,
    trashedOnly,
    today: typeof input.today === "string" && input.today.length > 0 ? input.today : null,
    statusCategory: input.statusCategory ?? null,
    milestoneId: nonEmpty(input.milestoneId),
    parentTaskId: nonEmpty(input.parentTaskId),
    delegatedBindingId: nonEmpty(input.delegatedBindingId),
    scheduledDate: nonEmpty(input.scheduledDate),
    scheduledState:
      input.scheduledState === TASK_SCHEDULED_STATES.byKey.Scheduled || input.scheduledState === TASK_SCHEDULED_STATES.byKey.Unscheduled
        ? input.scheduledState
        : null,
    dueDate: nonEmpty(input.dueDate),
  };
}

function taskStatusValue(
  task: { readonly completedAt?: string | null | undefined; readonly canceledAt?: string | null | undefined },
  context: TaskQueryMatchContext,
): string {
  if (isTaskCompleted(task)) return "completed";
  if (context.statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed || context.statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled) {
    return "completed";
  }
  return "open";
}

function taskTags(task: { readonly tags?: readonly string[] | undefined }, context: TaskQueryMatchContext): string[] {
  return [...new Set([...(task.tags ?? []), ...(context.tags ?? [])])];
}

/** Single source of truth for whether completed tasks enter a query before dimension rules run. */
export function shouldIncludeCompletedTasks(spec: TaskQuerySpec): boolean {
  return (
    spec.includeCompleted ||
    spec.statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed ||
    spec.statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled ||
    spec.rules.some((rule) => rule.dimId === "status")
  );
}

function taskDateValues(
  task: {
    readonly scheduledDate?: string | null | undefined;
    readonly dueDate?: string | null | undefined;
    readonly completedAt?: string | null | undefined;
    readonly canceledAt?: string | null | undefined;
  },
  context: TaskQueryMatchContext,
): string[] {
  const today = context.today ?? null;
  const effectiveDate = task.scheduledDate ?? task.dueDate ?? null;
  if (!today) return effectiveDate ? [effectiveDate] : [];
  const bucket =
    taskStatusValue(task, context) === "completed" ? "completed" : classifyTaskBucket(task, today);
  return effectiveDate ? [bucket, effectiveDate] : [bucket];
}

function ruleActualValues(
  dimId: string,
  task: {
    readonly spaceId: string;
    readonly projectId?: string | null | undefined;
    readonly statusId: string;
    readonly priority: string;
    readonly assigneeId?: string | null | undefined;
    readonly delegatedBindingId?: string | null | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly scheduledDate?: string | null | undefined;
    readonly dueDate?: string | null | undefined;
    readonly completedAt?: string | null | undefined;
    readonly canceledAt?: string | null | undefined;
  },
  context: TaskQueryMatchContext,
): readonly string[] {
  switch (dimId) {
    case "space":
      return [task.spaceId];
    case "project":
      return task.projectId ? [task.projectId] : [];
    case "statusId":
      return [task.statusId];
    case "status":
      return [taskStatusValue(task, context)];
    case "priority":
      return [task.priority];
    case "assignee":
      return task.assigneeId ? [task.assigneeId] : [];
    case "tag":
      return taskTags(task, context);
    case "date":
      return taskDateValues(task, context);
    case "ade":
      return [task.delegatedBindingId || context.hasAdeBinding ? "true" : "false"];
    default:
      return [];
  }
}

function normalizeTagValue(value: string): string {
  return value.trim().replace(/^#+/, "").toLowerCase();
}

function tagValueMatches(actualTag: string, filterTag: string): boolean {
  const actual = normalizeTagValue(actualTag);
  const filter = normalizeTagValue(filterTag);
  if (!filter) return true;
  return actual === filter || actual.startsWith(`${filter}/`);
}

interface DateRuleContext {
  readonly effectiveDate: string | null;
  readonly hasToday: boolean;
}

function valueMatches(
  rule: CanonicalFilterRule,
  actualValues: readonly string[],
  value: string,
  dateContext: DateRuleContext,
): boolean {
  if (rule.dimId === "tag") return actualValues.some((tag) => tagValueMatches(tag, value));
  if (rule.dimId === "date") {
    if (TASK_FILTER_DATE_BUCKETS.is(value)) {
      return dateContext.hasToday && actualValues[0] === value;
    }
    return dateContext.effectiveDate === value;
  }
  return actualValues.includes(value);
}

function matchesRule(
  rule: CanonicalFilterRule,
  actualValues: readonly string[],
  dateContext: DateRuleContext,
): boolean {
  if (
    rule.dimId === "status" &&
    rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot &&
    rule.values.includes("all")
  ) {
    return false;
  }
  const matched = rule.values.some((value) => valueMatches(rule, actualValues, value, dateContext));
  return rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot ? !matched : matched;
}

function matchesTaskSearch(
  task: {
    readonly taskKey?: string | null | undefined;
    readonly title: string;
    readonly descriptionText?: string | null | undefined;
    readonly descriptionMarkdown?: string | null | undefined;
    readonly tags?: readonly string[] | undefined;
  },
  context: TaskQueryMatchContext,
  q: string,
): boolean {
  const haystack = [
    task.taskKey ?? "",
    task.title,
    task.descriptionText ?? "",
    task.descriptionMarkdown ?? "",
    ...(task.tags ?? []),
    context.projectName ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

/**
 * Shared local matcher used by the offline replica and Web selectors. Server SQL derives its
 * predicates from the same `TaskQuerySpec`, so filtering happens before pagination everywhere.
 */
export function matchesTaskQuerySpec(
  task: {
    readonly spaceId: string;
    readonly projectId?: string | null | undefined;
    readonly milestoneId?: string | null | undefined;
    readonly parentTaskId?: string | null | undefined;
    readonly statusId: string;
    readonly priority: string;
    readonly assigneeId?: string | null | undefined;
    readonly delegatedBindingId?: string | null | undefined;
    readonly taskKey?: string | null | undefined;
    readonly title: string;
    readonly descriptionText?: string | null | undefined;
    readonly descriptionMarkdown?: string | null | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly scheduledDate?: string | null | undefined;
    readonly dueDate?: string | null | undefined;
    readonly completedAt?: string | null | undefined;
    readonly canceledAt?: string | null | undefined;
    readonly trashedAt?: string | null | undefined;
  },
  spec: TaskQuerySpec,
  context: TaskQueryMatchContext = {},
): boolean {
  if (spec.trashedOnly) {
    if (!task.trashedAt) return false;
  } else if (!spec.includeTrashed && task.trashedAt) {
    return false;
  }
  if (!shouldIncludeCompletedTasks(spec) && taskStatusValue(task, context) === "completed") {
    return false;
  }
  if (spec.statusCategory && context.statusCategory !== spec.statusCategory) return false;
  if (spec.milestoneId && task.milestoneId !== spec.milestoneId) return false;
  if (spec.parentTaskId && task.parentTaskId !== spec.parentTaskId) return false;
  if (spec.delegatedBindingId && task.delegatedBindingId !== spec.delegatedBindingId) return false;
  if (spec.scheduledDate && task.scheduledDate !== spec.scheduledDate) return false;
  if (spec.scheduledState === TASK_SCHEDULED_STATES.byKey.Scheduled && !task.scheduledDate) return false;
  if (spec.scheduledState === TASK_SCHEDULED_STATES.byKey.Unscheduled && Boolean(task.scheduledDate)) return false;
  if (spec.dueDate && task.dueDate !== spec.dueDate) return false;
  if (spec.q && !matchesTaskSearch(task, context, spec.q)) return false;
  const resolvedToday = context.today ?? spec.today;
  const ruleContext = resolvedToday ? { ...context, today: resolvedToday } : context;
  const dateContext: DateRuleContext = {
    effectiveDate: task.scheduledDate ?? task.dueDate ?? null,
    hasToday: typeof resolvedToday === "string" && resolvedToday.length > 0,
  };
  for (const rule of spec.rules) {
    if (
      rule.dimId === "date" &&
      !resolvedToday &&
      rule.values.every((value) => TASK_FILTER_DATE_BUCKETS.is(value))
    ) {
      continue;
    }
    if (!matchesRule(rule, ruleActualValues(rule.dimId, task, ruleContext), dateContext)) {
      return false;
    }
  }
  return true;
}
