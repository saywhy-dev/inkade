import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

export interface TestHygieneViolation {
  readonly rule: "no-archaeology-test-name" | "no-e2e-wait-for-timeout" | "no-bun-e-subprocess-test";
  readonly file: string;
  readonly detail: string;
}

const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".git",
  ".next",
  "coverage",
  "test-results",
  "playwright-report",
]);

const ARCHAEOLOGY_TEST_NAME_RE =
  /(?:^|\/)(?:(?:pr|phase)\d+[-_].*|.*-v\d+)\.(?:test|spec)\.tsx?$/i;

const E2E_WAIT_FOR_TIMEOUT_RE = /\bwaitForTimeout\s*\(/;
const BUN_E_SUBPROCESS_RE = /Bun\.spawnSync\s*\(\s*\[\s*["']bun["']\s*,\s*["']-e["']/;

function walkFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile() && /\.(?:test|spec)\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
}

function stripLineAndBlockComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/**
 * Audits workspace test naming and anti-pattern regressions across `packages/`, `apps/`,
 * `scripts/`, and `e2e/` so fixed test-hygiene invariants never regress.
 */
export function auditTestHygiene(rootDir = REPO_ROOT): TestHygieneViolation[] {
  const violations: TestHygieneViolation[] = [];
  const roots = ["packages", "apps", "scripts", "e2e"];
  const files: string[] = [];
  for (const r of roots) {
    walkFiles(resolve(rootDir, r), files);
  }
  files.sort();

  for (const absPath of files) {
    const rel = relative(rootDir, absPath).replace(/\\/g, "/");

    if (ARCHAEOLOGY_TEST_NAME_RE.test(rel)) {
      violations.push({
        rule: "no-archaeology-test-name",
        file: rel,
        detail:
          "Name test files by domain capability instead of historical PR/Phase/version numbers (prNN-*, phaseNN-*, *-vN).",
      });
    }

    const stripped = stripLineAndBlockComments(readFileSync(absPath, "utf8"));

    if (rel.startsWith("e2e/") && E2E_WAIT_FOR_TIMEOUT_RE.test(stripped)) {
      violations.push({
        rule: "no-e2e-wait-for-timeout",
        file: rel,
        detail:
          "E2E specs forbid page.waitForTimeout(...); use expect(locator), waitForResponse, expect.poll, waitForTwoFrames, or page.clock.",
      });
    }

    if (
      (rel.startsWith("apps/web/") || rel.startsWith("packages/editor/")) &&
      BUN_E_SUBPROCESS_RE.test(stripped)
    ) {
      violations.push({
        rule: "no-bun-e-subprocess-test",
        file: rel,
        detail:
          "Do not spawn inline `Bun.spawnSync(['bun', '-e', ...])` subprocesses for UI tests; use the shared DOM harness instead.",
      });
    }
  }

  return violations;
}

if (import.meta.main) {
  const violations = auditTestHygiene(REPO_ROOT);
  if (violations.length > 0) {
    console.error(`[check:test-hygiene] FAIL (${violations.length} violation(s)):`);
    for (const v of violations) {
      console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`);
    }
    process.exit(1);
  }
  console.log("[check:test-hygiene] PASS (0 archaeology names, 0 E2E waitForTimeout, 0 bun -e UI subprocesses).");
}
