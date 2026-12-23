import {
  asWorkflowStateId, asWorkspaceId, BOUND_CURSOR_DOMAINS, buildTaskQuerySpec, compileObjectQueryToSql,
  computeDocumentListFingerprint, CORE_ENTITY_TYPES, decodeBoundCursor, decodeUtf8Base64Url,
  deduplicateTags, DOCUMENT_VISIBILITIES, encodeBoundCursor, encodeObjectQueryCursor, encodeUtf8Base64Url,
  FILTER_RULE_OPERATORS, InkadeError, isPlainRecord, matchesTaskQuerySpec, OBJECT_QUERY_MAX_FILTERS,
  OBJECT_QUERY_MAX_LIMIT, OBJECT_QUERY_SORT_FIELDS, QUERY_FILTER_OPERATORS, SAVED_VIEW_DISPLAY_MODES,
  SORT_DIRECTIONS, stripMarkdownToExcerpt, stripTagPrefix, TASK_SCHEDULED_STATES, WORKFLOW_STATE_CATEGORIES,
  type BoundCursorSortEntry, type CanonicalFilterRule, type DocumentRecord, type DocumentSummary,
  type ObjectQueryAST, type ObjectQueryFilterClause, type ObjectQueryFilterLeaf, type ObjectQuerySortClause,
  type ObjectQuerySortField, type OpenEntityType, type PaginatedDocumentListResponse,
  type PaginatedTaskListResponse, type QueryCursorValue, type SavedView, type TaskQuerySpec,
  type TaskRecord, type WorkflowStateId, type WorkflowStateRecord, type WorkspaceId,
} from "@inkade/core";
import type { ReadReplicaDocumentsParams } from "@inkade/client-runtime";
import type { ListTasksParams } from "@inkade/sdk";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import { buildSqliteFtsQueryPlan, type SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { normalizeLocalVaultDocument, normalizeLocalVaultOutlineNode, normalizeLocalVaultProject, normalizeLocalVaultSavedView, normalizeLocalVaultTask } from "../shell/local-vault-normalizers.ts";
import { readStr } from "./local-vault-record-readers.ts";

interface ReplicaRow { readonly entity_id: string; readonly version: number | null; readonly updated_at: string; readonly data_json: string; }
const E = CORE_ENTITY_TYPES.byKey;
const REG_SORT: readonly ObjectQuerySortClause[] = [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.Pinned, dir: SORT_DIRECTIONS.byKey.Desc }, { field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc }, { field: OBJECT_QUERY_SORT_FIELDS.byKey.Id, dir: SORT_DIRECTIONS.byKey.Asc }];
const TRASH_SORT: readonly BoundCursorSortEntry[] = [{ field: "trashed_at", dir: SORT_DIRECTIONS.byKey.Desc }, { field: OBJECT_QUERY_SORT_FIELDS.byKey.Id, dir: SORT_DIRECTIONS.byKey.Asc }];
const TASK_SQL_FIELDS = { project: "project_id", statusId: "status_id", priority: "priority", assignee: "assignee_id", space: "space_id" } as const;
export const compareLexAsc = (a: string, b: string): number => (a < b ? -1 : Number(a > b));
const compareLexDesc = (a: string, b: string): number => (a > b ? -1 : Number(a < b));
const parseRecord = (raw: string): Record<string, unknown> | null => { const p: unknown = JSON.parse(raw); return isPlainRecord(p) ? p : null; };
const nullableStr = (v: string | null): string => (v === null ? "" : v);

function toDocSummary(doc: DocumentRecord): DocumentSummary {
  const { contentMarkdown: _md, contentText: _txt, readingMinutes: rawMin, ...rest } = doc;
  const minVal = typeof rawMin === "number" ? rawMin : doc.sourceMeta?.readingMinutes;
  const readingMinutes = typeof minVal === "number" && Number.isInteger(minVal) && minVal > 0 ? minVal : undefined;
  return { ...rest, ...(readingMinutes !== undefined ? { readingMinutes } : {}), excerpt: doc.excerpt.length > 0 ? doc.excerpt : stripMarkdownToExcerpt(doc.contentMarkdown), tags: deduplicateTags(doc.tags) };
}

