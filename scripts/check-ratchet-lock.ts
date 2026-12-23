#!/usr/bin/env bun
/** Fail-closed ratchet lock: the 4 gate baselines may only stay put or tighten. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import {
  GATE_CONFIG_FILES,
  lockGateConfigConstants,
  type GateConfigSnapshot,
} from "./lib/ratchet-config-lock.ts";
import {
  auditNewKeyBudgetHistory,
  isFiniteNum,
  isRecord,
  lockCoverage,
  lockHealthMonotonicCaps,
  lockMutation,
  lockMutationRunnerCaps,
  readConst,
  resolveCommitSha,
} from "./lib/ratchet-lock-helpers.ts";

const FILES = {
  health: ["scripts/check-code-health.ts", "HEALTH_RATCHET_CEILINGS"],
  coverage: ["scripts/check-coverage-ratchet.ts", "DEFAULT_COVERAGE_THRESHOLDS"],
  mutation: ["scripts/run-mutation-tests.ts", "DEFAULT_MUTATION_TARGETS"],
  mcp: ["scripts/check-mcp-ssot.ts", "MAX_MCP_TOOL_COUNT"],
} as const;

type Surface = keyof typeof FILES;
const MUTATION_RUNNER_FILE = "scripts/lib/mutation-runner.ts";
const RATCHET_LOCK_FILE = "scripts/check-ratchet-lock.ts";
// Pin the prep object, not a movable tag. Full-history checkouts need no locally published tag.
const BUDGET_ANCHOR_SHA = "8202060e9cca1bf1cdc10354b807c905b5943a89";

/**
 * 首次引入历史锚点（`8202060e`），现役只看 `HEALTH_RATCHET_CEILINGS` 与 `HEALTH_MONOTONIC_UPPER_CAPS`。
 *
 * Frozen absolute budgets for new Wave 0b `HEALTH_RATCHET_CEILINGS` keys (zero slack on
 * live baselines measured at `4d29013e` via `scripts/check-code-smell-report.ts`).
 * Anchored by the `code-smell-w0-budgets` git tag before any of these keys enter `HEALTH_RATCHET_CEILINGS`.
 */
export const NEW_KEY_BUDGETS = {
  jsonParseAs: 43,
  nestedTernaries: 458,
  domainFallbackHits: 987,
  displayFallbackHits: 661,
  residualFallbackHits: 777,
  loggedOnlyCatches: 96,
  eslintDisableDirectives: 19,
  allowlistEntries: 0,
  allowlistHits: 0,
} as const;

export type RatchetLockSnapshot = Partial<Record<Surface, string>> &
  GateConfigSnapshot & {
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
  "MAX_DOT_CATCH_EMPTY",
  "MAX_EXPECTED_ERROR_CALLS",
  "MAX_DOT_CATCH_UNRESOLVED",
  "MAX_UNHANDLED_CATCHES",
  "MAX_AS_ANY_ESCAPES",
  "MAX_PAREN_AS_UNKNOWN_AS",
  "MAX_TS_COMMENT_DIRECTIVES",
  "MAX_WORKAROUND_TERNARIES",
  "MAX_OR_EMPTY_COLLECTION_FALLBACKS",
  "MAX_STRICT_NESTED_TERNARIES",
  "MAX_CJK_TEMPLATE_LITERALS",
  "MAX_HIGH_COMPLEXITY_INLINE_CALLBACKS",
  "MAX_INLINE_CALLBACK_CC",
  "MAX_FUNCTIONS_OVER_250_LINES",
  "MAX_FORBIDDEN_MATH_RANDOM",
  "MAX_INLINE_REPLICA_READERS",
  "HARD_CAP_LOGIC_FILE_LINES",
  "HARD_CAP_CC",
] as const;
const SURFACES = Object.keys(FILES) as readonly Surface[];
const ZERO_GIT_SHA_RE = /^0+$/;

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
    if (isMainRef && (!merge || merge === headSha)) {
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
      const baseHealth = isRecord(b.health) ? b.health : {};
      for (const [key, value] of Object.entries(baseHealth)) {
        if (!RETIRED_HEALTH_KEYS.has(key) && isFiniteNum(value) && (!isFiniteNum(c.health[key]) || c.health[key] > value)) {
          violations.push(`[${label}] HEALTH_RATCHET_CEILINGS.${key} increased (${value} -> ${String(c.health[key])}).`);
        }
      }
      lockHealthMonotonicCaps(FILES.health[0], HEALTH_MONOTONIC_UPPER_CAPS, base.health, current.health, label, violations);
    }
  }

  if (lockCoverage(FILES.coverage, base.coverage, current.coverage, b.coverage, c.coverage, label, violations, fileExists)) {
    checkedFiles += 1;
  }
  if (lockMutation(FILES.mutation, base.mutation, current.mutation, b.mutation, c.mutation, label, violations)) {
    checkedFiles += 1;
  }
  if (lockMutationRunnerCaps(MUTATION_RUNNER_FILE, base.mutationRunner, current.mutationRunner, label, violations)) {
    checkedFiles += 1;
  }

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
  lockGateConfigConstants(base, current, label, violations);
  return { passed: violations.length === 0, checkedFiles, violations };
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
  for (const [key, relPath] of Object.entries(GATE_CONFIG_FILES)) {
    const proc = spawnSync("git", ["show", `${ref}:${relPath}`], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (proc.status === 0) snap[key] = proc.stdout;
  }
  return snap;
}

