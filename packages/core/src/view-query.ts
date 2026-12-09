import type { DocumentId, SpaceId } from "./ids.ts";
import type { SortDirection } from "./types/common.ts";
import type { DocumentSummary } from "./types/document.ts";
import {
  inkadeViewStructuredConditionSchema,
  type InkadeViewSortRule,
  type PropertyFieldDefinition,
  type ViewQueryDocumentItem,
  type ViewQueryNumericAggregate,
  type ViewQueryRequest,
  type ViewQueryResponse,
} from "./types/property-schema.ts";
import type { SavedView, SavedViewFilter, SavedViewTarget } from "./types/saved-view.ts";

export function getSavedViewTarget(
  view: Pick<SavedView, "filter"> | { readonly filter?: SavedViewFilter | undefined },
): SavedViewTarget {
  return view.filter?.target === "tasks" ? "tasks" : "documents";
}

export function isDocumentSavedView(
  view: Pick<SavedView, "filter"> | { readonly filter?: SavedViewFilter | undefined },
): boolean {
  return getSavedViewTarget(view) === "documents";
}

export function isTaskSavedView(
  view: Pick<SavedView, "filter"> | { readonly filter?: SavedViewFilter | undefined },
): boolean {
  return getSavedViewTarget(view) === "tasks";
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
  if (field === "id") return doc.id;
  if (field === "title") return doc.title;
  if (field === "kind") return doc.kind;
  if (field === "spaceId" || field === "space") return doc.spaceId;
  if (field === "tags") return doc.tags;
  if (field === "pinned") return doc.pinned;
  if (field === "unreadAgentUpdate") return doc.unreadAgentUpdate;
  if (field === "sourceUrl") return doc.sourceUrl ?? doc.properties?.["sourceUrl"] ?? null;
  if (field === "createdAt") return doc.createdAt;
  if (field === "updatedAt") return doc.updatedAt;
  if (field === "dailyDate") return doc.dailyDate;
  return doc.properties?.[field];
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

function matchesCondition(actual: unknown, rawCond: unknown): boolean {
  if (
    rawCond &&
    typeof rawCond === "object" &&
    !Array.isArray(rawCond) &&
    "op" in rawCond &&
    typeof (rawCond as { op?: unknown }).op === "string"
  ) {
    const cond = inkadeViewStructuredConditionSchema.safeParse(rawCond);
    if (!cond.success) return false;
    const { op, value } = cond.data;
    switch (op) {
      case "eq":
        return matchesEquality(actual, value);
      case "neq":
        return !matchesEquality(actual, value);
      case "contains": {
        const needle = formatPropertyScalar(value).toLowerCase();
        if (!needle) return true;
        if (Array.isArray(actual)) {
          return actual.some((item) => formatPropertyScalar(item).toLowerCase().includes(needle));
        }
        return formatPropertyScalar(actual).toLowerCase().includes(needle);
      }
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        const aNum = typeof actual === "number" ? actual : Number(actual);
        const bNum = typeof value === "number" ? value : Number(value);
        if (Number.isFinite(aNum) && Number.isFinite(bNum)) {
          if (op === "gt") return aNum > bNum;
          if (op === "gte") return aNum >= bNum;
          if (op === "lt") return aNum < bNum;
          return aNum <= bNum;
        }
        const aStr = formatPropertyScalar(actual);
        const bStr = formatPropertyScalar(value);
        if (!aStr) return false;
        if (op === "gt") return aStr > bStr;
        if (op === "gte") return aStr >= bStr;
        if (op === "lt") return aStr < bStr;
        return aStr <= bStr;
      }
      case "in": {
        if (!Array.isArray(value)) return false;
        return value.some((item) => matchesEquality(actual, item));
      }
    }
  }

  if (Array.isArray(rawCond)) {
    return rawCond.some((item) => matchesEquality(actual, item));
  }
  return matchesEquality(actual, rawCond);
}

function compareSortValues(a: unknown, b: unknown, dir: SortDirection): number {
  const mult = dir === "asc" ? 1 : -1;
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
  if (!sort) return [{ field: "updatedAt", dir: "desc" }];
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
  const queryNeedle = request.query?.trim().toLowerCase() ?? "";
  const filterEntries = Object.entries(request.filter ?? {});
  const tagFilter = request.tag?.trim().toLowerCase();
  const relatedDocIdFilter = options?.relatedDocIdFilter?.trim() || undefined;
  const relationFieldKeys = relatedDocIdFilter
    ? schemaFields.filter((field) => field.type === "relation_doc").map((field) => field.key)
    : [];

  const filtered = authorizedDocs.filter((doc) => {
    if (options?.matchingSpaceIds) {
      if (!options.matchingSpaceIds.has(doc.spaceId)) return false;
    } else if (request.spaceId && doc.spaceId !== request.spaceId) {
      return false;
    }
    if (relatedDocIdFilter) {
      const hasRelationMatch = relationFieldKeys.some((key) =>
        matchesRelatedDocId(doc.properties?.[key], relatedDocIdFilter),
      );
      if (!hasRelationMatch) return false;
    }
    if (request.kind && doc.kind !== request.kind) return false;
    if (tagFilter) {
      const hasTag = doc.tags.some(
        (tag) => tag.toLowerCase() === tagFilter || tag.toLowerCase().startsWith(`${tagFilter}/`),
      );
      if (!hasTag) return false;
    }
    if (request.pinnedOnly && !doc.pinned) return false;
    if (request.unreadOnly && !doc.unreadAgentUpdate) return false;
    if (queryNeedle) {
      const hit =
        doc.title.toLowerCase().includes(queryNeedle) ||
        doc.excerpt.toLowerCase().includes(queryNeedle) ||
        doc.tags.some((t) => t.toLowerCase().includes(queryNeedle));
      if (!hit) return false;
    }
    for (const [field, cond] of filterEntries) {
      const actual = readDocumentFieldValue(doc, field);
      if (!matchesCondition(actual, cond)) return false;
    }
    return true;
  });

  const effectiveSortRules = normalizeSortRules(request.sort, request.sortRules);
  const sorted = [...filtered].sort((a, b) => {
    for (const rule of effectiveSortRules) {
      const cmp = compareSortValues(
        readDocumentFieldValue(a, rule.field),
        readDocumentFieldValue(b, rule.field),
        rule.dir,
      );
      if (cmp !== 0) return cmp;
    }
    return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
  });

  const numericAggregates: ViewQueryNumericAggregate[] = [];
  for (const field of schemaFields) {
    if (field.type !== "number") continue;
    let count = 0;
    let sum = 0;
    for (const doc of sorted) {
      const raw = doc.properties?.[field.key];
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

  const limit = Math.max(1, Math.min(200, request.limit ?? 50));
  const offset = Math.max(0, request.offset ?? 0);

  return {
    documents: sorted.slice(offset, offset + limit),
    totalCount: sorted.length,
    limit,
    offset,
    schemaFields,
    numericAggregates,
  };
}
