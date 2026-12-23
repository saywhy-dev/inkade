import {
  decodeObjectQueryCursor,
  encodeObjectQueryCursor,
  inferPropertyValueColumnKind,
  isQueryScalarArray,
  isScalarFilterField,
  normalizeQueryTagPrefixes,
  normalizeQueryTags,
  parseObjectQueryAst,
  parseObjectQueryScopeFilter,
  parsePropertyFilterField,
  type EntityPropertyIndexRow,
  type ObjectQueryAST,
  type ObjectQueryFilterClause,
  type ObjectQueryFilterLeaf,
  type ObjectQueryScalarField,
  type ObjectQueryScopeFilter,
  type ObjectQuerySortClause,
  type ObjectQuerySortField,
  type PropertyFieldDefinition,
  type PropertySchemaScopeType,
  type QueryCursorValue,
  type QueryScalarPrimitive,
} from "@inkade/core";
import {
  asSpaceId,
  asWorkspaceId,
  buildFtsMatchQuery,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  extractEntityPropertyIndexRows,
  InkadeError,
  intersectEntityTypePatterns,
  isCustomEntityType,
  isPlainRecord,
  isTrustTierScopedEntityType,
  matchesEntityTypePattern,
  normalizeTagKey,
  OBJECT_QUERY_SORT_FIELDS,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  QUERY_FILTER_OPERATORS,
  resolveEffectivePropertySchema,
  SORT_DIRECTIONS,
  tokenizeForSearch,
} from "@inkade/core/pure";
import type { ObjectQueryResult, ReplicaQueryEntity } from "../types/index.ts";

const REPLICA_WILDCARD_OBJECT_TYPES: ReadonlySet<string> = new Set([
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Task,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.Space,
  CORE_ENTITY_TYPES.byKey.OutlineNode,
]);

function matchesReplicaAstEntityPattern(entityType: string, pattern: ObjectQueryAST["entityTypes"][number]): boolean {
  if (pattern === "*") {
    return REPLICA_WILDCARD_OBJECT_TYPES.has(entityType) || isCustomEntityType(entityType);
  }
  return matchesEntityTypePattern(entityType, pattern);
}

interface ParsedSchema {
  readonly entityType: string;
  readonly scopeType: PropertySchemaScopeType;
  readonly scopeId: string | null;
  readonly schemaVersion: number;
  readonly fields: readonly PropertyFieldDefinition[];
}

function readStr(data: Record<string, unknown>, key: string): string | null {
  const v = data[key];
  return typeof v === "string" ? v : null;
}

function readBoolInt(data: Record<string, unknown>, key: string): number {
  const v = data[key];
  return v === true || v === 1 ? 1 : 0;
}

