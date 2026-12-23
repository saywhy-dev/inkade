import { parse as parseYaml } from "yaml";
import {
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  OBJECT_DEFAULT_LAYOUTS,
  SORT_DIRECTIONS,
  type DocumentKind,
  type ObjectDefaultLayout,
  type SortDirection,
} from "../domain-constants-pure.ts";
import { ignoreExpectedError } from "../errors.ts";
import { ID_PREFIXES, isBrandedId, type BrandedId, type ProjectId, type SpaceId } from "../ids-pure.ts";
import { isCustomEntityType } from "../open-objects/custom-entity-type-pure.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import type { InkadeViewSortRule, InkadeViewSpec } from "../types/property-schema.ts";
import { isPlainRecord } from "../utils/object.ts";

export type ParseInkadeViewBlockResult =
  | { readonly ok: true; readonly spec: InkadeViewSpec }
  | { readonly ok: false; readonly error: string };

type ViewFieldError = { readonly ok: false; readonly error: string };
type ViewFieldResult<T> = { readonly ok: true; readonly value: T } | ViewFieldError;

const DEFAULT_VIEW_SPEC = (): InkadeViewSpec => ({
  mode: OBJECT_DEFAULT_LAYOUTS.byKey.Table,
  limit: 24,
  offset: 0,
});

function readTrimmedString(raw: unknown, field: string, min: number, max?: number): ViewFieldResult<string> {
  if (typeof raw !== "string") return { ok: false, error: `${field}: expected string` };
  const trimmed = raw.trim();
  if (trimmed.length < min) return { ok: false, error: `${field}: must be at least ${min} characters` };
  if (max !== undefined && trimmed.length > max) {
    return { ok: false, error: `${field}: must be at most ${max} characters` };
  }
  return { ok: true, value: trimmed };
}

function readOptionalBrandedId<P extends typeof ID_PREFIXES.space | typeof ID_PREFIXES.project>(
  raw: unknown,
  field: string,
  prefix: P,
): ViewFieldResult<BrandedId<P> | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== "string") return { ok: false, error: `${field}: expected string` };
  const trimmed = raw.trim();
  if (!isBrandedId(prefix, trimmed)) {
    return { ok: false, error: `${field}: ID must match "${prefix}_<alphanumeric|_|->"` };
  }
  return { ok: true, value: trimmed };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function parseSortRule(raw: unknown, path: string): ViewFieldResult<InkadeViewSortRule> {
  if (!isPlainObject(raw)) return { ok: false, error: `${path}: expected object` };
  const fieldRes = readTrimmedString(raw.field, `${path}.field`, 1, 64);
  if (!fieldRes.ok) return fieldRes;
  let dir: SortDirection = SORT_DIRECTIONS.byKey.Desc;
  if (raw.dir !== undefined) {
    if (!SORT_DIRECTIONS.is(raw.dir)) return { ok: false, error: `${path}.dir: invalid sort direction` };
    dir = raw.dir;
  }
  return { ok: true, value: { field: fieldRes.value, dir } };
}

function parseCoercedInt(
  raw: unknown,
  field: string,
  min: number,
  max?: number,
): ViewFieldResult<number> {
  const num = Number(raw);
  if (!Number.isInteger(num)) return { ok: false, error: `${field}: expected integer` };
  if (num < min) return { ok: false, error: `${field}: must be >= ${min}` };
  if (max !== undefined && num > max) return { ok: false, error: `${field}: must be <= ${max}` };
  return { ok: true, value: num };
}

function parseOptionalStringArray(raw: unknown, field: string, maxLen: number, maxItemLen: number): ViewFieldResult<string[] | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) return { ok: false, error: `${field}: expected array` };
  if (raw.length > maxLen) return { ok: false, error: `${field}: must have at most ${maxLen} items` };
  const items: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = readTrimmedString(raw[i], `${field}.${i}`, 1, maxItemLen);
    if (!item.ok) return item;
    items.push(item.value);
  }
  return { ok: true, value: items };
}

function parseOptionalSort(raw: unknown): ViewFieldResult<InkadeViewSortRule | InkadeViewSortRule[] | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (Array.isArray(raw)) {
    if (raw.length > 5) return { ok: false, error: "sort: must have at most 5 rules" };
    const rules: InkadeViewSortRule[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const rule = parseSortRule(raw[i], `sort.${i}`);
      if (!rule.ok) return rule;
      rules.push(rule.value);
    }
    return { ok: true, value: rules };
  }
  return parseSortRule(raw, "sort");
}

