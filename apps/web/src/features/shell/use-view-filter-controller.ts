import {
  FILTER_RULE_OPERATORS,
  type CanonicalFilterRule,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  type FilterRuleDraft,
  type FilterRuleOperator,
  type LegacyScalarFilterParams,
  mergeLegacyScalarParams,
  normalizeFilterRules,
  safeDecodeUriComponent,
} from "@inkade/core";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

export interface LegacyDimensionFilterRule {
  readonly dimensionId: string;
  readonly operator: FilterRuleOperator;
  readonly values: readonly string[];
}

export type FilterRuleInput = CanonicalFilterRule | FilterRuleDraft | LegacyDimensionFilterRule;

export interface ToggleRuleValueOptions {
  readonly multiple?: boolean | undefined;
  readonly allowExclude?: boolean | undefined;
  readonly preferredOperator?: "include" | "is_not" | undefined;
}

export interface LegacyScalarUrlPatch {
  readonly space: string | undefined;
  readonly spaceId: string | undefined;
  readonly tag: string | undefined;
  readonly kind: string | undefined;
  readonly priority: string | undefined;
}

export interface ViewFilterControllerCommit {
  readonly rules: readonly CanonicalFilterRule[];
  readonly encodedFilterParam: string;
  readonly legacyScalarPatch: LegacyScalarUrlPatch;
}

export interface UseViewFilterControllerOptions {
  readonly isUrlControlled: boolean;
  readonly filterParam?: string | null | undefined;
  readonly legacyScalars?: LegacyScalarFilterParams | undefined;
  readonly extraSeedRules?: readonly FilterRuleInput[] | undefined;
  readonly seedKey?: string | undefined;
  readonly normalize?: ((rules: readonly CanonicalFilterRule[]) => CanonicalFilterRule[]) | undefined;
  readonly encodeParam?: ((rules: readonly CanonicalFilterRule[]) => string) | undefined;
  readonly onSyncUrl?: ((commit: ViewFilterControllerCommit) => void) | undefined;
}

export interface ViewFilterController {
  readonly rules: readonly CanonicalFilterRule[];
  readonly activeRules: readonly LegacyDimensionFilterRule[];
  readonly activeFilterCount: number;
  readonly addRule: (rule: FilterRuleInput) => void;
  readonly removeRule: (dimId: string) => void;
  readonly setRuleOperator: (dimId: string, operator: FilterRuleOperator, allowMultiple?: boolean) => void;
  readonly toggleRuleValue: (dimId: string, value: string, options?: ToggleRuleValueOptions) => void;
  readonly replaceRules: (next: readonly FilterRuleInput[], options?: { readonly syncUrl?: boolean }) => void;
  readonly clearRules: (options?: { readonly syncUrl?: boolean }) => void;
  readonly encodedFilterParam: string;
  readonly legacyScalarPatch: LegacyScalarUrlPatch;
}

const VALID_OPERATORS = new Set<string>(FILTER_RULE_OPERATORS.values);

function getRuleDimId(rule: FilterRuleInput): string {
  return "dimId" in rule ? rule.dimId : rule.dimensionId;
}

export function toCanonicalFilterRule(rule: FilterRuleInput): CanonicalFilterRule {
  return { dimId: getRuleDimId(rule), operator: rule.operator, values: [...rule.values] };
}

export function toCanonicalFilterRules(rules: readonly FilterRuleInput[]): CanonicalFilterRule[] {
  return normalizeFilterRules(rules.map(toCanonicalFilterRule));
}

export function toActiveFilterRules(rules: readonly CanonicalFilterRule[]): LegacyDimensionFilterRule[] {
  return rules.map((rule) => ({ dimensionId: rule.dimId, operator: rule.operator, values: [...rule.values] }));
}

export function resolveSingleInclusionValue(rules: readonly FilterRuleInput[], dimId: string): string | undefined {
  const rule = rules.find((entry) => getRuleDimId(entry) === dimId);
  return rule && rule.operator === FILTER_RULE_OPERATORS.byKey.Is && rule.values.length === 1 ? rule.values[0] : undefined;
}

