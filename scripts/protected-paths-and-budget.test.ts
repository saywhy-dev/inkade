import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  auditDiffBudget,
  countLogicLines,
  isExcludedFromDiffBudget,
  MAX_NET_PROD_LOGIC_LINES_FAIL,
  MAX_PROD_FILES_FAIL,
  MAX_PROD_FILES_WARN,
  parseDiffBudgetCli,
} from "./check-diff-budget.ts";
import {
  auditProtectedPaths,
  parseProtectedPathsCli,
  resolveTaskKindFromEnv,
  TASK_KINDS,
} from "./check-protected-paths.ts";
import { auditRatchetLockSnapshots } from "./check-ratchet-lock.ts";
import {
  DOMAIN_FIELD_NAMES,
  EXCLUDED_DOMAIN_LITERAL_DIRS,
  EXCLUDED_DOMAIN_LITERAL_FILES,
} from "./lib/domain-literal-analysis.ts";
import {
  TIER_G1_EXACT_FILES,
  TIER_G1_PREFIXES,
  TIER_G2_EXACT_FILES,
  classifyProtectedPath,
} from "./lib/protected-paths.ts";
import {
  auditGateConfigFileRegistry,
  lockRegistryEntriesMonotonic,
  lockStringListSuperset,
} from "./lib/ratchet-config-lock.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface TempRepo {
  readonly repo: string;
  readonly git: (args: readonly string[]) => string;
  readonly baseSha: string;
}

