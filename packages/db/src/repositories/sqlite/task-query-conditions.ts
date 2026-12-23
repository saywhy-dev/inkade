import {
  FILTER_RULE_OPERATORS,
  TASK_FILTER_DATE_BUCKETS,
  TASK_SCHEDULED_STATES,
  WORKFLOW_STATE_CATEGORIES,
  type CanonicalFilterRule,
  type ObjectQueryFilterBranch,
  type ObjectQueryFilterClause,
  type ObjectQueryFilterLeaf,
  type TaskQuerySpec,
  type TaskScheduledState,
  QUERY_FILTER_OPERATORS,
} from "@inkade/core";
import { escapeSqlLike, type SqliteRepoContext } from "./helpers/index.ts";
import { lowerTagKeyExpr } from "./helpers/query-index-expressions.ts";

const DATE_BUCKET_SET = new Set<string>(TASK_FILTER_DATE_BUCKETS.values);

function addIsoDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const TERMINAL_WORKFLOW_CATEGORIES = [
  WORKFLOW_STATE_CATEGORIES.byKey.Completed,
  WORKFLOW_STATE_CATEGORIES.byKey.Canceled,
] as const;
const TERMINAL_WORKFLOW_CATEGORIES_PH = TERMINAL_WORKFLOW_CATEGORIES.map(() => "?").join(", ");

function fetchTerminalWorkflowStatusIdsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
): string[] {
  const rows = ctx.sqlite
    .query<{ readonly id: string }, string[]>(
      `SELECT id FROM workflow_states WHERE workspace_id = ? AND category IN (${TERMINAL_WORKFLOW_CATEGORIES_PH})`,
    )
    .all(workspaceId, ...TERMINAL_WORKFLOW_CATEGORIES);
  return rows.map((r) => r.id);
}

function completedBranchLeaves(terminalStatusIds: readonly string[]): ObjectQueryFilterLeaf[] {
  const branches: ObjectQueryFilterLeaf[] = [
    { field: "completed_at", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
    { field: "canceled_at", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
  ];
  if (terminalStatusIds.length > 0) {
    branches.push({ field: "status_id", op: QUERY_FILTER_OPERATORS.byKey.In, value: [...terminalStatusIds] });
  }
  return branches;
}

function buildOpenFilters(terminalStatusIds: readonly string[]): ObjectQueryFilterLeaf[] {
  const out: ObjectQueryFilterLeaf[] = [
    { field: "completed_at", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
    { field: "canceled_at", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
  ];
  for (const tid of terminalStatusIds) {
    out.push({ field: "status_id", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: tid });
  }
  return out;
}

function appendBooleanFilters(
  filters: ObjectQueryFilterClause[],
  rule: CanonicalFilterRule,
  wantsTrue: boolean,
  wantsFalse: boolean,
  positiveBranch: ObjectQueryFilterClause,
  negativeLeaves: readonly ObjectQueryFilterLeaf[],
): { readonly failClosed: boolean } {
  if (wantsTrue && wantsFalse) {
    return { failClosed: rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot };
  }
  if (!wantsTrue && !wantsFalse) {
    return { failClosed: rule.operator !== FILTER_RULE_OPERATORS.byKey.IsNot };
  }
  const wantPositive = rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot ? !wantsTrue : wantsTrue;
  if (wantPositive) {
    filters.push(positiveBranch);
  } else {
    filters.push(...negativeLeaves);
  }
  return { failClosed: false };
}

function buildNullableColumnInClause(
  field: "project_id" | "assignee_id",
  values: readonly string[],
  exclude: boolean,
): ObjectQueryFilterClause {
  if (!exclude) {
    return { field, op: QUERY_FILTER_OPERATORS.byKey.In, value: [...values] };
  }
  const neqLeaves: ObjectQueryFilterLeaf[] = values.map((v) => ({
    field,
    op: "neq",
    value: v,
  }));
  return {
    or: [
      { field, op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
      neqLeaves.length === 1 && neqLeaves[0] ? neqLeaves[0] : { and: neqLeaves },
    ],
  };
}

function buildNonNullColumnInClauses(
  field: "space_id" | "status_id" | "priority",
  values: readonly string[],
  exclude: boolean,
): ObjectQueryFilterClause[] {
  if (!exclude) {
    return [{ field, op: QUERY_FILTER_OPERATORS.byKey.In, value: [...values] }];
  }
  return values.map((v) => ({ field, op: "neq", value: v }));
}

function positiveDateBranchesForValue(value: string, today: string | null): ObjectQueryFilterBranch[] {
  if (!DATE_BUCKET_SET.has(value)) {
    return [
      { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value },
      {
        and: [
          { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
          { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value },
        ],
      },
    ];
  }
  if (!today) return [];
  switch (value) {
    case "today":
      return [
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: today },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: today },
          ],
        },
      ];
    case "overdue":
      return [
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Lt, value: today },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Lt, value: today },
          ],
        },
      ];
    case "tomorrow": {
      const p1 = addIsoDays(today, 1);
      return [
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: p1 },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: p1 },
          ],
        },
      ];
    }
    case "week": {
      const p1 = addIsoDays(today, 1);
      const p7 = addIsoDays(today, 7);
      return [
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Gt, value: p1 },
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Lte, value: p7 },
          ],
        },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Gt, value: p1 },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Lte, value: p7 },
          ],
        },
      ];
    }
    case "upcoming": {
      const p7 = addIsoDays(today, 7);
      return [
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Gt, value: p7 },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Gt, value: p7 },
          ],
        },
      ];
    }
    case "anytime":
      return [
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
          ],
        },
      ];
    default:
      return [];
  }
}