function compareCodePoints(a: string, b: string): number {
  if (a === b) return 0;
  let ia = 0;
  let ib = 0;
  while (ia < a.length && ib < b.length) {
    const ca = a.codePointAt(ia) ?? 0;
    const cb = b.codePointAt(ib) ?? 0;
    if (ca !== cb) return ca - cb;
    ia += ca > 0xffff ? 2 : 1;
    ib += cb > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

function comparePrimitives(a: string | number | boolean, b: string | number | boolean): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return compareCodePoints(String(a), String(b));
}

function isSortFieldNullableMemory(field: ObjectQuerySortField): boolean {
  return (
    field !== OBJECT_QUERY_SORT_FIELDS.byKey.Id &&
    field !== OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt &&
    field !== OBJECT_QUERY_SORT_FIELDS.byKey.CreatedAt &&
    field !== OBJECT_QUERY_SORT_FIELDS.byKey.Title &&
    field !== OBJECT_QUERY_SORT_FIELDS.byKey.Pinned
  );
}

function readSortValue(entity: ReplicaQueryEntity, field: ObjectQuerySortField): QueryCursorValue {
  const data = isPlainRecord(entity.data) ? entity.data : {};
  switch (field) {
    case OBJECT_QUERY_SORT_FIELDS.byKey.Id:
      return entity.entityId;
    case OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt:
      return entity.updatedAt;
    case OBJECT_QUERY_SORT_FIELDS.byKey.CreatedAt:
      return readStr(data, "createdAt") ?? entity.updatedAt;
    case OBJECT_QUERY_SORT_FIELDS.byKey.Title:
      return readStr(data, "title") ?? readStr(data, "name") ?? "";
    case OBJECT_QUERY_SORT_FIELDS.byKey.OrderKey:
      return readStr(data, "orderKey");
    case OBJECT_QUERY_SORT_FIELDS.byKey.DueDate:
      return readStr(data, "dueDate");
    case OBJECT_QUERY_SORT_FIELDS.byKey.ScheduledDate:
      return readStr(data, "scheduledDate");
    case OBJECT_QUERY_SORT_FIELDS.byKey.Pinned:
      return readBoolInt(data, "pinned");
    case OBJECT_QUERY_SORT_FIELDS.byKey.TaskKey:
      return readStr(data, "taskKey");
  }
}

const SCALAR_FIELD_READERS: Readonly<
  Record<ObjectQueryScalarField, (entity: ReplicaQueryEntity, data: Record<string, unknown>) => QueryCursorValue>
> = {
  id: (entity) => entity.entityId,
  type_id: (entity) => entity.entityType,
  space_id: (entity) => entity.spaceId,
  parent_id: (_entity, data) => readStr(data, "parentId"),
  title: (_entity, data) => readStr(data, "title") ?? readStr(data, "name") ?? "",
  summary: (_entity, data) => readStr(data, "summary") ?? readStr(data, "excerpt"),
  trust_tier: (entity, data) =>
    readStr(data, "trustTier") ??
    (isTrustTierScopedEntityType(entity.entityType) ? "owner_authored" : null),
  visibility: (_entity, data) => readStr(data, "visibility") ?? "user",
  trashed_at: (_entity, data) => readStr(data, "trashedAt"),
  created_at: (entity, data) => readStr(data, "createdAt") ?? entity.updatedAt,
  updated_at: (entity) => entity.updatedAt,
  kind: (_entity, data) => readStr(data, "kind"),
  doc_status: (_entity, data) => readStr(data, "docStatus"),
  pinned: (_entity, data) => readBoolInt(data, "pinned"),
  unread_agent_update: (_entity, data) => readBoolInt(data, "unreadAgentUpdate"),
  daily_date: (_entity, data) => readStr(data, "dailyDate"),
  status_id: (_entity, data) => readStr(data, "statusId"),
  project_id: (_entity, data) => readStr(data, "projectId"),
  milestone_id: (_entity, data) => readStr(data, "milestoneId"),
  parent_task_id: (_entity, data) => readStr(data, "parentTaskId"),
  assignee_id: (_entity, data) => readStr(data, "assigneeId"),
  delegated_binding_id: (_entity, data) => readStr(data, "delegatedBindingId"),
  priority: (_entity, data) => readStr(data, "priority"),
  scheduled_date: (_entity, data) => readStr(data, "scheduledDate"),
  scheduled_end_date: (_entity, data) => readStr(data, "scheduledEndDate"),
  due_date: (_entity, data) => readStr(data, "dueDate"),
  order_key: (_entity, data) => readStr(data, "orderKey"),
  completed_at: (_entity, data) => readStr(data, "completedAt"),
  canceled_at: (_entity, data) => readStr(data, "canceledAt"),
  source_kind: (_entity, data) => readStr(data, "sourceKind"),
  task_key: (_entity, data) => readStr(data, "taskKey"),
  description_text: (_entity, data) => readStr(data, "descriptionText"),
};

function readScalarValue(entity: ReplicaQueryEntity, field: ObjectQueryScalarField): QueryCursorValue {
  const data = isPlainRecord(entity.data) ? entity.data : {};
  return SCALAR_FIELD_READERS[field](entity, data);
}

function normalizeScalarBind(field: ObjectQueryScalarField, v: QueryScalarPrimitive): string | number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if ((field === "pinned" || field === "unread_agent_update") && typeof v === "string") {
    return v === "true" || v === "1" ? 1 : 0;
  }
  return v;
}

