/**
 * Pure AST parsing and ratchet-validation helpers extracted from `scripts/check-ratchet-lock.ts`
 * so the entry file stays focused on surface declarations, frozen budgets, and CLI orchestration.
 */
import { spawnSync } from "node:child_process";
import * as ts from "typescript";
import {
  indexCoverageBuckets,
  normalizeCoveragePrefixKey,
  normalizeMutationFileKey,
  validateNoRetiredCoreTargetCollisions,
  validateRetiredCoverageRequiredFiles,
  type ActiveCoverageReplacement,
  type RetiredCoreClaim,
} from "./ratchet-retirement.ts";

const COVERAGE_METRICS = ["minLinePct", "minTrueSourceLinePct", "minInstrumentedFilePct"] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function unwrap(node: ts.Expression): ts.Expression {
  let curr = node;
  while (
    ts.isAsExpression(curr) ||
    ts.isSatisfiesExpression(curr) ||
    ts.isParenthesizedExpression(curr)
  ) {
    curr = curr.expression;
  }
  return curr;
}

function evalAst(
  node: ts.Expression,
  consts: ReadonlyMap<string, ts.Expression>,
  seen = new Set<string>(),
): unknown {
  const e = unwrap(node);
  if (ts.isIdentifier(e)) {
    const target = consts.get(e.text);
    return target && !seen.has(e.text)
      ? evalAst(target, consts, new Set([...seen, e.text]))
      : undefined;
  }
  if (ts.isNumericLiteral(e)) return Number(e.text);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) {
    return e.kind === ts.SyntaxKind.TrueKeyword;
  }
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken) {
    const inner = evalAst(e.operand, consts, seen);
    return isFiniteNum(inner) ? -inner : undefined;
  }
  if (ts.isArrayLiteralExpression(e)) {
    const items: unknown[] = [];
    for (const el of e.elements) {
      if (ts.isSpreadElement(el)) {
        const spread: unknown = evalAst(el.expression, consts, seen);
        if (!Array.isArray(spread)) return undefined;
        for (const entry of spread) items.push(entry);
      } else {
        const item = evalAst(el, consts, seen);
        if (item === undefined) return undefined;
        items.push(item);
      }
    }
    return items;
  }
  if (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "Set") {
    const args = e.arguments ?? [];
    if (args.length === 0) return [];
    if (args.length === 1 && args[0]) {
      const items = evalAst(args[0], consts, seen);
      return Array.isArray(items) ? items : undefined;
    }
    return undefined;
  }
  if (!ts.isObjectLiteralExpression(e)) return undefined;
  const out: Record<string, unknown> = {};
  for (const prop of e.properties) {
    if (!ts.isPropertyAssignment(prop)) return undefined;
    const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
    if (!key || key === "__proto__" || Object.hasOwn(out, key)) return undefined;
    out[key] = evalAst(prop.initializer, consts, seen);
  }
  return out;
}

export function readConst(source: string, name: string): unknown {
  const sf = ts.createSourceFile("ratchet-lock.ts", source, ts.ScriptTarget.Latest, true);
  const consts = new Map<string, ts.Expression>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) {
        consts.set(decl.name.text, decl.initializer);
      }
    }
  }
  const expr = consts.get(name);
  return expr ? evalAst(expr, consts) : undefined;
}

export function readRegexLiteral(source: string, name: string): string | undefined {
  const sf = ts.createSourceFile("ratchet-lock.ts", source, ts.ScriptTarget.Latest, true);
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer) {
        const expr = unwrap(decl.initializer);
        if (ts.isRegularExpressionLiteral(expr)) return expr.text;
        return undefined;
      }
    }
  }
  return undefined;
}

export function readStringSet(source: string, name: string): readonly string[] | undefined {
  const value = readConst(source, name);
  if (!Array.isArray(value)) return undefined;
  return value.every((item): item is string => typeof item === "string") ? value : undefined;
}

