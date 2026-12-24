import { assertNever } from "./domain-literals.ts";
import type { DocumentId, SpaceId } from "./ids.ts";
import { normalizeTagKey } from "./normalizers-pure.ts";
import { isCustomEntityType } from "./open-objects/custom-entity-type-pure.ts";
import type { OpenEntityType, SortDirection } from "./types/common.ts";
import type { DocumentSummary } from "./types/document.ts";
import type { ProjectRecord } from "./types/project.ts";
import {
  CORE_ENTITY_TYPES,
  PROPERTY_FIELD_TYPES,
  SAVED_VIEW_TARGETS,
  SORT_DIRECTIONS,
} from "./domain-constants-pure.ts";
import type {
  InkadeViewSortRule,
  PropertyFieldDefinition,
  ViewQueryDocumentItem,
  ViewQueryNumericAggregate,
  ViewQueryRequest,
  ViewQueryResponse,
} from "./types/property-schema.ts";
import type { SavedViewFilter, SavedViewTarget } from "./types/saved-view.ts";
import type { TaskRecord } from "./types/task.ts";
import { QUERY_FILTER_OPERATORS } from "./query/operator-matrix.ts";

export interface SavedViewTargetInput {
  readonly targetEntityType?: OpenEntityType | undefined;
  readonly filter?: SavedViewFilter | undefined;
}

export function getSavedViewTarget(view: SavedViewTargetInput): SavedViewTarget {
  const filterTarget = view.filter?.target;
  if (filterTarget === SAVED_VIEW_TARGETS.byKey.Tasks || filterTarget === SAVED_VIEW_TARGETS.byKey.Projects || filterTarget === SAVED_VIEW_TARGETS.byKey.Documents) {
    return filterTarget;
  }
  const entityType = view.filter?.targetEntityType ?? view.targetEntityType;
  if (entityType === CORE_ENTITY_TYPES.byKey.Task) return SAVED_VIEW_TARGETS.byKey.Tasks;
  if (entityType === CORE_ENTITY_TYPES.byKey.Project) return SAVED_VIEW_TARGETS.byKey.Projects;
  return SAVED_VIEW_TARGETS.byKey.Documents;
}

export function savedViewTargetEntityType(view: SavedViewTargetInput): OpenEntityType {
  return view.filter?.targetEntityType ?? view.targetEntityType ?? CORE_ENTITY_TYPES.byKey.Document;
}

export function isOpenObjectSavedView(view: SavedViewTargetInput): boolean {
  return isCustomEntityType(savedViewTargetEntityType(view));
}

export function isDocumentSavedView(view: SavedViewTargetInput): boolean {
  return (
    getSavedViewTarget(view) === SAVED_VIEW_TARGETS.byKey.Documents &&
    savedViewTargetEntityType(view) === CORE_ENTITY_TYPES.byKey.Document
  );
}

export function isTaskSavedView(view: SavedViewTargetInput): boolean {
  return getSavedViewTarget(view) === SAVED_VIEW_TARGETS.byKey.Tasks;
}

export function isProjectSavedView(view: SavedViewTargetInput): boolean {
  return getSavedViewTarget(view) === SAVED_VIEW_TARGETS.byKey.Projects;
}

function readDocumentFieldValue(
  doc: Pick<
    DocumentSummary,
    | "id"
    | "title"
    | "kind"
    | "spaceId"
    | "tags"
    | "pinned"
    | "unreadAgentUpdate"
    | "sourceUrl"
    | "properties"
    | "createdAt"
    | "updatedAt"
    | "dailyDate"
  >,
  field: string,
): unknown {
  switch (field) {
    case "id":
      return doc.id;
    case "title":
      return doc.title;
    case "kind":
      return doc.kind;
    case "spaceId":
    case "space":
      return doc.spaceId;
    case "tags":
      return doc.tags;
    case "pinned":
      return doc.pinned;
    case "unreadAgentUpdate":
      return doc.unreadAgentUpdate;
    case "sourceUrl":
      return doc.sourceUrl ?? doc.properties?.["sourceUrl"] ?? null;
    case "createdAt":
      return doc.createdAt;
    case "updatedAt":
      return doc.updatedAt;
    case "dailyDate":
      return doc.dailyDate;
    default:
      return doc.properties?.[field];
  }
}

