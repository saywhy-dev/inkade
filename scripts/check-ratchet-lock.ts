#!/usr/bin/env bun
/** Fail-closed ratchet lock: the 4 gate baselines may only stay put or tighten. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import {
  indexCoverageBuckets,
  normalizeCoveragePrefixKey,
  normalizeMutationFileKey,
  validateNoRetiredCoreTargetCollisions,
  validateRetiredCoverageRequiredFiles,
  type ActiveCoverageReplacement,
  type RetiredCoreClaim,
} from "./lib/ratchet-retirement.ts";

const FILES = {
  health: ["scripts/check-code-health.ts", "HEALTH_RATCHET_CEILINGS"],
  coverage: ["scripts/check-coverage-ratchet.ts", "DEFAULT_COVERAGE_THRESHOLDS"],
  mutation: ["scripts/run-mutation-tests.ts", "DEFAULT_MUTATION_TARGETS"],
  mcp: ["scripts/check-mcp-ssot.ts", "MAX_MCP_TOOL_COUNT"],
} as const;

type Surface = keyof typeof FILES;
const MUTATION_RUNNER_FILE = "scripts/lib/mutation-runner.ts";
export type RatchetLockSnapshot = Partial<Record<Surface, string>> & {
  readonly mutationRunner?: string | undefined;
};

export interface RatchetLockOptions {
  readonly repoRoot?: string | undefined;
  readonly fileExists?: ((relPath: string) => boolean) | undefined;
}

export interface RatchetLockResult {
  readonly passed: boolean;
  readonly checkedFiles: number;
  readonly violations: readonly string[];
}

const RETIRED_HEALTH_KEYS = new Set(["oversizedFiles", "oversizedFunctions", "oversizedHooks"]);
const HEALTH_MONOTONIC_UPPER_CAPS = [
  "MAX_AS_NEVER_ESCAPES",
  "HARD_CAP_LOGIC_FILE_LINES",
  "HARD_CAP_CC",
] as const;
const SURFACES = Object.keys(FILES) as readonly Surface[];
const COVERAGE_METRICS = ["minLinePct", "minTrueSourceLinePct", "minInstrumentedFilePct"] as const;
const ZERO_GIT_SHA_RE = /^0+$/;

function isLegacyUnmappedRetiredMutationTarget(file: unknown): boolean {
  if (typeof file !== "string") return false;
  const normalized = String(normalizeMutationFileKey(file));
  return (
    normalized === "packages/sdk/src/offline-queue.ts" ||
    normalized.startsWith("packages/sync-engine/src/idb/")
  );
}

export interface CiRatchetGitRuntime {
  /** Resolves a git ref to a full commit SHA, or `null` when it is missing/unresolvable. */
  readonly resolveCommit: (ref: string) => string | null;
  /** Computes the merge-base commit SHA between two refs, or `null` when unavailable. */
  readonly mergeBase: (left: string, right: string) => string | null;
  /** Best-effort fetch; returns `true` when the fetch command succeeded. */
  readonly fetch: (refspec: string) => boolean;
  /** True when the repository is a shallow clone (missing deeper history). */
  readonly isShallow: () => boolean;
}

export interface CiRatchetBaseRequest {
  readonly eventName: string;
  readonly baseRef?: string | undefined;
  readonly beforeSha?: string | undefined;
  readonly refName?: string | undefined;
}

export type CiRatchetBaseResolution =
  | {
      readonly ok: true;
      readonly baseRef: string;
      readonly baseSha: string;
      readonly headSha: string;
      readonly strategy: "push-before" | "merge-base" | "explicit";
    }
  | { readonly ok: false; readonly error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function unwrap(node: ts.Expression): ts.Expression {
  let curr = node;
  while (ts.isAsExpression(curr) || ts.isSatisfiesExpression(curr) || ts.isParenthesizedExpression(curr)) {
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
    return target && !seen.has(e.text) ? evalAst(target, consts, new Set([...seen, e.text])) : undefined;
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
    const items = e.elements.map((el) => evalAst(el, consts, seen));
    return items.includes(undefined) ? undefined : items;
  }
  if (
    ts.isNewExpression(e) &&
    ts.isIdentifier(e.expression) &&
    e.expression.text === "Set"
  ) {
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
    if (!key) return undefined;
    out[key] = evalAst(prop.initializer, consts, seen);
  }
  return out;
}

function readConst(source: string, name: string): unknown {
  const sf = ts.createSourceFile("ratchet-lock.ts", source, ts.ScriptTarget.Latest, true);
  const consts = new Map<string, ts.Expression>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) consts.set(decl.name.text, decl.initializer);
    }
  }
  const expr = consts.get(name);
  return expr ? evalAst(expr, consts) : undefined;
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