function isScalarPrimitiveMemory(v: unknown): v is QueryScalarPrimitive {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function matchesScalarLeaf(entity: ReplicaQueryEntity, leaf: ObjectQueryFilterLeaf, field: ObjectQueryScalarField): boolean {
  const actual = readScalarValue(entity, field);
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Eq) {
    if (leaf.value === null) return actual === null;
    if (!isScalarPrimitiveMemory(leaf.value) || actual === null) return false;
    return actual === normalizeScalarBind(field, leaf.value);
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Neq) {
    if (leaf.value === null) return actual !== null;
    if (!isScalarPrimitiveMemory(leaf.value)) return false;
    if (actual === null) return true;
    return actual !== normalizeScalarBind(field, leaf.value);
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.In) {
    if (!isQueryScalarArray(leaf.value) || leaf.value.length === 0 || actual === null) return false;
    return leaf.value.some((item) => actual === normalizeScalarBind(field, item));
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Contains) {
    if (typeof leaf.value !== "string" || typeof actual !== "string") return false;
    return actual.toLowerCase().includes(leaf.value.toLowerCase());
  }
  if (actual === null || typeof leaf.value !== "string" && typeof leaf.value !== "number") return false;
  const bound = normalizeScalarBind(field, leaf.value);
  const cmp = comparePrimitives(actual, bound);
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Gt) return cmp > 0;
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Gte) return cmp >= 0;
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Lt) return cmp < 0;
  return cmp <= 0;
}

function toNumInt(v: QueryScalarPrimitive): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) {
    throw new InkadeError("VALIDATION_ERROR", "Numeric property filter value must be finite");
  }
  return Math.round(n * 10000);
}

function toBoolFlag(v: QueryScalarPrimitive): boolean {
  return v === true || v === "true" || v === 1;
}

function matchesPropertyRowValue(
  row: EntityPropertyIndexRow,
  op: ObjectQueryFilterLeaf["op"],
  kind: ReturnType<typeof inferPropertyValueColumnKind>,
  target: QueryScalarPrimitive,
): boolean {
  if (op === QUERY_FILTER_OPERATORS.byKey.Contains) {
    if (typeof target !== "string" || row.valueText === null) return false;
    return row.valueText.toLowerCase().includes(target.toLowerCase());
  }
  if (kind === "number") {
    if (row.valueNumInt === null) return false;
    const rhs = toNumInt(target);
    const cmp = row.valueNumInt - rhs;
    if (op === QUERY_FILTER_OPERATORS.byKey.Eq || op === QUERY_FILTER_OPERATORS.byKey.Neq || op === QUERY_FILTER_OPERATORS.byKey.In) return cmp === 0;
    if (op === QUERY_FILTER_OPERATORS.byKey.Gt) return cmp > 0;
    if (op === QUERY_FILTER_OPERATORS.byKey.Gte) return cmp >= 0;
    if (op === QUERY_FILTER_OPERATORS.byKey.Lt) return cmp < 0;
    return cmp <= 0;
  }
  if (kind === "bool") {
    if (row.valueBool === null) return false;
    const rhs = toBoolFlag(target);
    if (op === QUERY_FILTER_OPERATORS.byKey.Eq || op === QUERY_FILTER_OPERATORS.byKey.Neq || op === QUERY_FILTER_OPERATORS.byKey.In) return row.valueBool === rhs;
    const cmp = Number(row.valueBool) - Number(rhs);
    if (op === QUERY_FILTER_OPERATORS.byKey.Gt) return cmp > 0;
    if (op === QUERY_FILTER_OPERATORS.byKey.Gte) return cmp >= 0;
    if (op === QUERY_FILTER_OPERATORS.byKey.Lt) return cmp < 0;
    return cmp <= 0;
  }
  const str = String(target);
  const candidates: string[] = [];
  if (kind === "date") {
    if (row.valueDate !== null) candidates.push(row.valueDate);
  } else if (kind === "any_date_or_text") {
    if (row.valueDate !== null) candidates.push(row.valueDate);
    if (row.valueText !== null) candidates.push(row.valueText);
  } else {
    if (row.valueText !== null) candidates.push(row.valueText);
  }
  return candidates.some((cand) => {
    const cmp = compareCodePoints(cand, str);
    if (op === QUERY_FILTER_OPERATORS.byKey.Eq || op === QUERY_FILTER_OPERATORS.byKey.Neq || op === QUERY_FILTER_OPERATORS.byKey.In) return cmp === 0;
    if (op === QUERY_FILTER_OPERATORS.byKey.Gt) return cmp > 0;
    if (op === QUERY_FILTER_OPERATORS.byKey.Gte) return cmp >= 0;
    if (op === QUERY_FILTER_OPERATORS.byKey.Lt) return cmp < 0;
    return cmp <= 0;
  });
}