export function readNumericBudgetMap(
  source: string,
  constName: string,
): Record<string, number> | undefined {
  const raw = readConst(source, constName);
  if (!isRecord(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isFiniteNum(value) || value < 0 || !Number.isInteger(value)) return undefined;
    out[key] = value;
  }
  return out;
}

function isLegacyUnmappedRetiredMutationTarget(file: unknown): boolean {
  if (typeof file !== "string") return false;
  const normalized = String(normalizeMutationFileKey(file));
  return (
    normalized === "packages/sdk/src/offline-queue.ts" ||
    normalized.startsWith("packages/sync-engine/src/idb/")
  );
}

function validateCoverageMetrics(
  entry: Record<string, unknown>,
  label: string,
  violations: string[],
): void {
  for (const metric of COVERAGE_METRICS) {
    if (!isFiniteNum(entry[metric])) {
      violations.push(
        `[${label}] coverage "${String(entry.prefix)}" has missing or non-finite ${metric}.`,
      );
    }
  }
}

export function lockCoverage(
  coverageFile: readonly [string, string],
  baseSrc: string | undefined,
  curSrc: string | undefined,
  base: unknown,
  cur: unknown,
  label: string,
  violations: string[],
  fileExists?: (relPath: string) => boolean,
): boolean {
  if (curSrc === undefined) return false;
  if (!Array.isArray(cur)) {
    violations.push(
      `[${label}] ${coverageFile[0]}: ${coverageFile[1]} could not be statically parsed as an array.`,
    );
    return false;
  }
  if (baseSrc !== undefined && !Array.isArray(base)) {
    violations.push(
      `[${label}] base ${coverageFile[0]}: ${coverageFile[1]} could not be parsed as an array.`,
    );
    return false;
  }
  const current = indexCoverageBuckets(cur, label, coverageFile[0], coverageFile[1], violations);
  const baseMap = Array.isArray(base)
    ? new Map(base.filter(isRecord).map((b) => [normalizeCoveragePrefixKey(b.prefix), b]))
    : null;
  for (const next of current.values()) {
    validateCoverageMetrics(next, label, violations);
    if (next.retired !== true) continue;
    const replacements = next.replacedBy;
    if (!Array.isArray(replacements) || replacements.length === 0) {
      violations.push(
        `[${label}] retired coverage "${String(next.prefix)}" must declare non-empty replacedBy.`,
      );
      continue;
    }
    const activeReplacements: ActiveCoverageReplacement[] = [];
    for (const replacementPrefix of replacements) {
      if (typeof replacementPrefix !== "string" || replacementPrefix.trim().length === 0) {
        violations.push(
          `[${label}] retired coverage "${String(next.prefix)}" has invalid replacedBy entry.`,
        );
        continue;
      }
      const normalizedReplacement = normalizeCoveragePrefixKey(replacementPrefix);
      const replacement = current.get(normalizedReplacement);
      if (!replacement) {
        violations.push(
          `[${label}] retired coverage "${String(next.prefix)}" replacedBy "${replacementPrefix}" is not configured.`,
        );
        continue;
      }
      if (replacement.retired === true) {
        violations.push(
          `[${label}] retired coverage "${String(next.prefix)}" replacedBy "${replacementPrefix}" is retired.`,
        );
        continue;
      }
      activeReplacements.push({ prefix: String(normalizedReplacement), entry: replacement });
      for (const metric of COVERAGE_METRICS) {
        if (
          isFiniteNum(next[metric]) &&
          (!isFiniteNum(replacement[metric]) || replacement[metric] < next[metric])
        ) {
          violations.push(
            `[${label}] retired coverage "${String(next.prefix)}" replacedBy "${replacementPrefix}".${metric} is weaker (${String(replacement[metric])}% < ${String(next[metric])}%).`,
          );
        }
      }
      const retiredRequired = next.requireInstrumentedFiles;
      if (Array.isArray(retiredRequired) && retiredRequired.length > 0) {
        const replacementRequired = replacement.requireInstrumentedFiles;
        if (!Array.isArray(replacementRequired) || replacementRequired.length === 0) {
          violations.push(
            `[${label}] retired coverage "${String(next.prefix)}" replacedBy "${replacementPrefix}" must declare non-empty requireInstrumentedFiles.`,
          );
        }
      }
    }
    const nextPrefixKey = normalizeCoveragePrefixKey(next.prefix);
    validateRetiredCoverageRequiredFiles({
      prefix: nextPrefixKey,
      baseEntry: baseMap?.get(nextPrefixKey),
      nextEntry: next,
      activeReplacements,
      fileExists,
      label,
      violations,
    });
  }
  if (!Array.isArray(base)) return true;
  for (const b of base.filter(isRecord)) {
    validateCoverageMetrics(b, label, violations);
    const next = current.get(normalizeCoveragePrefixKey(b.prefix));
    if (!next) {
      violations.push(`[${label}] coverage bucket "${String(b.prefix)}" was removed.`);
      continue;
    }
    for (const metric of COVERAGE_METRICS) {
      if (isFiniteNum(b[metric]) && (!isFiniteNum(next[metric]) || next[metric] < b[metric])) {
        violations.push(`[${label}] coverage "${String(b.prefix)}".${metric} lowered.`);
      }
    }
    if (Array.isArray(b.requireInstrumentedFiles)) {
      const required = new Set(
        Array.isArray(next.requireInstrumentedFiles) ? next.requireInstrumentedFiles : [],
      );
      for (const file of b.requireInstrumentedFiles) {
        if (!required.has(file)) {
          violations.push(`[${label}] coverage requireInstrumentedFiles removed "${String(file)}".`);
        }
      }
    }
  }
  return true;
}

