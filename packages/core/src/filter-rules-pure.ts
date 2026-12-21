import { FILTER_RULE_OPERATORS, type FilterRuleOperator } from "./domain-constants-pure.ts";
import { ignoreExpectedError } from "./errors.ts";
import { isPlainRecord } from "./utils/object.ts";

export interface CanonicalFilterRule {
  dimId: string;
  operator: FilterRuleOperator;
  values: string[];
}

export interface FilterRuleDraft {
  readonly dimId: string;
  readonly operator: FilterRuleOperator;
  readonly values: readonly string[];
}

export interface ScalarFilterParams {
  readonly space?: string | null | undefined;
  readonly spaceId?: string | null | undefined;
  readonly tag?: string | null | undefined;
  readonly kind?: string | null | undefined;
  readonly entityType?: string | null | undefined;
  readonly project?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly statusId?: string | null | undefined;
  readonly assigneeId?: string | null | undefined;
  readonly priority?: string | null | undefined;
}

export type LegacyScalarFilterParams = ScalarFilterParams;

const MAX_ENCODED_FILTER_PARAM_CHARS = 16_384;
const MAX_FILTER_RULES = 50;
const MAX_FILTER_DIM_ID_CHARS = 64;
const MAX_FILTER_VALUE_CHARS = 200;
const MAX_FILTER_VALUES_PER_RULE = 50;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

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
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

function parseCanonicalFilterRule(raw: unknown): CanonicalFilterRule | null {
  if (!isPlainRecord(raw)) return null;
  const { dimId, operator, values } = raw;
  if (typeof dimId !== "string" || dimId.length < 1 || dimId.length > MAX_FILTER_DIM_ID_CHARS) {
    return null;
  }
  if (typeof operator !== "string" || !FILTER_RULE_OPERATORS.is(operator)) {
    return null;
  }
  if (!Array.isArray(values) || values.length < 1 || values.length > MAX_FILTER_VALUES_PER_RULE) {
    return null;
  }
  const parsedValues: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || value.length < 1 || value.length > MAX_FILTER_VALUE_CHARS) {
      return null;
    }
    parsedValues.push(value);
  }
  return { dimId, operator, values: parsedValues };
}

/**
 * Zod-free runtime validator matching `canonicalFilterRulesArraySchema` 1:1.
 */
export function parseCanonicalFilterRulesArray(raw: unknown): CanonicalFilterRule[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_FILTER_RULES) {
    return null;
  }
  const rules: CanonicalFilterRule[] = [];
  for (const item of raw) {
    const parsed = parseCanonicalFilterRule(item);
    if (!parsed) return null;
    rules.push(parsed);
  }
  return rules;
}

/**
 * Normalizes filter rules by trimming values, deduplicating while preserving
 * insertion order, stripping empty rules, and widening `is` with >1 value to `is_any_of`.
 */
export function normalizeFilterRules(
  rules: readonly (CanonicalFilterRule | FilterRuleDraft)[],
): CanonicalFilterRule[] {
  const normalized: CanonicalFilterRule[] = [];
  for (const rule of rules) {
    const dimId = rule.dimId.trim().slice(0, MAX_FILTER_DIM_ID_CHARS);
    if (!dimId) continue;
    const seen = new Set<string>();
    const values: string[] = [];
    for (const rawValue of rule.values) {
      const value = rawValue.trim().slice(0, MAX_FILTER_VALUE_CHARS);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      values.push(value);
      if (values.length >= MAX_FILTER_VALUES_PER_RULE) break;
    }
    if (values.length === 0) continue;
    const operator: FilterRuleOperator =
      rule.operator === FILTER_RULE_OPERATORS.byKey.Is && values.length > 1 ? "is_any_of" : rule.operator;
    normalized.push({ dimId, operator, values });
  }
  return normalized;
}

/** Encodes canonical filter rules into a URL-safe compact base64url JSON string. */
export function encodeFilterRulesToParam(
  rules: readonly (CanonicalFilterRule | FilterRuleDraft)[],
): string {
  const normalized = normalizeFilterRules(rules);
  if (normalized.length === 0) {
    return "";
  }
  return encodeUtf8Base64Url(JSON.stringify(normalized));
}

/** Decodes URL parameter rules safely, returning `[]` on any malformed or invalid input. */
export function decodeFilterRulesFromParam(raw: string | null | undefined): CanonicalFilterRule[] {
  if (typeof raw !== "string") {
    return [];
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ENCODED_FILTER_PARAM_CHARS) {
    return [];
  }
  const decoded = decodeUtf8Base64Url(trimmed);
  if (decoded === null) {
    return [];
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(decoded);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return [];
  }
  const validated = parseCanonicalFilterRulesArray(parsedJson);
  if (!validated) {
    return [];
  }
  return normalizeFilterRules(validated);
}

/**
 * Seeds rules from scalar URL params (`?space=&tag=&kind=&entityType=&projectId=&statusId=&assigneeId=&priority=`)
 * without overwriting explicit rules already targeting the same `dimId`.
 */
export function mergeLegacyScalarParams(
  rules: readonly (CanonicalFilterRule | FilterRuleDraft)[],
  scalars: ScalarFilterParams,
): CanonicalFilterRule[] {
  const normalized = normalizeFilterRules(rules);
  const explicitDims = new Set(normalized.map((rule) => rule.dimId));
  const merged: CanonicalFilterRule[] = [...normalized];

  const scalarEntries: readonly [string, string | null | undefined][] = [
    ["space", scalars.space ?? scalars.spaceId],
    ["tag", scalars.tag],
    ["kind", scalars.kind],
    ["entityType", scalars.entityType],
    ["project", scalars.project ?? scalars.projectId],
    ["statusId", scalars.statusId],
    ["assigneeId", scalars.assigneeId],
    ["priority", scalars.priority],
  ];

  for (const [dimId, rawValue] of scalarEntries) {
    if (explicitDims.has(dimId) || typeof rawValue !== "string") {
      continue;
    }
    const trimmed = rawValue.trim().slice(0, MAX_FILTER_VALUE_CHARS);
    if (!trimmed) {
      continue;
    }
    explicitDims.add(dimId);
    merged.push({ dimId, operator: "is", values: [trimmed] });
  }

  return normalizeFilterRules(merged);
}
