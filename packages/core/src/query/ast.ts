import { defineLiteralSet, defineLiteralSubset } from "../domain-literals.ts";
import { z } from "zod";
import { InkadeError } from "../errors.ts";
import { normalizeTagKey } from "../normalizers-pure.ts";
import { isValidPropertyDateString } from "../property-validation.ts";
import {
  documentVisibilitySchema,
  entityTypePatternSchema,
  sortDirectionSchema,
  type DocumentVisibility,
  type EntityTypePattern,
  type SortDirection,
} from "../types/common.ts";
import {
  PROPERTY_FIELD_TYPES,
  PROPERTY_KEY_REGEX,
  propertyFieldTypeSchema,
  type PropertyFieldType,
} from "../types/property-schema.ts";
import { contentTrustTierSchema, type ContentTrustTier } from "../types/trust.ts";
import {
  MAX_IN_OPERATOR_PARAMS,
  QUERY_FILTER_OPERATORS,
  type QueryFilterOperator,
} from "./operator-matrix.ts";

import { OBJECT_QUERY_MAX_FILTERS, OBJECT_QUERY_MAX_LIMIT } from "../domain-constants-pure.ts";

export { OBJECT_QUERY_MAX_FILTERS, OBJECT_QUERY_MAX_LIMIT };
export const OBJECT_QUERY_DEFAULT_LIMIT = 50;
export const OBJECT_QUERY_MAX_OR_BRANCHES = 16;
export const OBJECT_QUERY_MAX_AND_LEAVES = 16;
export const PROPERTY_FILTER_PREFIX = "property:";
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_CURSOR_LENGTH = 2048;

export const OBJECT_QUERY_SCALAR_FIELDS = [
  "id",
  "type_id",
  "space_id",
  "parent_id",
  "title",
  "summary",
  "trust_tier",
  "visibility",
  "trashed_at",
  "created_at",
  "updated_at",
  "kind",
  "doc_status",
  "pinned",
  "unread_agent_update",
  "daily_date",
  "status_id",
  "project_id",
  "milestone_id",
  "parent_task_id",
  "assignee_id",
  "delegated_binding_id",
  "priority",
  "scheduled_date",
  "scheduled_end_date",
  "due_date",
  "order_key",
  "completed_at",
  "canceled_at",
  "source_kind",
  "task_key",
  "description_text",
] as const;

export type ObjectQueryScalarField = (typeof OBJECT_QUERY_SCALAR_FIELDS)[number];
const SCALAR_FIELD_SET: ReadonlySet<string> = new Set(OBJECT_QUERY_SCALAR_FIELDS);

export const OBJECT_QUERY_SORT_FIELDS = [
  "updated_at",
  "created_at",
  "title",
  "id",
  "order_key",
  "due_date",
  "scheduled_date",
  "pinned",
  "task_key",
] as const;

export type ObjectQuerySortField = (typeof OBJECT_QUERY_SORT_FIELDS)[number];
const SORT_FIELD_SET: ReadonlySet<string> = new Set(OBJECT_QUERY_SORT_FIELDS);

export type PropertyFilterField = `property:${string}`;
export type ObjectQueryFilterField = ObjectQueryScalarField | PropertyFilterField;

export type QueryScalarPrimitive = string | number | boolean;
export type QueryCursorValue = string | number | boolean | null;

const OBJECT_QUERY_TAG_MODES = /*#__PURE__*/ defineLiteralSet(["any", "all"]);
export type ObjectQueryTagMode = (typeof OBJECT_QUERY_TAG_MODES.values)[number];
export const objectQueryTagModeSchema = z.enum(OBJECT_QUERY_TAG_MODES.values);

export function isScalarFilterField(field: string): field is ObjectQueryScalarField {
  return SCALAR_FIELD_SET.has(field);
}

export function isAllowedSortField(field: string): field is ObjectQuerySortField {
  return SORT_FIELD_SET.has(field);
}