function readLocalSortFieldValue(
  row: ReplicaRow,
  data: Record<string, unknown>,
  field: ObjectQuerySortField,
): QueryCursorValue {
  switch (field) {
    case OBJECT_QUERY_SORT_FIELDS.byKey.Id: return row.entity_id;
    case OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt: return row.updated_at;
    case OBJECT_QUERY_SORT_FIELDS.byKey.CreatedAt: {
      const createdAt = readStr(data, "createdAt");
      return createdAt === null ? row.updated_at : createdAt;
    }
    case OBJECT_QUERY_SORT_FIELDS.byKey.Title: {
      const title = readStr(data, "title");
      if (title !== null) return title;
      const name = readStr(data, "name");
      return name === null ? "" : name;
    }
    case OBJECT_QUERY_SORT_FIELDS.byKey.OrderKey: return readStr(data, "orderKey");
    case OBJECT_QUERY_SORT_FIELDS.byKey.DueDate: return readStr(data, "dueDate");
    case OBJECT_QUERY_SORT_FIELDS.byKey.ScheduledDate: return readStr(data, "scheduledDate");
    case OBJECT_QUERY_SORT_FIELDS.byKey.TaskKey: return readStr(data, "taskKey");
    case OBJECT_QUERY_SORT_FIELDS.byKey.Pinned: {
      const pinned = data["pinned"];
      if (typeof pinned === "boolean") return pinned ? 1 : 0;
      if (typeof pinned === "number") return pinned !== 0 ? 1 : 0;
      return 0;
    }
  }
}

