import GithubSlugger from "github-slugger";
import {
  CORE_ENTITY_TYPES,
  HIGHLIGHT_COLORS,
  TASK_RECURRENCE_RULES,
} from "../domain-constants-pure.ts";
import { parseAdeKind } from "../hosts-pure.ts";
import {
  DEFAULT_ID_MAX_LENGTH,
  ID_PREFIXES,
  SAFE_UNPREFIXED_ID_PATTERN,
  isBrandedId,
  isValidDailyDate,
  type IdPrefix,
} from "../ids-pure.ts";
import { stripTagPrefix } from "../normalizers-pure.ts";
import { isCustomEntityType } from "../open-objects/custom-entity-type-pure.ts";
import { isValidOrderKey } from "../ordering.ts";
import { isTaskScheduleSpanValid } from "../task-schedule-span.ts";
import { isPlainRecord } from "../utils/object.ts";
import { isSafeExternalUrl } from "../utils/url.ts";
import { encodeUtf8 } from "./utf8.ts";

/**
 * Mirrors `OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH` / `OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH`
 * from `types/outline.ts` without importing Zod (parity locked by unit test).
 */
export const OUTLINE_NODE_MAX_MARKDOWN_LENGTH = 200_000;

export const MAX_REFERENCED_ATTACHMENT_IDS = 500;
const MAX_BOUNDED_ENTITY_ID_LENGTH = 160;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
// Mirrors Zod v4 `z.string().uuid()` (RFC 4122/9562 version 1-8, variant 8/9/a/b, plus nil/max).
const ZOD_UUID_RE =
  /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
const ISO_DATETIME_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:Z|[+-]([01]\d|2[0-3]):([0-5]\d))$/;
export const PROJECT_KEY_PREFIX_RE = /^[A-Z][A-Z0-9]{1,7}$/;
export const PROJECT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TASK_RRULE_RE =
  /^(?:RRULE:)?FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;[A-Z0-9_]+=[A-Z0-9_,+-]+)*$/i;
export const PROPERTY_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
export const AGENDA_WALL_CLOCK_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

const OBJECT_DATA_MAX_DEPTH = 8;
const OBJECT_DATA_MAX_UTF8_BYTES = 256 * 1024;
const FORBIDDEN_OBJECT_DATA_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const FORBIDDEN_SPACE_ICON_KEY_SET: ReadonlySet<string> = new Set([
  "constructor",
  "__proto__",
  "prototype",
  "tostring",
  "valueof",
  "hasownproperty",
]);

export interface SyncRuleIssue {
  readonly code: "custom" | "too_big";
  readonly origin?: "string" | "array" | undefined;
  readonly path: readonly (string | number)[];
  readonly message: string;
}

export type FieldRule = (
  value: unknown,
  path: readonly (string | number)[],
  issues: SyncRuleIssue[],
) => void;

export interface ObjectRuleSpec {
  readonly strict: boolean;
  readonly fields: Readonly<Record<string, FieldRule>>;
  readonly required?: readonly string[];
  readonly refine?: (
    obj: Record<string, unknown>,
    path: readonly (string | number)[],
    issues: SyncRuleIssue[],
  ) => void;
}

export function pushRuleIssue(
  issues: SyncRuleIssue[],
  path: readonly (string | number)[],
  message: string,
  extra?: { readonly code?: "custom" | "too_big"; readonly origin?: "string" | "array" },
): void {
  issues.push({
    code: extra?.code === "too_big" ? "too_big" : "custom",
    ...(extra?.origin !== undefined ? { origin: extra.origin } : {}),
    path,
    message,
  });
}

export function isOpenEntityTypePure(value: unknown): boolean {
  return typeof value === "string" && (CORE_ENTITY_TYPES.is(value) || isCustomEntityType(value));
}

export function isTrimmedStringInRange(value: unknown, min: number, max: number): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length >= min && trimmed.length <= max;
}

export function isBoundedEntityId(value: unknown): value is string {
  return isTrimmedStringInRange(value, 1, MAX_BOUNDED_ENTITY_ID_LENGTH);
}

export function isTrimmedBrandedId(prefix: IdPrefix, value: unknown): boolean {
  return typeof value === "string" && isBrandedId(prefix, value.trim());
}

export function isSha256Hex(value: unknown): boolean {
  return typeof value === "string" && SHA256_HEX_RE.test(value.trim());
}