function matchesPropertyLeaf(
  propRows: readonly EntityPropertyIndexRow[],
  leaf: ObjectQueryFilterLeaf,
  fieldKey: string,
): boolean {
  const fieldRows = propRows.filter((r) => r.fieldKey === fieldKey);
  if (leaf.value === null) {
    if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Eq) return fieldRows.length === 0;
    if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Neq) return fieldRows.length > 0;
    return false;
  }
  const kind = inferPropertyValueColumnKind(leaf);
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.In) {
    if (!isQueryScalarArray(leaf.value) || leaf.value.length === 0) return false;
    return leaf.value.some((val) =>
      fieldRows.some((r) => matchesPropertyRowValue(r, "in", kind, val)),
    );
  }
  if (!isScalarPrimitiveMemory(leaf.value)) return false;
  const target = leaf.value;
  const anyMatch = fieldRows.some((r) => matchesPropertyRowValue(r, leaf.op, kind, target));
  return leaf.op === QUERY_FILTER_OPERATORS.byKey.Neq ? !anyMatch : anyMatch;
}

function matchesFilterClause(
  entity: ReplicaQueryEntity,
  propRows: readonly EntityPropertyIndexRow[],
  clause: ObjectQueryFilterClause,
): boolean {
  if ("or" in clause) {
    return clause.or.some((branch) => matchesFilterClause(entity, propRows, branch));
  }
  if ("and" in clause) {
    return clause.and.every((branch) => matchesFilterClause(entity, propRows, branch));
  }
  if (isScalarFilterField(clause.field)) {
    return matchesScalarLeaf(entity, clause, clause.field);
  }
  const propKey = parsePropertyFilterField(clause.field);
  if (propKey !== null) {
    return matchesPropertyLeaf(propRows, clause, propKey);
  }
  throw new InkadeError("VALIDATION_ERROR", `Unknown filter field: "${clause.field}"`);
}

function buildEffectiveSchemaAndSpaces(allEntities: readonly ReplicaQueryEntity[]): {
  readonly schemas: readonly ParsedSchema[];
  readonly spaceParents: ReadonlyMap<string, string | null>;
} {
  const schemas: ParsedSchema[] = [];
  const spaceParents = new Map<string, string | null>();
  for (const e of allEntities) {
    if (!isPlainRecord(e.data)) continue;
    if (e.entityType === CORE_ENTITY_TYPES.byKey.Space) {
      spaceParents.set(e.entityId, readStr(e.data, "parentId"));
    } else if (e.entityType === CORE_ENTITY_TYPES.byKey.EntityPropertySchema) {
      if (e.data["deletedAt"] !== null && e.data["deletedAt"] !== undefined) continue;
      const targetType = readStr(e.data, "entityType");
      const scopeType = readStr(e.data, "scopeType");
      const fields = e.data["fields"];
      if (
        targetType &&
        PROPERTY_SCHEMA_SCOPE_TYPES.is(scopeType) &&
        Array.isArray(fields)
      ) {
        schemas.push({
          entityType: targetType,
          scopeType,
          scopeId: readStr(e.data, "scopeId"),
          schemaVersion: typeof e.data["schemaVersion"] === "number" ? e.data["schemaVersion"] : 1,
          fields: fields.filter(
            (f): f is PropertyFieldDefinition =>
              isPlainRecord(f) && typeof f["key"] === "string" && typeof f["type"] === "string",
          ),
        });
      }
    }
  }
  return { schemas, spaceParents };
}

