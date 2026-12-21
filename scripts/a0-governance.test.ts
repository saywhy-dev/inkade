import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import {
  auditHealthRatchet,
  buildHealthReport,
  HEALTH_RATCHET_CEILINGS,
  MAX_DOT_CATCH_EMPTY,
} from "./check-code-health.ts";
import { auditRatchetLock, auditRatchetLockSnapshots, NEW_KEY_BUDGETS } from "./check-ratchet-lock.ts";
import { auditWebBundleBudget } from "./check-web-bundle-budget.ts";
import {
  CODE_SMELL_ALLOWLIST,
  computeCodeSmellNodeFingerprint,
  evaluateCodeSmellAllowlist,
} from "./lib/code-smell-allowlist.ts";
import { isCodeSmellSelfExcluded, measureCodeSmellFile } from "./lib/code-smell-metrics.ts";
import { classifyCodeSmellPath } from "./lib/code-smell-path-classification.ts";
import { auditMutationTargetCoverage } from "./lib/mutation-target-coverage.ts";
import { MAX_SYNC_WORKER_RAW_BYTES } from "./lib/web-bundle-chunks.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(root: string, relPath: string, content: string): void {
  const abs = join(root, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function initTempGitRepo(): {
  readonly root: string;
  readonly git: (args: readonly string[]) => string;
} {
  const root = createTempDir("inkade-a0-git-");
  const git = (args: readonly string[]): string => {
    const proc = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    if (proc.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${proc.stderr}`);
    }
    return proc.stdout.trim();
  };
  git(["init", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test"]);
  return { root, git };
}

function seedRatchetRepoBase(root: string, healthSrc: string, lockSrc: string): void {
  writeFile(root, "scripts/check-code-health.ts", healthSrc);
  writeFile(root, "scripts/check-ratchet-lock.ts", lockSrc);
  writeFile(
    root,
    "scripts/check-coverage-ratchet.ts",
    'export const DEFAULT_COVERAGE_THRESHOLDS = [\n  { prefix: "packages/core/src/", minLinePct: 85, minTrueSourceLinePct: 91, minInstrumentedFilePct: 100 },\n] as const;\n',
  );
  writeFile(
    root,
    "scripts/run-mutation-tests.ts",
    'export const DEFAULT_MUTATION_TARGETS = [\n  { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85 },\n] as const;\n',
  );
  writeFile(root, "scripts/check-mcp-ssot.ts", "export const MAX_MCP_TOOL_COUNT = 42;\n");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("A0 governance guards", () => {
  test("Wave 0d: worker-safe avoids ids.ts/zod and bundle budget blocks Zod markers or oversized workers", () => {
    const workerSafe = readFileSync(join(REPO_ROOT, "packages/core/src/worker-safe.ts"), "utf8");
    expect(workerSafe).toContain('export * from "./ids-pure.ts";');
    expect(workerSafe).not.toContain('"./ids.ts"');
    expect(workerSafe).not.toMatch(/\bzod\b/i);

    const dist = createTempDir("inkade-a0-dist-");
    writeFile(
      dist,
      "index.html",
      '<!doctype html><html><head><script type="module" src="/assets/index-abc.js"></script></head><body></body></html>',
    );
    writeFile(dist, "assets/index-abc.js", "console.log('ok');\n");
    writeFile(dist, "sw.js", 'precacheAndRoute([{"url":"index.html","revision":"1"}]);\n');
    writeFile(dist, "assets/sync-sqlite.worker-deadbeef.js", "export const err = 'ZodError';\n");

    const zodReport = auditWebBundleBudget(dist);
    expect(zodReport.ok).toBe(false);
    expect(zodReport.violations.some((v) => v.includes("Zod marker leaked into worker chunk"))).toBe(
      true,
    );

    writeFile(
      dist,
      "assets/sync-sqlite.worker-deadbeef.js",
      "x".repeat(MAX_SYNC_WORKER_RAW_BYTES + 1),
    );
    const sizeReport = auditWebBundleBudget(dist);
    expect(sizeReport.ok).toBe(false);
    expect(sizeReport.violations.some((v) => v.includes("exceeds hard guardrail"))).toBe(true);

    writeFile(dist, "assets/sync-sqlite.worker-deadbeef.js", "self.onmessage = () => {};\n");
    expect(auditWebBundleBudget(dist).ok).toBe(false); // missing the other worker
    writeFile(dist, "assets/wa-sqlite-worker-abc.js", 'import "./shared.mjs";');
    expect(auditWebBundleBudget(dist).ok).toBe(false); // dangling dependency
    writeFile(dist, "assets/shared.mjs", 'export * from "./wa-sqlite-worker-abc.js"; import("./lazy.js");');
    writeFile(dist, "assets/lazy.js", 'export const err = "ZodError";');
    expect(auditWebBundleBudget(dist).violations.join()).toContain("lazy.js");
    writeFile(dist, "assets/lazy.js", "x".repeat(256 * 1024));
    expect(auditWebBundleBudget(dist).violations.join()).toContain("closure");
    writeFile(dist, "assets/lazy.js", "import(name);");
    expect(auditWebBundleBudget(dist).ok).toBe(false);
    writeFile(dist, "assets/lazy.js", "export const ok = true;");
    expect(auditWebBundleBudget(dist).ok).toBe(true);
  });

  test("Wave 0c: mutation target coverage dry-run fails closed on unprotected source and exempts barrels", () => {
    const repo = createTempDir("inkade-a0-mut-");
    writeFile(repo, "apps/server/src/routes/v1/barrel.ts", 'export type { Foo } from "./foo.ts";\n');
    writeFile(repo, "apps/server/src/routes/v1/uncovered.ts", "export function f(x: number) { return x + 1; }\n");
    writeFile(repo, "apps/server/src/routes/v1/covered.ts", "export function g(x: number) { return x + 2; }\n");

    const report = auditMutationTargetCoverage({
      mutateFiles: [
        "apps/server/src/routes/v1/barrel.ts",
        "apps/server/src/routes/v1/uncovered.ts",
        "apps/server/src/routes/v1/covered.ts",
        "apps/web/src/components/Button.tsx",
      ],
      targets: [{ file: "apps/server/src/routes/v1/covered.ts" }],
      repoRoot: repo,
      isProtected: (rel) => rel.startsWith("apps/server/src/routes/v1/"),
      collectMutantCount: (_rel, src) => (src.includes("return") ? 1 : 0),
    });

    expect(report.passed).toBe(false);
    expect(report.covered).toEqual(["apps/server/src/routes/v1/covered.ts"]);
    expect(report.zeroMutantBarrels).toEqual(["apps/server/src/routes/v1/barrel.ts"]);
    expect(report.unprotected).toEqual(["apps/server/src/routes/v1/uncovered.ts"]);
  });

  test("Wave 0b: path classification, self-exclusion, AST collectors, and allowlist enforcement", () => {
    expect(classifyCodeSmellPath("packages/core/src/scope.ts")).toBe("domain");
    expect(classifyCodeSmellPath("apps/web/src/pages/HomePage.tsx")).toBe("display");
    expect(classifyCodeSmellPath("apps/web/src/lib/some-util.ts")).toBe("residual");
    expect(isCodeSmellSelfExcluded("scripts/lib/code-smell-metrics.ts")).toBe(true);
    expect(isCodeSmellSelfExcluded("scripts/check-code-smell-report.ts")).toBe(true);
    expect(isCodeSmellSelfExcluded("scripts/check-code-health.ts")).toBe(false);
    expect(CODE_SMELL_ALLOWLIST).toEqual([]);

    const sample = `
      export const safe = JSON.parse(raw) as unknown;
      export const unsafe = JSON.parse(raw) as { id: string };
      export const nested = a ? (b ? 1 : 2) : 3;
      export const jsxSep = ok ? <span title={small ? "s" : "l"} /> : <div />;
      export function catchLogged(x: () => void) {
        try { x(); } catch (err) { console.error(err); }
      }
      export function catchHandled(x: () => void) {
        try { x(); } catch (err) { console.error(err); return null; }
      }
    `;
    const m = measureCodeSmellFile("packages/core/src/sample.tsx", sample);
    expect(m.jsonParseAs).toHaveLength(1);
    expect(m.jsonParseAsUnknown).toBe(1);
    expect(m.nestedTernaries).toHaveLength(1);
    expect(m.loggedOnlyCatches).toHaveLength(1);

    const dotCatchSample = `
      void p.catch(() => {});
      void p.catch(() => undefined);
      void p.catch(() => null);
      void p.catch(() => void 0);
      void p.catch(() => []);
      void p.catch(() => ({}));
      void p.catch(() => 0);
      void p.catch(() => false);
      void p.catch(() => "");
      void p.catch(() => { return; });
      void p.catch(() => { return undefined; });
      void p.catch(() => { return null; });
      void p.catch(() => { return void 0; });
      void p.catch(() => { return []; });
      void p.catch(() => { return {}; });
      void p.catch(() => { return 0; });
      void p.catch(() => { return false; });
      void p.catch(() => { return ""; });
      void p.catch((err) => ignoreExpectedError(err, "reason"));
      void p.catch((err) => { logger.warn(err); });
      void p.catch(() => fallbackValue);
      void p.catch(() => [1]);
      void p.catch(() => ({ ok: false }));
      void p.catch(() => 1);
      void p.catch(() => true);
      void p.catch(() => "fallback");
      void p.catch(() => void sideEffect());
    `;
    const dotCatchMetrics = measureCodeSmellFile("packages/core/src/dot-catch.ts", dotCatchSample);
    expect(dotCatchMetrics.dotCatchEmpty).toBe(18);

    const fp = computeCodeSmellNodeFingerprint("jsonParseAs", "a.ts", "p", "JSON.parse(x) as Foo");
    expect(fp).toHaveLength(16);
    const expired = evaluateCodeSmellAllowlist(
      [
        {
          rule: "jsonParseAs",
          file: "a.ts",
          nodeFingerprint: fp,
          reason: "legacy boundary fixture",
          owner: "core",
          expiresOn: "2026-01-01",
        },
      ],
      [{ rule: "jsonParseAs", file: "a.ts", line: 1, nodeFingerprint: fp }],
      "2026-12-19",
    );
    expect(expired.violations.some((v) => v.includes("expired on 2026-01-01"))).toBe(true);

    const stale = evaluateCodeSmellAllowlist(
      [
        {
          rule: "jsonParseAs",
          file: "a.ts",
          nodeFingerprint: fp,
          reason: "unused entry check",
          owner: "core",
          expiresOn: "2027-12-31",
        },
      ],
      [],
      "2026-12-19",
    );
    expect(stale.violations.some((v) => v.includes("stale entry"))).toBe(true);

    const overBudget = evaluateCodeSmellAllowlist(
      [
        {
          rule: "jsonParseAs",
          file: "a.ts",
          nodeFingerprint: fp,
          reason: "budget check entry",
          owner: "core",
          expiresOn: "2027-12-31",
        },
      ],
      [{ rule: "jsonParseAs", file: "a.ts", line: 1, nodeFingerprint: fp }],
      "2026-12-19",
      { maxEntries: 0, maxHits: 0 },
    );
    expect(overBudget.violations.some((v) => v.includes("exceeds budget 0"))).toBe(true);
  });

  test("directives, logger arguments and exception identities follow syntax, not text matches", () => {
    const file = "packages/core/src/sample.ts";
    const measure = (s: string) => measureCodeSmellFile(file, s);
    expect(measure("// docs on eslint-disable\nconst x = 42;").eslintDisableDirectives).toBe(0);
    expect(measure("/* eslint-disable rule -- eslint-disable is necessary */").eslintDisableDirectives).toBe(1);
    expect(measure("try { work(); } catch (e) { logger.error(recover(e)); }").loggedOnlyCatches).toHaveLength(0);
    expect(measure("try { work(); } catch (e) { console.log(count++); }").loggedOnlyCatches).toHaveLength(0);
    const source = 'const a = raw ?? ""; const b = raw ?? "";';
    const hits = measure(source).fallbackHits;
    expect(hits[0]?.nodeFingerprint).not.toBe(hits[1]?.nodeFingerprint);
    expect(measure("\n// comment\n" + source).fallbackHits[0]?.nodeFingerprint).toBe(hits[0]?.nodeFingerprint);
    const fp = hits[0]?.nodeFingerprint;
    if (!fp) throw new Error("expected fallback");
    const entry = { rule: "domainFallbackHits", file, nodeFingerprint: fp, owner: "dev", reason: "test fixture", expiresOn: "2030-04-09" } as const;
    const finding = { ...entry, line: 1 };
    const ambiguous = evaluateCodeSmellAllowlist([entry], [finding, finding], "2030-01-01");
    expect(ambiguous.violations.join()).toContain("ambiguous");
    expect(ambiguous.hitsCount).toBe(0);
    const invalid = evaluateCodeSmellAllowlist([{ ...entry, expiresOn: "2030-02-30" }], [finding], "2030-01-01");
    expect(invalid.violations.join()).toContain("invalid expiresOn");
    expect(invalid.hitsCount).toBe(0);
  });

  test("coverage CLI distinguishes absent input from out-of-scope files", () => {
    const cli = (...args: string[]) => spawnSync(process.execPath,
      ["scripts/run-mutation-tests.ts", "--audit-target-coverage", ...args],
      { cwd: REPO_ROOT, encoding: "utf8", timeout: 5000 });
    expect(cli().status).toBe(2);
    expect(cli("--mutate", ",,").status).toBe(2);
    expect(cli("--mutate=").status).toBe(2);
    expect(cli("--mutate", "--json").status).toBe(2);
    expect(cli("--mutate", "../packages/core/src/scope.ts").status).toBe(2);
    expect(cli("--audit-all-protected").status).toBe(2);
    expect(cli("--mutate", "packages/core/src/worker-safe.ts").stdout).toContain("N/A");
    const out = cli("--mutate", "packages/core/src/worker-safe.ts", "--json");
    expect(out.status).toBe(0);
    expect(JSON.parse(out.stdout)).toMatchObject({ status: "not-applicable", checked: [], passed: null });
    const covered = cli("--mutate", "./packages/core/src/scope.ts,", "--json");
    expect(covered.status).toBe(0);
    expect(JSON.parse(covered.stdout)).toMatchObject({ status: "covered", checked: ["packages/core/src/scope.ts"] });
    expect(cli("--mutate", "packages/core/src/sync/not-registered.ts").status).toBe(1);
  }, 15_000);

  test("Wave 0b: adding an eslint-disable directive trips auditHealthRatchet", () => {
    const repo = createTempDir("inkade-a0-eslint-");
    writeFile(
      repo,
      "packages/core/src/clean.ts",
      "// eslint-disable-next-line no-console\nexport const v = 1;\n",
    );
    const report = buildHealthReport(repo);
    expect(report.eslintDisableDirectives).toBe(1);
    const audit = auditHealthRatchet(report, { ...HEALTH_RATCHET_CEILINGS, eslintDisableDirectives: 0 });
    expect(audit.passed).toBe(false);
    expect(audit.ratchetDiagnostics.some((d) => d.includes("eslintDisableDirectives=1"))).toBe(true);
  });

  test("Slice 4B: MAX_DOT_CATCH_EMPTY enforces a zero-slack monotonic cap independently of frozen NEW_KEY_BUDGETS", () => {
    const repo = createTempDir("inkade-a0-dotcatch-");
    writeFile(
      repo,
      "packages/core/src/dot-catch-over.ts",
      Array.from({ length: MAX_DOT_CATCH_EMPTY + 1 }, () => "void Promise.resolve().catch(() => []);").join("\n") + "\n",
    );
    const report = buildHealthReport(repo);
    expect(report.dotCatchEmpty).toBe(MAX_DOT_CATCH_EMPTY + 1);
    const audit = auditHealthRatchet(report);
    expect(audit.passed).toBe(false);
    expect(
      audit.ratchetDiagnostics.some((d) => d.includes(`dotCatchEmpty=${MAX_DOT_CATCH_EMPTY + 1}`)),
    ).toBe(true);

    const baseHealth = `export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0 } as const;\nexport const MAX_DOT_CATCH_EMPTY = ${MAX_DOT_CATCH_EMPTY};\n`;
    const relaxed = auditRatchetLockSnapshots(
      { health: baseHealth },
      { health: baseHealth.replace(`= ${MAX_DOT_CATCH_EMPTY}`, `= ${MAX_DOT_CATCH_EMPTY + 1}`) },
      "base",
    );
    expect(relaxed.passed).toBe(false);
    expect(relaxed.violations.some((v) => v.includes("MAX_DOT_CATCH_EMPTY"))).toBe(true);
  });

  test("history checks both parents, excluding unrelated target commits, and rejects unknown keys", () => {
    const { root, git } = initTempGitRepo();
    const health = "scripts/check-code-health.ts";
    const lock = "scripts/check-ratchet-lock.ts";
    const intro = "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, jsonParseAs: 43 };";
    const budgets = "export const NEW_KEY_BUDGETS = { jsonParseAs: 43 };";
    const commit = (name: string) => { git(["add", "."]); git(["commit", "-m", name]); };
    seedRatchetRepoBase(root, "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0 };", "export {};");
    commit("base");
    git(["branch", "feature"]);
    writeFile(root, "README.md", "unrelated");
    commit("advance base");
    git(["branch", "target"]);
    git(["switch", "feature"]);
    writeFile(root, lock, budgets);
    commit("budget anchor");
    const anchor = git(["rev-parse", "HEAD"]);
    const check = (ref = anchor) => auditRatchetLock(root, "target", { newKeyBudgetRef: ref });
    writeFile(root, health, intro);
    commit("introduce");
    expect(check().passed).toBe(true);
    expect(check("target").passed).toBe(false);
    expect(check("missing").passed).toBe(false);
    writeFile(root, lock, budgets.replace("43", "999999"));
    writeFile(root, health, intro.replace("43", "999999"));
    commit("spike");
    expect(auditRatchetLock(root, "target").passed).toBe(false);
    writeFile(root, health, intro);
    writeFile(root, lock, budgets);
    commit("restore");
    git(["switch", "main"]);
    git(["merge", "--no-ff", "-m", "synthetic merge", "feature"]);
    expect(check().violations.join()).toContain("history:");
    git(["switch", "-c", "good", anchor]);
    writeFile(root, health, intro);
    commit("clean change");
    git(["switch", "target"]);
    git(["merge", "--no-ff", "-m", "clean merge", "good"]);
    expect(check().violations).toEqual([]);
    const shallow = createTempDir("inkade-shallow-");
    git(["clone", "--no-tags", "--depth=3", pathToFileURL(root).href, shallow]);
    const partial = auditRatchetLock(shallow, "HEAD", { newKeyBudgetRef: anchor });
    expect(partial.violations.join()).toContain("complete git history");
    writeFile(root, health, intro.replace("43", "43, extra: 999999"));
    expect(check().violations.join()).toContain("extra");
    writeFile(root, lock, budgets.replace("43", "43, extra: 999999"));
    expect(check().violations.join()).toContain("extra");
    writeFile(root, lock, budgets);
    writeFile(root, health, "export const HEALTH_RATCHET_CEILINGS = factory();");
    commit("dynamic");
    git(["rm", lock]);
    commit("missing");
    writeFile(root, health, intro);
    writeFile(root, lock, budgets);
    commit("put back");
    const badHistory = check().violations.join();
    expect(badHistory).toContain("HEALTH_RATCHET_CEILINGS");
    expect(badHistory).toContain("NEW_KEY_BUDGETS");
  }, 15_000);

  test("Wave 0-prep: NEW_KEY_BUDGETS tag lock rejects inflated intro, ceiling-only, budget-only, both, and intermediate spike", () => {
    expect(HEALTH_RATCHET_CEILINGS.jsonParseAs).toBeLessThanOrEqual(NEW_KEY_BUDGETS.jsonParseAs);

    const { root, git } = initTempGitRepo();
    const baseHealth =
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 10 } as const;\n";
    const baseLock = "export const NEW_KEY_BUDGETS = { jsonParseAs: 43 } as const;\n";
    seedRatchetRepoBase(root, baseHealth, baseLock);
    git(["add", "."]);
    git(["commit", "-m", "w0-prep"]);
    git(["tag", "code-smell-w0-budgets"]);

    // 1) Valid intro <= frozen tag budget passes.
    writeFile(
      root,
      "scripts/check-code-health.ts",
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 10, jsonParseAs: 43 } as const;\n",
    );
    expect(
      auditRatchetLock(root, "code-smell-w0-budgets", { newKeyBudgetRef: "code-smell-w0-budgets" })
        .passed,
    ).toBe(true);

    // 2) Raising ceiling only above tag budget fails.
    writeFile(
      root,
      "scripts/check-code-health.ts",
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 10, jsonParseAs: 999999 } as const;\n",
    );
    const ceilingOnly = auditRatchetLock(root, "code-smell-w0-budgets", {
      newKeyBudgetRef: "code-smell-w0-budgets",
    });
    expect(ceilingOnly.passed).toBe(false);
    expect(ceilingOnly.violations.some((v) => v.includes("exceeds frozen NEW_KEY_BUDGETS.jsonParseAs"))).toBe(true);

    // 3) Raising budget only fails.
    writeFile(root, "scripts/check-code-health.ts", baseHealth);
    writeFile(
      root,
      "scripts/check-ratchet-lock.ts",
      "export const NEW_KEY_BUDGETS = { jsonParseAs: 999999 } as const;\n",
    );
    const budgetOnly = auditRatchetLock(root, "code-smell-w0-budgets", {
      newKeyBudgetRef: "code-smell-w0-budgets",
    });
    expect(budgetOnly.passed).toBe(false);
    expect(budgetOnly.violations.some((v) => v.includes("NEW_KEY_BUDGETS.jsonParseAs increased"))).toBe(true);

    // 4) Raising both ceiling and budget together fails.
    writeFile(
      root,
      "scripts/check-code-health.ts",
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 10, jsonParseAs: 999999 } as const;\n",
    );
    const bothRaised = auditRatchetLock(root, "code-smell-w0-budgets", {
      newKeyBudgetRef: "code-smell-w0-budgets",
    });
    expect(bothRaised.passed).toBe(false);
    expect(bothRaised.violations.length).toBeGreaterThanOrEqual(2);

    // 5) Intermediate commit inflates then later commit lowers -> caught by the history walk.
    git(["add", "."]);
    git(["commit", "-m", "inflated-intermediate"]);
    writeFile(
      root,
      "scripts/check-code-health.ts",
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 10, jsonParseAs: 40 } as const;\n",
    );
    writeFile(root, "scripts/check-ratchet-lock.ts", baseLock);
    git(["add", "."]);
    git(["commit", "-m", "lowered-back"]);
    const historyCheck = auditRatchetLock(root, "code-smell-w0-budgets", {
      newKeyBudgetRef: "code-smell-w0-budgets",
    });
    expect(historyCheck.passed).toBe(false);
    expect(historyCheck.violations.some((v) => v.includes("history:"))).toBe(true);
  });
});