export function isZodUuid(value: unknown): boolean {
  return typeof value === "string" && ZOD_UUID_RE.test(value);
}

export function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isNormalizedTag(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const stripped = stripTagPrefix(value);
  return stripped.length >= 1 && stripped.length <= 120;
}

function isValidOrderKeyValue(value: unknown): boolean {
  return typeof value === "string" && value.length >= 2 && value.length <= 256 && isValidOrderKey(value);
}

function isJsonObjectRecord(value: unknown): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === null || proto === Object.prototype;
}

function isIsoDatetimeOffset(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const match = ISO_DATETIME_OFFSET_RE.exec(value);
  if (!match) return false;
  return isValidDailyDate(`${match[1]}-${match[2]}-${match[3]}`);
}

function isZodSafeSourceUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  // Require a literal http(s):// prefix before delegating to isSafeExternalUrl so entity-encoded
  // schemes (e.g. "https&colon;//...") fail just like Zod's z.string().url().
  if (!/^https?:\/\//i.test(value.trim())) return false;
  return isSafeExternalUrl(value);
}

function isDocumentSlug(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 160) return false;
  const slug = new GithubSlugger().slug(trimmed);
  return slug.length >= 1 && slug.length <= 160;
}

function isSafeSpaceIcon(value: unknown): boolean {
  if (!isTrimmedStringInRange(value, 1, 64)) return false;
  return !FORBIDDEN_SPACE_ICON_KEY_SET.has(value.trim().toLowerCase());
}

function sanitizeObjectDataForCheck(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
): unknown {
  if (depth > OBJECT_DATA_MAX_DEPTH) return undefined;
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) return undefined;
    ancestors.add(value);
    const arr: unknown[] = [];
    for (const item of value) {
      const next = sanitizeObjectDataForCheck(item, depth + 1, ancestors);
      if (next === undefined) {
        ancestors.delete(value);
        return undefined;
      }
      arr.push(next);
    }
    ancestors.delete(value);
    return arr;
  }
  if (!isPlainRecord(value) || ancestors.has(value)) return undefined;
  ancestors.add(value);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_OBJECT_DATA_KEYS.has(key)) continue;
    const next = sanitizeObjectDataForCheck(item, depth + 1, ancestors);
    if (next === undefined) {
      ancestors.delete(value);
      return undefined;
    }
    out[key] = next;
  }
  ancestors.delete(value);
  return out;
}

function isValidObjectDataJson(value: unknown): boolean {
  if (!isJsonObjectRecord(value)) return false;
  const sanitized = sanitizeObjectDataForCheck(value, 1, new Set<object>());
  if (!isPlainRecord(sanitized)) return false;
  return encodeUtf8(JSON.stringify(sanitized)).byteLength <= OBJECT_DATA_MAX_UTF8_BYTES;
}

// --- Declarative zero-Zod field combinators ---

export const opt = (rule: FieldRule): FieldRule => (value, path, issues) => {
  if (value !== undefined) rule(value, path, issues);
};

export const nullable = (rule: FieldRule): FieldRule => (value, path, issues) => {
  if (value !== null) rule(value, path, issues);
};

export const optNull = (rule: FieldRule): FieldRule => (value, path, issues) => {
  if (value !== undefined && value !== null) rule(value, path, issues);
};

export const pred = (check: (value: unknown) => boolean, message: string): FieldRule =>
  (value, path, issues) => {
    if (!check(value)) pushRuleIssue(issues, path, message);
  };

export function strRule(opts: {
  readonly trim?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly regex?: RegExp;
  readonly caseTransform?: "upper" | "lower";
  readonly reportTooBig?: boolean;
  readonly label?: string;
} = {}): FieldRule {
  const label = opts.label ?? "value";
  return (value, path, issues) => {
    if (typeof value !== "string") {
      pushRuleIssue(issues, path, `${label} must be a string`);
      return;
    }
    let normalized = opts.trim ? value.trim() : value;
    if (opts.caseTransform === "upper") normalized = normalized.toUpperCase();
    else if (opts.caseTransform === "lower") normalized = normalized.toLowerCase();
    if (opts.min !== undefined && normalized.length < opts.min) {
      pushRuleIssue(issues, path, `${label} must be at least ${opts.min} characters`);
      return;
    }
    if (opts.max !== undefined && normalized.length > opts.max) {
      pushRuleIssue(
        issues,
        path,
        `Too big: expected string to have <=${opts.max} characters`,
        opts.reportTooBig ? { code: "too_big", origin: "string" } : undefined,
      );
      return;
    }
    if (opts.regex && !opts.regex.test(normalized)) {
      pushRuleIssue(issues, path, `${label} has invalid format`);
    }
  };
}

