import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TEST_FILE_SUFFIX_RE, walkFiles } from "./lib/fs-walk.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

export type TestHygieneRule =
  | "no-archaeology-test-name"
  | "no-e2e-wait-for-timeout"
  | "no-bun-e-subprocess-test"
  | "no-skipped-or-focused-tests";

export interface TestHygieneViolation {
  readonly rule: TestHygieneRule;
  readonly file: string;
  readonly detail: string;
}

const ARCHAEOLOGY_TEST_NAME_RE =
  /(?:^|\/)(?:(?:pr|phase|w)\d+[a-z]?[-_].*|hygiene[-_].*|.*-v\d+)\.(?:test|spec)\.tsx?$/i;

const E2E_WAIT_FOR_TIMEOUT_RE = /\bwaitForTimeout\s*\(/;
const SKIPPED_OR_FOCUSED_TEST_RE =
  /\b(?:test|it|describe)\s*\.\s*(?:(?:concurrent|sequential)\s*\.\s*)?(?:skipIf|onlyIf|failIf|skip|only|todo)\b/;

function stripLineAndBlockComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}
const BUN_E_SUBPROCESS_RE = /Bun\.spawnSync\s*\(\s*\[\s*["']bun["']\s*,\s*["']-e["']/;
function stripCommentsAndStrings(code: string): string {
  return stripLineAndBlockComments(code)
    .replace(/`(?:\\.|[^`\\])*`/gs, '""')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, '""');
}

/**
 * Audits workspace test naming and anti-pattern regressions across `packages/`, `apps/`,
 * `scripts/`, and `e2e/` so fixed test-hygiene invariants never regress.
 */
export function auditTestHygiene(rootDir = REPO_ROOT): TestHygieneViolation[] {
  const violations: TestHygieneViolation[] = [];
  const files = walkFiles(["packages", "apps", "scripts", "e2e"], {
    rootDir,
    extensions: [".ts", ".tsx"],
    filePattern: TEST_FILE_SUFFIX_RE,
    relativePaths: true,
  });

  for (const rel of files) {

    if (ARCHAEOLOGY_TEST_NAME_RE.test(rel)) {
      violations.push({
        rule: "no-archaeology-test-name",
        file: rel,
        detail:
          "Name test files by domain capability instead of historical PR/Phase/version numbers (prNN-*, phaseNN-*, *-vN).",
      });
    }

    const source = readFileSync(resolve(rootDir, rel), "utf8");
    const withoutComments = stripLineAndBlockComments(source);
    // bun -e detection needs the literal argument strings, so it scans comment-stripped source
    // while skip/only detection strips strings too to avoid false positives in documentation.
    const withoutCommentsOrStrings = stripCommentsAndStrings(source);

    if (rel.startsWith("e2e/") && E2E_WAIT_FOR_TIMEOUT_RE.test(withoutCommentsOrStrings)) {
      violations.push({
        rule: "no-e2e-wait-for-timeout",
        file: rel,
        detail:
          "E2E specs forbid page.waitForTimeout(...); use expect(locator), waitForResponse, expect.poll, waitForTwoFrames, or page.clock.",
      });
    }

    if (SKIPPED_OR_FOCUSED_TEST_RE.test(withoutCommentsOrStrings)) {
      violations.push({
        rule: "no-skipped-or-focused-tests",
        file: rel,
        detail:
          "Never commit test/it/describe .skip, .only, .todo, .skipIf, .onlyIf or .failIf (including .concurrent chains); fix the test or remove it instead of leaving a silent hole.",
      });
    }

    if (
      (rel.startsWith("apps/web/") || rel.startsWith("packages/editor/")) &&
      BUN_E_SUBPROCESS_RE.test(withoutComments)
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
  console.log(
    "[check:test-hygiene] PASS (0 archaeology names, 0 E2E waitForTimeout, 0 bun -e UI subprocesses, 0 skipped/focused tests).",
  );
}