function readTaskFieldValue(task: TaskRecord, field: string): unknown {
  switch (field) {
    case "id":
      return task.id;
    case "title":
      return task.title;
    case "spaceId":
    case "space":
      return task.spaceId;
    case "projectId":
    case "project":
      return task.projectId;
    case "milestoneId":
      return task.milestoneId;
    case "statusId":
      return task.statusId;
    case "priority":
      return task.priority;
    case "scheduledDate":
      return task.scheduledDate;
    case "scheduledSlot":
      return task.scheduledSlot;
    case "scheduledStartMin":
      return task.scheduledStartMin;
    case "durationMin":
      return task.durationMin;
    case "dueDate":
      return task.dueDate;
    case "dueTimeMin":
      return task.dueTimeMin;
    case "recurrenceRule":
      return task.recurrenceRule;
    case "sourceKind":
      return task.sourceKind;
    case "tags":
      return task.tags;
    case "completedAt":
      return task.completedAt;
    case "canceledAt":
      return task.canceledAt;
    case "createdAt":
      return task.createdAt;
    case "updatedAt":
      return task.updatedAt;
    default:
      return task.properties?.[field];
  }
}

function readProjectFieldValue(project: ProjectRecord, field: string): unknown {
  switch (field) {
    case "id":
      return project.id;
    case "name":
    case "title":
      return project.name;
    case "slug":
      return project.slug;
    case "keyPrefix":
      return project.keyPrefix;
    case "spaceId":
    case "space":
      return project.spaceId;
    case "status":
      return project.status;
    case "leadId":
      return project.leadId;
    case "startDate":
      return project.startDate;
    case "targetDate":
      return project.targetDate;
    case "sortOrder":
      return project.sortOrder;
    case "createdAt":
      return project.createdAt;
    case "updatedAt":
      return project.updatedAt;
    default:
      return project.properties?.[field];
  }
}

export function formatPropertyScalar(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map(formatPropertyScalar).join(", ");
  }
  try {
    return JSON.stringify(value);
  } catch {
    // intentional-fallback: best-effort parse failed; empty string is a safe fallback
    return "";
  }
}

function matchesEquality(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(actual)) {
    return actual.some((item) => matchesEquality(item, expected));
  }
  if (typeof actual === "string" && typeof expected === "string") {
    return actual.trim().toLowerCase() === expected.trim().toLowerCase();
  }
  return actual === expected;
}

function compareNumericOrText(
  actual: unknown,
  value: unknown,
  op:
    | typeof QUERY_FILTER_OPERATORS.byKey.Gt
    | typeof QUERY_FILTER_OPERATORS.byKey.Gte
    | typeof QUERY_FILTER_OPERATORS.byKey.Lt
    | typeof QUERY_FILTER_OPERATORS.byKey.Lte,
): boolean {
  const aNum = typeof actual === "number" ? actual : Number(actual);
  const bNum = typeof value === "number" ? value : Number(value);
  if (Number.isFinite(aNum) && Number.isFinite(bNum)) {
    if (op === QUERY_FILTER_OPERATORS.byKey.Gt) return aNum > bNum;
    if (op === QUERY_FILTER_OPERATORS.byKey.Gte) return aNum >= bNum;
    if (op === QUERY_FILTER_OPERATORS.byKey.Lt) return aNum < bNum;
    return aNum <= bNum;
  }
  const aStr = formatPropertyScalar(actual);
  const bStr = formatPropertyScalar(value);
  if (!aStr) return false;
  if (op === QUERY_FILTER_OPERATORS.byKey.Gt) return aStr > bStr;
  if (op === QUERY_FILTER_OPERATORS.byKey.Gte) return aStr >= bStr;
  if (op === QUERY_FILTER_OPERATORS.byKey.Lt) return aStr < bStr;
  return aStr <= bStr;
}