export function parsePropertyFilterField(field: string): string | null {
  if (!field.startsWith(PROPERTY_FILTER_PREFIX)) return null;
  const key = field.slice(PROPERTY_FILTER_PREFIX.length);
  if (!PROPERTY_KEY_REGEX.test(key)) return null;
  return key;
}

export const objectQueryFilterFieldSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value): value is ObjectQueryFilterField =>
      isScalarFilterField(value) || parsePropertyFilterField(value) !== null,
    {
      message:
        "Filter field must be an allowlisted scalar column or a valid 'property:<key>' identifier",
    },
  );

export const objectQuerySortFieldSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((value): value is ObjectQuerySortField => isAllowedSortField(value), {
    message: "Sort field must be in the allowlisted sortable field set",
  });

const scalarPrimitiveSchema = z.union([
  z.string().max(2000),
  z.number().finite(),
  z.boolean(),
]);

const scalarNullablePrimitiveSchema = z.union([scalarPrimitiveSchema, z.null()]);

export const queryFilterOperatorSchema = z.enum(QUERY_FILTER_OPERATORS.values);

const EQ_NEQ_FILTER_OPERATORS = /*#__PURE__*/ defineLiteralSubset(QUERY_FILTER_OPERATORS, [
  "eq",
  "neq",
]);
const RANGE_FILTER_OPERATORS = /*#__PURE__*/ defineLiteralSubset(QUERY_FILTER_OPERATORS, [
  "gt",
  "gte",
  "lt",
  "lte",
]);

const eqNeqFilterSchema = z
  .object({
    field: objectQueryFilterFieldSchema,
    op: z.enum(EQ_NEQ_FILTER_OPERATORS.values),
    value: scalarNullablePrimitiveSchema,
    propertyType: propertyFieldTypeSchema.optional(),
  })
  .strict();

const rangeFilterSchema = z
  .object({
    field: objectQueryFilterFieldSchema,
    op: z.enum(RANGE_FILTER_OPERATORS.values),
    value: z.union([z.string().max(500), z.number().finite()]),
    propertyType: propertyFieldTypeSchema.optional(),
  })
  .strict();

const inFilterSchema = z
  .object({
    field: objectQueryFilterFieldSchema,
    op: z.literal("in"),
    value: z
      .array(scalarPrimitiveSchema)
      .max(MAX_IN_OPERATOR_PARAMS, `Operator "in" exceeds max ${MAX_IN_OPERATOR_PARAMS} bound parameters`),
    propertyType: propertyFieldTypeSchema.optional(),
  })
  .strict();

const containsFilterSchema = z
  .object({
    field: objectQueryFilterFieldSchema,
    op: z.literal("contains"),
    value: z.string().min(1).max(300),
    propertyType: propertyFieldTypeSchema.optional(),
  })
  .strict();

export const objectQueryFilterLeafSchema = z.discriminatedUnion("op", [
  eqNeqFilterSchema,
  rangeFilterSchema,
  inFilterSchema,
  containsFilterSchema,
]);

export type ObjectQueryFilterLeaf = {
  readonly field: ObjectQueryFilterField;
  readonly op: QueryFilterOperator;
  readonly value: QueryScalarPrimitive | null | readonly QueryScalarPrimitive[];
  readonly propertyType?: PropertyFieldType | undefined;
};

const leafAndGroupSchema = z
  .object({
    and: z.array(objectQueryFilterLeafSchema).min(1).max(OBJECT_QUERY_MAX_AND_LEAVES),
  })
  .strict();

const leafOrGroupSchema = z
  .object({
    or: z.array(objectQueryFilterLeafSchema).min(1).max(OBJECT_QUERY_MAX_OR_BRANCHES),
  })
  .strict();

export interface ObjectQueryFilterAndGroup {
  readonly and: readonly ObjectQueryFilterBranch[];
}