function validateRetiredMutationTarget(
  next: Record<string, unknown>,
  current: ReadonlyMap<unknown, Record<string, unknown>>,
  baseEntry: Record<string, unknown> | undefined,
  label: string,
  violations: string[],
): RetiredCoreClaim | null {
  const grandfatheredLegacy =
    baseEntry !== undefined &&
    baseEntry.replacedBy === undefined &&
    next.replacedBy === undefined &&
    (baseEntry.retired === true || isLegacyUnmappedRetiredMutationTarget(next.file));
  if (grandfatheredLegacy) return null;
  const replacements = next.replacedBy;
  if (!Array.isArray(replacements) || replacements.length === 0) {
    violations.push(
      `[${label}] retired mutation target "${String(next.file)}" must declare non-empty replacedBy.`,
    );
    return null;
  }
  const wasCore = next.tier === "core" || (baseEntry !== undefined && baseEntry.tier === "core");
  const coreReplacementFiles = new Set<string>();
  let requiredFloor = isFiniteNum(next.minKillRatePct) ? next.minKillRatePct : null;
  if (
    baseEntry !== undefined &&
    baseEntry.retired !== true &&
    isFiniteNum(baseEntry.minKillRatePct) &&
    (requiredFloor === null || baseEntry.minKillRatePct > requiredFloor)
  ) {
    requiredFloor = baseEntry.minKillRatePct;
  }
  for (const replacementFile of replacements) {
    if (typeof replacementFile !== "string" || replacementFile.trim().length === 0) {
      violations.push(
        `[${label}] retired mutation target "${String(next.file)}" has invalid replacedBy entry.`,
      );
      continue;
    }
    const normalizedReplacement = normalizeMutationFileKey(replacementFile);
    const replacement = current.get(normalizedReplacement);
    if (!replacement) {
      violations.push(
        `[${label}] retired mutation target "${String(next.file)}" replacedBy "${replacementFile}" is not configured.`,
      );
      continue;
    }
    if (replacement.retired === true) {
      violations.push(
        `[${label}] retired mutation target "${String(next.file)}" replacedBy "${replacementFile}" is retired.`,
      );
      continue;
    }
    if (replacement.tier === "core" && typeof normalizedReplacement === "string") {
      coreReplacementFiles.add(normalizedReplacement);
    }
    if (
      requiredFloor !== null &&
      (!isFiniteNum(replacement.minKillRatePct) || replacement.minKillRatePct < requiredFloor)
    ) {
      violations.push(
        `[${label}] retired mutation target "${String(next.file)}" replacedBy "${replacementFile}".minKillRatePct is weaker (${String(replacement.minKillRatePct)}% < ${String(requiredFloor)}%).`,
      );
    }
  }
  if (wasCore && coreReplacementFiles.size === 0) {
    violations.push(
      `[${label}] retired core mutation target "${String(next.file)}" must declare at least one active replacedBy target with tier="core".`,
    );
    return null;
  }
  return wasCore
    ? {
        retiredFile: String(normalizeMutationFileKey(next.file)),
        coreReplacementFiles: [...coreReplacementFiles],
      }
    : null;
}

