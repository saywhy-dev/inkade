import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { resolve } from "node:path";
import {
  REPO_ROOT,
  runCommandStep,
  runParallelSteps,
  type CommandResult,
  type CommandSpec,
} from "./lib/exec-parallel.ts";
import { walkFiles } from "./lib/fs-walk.ts";

const ESLINT_BIN = resolve(REPO_ROOT, "node_modules/eslint/bin/eslint.js");
const CACHE_DIR = resolve(REPO_ROOT, "node_modules/.cache/eslint");
const SUPPRESSIONS_DIR = ".eslint-suppressions";
const LINTABLE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;
const LINTABLE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"] as const;

export const LINT_SHARD_LABELS = [
  "packages-core",
  "packages-ui",
  "apps-web",
  "apps-server",
  "apps-other-root",
] as const;

export type LintShardLabel = (typeof LINT_SHARD_LABELS)[number];

const CORE_PACKAGE_SHARD = new Set([
  "ade-kit",
  "cli",
  "client-runtime",
  "core",
  "db",
  "migration-core",
  "sdk",
  "sync-engine",
]);

const SKIP_ROOT_DIRS = new Set([
  ".git",
  "apps",
  "dist",
  "node_modules",
  "packages",
]);

const ESLINT_CONFIG_PATHS: readonly string[] = [
  resolve(REPO_ROOT, "eslint.config.mjs"),
  ...walkFiles("scripts/eslint-plugins", {
    rootDir: REPO_ROOT,
    extensions: [".ts", ".mjs"],
  }),
  ...LINT_SHARD_LABELS.map((label) => resolve(REPO_ROOT, getSuppressionsFileForShard(label))),
];

interface LintShard {
  readonly label: LintShardLabel;
  readonly targets: readonly string[];
}

function normalizeLintPath(input: string): string {
  const normalized = input.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return normalized.length === 0 ? "." : normalized;
}

export function getSuppressionsFileForShard(shardLabel: LintShardLabel): string {
  return `${SUPPRESSIONS_DIR}/${shardLabel}.json`;
}

export function resolveLintShardForPath(relPath: string): LintShardLabel {
  const normalized = normalizeLintPath(relPath);
  if (normalized.startsWith("packages/")) {
    const packageName = normalized.split("/")[1] ?? "";
    if (CORE_PACKAGE_SHARD.has(packageName)) return "packages-core";
    return "packages-ui";
  }
  if (normalized.startsWith("apps/")) {
    const appName = normalized.split("/")[1] ?? "";
    if (appName === "web") return "apps-web";
    if (appName === "server") return "apps-server";
  }
  return "apps-other-root";
}