export interface ObjectQueryFilterOrGroup {
  readonly or: readonly ObjectQueryFilterBranch[];
}

export type ObjectQueryFilterBranch =
  | ObjectQueryFilterLeaf
  | { readonly and: readonly (ObjectQueryFilterLeaf | { readonly or: readonly ObjectQueryFilterLeaf[] })[] }
  | { readonly or: readonly (ObjectQueryFilterLeaf | { readonly and: readonly ObjectQueryFilterLeaf[] })[] };

const andWithLeafOrSchema = z
  .object({
    and: z
      .array(z.union([objectQueryFilterLeafSchema, leafOrGroupSchema]))
      .min(1)
      .max(OBJECT_QUERY_MAX_AND_LEAVES),
  })
  .strict();

const orGroupSchema = z
  .object({
    or: z
      .array(z.union([objectQueryFilterLeafSchema, leafAndGroupSchema]))
      .min(1)
      .max(OBJECT_QUERY_MAX_OR_BRANCHES),
  })
  .strict();

const outerOrGroupSchema = z
  .object({
    or: z
      .array(z.union([objectQueryFilterLeafSchema, andWithLeafOrSchema]))
      .min(1)
      .max(OBJECT_QUERY_MAX_OR_BRANCHES),
  })
  .strict();

export const objectQueryFilterClauseSchema = z.union([
  objectQueryFilterLeafSchema,
  andWithLeafOrSchema,
  orGroupSchema,
  outerOrGroupSchema,
]);

export type ObjectQueryFilterClause =
  | ObjectQueryFilterLeaf
  | ObjectQueryFilterAndGroup
  | ObjectQueryFilterOrGroup;

export const objectQuerySortClauseSchema = z
  .object({
    field: objectQuerySortFieldSchema,
    dir: sortDirectionSchema,
  })
  .strict();

export interface ObjectQuerySortClause {
  readonly field: ObjectQuerySortField;
  readonly dir: SortDirection;
}

const tagFilterArraySchema = z.array(z.string().trim().min(1).max(120)).max(100);

export const objectQueryAstSchema = z
  .object({
    entityTypes: z.array(entityTypePatternSchema).min(1).max(32),
    spaceIds: z.array(z.string().trim().min(1).max(120)).max(500).optional(),
    parentId: z.string().trim().min(1).max(120).nullable().optional(),
    tags: tagFilterArraySchema.optional(),
    tagPrefixes: tagFilterArraySchema.optional(),
    excludeTags: tagFilterArraySchema.optional(),
    tagMode: objectQueryTagModeSchema.optional(),
    trustTiers: z.array(contentTrustTierSchema).max(10).optional(),
    includeTrashed: z.boolean().optional(),
    trashedOnly: z.boolean().optional(),
    includeSystem: z.boolean().optional(),
    q: z.string().max(300).optional(),
    filters: z.array(objectQueryFilterClauseSchema).max(OBJECT_QUERY_MAX_FILTERS).optional(),
    sort: z.array(objectQuerySortClauseSchema).max(4).optional(),
    limit: z.number().int().min(1).max(OBJECT_QUERY_MAX_LIMIT).default(OBJECT_QUERY_DEFAULT_LIMIT),
    cursor: z.string().trim().min(1).max(MAX_CURSOR_LENGTH).optional(),
  })
  .strict();

export type ObjectQueryASTInput = z.input<typeof objectQueryAstSchema>;

