import { existsSync, statSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { resolve } from "node:path";
import { REPO_ROOT, runCommandStep } from "./lib/exec-parallel.ts";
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
  if (memGb >= 24 && cpus >= 8) return 4;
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

const rawArgs = process.argv.slice(2);
const useFastCache = rawArgs.includes("--fast");
const changedOnly = rawArgs.includes("--changed");
const passThrough = rawArgs.filter((arg) => arg !== "--fast" && arg !== "--changed");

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
  `--max-old-space-size=${concurrency > 1 ? 4096 : 8192}`,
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