function resolveEntityPropertyRowsMemory(
  entity: ReplicaQueryEntity,
  schemas: readonly ParsedSchema[],
  spaceParents: ReadonlyMap<string, string | null>,
): EntityPropertyIndexRow[] {
  if (!isPlainRecord(entity.data)) return [];
  const props = isPlainRecord(entity.data["properties"])
    ? entity.data["properties"]
    : entity.entityType.startsWith("custom:") && isPlainRecord(entity.data["data"])
      ? entity.data["data"]
      : null;
  if (!props || Object.keys(props).length === 0) return [];

  const matching = schemas.filter((s) => s.entityType === entity.entityType);
  if (matching.length === 0) return [];

  const wsLayer = matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace);
  const chain: string[] = [];
  const visited = new Set<string>();
  let cur: string | null = entity.spaceId;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    chain.push(cur);
    cur = spaceParents.get(cur) ?? null;
  }
  chain.reverse();
  const spaceLayers = chain
    .map((sid) => matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === sid))
    .filter((s): s is ParsedSchema => Boolean(s));
  const projectId = readStr(entity.data, "projectId");
  const projLayer = projectId
    ? matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project && s.scopeId === projectId)
    : undefined;

  const fields = resolveEffectivePropertySchema({
    workspace: wsLayer?.fields,
    spaceChain: spaceLayers.map((l) => l.fields),
    project: projLayer?.fields,
  });
  if (fields.length === 0) return [];

  const schemaVersion = Math.max(
    1,
    wsLayer?.schemaVersion ?? 1,
    ...spaceLayers.map((l) => l.schemaVersion),
    projLayer?.schemaVersion ?? 1,
  );
  return extractEntityPropertyIndexRows({
    workspaceId: asWorkspaceId("ws_replica"),
    spaceId: asSpaceId(entity.spaceId ?? "spc_none"),
    entityType: entity.entityType,
    entityId: entity.entityId,
    schemaVersion,
    updatedAt: entity.updatedAt,
    properties: props,
    fields,
  });
}

function buildTagSetsMemory(allEntities: readonly ReplicaQueryEntity[]): Map<string, Set<string>> {
  const tagsByEntity = new Map<string, Set<string>>();
  const addTag = (entityType: string, entityId: string, rawTag: string): void => {
    const clean = normalizeTagKey(rawTag);
    if (!clean) return;
    const key = `${entityType}:${entityId}`;
    let set = tagsByEntity.get(key);
    if (!set) {
      set = new Set<string>();
      tagsByEntity.set(key, set);
    }
    set.add(clean);
  };

  for (const e of allEntities) {
    if (!isPlainRecord(e.data)) continue;
    if (e.entityType === CORE_ENTITY_TYPES.byKey.EntityTag) {
      if (e.data["deletedAt"] !== null && e.data["deletedAt"] !== undefined) continue;
      const t = readStr(e.data, "entityType");
      const id = readStr(e.data, "entityId");
      const k = readStr(e.data, "tagKey");
      if (t && id && k) addTag(t, id, k);
    } else if (Array.isArray(e.data["tags"])) {
      for (const raw of e.data["tags"]) {
        if (typeof raw === "string") addTag(e.entityType, e.entityId, raw);
      }
    }
  }
  return tagsByEntity;
}

function expandTokenWordsForMemoryFts(text: string): Set<string> {
  const words = new Set<string>();
  const baseTokens = tokenizeForSearch(text).split(/\s+/).filter(Boolean);
  for (const t of baseTokens) {
    words.add(t);
  }
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]+/g, " ");
  for (const t of tokenizeForSearch(expanded).split(/\s+/).filter(Boolean)) {
    words.add(t);
  }
  return words;
}

function matchesFtsQueryMemory(entity: ReplicaQueryEntity, rawQuery: string, entityTags: ReadonlySet<string>): boolean {
  if (entity.entityType !== CORE_ENTITY_TYPES.byKey.Document) return false;
  if (!isPlainRecord(entity.data)) return false;
  if (readStr(entity.data, "trashedAt") !== null) return false;
  if (readStr(entity.data, "visibility") === "system_hidden") return false;

  const queryExpr = buildFtsMatchQuery(rawQuery);
  if (!queryExpr) return false;

  const title = readStr(entity.data, "title") ?? "";
  const body =
    readStr(entity.data, "contentText") ??
    readStr(entity.data, "contentMarkdown") ??
    readStr(entity.data, "excerpt") ??
    "";
  const combined = `${title} ${[...entityTags].join(" ")} ${body}`;
  const indexTokens = [...expandTokenWordsForMemoryFts(combined)];
  const indexTokenSet = new Set(indexTokens);

  const rawChunks = rawQuery
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  if (rawChunks.length === 0) return false;

  const requiredTokens = tokenizeForSearch(rawChunks.join(" ")).split(/\s+/).filter(Boolean);
  for (const tok of requiredTokens) {
    if (/^[a-z0-9_]+$/.test(tok)) {
      const prefixHit = indexTokens.some((candidate) => candidate.startsWith(tok));
      if (!prefixHit) return false;
    } else if (!indexTokenSet.has(tok)) {
      return false;
    }
  }
  return true;
}