export interface ObjectQueryAST {
  readonly entityTypes: readonly EntityTypePattern[];
  readonly spaceIds?: readonly string[] | undefined;
  readonly parentId?: string | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly tagPrefixes?: readonly string[] | undefined;
  readonly excludeTags?: readonly string[] | undefined;
  readonly tagMode?: ObjectQueryTagMode | undefined;
  readonly trustTiers?: readonly ContentTrustTier[] | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly trashedOnly?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly q?: string | undefined;
  readonly filters?: readonly ObjectQueryFilterClause[] | undefined;
  readonly sort?: readonly ObjectQuerySortClause[] | undefined;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

export const objectQueryScopeFilterSchema = z
  .object({
    workspaceId: z.string().trim().min(1).max(120).optional(),
    spaceIds: z.array(z.string().trim().min(1).max(120)).max(500).optional(),
    allowedEntityTypes: z.array(entityTypePatternSchema).max(64).optional(),
    tagAllowlist: tagFilterArraySchema.optional(),
    allowedTrustTiers: z.array(contentTrustTierSchema).max(10).optional(),
    allowedVisibilities: z.array(documentVisibilitySchema).max(4).optional(),
    entitySubtypes: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
  })
  .strict();

export interface ObjectQueryScopeFilter {
  readonly workspaceId?: string | undefined;
  readonly spaceIds?: readonly string[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly allowedVisibilities?: readonly DocumentVisibility[] | undefined;
  readonly entitySubtypes?: readonly string[] | undefined;
}

export interface ObjectQueryCursorPayload {
  readonly v: 1;
  readonly sort: readonly ObjectQuerySortClause[];
  readonly values: readonly QueryCursorValue[];
  readonly id: string;
}

function encodeUtf8Base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeUtf8Base64Url(encoded: string): string | null {
  if (!BASE64URL_PATTERN.test(encoded)) {
    return null;
  }
  const paddedLength = encoded.length + ((4 - (encoded.length % 4)) % 4);
  const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/").padEnd(paddedLength, "=");
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // intentional-fallback: reject malformed base64/utf8 URL cursor payloads cleanly
    return null;
  }
}

const cursorPayloadSchema = z
  .object({
    v: z.literal(1),
    sort: z.array(objectQuerySortClauseSchema).min(1).max(4),
    values: z.array(z.union([z.string().max(1000), z.number().finite(), z.boolean(), z.null()])).min(1).max(4),
    id: z.string().min(1).max(160),
  })
  .strict();

export function encodeObjectQueryCursor(payload: ObjectQueryCursorPayload): string {
  const parsed = cursorPayloadSchema.parse(payload);
  return encodeUtf8Base64Url(JSON.stringify(parsed));
}

export function decodeObjectQueryCursor(raw: string): ObjectQueryCursorPayload {
  const decoded = decodeUtf8Base64Url(raw.trim());
  if (decoded === null) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid keyset query cursor encoding");
  }
  let jsonValue: unknown;
  try {
    jsonValue = JSON.parse(decoded);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Invalid keyset query cursor JSON");
  }
  const parsed = cursorPayloadSchema.safeParse(jsonValue);
  if (!parsed.success || parsed.data.values.length !== parsed.data.sort.length) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid keyset query cursor payload");
  }
  return parsed.data;
}

function containsOffsetKey(value: unknown, depth = 0): boolean {
  if (depth > 8 || typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsOffsetKey(item, depth + 1));
  }
  for (const [k, v] of Object.entries(value)) {
    if (k === "offset") return true;
    if (containsOffsetKey(v, depth + 1)) return true;
  }
  return false;
}