function listSubdirs(relDir: string): readonly string[] {
  const full = resolve(REPO_ROOT, relDir);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * Splits a full-repo lint into five independent OS processes so `typescript-eslint`
 * never accumulates all workspace TS programs into a single V8 heap or worker thread.
 * Each shard owns a canonical `.eslint-suppressions/<shard>.json` baseline file.
 */
export function buildFullRepoLintShards(): readonly LintShard[] {
  const packageNames = listSubdirs("packages");
  const packagesCore = packageNames
    .filter((name) => CORE_PACKAGE_SHARD.has(name))
    .map((name) => `packages/${name}`);
  const packagesUi = packageNames
    .filter((name) => !CORE_PACKAGE_SHARD.has(name))
    .map((name) => `packages/${name}`);

  const appNames = listSubdirs("apps");
  const appsWeb = appNames.includes("web") ? ["apps/web"] : [];
  const appsServer = appNames.includes("server") ? ["apps/server"] : [];
  const appsOther = appNames
    .filter((name) => name !== "web" && name !== "server")
    .map((name) => `apps/${name}`);

  const rootExtras: string[] = [];
  for (const entry of readdirSync(REPO_ROOT, { withFileTypes: true })) {
    if (entry.isFile() && LINTABLE_EXT_RE.test(entry.name)) {
      rootExtras.push(entry.name);
    } else if (entry.isDirectory() && !SKIP_ROOT_DIRS.has(entry.name)) {
      const files = walkFiles(entry.name, {
        rootDir: REPO_ROOT,
        extensions: LINTABLE_EXTENSIONS,
      });
      if (files.length > 0) rootExtras.push(entry.name);
    }
  }
  rootExtras.sort();

  return [
    { label: "packages-core", targets: packagesCore },
    { label: "packages-ui", targets: packagesUi },
    { label: "apps-web", targets: appsWeb },
    { label: "apps-server", targets: appsServer },
    { label: "apps-other-root", targets: [...appsOther, ...rootExtras] },
  ];
}

/**
 * Routes explicit targets to their owning lint shard. `.` and cross-shard container
 * directories expand to the canonical targets of every shard they cover.
 */
export function groupPathsByLintShard(
  paths: readonly string[],
): ReadonlyMap<LintShardLabel, readonly string[]> {
  const grouped = new Map<LintShardLabel, string[]>();
  const addTarget = (label: LintShardLabel, target: string): void => {
    const existing = grouped.get(label);
    if (!existing) {
      grouped.set(label, [target]);
      return;
    }
    if (!existing.includes(target)) existing.push(target);
  };

  const expandCrossShardDir = (dir: string): boolean => {
    const prefix = `${dir}/`;
    let matched = false;
    for (const shard of buildFullRepoLintShards()) {
      for (const target of shard.targets) {
        if (target === dir || target.startsWith(prefix)) {
          addTarget(shard.label, target);
          matched = true;
        }
      }
    }
    return matched;
  };

  for (const rawPath of paths) {
    const normalized = normalizeLintPath(rawPath);
    if (normalized === ".") {
      for (const shard of buildFullRepoLintShards()) {
        for (const target of shard.targets) addTarget(shard.label, target);
      }
      continue;
    }
    if (normalized === "packages" || normalized === "apps") {
      if (expandCrossShardDir(normalized)) continue;
    }
    addTarget(resolveLintShardForPath(normalized), normalized);
  }

  const ordered = new Map<LintShardLabel, readonly string[]>();
  for (const label of LINT_SHARD_LABELS) {
    const targets = grouped.get(label);
    if (targets && targets.length > 0) ordered.set(label, targets);
  }
  return ordered;
}

function resolveLintConcurrency(): number {
  const override = process.env.INKADE_LINT_CONCURRENCY;
  if (override) {
    const parsed = Number.parseInt(override, 10);
    if (Number.isFinite(parsed) && parsed >= 1) return parsed;
  }
  const memGb = totalmem() / (1024 ** 3);
  const cpus = availableParallelism();
  if (memGb >= 12 && cpus >= 4) return 2;
  return 1;
}

async function listChangedFiles(): Promise<readonly string[]> {
  const [diffRes, untrackedRes] = await Promise.all([
    runCommandStep({ label: "git-diff", cmd: ["git", "diff", "--name-only", "HEAD"] }),
    runCommandStep({
      label: "git-untracked",
      cmd: ["git", "ls-files", "--others", "--exclude-standard"],
    }),
  ]);
  if (diffRes.exitCode !== 0 || untrackedRes.exitCode !== 0) {
    throw new Error(`Failed to list git changes:\n${diffRes.stderr}\n${untrackedRes.stderr}`);
  }
  const unique = new Set<string>();
  for (const line of `${diffRes.stdout}\n${untrackedRes.stdout}`.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !LINTABLE_EXT_RE.test(trimmed)) continue;
    if (existsSync(resolve(REPO_ROOT, trimmed))) {
      unique.add(trimmed);
    }
  }
  return [...unique];
}

function getCacheLocationForShard(shardLabel: LintShardLabel): string {
  return resolve(CACHE_DIR, `.eslintcache-${shardLabel}`);
}

function isLintCacheValid(cacheLocation: string): boolean {
  if (!existsSync(cacheLocation)) return false;
  const cacheMtime = statSync(cacheLocation).mtimeMs;
  for (const configPath of ESLINT_CONFIG_PATHS) {
    if (!existsSync(configPath)) continue;
    if (cacheMtime < statSync(configPath).mtimeMs) return false;
  }
  return true;
}

function prepareCacheForShard(shardLabel: LintShardLabel): string {
  const cacheLocation = getCacheLocationForShard(shardLabel);
  if (existsSync(cacheLocation) && !isLintCacheValid(cacheLocation)) {
    unlinkSync(cacheLocation);
  }
  return cacheLocation;
}

