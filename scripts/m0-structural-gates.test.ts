import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditRatchetLock, auditRatchetLockSnapshots, type RatchetLockSnapshot } from "./check-ratchet-lock.ts";

const tempDirs: string[] = [];
const createTempDir = (prefix = "inkade-ratchet-lock-"): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
function writeRepoFile(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}
function gitIn(cwd: string, args: readonly string[]): void {
  const proc = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (proc.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${proc.stderr}`);
}
function baseSnapshot(): RatchetLockSnapshot {
  return {
    health: "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 213 } as const;\n",
    coverage: `export const DEFAULT_COVERAGE_THRESHOLDS = [
  { prefix: "packages/core/src/", minLinePct: 85, minTrueSourceLinePct: 91, minInstrumentedFilePct: 100, requireInstrumentedFiles: ["packages/core/src/scope.ts"] },
] as const;\n`,
    mutation: `export const DEFAULT_MUTATION_TARGETS = [
  { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85 },
  { file: "packages/core/src/filter-rules.ts", tests: [], minKillRatePct: 85 },
  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 80, retired: true },
] as const;\n`,
    mcp: "export const MAX_MCP_TOOL_COUNT = 42;\n",
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("check-ratchet-lock", () => {
  test("accepts unchanged and tightened snapshots, and fails every released ratchet surface", () => {
    const base = baseSnapshot();
    expect(auditRatchetLockSnapshots(base, base).passed).toBe(true);

    const tightened: RatchetLockSnapshot = {
      health: "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 150 } as const;\n",
      coverage: `export const DEFAULT_COVERAGE_THRESHOLDS = [
  { prefix: "packages/core/src/", minLinePct: 88, minTrueSourceLinePct: 92, minInstrumentedFilePct: 100, requireInstrumentedFiles: ["packages/core/src/scope.ts", "packages/core/src/new.ts"] },
] as const;\n`,
      mutation: `export const DEFAULT_MUTATION_TARGETS = [
  { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 90 },
  { file: "packages/core/src/filter-rules.ts", tests: [], minKillRatePct: 85 },
  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 80, retired: true },
] as const;\n`,
      mcp: "export const MAX_MCP_TOOL_COUNT = 38;\n",
    };
    expect(auditRatchetLockSnapshots(base, tightened).passed).toBe(true);

    const loosened: RatchetLockSnapshot = {
      health: "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 1, silentCatches: 220 } as const;\n",
      coverage: `export const DEFAULT_COVERAGE_THRESHOLDS = [
  { prefix: "apps/server/src/services/", minLinePct: 82, minTrueSourceLinePct: 80, minInstrumentedFilePct: 90 },
] as const;\n`,
      mutation: `export const DEFAULT_MUTATION_TARGETS = [
  { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 70 },
] as const;\n`,
      mcp: "export const MAX_MCP_TOOL_COUNT = 43;\n",
    };
    const result = auditRatchetLockSnapshots(base, loosened);
    expect(result.passed).toBe(false);
    expect(result.violations.some((v) => v.includes("giantLogicFiles must stay at 0"))).toBe(true);
    expect(result.violations.some((v) => v.includes("silentCatches increased (213 -> 220)"))).toBe(true);
    expect(result.violations.some((v) => v.includes('coverage bucket "packages/core/src/" was removed'))).toBe(true);
    expect(result.violations.some((v) => v.includes("was removed"))).toBe(true);
    expect(result.violations.some((v) => v.includes("minKillRatePct lowered"))).toBe(true);
    expect(result.violations.some((v) => v.includes("MAX_MCP_TOOL_COUNT (43)"))).toBe(true);
    const missingCurrent = { ...base }; delete missingCurrent.mcp;
    const missing = auditRatchetLockSnapshots(base, missingCurrent);
    expect(missing.passed).toBe(false);
    expect(missing.violations.some((v) => v.includes("check-mcp-ssot.ts was deleted"))).toBe(true);

    // Fail-closed: replacing ratchet tables with non-statically-evaluable expressions must FAIL.
    const unparseable: RatchetLockSnapshot = {
      ...base,
      coverage: "import { THRESHOLDS } from './x'; export const DEFAULT_COVERAGE_THRESHOLDS = THRESHOLDS;\n",
      mutation: "export const DEFAULT_MUTATION_TARGETS = build(70);\n",
    };
    const failClosed = auditRatchetLockSnapshots(base, unparseable);
    expect(failClosed.passed).toBe(false);
    expect(failClosed.checkedFiles).toBe(2);
    expect(failClosed.violations.some((v) => v.includes("DEFAULT_COVERAGE_THRESHOLDS could not be statically parsed"))).toBe(true);
    expect(failClosed.violations.some((v) => v.includes("DEFAULT_MUTATION_TARGETS could not be statically parsed"))).toBe(true);
  });

  test("locks the working tree against both an explicit base ref and HEAD", () => {
    const repo = createTempDir("inkade-ratchet-git-");
    gitIn(repo, ["init", "-b", "main"]);
    gitIn(repo, ["config", "user.email", "test@example.com"]);
    gitIn(repo, ["config", "user.name", "Test"]);
    const base = baseSnapshot();
    writeRepoFile(repo, "scripts/check-code-health.ts", base.health!);
    writeRepoFile(repo, "scripts/check-coverage-ratchet.ts", base.coverage!);
    writeRepoFile(repo, "scripts/run-mutation-tests.ts", base.mutation!);
    writeRepoFile(repo, "scripts/check-mcp-ssot.ts", base.mcp!);
    writeRepoFile(repo, "scripts/check-ratchet-lock.ts", "export const NEW_KEY_BUDGETS = { future: 1 };");
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "-m", "base"]);
    gitIn(repo, ["branch", "base-ref"]);
    writeRepoFile(repo, "scripts/check-code-health.ts", "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 150 } as const;\n");
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "-m", "tighten"]);
    const options = { newKeyBudgetRef: "base-ref" };
    expect(auditRatchetLock(repo, "base-ref", options).passed).toBe(true);

    writeRepoFile(repo, "scripts/check-code-health.ts", "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 180 } as const;\n");
    const caught = auditRatchetLock(repo, "base-ref", options);
    expect(caught.passed).toBe(false);
    expect(caught.baseRef).toBe("base-ref");
    expect(caught.violations.some((v) => v.includes("[base-ref]"))).toBe(false);
    expect(caught.violations.some((v) => v.includes("[HEAD]") && v.includes("150 -> 180"))).toBe(true);
  });
});