export const RETIRED_HEALTH_MONOTONIC_CAPS: ReadonlySet<string> = new Set([
  "MAX_STRICT_NESTED_TERNARIES",
]);

export function lockHealthMonotonicCaps(
  healthFilePath: string,
  capNames: readonly string[],
  baseSrc: string | undefined,
  curSrc: string,
  label: string,
  violations: string[],
  retiredCaps: ReadonlySet<string> = RETIRED_HEALTH_MONOTONIC_CAPS,
): void {
  for (const capName of capNames) {
    if (retiredCaps.has(capName)) continue;
    const curVal = readConst(curSrc, capName);
    const baseVal = baseSrc === undefined ? undefined : readConst(baseSrc, capName);
    if (baseVal !== undefined) {
      if (!isFiniteNum(baseVal)) {
        violations.push(
          `[${label}] base ${healthFilePath}: ${capName} could not be parsed as a finite number.`,
        );
      } else if (!isFiniteNum(curVal) || curVal > baseVal) {
        violations.push(
          `[${label}] ${capName} increased or removed (${baseVal} -> ${String(curVal)}).`,
        );
      }
    } else if (curVal !== undefined && !isFiniteNum(curVal)) {
      violations.push(`[${label}] ${capName} must be a finite number.`);
    }
  }

  const baseFreeze =
    baseSrc === undefined
      ? undefined
      : readStringSet(baseSrc, "LEGACY_HIGH_COMPLEXITY_FREEZE_LIST");
  const curFreeze = readStringSet(curSrc, "LEGACY_HIGH_COMPLEXITY_FREEZE_LIST");
  const baseDeclExists =
    baseSrc !== undefined && baseSrc.includes("LEGACY_HIGH_COMPLEXITY_FREEZE_LIST");
  if (baseDeclExists && baseFreeze !== undefined) {
    if (curFreeze === undefined) {
      violations.push(
        `[${label}] LEGACY_HIGH_COMPLEXITY_FREEZE_LIST was removed or made unparseable.`,
      );
    } else {
      const baseSet = new Set(baseFreeze);
      for (const entry of curFreeze) {
        if (!baseSet.has(entry)) {
          violations.push(
            `[${label}] LEGACY_HIGH_COMPLEXITY_FREEZE_LIST added new entry "${entry}".`,
          );
        }
      }
    }
  } else if (
    curSrc.includes("export const LEGACY_HIGH_COMPLEXITY_FREEZE_LIST") &&
    curFreeze === undefined
  ) {
    violations.push(
      `[${label}] LEGACY_HIGH_COMPLEXITY_FREEZE_LIST could not be statically parsed as a string Set.`,
    );
  }
}