function writeRepoFile(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function createRepo(files: Readonly<Record<string, string>>): TempRepo {
  const repo = mkdtempSync(join(tmpdir(), "inkade-g1-"));
  tempDirs.push(repo);
  const git = (args: readonly string[]): string => {
    const proc = spawnSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
    if (proc.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${proc.stderr}`);
    }
    return proc.stdout.trim();
  };
  git(["init", "-b", "main"]);
  for (const [relPath, content] of Object.entries(files)) {
    writeRepoFile(repo, relPath, content);
  }
  git(["add", "-A"]);
  git(["commit", "-m", "base"]);
  const baseSha = git(["rev-parse", "HEAD"]);
  return { repo, git, baseSha };
}

function commitAll(temp: TempRepo, message: string): string {
  temp.git(["add", "-A"]);
  temp.git(["commit", "-m", message]);
  return temp.git(["rev-parse", "HEAD"]);
}

describe("protected paths and diff budget", () => {
  test("Tier G1 blocking, local governance instruction, PR approvals, and push audit warnings", () => {
    const temp = createRepo({ "eslint.config.mjs": "export default [];\n" });
    writeRepoFile(temp.repo, "eslint.config.mjs", "export default [{ rules: {} }];\n");
    commitAll(temp, "tier g1 change");

    const localFeature = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: {},
    });
    expect(localFeature.passed).toBe(false);
    expect(localFeature.tierG1Files).toContain("eslint.config.mjs");
    expect(
      localFeature.violations.some(
        (v) =>
          v.includes("[Tier G1] eslint.config.mjs") &&
          v.includes("INKADE_TASK_KIND=governance bun run check:protected-paths"),
      ),
    ).toBe(true);

    const localGovernance = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: { INKADE_TASK_KIND: "governance" },
    });
    expect(localGovernance.passed).toBe(true);

    const prDowngraded = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      mode: "pull_request",
      env: { INKADE_TASK_KIND: "governance" },
    });
    expect(prDowngraded.taskKind).toBe("feature");
    expect(prDowngraded.downgradedFromGovernance).toBe(true);
    expect(prDowngraded.passed).toBe(false);

    const prApproved = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      mode: "pull_request",
      env: {
        INKADE_TASK_KIND: "governance",
        INKADE_PR_HAS_GOVERNANCE_LABEL: "1",
        INKADE_GOVERNANCE_APPROVED: "1",
      },
    });
    expect(prApproved.passed).toBe(true);

    const pushAudit = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      mode: "push",
      env: { INKADE_TASK_KIND: "governance" },
    });
    expect(pushAudit.passed).toBe(true);
    expect(pushAudit.violations).toEqual([]);
    expect(
      pushAudit.stagingAuditWarnings.some(
        (warning) => warning.includes("STAGING_TIER_G1_AUDIT") && warning.includes("eslint.config.mjs"),
      ),
    ).toBe(true);

    expect(TASK_KINDS).toContain("governance");
    expect(TIER_G1_EXACT_FILES).toContain("eslint.config.mjs");
    expect(TIER_G1_PREFIXES).toContain("scripts/check-");
    expect(TIER_G2_EXACT_FILES).toContain("packages/db/drizzle/0000_enterprise_kernel.sql");
    expect(classifyProtectedPath("packages/db/drizzle/0000_enterprise_kernel.sql")).toBe("tier-g2");
    expect(classifyProtectedPath("packages/core/src/scope.ts")).toBeNull();

    const parsed = parseProtectedPathsCli(["--ci-auto", "--json", "--require-distinct-base"]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.options.ciAuto).toBe(true);
      expect(parsed.options.json).toBe(true);
      expect(parsed.options.requireDistinctBase).toBe(true);
    }
    expect(parseProtectedPathsCli(["--base-ref"]).ok).toBe(false);
    expect(resolveTaskKindFromEnv({}, "local").kind).toBe("feature");
  });

  test("Tier G2 frozen Drizzle baseline is immutable even in push and governance modes", () => {
    const drizzleFile = "packages/db/drizzle/0000_enterprise_kernel.sql";
    const temp = createRepo({ [drizzleFile]: "CREATE TABLE space(id TEXT);\n" });
    writeRepoFile(temp.repo, drizzleFile, "CREATE TABLE space(id TEXT, name TEXT);\n");
    commitAll(temp, "mutate g2");

    for (const mode of ["local", "pull_request", "push"] as const) {
      const result = auditProtectedPaths(temp.repo, {
        baseRef: temp.baseSha,
        mode,
        env: {
          INKADE_TASK_KIND: "governance",
          INKADE_PR_HAS_GOVERNANCE_LABEL: "1",
          INKADE_GOVERNANCE_APPROVED: "1",
        },
      });
      expect(result.passed).toBe(false);
      expect(result.tierG2Files).toContain(drizzleFile);
      expect(result.violations.some((v) => v.includes("[Tier G2]"))).toBe(true);
    }
  });

  test("eslint suppression migration allows lowering/deleting/rename/split and rejects increases/new entries", () => {
    const suppressionPath = ".eslint-suppressions/packages-core.json";
    const baseJson = JSON.stringify(
      {
        "packages/core/src/a.ts": {
          "rule-a": { count: 3 },
          "rule-b": { count: 1 },
        },
      },
      null,
      2,
    );
    const temp = createRepo({ [suppressionPath]: baseJson });
    const audit = (currentJson: string) => {
      writeRepoFile(temp.repo, suppressionPath, currentJson);
      return auditProtectedPaths(temp.repo, {
        baseRef: temp.baseSha,
        env: { INKADE_TASK_KIND: "feature" },
      });
    };

    const lowered = audit(
      JSON.stringify({ "packages/core/src/a.ts": { "rule-a": { count: 2 }, "rule-b": { count: 1 } } }),
    );
    expect(lowered.passed).toBe(true);
    expect(lowered.controlledExceptions.some((entry) => entry.includes("eslint suppressions"))).toBe(true);

    const deleted = audit(JSON.stringify({ "packages/core/src/a.ts": { "rule-b": { count: 1 } } }));
    expect(deleted.passed).toBe(true);

    const renamed = audit(
      JSON.stringify({
        "packages/core/src/b.ts": { "rule-a": { count: 3 }, "rule-b": { count: 1 } },
      }),
    );
    expect(renamed.passed).toBe(true);

    const split = audit(
      JSON.stringify({
        "packages/core/src/a.ts": { "rule-a": { count: 1 }, "rule-b": { count: 1 } },
        "packages/core/src/b.ts": { "rule-a": { count: 2 } },
      }),
    );
    expect(split.passed).toBe(true);

    const raisedTotal = audit(
      JSON.stringify({ "packages/core/src/a.ts": { "rule-a": { count: 4 }, "rule-b": { count: 1 } } }),
    );
    expect(raisedTotal.passed).toBe(false);
    expect(raisedTotal.violations.some((v) => v.includes("total count increased"))).toBe(true);

    const newWithoutSource = audit(
      JSON.stringify({
        "packages/core/src/a.ts": { "rule-a": { count: 3 }, "rule-b": { count: 1 } },
        "packages/core/src/b.ts": { "rule-a": { count: 1 } },
      }),
    );
    expect(newWithoutSource.passed).toBe(false);
    expect(
      newWithoutSource.violations.some(
        (v) => v.includes("total count increased") || v.includes("no removed or lowered old-path source"),
      ),
    ).toBe(true);

    const invalidJson = audit("{");
    expect(invalidJson.passed).toBe(false);
    expect(invalidJson.violations.some((v) => v.includes("invalid JSON"))).toBe(true);
  });

  test("check-domain-literals allows only lowering numeric caps and rejects raises or logic edits", () => {
    const path = "scripts/check-domain-literals.ts";
    const baseSource = [
      "export const MAX_BUCKET_A_HITS = 10;",
      "export const MAX_WRITE_SITES = 20;",
      "export function audit(): number {",
      "  return MAX_BUCKET_A_HITS + MAX_WRITE_SITES;",
      "}",
      "",
    ].join("\n");
    const temp = createRepo({ [path]: baseSource });
    const audit = (nextSource: string, taskKind = "feature") => {
      writeRepoFile(temp.repo, path, nextSource);
      return auditProtectedPaths(temp.repo, {
        baseRef: temp.baseSha,
        env: { INKADE_TASK_KIND: taskKind },
      });
    };

    const lowered = audit(baseSource.replace("MAX_BUCKET_A_HITS = 10", "MAX_BUCKET_A_HITS = 4"));
    expect(lowered.passed).toBe(true);
    expect(lowered.controlledExceptions.some((entry) => entry.includes("numeric upper-bound"))).toBe(true);

    const loweredByRefactor = audit(
      baseSource.replace("MAX_WRITE_SITES = 20", "MAX_WRITE_SITES = 12"),
      "refactor",
    );
    expect(loweredByRefactor.passed).toBe(true);

    const raised = audit(baseSource.replace("MAX_WRITE_SITES = 20", "MAX_WRITE_SITES = 21"));
    expect(raised.passed).toBe(false);
    expect(raised.violations.some((v) => v.includes("MAX_WRITE_SITES increased"))).toBe(true);

    const logicEdit = audit(baseSource.replace("return MAX_BUCKET_A_HITS + MAX_WRITE_SITES;", "return 0;"));
    expect(logicEdit.passed).toBe(false);
    expect(logicEdit.violations.some((v) => v.includes("changed logic"))).toBe(true);

    const coverageDenied = audit(
      baseSource.replace("MAX_BUCKET_A_HITS = 10", "MAX_BUCKET_A_HITS = 4"),
      "coverage",
    );
    expect(coverageDenied.passed).toBe(false);
    expect(coverageDenied.violations.some((v) => v.includes("only allowed for feature/refactor"))).toBe(true);
  });

  test("OPEN_STRING_REGISTRY allows deletion and category convergence but rejects additions/logic edits", () => {
    const path = "scripts/lib/domain-literal-open-strings.ts";
    const baseSource = [
      "export interface OpenStringRegistryEntry {",
      "  readonly file: string;",
      "  readonly symbol: string;",
      "  readonly literal?: string | undefined;",
      "  readonly category: string;",
      "  readonly reason: string;",
      "}",
      "",
      "export function helper(value: string): string {",
      "  return value.trim();",
      "}",
      "",
      "export const OPEN_STRING_REGISTRY = [",
      '  { file: "packages/a.ts", symbol: "a", category: "legacy_raw_record", reason: "old debt" },',
      '  { file: "packages/b.ts", symbol: "b", category: "wire_boundary", reason: "wire" },',
      "] as const;",
      "",
    ].join("\n");
    const temp = createRepo({ [path]: baseSource });
    const audit = (nextSource: string) => {
      writeRepoFile(temp.repo, path, nextSource);
      return auditProtectedPaths(temp.repo, {
        baseRef: temp.baseSha,
        env: { INKADE_TASK_KIND: "feature" },
      });
    };

    const deleted = audit(
      baseSource.replace(
        '  { file: "packages/b.ts", symbol: "b", category: "wire_boundary", reason: "wire" },\n',
        "",
      ),
    );
    expect(deleted.passed).toBe(true);

    const converged = audit(
      baseSource.replace('category: "legacy_raw_record"', 'category: "external_protocol"'),
    );
    expect(converged.passed).toBe(true);

    const wrongDirection = audit(
      baseSource.replace('category: "wire_boundary"', 'category: "legacy_raw_record"'),
    );
    expect(wrongDirection.passed).toBe(false);
    expect(wrongDirection.violations.some((v) => v.includes("not a narrowing transition"))).toBe(true);

    const added = audit(
      baseSource.replace(
        "] as const;",
        '  { file: "packages/c.ts", symbol: "c", category: "wire_boundary", reason: "new" },\n] as const;',
      ),
    );
    expect(added.passed).toBe(false);
    expect(added.violations.some((v) => v.includes("added new OPEN_STRING_REGISTRY entry"))).toBe(true);

    const logicEdit = audit(baseSource.replace("return value.trim();", "return value;"));
    expect(logicEdit.passed).toBe(false);
    expect(logicEdit.violations.some((v) => v.includes("changed helper logic"))).toBe(true);

    const reasonEdit = audit(baseSource.replace('reason: "wire"', 'reason: "wire updated"'));
    expect(reasonEdit.passed).toBe(false);
    expect(reasonEdit.violations.some((v) => v.includes("changed reason"))).toBe(true);
  });

  test("parity allows new files and additive fields but rejects deletion or disposition weakening", () => {
    const path = "packages/core/src/contracts/parity/entity-field-matrix.ts";
    const baseSource = [
      "export const ENTITY_FIELD_MATRIX = {",
      "  Space: {",
      '    id: { localVaultReadWrite: "roundtrip", serverZipBackup: "roundtrip" },',
      "  },",
      "  Document: {",
      '    title: { localVaultReadWrite: "roundtrip" },',
      "  },",
      "} as const;",
      "",
      'export const PARITY_PLANES = ["localVaultReadWrite", "serverZipBackup"] as const;',
      "",
    ].join("\n");
    const temp = createRepo({ [path]: baseSource });
    const audit = (nextSource: string, taskKind = "feature") => {
      writeRepoFile(temp.repo, path, nextSource);
      return auditProtectedPaths(temp.repo, {
        baseRef: temp.baseSha,
        env: { INKADE_TASK_KIND: taskKind },
      });
    };

    const newPath = "packages/core/src/contracts/parity/new-matrix.ts";
    writeRepoFile(temp.repo, newPath, 'export const NEW_MATRIX = { Task: { title: { localVaultReadWrite: "roundtrip" } } } as const;\n');
    const newFile = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: { INKADE_TASK_KIND: "feature" },
    });
    expect(newFile.passed).toBe(true);
    expect(newFile.controlledExceptions.some((entry) => entry.includes("new parity file"))).toBe(true);
    rmSync(join(temp.repo, newPath));

    const additive = audit(
      baseSource.replace(
        '    title: { localVaultReadWrite: "roundtrip" },',
        '    title: { localVaultReadWrite: "roundtrip" },\n    body: { localVaultReadWrite: "roundtrip" },',
      ),
    );
    expect(additive.passed).toBe(true);

    const weakened = audit(
      baseSource.replace('    id: { localVaultReadWrite: "roundtrip"', '    id: { localVaultReadWrite: "unsupported_block_migration"'),
    );
    expect(weakened.passed).toBe(false);
    expect(weakened.violations.some((v) => v.includes("weakened disposition"))).toBe(true);

    const deletedField = audit(baseSource.replace('    title: { localVaultReadWrite: "roundtrip" },\n', ""));
    expect(deletedField.passed).toBe(false);
    expect(deletedField.violations.some((v) => v.includes("deleted parity field"))).toBe(true);

    const refactorDenied = audit(
      baseSource.replace(
        '    title: { localVaultReadWrite: "roundtrip" },',
        '    title: { localVaultReadWrite: "roundtrip" },\n    body: { localVaultReadWrite: "roundtrip" },',
      ),
      "refactor",
    );
    expect(refactorDenied.passed).toBe(false);
  });

  test("refactor rejects net assertion decrease and coverage rejects non-test production source edits", () => {
    const testPath = "packages/core/src/sample.test.ts";
    const baseTest = [
      'import { describe, expect, it, test } from "bun:test";',
      'describe("sample", () => {',
      '  it("keeps", () => { expect(1).toBe(1); });',
      '  test("soft", () => { expect.soft(2).toBe(2); });',
      "});",
      "",
    ].join("\n");
    const prodPath = "packages/core/src/prod.ts";
    const baseProd = "export const value = 1;\n";
    const temp = createRepo({ [testPath]: baseTest, [prodPath]: baseProd });

    writeRepoFile(
      temp.repo,
      testPath,
      [
        'import { describe, expect, it } from "bun:test";',
        'describe("sample", () => {',
        '  it("keeps", () => { expect(1).toBe(1); });',
        "});",
        "",
      ].join("\n"),
    );
    const refactorFail = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: { INKADE_TASK_KIND: "refactor" },
    });
    expect(refactorFail.passed).toBe(false);
    expect(refactorFail.violations.some((v) => v.includes("[refactor]"))).toBe(true);

    writeRepoFile(
      temp.repo,
      testPath,
      `${baseTest}it("extra", () => { expect(3).toBe(3); });\n`,
    );
    const refactorPass = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: { INKADE_TASK_KIND: "refactor" },
    });
    expect(refactorPass.passed).toBe(true);

    writeRepoFile(temp.repo, testPath, baseTest);
    writeRepoFile(temp.repo, prodPath, "export const value = 2;\n");
    const coverageFail = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: { INKADE_TASK_KIND: "coverage" },
    });
    expect(coverageFail.passed).toBe(false);
    expect(coverageFail.violations.some((v) => v.includes("[coverage]"))).toBe(true);

    writeRepoFile(temp.repo, prodPath, baseProd);
    writeRepoFile(
      temp.repo,
      testPath,
      `${baseTest}it("extra", () => { expect(3).toBe(3); });\n`,
    );
    const coveragePass = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: { INKADE_TASK_KIND: "coverage" },
    });
    expect(coveragePass.passed).toBe(true);
  });

  test("diff budget counts untracked production files/lines, excludes tests/docs/snapshots, and fails over 60/1500", () => {
    const temp = createRepo({ "packages/core/src/base.ts": "export const base = 1;\n" });
    const bulkDir = join(temp.repo, "packages/core/src/bulk");
    mkdirSync(bulkDir, { recursive: true });
    for (let index = 0; index < MAX_PROD_FILES_FAIL + 1; index += 1) {
      writeFileSync(join(bulkDir, `file-${index}.ts`), `export const value${index} = ${index};\n`, "utf8");
    }
    const overFiles = auditDiffBudget(temp.repo, {
      baseRef: temp.baseSha,
      env: { INKADE_TASK_KIND: "feature" },
    });
    expect(overFiles.passed).toBe(false);
    expect(overFiles.productionFileCount).toBe(MAX_PROD_FILES_FAIL + 1);
    expect(overFiles.violations.some((v) => v.includes("production files"))).toBe(true);
    expect(overFiles.warnings.some((v) => v.includes(`warning budget ${MAX_PROD_FILES_WARN}`))).toBe(true);

    commitAll(temp, "bulk files");
    const pushOver = auditDiffBudget(temp.repo, {
      baseRef: temp.baseSha,
      mode: "push",
      env: { INKADE_TASK_KIND: "governance" },
    });
    expect(pushOver.passed).toBe(true);
    expect(pushOver.warnings.some((v) => v.includes("push event emits warning + audit only"))).toBe(true);
    expect(pushOver.summary.some((line) => line.includes("productionFiles="))).toBe(true);

    const prFail = auditDiffBudget(temp.repo, {
      baseRef: temp.baseSha,
      mode: "pull_request",
      env: { INKADE_TASK_KIND: "feature" },
    });
    expect(prFail.passed).toBe(false);
    const prGovernance = auditDiffBudget(temp.repo, {
      baseRef: temp.baseSha,
      mode: "pull_request",
      env: {
        INKADE_TASK_KIND: "governance",
        INKADE_PR_HAS_GOVERNANCE_LABEL: "1",
        INKADE_GOVERNANCE_APPROVED: "1",
      },
    });
    expect(prGovernance.passed).toBe(true);

    const linesRepo = createRepo({ "packages/core/src/base.ts": "export const base = 1;\n" });
    const hugeLines = Array.from({ length: MAX_NET_PROD_LOGIC_LINES_FAIL + 1 }, (_, i) => `export const line${i} = ${i};`).join("\n") + "\n";
    writeRepoFile(linesRepo.repo, "packages/core/src/huge.ts", hugeLines);
    const overLines = auditDiffBudget(linesRepo.repo, {
      baseRef: linesRepo.baseSha,
      env: { INKADE_TASK_KIND: "feature" },
    });
    expect(overLines.passed).toBe(false);
    expect(overLines.netLogicLines).toBe(MAX_NET_PROD_LOGIC_LINES_FAIL + 1);
    expect(overLines.violations.some((v) => v.includes("net production logic lines"))).toBe(true);

    rmSync(join(linesRepo.repo, "packages/core/src/huge.ts"));
    writeRepoFile(linesRepo.repo, "docs/huge.md", "word\n".repeat(2000));
    writeRepoFile(linesRepo.repo, "packages/core/src/excluded.test.ts", "export const x = 1;\n".repeat(2000));
    writeRepoFile(linesRepo.repo, "packages/core/src/excluded.snap", "snapshot\n".repeat(2000));
    const excluded = auditDiffBudget(linesRepo.repo, {
      baseRef: linesRepo.baseSha,
      env: { INKADE_TASK_KIND: "feature" },
    });
    expect(excluded.passed).toBe(true);
    expect(excluded.productionFileCount).toBe(0);

    expect(countLogicLines("// comment\n\nconst a = 1;\n/* block\n still */\nexport const b = 2;\n")).toBe(2);
    expect(isExcludedFromDiffBudget("docs/x.md")).toBe(true);
    expect(isExcludedFromDiffBudget("docs/ARCHITECTURE.md")).toBe(true);
    expect(isExcludedFromDiffBudget("apps/web/src/features/docs/DocumentDetailView.tsx")).toBe(false);
    expect(isExcludedFromDiffBudget("packages/core/src/x.test.ts")).toBe(true);
    expect(isExcludedFromDiffBudget(".eslint-suppressions/x.json")).toBe(true);
    expect(isExcludedFromDiffBudget(".github/workflows/ci.yml")).toBe(true);
    expect(isExcludedFromDiffBudget("packages/core/src/x.ts")).toBe(false);
    expect(parseDiffBudgetCli(["--ci-auto", "--json"]).ok).toBe(true);

    writeRepoFile(
      linesRepo.repo,
      "apps/web/src/features/docs/DocumentDetailView.tsx",
      "export function DocumentDetailView() { return null; }\n",
    );
    writeRepoFile(linesRepo.repo, "docs/ARCHITECTURE.md", "# Architecture\n");
    const docsPathBudget = auditDiffBudget(linesRepo.repo, {
      baseRef: linesRepo.baseSha,
      env: { INKADE_TASK_KIND: "feature" },
    });
    expect(docsPathBudget.productionFiles).toEqual([
      "apps/web/src/features/docs/DocumentDetailView.tsx",
    ]);
    expect(docsPathBudget.productionFileCount).toBe(1);
  });

  test("config lock upgrades fail closing on removals while first introduction across old baselines does not false-positive", () => {
    const protectedBase = [
      'export const TIER_G1_EXACT_FILES = ["eslint.config.mjs"] as const;',
      'export const TIER_G1_PREFIXES = ["scripts/check-"] as const;',
      'export const TIER_G2_EXACT_FILES = ["packages/db/drizzle/0000_enterprise_kernel.sql"] as const;',
      "",
    ].join("\n");
    const protectedTightened = protectedBase.replace(
      '["eslint.config.mjs"]',
      '["eslint.config.mjs", "scripts/lib/forced.ts"]',
    );
    const protectedRemoved = protectedBase.replace('["eslint.config.mjs"]', "[]");
    expect(
      auditRatchetLockSnapshots(
        { protectedPaths: protectedBase },
        { protectedPaths: protectedTightened },
      ).passed,
    ).toBe(true);
    const removedViolations: string[] = [];
    lockStringListSuperset(
      "scripts/lib/protected-paths.ts",
      "TIER_G1_EXACT_FILES",
      protectedBase,
      protectedRemoved,
      "test",
      removedViolations,
    );
    expect(removedViolations.some((v) => v.includes("removed required entry"))).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { protectedPaths: protectedBase },
        { protectedPaths: protectedRemoved },
      ).passed,
    ).toBe(false);

    const diffBase = [
      "export const MAX_PROD_FILES_WARN = 40;",
      "export const MAX_PROD_FILES_FAIL = 60;",
      "export const MAX_NET_PROD_LOGIC_LINES_FAIL = 1500;",
      "",
    ].join("\n");
    expect(
      auditRatchetLockSnapshots(
        { diffBudget: diffBase },
        { diffBudget: diffBase.replace("MAX_PROD_FILES_FAIL = 60", "MAX_PROD_FILES_FAIL = 50") },
      ).passed,
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { diffBudget: diffBase },
        { diffBudget: diffBase.replace("MAX_NET_PROD_LOGIC_LINES_FAIL = 1500", "MAX_NET_PROD_LOGIC_LINES_FAIL = 1800") },
      ).passed,
    ).toBe(false);

    const openStringsBase = [
      "export const OPEN_STRING_REGISTRY = [",
      '  { file: "a.ts", symbol: "a", category: "wire_boundary", reason: "a" },',
      '  { file: "b.ts", symbol: "b", category: "wire_boundary", reason: "b" },',
      "] as const;",
      "",
    ].join("\n");
    const openStringsDeleted = openStringsBase.replace(
      '  { file: "b.ts", symbol: "b", category: "wire_boundary", reason: "b" },\n',
      "",
    );
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralOpenStrings: openStringsBase },
        { domainLiteralOpenStrings: openStringsDeleted },
      ).passed,
    ).toBe(true);
    const addedViolations: string[] = [];
    lockRegistryEntriesMonotonic(
      "scripts/lib/domain-literal-open-strings.ts",
      "OPEN_STRING_REGISTRY",
      openStringsBase,
      openStringsBase.replace(
        "] as const;",
        '  { file: "c.ts", symbol: "c", category: "wire_boundary", reason: "c" },\n] as const;',
      ),
      "test",
      addedViolations,
    );
    expect(addedViolations.some((v) => v.includes("added new entry"))).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralOpenStrings: openStringsBase },
        {
          domainLiteralOpenStrings: openStringsBase.replace(
            "] as const;",
            '  { file: "c.ts", symbol: "c", category: "wire_boundary", reason: "c" },\n] as const;',
          ),
        },
      ).passed,
    ).toBe(false);

    const domainBase = [
      'export const DOMAIN_FIELD_NAMES = ["kind"] as const;',
      'export const EXCLUDED_DOMAIN_LITERAL_DIRS = ["dist"] as const;',
      'export const EXCLUDED_DOMAIN_LITERAL_FILES = ["x.ts"] as const;',
      "",
    ].join("\n");
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralAnalysis: domainBase },
        { domainLiteralAnalysis: domainBase.replace('["kind"]', '["kind", "status"]') },
      ).passed,
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralAnalysis: domainBase },
        { domainLiteralAnalysis: domainBase.replace('["kind"]', "[]") },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralAnalysis: domainBase },
        { domainLiteralAnalysis: domainBase.replace('["dist"]', '["dist", "coverage"]') },
      ).passed,
    ).toBe(false);

    const oldDomainLiteralAnalysis = "const DOMAIN_FIELD_NAME_RE = /^(?:kind)$/i;\n";
    const newDomainLiteralAnalysis = [
      'export const DOMAIN_FIELD_NAMES = ["kind"] as const;',
      'export const EXCLUDED_DOMAIN_LITERAL_DIRS = ["dist"] as const;',
      'export const EXCLUDED_DOMAIN_LITERAL_FILES = ["x.ts"] as const;',
      "",
    ].join("\n");
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralAnalysis: oldDomainLiteralAnalysis },
        { domainLiteralAnalysis: newDomainLiteralAnalysis },
      ).passed,
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        {},
        {
          protectedPaths: protectedBase,
          diffBudget: diffBase,
          domainLiteralOpenStrings: openStringsBase,
        },
      ).passed,
    ).toBe(true);

    expect(DOMAIN_FIELD_NAMES).toContain("kind");
    expect(EXCLUDED_DOMAIN_LITERAL_DIRS).toContain("node_modules");
    expect(EXCLUDED_DOMAIN_LITERAL_FILES).toContain("packages/core/src/domain-literals.ts");

    const gateConfigBase = [
      "export const GATE_CONFIG_FILES = {",
      '  codeSmellMetrics: "scripts/lib/code-smell-metrics.ts",',
      '  protectedPaths: "scripts/lib/protected-paths.ts",',
      "} as const;",
      "",
    ].join("\n");
    const gateConfigDeleted = [
      "export const GATE_CONFIG_FILES = {",
      '  codeSmellMetrics: "scripts/lib/code-smell-metrics.ts",',
      "} as const;",
      "",
    ].join("\n");
    expect(auditGateConfigFileRegistry(undefined, gateConfigBase, "base")).toEqual([]);
    expect(auditGateConfigFileRegistry(gateConfigBase, gateConfigBase, "base")).toEqual([]);
    expect(
      auditGateConfigFileRegistry(gateConfigBase, gateConfigDeleted, "base").some((v) =>
        v.includes('removed protected config key "protectedPaths"'),
      ),
    ).toBe(true);
    expect(
      auditGateConfigFileRegistry(
        gateConfigBase,
        gateConfigBase.replace("} as const;", '  diffBudget: "scripts/check-diff-budget.ts",\n} as const;'),
        "base",
      ),
    ).toEqual([]);

    // PROTECTED_MUTATION_PREFIXES must be monotonically locked: additions pass, any removal or unparseable change fails.
    const runnerBase = [
      "const PROTECTED_MUTATION_PREFIXES = [",
      '  "apps/server/src/auth/",',
      '  "apps/clipper/src/core/clip-sync.ts",',
      "] as const;",
      "",
    ].join("\n");
    const runnerExpanded = runnerBase.replace(
      "] as const;",
      '  "apps/mobile/src/storage/local-vault-sqlite-ops.ts",\n] as const;',
    );
    const runnerRemoved = runnerBase.replace('  "apps/clipper/src/core/clip-sync.ts",\n', "");
    expect(
      auditRatchetLockSnapshots(
        { mutationRunner: runnerBase },
        { mutationRunner: runnerExpanded },
      ).passed,
    ).toBe(true);
    const removedPrefix = auditRatchetLockSnapshots(
      { mutationRunner: runnerBase },
      { mutationRunner: runnerRemoved },
    );
    expect(removedPrefix.passed).toBe(false);
    expect(
      removedPrefix.violations.some((v) =>
        v.includes('PROTECTED_MUTATION_PREFIXES removed required entry "apps/clipper/src/core/clip-sync.ts"'),
      ),
    ).toBe(true);
    const unparseablePrefix = auditRatchetLockSnapshots(
      { mutationRunner: runnerBase },
      { mutationRunner: "const PROTECTED_MUTATION_PREFIXES = getDynamic();\n" },
    );
    expect(unparseablePrefix.passed).toBe(false);
    expect(
      unparseablePrefix.violations.some((v) =>
        v.includes("PROTECTED_MUTATION_PREFIXES was removed or made unparseable"),
      ),
    ).toBe(true);
  });

  test("verify-native-plugins.ts is Tier G1 protected and blocked outside governance mode", () => {
    const pluginVerifierPath = "apps/mobile/scripts/verify-native-plugins.ts";
    expect(classifyProtectedPath(pluginVerifierPath)).toBe("tier-g1");
    expect(TIER_G1_EXACT_FILES).toContain(pluginVerifierPath);

    const temp = createRepo({ [pluginVerifierPath]: "export const NATIVE_TRY_OPTIONAL_ALLOWLIST = {};\n" });
    writeRepoFile(temp.repo, pluginVerifierPath, "export const NATIVE_TRY_OPTIONAL_ALLOWLIST = { x: {} };\n");
    commitAll(temp, "edit native plugin verifier");

    const featureResult = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: {},
    });
    expect(featureResult.passed).toBe(false);
    expect(featureResult.tierG1Files).toContain(pluginVerifierPath);
    expect(
      featureResult.violations.some((v) => v.includes(`[Tier G1] ${pluginVerifierPath}`)),
    ).toBe(true);

    const governanceResult = auditProtectedPaths(temp.repo, {
      baseRef: temp.baseSha,
      env: { INKADE_TASK_KIND: "governance" },
    });
    expect(governanceResult.passed).toBe(true);
  });
});