function compareEntitiesBySort(
  a: ReplicaQueryEntity,
  b: ReplicaQueryEntity,
  effectiveSort: readonly ObjectQuerySortClause[],
): number {
  for (const clause of effectiveSort) {
    const va = readSortValue(a, clause.field);
    const vb = readSortValue(b, clause.field);
    if (va === vb) continue;
    if (isSortFieldNullableMemory(clause.field)) {
      if (va === null) return 1;
      if (vb === null) return -1;
    }
    if (va !== null && vb !== null) {
      const cmp = comparePrimitives(va, vb);
      if (cmp !== 0) return clause.dir === SORT_DIRECTIONS.byKey.Asc ? cmp : -cmp;
    }
  }
  const lastSort = effectiveSort[effectiveSort.length - 1];
  if (!lastSort || lastSort.field !== OBJECT_QUERY_SORT_FIELDS.byKey.Id) {
    return compareCodePoints(a.entityId, b.entityId);
  }
  return 0;
}

function isAfterCursor(
  entity: ReplicaQueryEntity,
  effectiveSort: readonly ObjectQuerySortClause[],
  cursorValues: readonly QueryCursorValue[],
  cursorId: string,
): boolean {
  const keys: {
    readonly dir: "asc" | "desc";
    readonly nullable: boolean;
    readonly actual: QueryCursorValue;
    readonly target: QueryCursorValue;
  }[] = effectiveSort.map((s, idx) => ({
    dir: s.dir,
    nullable: isSortFieldNullableMemory(s.field),
    actual: readSortValue(entity, s.field),
    target: cursorValues[idx] ?? null,
  }));

  const lastSort = effectiveSort[effectiveSort.length - 1];
  if (!lastSort || lastSort.field !== OBJECT_QUERY_SORT_FIELDS.byKey.Id) {
    keys.push({
      dir: SORT_DIRECTIONS.byKey.Asc,
      nullable: false,
      actual: entity.entityId,
      target: cursorId,
    });
  }

  for (const k of keys) {
    if (k.actual === k.target) continue;
    if (k.target === null) {
      if (k.actual === null) continue;
      return false;
    }
    if (k.actual === null) {
      return k.nullable;
    }
    const cmp = comparePrimitives(k.actual, k.target);
    return k.dir === SORT_DIRECTIONS.byKey.Asc ? cmp > 0 : cmp < 0;
  }
  return false;
}

interface PreparedMemoryQueryPlan {
  readonly empty: boolean;
  readonly ast: ObjectQueryAST;
  readonly effectiveSort: readonly ObjectQuerySortClause[];
  readonly cursorPayload: { readonly values: readonly QueryCursorValue[]; readonly id: string } | null;
  readonly effectiveTypes: ReturnType<typeof intersectEntityTypePatterns>;
  readonly effectiveSpaceSet: ReadonlySet<string> | null;
  readonly effectiveVis: ReadonlySet<string>;
  readonly normalizedTagAllowlist: readonly string[] | null;
  readonly normalizedAstTags: readonly string[] | null;
  readonly normalizedTagPrefixes: readonly string[] | null;
  readonly normalizedExcludeTags: readonly string[] | null;
  readonly allowedTrustTierSet: ReadonlySet<string> | null;
  readonly astTrustTierSet: ReadonlySet<string> | null;
  readonly allowedSubtypes: readonly string[] | undefined;
}

function intersectMemorySpaces(
  astSpaces: readonly string[] | undefined,
  scopeSpaces: readonly string[] | undefined,
): ReadonlySet<string> | null {
  if (astSpaces === undefined && scopeSpaces === undefined) return null;
  if (astSpaces !== undefined && scopeSpaces !== undefined) {
    const scopeSet = new Set(scopeSpaces);
    return new Set(astSpaces.filter((s) => scopeSet.has(s)));
  }
  return new Set(astSpaces ?? scopeSpaces ?? []);
}

function decodeValidatedCursor(
  cursorStr: string | undefined,
  effectiveSort: readonly ObjectQuerySortClause[],
): { readonly values: readonly QueryCursorValue[]; readonly id: string } | null {
  if (cursorStr === undefined) return null;
  const parsed = decodeObjectQueryCursor(cursorStr);
  const sortMatches =
    parsed.sort.length === effectiveSort.length &&
    parsed.sort.every(
      (item, idx) => item.field === effectiveSort[idx]?.field && item.dir === effectiveSort[idx]?.dir,
    );
  if (!sortMatches) {
    throw new InkadeError("VALIDATION_ERROR", "Cursor sort metadata does not match query sort");
  }
  return { values: parsed.values, id: parsed.id };
}