export function auditRatchetLock(
  repoRoot: string = REPO_ROOT,
  baseRef = "HEAD",
  options?: {
    readonly requireDistinctBase?: boolean | undefined;
    readonly newKeyBudgetRef?: string | undefined;
  },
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
  for (const [key, relPath] of Object.entries(GATE_CONFIG_FILES)) {
    const abs = resolve(repoRoot, relPath);
    if (existsSync(abs)) current[key] = readFileSync(abs, "utf8");
  }
  const lockAbs = resolve(repoRoot, RATCHET_LOCK_FILE);
  const currentLockSrc = existsSync(lockAbs) ? readFileSync(lockAbs, "utf8") : undefined;
  const violations: string[] = [];
  const result = auditRatchetLockSnapshots(base, current, baseRef, { repoRoot });
  violations.push(...result.violations);
  let checkedFiles = result.checkedFiles;

  if (baseRef !== "HEAD") {
    const head = readSnapshotFromRef(repoRoot, "HEAD");
    if (head.health !== undefined) {
      const headResult = auditRatchetLockSnapshots(head, current, "HEAD", { repoRoot });
      violations.push(...headResult.violations);
      checkedFiles = Math.max(checkedFiles, headResult.checkedFiles);
    }
  }

  violations.push(...auditNewKeyBudgetHistory({
    repoRoot,
    budgetRef: options?.newKeyBudgetRef ?? BUDGET_ANCHOR_SHA,
    ratchetLockFile: RATCHET_LOCK_FILE,
    healthFile: FILES.health[0],
    currentRatchetLockSrc: currentLockSrc,
    currentHealthSrc: current.health,
  }));

  return { passed: violations.length === 0, checkedFiles, violations, baseRef };
}

export interface RatchetLockCliOptions {
  readonly baseRef: string;
  readonly newKeyBudgetRef?: string | undefined;
  readonly requireDistinctBase: boolean;
  readonly ciAuto: boolean;
  readonly json: boolean;
}

export type RatchetLockCliParseResult =
  | { readonly ok: true; readonly options: RatchetLockCliOptions }
  | { readonly ok: false; readonly error: string };

export function parseRatchetLockCli(argv: readonly string[]): RatchetLockCliParseResult {
  let baseRef = "HEAD";
  let newKeyBudgetRef: string | undefined;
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
    } else if (arg === "--new-key-budget-ref") {
      const value = argv[index + 1];
      if (value === undefined || value.trim().length === 0 || value.startsWith("-")) {
        return { ok: false, error: "--new-key-budget-ref requires a non-empty commit ref." };
      }
      newKeyBudgetRef = value;
      index += 1;
    } else if (arg.startsWith("--new-key-budget-ref=")) {
      const value = arg.slice("--new-key-budget-ref=".length);
      if (value.trim().length === 0) {
        return { ok: false, error: "--new-key-budget-ref requires a non-empty commit ref." };
      }
      newKeyBudgetRef = value;
    } else if (arg === "--require-distinct-base") {
      requireDistinctBase = true;
    } else if (arg === "--ci-auto") {
      ciAuto = true;
    } else if (arg === "--json") {
      json = true;
    }
  }
  return {
    ok: true,
    options: { baseRef, newKeyBudgetRef, requireDistinctBase, ciAuto, json },
  };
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
      if (runGit(["fetch", "--no-tags", "--depth=1", "origin", refspec]).status === 0) {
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
  if (options.newKeyBudgetRef && resolveCommitSha(REPO_ROOT, options.newKeyBudgetRef) !== BUDGET_ANCHOR_SHA) {
    console.error(`[check:ratchet-lock] Budget ref must resolve to pinned prep commit ${BUDGET_ANCHOR_SHA}.`);
    process.exit(1);
  }
  let result: RatchetLockResult & { readonly baseRef: string };
  if (options.ciAuto) {
    const resolution = resolveCiRatchetBaseRefFromEnv(process.env, REPO_ROOT);
    if (!resolution.ok) {
      console.error(`[check:ratchet-lock] CI baseline resolution failed: ${resolution.error}`);
      process.exit(1);
    }
    result = auditRatchetLock(REPO_ROOT, resolution.baseSha, {
      requireDistinctBase: true,
    });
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
