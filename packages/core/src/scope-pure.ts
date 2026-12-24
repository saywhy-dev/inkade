import { CORE_ENTITY_TYPES } from "./domain-constants-pure.ts";
import { defineLiteralSubset } from "./domain-literals.ts";
import { CUSTOM_ENTITY_TYPE_RE } from "./open-objects/custom-entity-type-pure.ts";
import type { EntityTypePattern } from "./types/common.ts";

/**
 * Zod-free entity pattern matching, intersection, and trust-tier scope helpers shared across
 * `@inkade/core`, `@inkade/core/pure`, and `@inkade/sync-engine`.
 */
const CORE_ENTITY_TYPE_SET: ReadonlySet<string> = new Set<string>(CORE_ENTITY_TYPES.values);

/**
 * Pure equivalent of `entityTypePatternSchema.safeParse(value).success`.
 */
export function isEntityTypePattern(value: unknown): value is EntityTypePattern {
  if (typeof value !== "string") return false;
  return (
    value === "*" ||
    value === "custom:*" ||
    CORE_ENTITY_TYPE_SET.has(value) ||
    CUSTOM_ENTITY_TYPE_RE.test(value)
  );
}

function isValidConcreteEntityType(value: string): boolean {
  return CORE_ENTITY_TYPE_SET.has(value) || CUSTOM_ENTITY_TYPE_RE.test(value);
}

/**
 * Evaluates whether a concrete entity type (`"document"`, `"task"`, `"custom:invoice"`, etc.)
 * satisfies a single `EntityTypePattern` (`"*"`, `"custom:*"`, exact core type, or `"custom:<slug>"`).
 * Fails closed on unrecognized or malformed entity type / pattern strings.
 */
export function matchesEntityTypePattern(
  entityType: string,
  pattern: EntityTypePattern,
): boolean {
  if (!isValidConcreteEntityType(entityType)) {
    return false;
  }
  if (!isEntityTypePattern(pattern)) {
    return false;
  }
  if (pattern === "*") {
    return true;
  }
  if (pattern === "custom:*") {
    return CUSTOM_ENTITY_TYPE_RE.test(entityType);
  }
  return entityType === pattern;
}

function intersectPatternPair(
  a: EntityTypePattern,
  b: EntityTypePattern,
): EntityTypePattern | null {
  if (a === "*") return b;
  if (b === "*") return a;
  if (a === b) return a;
  if (a === "custom:*" && CUSTOM_ENTITY_TYPE_RE.test(b)) return b;
  if (b === "custom:*" && CUSTOM_ENTITY_TYPE_RE.test(a)) return a;
  return null;
}

export function canonicalizeEntityTypePatterns(
  patterns: readonly EntityTypePattern[],
): EntityTypePattern[] {
  const valid = new Set<EntityTypePattern>();
  for (const pattern of patterns) {
    if (isEntityTypePattern(pattern)) {
      valid.add(pattern);
    }
  }
  if (valid.has("*")) {
    return ["*"];
  }
  const hasCustomWildcard = valid.has("custom:*");
  const normalized: EntityTypePattern[] = [];
  for (const pattern of valid) {
    if (hasCustomWildcard && pattern !== "custom:*" && pattern.startsWith("custom:")) {
      continue;
    }
    normalized.push(pattern);
  }
  return normalized.sort();
}

/**
 * Computes the canonical intersection of two `EntityTypePattern` lists, supporting wildcards
 * (`"*" ∩ X = X`, `"custom:*" ∩ "custom:invoice" = ["custom:invoice"]`, `"custom:*" ∩ "task" = []`).
 * An empty result array represents strict deny-all.
 */
export function intersectEntityTypePatterns(
  a: readonly EntityTypePattern[],
  b: readonly EntityTypePattern[],
): EntityTypePattern[] {
  if (a.length === 0 || b.length === 0) {
    return [];
  }
  const combined: EntityTypePattern[] = [];
  for (const pa of a) {
    if (!isEntityTypePattern(pa)) continue;
    for (const pb of b) {
      if (!isEntityTypePattern(pb)) continue;
      const match = intersectPatternPair(pa, pb);
      if (match !== null) {
        combined.push(match);
      }
    }
  }
  return canonicalizeEntityTypePatterns(combined);
}

/** Entity classes whose content carries a trust tier and must be trust-filtered. */
export const TRUST_TIER_ENTITY_TYPES: ReadonlySet<string> = /*#__PURE__*/ defineLiteralSubset(
  CORE_ENTITY_TYPES,
  ["document", "outline_node", "task", "entity_comment"],
).set;

export function isTrustTierScopedEntityType(entityType: string): boolean {
  return (
    entityType === "custom:*" ||
    TRUST_TIER_ENTITY_TYPES.has(entityType) ||
    CUSTOM_ENTITY_TYPE_RE.test(entityType)
  );
}