export function countNonScalarRules(
  rules: readonly FilterRuleInput[],
  isScalarRule: (dimId: string, value: string) => boolean,
): number {
  let count = 0;
  for (const rule of rules) {
    if (rule.values.length === 0) continue;
    const single = rule.operator === FILTER_RULE_OPERATORS.byKey.Is && rule.values.length === 1 ? rule.values[0] : undefined;
    if (!single || !isScalarRule(getRuleDimId(rule), single)) count += 1;
  }
  return count;
}

function resolveCanonicalRuleOperator(
  valuesCount: number,
  current: FilterRuleOperator = FILTER_RULE_OPERATORS.byKey.Is,
  allowMultiple = true,
): FilterRuleOperator {
  if (current === FILTER_RULE_OPERATORS.byKey.IsNot) return FILTER_RULE_OPERATORS.byKey.IsNot;
  if (!allowMultiple) return FILTER_RULE_OPERATORS.byKey.Is;
  return valuesCount > 1 ? "is_any_of" : "is";
}

export function toggleCanonicalRuleOperator(rules: readonly CanonicalFilterRule[], dimId: string): CanonicalFilterRule[] {
  return rules.map((rule) =>
    rule.dimId === dimId
      ? {
          ...rule,
          operator: rule.operator === FILTER_RULE_OPERATORS.byKey.IsNot ? resolveCanonicalRuleOperator(rule.values.length, "is") : "is_not",
        }
      : rule,
  );
}

export function setCanonicalRuleOperator(
  rules: readonly CanonicalFilterRule[],
  dimId: string,
  operator: FilterRuleOperator,
  allowMultiple = true,
): CanonicalFilterRule[] {
  return rules.map((rule) =>
    rule.dimId === dimId
      ? { ...rule, operator: resolveCanonicalRuleOperator(rule.values.length, operator, allowMultiple) }
      : rule,
  );
}

function upsertCanonicalFilterRule(
  rules: readonly CanonicalFilterRule[],
  nextRule: FilterRuleInput,
  allowMultiple = true,
): CanonicalFilterRule[] {
  const canonical = toCanonicalFilterRule(nextRule);
  const entry = normalizeFilterRules([canonical])[0];
  if (!entry) return rules.filter((rule) => rule.dimId !== canonical.dimId);
  const resolved: CanonicalFilterRule = {
    ...entry,
    operator: resolveCanonicalRuleOperator(entry.values.length, entry.operator, allowMultiple),
  };
  return rules.some((rule) => rule.dimId === resolved.dimId)
    ? rules.map((rule) => (rule.dimId === resolved.dimId ? resolved : rule))
    : [...rules, resolved];
}

export function replaceSingleCanonicalRule(
  rules: readonly CanonicalFilterRule[],
  dimId: string,
  value: string | null | undefined,
): CanonicalFilterRule[] {
  if (!value || !value.trim()) return rules.filter((rule) => rule.dimId !== dimId);
  return upsertCanonicalFilterRule(rules, { dimId, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [value] });
}

function nextRuleValues(existing: readonly string[], value: string, allowMulti: boolean): string[] {
  if (!allowMulti) return existing[0] === value ? [] : [value];
  return existing.includes(value) ? existing.filter((v) => v !== value) : [...existing, value];
}

export function toggleCanonicalRuleValue(
  rules: readonly CanonicalFilterRule[],
  dimId: string,
  value: string,
  options: ToggleRuleValueOptions = {},
): CanonicalFilterRule[] {
  const allowMulti = options.multiple !== false;
  const existing = rules.find((rule) => rule.dimId === dimId);
  if (!existing) {
    const op: FilterRuleOperator =
      options.preferredOperator === "is_not" && options.allowExclude !== false ? "is_not" : "is";
    return normalizeFilterRules([...rules, { dimId, operator: op, values: [value] }]);
  }
  const nextValues = nextRuleValues(existing.values, value, allowMulti);
  if (nextValues.length === 0) return rules.filter((rule) => rule.dimId !== dimId);
  const nextOp = resolveCanonicalRuleOperator(nextValues.length, existing.operator, allowMulti);
  return normalizeFilterRules(
    rules.map((rule) => (rule.dimId === dimId ? { ...rule, operator: nextOp, values: nextValues } : rule)),
  );
}