function negatedTargetDateBranches(value: string, today: string | null): ObjectQueryFilterBranch[] | null {
  const bothNull: ObjectQueryFilterBranch = {
    and: [
      { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
      { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
    ],
  };
  if (!DATE_BUCKET_SET.has(value)) {
    return [
      bothNull,
      {
        and: [
          { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
          { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value },
        ],
      },
      {
        and: [
          { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
          { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
          { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value },
        ],
      },
    ];
  }
  if (!today) return null;
  switch (value) {
    case "today":
    case "tomorrow": {
      const d = value === "today" ? today : addIsoDays(today, 1);
      return [
        bothNull,
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: d },
          ],
        },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: d },
          ],
        },
      ];
    }
    case "overdue":
      return [
        bothNull,
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Gte, value: today },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Gte, value: today },
          ],
        },
      ];
    case "upcoming": {
      const p7 = addIsoDays(today, 7);
      return [
        bothNull,
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Lte, value: p7 },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Lte, value: p7 },
          ],
        },
      ];
    }
    case "week": {
      const p1 = addIsoDays(today, 1);
      const p7 = addIsoDays(today, 7);
      return [
        bothNull,
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Lte, value: p1 },
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Gt, value: p7 },
        {
          and: [
            { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
            {
              or: [
                { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Lte, value: p1 },
                { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Gt, value: p7 },
              ],
            },
          ],
        },
      ];
    }
    case "anytime":
      return [
        { field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
        { field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
      ];
    default:
      return null;
  }
}

function appendDateRuleFilters(
  filters: ObjectQueryFilterClause[],
  rule: CanonicalFilterRule,
  today: string | null,
  terminalStatusIds: readonly string[],
): void {
  if (rule.operator !== FILTER_RULE_OPERATORS.byKey.IsNot) {
    const branches: ObjectQueryFilterBranch[] = [];
    for (const val of rule.values) {
      branches.push(...positiveDateBranchesForValue(val, today));
    }
    if (branches.length === 0) return;
    filters.push(...buildOpenFilters(terminalStatusIds));
    filters.push({ or: branches });
    return;
  }

  const completed = completedBranchLeaves(terminalStatusIds);
  for (const val of rule.values) {
    const notTarget = negatedTargetDateBranches(val, today);
    if (!notTarget || notTarget.length === 0) continue;
    filters.push({ or: [...completed, ...notTarget] });
  }
}

function resolveHierarchicalTagKeysSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  values: readonly string[],
): string[] {
  const terms = values
    .map((v) => v.trim().replace(/^#+/, "").toLowerCase())
    .filter((v) => v.length > 0);
  if (terms.length === 0) return [];
  const clauses: string[] = [];
  const params: string[] = [workspaceId];
  for (const t of terms) {
    clauses.push(`(${lowerTagKeyExpr()} = ? OR ${lowerTagKeyExpr()} LIKE ? ESCAPE '\\')`);
    params.push(t, `${escapeSqlLike(t)}/%`);
  }
  const rows = ctx.sqlite
    .query<{ readonly tag_key: string }, string[]>(
      `SELECT DISTINCT tag_key FROM entity_tags
       WHERE workspace_id = ? AND entity_type = 'task' AND deleted_at IS NULL AND (${clauses.join(" OR ")})`,
    )
    .all(...params);
  return rows.map((r) => r.tag_key);
}

function findTaskIdsWithTagKeysSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  tagKeys: readonly string[],
): string[] {
  if (tagKeys.length === 0) return [];
  const placeholders = tagKeys.map(() => "?").join(", ");
  const rows = ctx.sqlite
    .query<{ readonly entity_id: string }, string[]>(
      `SELECT DISTINCT entity_id FROM entity_tags
       WHERE workspace_id = ? AND entity_type = 'task' AND deleted_at IS NULL AND tag_key IN (${placeholders})`,
    )
    .all(workspaceId, ...tagKeys);
  return rows.map((r) => r.entity_id);
}

function buildKeywordFilterClauseSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  trimmedQ: string,
): ObjectQueryFilterClause {
  const pattern = `%${escapeSqlLike(trimmedQ.toLowerCase())}%`;
  const branches: ObjectQueryFilterLeaf[] = [
    { field: "task_key", op: QUERY_FILTER_OPERATORS.byKey.Contains, value: trimmedQ },
    { field: "title", op: QUERY_FILTER_OPERATORS.byKey.Contains, value: trimmedQ },
    { field: "description_text", op: QUERY_FILTER_OPERATORS.byKey.Contains, value: trimmedQ },
  ];

  const matchedProjRows = ctx.sqlite
    .query<{ readonly id: string }, [string, string]>(
      "SELECT id FROM projects WHERE workspace_id = ? AND LOWER(name) LIKE ? ESCAPE '\\' LIMIT 500",
    )
    .all(workspaceId, pattern);
  if (matchedProjRows.length > 0) {
    branches.push({
      field: "project_id",
      op: QUERY_FILTER_OPERATORS.byKey.In,
      value: matchedProjRows.map((r) => r.id),
    });
  }

  const matchedExtraRows = ctx.sqlite
    .query<{ readonly id: string }, [string, string, string, string]>(
      `SELECT id FROM tasks WHERE workspace_id = ? AND LOWER(description_markdown) LIKE ? ESCAPE '\\'
       UNION
       SELECT DISTINCT entity_id AS id FROM entity_tags
       WHERE workspace_id = ? AND entity_type = 'task' AND deleted_at IS NULL AND ${lowerTagKeyExpr()} LIKE ? ESCAPE '\\'
       LIMIT 500`,
    )
    .all(workspaceId, pattern, workspaceId, pattern);
  if (matchedExtraRows.length > 0) {
    branches.push({
      field: "id",
      op: QUERY_FILTER_OPERATORS.byKey.In,
      value: matchedExtraRows.map((r) => r.id),
    });
  }

  return { or: branches };
}

export interface TranslatedTaskAstParts {
  readonly failClosed: boolean;
  readonly filters: ObjectQueryFilterClause[];
  readonly tags?: readonly string[];
  readonly excludeTags?: readonly string[];
}

/**
 * Applies the unified `scheduledState` filter (`unscheduled` = `scheduled_date IS NULL`,
 * regardless of `due_date`) shared by list rows and authorized totals.
 */
export function appendScheduledStateFilter(
  filters: ObjectQueryFilterClause[],
  scheduledState: TaskScheduledState | undefined,
): void {
  if (scheduledState === TASK_SCHEDULED_STATES.byKey.Unscheduled) {
    filters.push({ field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null });
  } else if (scheduledState === TASK_SCHEDULED_STATES.byKey.Scheduled) {
    filters.push({ field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null });
  }
}