function appendFastCacheFlags(cmd: string[], shardLabel: LintShardLabel): void {
  const cacheLocation = prepareCacheForShard(shardLabel);
  cmd.push("--cache", "--cache-location", cacheLocation, "--cache-strategy", "content");
}

function buildNodeEslintCommand(): string[] {
  return ["node", "--max-old-space-size=8192", ESLINT_BIN];
}

function ensureSuppressionsFilesExist(labels: readonly LintShardLabel[]): boolean {
  const missing = labels.filter(
    (label) => !existsSync(resolve(REPO_ROOT, getSuppressionsFileForShard(label))),
  );
  if (missing.length === 0) return true;
  const fullShards = buildFullRepoLintShards();
  console.error("[lint] Missing ESLint suppressions baseline file(s):");
  for (const label of missing) {
    const relPath = getSuppressionsFileForShard(label);
    const shard = fullShards.find((entry) => entry.label === label);
    const targets = shard && shard.targets.length > 0 ? shard.targets.join(" ") : ".";
    console.error(`  - ${relPath}`);
    console.error(
      `    Initialize the baseline without --fix: node --max-old-space-size=8192 ${ESLINT_BIN} --suppressions-location ${relPath} --suppress-all ${targets}`,
    );
  }
  return false;
}

function reportShardResults(results: readonly CommandResult[], banner: string): void {
  console.log(banner);
  for (const result of results) {
    const status = result.exitCode === 0 ? "PASS" : `FAIL(${result.exitCode})`;
    console.log(`  [${status}] ${result.label} (${(result.durationMs / 1000).toFixed(2)}s)`);
  }
}

function printFailedResults(failed: readonly CommandResult[]): void {
  for (const result of failed) {
    console.error(`\n--- [${result.label}] exit=${result.exitCode} ---`);
    if (result.stdout.trim()) console.error(result.stdout.trimEnd());
    if (result.stderr.trim()) console.error(result.stderr.trimEnd());
    if (result.exitCode === 2 && result.stderr.includes("do not occur anymore")) {
      console.error(
        "[lint] Unused suppressions detected. Run `bun run lint:prune-suppressions` to tighten the baseline.",
      );
    }
  }
}

interface FullRunOptions {
  readonly fast: boolean;
  readonly pruneSuppressions: boolean;
  readonly extraFlags: readonly string[];
}

function buildFullShardCommand(shard: LintShard, options: FullRunOptions): string[] {
  const cmd = buildNodeEslintCommand();
  if (options.fast) appendFastCacheFlags(cmd, shard.label);
  cmd.push("--suppressions-location", getSuppressionsFileForShard(shard.label));
  if (options.pruneSuppressions) cmd.push("--prune-suppressions");
  const extraFlags = options.extraFlags.filter(
    (flag) => flag !== "--pass-on-unpruned-suppressions",
  );
  if (extraFlags.length > 0) cmd.push(...extraFlags);
  cmd.push(...shard.targets);
  return cmd;
}

async function runFullRepoLint(options: FullRunOptions): Promise<void> {
  const shards = buildFullRepoLintShards();
  if (!ensureSuppressionsFilesExist(shards.map((shard) => shard.label))) {
    process.exit(1);
  }
  const specs: readonly CommandSpec[] = shards.map((shard) => ({
    label: `lint:${shard.label}`,
    cmd: buildFullShardCommand(shard, options),
  }));
  const startedAt = performance.now();
  const results = await runParallelSteps(specs, { maxConcurrency: resolveLintConcurrency() });
  const totalSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  reportShardResults(results, `[lint] completed ${shards.length} shards in ${totalSec}s`);
  for (const result of results) {
    if (result.exitCode === 0 && result.stdout.trim()) console.log(result.stdout.trimEnd());
  }
  const failed = results.filter((result) => result.exitCode !== 0);
  if (failed.length === 0) process.exit(0);
  printFailedResults(failed);
  const exitCode = failed.some((result) => result.exitCode === 2) ? 2 : 1;
  process.exit(exitCode);
}

interface TargetedRunOptions {
  readonly fast: boolean;
  readonly changedOnly: boolean;
  readonly passThroughFlags: readonly string[];
  readonly targets: readonly string[];
}

