import {
  buildTaskQuerySpec,
  CORE_ENTITY_TYPES,
  FILTER_RULE_OPERATORS,
  InkadeError,
  matchesTaskQuerySpec,
  normalizeTagKey,
  OBJECT_QUERY_MAX_FILTERS,
  OBJECT_QUERY_MAX_LIMIT,
  stripTagPrefix,
  TASK_SCHEDULED_STATES,
  WORKFLOW_STATE_CATEGORIES,
  type CanonicalFilterRule,
  type ObjectQueryAST,
  type ObjectQueryFilterClause,
  type ObjectQueryFilterLeaf,
  type PaginatedTaskListResponse,
  type TaskId,
  type TaskQuerySpec,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import type { ListTasksParams } from "../../client.ts";
import { queryAllReplicaEntitiesByAst, queryReplicaSinglePageByAst } from "./replica-ast-query.ts";
import {
  compareLexicalAsc,
  hasBootstrappedReplica,
  isStoredEntityTagRecord,
  isStoredProjectRecord,
  isStoredTaskRecord,
  isStoredWorkflowStateRecord,
} from "./replica-reader-primitives.ts";

function sortReplicaTasks(tasks: readonly TaskRecord[]): TaskRecord[] {
  return [...tasks].sort(
    (a, b) => compareLexicalAsc(a.orderKey, b.orderKey) || compareLexicalAsc(a.id, b.id),
  );
}

const MAX_IN_VALUES = 100;
const TASK_AST_SORT: ObjectQueryAST["sort"] = [
  { field: "order_key", dir: "asc" },
  { field: "id", dir: "asc" },
];

interface BuiltTaskReplicaAst {
  readonly empty: boolean;
  readonly ast: ObjectQueryAST;
  readonly needsMemoryFilter: boolean;
}

const SCALAR_RULE_SQL_FIELD = {
  project: "project_id",
  statusId: "status_id",
  priority: "priority",
  assignee: "assignee_id",
  space: "space_id",
} as const;

type TaskScalarSqlField = (typeof SCALAR_RULE_SQL_FIELD)[keyof typeof SCALAR_RULE_SQL_FIELD];

function appendRulePredicates(
  field: TaskScalarSqlField,
  operator: "is" | "is_any_of" | "is_not",
  values: readonly string[],
  filters: ObjectQueryFilterClause[],
): { readonly empty: boolean; readonly handled: boolean } {
  if (operator === FILTER_RULE_OPERATORS.byKey.Is || operator === FILTER_RULE_OPERATORS.byKey.IsAnyOf) {
    if (values.length === 0) return { empty: true, handled: true };
    if (values.some((v) => v.length === 0) || values.length > MAX_IN_VALUES) {
      return { empty: false, handled: false };
    }
    filters.push({ field, op: "in", value: [...values] });
    return { empty: false, handled: true };
  }
  for (const val of values) {
    if (val.length > 0) filters.push({ field, op: "neq", value: val });
  }
  return { empty: false, handled: true };
}

function appendDirectTaskFieldFilters(spec: TaskQuerySpec, filters: ObjectQueryFilterLeaf[]): void {
  const optionalScalarFields: ReadonlyArray<readonly [ObjectQueryFilterLeaf["field"], string | null]> = [
    ["milestone_id", spec.milestoneId],
    ["parent_task_id", spec.parentTaskId],
    ["delegated_binding_id", spec.delegatedBindingId],
    ["scheduled_date", spec.scheduledDate],
    ["due_date", spec.dueDate],
  ];
  for (const [field, value] of optionalScalarFields) {
    if (value) filters.push({ field, op: "eq", value });
  }
}

function appendCompletionAndCategoryFilters(
  spec: TaskQuerySpec,
  statesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
  filters: ObjectQueryFilterLeaf[],
): { readonly empty: boolean; readonly needsMemoryFilter: boolean } {
  let empty = false;
  let needsMemoryFilter = false;
  const excludeCompleted =
    !spec.includeCompleted &&
    spec.statusCategory === null &&
    !spec.rules.some((r) => r.dimId === "status");

  if (excludeCompleted) {
    filters.push({ field: "completed_at", op: "eq", value: null });
    filters.push({ field: "canceled_at", op: "eq", value: null });
    const completedIds = [...statesById.values()]
      .filter((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed || s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled)
      .map((s) => s.id);
    if (completedIds.length <= 16) {
      for (const stateId of completedIds) {
        filters.push({ field: "status_id", op: "neq", value: stateId });
      }
    } else {
      needsMemoryFilter = true;
    }
  }

  if (spec.statusCategory !== null) {
    if (statesById.size === 0) {
      needsMemoryFilter = true;
    } else {
      const matchingIds = [...statesById.values()]
        .filter((s) => s.category === spec.statusCategory)
        .map((s) => s.id);
      if (matchingIds.length === 0) empty = true;
      else filters.push({ field: "status_id", op: "in", value: matchingIds });
    }
  }

  return { empty, needsMemoryFilter };
}

function resolveTagPrefixesFromRules(rules: readonly CanonicalFilterRule[]): {
  readonly empty: boolean;
  readonly needsMemoryFilter: boolean;
  readonly tagPrefixes?: readonly string[] | undefined;
} {
  const tagRules = rules.filter((r) => r.dimId === "tag");
  if (tagRules.length === 0) return { empty: false, needsMemoryFilter: false };
  const firstRule = tagRules[0];
  if (tagRules.length > 1 || !firstRule || (firstRule.operator !== FILTER_RULE_OPERATORS.byKey.Is && firstRule.operator !== FILTER_RULE_OPERATORS.byKey.IsAnyOf)) {
    return { empty: false, needsMemoryFilter: true };
  }
  if (firstRule.values.length === 0) return { empty: true, needsMemoryFilter: false };
  const cleaned = firstRule.values.map((v) => stripTagPrefix(v).trim().toLowerCase());
  if (cleaned.every((v) => v.length > 0)) {
    return { empty: false, needsMemoryFilter: false, tagPrefixes: cleaned };
  }
  return { empty: false, needsMemoryFilter: true };
}

function applySpaceRule(
  rule: CanonicalFilterRule,
  currentSpaceIds: readonly string[] | undefined,
  filters: ObjectQueryFilterLeaf[],
): {
  readonly spaceIds: readonly string[] | undefined;
  readonly empty: boolean;
  readonly needsMemoryFilter: boolean;
} {
  if (rule.operator !== FILTER_RULE_OPERATORS.byKey.Is && rule.operator !== FILTER_RULE_OPERATORS.byKey.IsAnyOf) {
    const res = appendRulePredicates("space_id", "is_not", rule.values, filters);
    return { spaceIds: currentSpaceIds, empty: res.empty, needsMemoryFilter: !res.handled };
  }
  const cleanValues = rule.values.filter((v) => v.trim().length > 0);
  if (rule.values.length === 0 || cleanValues.length === 0) {
    return { spaceIds: currentSpaceIds, empty: true, needsMemoryFilter: false };
  }
  let nextSpaceIds: readonly string[];
  if (currentSpaceIds === undefined) {
    nextSpaceIds = cleanValues;
  } else {
    const allowed = new Set(cleanValues);
    nextSpaceIds = currentSpaceIds.filter((id) => allowed.has(id));
  }
  return {
    spaceIds: nextSpaceIds,
    empty: nextSpaceIds.length === 0,
    needsMemoryFilter: cleanValues.length !== rule.values.length,
  };
}

function applyDimensionRules(
  rules: readonly CanonicalFilterRule[],
  filters: ObjectQueryFilterLeaf[],
): {
  readonly spaceIds: readonly string[] | undefined;
  readonly empty: boolean;
  readonly needsMemoryFilter: boolean;
} {
  let spaceIds: readonly string[] | undefined;
  let empty = false;
  let needsMemoryFilter = false;

  for (const rule of rules) {
    if (rule.dimId === "space") {
      const res = applySpaceRule(rule, spaceIds, filters);
      spaceIds = res.spaceIds;
      empty ||= res.empty;
      needsMemoryFilter ||= res.needsMemoryFilter;
      continue;
    }
    if (
      rule.dimId === "project" ||
      rule.dimId === "statusId" ||
      rule.dimId === "priority" ||
      rule.dimId === "assignee"
    ) {
      const res = appendRulePredicates(SCALAR_RULE_SQL_FIELD[rule.dimId], rule.operator, rule.values, filters);
      empty ||= res.empty;
      needsMemoryFilter ||= !res.handled;
      continue;
    }
    if (rule.dimId !== "tag") {
      needsMemoryFilter = true;
    }
  }
  return { spaceIds, empty, needsMemoryFilter };
}

function buildTaskReplicaAst(
  spec: TaskQuerySpec,
  statesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
): BuiltTaskReplicaAst {
  const filters: ObjectQueryFilterLeaf[] = [];
  appendDirectTaskFieldFilters(spec, filters);
  const compRes = appendCompletionAndCategoryFilters(spec, statesById, filters);
  const tagRes = resolveTagPrefixesFromRules(spec.rules);
  const dimRes = applyDimensionRules(spec.rules, filters);

  const boundedFilters =
    filters.length > OBJECT_QUERY_MAX_FILTERS ? filters.slice(0, OBJECT_QUERY_MAX_FILTERS) : filters;
  const needsMemoryFilter =
    spec.q !== null ||
    compRes.needsMemoryFilter ||
    tagRes.needsMemoryFilter ||
    dimRes.needsMemoryFilter ||
    filters.length > OBJECT_QUERY_MAX_FILTERS;

  const ast: ObjectQueryAST = {
    entityTypes: ["task"],
    ...(dimRes.spaceIds && dimRes.spaceIds.length > 0 ? { spaceIds: dimRes.spaceIds } : {}),
    ...(tagRes.tagPrefixes && tagRes.tagPrefixes.length > 0
      ? { tagPrefixes: tagRes.tagPrefixes, tagMode: "any" as const }
      : {}),
    includeTrashed: spec.includeTrashed,
    includeSystem: true,
    ...(boundedFilters.length > 0 ? { filters: boundedFilters } : {}),
    sort: TASK_AST_SORT,
    limit: OBJECT_QUERY_MAX_LIMIT,
  };

  return {
    empty: compRes.empty || tagRes.empty || dimRes.empty,
    ast,
    needsMemoryFilter,
  };
}

function isTaskThreadBinding(data: unknown): data is {
  readonly target: { readonly entityType: string; readonly entityId: string };
} {
  if (typeof data !== "object" || data === null || !("target" in data)) return false;
  const target = (data as { target?: unknown }).target;
  return (
    typeof target === "object" &&
    target !== null &&
    "entityType" in target &&
    "entityId" in target &&
    typeof (target as { entityType?: unknown }).entityType === "string" &&
    typeof (target as { entityId?: unknown }).entityId === "string"
  );
}

function buildWorkflowStateMap(
  stateEntities: readonly { readonly data: unknown }[],
): Map<WorkflowStateId, WorkflowStateRecord> {
  const statesById = new Map<WorkflowStateId, WorkflowStateRecord>();
  for (const entity of stateEntities) {
    if (isStoredWorkflowStateRecord(entity.data)) statesById.set(entity.data.id, entity.data);
  }
  return statesById;
}

function buildTaskAuxiliaryContext(
  tagEntities: readonly { readonly data: unknown }[],
  projectEntities: readonly { readonly data: unknown }[],
  bindingEntities: readonly { readonly data: unknown }[],
) {
  const tagsById = new Map<string, Set<string>>();
  for (const entity of tagEntities) {
    if (!isStoredEntityTagRecord(entity.data) || entity.data.deletedAt !== null) continue;
    if (entity.data.entityType !== CORE_ENTITY_TYPES.byKey.Task) continue;
    const set = tagsById.get(entity.data.entityId) ?? new Set<string>();
    set.add(normalizeTagKey(entity.data.tagKey));
    tagsById.set(entity.data.entityId, set);
  }
  const projectNameById = new Map<string, string>();
  for (const entity of projectEntities) {
    if (isStoredProjectRecord(entity.data)) projectNameById.set(entity.data.id, entity.data.name);
  }
  const boundTaskIds = new Set<string>();
  for (const entity of bindingEntities) {
    if (!isTaskThreadBinding(entity.data)) continue;
    if (entity.data.target.entityType === "task") boundTaskIds.add(entity.data.target.entityId);
  }
  return { tagsById, projectNameById, boundTaskIds };
}

async function replicaHasAnyTask(replicaStore: LocalReplicaStore): Promise<boolean> {
  const probePage = await queryReplicaSinglePageByAst(replicaStore, {
    entityTypes: ["task"],
    includeTrashed: true,
    includeSystem: true,
    limit: 1,
  });
  if (probePage) return probePage.totalCount > 0;
  return (await replicaStore.listEntities("task")).length > 0;
}

async function loadWorkflowStateMap(
  replicaStore: LocalReplicaStore,
  spec: TaskQuerySpec,
): Promise<{
  readonly complete: boolean;
  readonly statesById: Map<WorkflowStateId, WorkflowStateRecord>;
}> {
  const needsWorkflowStates =
    spec.statusCategory !== null ||
    spec.rules.some((r) => r.dimId === "status" || r.dimId === "date") ||
    (!spec.includeCompleted && !spec.rules.some((r) => r.dimId === "status"));

  const [meta, stateEntities] = await Promise.all([
    replicaStore.getMeta(),
    needsWorkflowStates
      ? queryAllReplicaEntitiesByAst(
          replicaStore,
          { entityTypes: ["workflow_state"], includeSystem: true, includeTrashed: true },
          () => replicaStore.listEntities("workflow_state"),
        )
      : Promise.resolve([]),
  ]);
  return { complete: hasBootstrappedReplica(meta), statesById: buildWorkflowStateMap(stateEntities) };
}

async function fetchAndFilterTaskCandidates(args: {
  readonly replicaStore: LocalReplicaStore;
  readonly spec: TaskQuerySpec;
  readonly ast: ObjectQueryAST;
  readonly needsMemoryFilter: boolean;
  readonly params: ListTasksParams;
  readonly statesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>;
  readonly complete: boolean;
}): Promise<readonly TaskRecord[] | null> {
  const { replicaStore, spec, ast, needsMemoryFilter, params, statesById, complete } = args;
  const listFilter = params.spaceId !== undefined ? { spaceId: params.spaceId } : undefined;
  const needsTags = needsMemoryFilter && (spec.q !== null || spec.rules.some((r) => r.dimId === "tag"));
  const needsProjects = needsMemoryFilter && spec.q !== null;
  const needsBindings = needsMemoryFilter && spec.rules.some((r) => r.dimId === "ade");

  const [taskEntities, tagEntities, projectEntities, bindingEntities] = await Promise.all([
    queryAllReplicaEntitiesByAst(replicaStore, ast, () => replicaStore.listEntities("task", listFilter)),
    needsTags
      ? queryAllReplicaEntitiesByAst(
          replicaStore,
          { entityTypes: ["entity_tag"], includeSystem: true, includeTrashed: true },
          () => replicaStore.listEntities("entity_tag", { scopeRootType: "task" }),
        )
      : Promise.resolve([]),
    needsProjects
      ? queryAllReplicaEntitiesByAst(
          replicaStore,
          { entityTypes: ["project"], includeSystem: true, includeTrashed: true },
          () => replicaStore.listEntities("project"),
        )
      : Promise.resolve([]),
    needsBindings
      ? queryAllReplicaEntitiesByAst(
          replicaStore,
          { entityTypes: ["thread_binding"], includeSystem: true, includeTrashed: true },
          () => replicaStore.listEntities("thread_binding"),
        )
      : Promise.resolve([]),
  ]);

  if (!complete && taskEntities.length === 0 && !(await replicaHasAnyTask(replicaStore))) {
    return null;
  }
  if (!needsMemoryFilter) {
    const rawTasks: TaskRecord[] = [];
    for (const entity of taskEntities) {
      if (isStoredTaskRecord(entity.data)) rawTasks.push(entity.data);
    }
    return typeof replicaStore.queryEntitiesByAst === "function" ? rawTasks : sortReplicaTasks(rawTasks);
  }

  const aux = buildTaskAuxiliaryContext(tagEntities, projectEntities, bindingEntities);
  const filtered: TaskRecord[] = [];
  for (const entity of taskEntities) {
    if (!isStoredTaskRecord(entity.data)) continue;
    const task = entity.data;
    const matches = matchesTaskQuerySpec(task, spec, {
      tags: [...(aux.tagsById.get(task.id) ?? [])],
      statusCategory: statesById.get(task.statusId)?.category ?? null,
      projectName: task.projectId ? (aux.projectNameById.get(task.projectId) ?? null) : null,
      hasAdeBinding: aux.boundTaskIds.has(task.id),
      today: params.today ?? null,
    });
    if (matches) filtered.push(task);
  }
  return sortReplicaTasks(filtered);
}

function collectValidTasks(entities: readonly StoredSyncEntity[]): TaskRecord[] {
  const tasks: TaskRecord[] = [];
  for (const item of entities) {
    if (isStoredTaskRecord(item.data)) tasks.push(item.data);
  }
  return tasks;
}

export interface ReplicaTaskPage extends PaginatedTaskListResponse {
  /** `false` when the local replica has not finished its full bootstrap scan. */
  readonly complete: boolean;
}

/**
 * Paginates local replica tasks via `replicaStore.queryEntitiesByAst(...)`, preserving exact
 * `TaskQuerySpec` server parity for non-SQL dimensions (`q`, date buckets, ADE, complex tags).
 */
export async function readReplicaTaskPage(
  replicaStore: LocalReplicaStore,
  params: ListTasksParams = {},
): Promise<ReplicaTaskPage | null> {
  const spec = buildTaskQuerySpec(params);
  const { complete, statesById } = await loadWorkflowStateMap(replicaStore, spec);
  const built = buildTaskReplicaAst(spec, statesById);

  if (built.empty) {
    if (!complete && !(await replicaHasAnyTask(replicaStore))) return null;
    return { tasks: [], total: 0, hasMore: false, nextCursor: null, complete };
  }

  const cursor =
    typeof params.cursor === "string" && params.cursor.length > 0 ? params.cursor : undefined;
  const decodedCursor = cursor ? decodeReplicaTaskCursor(cursor) : null;
  const limit = params.limit !== undefined && params.limit >= 0 ? params.limit : undefined;

  if (
    !built.needsMemoryFilter &&
    !params.scheduledState &&
    !decodedCursor &&
    limit !== undefined &&
    limit >= 1 &&
    limit <= OBJECT_QUERY_MAX_LIMIT
  ) {
    const directPage = await queryReplicaSinglePageByAst(replicaStore, { ...built.ast, limit });
    if (directPage) {
      if (!complete && directPage.totalCount === 0 && !(await replicaHasAnyTask(replicaStore))) {
        return null;
      }
      const tasks = collectValidTasks(directPage.items);
      const last = tasks[tasks.length - 1];
      return {
        tasks,
        total: directPage.totalCount,
        hasMore: directPage.hasMore,
        nextCursor: directPage.hasMore && last ? encodeReplicaTaskCursor(last) : null,
        complete,
      };
    }
  }

  const rawMatched = await fetchAndFilterTaskCandidates({
    replicaStore,
    spec,
    ast: built.ast,
    needsMemoryFilter: built.needsMemoryFilter,
    params,
    statesById,
    complete,
  });
  if (rawMatched === null) return null;

  const matched = filterTasksByScheduledState(rawMatched, params.scheduledState);
  const remaining = decodedCursor
    ? matched.filter((task) => {
        const orderCmp = compareLexicalAsc(task.orderKey, decodedCursor.orderKey);
        return (
          orderCmp > 0 ||
          (orderCmp === 0 && compareLexicalAsc(task.id, decodedCursor.id) > 0)
        );
      })
    : matched;
  const tasks = [...remaining.slice(0, limit)];
  const hasMore = tasks.length < remaining.length;
  const last = tasks[tasks.length - 1];
  return {
    tasks,
    total: matched.length,
    hasMore,
    nextCursor: hasMore && last ? encodeReplicaTaskCursor(last) : null,
    complete,
  };
}

/** Reads and filters first-class `TaskRecord` entities via `replicaStore.queryEntitiesByAst(...)`. */
export async function readReplicaTasks(
  replicaStore: LocalReplicaStore,
  params: ListTasksParams = {},
): Promise<TaskRecord[] | null> {
  const page = await readReplicaTaskPage(replicaStore, params);
  return page === null ? null : [...page.tasks];
}

export async function readReplicaTask(
  replicaStore: LocalReplicaStore,
  taskId: TaskId,
): Promise<TaskRecord | null> {
  const entity = await replicaStore.getEntity("task", taskId);
  return entity && isStoredTaskRecord(entity.data) ? entity.data : null;
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const TASK_CURSOR_KEYS = new Set(["orderKey", "id"]);

function encodeUtf8Base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeUtf8Base64Url(raw: string): string {
  if (!raw || !BASE64URL_PATTERN.test(raw) || raw.length % 4 === 1) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
  }
  const padded = `${raw.replace(/-/g, "+").replace(/_/g, "/")}${"=".repeat((4 - (raw.length % 4)) % 4)}`;
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
  }
}

interface DecodedReplicaTaskCursor {
  readonly orderKey: string;
  readonly id: string;
}

export function filterTasksByScheduledState(
  tasks: readonly TaskRecord[],
  scheduledState: ListTasksParams["scheduledState"],
): readonly TaskRecord[] {
  if (scheduledState === TASK_SCHEDULED_STATES.byKey.Unscheduled) return tasks.filter((t) => t.scheduledDate === null);
  if (scheduledState === TASK_SCHEDULED_STATES.byKey.Scheduled) return tasks.filter((t) => t.scheduledDate !== null);
  return tasks;
}

/** Encodes a `{ orderKey, id }` task keyset cursor wire-compatible with server `/api/v1/tasks`. */
export function encodeReplicaTaskCursor(task: Pick<TaskRecord, "orderKey" | "id">): string {
  return encodeUtf8Base64Url(JSON.stringify({ orderKey: task.orderKey, id: task.id }));
}

/** Decodes a `{ orderKey, id }` task keyset cursor from either server `/api/v1/tasks` or local replica. */
function decodeReplicaTaskCursor(cursor: string): DecodedReplicaTaskCursor {
  const raw = decodeUtf8Base64Url(cursor);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
  }
  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!TASK_CURSOR_KEYS.has(key)) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
    }
  }
  if (
    typeof record.orderKey === "string" &&
    typeof record.id === "string" &&
    record.orderKey.length > 0 &&
    record.id.length > 0
  ) {
    return { orderKey: record.orderKey, id: record.id };
  }
  throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
}