export function lockMutationRunnerCaps(
  mutationRunnerFile: string,
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): boolean {
  if (baseSrc !== undefined && curSrc === undefined) {
    violations.push(`[${label}] ${mutationRunnerFile} was deleted.`);
    return false;
  }
  if (curSrc === undefined) return false;

  const baseCoreMin =
    baseSrc === undefined ? undefined : readConst(baseSrc, "NEW_CORE_MIN_KILL_RATE_PCT");
  const curCoreMin = readConst(curSrc, "NEW_CORE_MIN_KILL_RATE_PCT");
  if (baseCoreMin !== undefined) {
    if (!isFiniteNum(baseCoreMin)) {
      violations.push(
        `[${label}] base ${mutationRunnerFile}: NEW_CORE_MIN_KILL_RATE_PCT could not be parsed as a finite number.`,
      );
    } else if (!isFiniteNum(curCoreMin) || curCoreMin < baseCoreMin) {
      violations.push(
        `[${label}] NEW_CORE_MIN_KILL_RATE_PCT lowered or removed (${baseCoreMin} -> ${String(curCoreMin)}).`,
      );
    }
  } else if (curCoreMin !== undefined && !isFiniteNum(curCoreMin)) {
    violations.push(`[${label}] NEW_CORE_MIN_KILL_RATE_PCT must be a finite number.`);
  }

  const baseFloors =
    baseSrc === undefined ? undefined : readConst(baseSrc, "LEGACY_LOWER_CORE_FLOORS");
  const curFloors = readConst(curSrc, "LEGACY_LOWER_CORE_FLOORS");
  if (baseFloors !== undefined) {
    if (!isRecord(baseFloors)) {
      violations.push(
        `[${label}] base ${mutationRunnerFile}: LEGACY_LOWER_CORE_FLOORS could not be parsed as an object.`,
      );
    } else if (!isRecord(curFloors)) {
      violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS was removed or made unparseable.`);
    } else {
      for (const [file, floor] of Object.entries(curFloors)) {
        if (!isFiniteNum(floor)) {
          violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS["${file}"] must be a finite number.`);
          continue;
        }
        if (!(file in baseFloors)) {
          violations.push(
            `[${label}] LEGACY_LOWER_CORE_FLOORS added new entry "${file}" (${floor}%).`,
          );
        } else if (isFiniteNum(baseFloors[file]) && floor < baseFloors[file]) {
          violations.push(
            `[${label}] LEGACY_LOWER_CORE_FLOORS["${file}"] lowered (${baseFloors[file]} -> ${floor}).`,
          );
        }
      }
      for (const [file, baseFloor] of Object.entries(baseFloors)) {
        if (isFiniteNum(baseFloor) && file in curFloors && !isFiniteNum(curFloors[file])) {
          violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS["${file}"] became non-numeric.`);
        }
      }
    }
  } else if (
    curSrc.includes("export const LEGACY_LOWER_CORE_FLOORS") &&
    !isRecord(curFloors)
  ) {
    violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS could not be statically parsed as an object.`);
  }
  return true;
}

function isRemovableZeroFloorAdvisoryTarget(
  entry: Record<string, unknown>,
  baseMap: ReadonlyMap<unknown, Record<string, unknown>> | null,
): boolean {
  if (entry.tier === "advisory" && entry.minKillRatePct === 0) return true;
  if (
    entry.retired === true &&
    entry.tier !== "core" &&
    entry.minKillRatePct === 0 &&
    Array.isArray(entry.replacedBy) &&
    entry.replacedBy.length > 0 &&
    baseMap !== null
  ) {
    return entry.replacedBy.every((replacement) => {
      if (typeof replacement !== "string") return false;
      const baseReplacement = baseMap.get(normalizeMutationFileKey(replacement));
      return (
        baseReplacement !== undefined &&
        baseReplacement.tier === "advisory" &&
        baseReplacement.minKillRatePct === 0
      );
    });
  }
  return false;
}