export const boolRule: FieldRule = pred((v) => typeof v === "boolean", "Expected a boolean");

export function intRule(min?: number, max?: number): FieldRule {
  return (value, path, issues) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      pushRuleIssue(issues, path, "Expected a safe integer");
      return;
    }
    if (min !== undefined && value < min) pushRuleIssue(issues, path, `Expected integer >= ${min}`);
    else if (max !== undefined && value > max) pushRuleIssue(issues, path, `Expected integer <= ${max}`);
  };
}

export function numRule(min?: number, max?: number): FieldRule {
  return (value, path, issues) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      pushRuleIssue(issues, path, "Expected a finite number");
      return;
    }
    if (min !== undefined && value < min) pushRuleIssue(issues, path, `Expected number >= ${min}`);
    else if (max !== undefined && value > max) pushRuleIssue(issues, path, `Expected number <= ${max}`);
  };
}

export function enumSetRule(allowed: ReadonlySet<string>, label: string): FieldRule {
  return pred((v) => typeof v === "string" && allowed.has(v), `Invalid ${label}`);
}

export function literalSetRule(
  literalSet: { readonly is: (v: unknown) => boolean },
  label: string,
): FieldRule {
  return pred((v) => literalSet.is(v), `Invalid ${label}`);
}

export function brandedIdRule(prefix: IdPrefix): FieldRule {
  return pred((v) => isTrimmedBrandedId(prefix, v), `Invalid ${prefix}_ ID`);
}

export function unprefixedIdRule(maxLength: number = DEFAULT_ID_MAX_LENGTH): FieldRule {
  return (value, path, issues) => {
    if (!isTrimmedStringInRange(value, 1, maxLength)) {
      pushRuleIssue(issues, path, "Invalid ID length");
      return;
    }
    if (!SAFE_UNPREFIXED_ID_PATTERN.test(value.trim())) {
      pushRuleIssue(issues, path, "ID contains disallowed control or path separator characters");
    }
  };
}

export function arrayRule(
  itemRule: FieldRule,
  opts: {
    readonly min?: number;
    readonly max?: number;
    readonly reportTooBig?: boolean;
    readonly refine?: (
      arr: readonly unknown[],
      path: readonly (string | number)[],
      issues: SyncRuleIssue[],
    ) => void;
  } = {},
): FieldRule {
  return (value, path, issues) => {
    if (!Array.isArray(value)) {
      pushRuleIssue(issues, path, "Expected an array");
      return;
    }
    if (opts.min !== undefined && value.length < opts.min) {
      pushRuleIssue(issues, path, `Expected array with at least ${opts.min} items`);
      return;
    }
    if (opts.max !== undefined && value.length > opts.max) {
      pushRuleIssue(
        issues,
        path,
        `Expected array with at most ${opts.max} items`,
        opts.reportTooBig ? { code: "too_big", origin: "array" } : undefined,
      );
      return;
    }
    for (let i = 0; i < value.length; i += 1) {
      itemRule(value[i], [...path, i], issues);
    }
    opts.refine?.(value, path, issues);
  };
}

export function recordRule(keyRule?: FieldRule, valueRule?: FieldRule): FieldRule {
  return (value, path, issues) => {
    if (!isJsonObjectRecord(value)) {
      pushRuleIssue(issues, path, "Expected a plain JSON record");
      return;
    }
    if (!keyRule && !valueRule) return;
    for (const [key, item] of Object.entries(value)) {
      keyRule?.(key, [...path, key], issues);
      valueRule?.(item, [...path, key], issues);
    }
  };
}

export function validateObjectSpec(
  spec: ObjectRuleSpec,
  value: unknown,
  path: readonly (string | number)[],
  issues: SyncRuleIssue[],
): void {
  if (!isPlainRecord(value)) {
    pushRuleIssue(issues, path, "Expected an object");
    return;
  }
  if (spec.strict) {
    for (const key of Object.keys(value)) {
      if (!Object.prototype.hasOwnProperty.call(spec.fields, key)) {
        pushRuleIssue(issues, [...path, key], `Unrecognized key "${key}" in strict sync payload`);
      }
    }
  }
  const required = spec.required ? new Set(spec.required) : undefined;
  for (const [key, rule] of Object.entries(spec.fields)) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      if (required?.has(key)) {
        pushRuleIssue(issues, [...path, key], `Missing required field "${key}"`);
      }
      continue;
    }
    rule(value[key], [...path, key], issues);
  }
  spec.refine?.(value, path, issues);
}