function prepareMemoryQueryPlan(
  rawAst: ObjectQueryAST,
  rawScopeFilter: ObjectQueryScopeFilter,
  options?: { readonly enableFts?: boolean | undefined },
): PreparedMemoryQueryPlan {
  const ast = parseObjectQueryAst(rawAst);
  const scopeFilter = parseObjectQueryScopeFilter(rawScopeFilter);
  if (ast.q !== undefined && ast.q.trim().length > 0 && options?.enableFts === false) {
    throw new InkadeError("VALIDATION_ERROR", 'Full-text query "q" is not supported on this backend');
  }
  const effectiveSort: readonly ObjectQuerySortClause[] =
    ast.sort && ast.sort.length > 0
      ? ast.sort
      : [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc }];
  const cursorPayload = decodeValidatedCursor(ast.cursor, effectiveSort);
  const baseVis = scopeFilter.allowedVisibilities ?? ["user", "system_hidden"];
  const effectiveVis = new Set(ast.includeSystem ? baseVis : baseVis.filter((v) => v === DOCUMENT_VISIBILITIES.byKey.User));
  const effectiveTypes =
    scopeFilter.allowedEntityTypes !== undefined
      ? intersectEntityTypePatterns(ast.entityTypes, scopeFilter.allowedEntityTypes)
      : [...ast.entityTypes];
  const effectiveSpaceSet = intersectMemorySpaces(ast.spaceIds, scopeFilter.spaceIds);
  const normalizedTagAllowlist =
    scopeFilter.tagAllowlist !== undefined ? normalizeQueryTags(scopeFilter.tagAllowlist) : null;
  const normalizedAstTags = ast.tags !== undefined ? normalizeQueryTags(ast.tags) : null;
  const normalizedTagPrefixes =
    ast.tagPrefixes !== undefined ? normalizeQueryTagPrefixes(ast.tagPrefixes) : null;
  const normalizedExcludeTags =
    ast.excludeTags !== undefined && ast.excludeTags.length > 0 ? normalizeQueryTags(ast.excludeTags) : null;

  const hasEmptySlice = [
    scopeFilter.spaceIds,
    scopeFilter.allowedEntityTypes,
    scopeFilter.tagAllowlist,
    scopeFilter.allowedTrustTiers,
    scopeFilter.allowedVisibilities,
    scopeFilter.entitySubtypes,
    ast.spaceIds,
    ast.tags,
    ast.tagPrefixes,
    ast.trustTiers,
    effectiveTypes,
    normalizedTagAllowlist,
    normalizedAstTags,
    normalizedTagPrefixes,
  ].some((arr) => arr?.length === 0);

  const empty = hasEmptySlice || effectiveVis.size === 0 || (effectiveSpaceSet !== null && effectiveSpaceSet.size === 0);
  return {
    empty,
    ast,
    effectiveSort,
    cursorPayload,
    effectiveTypes,
    effectiveSpaceSet,
    effectiveVis,
    normalizedTagAllowlist,
    normalizedAstTags,
    normalizedTagPrefixes,
    normalizedExcludeTags,
    allowedTrustTierSet: scopeFilter.allowedTrustTiers !== undefined ? new Set(scopeFilter.allowedTrustTiers) : null,
    astTrustTierSet: ast.trustTiers !== undefined ? new Set(ast.trustTiers) : null,
    allowedSubtypes: scopeFilter.entitySubtypes,
  };
}

function matchesMemoryTags(entityTags: ReadonlySet<string>, plan: PreparedMemoryQueryPlan): boolean {
  if (plan.normalizedTagAllowlist !== null && !plan.normalizedTagAllowlist.some((t) => entityTags.has(t))) {
    return false;
  }
  if (plan.normalizedAstTags !== null) {
    const tagOk =
      plan.ast.tagMode === "all"
        ? plan.normalizedAstTags.every((t) => entityTags.has(t))
        : plan.normalizedAstTags.some((t) => entityTags.has(t));
    if (!tagOk) return false;
  }
  if (plan.normalizedTagPrefixes !== null) {
    const lowerEntityTags = [...entityTags].map((t) => normalizeTagKey(t));
    const matchesPrefix = (prefix: string): boolean =>
      lowerEntityTags.some((tag) => tag === prefix || tag.startsWith(`${prefix}/`));
    const prefixOk =
      plan.ast.tagMode === "all"
        ? plan.normalizedTagPrefixes.every(matchesPrefix)
        : plan.normalizedTagPrefixes.some(matchesPrefix);
    if (!prefixOk) return false;
  }
  if (plan.normalizedExcludeTags !== null && plan.normalizedExcludeTags.some((t) => entityTags.has(t))) {
    return false;
  }
  return true;
}