function matchesCondition(actual: unknown, rawCond: unknown): boolean {
  if (
    rawCond &&
    typeof rawCond === "object" &&
    !Array.isArray(rawCond) &&
    "op" in rawCond &&
    typeof (rawCond as { op?: unknown }).op === "string"
  ) {
    const rawOp = (rawCond as { op?: unknown }).op;
    if (!QUERY_FILTER_OPERATORS.is(rawOp)) return false;
    const op = rawOp;
    const value = (rawCond as { value?: unknown }).value;
    switch (op) {
      case QUERY_FILTER_OPERATORS.byKey.Eq:
        return matchesEquality(actual, value);
      case QUERY_FILTER_OPERATORS.byKey.Neq:
        return !matchesEquality(actual, value);
      case QUERY_FILTER_OPERATORS.byKey.Contains: {
        const needle = formatPropertyScalar(value).toLowerCase();
        if (!needle) return true;
        if (Array.isArray(actual)) {
          return actual.some((item) => formatPropertyScalar(item).toLowerCase().includes(needle));
        }
        return formatPropertyScalar(actual).toLowerCase().includes(needle);
      }
      case QUERY_FILTER_OPERATORS.byKey.Gt:
      case QUERY_FILTER_OPERATORS.byKey.Gte:
      case QUERY_FILTER_OPERATORS.byKey.Lt:
      case QUERY_FILTER_OPERATORS.byKey.Lte:
        return compareNumericOrText(actual, value, op);
      case QUERY_FILTER_OPERATORS.byKey.In:
        return Array.isArray(value) && value.some((item) => matchesEquality(actual, item));
      default:
        return assertNever(op, "QueryFilterOperator");
    }
  }

  if (Array.isArray(rawCond)) {
    return rawCond.some((item) => matchesEquality(actual, item));
  }
  return matchesEquality(actual, rawCond);
}

function compareSortValues(a: unknown, b: unknown, dir: SortDirection): number {
  const mult = dir === SORT_DIRECTIONS.byKey.Asc ? 1 : -1;
  const aEmpty = a === null || a === undefined || a === "";
  const bEmpty = b === null || b === undefined || b === "";
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  if (typeof a === "number" && typeof b === "number") {
    return (a - b) * mult;
  }
  if (typeof a === "boolean" && typeof b === "boolean") {
    return (Number(a) - Number(b)) * mult;
  }
  const aStr = formatPropertyScalar(a);
  const bStr = formatPropertyScalar(b);
  return aStr.localeCompare(bStr, undefined, { numeric: true, sensitivity: "base" }) * mult;
}

function isSortRuleArray(
  value: InkadeViewSortRule | readonly InkadeViewSortRule[],
): value is readonly InkadeViewSortRule[] {
  return Array.isArray(value);
}

export function normalizeSortRules(
  sort?: InkadeViewSortRule | readonly InkadeViewSortRule[] | null,
  sortRules?: readonly InkadeViewSortRule[] | null,
): readonly InkadeViewSortRule[] {
  if (sortRules && sortRules.length > 0) return sortRules;
  if (!sort) return [{ field: "updatedAt", dir: SORT_DIRECTIONS.byKey.Desc }];
  return isSortRuleArray(sort) ? sort : [sort];
}

function matchesRelatedDocId(value: unknown, targetDocId: string): boolean {
  if (typeof value === "string") {
    return value.trim() === targetDocId;
  }
  if (Array.isArray(value)) {
    return value.some((item) => typeof item === "string" && item.trim() === targetDocId);
  }
  return false;
}

function matchesTagHierarchy(tags: readonly string[], tagFilter: string | undefined): boolean {
  if (!tagFilter) return true;
  return tags.some(
    (tag) => tag.toLowerCase() === tagFilter || tag.toLowerCase().startsWith(`${tagFilter}/`),
  );
}

interface ViewQueryableEntity {
  readonly id: string;
  readonly spaceId: SpaceId | null;
  readonly tags?: readonly string[] | undefined;
  readonly properties?: Readonly<Record<string, unknown>> | null | undefined;
  readonly updatedAt: string;
}

export interface GenericViewQueryResult<T> {
  readonly items: readonly T[];
  readonly totalCount: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly numericAggregates: readonly ViewQueryNumericAggregate[];
}

