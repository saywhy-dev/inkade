import {
  not,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import {
  TASK_FILTER_DATE_BUCKETS,
  type CanonicalFilterRule,
  type TaskQuerySpec,
} from "@inkade/core";
import { tasks } from "../../schema/sqlite.ts";
import { escapeSqlLike } from "./helpers/index.ts";

const DATE_BUCKET_SET = new Set<string>(TASK_FILTER_DATE_BUCKETS);

function addIsoDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function completedTaskPredicate(): SQL {
  return sql`(${tasks.completedAt} IS NOT NULL OR ${tasks.canceledAt} IS NOT NULL OR EXISTS (
    SELECT 1 FROM workflow_states ws
    WHERE ws.id = ${tasks.statusId} AND ws.category IN ('completed', 'canceled')
  ))`;
}

function statusRuleCondition(rule: CanonicalFilterRule): SQL | null {
  const wantsOpen = rule.values.includes("open");
  const wantsCompleted = rule.values.includes("completed");
  if (wantsOpen === wantsCompleted) return null;
  const predicate = wantsCompleted ? completedTaskPredicate() : not(completedTaskPredicate());
  return rule.operator === "is_not" ? not(predicate) : predicate;
}

function dateTarget(): SQL {
  return sql`COALESCE(${tasks.scheduledDate}, ${tasks.dueDate})`;
}

function singleDatePredicate(value: string, today: string | null): SQL | null {
  if (!DATE_BUCKET_SET.has(value)) return sql`${dateTarget()} = ${value}`;
  if (!today) return null;
  const target = dateTarget();
  switch (value) {
    case "today":
      return sql`${target} = ${today}`;
    case "overdue":
      return sql`${target} < ${today}`;
    case "tomorrow":
      return sql`${target} = ${addIsoDays(today, 1)}`;
    case "week":
      return sql`${target} > ${addIsoDays(today, 1)} AND ${target} <= ${addIsoDays(today, 7)}`;
    case "upcoming":
      return sql`${target} > ${addIsoDays(today, 7)}`;
    case "anytime":
      return sql`${tasks.scheduledDate} IS NULL AND ${tasks.dueDate} IS NULL`;
    default:
      return null;
  }
}

function dateRuleCondition(rule: CanonicalFilterRule, today: string | null): SQL | null {
  const predicates = rule.values
    .map((value) => singleDatePredicate(value, today))
    .filter((value): value is SQL => value !== null);
  const any = or(...predicates);
  if (!any) return null;
  return rule.operator === "is_not" ? not(any) : any;
}

function tagClause(value: string): SQL {
  const normalized = value.trim().replace(/^#+/, "").toLowerCase();
  const prefix = `${escapeSqlLike(normalized)}/%`;
  return sql`(et.tag_key = ${normalized} OR et.tag_key LIKE ${prefix} ESCAPE '\\')`;
}

function tagRuleCondition(rule: CanonicalFilterRule, workspaceId: string): SQL {
  const any = sql.join(rule.values.map(tagClause), sql` OR `);
  const exists = sql`EXISTS (
    SELECT 1 FROM entity_tags et
    WHERE et.workspace_id = ${workspaceId}
      AND et.entity_type = 'task'
      AND et.entity_id = ${tasks.id}
      AND et.deleted_at IS NULL
      AND (${any})
  )`;
  return rule.operator === "is_not" ? not(exists) : exists;
}

function adeRuleCondition(rule: CanonicalFilterRule, workspaceId: string): SQL | null {
  const any = sql`(${tasks.delegatedBindingId} IS NOT NULL OR EXISTS (
    SELECT 1 FROM ade_thread_bindings b
    WHERE b.workspace_id = ${workspaceId} AND b.target_type = 'task' AND b.target_id = ${tasks.id}
  ))`;
  return rule.operator === "is_not" ? not(any) : any;
}

function nullableInCondition(
  column: SQLWrapper,
  values: readonly string[],
  exclude: boolean,
): SQL {
  const list = sql.join(values.map((value) => sql`${value}`), sql`, `);
  if (exclude) return sql`(${column} IS NULL OR ${column} NOT IN (${list}))`;
  return sql`${column} IN (${list})`;
}

function columnInCondition(column: SQLWrapper, values: readonly string[], exclude: boolean): SQL {
  const list = sql.join(values.map((value) => sql`${value}`), sql`, `);
  return exclude ? sql`${column} NOT IN (${list})` : sql`${column} IN (${list})`;
}

/** Builds one SQL predicate per canonical rule; unknown dimensions are ignored. */
export function buildTaskRuleConditions(workspaceId: string, spec: TaskQuerySpec): SQL[] {
  const conditions: SQL[] = [];
  for (const rule of spec.rules) {
    let condition: SQL | null = null;
    switch (rule.dimId) {
      case "space":
        condition = columnInCondition(tasks.spaceId, rule.values, rule.operator === "is_not");
        break;
      case "project":
        condition = nullableInCondition(tasks.projectId, rule.values, rule.operator === "is_not");
        break;
      case "statusId":
        condition = columnInCondition(tasks.statusId, rule.values, rule.operator === "is_not");
        break;
      case "priority":
        condition = columnInCondition(tasks.priority, rule.values, rule.operator === "is_not");
        break;
      case "assignee":
        condition = nullableInCondition(tasks.assigneeId, rule.values, rule.operator === "is_not");
        break;
      case "status":
        condition = statusRuleCondition(rule);
        break;
      case "date":
        condition = dateRuleCondition(rule, spec.today);
        break;
      case "tag":
        condition = tagRuleCondition(rule, workspaceId);
        break;
      case "ade":
        condition = adeRuleCondition(rule, workspaceId);
        break;
      default:
        condition = null;
    }
    if (condition) conditions.push(condition);
  }
  return conditions;
}

/** Full-text task predicate shared by list/search counts (key, title, body, tags, project name). */
export function buildTaskKeywordCondition(pattern: string, workspaceId: string): SQL {
  return sql`(
    ${tasks.taskKey} LIKE ${pattern} ESCAPE '\\'
    OR ${tasks.title} LIKE ${pattern} ESCAPE '\\'
    OR ${tasks.descriptionText} LIKE ${pattern} ESCAPE '\\'
    OR ${tasks.descriptionMarkdown} LIKE ${pattern} ESCAPE '\\'
    OR EXISTS (
      SELECT 1 FROM entity_tags et
      WHERE et.workspace_id = ${workspaceId}
        AND et.entity_type = 'task'
        AND et.entity_id = ${tasks.id}
        AND et.deleted_at IS NULL
        AND et.tag_key LIKE ${pattern} ESCAPE '\\'
    )
    OR EXISTS (
      SELECT 1 FROM projects p
      WHERE p.workspace_id = ${workspaceId}
        AND p.id = ${tasks.projectId}
        AND p.name LIKE ${pattern} ESCAPE '\\'
    )
  )`;
}