export function normalizeQueryTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = normalizeTagKey(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function normalizeQueryTagPrefixes(prefixes: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of prefixes) {
    const clean = normalizeTagKey(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function isQueryScalarPrimitive(item: unknown): item is QueryScalarPrimitive {
  return typeof item === "string" || typeof item === "number" || typeof item === "boolean";
}

export function isQueryScalarArray(v: unknown): v is readonly QueryScalarPrimitive[] {
  return Array.isArray(v) && v.every(isQueryScalarPrimitive);
}

export function inferPropertyValueColumnKind(
  leaf: ObjectQueryFilterLeaf,
): "text" | "number" | "date" | "bool" | "any_date_or_text" {
  const hint = leaf.propertyType;
  if (hint === PROPERTY_FIELD_TYPES.byKey.Number) return "number";
  if (hint === PROPERTY_FIELD_TYPES.byKey.Checkbox) return "bool";
  if (hint === PROPERTY_FIELD_TYPES.byKey.Date) return "date";
  if (hint === PROPERTY_FIELD_TYPES.byKey.Text || hint === PROPERTY_FIELD_TYPES.byKey.Select || hint === PROPERTY_FIELD_TYPES.byKey.MultiSelect || hint === PROPERTY_FIELD_TYPES.byKey.Url || hint === PROPERTY_FIELD_TYPES.byKey.RelationDoc) {
    return "text";
  }
  const sample = isQueryScalarArray(leaf.value) ? leaf.value[0] : leaf.value;
  if (typeof sample === "number") return "number";
  if (typeof sample === "boolean") return "bool";
  if (typeof sample === "string" && leaf.op !== QUERY_FILTER_OPERATORS.byKey.Contains && isValidPropertyDateString(sample)) {
    return "any_date_or_text";
  }
  return "text";
}

function validateLeafCompatibility(leaf: ObjectQueryFilterLeaf): void {
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Eq || leaf.op === QUERY_FILTER_OPERATORS.byKey.Neq) {
    return;
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.In) {
    if (!isQueryScalarArray(leaf.value)) {
      throw new InkadeError("VALIDATION_ERROR", `Operator "in" requires an array value for "${leaf.field}"`);
    }
    if (leaf.value.length > MAX_IN_OPERATOR_PARAMS) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Operator "in" exceeds max ${MAX_IN_OPERATOR_PARAMS} bound parameters`,
      );
    }
    return;
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Contains) {
    if (typeof leaf.value !== "string" || leaf.value.length === 0) {
      throw new InkadeError("VALIDATION_ERROR", `Operator "contains" requires a non-empty string`);
    }
    return;
  }
  if (typeof leaf.value !== "string" && typeof leaf.value !== "number") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Range operator "${leaf.op}" on "${leaf.field}" requires a string or finite number`,
    );
  }
}

function formatZodFirstMessage(issues: readonly z.core.$ZodIssue[]): string {
  const first = issues[0];
  if (!first) return "";
  if (first.code === "invalid_union" && first.errors.length > 0) {
    const inner = first.errors[0]?.[0];
    if (inner) return inner.message;
  }
  return first.message;
}

function validateFilterBranch(branch: ObjectQueryFilterClause): void {
  if ("or" in branch) {
    for (const item of branch.or) validateFilterBranch(item);
    return;
  }
  if ("and" in branch) {
    for (const item of branch.and) validateFilterBranch(item);
    return;
  }
  validateLeafCompatibility(branch);
}

export function parseObjectQueryAst(rawAst: unknown): ObjectQueryAST {
  if (containsOffsetKey(rawAst)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "OFFSET pagination is forbidden in ObjectQueryAST; use keyset cursor pagination",
    );
  }
  const parsed = objectQueryAstSchema.safeParse(rawAst);
  if (!parsed.success) {
    const msg = formatZodFirstMessage(parsed.error.issues);
    const detail = msg ? `: ${msg}` : "";
    throw new InkadeError("VALIDATION_ERROR", `Invalid ObjectQueryAST${detail}`, {
      issues: parsed.error.issues,
    });
  }
  const ast = parsed.data;
  for (const clause of ast.filters ?? []) {
    validateFilterBranch(clause);
  }
  return ast;
}

export function parseObjectQueryScopeFilter(rawScope: unknown): ObjectQueryScopeFilter {
  if (rawScope === undefined || rawScope === null || typeof rawScope !== "object" || Array.isArray(rawScope)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Mandatory scopeFilter is missing or malformed for ObjectQueryAST compilation",
    );
  }
  const parsed = objectQueryScopeFilterSchema.safeParse(rawScope);
  if (!parsed.success) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid ObjectQueryScopeFilter", {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}