function validateOptionalEnumsAndIds(
  raw: Record<string, unknown>,
  spec: {
    mode: ObjectDefaultLayout;
    entityType?: OpenEntityType;
    spaceId?: SpaceId;
    projectId?: ProjectId;
    kind?: DocumentKind;
    tag?: string;
    query?: string;
    pinnedOnly?: boolean;
    unreadOnly?: boolean;
  },
): ViewFieldError | null {
  if (raw.mode !== undefined) {
    if (!OBJECT_DEFAULT_LAYOUTS.is(raw.mode)) return { ok: false, error: "mode: invalid layout" };
    spec.mode = raw.mode;
  }
  if (raw.entityType !== undefined) {
    if (
      typeof raw.entityType !== "string" ||
      (!CORE_ENTITY_TYPES.is(raw.entityType) && !isCustomEntityType(raw.entityType))
    ) {
      return { ok: false, error: "entityType: invalid entity type" };
    }
    spec.entityType = raw.entityType;
  }
  const spaceId = readOptionalBrandedId(raw.spaceId, "spaceId", ID_PREFIXES.space);
  if (!spaceId.ok) return spaceId;
  if (spaceId.value !== undefined) spec.spaceId = spaceId.value;
  const projectId = readOptionalBrandedId(raw.projectId, "projectId", ID_PREFIXES.project);
  if (!projectId.ok) return projectId;
  if (projectId.value !== undefined) spec.projectId = projectId.value;
  if (raw.kind !== undefined) {
    if (!DOCUMENT_KINDS.is(raw.kind)) return { ok: false, error: "kind: invalid document kind" };
    spec.kind = raw.kind;
  }
  if (raw.tag !== undefined) {
    const tag = readTrimmedString(raw.tag, "tag", 1);
    if (!tag.ok) return tag;
    spec.tag = tag.value;
  }
  if (raw.query !== undefined) {
    const query = readTrimmedString(raw.query, "query", 0);
    if (!query.ok) return query;
    spec.query = query.value;
  }
  if (raw.pinnedOnly !== undefined) {
    if (typeof raw.pinnedOnly !== "boolean") return { ok: false, error: "pinnedOnly: expected boolean" };
    spec.pinnedOnly = raw.pinnedOnly;
  }
  if (raw.unreadOnly !== undefined) {
    if (typeof raw.unreadOnly !== "boolean") return { ok: false, error: "unreadOnly: expected boolean" };
    spec.unreadOnly = raw.unreadOnly;
  }
  return null;
}

/**
 * Zod-free strict validator for parsed `inkade-view` YAML objects.
 * Mirrors `inkadeViewSpecSchema` 1:1 (defaults, trimming, coercion, bounds, unknown-key stripping).
 */
export function parseInkadeViewSpecObject(raw: Record<string, unknown>): ParseInkadeViewBlockResult {
  const spec: {
    mode: ObjectDefaultLayout;
    entityType?: OpenEntityType;
    spaceId?: SpaceId;
    projectId?: ProjectId;
    kind?: DocumentKind;
    tag?: string;
    query?: string;
    pinnedOnly?: boolean;
    unreadOnly?: boolean;
    filter?: Record<string, unknown>;
    columns?: string[];
    groupBy?: string;
    sort?: InkadeViewSortRule | InkadeViewSortRule[];
    limit: number;
    offset: number;
  } = { mode: OBJECT_DEFAULT_LAYOUTS.byKey.Table, limit: 24, offset: 0 };

  const headerErr = validateOptionalEnumsAndIds(raw, spec);
  if (headerErr) return headerErr;

  if (raw.filter !== undefined) {
    if (!isPlainObject(raw.filter)) return { ok: false, error: "filter: expected object" };
    spec.filter = { ...raw.filter };
  }
  const columns = parseOptionalStringArray(raw.columns, "columns", 40, 64);
  if (!columns.ok) return columns;
  if (columns.value !== undefined) spec.columns = columns.value;
  if (raw.groupBy !== undefined) {
    const groupBy = readTrimmedString(raw.groupBy, "groupBy", 1, 64);
    if (!groupBy.ok) return groupBy;
    spec.groupBy = groupBy.value;
  }
  const sort = parseOptionalSort(raw.sort);
  if (!sort.ok) return sort;
  if (sort.value !== undefined) spec.sort = sort.value;
  if (raw.limit !== undefined) {
    const limit = parseCoercedInt(raw.limit, "limit", 1, 200);
    if (!limit.ok) return limit;
    spec.limit = limit.value;
  }
  if (raw.offset !== undefined) {
    const offset = parseCoercedInt(raw.offset, "offset", 0);
    if (!offset.ok) return offset;
    spec.offset = offset.value;
  }
  return { ok: true, spec };
}

/**
 * Parses YAML inside a ```inkade-view``` fenced block into a validated `InkadeViewSpec`
 * without pulling the Zod runtime.
 */
export function parseInkadeViewBlock(yamlSource: string): ParseInkadeViewBlockResult {
  const trimmed = typeof yamlSource === "string" ? yamlSource.trim() : "";
  if (!trimmed) {
    return { ok: true, spec: DEFAULT_VIEW_SPEC() };
  }
  try {
    const raw: unknown = parseYaml(trimmed);
    if (raw === null || raw === undefined) {
      return { ok: true, spec: DEFAULT_VIEW_SPEC() };
    }
    if (!isPlainObject(raw)) {
      return { ok: false, error: "inkade-view YAML block must evaluate to a key/value object" };
    }
    return parseInkadeViewSpecObject(raw);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid YAML in inkade-view block",
    };
  }
}
