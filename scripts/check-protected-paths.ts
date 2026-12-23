#!/usr/bin/env bun
/**
 * Protected-path governance gate.
 *
 * Tier G2 frozen files are immutable in every mode. Tier G1 gate/config files require a trusted
 * governance task kind, or one of the tightly scoped monotonic/additive controlled exceptions.
 * CI push never trusts committable trailers or env task-kind declarations: it always enforces
 * Tier G2 immutability and suppression monotonicity, and emits `STAGING_TIER_G1_AUDIT` warnings
 * for other Tier G1 changes. CI pull_request downgrades `governance` to `feature` unless the PR
 * carries the `governance` label and an APPROVED CODEOWNERS review.
 */
import { resolveCiRatchetBaseRefFromEnv } from "./lib/ci-baseline.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { classifyProtectedPath } from "./lib/protected-paths.ts";
import type { GovernanceMode, TaskKind } from "./lib/protected-paths.ts";
import {
  auditCoverageProductionChanges,
  auditRefactorAssertions,
  auditSuppressionChanges,
  collectChangedFiles,
  evaluateControlledException,
  isSuppressionJsonPath,
} from "./lib/protected-paths-rules.ts";
import { resolveCommitSha } from "./lib/ratchet-lock-helpers.ts";

export const TASK_KINDS = ["feature", "refactor", "coverage", "governance"] as const;

export interface TaskKindResolution {
  readonly kind: TaskKind;
  readonly declaredKind: TaskKind;
  readonly downgradedFromGovernance: boolean;
}

export interface ProtectedPathsAuditOptions {
  readonly baseRef?: string | undefined;
  readonly mode?: GovernanceMode | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly ciAuto?: boolean | undefined;
  readonly requireDistinctBase?: boolean | undefined;
}

export interface ProtectedPathsAuditResult {
  readonly passed: boolean;
  readonly mode: GovernanceMode;
  readonly baseRef: string;
  readonly taskKind: TaskKind;
  readonly declaredTaskKind: TaskKind;
  readonly downgradedFromGovernance: boolean;
  readonly changedFiles: readonly string[];
  readonly tierG1Files: readonly string[];
  readonly tierG2Files: readonly string[];
  readonly controlledExceptions: readonly string[];
  readonly stagingAuditWarnings: readonly string[];
  readonly violations: readonly string[];
}

interface BaselineContext {
  readonly baseSha: string | null;
  readonly baseLabel: string;
  readonly error?: string | undefined;
}

function isTaskKind(value: string): value is TaskKind {
  return (TASK_KINDS as readonly string[]).includes(value);
}

function envText(env: Readonly<Record<string, string | undefined>>, key: string): string {
  const raw = env[key];
  if (raw === undefined) return "";
  return raw.trim();
}

export function resolveTaskKindFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  mode: GovernanceMode,
): TaskKindResolution {
  const raw = envText(env, "INKADE_TASK_KIND").toLowerCase();
  const declaredKind: TaskKind = isTaskKind(raw) ? raw : "feature";
  if (mode === "pull_request" && declaredKind === "governance") {
    const hasLabel = env.INKADE_PR_HAS_GOVERNANCE_LABEL === "1";
    const approved = env.INKADE_GOVERNANCE_APPROVED === "1";
    if (!hasLabel || !approved) {
      return { kind: "feature", declaredKind, downgradedFromGovernance: true };
    }
  }
  return { kind: declaredKind, declaredKind, downgradedFromGovernance: false };
}

function modeFromEnv(env: Readonly<Record<string, string | undefined>>): GovernanceMode {
  const event = envText(env, "GITHUB_EVENT_NAME");
  if (event === "pull_request") return "pull_request";
  if (event === "push") return "push";
  if (event.length > 0) return "other";
  return "local";
}