async function queryAllLocalVaultRowsByAst(
  executor: SqliteExecutor,
  baseAst: ObjectQueryAST,
  supportsFts: boolean,
): Promise<ReplicaRow[]> {
  const collected: ReplicaRow[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const ast: ObjectQueryAST = cursor !== undefined ? { ...baseAst, cursor } : baseAst;
    const compiled = compileObjectQueryToSql(ast, {}, "replica", {
      supportsFts,
      ...(supportsFts ? { buildFtsMatchExpr: (q) => buildSqliteFtsQueryPlan(q)?.matchExpr ?? null } : {}),
      overfetchOne: true,
    });
    if (compiled.isEmpty) break;
    const rows = await executor.all<ReplicaRow>(compiled.sql, compiled.params);
    const hasMore = rows.length > compiled.limit;
    if (hasMore) rows.pop();
    collected.push(...rows);
    const last = rows[rows.length - 1];
    if (!hasMore || !last) break;
    const parsed = parseRecord(last.data_json);
    const lastData = parsed === null ? {} : parsed;
    const nextCursor = encodeObjectQueryCursor({
      v: 1,
      sort: [...compiled.effectiveSort],
      values: compiled.effectiveSort.map((s) => readLocalSortFieldValue(last, lastData, s.field)),
      id: last.entity_id,
    });
    if (seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  return collected;
}

function buildDocAst(params: ReadReplicaDocumentsParams, limit: number): { readonly ast: ObjectQueryAST; readonly empty: boolean } {
  const wantTrashed = params.trashed ?? params.trashedOnly;
  const filters: ObjectQueryFilterLeaf[] = [];
  if (params.kind !== undefined) filters.push({ field: "kind", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: params.kind });
  if (params.dailyDate !== undefined) filters.push({ field: "daily_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: params.dailyDate });
  const pinned = params.pinnedOnly ?? params.pinned;
  if (typeof pinned === "boolean") filters.push({ field: "pinned", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: pinned });
  const spaceId = params.spaceId?.trim();
  const tag = params.tag !== undefined ? stripTagPrefix(params.tag).trim().toLowerCase() : "";
  const q = params.q?.trim();
  const sort = wantTrashed === true ? [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc }, { field: OBJECT_QUERY_SORT_FIELDS.byKey.Id, dir: SORT_DIRECTIONS.byKey.Asc }] : REG_SORT;
  const trashedSpec = wantTrashed === true ? { trashedOnly: true } : { includeTrashed: wantTrashed === undefined && params.includeTrashed === true };
  const emptySpace = params.spaceId !== undefined && spaceId === "";
  const emptyTag = params.tag !== undefined && tag.length === 0;
  return { empty: emptySpace || emptyTag, ast: { entityTypes: [E.Document], ...(spaceId ? { spaceIds: [spaceId] } : {}), ...(tag.length > 0 ? { tags: [tag], tagMode: "any" as const } : {}), ...(q ? { q } : {}), ...trashedSpec, includeSystem: false, ...(filters.length > 0 ? { filters } : {}), sort, limit } };
}

/** Road 1: Document listing & filtering compiled via `@inkade/core` `compileObjectQueryToSql(..., "replica")`. */
export async function queryLocalVaultDocumentsByAst(executor: SqliteExecutor, params: ReadReplicaDocumentsParams = {}): Promise<DocumentSummary[]> {
  const wantTrashed = params.trashed ?? params.trashedOnly;
  const canUseDirectPage =
    !params.unreadOnly &&
    wantTrashed !== true &&
    params.limit !== undefined &&
    params.limit >= 1 &&
    params.limit <= OBJECT_QUERY_MAX_LIMIT;
  const limit = canUseDirectPage && params.limit !== undefined ? params.limit : OBJECT_QUERY_MAX_LIMIT;
  const { ast, empty } = buildDocAst(params, limit);
  if (empty || params.limit === 0) return [];
  let rows: readonly ReplicaRow[];
  if (canUseDirectPage) {
    const compiled = compileObjectQueryToSql(ast, {}, "replica", { supportsFts: true, buildFtsMatchExpr: (q) => buildSqliteFtsQueryPlan(q)?.matchExpr ?? null, overfetchOne: false });
    if (compiled.isEmpty) return [];
    rows = await executor.all<ReplicaRow>(compiled.sql, compiled.params);
  } else {
    rows = await queryAllLocalVaultRowsByAst(executor, ast, true);
  }
  const docs: DocumentRecord[] = [];
  for (const row of rows) {
    const raw = parseRecord(row.data_json);
    const doc = raw ? normalizeLocalVaultDocument(raw, row.version ?? 1) : null;
    if (!doc || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) continue;
    if (params.unreadOnly && !doc.unreadAgentUpdate && !doc.triage?.markedUnread) continue;
    docs.push(doc);
  }
  if (wantTrashed === true) docs.sort((a, b) => compareLexDesc(nullableStr(a.trashedAt), nullableStr(b.trashedAt)) || compareLexAsc(a.id, b.id));
  return docs.slice(0, params.limit !== undefined && params.limit >= 0 ? params.limit : undefined).map(toDocSummary);
}

function isDocAfter(doc: DocumentSummary, isTrash: boolean, key: readonly (string | number | boolean | null)[]): boolean {
  if (isTrash) { const [ta, id] = key; if (typeof ta !== "string" || typeof id !== "string") return true; const c = compareLexDesc(nullableStr(doc.trashedAt), ta); return c > 0 || (c === 0 && compareLexAsc(doc.id, id) > 0); }
  const [pv, ua, id] = key;
  if ((pv !== 0 && pv !== 1) || typeof ua !== "string" || typeof id !== "string") return true;
  if (Number(doc.pinned) !== pv) return Number(doc.pinned) < pv;
  const c = compareLexDesc(doc.updatedAt, ua);
  return c > 0 || (c === 0 && compareLexAsc(doc.id, id) > 0);
}

export async function queryLocalVaultDocumentPageByAst(executor: SqliteExecutor, filter: ReadReplicaDocumentsParams, cursor: string | null | undefined, pageSize: number): Promise<PaginatedDocumentListResponse> {
  const { limit: _l, cursor: _c, ...base } = filter;
  const all = await queryLocalVaultDocumentsByAst(executor, base);
  const isTrash = (base.trashed ?? base.trashedOnly) === true;
  const sort = isTrash ? TRASH_SORT : REG_SORT;
  const fingerprint = computeDocumentListFingerprint({ scopeHash: "replica", spaceId: base.spaceId, kind: base.kind, tag: base.tag, pinnedOnly: base.pinnedOnly ?? base.pinned, includeTrashed: base.includeTrashed, trashedOnly: isTrash, unreadOnly: base.unreadOnly, captureSource: base.captureSource, captureOriginGroup: base.captureOriginGroup, query: base.q, sort });
  const remaining = typeof cursor === "string" && cursor.length > 0 ? all.filter((d) => isDocAfter(d, isTrash, decodeBoundCursor(cursor, { domain: BOUND_CURSOR_DOMAINS.byKey.Documents, fingerprint, sort, keyLength: isTrash ? 2 : 3, allowForeignFingerprint: true }).key)) : all;
  const documents = remaining.slice(0, pageSize);
  const last = remaining.length > pageSize ? documents[documents.length - 1] : undefined;
  let key: readonly (string | number)[] | null = null;
  if (last) key = isTrash ? [nullableStr(last.trashedAt), last.id] : [Number(last.pinned), last.updatedAt, last.id];
  return { documents, total: all.length, hasMore: Boolean(last), nextCursor: key ? encodeBoundCursor({ domain: BOUND_CURSOR_DOMAINS.byKey.Documents, fingerprint, sort, key }) : null };
}

function appendTaskRule(rule: CanonicalFilterRule, filters: ObjectQueryFilterClause[]): { readonly empty: boolean; readonly mem: boolean } {
  if (rule.dimId !== "project" && rule.dimId !== "statusId" && rule.dimId !== "priority" && rule.dimId !== "assignee" && rule.dimId !== "space") return { empty: false, mem: true };
  const field = TASK_SQL_FIELDS[rule.dimId];
  if (rule.operator === FILTER_RULE_OPERATORS.byKey.Is || rule.operator === FILTER_RULE_OPERATORS.byKey.IsAnyOf) {
    if (rule.values.length === 0) return { empty: true, mem: false };
    if (rule.values.some((v) => v.length === 0) || rule.values.length > 100) return { empty: false, mem: true };
    filters.push({ field, op: QUERY_FILTER_OPERATORS.byKey.In, value: [...rule.values] });
    return { empty: false, mem: false };
  }
  for (const v of rule.values) if (v.length > 0) filters.push({ field, op: QUERY_FILTER_OPERATORS.byKey.Neq, value: v });
  return { empty: false, mem: false };
}

function buildTaskAst(spec: TaskQuerySpec, states: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>): { readonly empty: boolean; readonly ast: ObjectQueryAST; readonly mem: boolean } {
  const filters: ObjectQueryFilterLeaf[] = [];
  for (const [f, v] of [["milestone_id", spec.milestoneId], ["parent_task_id", spec.parentTaskId], ["delegated_binding_id", spec.delegatedBindingId], ["scheduled_date", spec.scheduledDate], ["due_date", spec.dueDate]] as const) if (v) filters.push({ field: f, op: QUERY_FILTER_OPERATORS.byKey.Eq, value: v });
  let empty = false;
  let mem = spec.q !== null;
  if (!spec.includeCompleted && spec.statusCategory === null && !spec.rules.some((r) => r.dimId === "status")) {
    filters.push({ field: "completed_at", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null }, { field: "canceled_at", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: null });
    for (const s of states.values()) if (s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed || s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled) filters.push({ field: "status_id", op: QUERY_FILTER_OPERATORS.byKey.Neq, value: s.id });
  }
  if (spec.statusCategory !== null) {
    if (states.size === 0) mem = true;
    else { const ids = [...states.values()].filter((s) => s.category === spec.statusCategory).map((s) => s.id); if (ids.length === 0) empty = true; else filters.push({ field: "status_id", op: QUERY_FILTER_OPERATORS.byKey.In, value: ids }); }
  }
  let spaceIds: readonly string[] | undefined;
  let tagPrefixes: readonly string[] | undefined;
  const tagRules = spec.rules.filter((r) => r.dimId === "tag");
  if (tagRules.length === 1 && tagRules[0] && (tagRules[0].operator === FILTER_RULE_OPERATORS.byKey.Is || tagRules[0].operator === FILTER_RULE_OPERATORS.byKey.IsAnyOf)) {
    const clean = tagRules[0].values.map((v) => stripTagPrefix(v).trim().toLowerCase());
    if (clean.length === 0) empty = true; else if (clean.every(Boolean)) tagPrefixes = clean; else mem = true;
  } else if (tagRules.length > 0) mem = true;
  for (const r of spec.rules) {
    if (r.dimId === "tag") continue;
    if (r.dimId === "space" && (r.operator === FILTER_RULE_OPERATORS.byKey.Is || r.operator === FILTER_RULE_OPERATORS.byKey.IsAnyOf)) {
      const clean = r.values.filter((v) => v.trim().length > 0);
      spaceIds = spaceIds ? spaceIds.filter((id) => clean.includes(id)) : clean;
      if (clean.length === 0 || spaceIds.length === 0) empty = true;
      continue;
    }
    const res = appendTaskRule(r, filters);
    empty ||= res.empty; mem ||= res.mem;
  }
  if (filters.length > OBJECT_QUERY_MAX_FILTERS) mem = true;
  return { empty, mem, ast: { entityTypes: [E.Task], ...(spaceIds?.length ? { spaceIds } : {}), ...(tagPrefixes?.length ? { tagPrefixes, tagMode: "any" as const } : {}), includeTrashed: spec.includeTrashed, includeSystem: true, ...(filters.length > 0 ? { filters: filters.slice(0, OBJECT_QUERY_MAX_FILTERS) } : {}), sort: [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.OrderKey, dir: SORT_DIRECTIONS.byKey.Asc }, { field: OBJECT_QUERY_SORT_FIELDS.byKey.Id, dir: SORT_DIRECTIONS.byKey.Asc }], limit: OBJECT_QUERY_MAX_LIMIT } };
}

async function loadWorkflowStates(executor: SqliteExecutor): Promise<Map<WorkflowStateId, WorkflowStateRecord>> {
  const rows = await executor.all<ReplicaRow>("SELECT entity_id, version, updated_at, data_json FROM local_replica_entities WHERE entity_type = ?", [E.WorkflowState]);
  const map = new Map<WorkflowStateId, WorkflowStateRecord>();
  for (const row of rows) {
    const raw = parseRecord(row.data_json);
    const id = raw ? readStr(raw, "id") : null;
    const name = raw ? readStr(raw, "name") : null;
    const cat = raw ? readStr(raw, "category") : null;
    if (!raw || !id || !name || !cat || !WORKFLOW_STATE_CATEGORIES.is(cat)) continue;
    const scopeTypeRaw = readStr(raw, "scopeType");
    const wsId = asWorkflowStateId(id);
    map.set(wsId, { id: wsId, workspaceId: asWorkspaceId(readStr(raw, "workspaceId") ?? "ws_local_vault"), scopeType: scopeTypeRaw === "space" || scopeTypeRaw === "project" ? scopeTypeRaw : "workspace", scopeId: readStr(raw, "scopeId") as WorkflowStateRecord["scopeId"], name, category: cat, color: readStr(raw, "color") ?? "neutral", position: typeof raw["position"] === "number" ? raw["position"] : 0, isDefault: raw["isDefault"] === true, createdAt: readStr(raw, "createdAt") ?? row.updated_at, updatedAt: row.updated_at });
  }
  return map;
}

/** Road 1: Task listing & pagination compiled via `@inkade/core` `compileObjectQueryToSql(..., "replica")`. */
export async function queryLocalVaultTaskPageByAst(executor: SqliteExecutor, params: ListTasksParams = {}): Promise<PaginatedTaskListResponse> {
  const spec = buildTaskQuerySpec(params);
  const states = await loadWorkflowStates(executor);
  const built = buildTaskAst(spec, states);
  if (built.empty || params.limit === 0) return { tasks: [], total: 0, hasMore: false, nextCursor: null };
  const rows = await queryAllLocalVaultRowsByAst(executor, built.ast, false);
  const projectNames = new Map<string, string>();
  if (spec.q !== null) for (const p of await executor.all<{ readonly entity_id: string; readonly title: string }>("SELECT entity_id, title FROM local_replica_entities WHERE entity_type = ?", [E.Project])) projectNames.set(p.entity_id, p.title);
  const matched: TaskRecord[] = [];
  for (const row of rows) {
    const raw = parseRecord(row.data_json);
    const task = raw ? normalizeLocalVaultTask(raw, row.version ?? 1) : null;
    if (!task) continue;
    if (built.mem && !matchesTaskQuerySpec(task, spec, { tags: task.tags, statusCategory: states.get(task.statusId)?.category ?? null, projectName: task.projectId ? (projectNames.get(task.projectId) ?? null) : null, hasAdeBinding: false, today: params.today ?? null })) continue;
    if (params.scheduledState === TASK_SCHEDULED_STATES.byKey.Unscheduled && task.scheduledDate !== null) continue;
    if (params.scheduledState === TASK_SCHEDULED_STATES.byKey.Scheduled && task.scheduledDate === null) continue;
    matched.push(task);
  }
  matched.sort((a, b) => compareLexAsc(a.orderKey, b.orderKey) || compareLexAsc(a.id, b.id));
  let remaining = matched;
  if (typeof params.cursor === "string" && params.cursor.length > 0) {
    const rawCursor = decodeUtf8Base64Url(params.cursor);
    const parsed = rawCursor ? parseRecord(rawCursor) : null;
    if (!parsed || typeof parsed["orderKey"] !== "string" || typeof parsed["id"] !== "string") throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
    const cOrder = parsed["orderKey"];
    const cId = parsed["id"];
    remaining = matched.filter((t) => { const ord = compareLexAsc(t.orderKey, cOrder); return ord > 0 || (ord === 0 && compareLexAsc(t.id, cId) > 0); });
  }
  const tasks = remaining.slice(0, params.limit !== undefined && params.limit >= 0 ? params.limit : undefined);
  const last = tasks.length < remaining.length ? tasks[tasks.length - 1] : undefined;
  return { tasks, total: matched.length, hasMore: Boolean(last), nextCursor: last ? encodeUtf8Base64Url(JSON.stringify({ orderKey: last.orderKey, id: last.id })) : null };
}

function normalizeReplicaEntity(entity: StoredSyncEntity): StoredSyncEntity {
  if (entity.entityType === E.Project) { const p = normalizeLocalVaultProject(entity.data); if (!p) return entity; const { taskStats: _s, ...record } = p; return { ...entity, data: record }; }
  if (entity.entityType === E.Task) { const t = normalizeLocalVaultTask(entity.data, entity.version ?? 1); return t ? { ...entity, data: t } : entity; }
  if (entity.entityType === E.Document) { const d = normalizeLocalVaultDocument(entity.data, entity.version ?? 1); return d ? { ...entity, data: d } : entity; }
  if (entity.entityType === E.OutlineNode) { const n = normalizeLocalVaultOutlineNode(entity.data); return n ? { ...entity, data: n } : entity; }
  if (entity.entityType === E.SavedView) { const v = normalizeLocalVaultSavedView(entity.data); return v ? { ...entity, data: v } : entity; }
  return entity;
}

/** Shared wrapper enabling Road 2 (`readReplicaProjectsWithTaskStats`) and Road 3 replica readers to run on LocalVault rows. */
export function createNormalizedLocalReplicaStore(replica: LocalReplicaStore): LocalReplicaStore {
  const hasAny = replica.hasAnyEntities?.bind(replica);
  const queryAst = replica.queryEntitiesByAst?.bind(replica);
  return {
    namespace: replica.namespace, getMeta: () => replica.getMeta(), putMeta: (m) => replica.putMeta(m),
    async getEntity<T = unknown>(t: OpenEntityType, id: string) { const e = await replica.getEntity<T>(t, id); return e ? (normalizeReplicaEntity(e) as StoredSyncEntity<T>) : null; },
    async listEntities<T = unknown>(t: OpenEntityType, f?: Parameters<LocalReplicaStore["listEntities"]>[1]) { return (await replica.listEntities<T>(t, f)).map((e) => normalizeReplicaEntity(e) as StoredSyncEntity<T>); },
    async listAllEntities() { return (await replica.listAllEntities()).map(normalizeReplicaEntity); },
    applyEntriesMonotonic: (e, d, m) => replica.applyEntriesMonotonic(e, d, m), ...(hasAny ? { hasAnyEntities: (t?: readonly OpenEntityType[]) => hasAny(t) } : {}),
    deleteByRoot: (t, id) => replica.deleteByRoot(t, id), deleteEntity: (t, id) => replica.deleteEntity(t, id), computeLocalBucketChecksums: (t) => replica.computeLocalBucketChecksums(t),
    clearAll: () => replica.clearAll(), selfHealReset: () => replica.selfHealReset(), close: () => replica.close(),
    ...(queryAst ? { async queryEntitiesByAst(ast, scope) { const pg = await queryAst(ast, scope); return { ...pg, items: pg.items.map(normalizeReplicaEntity) }; } } : {}),
  };
}

const resolveViewFilter = (f: SavedView["filter"] | undefined): SavedView["filter"] => { if (f !== undefined) return f; return {}; };
export const buildLocalSavedViewRecord = (id: SavedView["id"], workspaceId: WorkspaceId, input: {
  readonly targetEntityType?: OpenEntityType | undefined; readonly name: string; readonly icon?: string | undefined; readonly color?: string | undefined;
  readonly filter?: SavedView["filter"] | undefined; readonly displayMode?: SavedView["displayMode"] | undefined; readonly groupByField?: string | null | undefined;
  readonly visibleColumns?: readonly string[] | null | undefined; readonly columnWidths?: Readonly<Record<string, number>> | null | undefined;
  readonly sortRules?: SavedView["sortRules"] | undefined; readonly sortOrder?: number | undefined;
}, nowIso: string): SavedView => ({
  id, workspaceId, targetEntityType: input.targetEntityType ?? E.Document, name: input.name,
  ...(input.icon !== undefined ? { icon: input.icon } : {}), ...(input.color !== undefined ? { color: input.color } : {}),
  filter: resolveViewFilter(input.filter), displayMode: input.displayMode ?? SAVED_VIEW_DISPLAY_MODES.byKey.Table,
  groupByField: input.groupByField ?? null, visibleColumns: input.visibleColumns ?? null, columnWidths: input.columnWidths ?? null,
  sortRules: input.sortRules ?? null, sortOrder: input.sortOrder ?? 0, createdAt: nowIso, updatedAt: nowIso,
});
