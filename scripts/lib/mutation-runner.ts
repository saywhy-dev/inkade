import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { REPO_ROOT, runCommandStep, runParallelSteps } from "./exec-parallel.ts";

export interface MutationTargetConfig {
  readonly file: string;
  readonly tests: readonly string[];
  readonly minKillRatePct: number;
  readonly sampleLimit?: number | undefined;
  readonly retired?: boolean | undefined;
  /** Active replacement target files (supports 1→N splits); must match or beat the retired floor. */
  readonly replacedBy?: readonly string[] | undefined;
}

interface AstMutant {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly mutator: string;
  readonly start: number;
  readonly end: number;
  readonly original: string;
  readonly replacement: string;
}

interface TargetMutationSummary {
  readonly file: string;
  readonly total: number;
  readonly killed: number;
  readonly timeouts: number;
  readonly survived: number;
  readonly killRatePct: number;
  readonly minKillRatePct: number;
  /** Share of mutants that hit the per-mutant timeout instead of a verdict (DEF-18). */
  readonly timeoutRatePct: number;
  readonly maxTimeoutRatePct: number;
  readonly passed: boolean;
  readonly failures: readonly string[];
  readonly survivors: readonly AstMutant[];
}

/**
 * A mutant that only ever times out is *not* a killed mutant (DEF-18). Timeouts are tracked
 * separately, excluded from the kill rate, and capped: above this share the suite is too slow or
 * hangs, so the target fails instead of being silently credited.
 */
export const MAX_TARGET_TIMEOUT_RATE_PCT = 10;

interface MutationVerdictInput {
  readonly total: number;
  readonly killed: number;
  readonly timeouts: number;
  readonly minKillRatePct: number;
}

interface MutationVerdict {
  readonly evaluated: number;
  readonly killRatePct: number;
  readonly timeoutRatePct: number;
  readonly passed: boolean;
  readonly failures: readonly string[];
}

/**
 * Pure verdict for one target. Timeouts are inconclusive (never kills), the kill rate is measured
 * over mutants that reached a verdict, and a timeout share above the cap fails the target.
 */
export function evaluateMutationVerdict(input: MutationVerdictInput): MutationVerdict {
  const evaluated = input.total - input.timeouts;
  let killRatePct = 0;
  if (evaluated > 0) {
    killRatePct = Number(((input.killed / evaluated) * 100).toFixed(2));
  } else if (input.total === 0) {
    killRatePct = 100;
  }
  const timeoutRatePct =
    input.total > 0 ? Number(((input.timeouts / input.total) * 100).toFixed(2)) : 0;
  const failures: string[] = [];
  if (killRatePct < input.minKillRatePct) {
    failures.push(`killRatePct=${killRatePct}% < ${input.minKillRatePct}%`);
  }
  if (input.total > 0 && evaluated === 0) {
    failures.push("every mutant timed out: no test ever reached a verdict");
  }
  if (timeoutRatePct > MAX_TARGET_TIMEOUT_RATE_PCT) {
    failures.push(
      `timeoutRatePct=${timeoutRatePct}% > ${MAX_TARGET_TIMEOUT_RATE_PCT}% (timeouts are not kills)`,
    );
  }
  return {
    evaluated,
    killRatePct,
    timeoutRatePct,
    passed: failures.length === 0,
    failures,
  };
}

/**
 * Directories whose source files are security/core boundaries. A `--mutate` filter that touches
 * one of these but matches no configured target must fail closed (DEF-04) instead of reporting
 * `{ summaries: [], passed: true }`; only non-source paths (`docs/`, `e2e/`, `scripts/`,
 * `packaging/`, `apps/web/public/`, `apps/mobile/assets/`) and test files may be silently skipped.
 */