function lockCoverage(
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
    violations.push(`[${label}] ${FILES.coverage[0]}: ${FILES.coverage[1]} could not be statically parsed as an array.`);
    return false;
  }
  if (baseSrc !== undefined && !Array.isArray(base)) {
    violations.push(`[${label}] base ${FILES.coverage[0]}: ${FILES.coverage[1]} could not be parsed as an array.`);
    return false;
  }
  const current = indexCoverageBuckets(cur, label, FILES.coverage[0], FILES.coverage[1], violations);
  const baseMap = Array.isArray(base)
    ? new Map(base.filter(isRecord).map((b) => [normalizeCoveragePrefixKey(b.prefix), b]))
    : null;
  for (const next of current.values()) {
    validateCoverageMetrics(next, label, violations);
    if (next.retired !== true) continue;
    const replacements = next.replacedBy;
    if (!Array.isArray(replacements) || replacements.length === 0) {
      violations.push(`[${label}] retired coverage "${String(next.prefix)}" must declare non-empty replacedBy.`);
      continue;
    }
    const activeReplacements: ActiveCoverageReplacement[] = [];
    for (const replacementPrefix of replacements) {
      if (typeof replacementPrefix !== "string" || replacementPrefix.trim().length === 0) {
        violations.push(`[${label}] retired coverage "${String(next.prefix)}" has invalid replacedBy entry.`);
        continue;
      }
      const normalizedReplacement = normalizeCoveragePrefixKey(replacementPrefix);
      const replacement = current.get(normalizedReplacement);
      if (!replacement) {
        violations.push(`[${label}] retired coverage "${String(next.prefix)}" replacedBy "${replacementPrefix}" is not configured.`);
        continue;
      }
      if (replacement.retired === true) {
        violations.push(`[${label}] retired coverage "${String(next.prefix)}" replacedBy "${replacementPrefix}" is retired.`);
        continue;
      }
      activeReplacements.push({ prefix: String(normalizedReplacement), entry: replacement });
      for (const metric of COVERAGE_METRICS) {
        if (isFiniteNum(next[metric]) && (!isFiniteNum(replacement[metric]) || replacement[metric] < next[metric])) {
          violations.push(`[${label}] retired coverage "${String(next.prefix)}" replacedBy "${replacementPrefix}".${metric} is weaker (${String(replacement[metric])}% < ${String(next[metric])}%).`);
        }
      }
      const retiredRequired = next.requireInstrumentedFiles;
      if (Array.isArray(retiredRequired) && retiredRequired.length > 0) {
        const replacementRequired = replacement.requireInstrumentedFiles;
        if (!Array.isArray(replacementRequired) || replacementRequired.length === 0) {
          violations.push(`[${label}] retired coverage "${String(next.prefix)}" replacedBy "${replacementPrefix}" must declare non-empty requireInstrumentedFiles.`);
        }
      }
    }
    const nextPrefixKey = normalizeCoveragePrefixKey(next.prefix);
    validateRetiredCoverageRequiredFiles({ prefix: nextPrefixKey, baseEntry: baseMap?.get(nextPrefixKey), nextEntry: next, activeReplacements, fileExists, label, violations });
  }
  if (!Array.isArray(base)) return true;
  for (const b of base.filter(isRecord)) {
    validateCoverageMetrics(b, label, violations);
    const next = current.get(normalizeCoveragePrefixKey(b.prefix));
    if (!next) {
      violations.push(`[${label}] coverage bucket "${String(b.prefix)}" was removed.`);
      continue;
    }
    for (const metric of ["minLinePct", "minTrueSourceLinePct", "minInstrumentedFilePct"] as const) {
      if (isFiniteNum(b[metric]) && (!isFiniteNum(next[metric]) || next[metric] < b[metric])) {
        violations.push(`[${label}] coverage "${String(b.prefix)}".${metric} lowered.`);
      }
    }
    if (Array.isArray(b.requireInstrumentedFiles)) {
      const required = new Set(Array.isArray(next.requireInstrumentedFiles) ? next.requireInstrumentedFiles : []);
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
    violations.push(`[${label}] retired mutation target "${String(next.file)}" must declare non-empty replacedBy.`);
    return null;
  }
  const wasCore = next.tier === "core" || (baseEntry !== undefined && baseEntry.tier === "core");
  const coreReplacementFiles = new Set<string>();
  let requiredFloor = isFiniteNum(next.minKillRatePct) ? next.minKillRatePct : null;
  if (baseEntry !== undefined && baseEntry.retired !== true && isFiniteNum(baseEntry.minKillRatePct) && (requiredFloor === null || baseEntry.minKillRatePct > requiredFloor)) {
    requiredFloor = baseEntry.minKillRatePct;
  }
  for (const replacementFile of replacements) {
    if (typeof replacementFile !== "string" || replacementFile.trim().length === 0) {
      violations.push(`[${label}] retired mutation target "${String(next.file)}" has invalid replacedBy entry.`);
      continue;
    }
    const normalizedReplacement = normalizeMutationFileKey(replacementFile);
    const replacement = current.get(normalizedReplacement);
    if (!replacement) {
      violations.push(`[${label}] retired mutation target "${String(next.file)}" replacedBy "${replacementFile}" is not configured.`);
      continue;
    }
    if (replacement.retired === true) {
      violations.push(`[${label}] retired mutation target "${String(next.file)}" replacedBy "${replacementFile}" is retired.`);
      continue;
    }
    if (replacement.tier === "core" && typeof normalizedReplacement === "string") {
      coreReplacementFiles.add(normalizedReplacement);
    }
    if (requiredFloor !== null && (!isFiniteNum(replacement.minKillRatePct) || replacement.minKillRatePct < requiredFloor)) {
      violations.push(`[${label}] retired mutation target "${String(next.file)}" replacedBy "${replacementFile}".minKillRatePct is weaker (${String(replacement.minKillRatePct)}% < ${String(requiredFloor)}%).`);
    }
  }
  if (wasCore && coreReplacementFiles.size === 0) {
    violations.push(`[${label}] retired core mutation target "${String(next.file)}" must declare at least one active replacedBy target with tier="core".`);
    return null;
  }
  return wasCore ? { retiredFile: String(normalizeMutationFileKey(next.file)), coreReplacementFiles: [...coreReplacementFiles] } : null;
}

