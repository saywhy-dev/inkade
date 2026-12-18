import { existsSync, readdirSync, statSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { resolve } from "node:path";
import {
  REPO_ROOT,
  reportAndExitIfFailed,
  runCommandStep,
  runParallelSteps,
  type CommandSpec,
} from "./lib/exec-parallel.ts";
import { walkFiles } from "./lib/fs-walk.ts";

const ESLINT_BIN = resolve(REPO_ROOT, "node_modules/eslint/bin/eslint.js");
const CACHE_LOCATION = resolve(REPO_ROOT, "node_modules/.cache/eslint/.eslintcache");
const ESLINT_CONFIG_PATHS = [
  resolve(REPO_ROOT, "eslint.config.mjs"),
  ...walkFiles("scripts/eslint-plugins", {
    rootDir: REPO_ROOT,
    extensions: [".ts", ".mjs"],
  }),
] as const;

function isLintCacheValid(): boolean {
  if (!existsSync(CACHE_LOCATION)) return false;
  try {
    const cacheMtime = statSync(CACHE_LOCATION).mtimeMs;
    return ESLINT_CONFIG_PATHS.every((p) => !existsSync(p) || cacheMtime >= statSync(p).mtimeMs);
  } catch {
    return false;
  }
}

const LINTABLE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;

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

const CORE_PACKAGE_SHARD = new Set([
  "ade-kit",
  "cli",
  "core",
  "db",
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

const LINTABLE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"] as const;

interface LintShard {
  readonly label: string;
  readonly targets: readonly string[];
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
 * Splits a full-repo uncached lint into independent OS processes so `typescript-eslint`
 * never accumulates all 16 workspace TS programs into a single V8 heap or 4 GB worker thread.
 * Every workspace and root-level lintable file/directory is discovered dynamically.
 */
function buildFullRepoLintShards(): readonly LintShard[] {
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

  const shards: LintShard[] = [
    { label: "packages-core", targets: packagesCore },
    { label: "packages-ui", targets: packagesUi },
    { label: "apps-web", targets: appsWeb },
    { label: "apps-server", targets: appsServer },
    { label: "apps-other+root", targets: [...appsOther, ...rootExtras] },
  ];
  return shards.filter((shard) => shard.targets.length > 0);
}

const rawArgs = process.argv.slice(2);
const useFastCache = rawArgs.includes("--fast");
const changedOnly = rawArgs.includes("--changed");
const passThrough = rawArgs.filter((arg) => arg !== "--fast" && arg !== "--changed");

if (!useFastCache && !changedOnly && passThrough.length === 0) {
  const shards = buildFullRepoLintShards();
  const maxConcurrency = resolveLintConcurrency();
  const startedAt = performance.now();
  const specs: readonly CommandSpec[] = shards.map((shard) => ({
    label: shard.label,
    cmd: ["node", "--max-old-space-size=8192", ESLINT_BIN, ...shard.targets],
  }));
  const results = await runParallelSteps(specs, { maxConcurrency });
  for (const result of results) {
    if (result.exitCode === 0 && result.stdout.trim()) {
      console.log(result.stdout.trimEnd());
    }
  }
  const totalSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  reportAndExitIfFailed(results, `[lint] completed ${shards.length} shards in ${totalSec}s`);
  process.exit(0);
}

let targets: readonly string[] = passThrough.length > 0 ? passThrough : ["."];
if (changedOnly) {
  targets = await listChangedFiles();
  if (targets.length === 0) {
    console.log("[lint:changed] 0 changed JS/TS files to lint.");
    process.exit(0);
  }
}

let concurrency = resolveLintConcurrency();
if (changedOnly && targets.length < 8) {
  concurrency = 1;
} else if (useFastCache && isLintCacheValid()) {
  concurrency = 1;
}

const cmd: string[] = [
  "node",
  "--max-old-space-size=8192",
  ESLINT_BIN,
];
if (concurrency > 1) {
  cmd.push("--concurrency", String(concurrency));
}
if (useFastCache) {
  cmd.push("--cache", "--cache-location", CACHE_LOCATION, "--cache-strategy", "content");
}
if (changedOnly) {
  cmd.push("--no-warn-ignored");
}
cmd.push(...targets);

const res = await runCommandStep({
  label: changedOnly ? `lint:changed (${targets.length} files)` : "lint",
  cmd,
  inheritOutput: true,
});
process.exit(res.exitCode);