function matchesBaseEntityFilters<T extends ViewQueryableEntity>(
  item: T,
  request: ViewQueryRequest,
  queryNeedle: string,
  filterEntries: ReadonlyArray<readonly [string, unknown]>,
  relationFieldKeys: readonly string[],
  readField: (item: T, field: string) => unknown,
  matchesSpecificFilters: (item: T, queryNeedle: string) => boolean,
  options?: {
    readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
    readonly relatedDocIdFilter?: string | undefined;
    readonly tagFilter?: string | undefined;
  },
): boolean {
  if (options?.matchingSpaceIds) {
    if (!item.spaceId || !options.matchingSpaceIds.has(item.spaceId)) return false;
  } else if (request.spaceId && item.spaceId !== request.spaceId) {
    return false;
  }
  if (options?.relatedDocIdFilter) {
    const targetDocId = options.relatedDocIdFilter;
    const hasRelationMatch = relationFieldKeys.some((key) =>
      matchesRelatedDocId(item.properties?.[key], targetDocId),
    );
    if (!hasRelationMatch) return false;
  }
  if (!matchesTagHierarchy(item.tags ?? [], options?.tagFilter)) return false;
  if (!matchesSpecificFilters(item, queryNeedle)) return false;
  return filterEntries.every(([field, cond]) => matchesCondition(readField(item, field), cond));
}

function computeNumericAggregates<T extends ViewQueryableEntity>(
  items: readonly T[],
  schemaFields: readonly PropertyFieldDefinition[],
): readonly ViewQueryNumericAggregate[] {
  const numericAggregates: ViewQueryNumericAggregate[] = [];
  for (const field of schemaFields) {
    if (field.type !== PROPERTY_FIELD_TYPES.byKey.Number) continue;
    let count = 0;
    let sum = 0;
    for (const item of items) {
      const raw = item.properties?.[field.key];
      const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
      if (Number.isFinite(num)) {
        count += 1;
        sum += num;
      }
    }
    numericAggregates.push({
      field: field.key,
      count,
      sum,
      avg: count > 0 ? sum / count : 0,
    });
  }
  return numericAggregates;
}

function evaluateEntityViewQuery<T extends ViewQueryableEntity>(
  entities: readonly T[],
  schemaFields: readonly PropertyFieldDefinition[],
  request: ViewQueryRequest,
  readField: (item: T, field: string) => unknown,
  matchesSpecificFilters: (item: T, queryNeedle: string) => boolean,
  options?: {
    readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
    readonly relatedDocIdFilter?: DocumentId | undefined;
  },
): GenericViewQueryResult<T> {
  const queryNeedle = request.query?.trim().toLowerCase() ?? "";
  const filterEntries = Object.entries(request.filter ?? {});
  const normalizedTag = request.tag ? normalizeTagKey(request.tag) : "";
  const tagFilter = normalizedTag.length > 0 ? normalizedTag : undefined;
  const relatedDocIdFilter = options?.relatedDocIdFilter?.trim() || undefined;
  const relationFieldKeys = relatedDocIdFilter
    ? schemaFields.filter((field) => field.type === PROPERTY_FIELD_TYPES.byKey.RelationDoc).map((field) => field.key)
    : [];

  const filterOptions = {
    matchingSpaceIds: options?.matchingSpaceIds,
    relatedDocIdFilter,
    tagFilter,
  };
  const filtered = entities.filter((item) =>
    matchesBaseEntityFilters(
      item,
      request,
      queryNeedle,
      filterEntries,
      relationFieldKeys,
      readField,
      matchesSpecificFilters,
      filterOptions,
    ),
  );

  const effectiveSortRules = normalizeSortRules(request.sort, request.sortRules);
  const sorted = [...filtered].sort((a, b) => {
    for (const rule of effectiveSortRules) {
      const cmp = compareSortValues(
        readField(a, rule.field),
        readField(b, rule.field),
        rule.dir,
      );
      if (cmp !== 0) return cmp;
    }
    return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
  });

  const numericAggregates = computeNumericAggregates(sorted, schemaFields);
  const limit = Math.max(1, Math.min(200, request.limit ?? 50));
  const offset = Math.max(0, request.offset ?? 0);
  const items = sorted.slice(offset, offset + limit);

  return {
    items,
    totalCount: sorted.length,
    limit,
    offset,
    hasMore: offset + items.length < sorted.length,
    schemaFields,
    numericAggregates,
  };
}