function readStringSet(source: string, name: string): readonly string[] | undefined {
  const value = readConst(source, name);
  if (!Array.isArray(value)) return undefined;
  return value.every((item): item is string => typeof item === "string") ? value : undefined;
}

function lockHealthMonotonicCaps(
  baseSrc: string | undefined,
  curSrc: string,
  label: string,
  violations: string[],
): void {
  for (const capName of HEALTH_MONOTONIC_UPPER_CAPS) {
    const curVal = readConst(curSrc, capName);
    const baseVal = baseSrc === undefined ? undefined : readConst(baseSrc, capName);
    if (baseVal !== undefined) {
      if (!isFiniteNum(baseVal)) {
        violations.push(`[${label}] base ${FILES.health[0]}: ${capName} could not be parsed as a finite number.`);
      } else if (!isFiniteNum(curVal) || curVal > baseVal) {
        violations.push(`[${label}] ${capName} increased or removed (${baseVal} -> ${String(curVal)}).`);
      }
    } else if (curVal !== undefined && !isFiniteNum(curVal)) {
      violations.push(`[${label}] ${capName} must be a finite number.`);
    }
  }

  const baseFreeze = baseSrc === undefined ? undefined : readStringSet(baseSrc, "LEGACY_HIGH_COMPLEXITY_FREEZE_LIST");
  const curFreeze = readStringSet(curSrc, "LEGACY_HIGH_COMPLEXITY_FREEZE_LIST");
  const baseDeclExists = baseSrc !== undefined && baseSrc.includes("LEGACY_HIGH_COMPLEXITY_FREEZE_LIST");
  if (baseDeclExists && baseFreeze !== undefined) {
    if (curFreeze === undefined) {
      violations.push(`[${label}] LEGACY_HIGH_COMPLEXITY_FREEZE_LIST was removed or made unparseable.`);
    } else {
      const baseSet = new Set(baseFreeze);
      for (const entry of curFreeze) {
        if (!baseSet.has(entry)) {
          violations.push(`[${label}] LEGACY_HIGH_COMPLEXITY_FREEZE_LIST added new entry "${entry}".`);
        }
      }
    }
  } else if (curSrc.includes("export const LEGACY_HIGH_COMPLEXITY_FREEZE_LIST") && curFreeze === undefined) {
    violations.push(`[${label}] LEGACY_HIGH_COMPLEXITY_FREEZE_LIST could not be statically parsed as a string Set.`);
  }
}