function parseLegacyJsonRules(trimmed: string): CanonicalFilterRule[] {
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    const drafts: FilterRuleDraft[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const dimId = typeof rec.dimId === "string" ? rec.dimId : typeof rec.dimensionId === "string" ? rec.dimensionId : "";
      const op = rec.operator;
      const values = Array.isArray(rec.values) ? rec.values.filter((v): v is string => typeof v === "string") : [];
      if (dimId && typeof op === "string" && VALID_OPERATORS.has(op) && values.length > 0) {
        drafts.push({ dimId, operator: op as FilterRuleOperator, values });
      }
    }
    return normalizeFilterRules(drafts);
  } catch (error) {
    /* intentional-fallback: malformed JSON filter param safely yields empty rules */
    return error instanceof Error ? [] : [];
  }
}

function parseLegacySemicolonRules(trimmed: string): CanonicalFilterRule[] {
  const drafts: FilterRuleDraft[] = [];
  for (const chunk of trimmed.split(";")) {
    const [dimId, op, valuesRaw] = chunk.split(":");
    if (!dimId || !op || !valuesRaw || !VALID_OPERATORS.has(op)) continue;
    const values = valuesRaw
      .split(",")
      .map((rawVal) => (safeDecodeUriComponent(rawVal) ?? rawVal).trim())
      .filter((val) => val.length > 0);
    if (values.length > 0) drafts.push({ dimId, operator: op as FilterRuleOperator, values });
  }
  return normalizeFilterRules(drafts);
}

/** Encodes rules using `@inkade/core`'s canonical base64url JSON codec, returning `undefined` when empty. */
export function encodeViewFilterParam(rules: readonly FilterRuleInput[]): string | undefined {
  return encodeFilterRulesToParam(rules.map(toCanonicalFilterRule)) || undefined;
}

/** Decodes `@inkade/core` base64url payloads first, falling back to legacy JSON/semicolon formats. */
export function decodeViewFilterParam(raw: string | null | undefined): CanonicalFilterRule[] {
  const canonical = decodeFilterRulesFromParam(raw);
  if (canonical.length > 0) return canonical;
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) return parseLegacyJsonRules(trimmed);
  return trimmed.includes(":") ? parseLegacySemicolonRules(trimmed) : [];
}

/** Computes synced legacy scalars, explicitly clearing multi-select/exclusion dimensions to `undefined`. */
export function buildLegacyScalarPatch(rules: readonly CanonicalFilterRule[]): LegacyScalarUrlPatch {
  const space = resolveSingleInclusionValue(rules, "space");
  return {
    space,
    spaceId: space,
    tag: resolveSingleInclusionValue(rules, "tag"),
    kind: resolveSingleInclusionValue(rules, "kind"),
    priority: resolveSingleInclusionValue(rules, "priority"),
  };
}

function normalizeWithCustom(
  rules: readonly FilterRuleInput[],
  customNormalize?: (rules: readonly CanonicalFilterRule[]) => CanonicalFilterRule[],
): CanonicalFilterRule[] {
  const canonical = toCanonicalFilterRules(rules);
  return customNormalize ? normalizeFilterRules(customNormalize(canonical)) : canonical;
}

function buildSnapshotKey(params: {
  readonly isUrlControlled: boolean;
  readonly seedKey: string;
  readonly filterParam: string | null | undefined;
  readonly legacyScalars: LegacyScalarFilterParams | undefined;
  readonly extraSeedRules: readonly FilterRuleInput[] | undefined;
}): string {
  if (!params.isUrlControlled) return params.seedKey;
  const s = params.legacyScalars;
  const scalarPart = `${s?.space ?? ""}|${s?.spaceId ?? ""}|${s?.tag ?? ""}|${s?.kind ?? ""}|${s?.priority ?? ""}`;
  const extraPart = params.extraSeedRules ? encodeFilterRulesToParam(params.extraSeedRules.map(toCanonicalFilterRule)) : "";
  return `${params.seedKey}|${params.filterParam ?? ""}|${scalarPart}|${extraPart}`;
}