export function sliceReplicaKeysetTaskPage(
  tasks: readonly TaskRecord[],
  filter: ListTasksParams,
  cursor: string | null | undefined,
  pageSize: number,
): PaginatedTaskListResponse {
  const matched = filterTasksByScheduledState(tasks, filter.scheduledState);
  let remaining = matched;
  if (typeof cursor === "string" && cursor.length > 0) {
    const decoded = decodeReplicaTaskCursor(cursor);
    remaining = matched.filter((t) => {
      const orderCmp = compareLexicalAsc(t.orderKey, decoded.orderKey);
      return orderCmp > 0 || (orderCmp === 0 && compareLexicalAsc(t.id, decoded.id) > 0);
    });
  }
  const slice = remaining.slice(0, pageSize);
  const hasMore = remaining.length > pageSize;
  const last = slice[slice.length - 1];
  return {
    tasks: slice,
    total: matched.length,
    hasMore,
    nextCursor: hasMore && last ? encodeReplicaTaskCursor(last) : null,
  };
}

export async function readReplicaTaskSubtasks(
  replicaStore: LocalReplicaStore,
  parentTaskId: TaskId,
): Promise<TaskRecord[]> {
  return (await readReplicaTasks(replicaStore, { parentTaskId, includeCompleted: true })) ?? [];
}
