import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { resolveCiRatchetBaseRef, resolveCiRatchetBaseRefFromEnv } from "./check-ratchet-lock.ts";
import { normalizePosixPath, TEST_FILE_SUFFIX_RE } from "./lib/fs-walk.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

export type TestHygieneRule = "no-archaeology-test-name";

export interface TestHygieneViolation {
  readonly rule: TestHygieneRule;
  readonly file: string;
  readonly detail: string;
}

export interface TestHygieneOptions {
  /** Explicit repo-relative newly added file list (used by tests and targeted CI runs). */
  readonly addedFiles?: readonly string[];
  /** Optional git base ref to include committed additions in `<baseRef>...HEAD`. */
  readonly baseRef?: string;
}

const ARCHAEOLOGY_TEST_NAME_RE =
  /(?:^|\/)(?:(?:pr|phase|w)\d+[a-z]?[-_].*|hygiene[-_].*|.*-v\d+)\.(?:test|spec)\.tsx?$/i;

const TEST_ROOT_PREFIX_RE = /^(?:packages|apps|scripts|e2e)\//;

function runGitFileList(rootDir: string, args: readonly string[]): string[] {
  const res = spawnSync("git", args, { cwd: rootDir, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed in ${rootDir}: ${(res.stderr || res.stdout).trim()}`,
    );
  }
  return res.stdout
    .split("\0")
    .map((entry) => normalizePosixPath(entry.trim()))
    .filter((entry) => entry.length > 0);
}

function collectAddedFilesFromGit(rootDir: string, baseRef?: string): string[] {
  if (!existsSync(resolve(rootDir, ".git"))) {
    return [];
  }
  const added = new Set<string>();
  for (const file of runGitFileList(rootDir, ["diff", "--name-only", "-M", "-z", "--diff-filter=AR", "HEAD"])) {
    added.add(file);
  }
  if (baseRef) {
    for (const file of runGitFileList(rootDir, ["diff", "--name-only", "-M", "-z", "--diff-filter=AR", `${baseRef}...HEAD`])) {
      added.add(file);
    }
  }
  for (const file of runGitFileList(rootDir, ["ls-files", "--others", "--exclude-standard", "-z"])) {
    added.add(file);
  }
  return [...added].sort();
}

/**
 * Audits newly added workspace test filenames across `packages/`, `apps/`, `scripts/`, and `e2e/`
 * so historical PR/Phase/version filenames (`prNN-*`, `phaseNN-*`, `wN-*`, `hygiene-*`, `*-vN`)
 * cannot be introduced on new test files.
 *
 * AST checks for skipped/focused tests, E2E `waitForTimeout`, and `bun -e` UI subprocesses are
 * enforced by ESLint (`inkade-arch/no-skipped-or-focused-tests` and `no-restricted-syntax` in
 * `eslint.config.mjs`) to eliminate duplicate AST scans.
 */
export function auditTestHygiene(
  rootDir = REPO_ROOT,
  options: TestHygieneOptions = {},
): TestHygieneViolation[] {
  const candidates = options.addedFiles
    ? [...new Set(options.addedFiles.map((f) => normalizePosixPath(f)))].sort()
    : collectAddedFilesFromGit(rootDir, options.baseRef);

  const violations: TestHygieneViolation[] = [];
  for (const rel of candidates) {
    if (!TEST_ROOT_PREFIX_RE.test(rel)) continue;
    if (!TEST_FILE_SUFFIX_RE.test(rel) || !/\.tsx?$/.test(rel)) continue;
    if (ARCHAEOLOGY_TEST_NAME_RE.test(rel)) {
      violations.push({
        rule: "no-archaeology-test-name",
        file: rel,
        detail:
          "Name newly added test files by domain capability instead of historical PR/Phase/version numbers (prNN-*, phaseNN-*, wN-*, hygiene-*, *-vN).",
      });
    }
  }
  return violations;
}

export interface TestHygieneCliOptions {
  readonly baseRef?: string | undefined;
  readonly ciAuto: boolean;
}

export function resolveTestHygieneBaseRefFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  repoRoot: string = REPO_ROOT,
): { readonly ok: true; readonly baseRef: string } | { readonly ok: false; readonly error: string } {
  const eventName = env.GITHUB_EVENT_NAME?.trim() ?? "";
  if (eventName.length > 0) {
    const resolved = resolveCiRatchetBaseRefFromEnv(env, repoRoot);
    return resolved.ok ? { ok: true, baseRef: resolved.baseSha } : resolved;
  }
  const baseBranch = env.GITHUB_BASE_REF?.trim();
  if (baseBranch) {
    const resolved = resolveCiRatchetBaseRef(
      { eventName: "pull_request", baseRef: baseBranch },
      {
        resolveCommit: (ref) => {
          const proc = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
            cwd: repoRoot,
            encoding: "utf8",
          });
          return proc.status === 0 ? proc.stdout.trim() || null : null;
        },
        mergeBase: (left, right) => {
          const proc = spawnSync("git", ["merge-base", left, right], {
            cwd: repoRoot,
            encoding: "utf8",
          });
          return proc.status === 0 ? proc.stdout.trim() || null : null;
        },
        fetch: () => false,
        isShallow: () => false,
      },
    );
    return resolved.ok ? { ok: true, baseRef: resolved.baseSha } : resolved;
  }
  const beforeSha = env.GITHUB_EVENT_BEFORE?.trim();
  if (beforeSha && !/^0+$/.test(beforeSha)) {
    const proc = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${beforeSha}^{commit}`], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (proc.status === 0 && proc.stdout.trim()) {
      return { ok: true, baseRef: proc.stdout.trim() };
    }
    return { ok: false, error: `GITHUB_EVENT_BEFORE "${beforeSha}" could not be resolved to a commit.` };
  }
  const headParent = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD~1^{commit}"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (headParent.status === 0 && headParent.stdout.trim()) {
    return { ok: true, baseRef: headParent.stdout.trim() };
  }
  return {
    ok: false,
    error: "Could not resolve CI base ref (no GITHUB_EVENT_NAME, GITHUB_BASE_REF, GITHUB_EVENT_BEFORE, or HEAD~1).",
  };
}

