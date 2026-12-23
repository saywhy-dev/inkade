#!/usr/bin/env bun
/**
 * Production diff size budget gate.
 *
 * CI `--ci-auto` measures `baseSha...HEAD`; local mode measures `git diff HEAD` plus untracked
 * files (`git ls-files --others --exclude-standard`) using each new file's actual logic lines.
 * Tests, snapshots, locales, docs, suppressions, and `.github/` are excluded. Pull requests fail
 * closed above 60 production files or 1,500 net added logic lines unless governance is approved;
 * push events emit warnings + an audit summary without blocking serial development commits.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveTaskKindFromEnv } from "./check-protected-paths.ts";
import { resolveCiRatchetBaseRefFromEnv } from "./lib/ci-baseline.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import type { GovernanceMode, TaskKind } from "./lib/protected-paths.ts";
import { resolveCommitSha } from "./lib/ratchet-lock-helpers.ts";

export const MAX_PROD_FILES_WARN = 40;
export const MAX_PROD_FILES_FAIL = 60;
export const MAX_NET_PROD_LOGIC_LINES_FAIL = 1500;

const EXCLUDED_BUDGET_PATH_RES: readonly RegExp[] = [
  /\.(?:test|spec)\.[^/]+$/,
  /(?:^|\/)__tests__\//,
  /(?:^|\/)locales\//,
  /(?:^|\/)docs\//,
  /\.snap$/,
  /(?:^|\/)\.eslint-suppressions\//,
  /(?:^|\/)\.github\//,
];

export interface DiffBudgetAuditOptions {
  readonly baseRef?: string | undefined;
  readonly mode?: GovernanceMode | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly ciAuto?: boolean | undefined;
  readonly requireDistinctBase?: boolean | undefined;
}

export interface DiffBudgetFileStat {
  readonly path: string;
  readonly added: number;
  readonly deleted: number;
  readonly untracked: boolean;
}

export interface DiffBudgetAuditResult {
  readonly passed: boolean;
  readonly mode: GovernanceMode;
  readonly baseRef: string;
  readonly taskKind: TaskKind;
  readonly productionFileCount: number;
  readonly productionFiles: readonly string[];
  readonly addedLogicLines: number;
  readonly deletedLogicLines: number;
  readonly netLogicLines: number;
  readonly warnings: readonly string[];
  readonly violations: readonly string[];
  readonly summary: readonly string[];
}

interface BudgetBaseline {
  readonly baseSha: string | null;
  readonly baseLabel: string;
  readonly error?: string | undefined;
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  return "";
}

function runGit(repoRoot: string, args: readonly string[]): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
} {
  const proc = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  return {
    status: proc.status,
    stdout: asText(proc.stdout),
    stderr: asText(proc.stderr),
  };
}

function normalizeRelPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.?\//, "");
}

function modeFromEnv(env: Readonly<Record<string, string | undefined>>): GovernanceMode {
  const rawEvent = env.GITHUB_EVENT_NAME;
  let event = "";
  if (rawEvent !== undefined) event = rawEvent.trim();
  if (event === "pull_request") return "pull_request";
  if (event === "push") return "push";
  if (event.length > 0) return "other";
  return "local";
}

function resolveBaseline(
  repoRoot: string,
  options: DiffBudgetAuditOptions,
  env: Readonly<Record<string, string | undefined>>,
): BudgetBaseline {
  if (options.ciAuto) {
    const resolution = resolveCiRatchetBaseRefFromEnv(env, repoRoot);
    if (!resolution.ok) {
      return { baseSha: null, baseLabel: "ci", error: `CI baseline resolution failed: ${resolution.error}` };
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

export function isExcludedFromDiffBudget(relPath: string): boolean {
  const norm = normalizeRelPath(relPath);
  return EXCLUDED_BUDGET_PATH_RES.some((pattern) => pattern.test(norm));
}

/** Counts non-empty, non-comment logic lines for untracked new files. */
export function countLogicLines(text: string): number {
  let count = 0;
  let inBlockComment = false;
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (inBlockComment) {
      const endIndex = line.indexOf("*/");
      if (endIndex === -1) continue;
      inBlockComment = false;
      line = line.slice(endIndex + 2).trim();
      if (!line) continue;
    }
    if (line.startsWith("/*")) {
      const endIndex = line.indexOf("*/");
      if (endIndex === -1) {
        inBlockComment = true;
        continue;
      }
      line = line.slice(endIndex + 2).trim();
      if (!line) continue;
    }
    if (line.startsWith("//")) continue;
    count += 1;
  }
  return count;
}