export const objectRule = (spec: ObjectRuleSpec): FieldRule =>
  (value, path, issues) => validateObjectSpec(spec, value, path, issues);

export const unionRule = (branches: readonly FieldRule[], message: string): FieldRule =>
  (value, path, issues) => {
    let firstIssues: SyncRuleIssue[] | null = null;
    for (const branch of branches) {
      const branchIssues: SyncRuleIssue[] = [];
      branch(value, path, branchIssues);
      if (branchIssues.length === 0) return;
      firstIssues ??= branchIssues;
    }
    if (firstIssues && firstIssues.length > 0) {
      for (const issue of firstIssues) issues.push(issue);
    } else {
      pushRuleIssue(issues, path, message);
    }
  };

// --- Shared domain field rules ---

export const dailyDateRule = pred(
  (v) => typeof v === "string" && isValidDailyDate(v),
  "dailyDate must be a valid YYYY-MM-DD calendar date",
);
export const isoDatetimeRule = pred(isIsoDatetimeOffset, "Expected ISO datetime with timezone offset");
export const openEntityTypeRule = pred(isOpenEntityTypePure, "Invalid open entity type");
export const orderKeyRule = pred(isValidOrderKeyValue, "Invalid fractional-indexing orderKey");
export const sha256Rule = pred(isSha256Hex, "Expected 64-character hex SHA-256");
export const boundedIdRule = pred(isBoundedEntityId, "Invalid bounded entity ID");
export const normalizedTagRule = pred(isNormalizedTag, "Invalid normalized tag");
export const docSlugRule = pred(isDocumentSlug, "Document slug must contain at least one URL-safe character");
export const spaceIconRule = pred(isSafeSpaceIcon, "Invalid space icon");
export const safeSourceUrlRule = pred(isZodSafeSourceUrl, "sourceUrl must use http:// or https://");
export const jsonRecordRule = recordRule();
export const objectDataRule = pred(isValidObjectDataJson, "Object data must be valid bounded JSON");
export const batchOutlineNodeRefRule = strRule({ trim: true, min: 1, label: "outline node ref" });
export const outlineContentRule = strRule({
  max: OUTLINE_NODE_MAX_MARKDOWN_LENGTH,
  reportTooBig: true,
  label: "contentMarkdown",
});
export const outlineNoteRule = strRule({
  max: OUTLINE_NODE_MAX_MARKDOWN_LENGTH,
  reportTooBig: true,
  label: "noteMarkdown",
});
export const taskRecurrenceRule = pred(
  (v) => typeof v === "string" && (TASK_RECURRENCE_RULES.is(v) || TASK_RRULE_RE.test(v.trim())),
  "Invalid RFC 5545 recurrence rule string",
);
export const adeKindRule = pred((v) => parseAdeKind(v) !== null, "Invalid adeKind");
export const attachmentIdArrayRule = arrayRule(brandedIdRule(ID_PREFIXES.attachment), {
  max: MAX_REFERENCED_ATTACHMENT_IDS,
  reportTooBig: true,
});
export const highlightColorRule = literalSetRule(HIGHLIGHT_COLORS, "color");

export const entityRefRule = objectRule({
  strict: false,
  required: ["entityType", "entityId"],
  fields: { entityType: openEntityTypeRule, entityId: boundedIdRule },
});

export const pdfRectRule = objectRule({
  strict: false,
  required: ["x", "y", "width", "height"],
  fields: { x: numRule(0, 1), y: numRule(0, 1), width: numRule(0, 1), height: numRule(0, 1) },
});

export const taskScheduleSpanRefine = (
  obj: Record<string, unknown>,
  path: readonly (string | number)[],
  issues: SyncRuleIssue[],
): void => {
  const scheduledDate = obj.scheduledDate;
  const scheduledEndDate = obj.scheduledEndDate;
  if (typeof scheduledDate === "string" && typeof scheduledEndDate === "string") {
    if (!isTaskScheduleSpanValid({ scheduledDate, scheduledEndDate })) {
      pushRuleIssue(issues, [...path, "scheduledEndDate"], "scheduledEndDate must be on or after scheduledDate");
    }
  }
};