function resolveBaseline(
  repoRoot: string,
  options: ProtectedPathsAuditOptions,
  env: Readonly<Record<string, string | undefined>>,
): BaselineContext {
  if (options.ciAuto) {
    const resolution = resolveCiRatchetBaseRefFromEnv(env, repoRoot);
    if (!resolution.ok) {
      return {
        baseSha: null,
        baseLabel: "ci",
        error: `CI baseline resolution failed: ${resolution.error}`,
      };
    }
    return { baseSha: resolution.baseSha, baseLabel: resolution.baseSha };
  }
  const baseRef = options.baseRef ?? "HEAD";
  const baseSha = resolveCommitSha(repoRoot, baseRef);
  if (!baseSha) {
    return {
      baseSha: null,
      baseLabel: baseRef,
      error: `Base ref "${baseRef}" could not be resolved to a commit.`,
    };
  }
  if (options.requireDistinctBase === true) {
    const headSha = resolveCommitSha(repoRoot, "HEAD");
    if (!headSha) {
      return { baseSha: null, baseLabel: baseRef, error: "HEAD could not be resolved to a commit." };
    }
    if (headSha === baseSha) {
      return {
        baseSha: null,
        baseLabel: baseRef,
        error: `Base ref "${baseRef}" resolves to HEAD (${headSha}); refusing self-referential comparison.`,
      };
    }
  }
  return { baseSha, baseLabel: baseRef };
}

export function auditProtectedPaths(
  repoRoot: string = REPO_ROOT,
  options: ProtectedPathsAuditOptions = {},
): ProtectedPathsAuditResult {
  const env = options.env ?? process.env;
  const mode = options.mode ?? (options.ciAuto ? modeFromEnv(env) : "local");
  const taskResolution = resolveTaskKindFromEnv(env, mode);
  const baseline = resolveBaseline(repoRoot, options, env);
  const buildResult = (
    passed: boolean,
    violations: readonly string[],
    changedFiles: readonly string[],
    tierG1Files: readonly string[],
    tierG2Files: readonly string[],
    controlledExceptions: readonly string[],
    stagingAuditWarnings: readonly string[],
  ): ProtectedPathsAuditResult => ({
    passed,
    mode,
    baseRef: baseline.baseLabel,
    taskKind: taskResolution.kind,
    declaredTaskKind: taskResolution.declaredKind,
    downgradedFromGovernance: taskResolution.downgradedFromGovernance,
    changedFiles,
    tierG1Files,
    tierG2Files,
    controlledExceptions,
    stagingAuditWarnings,
    violations,
  });
  if (baseline.error || baseline.baseSha === null) {
    const error = baseline.error ?? "baseline resolution failed";
    return buildResult(false, [`[protected-paths] ${error}`], [], [], [], [], []);
  }
  const collected = collectChangedFiles(repoRoot, baseline.baseSha, mode);
  if (collected.error) {
    return buildResult(false, [`[protected-paths] ${collected.error}`], [], [], [], [], []);
  }
  const entries = collected.entries;
  const changedFiles = entries.map((entry) => entry.path);
  const violations: string[] = [];
  const stagingAuditWarnings: string[] = [];
  const controlledExceptions: string[] = [];
  const tierG1Files: string[] = [];
  const tierG2Files: string[] = [];

  const untrustedPush = mode === "push";
  const effectiveTaskKind: TaskKind = untrustedPush ? "feature" : taskResolution.kind;
  const governanceTrusted = mode !== "push" && taskResolution.kind === "governance";

  const suppressionEntries = entries.filter((entry) => isSuppressionJsonPath(entry.path));
  if (suppressionEntries.length > 0) {
    if (!governanceTrusted) {
      const suppressionViolations = auditSuppressionChanges(
        repoRoot,
        baseline.baseSha,
        suppressionEntries,
      );
      if (suppressionViolations.length > 0) {
        violations.push(...suppressionViolations);
      } else {
        for (const entry of suppressionEntries) {
          controlledExceptions.push(`${entry.path}: eslint suppressions monotonic tightening`);
        }
      }
    } else {
      for (const entry of suppressionEntries) {
        controlledExceptions.push(`${entry.path}: governance suppression update`);
      }
    }
  }

  for (const entry of entries) {
    const tier = classifyProtectedPath(entry.path);
    if (tier === "tier-g2") {
      tierG2Files.push(entry.path);
      violations.push(
        `[Tier G2] immutable frozen file changed: ${entry.path}. Tier G2 files can never be modified in any mode.`,
      );
      continue;
    }
    if (tier !== "tier-g1") continue;
    tierG1Files.push(entry.path);
    if (isSuppressionJsonPath(entry.path)) continue;
    if (governanceTrusted) {
      controlledExceptions.push(`${entry.path}: governance tier`);
      continue;
    }
    const verdict = evaluateControlledException(entry, {
      repoRoot,
      baseSha: baseline.baseSha,
      taskKind: effectiveTaskKind,
    });
    if (verdict.status === "allowed") {
      controlledExceptions.push(`${entry.path}: ${verdict.detail}`);
      continue;
    }
    const detail =
      verdict.status === "denied"
        ? verdict.detail
        : "Tier G1 gate/config change requires governance approval or a scoped tightening exception.";
    if (untrustedPush) {
      stagingAuditWarnings.push(
        `STAGING_TIER_G1_AUDIT ${entry.path}: ${detail} (push events never trust commit trailers or env task kind; merge only through a CODEOWNERS-approved governance PR).`,
      );
      continue;
    }
    const instruction =
      mode === "local"
        ? " Run locally with: INKADE_TASK_KIND=governance bun run check:protected-paths"
        : " Requires governance label + CODEOWNERS APPROVED review (local: INKADE_TASK_KIND=governance bun run check:protected-paths).";
    violations.push(`[Tier G1] ${entry.path}: ${detail}${instruction}`);
  }

  if (taskResolution.kind === "refactor" && mode !== "push") {
    violations.push(...auditRefactorAssertions(repoRoot, baseline.baseSha, entries));
  }
  if (taskResolution.kind === "coverage" && mode !== "push") {
    violations.push(...auditCoverageProductionChanges(entries));
  }

  return buildResult(
    violations.length === 0,
    violations,
    changedFiles,
    tierG1Files,
    tierG2Files,
    controlledExceptions,
    stagingAuditWarnings,
  );
}