interface NumstatRow {
  readonly path: string;
  readonly added: number;
  readonly deleted: number;
}

function parseNumstat(output: string): readonly NumstatRow[] {
  const rows: NumstatRow[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const addedRaw = parts[0];
    const deletedRaw = parts[1];
    if (addedRaw === undefined || deletedRaw === undefined) continue;
    const path = normalizeRelPath(parts.slice(2).join("\t"));
    if (!path) continue;
    const added = addedRaw === "-" ? 0 : Number.parseInt(addedRaw, 10);
    const deleted = deletedRaw === "-" ? 0 : Number.parseInt(deletedRaw, 10);
    rows.push({
      path,
      added: Number.isFinite(added) ? added : 0,
      deleted: Number.isFinite(deleted) ? deleted : 0,
    });
  }
  return rows;
}

function collectFileStats(
  repoRoot: string,
  baseSha: string,
  mode: GovernanceMode,
): { readonly stats: readonly DiffBudgetFileStat[]; readonly error?: string | undefined } {
  const diffArgs =
    mode === "local"
      ? ["diff", "--numstat", "--no-renames", baseSha]
      : ["diff", "--numstat", "--no-renames", `${baseSha}...HEAD`];
  const diff = runGit(repoRoot, diffArgs);
  if (diff.status !== 0) {
    return {
      stats: [],
      error: `git diff could not produce numstat: ${diff.stderr.trim() || "unknown error"}`,
    };
  }
  const stats = new Map<string, DiffBudgetFileStat>();
  for (const row of parseNumstat(diff.stdout)) {
    if (isExcludedFromDiffBudget(row.path)) continue;
    stats.set(row.path, {
      path: row.path,
      added: row.added,
      deleted: row.deleted,
      untracked: false,
    });
  }
  if (mode === "local") {
    const untracked = runGit(repoRoot, ["ls-files", "--others", "--exclude-standard"]);
    if (untracked.status !== 0) {
      return {
        stats: [],
        error: `git ls-files could not collect untracked files: ${untracked.stderr.trim() || "unknown error"}`,
      };
    }
    for (const rawPath of untracked.stdout.split(/\r?\n/)) {
      const path = normalizeRelPath(rawPath.trim());
      if (!path || isExcludedFromDiffBudget(path)) continue;
      if (stats.has(path)) continue;
      const abs = resolve(repoRoot, path);
      if (!existsSync(abs)) continue;
      const lines = countLogicLines(readFileSync(abs, "utf8"));
      stats.set(path, { path, added: lines, deleted: 0, untracked: true });
    }
  }
  return { stats: [...stats.values()].sort((a, b) => a.path.localeCompare(b.path)) };
}