/** Translates TaskQuerySpec canonical rules, completion gate, and keyword search into ObjectQueryAST filters. */
export function translateTaskSpecToAstPartsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  spec: TaskQuerySpec,
  options: {
    readonly shouldIncludeCompleted: boolean;
    readonly q?: string | undefined;
  },
): TranslatedTaskAstParts {
  const filters: ObjectQueryFilterClause[] = [];
  const terminalStatusIds = fetchTerminalWorkflowStatusIdsSync(ctx, workspaceId);

  if (!options.shouldIncludeCompleted) {
    filters.push(...buildOpenFilters(terminalStatusIds));
  }

  let primaryTags: string[] | undefined;
  const excludeTags: string[] = [];

  for (const rule of spec.rules) {
    const exclude = rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot;
    switch (rule.dimId) {
      case "space":
        filters.push(...buildNonNullColumnInClauses("space_id", rule.values, exclude));
        break;
      case "project":
        filters.push(buildNullableColumnInClause("project_id", rule.values, exclude));
        break;
      case "statusId":
        filters.push(...buildNonNullColumnInClauses("status_id", rule.values, exclude));
        break;
      case "priority":
        filters.push(...buildNonNullColumnInClauses("priority", rule.values, exclude));
        break;
      case "assignee":
        filters.push(buildNullableColumnInClause("assignee_id", rule.values, exclude));
        break;
      case "status": {
        const res = appendBooleanFilters(
          filters,
          rule,
          rule.values.includes("completed"),
          rule.values.includes("open"),
          { or: completedBranchLeaves(terminalStatusIds) },
          buildOpenFilters(terminalStatusIds),
        );
        if (res.failClosed) return { failClosed: true, filters: [] };
        break;
      }
      case "date":
        appendDateRuleFilters(filters, rule, spec.today, terminalStatusIds);
        break;
      case "tag": {
        const matchedKeys = resolveHierarchicalTagKeysSync(ctx, workspaceId, rule.values);
        if (exclude) {
          excludeTags.push(...matchedKeys);
        } else {
          if (matchedKeys.length === 0) return { failClosed: true, filters: [] };
          if (primaryTags === undefined) {
            primaryTags = matchedKeys;
          } else {
            const ids = findTaskIdsWithTagKeysSync(ctx, workspaceId, matchedKeys);
            if (ids.length === 0) return { failClosed: true, filters: [] };
            filters.push({ field: "id", op: QUERY_FILTER_OPERATORS.byKey.In, value: ids.slice(0, 500) });
          }
        }
        break;
      }
      case "ade": {
        const boundRows = ctx.sqlite
          .query<{ readonly target_id: string }, [string]>(
            "SELECT DISTINCT target_id FROM ade_thread_bindings WHERE workspace_id = ? AND target_type = 'task'",
          )
          .all(workspaceId);
        const boundIds = boundRows.map((r) => r.target_id);
        const posBranches: ObjectQueryFilterLeaf[] = [
          { field: "delegated_binding_id", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: null },
        ];
        if (boundIds.length > 0) {
          posBranches.push({ field: "id", op: QUERY_FILTER_OPERATORS.byKey.In, value: boundIds });
        }
        const negLeaves: ObjectQueryFilterLeaf[] = [
          { field: "delegated_binding_id", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null },
          ...boundIds.map((id) => ({ field: "id" as const, op: "neq" as const, value: id })),
        ];
        const res = appendBooleanFilters(
          filters,
          rule,
          rule.values.includes("true"),
          rule.values.includes("false"),
          posBranches.length === 1 && posBranches[0] ? posBranches[0] : { or: posBranches },
          negLeaves,
        );
        if (res.failClosed) return { failClosed: true, filters: [] };
        break;
      }
      default:
        break;
    }
  }

  const trimmedQ = options.q?.trim();
  if (trimmedQ) {
    filters.push(buildKeywordFilterClauseSync(ctx, workspaceId, trimmedQ));
  }

  return {
    failClosed: false,
    filters,
    ...(primaryTags !== undefined ? { tags: primaryTags } : {}),
    ...(excludeTags.length > 0 ? { excludeTags } : {}),
  };
}