const PROTECTED_MUTATION_PREFIXES = [
  "apps/server/src/routes/",
  "apps/server/src/services/",
  "apps/server/src/auth/",
  "apps/server/src/mcp/",
  "apps/server/src/realtime/",
  "apps/server/src/security/",
  "packages/core/src/",
  "packages/sync-engine/src/",
  "packages/db/src/",
  "packages/sdk/src/",
] as const;

const MUTATION_SOURCE_RE = /\.[cm]?tsx?$/;
const MUTATION_NON_SOURCE_RE = /\.(?:test|spec)\.[cm]?tsx?$|\.d\.[cm]?ts$/;

function normalizeMutationRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * The only legacy retired mutation targets allowed to stay unmapped: V3.4a/V3.4b physical
 * deletions with no successor target. Every other retired target must declare `replacedBy`.
 */
const LEGACY_UNMAPPED_RETIRED_FILES = new Set(["packages/sdk/src/offline-queue.ts"]);
const LEGACY_UNMAPPED_RETIRED_PREFIXES = ["packages/sync-engine/src/idb/"] as const;

function isLegacyUnmappedRetiredTarget(relPath: string): boolean {
  const normalized = normalizeMutationRelPath(relPath);
  return (
    LEGACY_UNMAPPED_RETIRED_FILES.has(normalized) ||
    LEGACY_UNMAPPED_RETIRED_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

/** True when `relPath` is a protected, mutable production source file. */
export function isProtectedMutationSource(relPath: string): boolean {
  const normalized = normalizeMutationRelPath(relPath);
  if (!MUTATION_SOURCE_RE.test(normalized) || MUTATION_NON_SOURCE_RE.test(normalized)) {
    return false;
  }
  return PROTECTED_MUTATION_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

type MutationAuditFailureReason =
  | "unmatched-protected-sources"
  | "retired-target-still-exists"
  | "invalid-retired-replacement"
  | "missing-target";

export interface MutationAuditResult {
  readonly summaries: readonly TargetMutationSummary[];
  readonly passed: boolean;
  /** Populated when the gate failed closed before running any mutant or on missing/retired target errors. */
  readonly failure?: {
    readonly reason: MutationAuditFailureReason;
    readonly files: readonly string[];
  };
}

const BINARY_MUTATIONS: Readonly<Partial<Record<ts.SyntaxKind, { readonly mutator: string; readonly op: string }>>> = {
  [ts.SyntaxKind.AmpersandAmpersandToken]: { mutator: "LogicalOperator", op: "||" },
  [ts.SyntaxKind.BarBarToken]: { mutator: "LogicalOperator", op: "&&" },
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: { mutator: "EqualityOperator", op: "!==" },
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: { mutator: "EqualityOperator", op: "===" },
  [ts.SyntaxKind.LessThanToken]: { mutator: "BoundaryRelational", op: "<=" },
  [ts.SyntaxKind.LessThanEqualsToken]: { mutator: "BoundaryRelational", op: "<" },
  [ts.SyntaxKind.GreaterThanToken]: { mutator: "BoundaryRelational", op: ">=" },
  [ts.SyntaxKind.GreaterThanEqualsToken]: { mutator: "BoundaryRelational", op: ">" },
};

function isInsideNonExecutableNode(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node;
  while (cur) {
    if (
      ts.isTypeNode(cur) ||
      ts.isInterfaceDeclaration(cur) ||
      ts.isTypeAliasDeclaration(cur) ||
      ts.isImportDeclaration(cur) ||
      ts.isExportDeclaration(cur)
    ) {
      return true;
    }
    // Skip logging / error diagnostic expressions to avoid equivalent-mutant noise
    if (ts.isCallExpression(cur)) {
      const exprText = cur.expression.getText();
      if (
        exprText.startsWith("console.") ||
        exprText.includes("logger.") ||
        exprText.startsWith("z.")
      ) {
        return true;
      }
    }
    cur = cur.parent;
  }
  return false;
}

function isInsideFunctionBody(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur)
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

/**
 * Extracts high-signal TypeScript AST mutants (logical, equality, boundary relational,
 * negation removal, and boolean return flips) from a source file without modifying disk.
 */
export function collectAstMutants(
  relFile: string,
  sourceText: string,
  sampleLimit?: number,
): AstMutant[] {
  const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.Latest, true);
  const candidates: AstMutant[] = [];
  let seq = 0;

  const pushMutant = (
    node: ts.Node,
    mutator: string,
    start: number,
    end: number,
    original: string,
    replacement: string,
  ): void => {
    const pos = sf.getLineAndCharacterOfPosition(start);
    seq += 1;
    candidates.push({
      id: `${relFile}#${seq}`,
      file: relFile,
      line: pos.line + 1,
      column: pos.character + 1,
      mutator,
      start,
      end,
      original,
      replacement,
    });
  };

  const visit = (node: ts.Node): void => {
    if (isInsideNonExecutableNode(node)) {
      return;
    }

    if (isInsideFunctionBody(node)) {
      if (ts.isBinaryExpression(node)) {
        const spec = BINARY_MUTATIONS[node.operatorToken.kind];
        if (spec) {
          // Skip `for (let i = 0; i < arr.length; i++)` classic index loop `<` -> `<=` OOB noise
          // unless explicitly inside a boundary check; keep `<=` / `>=` / `===` / `&&` / `||`
          const inForCondition =
            node.parent && ts.isForStatement(node.parent) && node.parent.condition === node;
          if (!inForCondition) {
            const start = node.operatorToken.getStart(sf);
            const end = node.operatorToken.getEnd();
            pushMutant(
              node.operatorToken,
              spec.mutator,
              start,
              end,
              sourceText.slice(start, end),
              spec.op,
            );
          }
        }
      } else if (
        ts.isPrefixUnaryExpression(node) &&
        node.operator === ts.SyntaxKind.ExclamationToken &&
        !(ts.isPrefixUnaryExpression(node.operand) && node.operand.operator === ts.SyntaxKind.ExclamationToken) &&
        !(ts.isPrefixUnaryExpression(node.parent) && node.parent.operator === ts.SyntaxKind.ExclamationToken)
      ) {
        const start = node.getStart(sf);
        const opEnd = node.operand.getStart(sf);
        pushMutant(node, "UnaryNegationRemoval", start, opEnd, "!", "");
      } else if (ts.isReturnStatement(node) && node.expression) {
        if (node.expression.kind === ts.SyntaxKind.TrueKeyword) {
          const start = node.expression.getStart(sf);
          const end = node.expression.getEnd();
          pushMutant(node.expression, "BooleanReturnFlip", start, end, "true", "false");
        } else if (node.expression.kind === ts.SyntaxKind.FalseKeyword) {
          const start = node.expression.getStart(sf);
          const end = node.expression.getEnd();
          pushMutant(node.expression, "BooleanReturnFlip", start, end, "false", "true");
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  if (sampleLimit && candidates.length > sampleLimit) {
    // Deterministic stride sampling covering the full file uniformly
    const sampled: AstMutant[] = [];
    for (let i = 0; i < sampleLimit; i += 1) {
      const idx = Math.floor((i * candidates.length) / sampleLimit);
      const item = candidates[idx];
      if (item) sampled.push(item);
    }
    return sampled;
  }

  return candidates;
}

export function applyMutantToSource(sourceText: string, mutant: AstMutant): string {
  return sourceText.slice(0, mutant.start) + mutant.replacement + sourceText.slice(mutant.end);
}

const PRELOAD_RUNNER_SOURCE = `
import { plugin } from "bun";
import { readFileSync } from "node:fs";

const targetAbs = process.env.INKADE_MUTANT_TARGET;
const mutantSrcPath = process.env.INKADE_MUTANT_FILE;

if (targetAbs && mutantSrcPath) {
  const escaped = targetAbs.replace(/[.*+?^$()|[\\]\\\\]/g, "\\\\$&");
  const filter = new RegExp("^" + escaped + "$");
  const contents = readFileSync(mutantSrcPath, "utf8");
  plugin({
    name: "inkade-virtual-mutant",
    setup(build) {
      build.onLoad({ filter }, () => ({ contents, loader: "ts" }));
    },
  });
}
`;

function buildMissingTargetSummary(
  file: string,
  minKillRatePct: number,
): TargetMutationSummary {
  return {
    file,
    total: 0,
    killed: 0,
    timeouts: 0,
    survived: 0,
    killRatePct: 0,
    minKillRatePct,
    timeoutRatePct: 0,
    maxTimeoutRatePct: MAX_TARGET_TIMEOUT_RATE_PCT,
    passed: false,
    failures: ["missing source or test files (not marked retired)"],
    survivors: [],
  };
}

function logTargetMutationSummary(summary: TargetMutationSummary): void {
  const tag = summary.passed ? "PASS" : "FAIL";
  const evaluated = summary.total - summary.timeouts;
  console.log(
    `[mutation][${tag}] ${summary.file}: ${summary.killed}/${evaluated} killed (${summary.killRatePct}%, min ${summary.minKillRatePct}%)` +
      (summary.timeouts > 0
        ? ` [${summary.timeouts} timeout excluded from kill rate (${summary.timeoutRatePct}% <= ${MAX_TARGET_TIMEOUT_RATE_PCT}%)]`
        : ""),
  );
  for (const failure of summary.failures) {
    console.log(`    FAILURE: ${failure}`);
  }
  for (const s of summary.survivors.slice(0, 8)) {
    console.log(
      `    SURVIVED L${s.line}:${s.column} [${s.mutator}] \`${s.original}\` -> \`${s.replacement || "∅"}\``,
    );
  }
  if (summary.survivors.length > 8) {
    console.log(`    ... and ${summary.survivors.length - 8} more surviving mutants`);
  }
}

async function runTargetMutationCheck(params: {
  readonly target: MutationTargetConfig;
  readonly existingTests: readonly string[];
  readonly absTarget: string;
  readonly baseRepoRoot: string;
  readonly tmpRoot: string;
  readonly preloadPath: string;
  readonly targetIndex: number;
  readonly concurrency: number;
  readonly minKillRatePct: number;
}): Promise<TargetMutationSummary> {
  const {
    target,
    existingTests,
    absTarget,
    baseRepoRoot,
    tmpRoot,
    preloadPath,
    targetIndex,
    concurrency,
    minKillRatePct,
  } = params;

  const baseline = await runCommandStep({
    label: `baseline:${target.file}`,
    cmd: ["bun", "test", ...existingTests],
    cwd: baseRepoRoot,
    timeoutMs: 30_000,
  });
  if (baseline.exitCode !== 0) {
    throw new Error(
      `[mutation] Baseline tests failed for ${target.file}:\n${baseline.stdout}\n${baseline.stderr}`,
    );
  }

  const sourceText = readFileSync(absTarget, "utf8");
  const mutants = collectAstMutants(target.file, sourceText, target.sampleLimit);
  const specs = mutants.map((mutant, idx) => {
    const mutPath = join(tmpRoot, `m-${targetIndex}-${idx}.ts`);
    writeFileSync(mutPath, applyMutantToSource(sourceText, mutant), "utf8");
    return {
      label: `${mutant.file}:${mutant.line} (${mutant.original} -> ${mutant.replacement || "∅"})`,
      cmd: ["bun", "test", "--bail", "--preload", preloadPath, ...existingTests],
      cwd: baseRepoRoot,
      env: {
        INKADE_MUTANT_TARGET: absTarget,
        INKADE_MUTANT_FILE: mutPath,
      },
      timeoutMs: 15_000,
    };
  });

  const results = await runParallelSteps(specs, { maxConcurrency: concurrency });
  let killed = 0;
  let timeouts = 0;
  let survived = 0;
  const survivors: AstMutant[] = [];

  for (let i = 0; i < results.length; i += 1) {
    const res = results[i];
    const mutant = mutants[i];
    if (!res || !mutant) continue;
    if (res.timedOut) {
      timeouts += 1;
    } else if (res.exitCode !== 0) {
      killed += 1;
    } else {
      survived += 1;
      survivors.push(mutant);
    }
  }

  const verdict = evaluateMutationVerdict({
    total: mutants.length,
    killed,
    timeouts,
    minKillRatePct,
  });
  return {
    file: target.file,
    total: mutants.length,
    killed,
    timeouts,
    survived,
    killRatePct: verdict.killRatePct,
    minKillRatePct,
    timeoutRatePct: verdict.timeoutRatePct,
    maxTimeoutRatePct: MAX_TARGET_TIMEOUT_RATE_PCT,
    passed: verdict.passed,
    failures: verdict.failures,
    survivors,
  };
}

async function executeActiveTargetsLoop(params: {
  readonly activeTargets: readonly MutationTargetConfig[];
  readonly baseRepoRoot: string;
  readonly thresholdOverride: number | undefined;
  readonly concurrency: number;
}): Promise<{
  readonly summaries: TargetMutationSummary[];
  readonly missingTargetFiles: string[];
}> {
  const { activeTargets, baseRepoRoot, thresholdOverride, concurrency } = params;
  const tmpRoot = mkdtempSync(join(tmpdir(), "inkade-mutation-"));
  const preloadPath = join(tmpRoot, "mutant-preload.ts");
  writeFileSync(preloadPath, PRELOAD_RUNNER_SOURCE, "utf8");
  const summaries: TargetMutationSummary[] = [];
  const missingTargetFiles: string[] = [];

  try {
    for (const target of activeTargets) {
      const absTarget = resolve(baseRepoRoot, target.file);
      const existingTests = target.tests.filter((t) => existsSync(resolve(baseRepoRoot, t)));
      const minKillRatePct = thresholdOverride ?? target.minKillRatePct;
      if (!existsSync(absTarget) || existingTests.length === 0) {
        const missingSummary = buildMissingTargetSummary(target.file, minKillRatePct);
        summaries.push(missingSummary);
        missingTargetFiles.push(target.file);
        logTargetMutationSummary(missingSummary);
        continue;
      }

      const summary = await runTargetMutationCheck({
        target,
        existingTests,
        absTarget,
        baseRepoRoot,
        tmpRoot,
        preloadPath,
        targetIndex: summaries.length,
        concurrency,
        minKillRatePct,
      });
      summaries.push(summary);
      logTargetMutationSummary(summary);
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  return { summaries, missingTargetFiles };
}

export interface MutationAuditOptions {
  readonly mutateFiles?: readonly string[] | undefined;
  readonly thresholdOverride?: number | undefined;
  readonly maxConcurrency?: number | undefined;
  readonly reportJsonPath?: string | undefined;
  readonly repoRoot?: string | undefined;
}

/**
 * Option (a): a changed protected source may only dodge the fail-closed `--mutate` gate when it is
 * an explicitly retired target or a *pure re-export/type barrel that exists on disk* with zero
 * executable AST mutants. A missing, unregistered protected path is never skipped (DEF-04).
 */
function isOnDiskZeroMutantBarrel(baseRepoRoot: string, relFile: string): boolean {
  const absPath = resolve(baseRepoRoot, relFile);
  if (!existsSync(absPath)) return false;
  return collectAstMutants(relFile, readFileSync(absPath, "utf8"), 1).length === 0;
}

/**
 * Runs the mutation audit engine. `targetsOverride` is required here (no local default) so this
 * module never imports back from `../run-mutation-tests.ts`: the CLI entry point owns
 * `DEFAULT_MUTATION_TARGETS` and injects it through the wrapper.
 */
export async function runMutationAudit(
  options: MutationAuditOptions & { readonly targetsOverride: readonly MutationTargetConfig[] },
): Promise<MutationAuditResult> {
  const baseRepoRoot = options.repoRoot ? resolve(options.repoRoot) : REPO_ROOT;
  const configuredTargets = options.targetsOverride;
  const requestedFiles = options.mutateFiles?.length
    ? options.mutateFiles.map(normalizeMutationRelPath)
    : null;
  const filterSet = requestedFiles ? new Set(requestedFiles) : null;

  if (requestedFiles && requestedFiles.length > 0) {
    const activeTargetFiles = new Set(
      configuredTargets.filter((t) => !t.retired).map((t) => normalizeMutationRelPath(t.file)),
    );
    const retiredTargetFiles = new Set(
      configuredTargets.filter((t) => t.retired === true).map((t) => normalizeMutationRelPath(t.file)),
    );
    const unprotectedMisses = requestedFiles.filter(
      (file) =>
        isProtectedMutationSource(file) &&
        !activeTargetFiles.has(file) &&
        !retiredTargetFiles.has(file) &&
        !isOnDiskZeroMutantBarrel(baseRepoRoot, file),
    );
    if (unprotectedMisses.length > 0) {
      console.error(
        `[mutation] FAIL: ${unprotectedMisses.length} changed protected source file(s) have no configured mutant target: ${unprotectedMisses.join(", ")}`,
      );
      console.error(
        "[mutation] Add the file to DEFAULT_MUTATION_TARGETS (with its test files and an honest minKillRatePct) instead of relying on an empty mutation run.",
      );
      return {
        summaries: [],
        passed: false,
        failure: { reason: "unmatched-protected-sources", files: unprotectedMisses },
      };
    }
  }

  const targets = configuredTargets.filter(
    (t) => !filterSet || filterSet.has(normalizeMutationRelPath(t.file)),
  );
  const retiredTargets = configuredTargets.filter((t) => t.retired === true);
  const retiredStillExisting = retiredTargets
    .filter((t) => existsSync(resolve(baseRepoRoot, t.file)))
    .map((t) => t.file);
  if (retiredStillExisting.length > 0) {
    console.error(
      `[mutation] FAIL: retired mutation target(s) still exist on disk: ${retiredStillExisting.join(", ")}`,
    );
    return {
      summaries: [],
      passed: false,
      failure: { reason: "retired-target-still-exists", files: retiredStillExisting },
    };
  }

  const targetByFile = new Map(
    configuredTargets.map((t) => [normalizeMutationRelPath(t.file), t]),
  );
  const invalidReplacementFiles: string[] = [];
  const invalidReplacementErrors: string[] = [];
  const flagInvalidReplacement = (file: string, message: string): void => {
    invalidReplacementFiles.push(file);
    invalidReplacementErrors.push(message);
  };
  for (const retiredTarget of retiredTargets) {
    const retiredFile = normalizeMutationRelPath(retiredTarget.file);
    const replacements = retiredTarget.replacedBy;
    const unmappedLegacy =
      (replacements === undefined ||
        (Array.isArray(replacements) && replacements.length === 0)) &&
      isLegacyUnmappedRetiredTarget(retiredTarget.file);
    if (unmappedLegacy) continue;
    if (!Array.isArray(replacements) || replacements.length === 0) {
      flagInvalidReplacement(
        retiredTarget.file,
        `retired target "${retiredTarget.file}" must declare non-empty replacedBy`,
      );
      continue;
    }
    for (const rawReplacement of replacements) {
      if (typeof rawReplacement !== "string" || rawReplacement.trim().length === 0) {
        flagInvalidReplacement(
          retiredTarget.file,
          `retired target "${retiredTarget.file}" has invalid replacedBy entry`,
        );
        continue;
      }
      const replacementFile = normalizeMutationRelPath(rawReplacement);
      const replacement = targetByFile.get(replacementFile);
      if (!replacement) {
        flagInvalidReplacement(
          rawReplacement,
          `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" is not configured`,
        );
        continue;
      }
      if (replacement.retired === true) {
        flagInvalidReplacement(
          rawReplacement,
          `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" is retired`,
        );
        continue;
      }
      if (!(replacement.minKillRatePct >= retiredTarget.minKillRatePct)) {
        flagInvalidReplacement(
          rawReplacement,
          `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" minKillRatePct=${replacement.minKillRatePct}% < ${retiredTarget.minKillRatePct}%`,
        );
        continue;
      }
      const replacementAbs = resolve(baseRepoRoot, replacement.file);
      if (!existsSync(replacementAbs)) {
        flagInvalidReplacement(
          rawReplacement,
          `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" source file is missing on disk (unexecuted)`,
        );
        continue;
      }
      const existingReplacementTests = replacement.tests.filter((testFile) =>
        existsSync(resolve(baseRepoRoot, testFile)),
      );
      if (existingReplacementTests.length === 0) {
        flagInvalidReplacement(
          rawReplacement,
          `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" has no existing test files (unexecuted)`,
        );
        continue;
      }
      const replacementMutants = collectAstMutants(
        replacementFile,
        readFileSync(replacementAbs, "utf8"),
        1,
      );
      if (replacementMutants.length === 0) {
        flagInvalidReplacement(
          rawReplacement,
          `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" has zero executable mutants (unexecuted)`,
        );
        continue;
      }
      if (filterSet && filterSet.has(retiredFile) && !filterSet.has(replacementFile)) {
        flagInvalidReplacement(
          rawReplacement,
          `retired target "${retiredTarget.file}" replacedBy "${rawReplacement}" was not executed (excluded by --mutate filter)`,
        );
      }
    }
  }
  if (invalidReplacementErrors.length > 0) {
    console.error(`[mutation] FAIL: invalid retired target replacement(s):`);
    for (const message of invalidReplacementErrors) console.error(`  - ${message}`);
    return {
      summaries: [],
      passed: false,
      failure: { reason: "invalid-retired-replacement", files: invalidReplacementFiles },
    };
  }

  const activeTargets = targets.filter((t) => t.retired !== true);
  if (activeTargets.length === 0) {
    console.log(
      "[mutation] No active mutation targets matched filter (docs/styles/tests or retired deleted targets).",
    );
    return { summaries: [], passed: true };
  }

  const concurrency = Math.max(
    1,
    options.maxConcurrency ?? Math.min(8, Math.max(2, availableParallelism())),
  );
  const { summaries, missingTargetFiles } = await executeActiveTargetsLoop({
    activeTargets,
    baseRepoRoot,
    thresholdOverride: options.thresholdOverride,
    concurrency,
  });

  const allPassed = summaries.every((s) => s.passed) && missingTargetFiles.length === 0;
  const reportPath = resolve(
    baseRepoRoot,
    options.reportJsonPath ?? "coverage/mutation-report.json",
  );
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(
    reportPath,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), passed: allPassed, summaries }, null, 2)}\n`,
    "utf8",
  );

  if (missingTargetFiles.length > 0) {
    return {
      summaries,
      passed: false,
      failure: { reason: "missing-target", files: missingTargetFiles },
    };
  }
  return { summaries, passed: allPassed };
}

export function parseMutationCli(argv: readonly string[]): {
  readonly mutateFiles: string[];
  readonly thresholdOverride?: number | undefined;
} {
  const mutateFiles: string[] = [];
  let thresholdOverride: number | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--mutate" && argv[i + 1]) {
      mutateFiles.push(...argv[i + 1]!.split(",").map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (arg.startsWith("--mutate=")) {
      mutateFiles.push(...arg.slice("--mutate=".length).split(",").map((s) => s.trim()).filter(Boolean));
    } else if (arg === "--threshold" && argv[i + 1]) {
      thresholdOverride = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--threshold=")) {
      thresholdOverride = Number(arg.slice("--threshold=".length));
    }
  }
  return { mutateFiles, thresholdOverride };
}