/**
 * Pure deterministic evaluator for SavedView / ```inkade-view``` queries across already-authorized documents.
 */
export function evaluateViewQueryOnDocuments<T extends ViewQueryDocumentItem>(
  authorizedDocs: readonly T[],
  schemaFields: readonly PropertyFieldDefinition[],
  request: ViewQueryRequest,
  options?: {
    readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
    readonly relatedDocIdFilter?: DocumentId | undefined;
  },
): Omit<ViewQueryResponse, "documents"> & { readonly documents: readonly T[] } {
  const result = evaluateEntityViewQuery(
    authorizedDocs,
    schemaFields,
    request,
    readDocumentFieldValue,
    (doc, queryNeedle) => {
      if (request.entityType && request.entityType !== CORE_ENTITY_TYPES.byKey.Document) return false;
      if (request.kind && doc.kind !== request.kind) return false;
      if (request.pinnedOnly && !doc.pinned) return false;
      if (request.unreadOnly && !doc.unreadAgentUpdate) return false;
      if (!queryNeedle) return true;
      return (
        doc.title.toLowerCase().includes(queryNeedle) ||
        doc.excerpt.toLowerCase().includes(queryNeedle) ||
        doc.tags.some((t) => t.toLowerCase().includes(queryNeedle))
      );
    },
    options,
  );
  return {
    documents: result.items,
    totalCount: result.totalCount,
    limit: result.limit,
    offset: result.offset,
    hasMore: result.hasMore,
    schemaFields: result.schemaFields,
    numericAggregates: result.numericAggregates,
  };
}

/**
 * Pure deterministic evaluator for SavedView / query expressions across already-authorized first-class `TaskRecord`s.
 */
export function evaluateViewQueryOnTasks<T extends TaskRecord>(
  authorizedTasks: readonly T[],
  schemaFields: readonly PropertyFieldDefinition[],
  request: ViewQueryRequest,
  options?: {
    readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
    readonly relatedDocIdFilter?: DocumentId | undefined;
  },
): GenericViewQueryResult<T> {
  return evaluateEntityViewQuery(
    authorizedTasks,
    schemaFields,
    request,
    readTaskFieldValue,
    (task, queryNeedle) => {
      if (request.entityType && request.entityType !== CORE_ENTITY_TYPES.byKey.Task) return false;
      if (request.projectId && task.projectId !== request.projectId) return false;
      if (!queryNeedle) return true;
      return (
        task.title.toLowerCase().includes(queryNeedle) ||
        task.descriptionMarkdown.toLowerCase().includes(queryNeedle) ||
        task.tags.some((t) => t.toLowerCase().includes(queryNeedle))
      );
    },
    options,
  );
}

/**
 * Pure deterministic evaluator for SavedView / query expressions across already-authorized first-class `ProjectRecord`s.
 */
export function evaluateViewQueryOnProjects<T extends ProjectRecord>(
  authorizedProjects: readonly T[],
  schemaFields: readonly PropertyFieldDefinition[],
  request: ViewQueryRequest,
  options?: {
    readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
    readonly relatedDocIdFilter?: DocumentId | undefined;
  },
): GenericViewQueryResult<T> {
  return evaluateEntityViewQuery(
    authorizedProjects,
    schemaFields,
    request,
    readProjectFieldValue,
    (project: T, queryNeedle: string) => {
      if (request.entityType && request.entityType !== CORE_ENTITY_TYPES.byKey.Project) return false;
      if (request.projectId && project.id !== request.projectId) return false;
      if (!queryNeedle) return true;
      return (
        project.name.toLowerCase().includes(queryNeedle) ||
        project.slug.toLowerCase().includes(queryNeedle) ||
        project.keyPrefix.toLowerCase().includes(queryNeedle) ||
        project.summary.toLowerCase().includes(queryNeedle)
      );
    },
    options,
  );
}