export interface ProtectedPathsCliOptions {
  readonly baseRef?: string | undefined;
  readonly requireDistinctBase: boolean;
  readonly ciAuto: boolean;
  readonly json: boolean;
}

export type ProtectedPathsCliParseResult =
  | { readonly ok: true; readonly options: ProtectedPathsCliOptions }
  | { readonly ok: false; readonly error: string };

export function parseProtectedPathsCli(
  argv: readonly string[],
): ProtectedPathsCliParseResult {
  let baseRef: string | undefined;
  let requireDistinctBase = false;
  let ciAuto = false;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const rawArg = argv[index];
    const arg = rawArg === undefined ? "" : rawArg;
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

function main(): void {
  const parsed = parseProtectedPathsCli(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`[check:protected-paths] ${parsed.error}`);
    process.exit(1);
  }
  const options = parsed.options;
  const result = auditProtectedPaths(REPO_ROOT, {
    baseRef: options.baseRef,
    ciAuto: options.ciAuto,
    requireDistinctBase: options.requireDistinctBase,
  });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const warning of result.stagingAuditWarnings) {
      console.warn(`[check:protected-paths] WARN ${warning}`);
    }
    if (result.downgradedFromGovernance) {
      console.warn(
        "[check:protected-paths] governance declared but missing governance label or CODEOWNERS APPROVED review; downgraded to feature.",
      );
    }
    if (result.passed) {
      console.log(
        `[check:protected-paths] PASS (mode=${result.mode}, taskKind=${result.taskKind}, changed=${result.changedFiles.length}, tierG1=${result.tierG1Files.length}, tierG2=${result.tierG2Files.length}, controlled=${result.controlledExceptions.length}, stagingAuditWarnings=${result.stagingAuditWarnings.length}).`,
      );
    }
  }
  if (!result.passed) {
    console.error(
      `[check:protected-paths] FAIL (${result.violations.length} violation(s)):`,
    );
    for (const violation of result.violations) {
      console.error(`  - ${violation}`);
    }
    if (result.mode === "local" && result.taskKind !== "governance") {
      console.error(
        "[check:protected-paths] To authorize Tier G1 governance edits locally, run: INKADE_TASK_KIND=governance bun run check:protected-paths",
      );
    }
    process.exit(1);
  }
}

if (import.meta.main) main();