export function auditDiffBudget(
  repoRoot: string = REPO_ROOT,
  options: DiffBudgetAuditOptions = {},
): DiffBudgetAuditResult {
  const env = options.env ?? process.env;
  const mode = options.mode ?? (options.ciAuto ? modeFromEnv(env) : "local");
  const taskResolution = resolveTaskKindFromEnv(env, mode);
  const baseline = resolveBaseline(repoRoot, options, env);
  const buildResult = (
    passed: boolean,
    stats: readonly DiffBudgetFileStat[],
    warnings: readonly string[],
    violations: readonly string[],
    summary: readonly string[],
  ): DiffBudgetAuditResult => {
    const added = stats.reduce((sum, item) => sum + item.added, 0);
    const deleted = stats.reduce((sum, item) => sum + item.deleted, 0);
    return {
      passed,
      mode,
      baseRef: baseline.baseLabel,
      taskKind: taskResolution.kind,
      productionFileCount: stats.length,
      productionFiles: stats.map((item) => item.path),
      addedLogicLines: added,
      deletedLogicLines: deleted,
      netLogicLines: added - deleted,
      warnings,
      violations,
      summary,
    };
  };
  if (baseline.error || baseline.baseSha === null) {
    return buildResult(
      false,
      [],
      [],
      [`[diff-budget] ${baseline.error ?? "baseline resolution failed"}`],
      ["mode=" + mode + " base=" + baseline.baseLabel + " baseline-error"],
    );
  }
  const collected = collectFileStats(repoRoot, baseline.baseSha, mode);
  if (collected.error) {
    return buildResult(
      false,
      [],
      [],
      [`[diff-budget] ${collected.error}`],
      ["mode=" + mode + " base=" + baseline.baseLabel + " collection-error"],
    );
  }
  const stats = collected.stats;
  const productionFileCount = stats.length;
  const netLogicLines = stats.reduce((sum, item) => sum + item.added - item.deleted, 0);
  const addedLogicLines = stats.reduce((sum, item) => sum + item.added, 0);
  const deletedLogicLines = stats.reduce((sum, item) => sum + item.deleted, 0);
  const warnings: string[] = [];
  const violations: string[] = [];
  const summary = [
    `mode=${mode} base=${baseline.baseLabel} productionFiles=${productionFileCount} (warn>${MAX_PROD_FILES_WARN}, fail>${MAX_PROD_FILES_FAIL}) netLogicLines=${netLogicLines} (fail>${MAX_NET_PROD_LOGIC_LINES_FAIL}) added=${addedLogicLines} deleted=${deletedLogicLines}`,
  ];
  if (productionFileCount > MAX_PROD_FILES_WARN) {
    warnings.push(
      `production files ${productionFileCount} exceed warning budget ${MAX_PROD_FILES_WARN}.`,
    );
  }
  if (netLogicLines > MAX_NET_PROD_LOGIC_LINES_FAIL) {
    warnings.push(
      `net production logic lines ${netLogicLines} exceed fail budget ${MAX_NET_PROD_LOGIC_LINES_FAIL}.`,
    );
  }
  const overFileBudget = productionFileCount > MAX_PROD_FILES_FAIL;
  const overLineBudget = netLogicLines > MAX_NET_PROD_LOGIC_LINES_FAIL;

  if (mode === "push") {
    if (overFileBudget) {
      warnings.push(
        `production files ${productionFileCount} exceed pull_request hard budget ${MAX_PROD_FILES_FAIL}; push event emits warning + audit only.`,
      );
    }
    if (overLineBudget) {
      warnings.push(
        `net production logic lines ${netLogicLines} exceed pull_request hard budget ${MAX_NET_PROD_LOGIC_LINES_FAIL}; push event emits warning + audit only.`,
      );
    }
    return buildResult(true, stats, warnings, violations, summary);
  }

  if (taskResolution.kind === "governance") {
    if (overFileBudget || overLineBudget) {
      warnings.push("diff budget exceeded but governance approval trust signals allow this task.");
    }
    return buildResult(true, stats, warnings, violations, summary);
  }
  if (overFileBudget) {
    violations.push(
      `[diff-budget] production files ${productionFileCount} exceed hard budget ${MAX_PROD_FILES_FAIL} (warn at ${MAX_PROD_FILES_WARN}).`,
    );
  }
  if (overLineBudget) {
    violations.push(
      `[diff-budget] net production logic lines ${netLogicLines} exceed hard budget ${MAX_NET_PROD_LOGIC_LINES_FAIL}.`,
    );
  }
  return buildResult(violations.length === 0, stats, warnings, violations, summary);
}

export interface DiffBudgetCliOptions {
  readonly baseRef?: string | undefined;
  readonly requireDistinctBase: boolean;
  readonly ciAuto: boolean;
  readonly json: boolean;
}

export type DiffBudgetCliParseResult =
  | { readonly ok: true; readonly options: DiffBudgetCliOptions }
  | { readonly ok: false; readonly error: string };

export function parseDiffBudgetCli(argv: readonly string[]): DiffBudgetCliParseResult {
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
  const parsed = parseDiffBudgetCli(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`[check:diff-budget] ${parsed.error}`);
    process.exit(1);
  }
  const options = parsed.options;
  const result = auditDiffBudget(REPO_ROOT, {
    baseRef: options.baseRef,
    ciAuto: options.ciAuto,
    requireDistinctBase: options.requireDistinctBase,
  });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const warning of result.warnings) {
      console.warn(`[check:diff-budget] WARN ${warning}`);
    }
    if (result.passed) {
      console.log(`[check:diff-budget] PASS ${result.summary.join(" | ")}`);
    } else {
      console.error(`[check:diff-budget] FAIL ${result.summary.join(" | ")}`);
      for (const violation of result.violations) {
        console.error(`  - ${violation}`);
      }
    }
  }
  if (!result.passed) process.exit(1);
}

if (import.meta.main) main();