export function lockMutation(
  mutationFile: readonly [string, string],
  baseSrc: string | undefined,
  curSrc: string | undefined,
  base: unknown,
  cur: unknown,
  label: string,
  violations: string[],
): boolean {
  if (curSrc === undefined) return false;
  if (!Array.isArray(cur)) {
    violations.push(
      `[${label}] ${mutationFile[0]}: ${mutationFile[1]} could not be statically parsed as an array.`,
    );
    return false;
  }
  if (baseSrc !== undefined && !Array.isArray(base)) {
    violations.push(
      `[${label}] base ${mutationFile[0]}: ${mutationFile[1]} could not be parsed as an array.`,
    );
    return false;
  }
  const curRecords = cur.filter(isRecord);
  const current = new Map<unknown, Record<string, unknown>>();
  for (const entry of curRecords) {
    const fileKey = normalizeMutationFileKey(entry.file);
    if (typeof fileKey === "string" && current.has(fileKey)) {
      violations.push(
        `[${label}] mutation target "${fileKey}" is duplicated in ${mutationFile[1]}.`,
      );
      continue;
    }
    current.set(fileKey, entry);
  }
  const baseMap =
    baseSrc !== undefined && Array.isArray(base)
      ? new Map(base.filter(isRecord).map((t) => [normalizeMutationFileKey(t.file), t]))
      : null;
  const retiredCoreClaims: RetiredCoreClaim[] = [];
  for (const next of current.values()) {
    if (next.retired === true) {
      const claim = validateRetiredMutationTarget(
        next,
        current,
        baseMap?.get(normalizeMutationFileKey(next.file)),
        label,
        violations,
      );
      if (claim) retiredCoreClaims.push(claim);
    }
  }
  validateNoRetiredCoreTargetCollisions(retiredCoreClaims, label, violations);
  if (!Array.isArray(base)) return true;
  for (const t of base.filter(isRecord)) {
    const next = current.get(normalizeMutationFileKey(t.file));
    if (!next) {
      if (isRemovableZeroFloorAdvisoryTarget(t, baseMap)) continue;
      violations.push(`[${label}] mutation target "${String(t.file)}" was removed.`);
      continue;
    }
    if (
      isFiniteNum(t.minKillRatePct) &&
      (!isFiniteNum(next.minKillRatePct) || next.minKillRatePct < t.minKillRatePct)
    ) {
      violations.push(`[${label}] mutation target "${String(t.file)}".minKillRatePct lowered.`);
    }
    if (next.tier !== undefined && next.tier !== "core" && next.tier !== "advisory") {
      violations.push(
        `[${label}] mutation target "${String(t.file)}".tier is invalid (${JSON.stringify(next.tier)}).`,
      );
    }
    if (t.tier === "core" && next.retired !== true && next.tier !== "core") {
      let nextTierLabel: string;
      if (next.tier === undefined) {
        nextTierLabel = "unset";
      } else if (typeof next.tier === "string") {
        nextTierLabel = next.tier;
      } else {
        nextTierLabel = JSON.stringify(next.tier);
      }
      violations.push(
        `[${label}] mutation target "${String(t.file)}".tier downgraded from "core" to "${nextTierLabel}".`,
      );
    }
  }
  return true;
}

export function resolveCommitSha(repoRoot: string, ref: string): string | null {
  const proc = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (proc.status !== 0) return null;
  const sha = proc.stdout.trim();
  return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null;
}