function buildTargetedShardCommand(
  shardLabel: LintShardLabel,
  targets: readonly string[],
  options: TargetedRunOptions,
): string[] {
  const cmd = buildNodeEslintCommand();
  if (options.fast) appendFastCacheFlags(cmd, shardLabel);
  cmd.push("--suppressions-location", getSuppressionsFileForShard(shardLabel));
  if (options.changedOnly) cmd.push("--no-warn-ignored");
  if (!options.passThroughFlags.includes("--pass-on-unpruned-suppressions")) {
    cmd.push("--pass-on-unpruned-suppressions");
  }
  cmd.push(...options.passThroughFlags);
  cmd.push(...targets);
  return cmd;
}

function suppressionFileHasEntriesForTargets(
  shardLabel: LintShardLabel,
  targets: readonly string[],
): boolean {
  const suppressionPath = resolve(REPO_ROOT, getSuppressionsFileForShard(shardLabel));
  if (!existsSync(suppressionPath)) return false;
  const parsed: unknown = JSON.parse(readFileSync(suppressionPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  const keys = Object.keys(parsed);
  return keys.some((filePath) =>
    targets.some((target) => {
      const normalized = normalizeLintPath(target);
      if (normalized === ".") return true;
      return filePath === normalized || filePath.startsWith(`${normalized}/`);
    }),
  );
}

async function runTargetedLint(options: TargetedRunOptions): Promise<void> {
  const grouped = groupPathsByLintShard(options.targets);
  if (grouped.size === 0) {
    console.log("[lint] No lintable targets matched.");
    process.exit(0);
  }
  if (!ensureSuppressionsFilesExist([...grouped.keys()])) {
    process.exit(1);
  }
  const specs: CommandSpec[] = [];
  for (const [shardLabel, targets] of grouped) {
    specs.push({
      label: options.changedOnly ? `lint:changed:${shardLabel}` : `lint:${shardLabel}`,
      cmd: buildTargetedShardCommand(shardLabel, targets, options),
    });
  }
  const startedAt = performance.now();
  const results = await runParallelSteps(specs, { maxConcurrency: resolveLintConcurrency() });
  const totalSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  for (const result of results) {
    if (result.exitCode === 0 && result.stdout.trim()) console.log(result.stdout.trimEnd());
  }
  const failed = results.filter((result) => result.exitCode !== 0);
  if (failed.length > 0) {
    printFailedResults(failed);
    const exitCode = failed.some((result) => result.exitCode === 2) ? 2 : 1;
    process.exit(exitCode);
  }
  const hasSuppressionEntries = [...grouped].some(([shardLabel, targets]) =>
    suppressionFileHasEntriesForTargets(shardLabel, targets),
  );
  if (hasSuppressionEntries) {
    console.log(
      "[lint] If you reduced violations listed in .eslint-suppressions/, run `bun run lint:prune-suppressions` to prune the baseline.",
    );
  }
  console.log(
    `[lint] ${options.changedOnly ? "lint:changed" : "lint"} completed ${specs.length} shard group(s) in ${totalSec}s`,
  );
  process.exit(0);
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const useFastCache = rawArgs.includes("--fast");
  const changedOnly = rawArgs.includes("--changed");
  const pruneSuppressions = rawArgs.includes("--prune-suppressions");
  const passThroughFlags: string[] = [];
  const explicitPaths: string[] = [];
  let afterSeparator = false;
  for (const arg of rawArgs) {
    if (!afterSeparator && arg === "--") {
      afterSeparator = true;
      continue;
    }
    if (arg === "--fast" || arg === "--changed" || arg === "--prune-suppressions") continue;
    if (!afterSeparator && arg.startsWith("-")) {
      passThroughFlags.push(arg);
      continue;
    }
    explicitPaths.push(arg);
  }

  const useFullShards = pruneSuppressions || (!changedOnly && explicitPaths.length === 0);
  if (useFullShards) {
    await runFullRepoLint({ fast: useFastCache, pruneSuppressions, extraFlags: passThroughFlags });
    return;
  }

  let targets: readonly string[] = explicitPaths;
  if (changedOnly) {
    targets = await listChangedFiles();
    if (targets.length === 0) {
      console.log("[lint:changed] 0 changed JS/TS files to lint.");
      process.exit(0);
    }
  }
  await runTargetedLint({ fast: useFastCache, changedOnly, passThroughFlags, targets });
}

if (import.meta.main) {
  await main();
}