function lockMutationRunnerCaps(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  label: string,
  violations: string[],
): boolean {
  if (baseSrc !== undefined && curSrc === undefined) {
    violations.push(`[${label}] ${MUTATION_RUNNER_FILE} was deleted.`);
    return false;
  }
  if (curSrc === undefined) return false;

  const baseCoreMin = baseSrc === undefined ? undefined : readConst(baseSrc, "NEW_CORE_MIN_KILL_RATE_PCT");
  const curCoreMin = readConst(curSrc, "NEW_CORE_MIN_KILL_RATE_PCT");
  if (baseCoreMin !== undefined) {
    if (!isFiniteNum(baseCoreMin)) {
      violations.push(`[${label}] base ${MUTATION_RUNNER_FILE}: NEW_CORE_MIN_KILL_RATE_PCT could not be parsed as a finite number.`);
    } else if (!isFiniteNum(curCoreMin) || curCoreMin < baseCoreMin) {
      violations.push(`[${label}] NEW_CORE_MIN_KILL_RATE_PCT lowered or removed (${baseCoreMin} -> ${String(curCoreMin)}).`);
    }
  } else if (curCoreMin !== undefined && !isFiniteNum(curCoreMin)) {
    violations.push(`[${label}] NEW_CORE_MIN_KILL_RATE_PCT must be a finite number.`);
  }

  const baseFloors = baseSrc === undefined ? undefined : readConst(baseSrc, "LEGACY_LOWER_CORE_FLOORS");
  const curFloors = readConst(curSrc, "LEGACY_LOWER_CORE_FLOORS");
  if (baseFloors !== undefined) {
    if (!isRecord(baseFloors)) {
      violations.push(`[${label}] base ${MUTATION_RUNNER_FILE}: LEGACY_LOWER_CORE_FLOORS could not be parsed as an object.`);
    } else if (!isRecord(curFloors)) {
      violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS was removed or made unparseable.`);
    } else {
      for (const [file, floor] of Object.entries(curFloors)) {
        if (!isFiniteNum(floor)) {
          violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS["${file}"] must be a finite number.`);
          continue;
        }
        if (!(file in baseFloors)) {
          violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS added new entry "${file}" (${floor}%).`);
        } else if (isFiniteNum(baseFloors[file]) && floor < baseFloors[file]) {
          violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS["${file}"] lowered (${baseFloors[file]} -> ${floor}).`);
        }
      }
      for (const [file, baseFloor] of Object.entries(baseFloors)) {
        if (isFiniteNum(baseFloor) && file in curFloors && !isFiniteNum(curFloors[file])) {
          violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS["${file}"] became non-numeric.`);
        }
      }
    }
  } else if (curSrc.includes("export const LEGACY_LOWER_CORE_FLOORS") && !isRecord(curFloors)) {
    violations.push(`[${label}] LEGACY_LOWER_CORE_FLOORS could not be statically parsed as an object.`);
  }
  return true;
}

function lockMutation(
  baseSrc: string | undefined,
  curSrc: string | undefined,
  base: unknown,
  cur: unknown,
  label: string,
  violations: string[],
): boolean {
  if (curSrc === undefined) return false;
  if (!Array.isArray(cur)) {
    violations.push(`[${label}] ${FILES.mutation[0]}: ${FILES.mutation[1]} could not be statically parsed as an array.`);
    return false;
  }
  if (baseSrc !== undefined && !Array.isArray(base)) {
    violations.push(`[${label}] base ${FILES.mutation[0]}: ${FILES.mutation[1]} could not be parsed as an array.`);
    return false;
  }
  const curRecords = cur.filter(isRecord);
  const current = new Map<unknown, Record<string, unknown>>();
  for (const entry of curRecords) {
    const fileKey = normalizeMutationFileKey(entry.file);
    if (typeof fileKey === "string" && current.has(fileKey)) {
      violations.push(
        `[${label}] mutation target "${fileKey}" is duplicated in ${FILES.mutation[1]}.`,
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
      const claim = validateRetiredMutationTarget(next, current, baseMap?.get(normalizeMutationFileKey(next.file)), label, violations);
      if (claim) retiredCoreClaims.push(claim);
    }
  }
  validateNoRetiredCoreTargetCollisions(retiredCoreClaims, label, violations);
  if (!Array.isArray(base)) return true;
  for (const t of base.filter(isRecord)) {
    const next = current.get(normalizeMutationFileKey(t.file));
    if (!next) {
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

function resolveCommitSha(repoRoot: string, ref: string): string | null {
  const proc = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (proc.status !== 0) return null;
  const sha = proc.stdout.trim();
  return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null;
}

/**
 * Pure, runtime-injected CI baseline resolver. Exercises PR merge-base, multi-commit push
 * (`event.before`), new branch pushes (all-zero `before` -> `origin/main` merge-base) and shallow
 * clone deepening without ever falling back to a self-referential `HEAD` comparison.
 */
export function resolveCiRatchetBaseRef(
  request: CiRatchetBaseRequest,
  runtime: CiRatchetGitRuntime,
): CiRatchetBaseResolution {
  const headSha = runtime.resolveCommit("HEAD");
  if (!headSha) return { ok: false, error: "HEAD could not be resolved to a commit." };
  const finish = (
    baseSha: string,
    strategy: "push-before" | "merge-base" | "explicit",
    baseRef: string,
  ): CiRatchetBaseResolution => {
    if (baseSha === headSha) {
      return {
        ok: false,
        error: `Ratchet baseline ${baseRef} resolves to HEAD (${headSha}); refusing self-comparison.`,
      };
    }
    return { ok: true, baseRef, baseSha, headSha, strategy };
  };
  const resolveWithFetch = (candidates: readonly string[]): string | null => {
    for (const candidate of candidates) {
      const direct = runtime.resolveCommit(candidate);
      if (direct) return direct;
    }
    for (const candidate of candidates) {
      if (runtime.fetch(candidate)) {
        for (const item of candidates) {
          const fetched = runtime.resolveCommit(item);
          if (fetched) return fetched;
        }
      }
    }
    if (runtime.isShallow()) {
      runtime.fetch("--unshallow");
      for (const candidate of candidates) {
        const deepened = runtime.resolveCommit(candidate);
        if (deepened) return deepened;
      }
    }
    return null;
  };
  const resolveMergeBase = (refName: string): string | null => {
    let merge = runtime.mergeBase(refName, "HEAD");
    if (!merge && runtime.isShallow()) {
      runtime.fetch("--unshallow");
      merge = runtime.mergeBase(refName, "HEAD");
    }
    return merge;
  };
  /**
   * Release tags and initial `main` pushes have no prior remote base commit distinct from HEAD
   * (a tag push carries an all-zero `before`, and the freshly pushed `origin/main` points at HEAD).
   * Fall back to the checked-out commit's parent so the gate compares against a real historical
   * snapshot instead of failing closed on a self-referential baseline. Deepens shallow clones.
   */
  const resolveParentBaseline = (): string | null => {
    const direct = runtime.resolveCommit("HEAD^") ?? runtime.resolveCommit("HEAD~1");
    if (direct) return direct;
    if (runtime.isShallow()) {
      runtime.fetch("--unshallow");
      return runtime.resolveCommit("HEAD^") ?? runtime.resolveCommit("HEAD~1");
    }
    return null;
  };

  if (request.eventName === "pull_request") {
    const baseBranch = request.baseRef?.trim();
    if (!baseBranch) {
      return { ok: false, error: "pull_request event is missing base_ref." };
    }
    const remoteRef = `origin/${baseBranch}`;
    const baseTip = resolveWithFetch([remoteRef]);
    if (!baseTip) {
      return {
        ok: false,
        error: `pull_request base ref "${remoteRef}" could not be resolved (missing baseline).`,
      };
    }
    const merge = resolveMergeBase(remoteRef);
    if (!merge) {
      return {
        ok: false,
        error: `pull_request merge-base between "${remoteRef}" and HEAD could not be resolved.`,
      };
    }
    return finish(merge, "merge-base", merge);
  }

  if (request.eventName === "push") {
    const before = request.beforeSha?.trim();
    if (before && !ZERO_GIT_SHA_RE.test(before)) {
      const beforeSha = resolveWithFetch([before]);
      if (!beforeSha) {
        return {
          ok: false,
          error: `push event before commit "${before}" could not be resolved (missing baseline).`,
        };
      }
      return finish(beforeSha, "push-before", beforeSha);
    }
    const refName = request.refName?.trim() ?? "";
    const isTagRef = refName.startsWith("refs/tags/");
    const isMainRef = refName === "refs/heads/main";
    if (isTagRef) {
      // Tag pushes carry no `before` commit. The parent commit is the previous release history;
      // never compare the tag commit against itself via a freshly-updated origin/main.
      const parent = resolveParentBaseline();
      if (parent) return finish(parent, "push-before", "HEAD^");
      const remoteMain = "origin/main";
      const mainTip = resolveWithFetch([remoteMain]);
      if (mainTip) {
        const merge = resolveMergeBase(remoteMain);
        if (merge) return finish(merge, "merge-base", merge);
      }
      return {
        ok: false,
        error: `tag push "${refName}" has no distinct parent commit or remote baseline.`,
      };
    }
    const remoteMain = "origin/main";
    const mainTip = resolveWithFetch([remoteMain]);
    if (!mainTip) {
      if (isMainRef) {
        const parent = resolveParentBaseline();
        if (parent) return finish(parent, "push-before", "HEAD^");
      }
      return {
        ok: false,
        error: `new branch push baseline "${remoteMain}" could not be resolved (missing baseline).`,
      };
    }
    const merge = resolveMergeBase(remoteMain);
    if (merge && (merge !== headSha || !isMainRef)) {
      return finish(merge, "merge-base", merge);
    }
    if (isMainRef && !merge) {
      const parent = resolveParentBaseline();
      if (parent) return finish(parent, "push-before", "HEAD^");
    }
    if (isMainRef && merge === headSha) {
      // Initial `main` push: origin/main resolves to the freshly pushed HEAD, so use the parent
      // commit as a truthful historical baseline.
      const parent = resolveParentBaseline();
      if (parent) return finish(parent, "push-before", "HEAD^");
    }
    if (!merge) {
      return {
        ok: false,
        error: `new branch push merge-base between "${remoteMain}" and HEAD could not be resolved.`,
      };
    }
    return finish(merge, "merge-base", merge);
  }

  if (request.eventName === "workflow_dispatch" && !request.baseRef?.trim()) {
    const parent = resolveParentBaseline();
    if (parent) return finish(parent, "push-before", "HEAD~1");
    return {
      ok: false,
      error: `event "workflow_dispatch" has no base_ref and HEAD~1 could not be resolved.`,
    };
  }

  const explicit = request.baseRef?.trim();
  if (!explicit) {
    return {
      ok: false,
      error: `event "${request.eventName}" cannot resolve a ratchet baseline without base_ref.`,
    };
  }
  const resolved = resolveWithFetch([explicit]);
  if (!resolved) {
    return { ok: false, error: `ratchet base ref "${explicit}" could not be resolved.` };
  }
  return finish(resolved, "explicit", resolved);
}

export function auditRatchetLockSnapshots(
  base: RatchetLockSnapshot,
  current: RatchetLockSnapshot,
  label = "base",
  options?: RatchetLockOptions,
): RatchetLockResult {
  const fileExists =
    options?.fileExists ??
    (options?.repoRoot !== undefined
      ? (relPath: string) => existsSync(resolve(options.repoRoot!, relPath))
      : undefined);
  const violations: string[] = [];
  for (const surface of SURFACES) {
    if (base[surface] !== undefined && current[surface] === undefined) {
      violations.push(`[${label}] ${FILES[surface][0]} was deleted.`);
    }
  }
  const parsed = (snap: RatchetLockSnapshot): Record<Surface, unknown> =>
    Object.fromEntries(
      SURFACES.map((k) => [k, snap[k] === undefined ? undefined : readConst(snap[k], FILES[k][1])]),
    ) as Record<Surface, unknown>;

  const b = parsed(base);
  const c = parsed(current);
  let checkedFiles = 0;

  if (current.health !== undefined) {
    if (!isRecord(c.health)) {
      violations.push(`[${label}] ${FILES.health[0]}: ${FILES.health[1]} could not be statically parsed as an object.`);
    } else {
      checkedFiles += 1;
      if (!isFiniteNum(c.health.giantLogicFiles) || c.health.giantLogicFiles > 0) {
        violations.push(`[${label}] HEALTH_RATCHET_CEILINGS.giantLogicFiles must stay at 0.`);
      }
      for (const [key, value] of Object.entries(isRecord(b.health) ? b.health : {})) {
        if (!RETIRED_HEALTH_KEYS.has(key) && isFiniteNum(value) && (!isFiniteNum(c.health[key]) || c.health[key] > value)) {
          violations.push(`[${label}] HEALTH_RATCHET_CEILINGS.${key} increased (${value} -> ${String(c.health[key])}).`);
        }
      }
      lockHealthMonotonicCaps(base.health, current.health, label, violations);
    }
  }

  if (lockCoverage(base.coverage, current.coverage, b.coverage, c.coverage, label, violations, fileExists)) checkedFiles += 1;
  if (lockMutation(base.mutation, current.mutation, b.mutation, c.mutation, label, violations)) checkedFiles += 1;
  if (lockMutationRunnerCaps(base.mutationRunner, current.mutationRunner, label, violations)) checkedFiles += 1;

  if (current.mcp !== undefined) {
    if (!isFiniteNum(c.mcp)) {
      violations.push(`[${label}] MAX_MCP_TOOL_COUNT missing or non-numeric.`);
    } else {
      checkedFiles += 1;
      if (c.mcp > 42 || (isFiniteNum(b.mcp) && c.mcp > b.mcp)) {
        violations.push(`[${label}] MAX_MCP_TOOL_COUNT (${c.mcp}) exceeds the locked cap.`);
      }
    }
  }
  return {
    passed: violations.length === 0,
    checkedFiles,
    violations,
  };
}

function readSnapshotFromRef(repoRoot: string, ref: string): RatchetLockSnapshot {
  const snap: Record<string, string | undefined> = {};
  for (const surface of SURFACES) {
    const proc = spawnSync("git", ["show", `${ref}:${FILES[surface][0]}`], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (proc.status === 0) snap[surface] = proc.stdout;
  }
  const runnerProc = spawnSync("git", ["show", `${ref}:${MUTATION_RUNNER_FILE}`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (runnerProc.status === 0) snap.mutationRunner = runnerProc.stdout;
  return snap;
}

export function auditRatchetLock(
  repoRoot: string = REPO_ROOT,
  baseRef = "HEAD",
  options?: { readonly requireDistinctBase?: boolean | undefined },
): RatchetLockResult & { readonly baseRef: string } {
  let snapshotRef = baseRef;
  if (options?.requireDistinctBase === true) {
    const baseSha = resolveCommitSha(repoRoot, baseRef);
    if (!baseSha) {
      return {
        passed: false,
        checkedFiles: 0,
        baseRef,
        violations: [
          `Base ref "${baseRef}" could not be resolved to a commit; refusing a missing ratchet baseline.`,
        ],
      };
    }
    const headSha = resolveCommitSha(repoRoot, "HEAD");
    if (!headSha) {
      return {
        passed: false,
        checkedFiles: 0,
        baseRef,
        violations: ["HEAD could not be resolved to a commit for ratchet comparison."],
      };
    }
    if (baseSha === headSha) {
      return {
        passed: false,
        checkedFiles: 0,
        baseRef,
        violations: [
          `Base ref "${baseRef}" resolves to HEAD (${headSha}); refusing a self-referential ratchet baseline.`,
        ],
      };
    }
    snapshotRef = baseSha;
  }
  const base = readSnapshotFromRef(repoRoot, snapshotRef);
  const missingBaseSurfaces = SURFACES.filter((surface) => base[surface] === undefined);
  if (missingBaseSurfaces.length > 0) {
    return {
      passed: false,
      checkedFiles: 0,
      baseRef,
      violations: missingBaseSurfaces.map(
        (surface) => `Base ref "${baseRef}" could not be resolved for ${FILES[surface][0]}.`,
      ),
    };
  }
  const current: Record<string, string | undefined> = {};
  for (const surface of SURFACES) {
    const abs = resolve(repoRoot, FILES[surface][0]);
    if (existsSync(abs)) current[surface] = readFileSync(abs, "utf8");
  }
  const runnerAbs = resolve(repoRoot, MUTATION_RUNNER_FILE);
  if (existsSync(runnerAbs)) current.mutationRunner = readFileSync(runnerAbs, "utf8");
  const result = auditRatchetLockSnapshots(base, current, baseRef, { repoRoot });
  if (baseRef !== "HEAD") {
    const head = readSnapshotFromRef(repoRoot, "HEAD");
    if (head.health !== undefined) {
      const headResult = auditRatchetLockSnapshots(head, current, "HEAD", { repoRoot });
      return {
        passed: result.passed && headResult.passed,
        checkedFiles: Math.max(result.checkedFiles, headResult.checkedFiles),
        violations: [...result.violations, ...headResult.violations],
        baseRef,
      };
    }
  }
  return { ...result, baseRef };
}

export interface RatchetLockCliOptions {
  readonly baseRef: string;
  readonly requireDistinctBase: boolean;
  readonly ciAuto: boolean;
  readonly json: boolean;
}

export type RatchetLockCliParseResult =
  | { readonly ok: true; readonly options: RatchetLockCliOptions }
  | { readonly ok: false; readonly error: string };

export function parseRatchetLockCli(argv: readonly string[]): RatchetLockCliParseResult {
  let baseRef = "HEAD";
  let requireDistinctBase = false;
  let ciAuto = false;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--base-ref") {
      const value = argv[index + 1];
      if (value === undefined || value.trim().length === 0 || value.startsWith("-")) {
        return { ok: false, error: "--base-ref requires a non-empty commit ref." };
      }
      baseRef = value;
      index += 1;
    } else if (arg.startsWith("--base-ref=")) {
      const value = arg.slice("--base-ref=".length);
      if (value.trim().length === 0) {
        return { ok: false, error: "--base-ref requires a non-empty commit ref." };
      }
      baseRef = value;
    } else if (arg === "--require-distinct-base") {
      requireDistinctBase = true;
    } else if (arg === "--ci-auto") {
      ciAuto = true;
    } else if (arg === "--json") {
      json = true;
    }
  }
  return { ok: true, options: { baseRef, requireDistinctBase, ciAuto, json } };
}

function createGitRatchetRuntime(repoRoot: string): CiRatchetGitRuntime {
  const runGit = (args: readonly string[]): { status: number | null; stdout: string } =>
    spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  const parseSha = (raw: string): string | null => {
    const sha = raw.trim();
    return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null;
  };
  return {
    resolveCommit: (ref) => {
      const proc = runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      return proc.status === 0 ? parseSha(proc.stdout) : null;
    },
    mergeBase: (left, right) => {
      const proc = runGit(["merge-base", left, right]);
      return proc.status === 0 ? parseSha(proc.stdout) : null;
    },
    fetch: (refspec) => {
      if (refspec === "--unshallow") {
        return runGit(["fetch", "--no-tags", "--unshallow", "origin"]).status === 0;
      }
      if (refspec.startsWith("origin/")) {
        const branch = refspec.slice("origin/".length);
        if (
          runGit([
            "fetch",
            "--no-tags",
            "origin",
            `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
          ]).status === 0
        ) {
          return true;
        }
        return runGit(["fetch", "--no-tags", "origin", branch]).status === 0;
      }
      if (
        runGit(["fetch", "--no-tags", "--depth=1", "origin", refspec]).status === 0
      ) {
        return true;
      }
      return runGit(["fetch", "--no-tags", "origin", refspec]).status === 0;
    },
    isShallow: () => {
      const proc = runGit(["rev-parse", "--is-shallow-repository"]);
      return proc.status === 0 && proc.stdout.trim() === "true";
    },
  };
}

export function resolveCiRatchetBaseRefFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  repoRoot: string = REPO_ROOT,
): CiRatchetBaseResolution {
  return resolveCiRatchetBaseRef(
    {
      eventName: env.GITHUB_EVENT_NAME?.trim() ?? "",
      baseRef: env.GITHUB_BASE_REF?.trim() || undefined,
      beforeSha: env.GITHUB_EVENT_BEFORE?.trim() || undefined,
      refName: env.GITHUB_REF?.trim() || undefined,
    },
    createGitRatchetRuntime(repoRoot),
  );
}

function main(): void {
  const parsed = parseRatchetLockCli(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`[check:ratchet-lock] ${parsed.error}`);
    process.exit(1);
  }
  const options = parsed.options;
  let result: RatchetLockResult & { readonly baseRef: string };
  if (options.ciAuto) {
    const resolution = resolveCiRatchetBaseRefFromEnv(process.env, REPO_ROOT);
    if (!resolution.ok) {
      console.error(`[check:ratchet-lock] CI baseline resolution failed: ${resolution.error}`);
      process.exit(1);
    }
    result = auditRatchetLock(REPO_ROOT, resolution.baseSha, { requireDistinctBase: true });
  } else {
    result = auditRatchetLock(REPO_ROOT, options.baseRef, {
      requireDistinctBase: options.requireDistinctBase,
    });
  }
  if (options.json) console.log(JSON.stringify(result, null, 2));
  if (!result.passed) {
    console.error(`[check:ratchet-lock] FAIL (${result.violations.length} violation(s)):`);
    for (const violation of result.violations) console.error(`  - ${violation}`);
    process.exit(1);
  }
  console.log(
    `[check:ratchet-lock] PASS (${result.checkedFiles} ratchet surface(s) locked against ${result.baseRef}).`,
  );
}

if (import.meta.main) main();