function readFileAtRef(repoRoot: string, ref: string, relPath: string): string | null {
  const proc = spawnSync("git", ["show", `${ref}:${relPath}`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return proc.status === 0 ? proc.stdout : null;
}

interface BudgetHistoryOptions {
  readonly repoRoot: string;
  readonly budgetRef: string;
  readonly ratchetLockFile: string;
  readonly healthFile: string;
  readonly currentRatchetLockSrc: string | undefined;
  readonly currentHealthSrc: string | undefined;
}

/** Only the independent prep commit can authorize a new metric. Never trust the candidate's map. */
function validateBudgetSnapshot(
  frozen: Record<string, number>,
  originalHealth: Record<string, number>,
  lockSource: string | null | undefined,
  healthSource: string | null | undefined,
  label: string,
): string[] {
  const violations: string[] = [];
  const budgets = lockSource && readNumericBudgetMap(lockSource, "NEW_KEY_BUDGETS");
  const ceilings = healthSource && readNumericBudgetMap(healthSource, "HEALTH_RATCHET_CEILINGS");
  if (!budgets) {
    violations.push(`[${label}] NEW_KEY_BUDGETS missing or unparseable.`);
  } else {
    for (const key of new Set([...Object.keys(frozen), ...Object.keys(budgets)])) {
      if (budgets[key] === frozen[key]) continue;
      const change = Number(budgets[key]) > Number(frozen[key]) ? "increased" : "changed";
      violations.push(`[${label}] NEW_KEY_BUDGETS.${key} ${change}; frozen table must match exactly.`);
    }
  }
  if (!ceilings) {
    violations.push(`[${label}] HEALTH_RATCHET_CEILINGS missing or unparseable.`);
  } else {
    for (const [key, value] of Object.entries(ceilings)) {
      if (Object.hasOwn(originalHealth, key)) continue;
      if (!Object.hasOwn(frozen, key)) {
        violations.push(`[${label}] HEALTH_RATCHET_CEILINGS.${key} has no frozen budget.`);
      } else if (value > Number(frozen[key])) {
        violations.push(`[${label}] HEALTH_RATCHET_CEILINGS.${key} (${value}) exceeds frozen NEW_KEY_BUDGETS.${key} (${frozen[key]}).`);
      }
    }
  }
  return violations;
}

export function auditNewKeyBudgetHistory(params: BudgetHistoryOptions): readonly string[] {
  const { repoRoot, budgetRef, ratchetLockFile, healthFile } = params;
  const anchor = resolveCommitSha(repoRoot, budgetRef);
  if (!anchor) return [`NEW_KEY_BUDGETS ref "${budgetRef}" could not be resolved to a commit.`];
  const depth = spawnSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: repoRoot, encoding: "utf8" });
  if (depth.status !== 0 || depth.stdout.trim() !== "false") return ["Budget audit requires complete git history."];
  const ancestry = spawnSync("git", ["merge-base", "--is-ancestor", anchor, "HEAD"], { cwd: repoRoot });
  if (ancestry.status !== 0) return [`Budget anchor ${anchor} is not an ancestor of HEAD.`];
  const lock = readFileAtRef(repoRoot, anchor, ratchetLockFile);
  const health = readFileAtRef(repoRoot, anchor, healthFile);
  const frozen = lock && readNumericBudgetMap(lock, "NEW_KEY_BUDGETS");
  const originalHealth = health && readNumericBudgetMap(health, "HEALTH_RATCHET_CEILINGS");
  if (!frozen || !originalHealth || !Object.hasOwn(originalHealth, "giantLogicFiles")) {
    return [`Invalid NEW_KEY_BUDGETS or HEALTH_RATCHET_CEILINGS at ${anchor}.`];
  }
  if (Object.keys(frozen).some((key) => Object.hasOwn(originalHealth, key))) {
    return ["Budget anchor must precede introduction of its health keys."];
  }
  const violations = validateBudgetSnapshot(
    frozen, originalHealth, params.currentRatchetLockSrc, params.currentHealthSrc, `budget:${budgetRef}`,
  );
  // Include both sides of PR merges, but only descendants of the prep commit. Path limiting
  // keeps unrelated commits from causing two git show processes and two AST parses each.
  const history = spawnSync("git", [
    "rev-list", "--full-history", "--ancestry-path", `${anchor}..HEAD`, "--", ratchetLockFile, healthFile,
  ], { cwd: repoRoot, encoding: "utf8" });
  if (history.status !== 0) return [...violations, `Budget history unavailable: ${history.stderr.trim()}`];
  for (const sha of history.stdout.trim().split(/\s+/).filter(Boolean)) {
    violations.push(...validateBudgetSnapshot(
      frozen, originalHealth, readFileAtRef(repoRoot, sha, ratchetLockFile),
      readFileAtRef(repoRoot, sha, healthFile), `history:${sha.slice(0, 8)}`,
    ));
  }
  return violations;
}