/**
 * Single-source view filter controller backed by `@inkade/core` `CanonicalFilterRule` AST + codec.
 */
export function useViewFilterController(options: UseViewFilterControllerOptions): ViewFilterController {
  const {
    isUrlControlled,
    filterParam,
    legacyScalars,
    extraSeedRules,
    seedKey = "",
    normalize,
    encodeParam = encodeFilterRulesToParam,
    onSyncUrl,
  } = options;

  const externalRules = useMemo<CanonicalFilterRule[]>(() => {
    const merged = mergeLegacyScalarParams(decodeViewFilterParam(filterParam), legacyScalars ?? {});
    const existingDims = new Set(merged.map((rule) => rule.dimId));
    const combined = [...merged];
    for (const extra of extraSeedRules ?? []) {
      const canonical = toCanonicalFilterRule(extra);
      if (!existingDims.has(canonical.dimId)) {
        existingDims.add(canonical.dimId);
        combined.push(canonical);
      }
    }
    return normalizeWithCustom(combined, normalize);
  }, [extraSeedRules, filterParam, legacyScalars, normalize]);

  const snapshotKey = buildSnapshotKey({ isUrlControlled, seedKey, filterParam, legacyScalars, extraSeedRules });
  const [localOverride, setLocalOverride] = useState<{
    readonly key: string;
    readonly rules: CanonicalFilterRule[];
  } | null>(null);

  const rules: readonly CanonicalFilterRule[] =
    localOverride && localOverride.key === snapshotKey ? localOverride.rules : externalRules;
  const activeRules = useMemo(() => toActiveFilterRules(rules), [rules]);

  const latestStateRef = useRef<{ readonly key: string; readonly rules: readonly CanonicalFilterRule[] }>({
    key: snapshotKey,
    rules,
  });
  useLayoutEffect(() => {
    latestStateRef.current = { key: snapshotKey, rules };
  }, [rules, snapshotKey]);

  const encodedFilterParam = useMemo(() => encodeParam([...rules]), [encodeParam, rules]);
  const legacyScalarPatch = useMemo(() => buildLegacyScalarPatch(rules), [rules]);

  const currentRules = useCallback(
    (): readonly CanonicalFilterRule[] =>
      latestStateRef.current.key === snapshotKey ? latestStateRef.current.rules : rules,
    [rules, snapshotKey],
  );

  const commitRules = useCallback(
    (next: readonly FilterRuleInput[], syncUrl = true): void => {
      const normalized = normalizeWithCustom(next, normalize);
      latestStateRef.current = { key: snapshotKey, rules: normalized };
      setLocalOverride({ key: snapshotKey, rules: normalized });
      if (syncUrl && onSyncUrl) {
        onSyncUrl({
          rules: normalized,
          encodedFilterParam: encodeParam(normalized),
          legacyScalarPatch: buildLegacyScalarPatch(normalized),
        });
      }
    },
    [encodeParam, normalize, onSyncUrl, snapshotKey],
  );

  const actions = useMemo(
    () => ({
      replaceRules: (next: readonly FilterRuleInput[], opts?: { readonly syncUrl?: boolean }) =>
        commitRules(next, opts?.syncUrl ?? true),
      clearRules: (opts?: { readonly syncUrl?: boolean }) => commitRules([], opts?.syncUrl ?? true),
      addRule: (rule: FilterRuleInput) => commitRules(upsertCanonicalFilterRule(currentRules(), rule)),
      removeRule: (dimId: string) => commitRules(currentRules().filter((r) => r.dimId !== dimId)),
      setRuleOperator: (dimId: string, operator: FilterRuleOperator, allowMultiple = true) =>
        commitRules(setCanonicalRuleOperator(currentRules(), dimId, operator, allowMultiple)),
      toggleRuleValue: (dimId: string, value: string, toggleOpts?: ToggleRuleValueOptions) =>
        commitRules(toggleCanonicalRuleValue(currentRules(), dimId, value, toggleOpts)),
    }),
    [commitRules, currentRules],
  );

  return {
    rules,
    activeRules,
    activeFilterCount: rules.length,
    ...actions,
    encodedFilterParam,
    legacyScalarPatch,
  };
}