function matchesPreparedMemoryScope(
  entity: ReplicaQueryEntity,
  plan: PreparedMemoryQueryPlan,
  entityTags: ReadonlySet<string>,
): boolean {
  const { ast } = plan;
  if (!plan.effectiveTypes.some((pat) => matchesReplicaAstEntityPattern(entity.entityType, pat))) return false;
  const trashedAt = readScalarValue(entity, "trashed_at");
  if (ast.trashedOnly ? trashedAt === null : !ast.includeTrashed && trashedAt !== null) return false;
  const vis = readScalarValue(entity, "visibility");
  if (vis !== "user" && vis !== "system_hidden") return false;
  if (!plan.effectiveVis.has(vis)) return false;
  if (plan.effectiveSpaceSet !== null && (!entity.spaceId || !plan.effectiveSpaceSet.has(entity.spaceId))) {
    return false;
  }
  if (ast.parentId !== undefined && readScalarValue(entity, "parent_id") !== ast.parentId) return false;
  if (plan.allowedSubtypes !== undefined) {
    const subtype = readScalarValue(entity, "kind");
    if (typeof subtype !== "string" || !plan.allowedSubtypes.includes(subtype)) return false;
  }
  const trustTier = readScalarValue(entity, "trust_tier");
  if (plan.allowedTrustTierSet !== null && isTrustTierScopedEntityType(entity.entityType)) {
    if (typeof trustTier !== "string" || !plan.allowedTrustTierSet.has(trustTier)) return false;
  }
  if (plan.astTrustTierSet !== null && (typeof trustTier !== "string" || !plan.astTrustTierSet.has(trustTier))) {
    return false;
  }
  return matchesMemoryTags(entityTags, plan);
}

export function evaluateMemoryQueryByAst(
  allEntities: readonly ReplicaQueryEntity[],
  rawAst: ObjectQueryAST,
  rawScopeFilter: ObjectQueryScopeFilter,
  options?: { readonly enableFts?: boolean | undefined },
): ObjectQueryResult<ReplicaQueryEntity> {
  const plan = prepareMemoryQueryPlan(rawAst, rawScopeFilter, options);
  if (plan.empty) {
    return { items: [], totalCount: 0, hasMore: false, nextCursor: null };
  }
  const { schemas, spaceParents } = buildEffectiveSchemaAndSpaces(allEntities);
  const tagsByEntity = buildTagSetsMemory(allEntities);
  const { ast, effectiveSort, cursorPayload } = plan;

  const matched = allEntities.filter((entity) => {
    const entityTags = tagsByEntity.get(entity.key) ?? new Set<string>();
    if (!matchesPreparedMemoryScope(entity, plan, entityTags)) return false;
    if (ast.q !== undefined && ast.q.trim().length > 0 && !matchesFtsQueryMemory(entity, ast.q, entityTags)) {
      return false;
    }
    if (ast.filters && ast.filters.length > 0) {
      const propRows = resolveEntityPropertyRowsMemory(entity, schemas, spaceParents);
      if (!ast.filters.every((clause) => matchesFilterClause(entity, propRows, clause))) return false;
    }
    return true;
  });

  matched.sort((a, b) => compareEntitiesBySort(a, b, effectiveSort));
  const afterCursor = cursorPayload
    ? matched.filter((item) => isAfterCursor(item, effectiveSort, cursorPayload.values, cursorPayload.id))
    : matched;
  const pageItems = afterCursor.slice(0, ast.limit);
  const last = pageItems[pageItems.length - 1];
  const hasMore = afterCursor.length > ast.limit;
  const nextCursor =
    hasMore && last
      ? encodeObjectQueryCursor({
          v: 1,
          sort: [...effectiveSort],
          values: effectiveSort.map((s) => readSortValue(last, s.field)),
          id: last.entityId,
        })
      : null;
  return { items: pageItems, totalCount: matched.length, hasMore, nextCursor };
}