function parseCliArgs(argv: readonly string[]): TestHygieneCliOptions {
  let baseRef: string | undefined;
  let ciAuto = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--ci-auto") {
      ciAuto = true;
    } else if (arg === "--base-ref") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("--base-ref requires a git ref argument");
      }
      baseRef = next;
      i += 1;
    } else if (arg?.startsWith("--base-ref=")) {
      const value = arg.slice("--base-ref=".length).trim();
      if (!value) throw new Error("--base-ref= requires a non-empty git ref");
      baseRef = value;
    }
  }
  return { baseRef, ciAuto };
}

if (import.meta.main) {
  const cli = parseCliArgs(process.argv.slice(2));
  let baseRef = cli.baseRef;
  if (!baseRef && cli.ciAuto) {
    const resolved = resolveTestHygieneBaseRefFromEnv(process.env, REPO_ROOT);
    if (!resolved.ok) {
      console.error(`[check:test-hygiene] CI baseline resolution failed: ${resolved.error}`);
      process.exit(1);
    }
    baseRef = resolved.baseRef;
  }
  const violations = auditTestHygiene(REPO_ROOT, baseRef ? { baseRef } : {});
  if (violations.length > 0) {
    console.error(`[check:test-hygiene] FAIL (${violations.length} violation(s)):`);
    for (const v of violations) {
      console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`);
    }
    process.exit(1);
  }
  console.log(
    `[check:test-hygiene] PASS (0 archaeology names among newly added/renamed test files${baseRef ? ` against ${baseRef.slice(0, 12)}` : ""}; skip/only/waitForTimeout/bun-e enforced in ESLint).`,
  );
}
