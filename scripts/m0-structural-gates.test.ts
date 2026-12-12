import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  auditGateIntegrity,
  auditGateIntegritySnapshots,
  type GateIntegritySnapshot,
} from "./check-gate-integrity.ts";
import {
  auditEnforcedOwnerChanges,
  auditOwnership,
  globToRegExp,
  type PhaseOwnershipManifest,
} from "./check-ownership.ts";
import { auditProductionWiring, type WiringManifest } from "./check-production-wiring.ts";
import { auditTagSites, type TagSitesManifest } from "./check-tag-sites.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

const tempDirs: string[] = [];

function createTempDir(prefix = "inkade-m0-gates-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeRepoFile(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function gitIn(cwd: string, args: readonly string[]): void {
  const proc = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (proc.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr}`);
  }
}

function baseGateSnapshot(): GateIntegritySnapshot {
  return {
    codeHealthTs: "export const HEALTH_RATCHET_CEILINGS = { oversizedFiles: 93, silentCatches: 213 } as const;\n",
    coverageRatchetTs:
      'export const DEFAULT_COVERAGE_THRESHOLDS = [\n  { prefix: "packages/core/src/", minLinePct: 85, minTrueSourceLinePct: 91, minInstrumentedFilePct: 100, requireInstrumentedFiles: ["packages/core/src/scope.ts"] },\n] as const;\n',
    runMutationTestsTs:
      'export const DEFAULT_MUTATION_TARGETS = [\n  { file: "packages/core/src/scope.ts", tests: ["packages/core/src/scope.test.ts"], minKillRatePct: 85 },\n  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 80, retired: true },\n] as const;\n',
    checkMcpSsotTs:
      'export const MAX_MCP_TOOL_COUNT = 42;\nexport const LEGACY_MCP_BLOAT_BASELINE = { search_docs: { optionalParams: 14, schemaBytes: 4100 } } as const;\n',
    kernelGateConfigJson: JSON.stringify({
      phase: "v2",
      legacySerializerAllowlist: ["apps/server/src/lib/outline-markdown.ts"],
      legacyMemoryPaginationAllowlist: ["apps/server/src/services/inbox-feed-service.ts"],
    }),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("check-production-wiring", () => {
  test("passes on named, re-exported, aliased, and namespace-accessed production wiring", () => {
    const repo = createTempDir();
    writeRepoFile(
      repo,
      "tsconfig.json",
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
            baseUrl: ".",
            paths: { "@inkade/core": ["packages/core/src/index.ts"] },
            allowImportingTsExtensions: true,
            noEmit: true,
          },
        },
        null,
        2,
      ),
    );
    writeRepoFile(repo, "packages/core/src/impl.ts", "export function realFn() { return 1; }\nexport const realValue = 1;\n");
    writeRepoFile(repo, "packages/core/src/index.ts", 'export * from "./impl.ts";\n');
    writeRepoFile(repo, "apps/server/src/a.ts", 'import { realFn as aliasFn } from "@inkade/core";\nexport const x = aliasFn();\n');
    writeRepoFile(repo, "apps/server/src/b.ts", 'import * as core from "@inkade/core";\nexport function y() { return register(core.realValue); }\nfunction register(value: number) { return value; }\n');
    const manifest: WiringManifest = {
      entries: [
        { symbol: "realFn", sourceFile: "packages/core/src/index.ts", expectedConsumers: ["apps/server/src/a.ts"] },
        { symbol: "realValue", sourceFile: "packages/core/src/index.ts", expectedConsumers: ["apps/server/src/b.ts"] },
      ],
    };
    const res = auditProductionWiring(repo, manifest);
    expect(res.passed).toBe(true);
    expect(res.errors).toEqual([]);
  });

  test("fails closed on empty manifest, missing export, test consumer, and dead production export", () => {
    const repo = createTempDir();
    writeRepoFile(repo, "packages/core/src/a.ts", "export const alive = 1;\nexport const orphan = 2;\n");
    writeRepoFile(repo, "packages/core/src/a.test.ts", 'import { orphan } from "./a.ts";\nexport const t = orphan;\n');
    writeRepoFile(repo, "apps/server/src/c.ts", "// import { alive } from '@inkade/core'\nimport * as core from '@inkade/core';\nexport const z = core;\n");

    expect(auditProductionWiring(repo, { entries: [] }).passed).toBe(false);
    const bad = auditProductionWiring(repo, {
      entries: [
        { symbol: "missingExport", sourceFile: "packages/core/src/a.ts", expectedConsumers: ["apps/server/src/c.ts"] },
        { symbol: "orphan", sourceFile: "packages/core/src/a.ts", expectedConsumers: ["packages/core/src/a.test.ts"] },
        { symbol: "alive", sourceFile: "packages/core/src/a.ts", expectedConsumers: ["apps/server/src/c.ts"] },
      ],
    });
    expect(bad.passed).toBe(false);
    expect(bad.errors.some((e) => e.includes("NOT exported"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("test/spec/stories"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("0 real non-test production runtime consumers"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("imports the namespace but never consumes"))).toBe(true);
  });

  test("live repo wiring-manifest passes", () => {
    const manifest = JSON.parse(readFileSync(resolve(REPO_ROOT, "scripts/wiring-manifest.json"), "utf8")) as WiringManifest;
    const res = auditProductionWiring(REPO_ROOT, manifest);
    expect(res.passed).toBe(true);
    expect(res.checkedEntries).toBe(manifest.entries.length);
    expect(res.checkedEntries).toBeGreaterThanOrEqual(6);
  }, 20_000);
});

describe("check-ownership", () => {
  const manifest: PhaseOwnershipManifest = {
    version: 1,
    owners: [
      { id: "m1-core", patterns: ["packages/core/**"] },
      { id: "m4-server", patterns: ["apps/server/src/{app,index}.ts"] },
    ],
  };

  test("supports glob matching and fails on uncovered, overlapping, or out-of-scope files", () => {
    expect(globToRegExp("scripts/**/*.ts").test("scripts/lib/a.ts")).toBe(true);
    expect(globToRegExp("scripts/**/*.ts").test("scripts/a.ts")).toBe(true);

    const ok = auditOwnership(["packages/core/src/a.ts", "apps/server/src/app.ts"], manifest);
    expect(ok.passed).toBe(true);

    const uncovered = auditOwnership(["apps/web/src/App.tsx"], manifest);
    expect(uncovered.passed).toBe(false);
    expect(uncovered.uncoveredFiles).toEqual(["apps/web/src/App.tsx"]);

    const overlappingManifest: PhaseOwnershipManifest = {
      version: 1,
      owners: [
        { id: "a", patterns: ["packages/**"] },
        { id: "b", patterns: ["packages/core/**"] },
      ],
    };
    const overlap = auditOwnership(["packages/core/src/x.ts"], overlappingManifest);
    expect(overlap.passed).toBe(false);
    expect(overlap.overlappingFiles[0]?.owners).toEqual(["a", "b"]);

    const enforceOk = auditEnforcedOwnerChanges(["packages/core/src/new.ts"], manifest, "m1-core");
    expect(enforceOk.passed).toBe(true);
    const enforceBad = auditEnforcedOwnerChanges(["apps/server/src/app.ts"], manifest, "m1-core");
    expect(enforceBad.passed).toBe(false);
    expect(auditEnforcedOwnerChanges(["packages/core/src/a.ts"], manifest, "unknown").passed).toBe(false);
  });
});

describe("check-gate-integrity", () => {
  test("passes when unchanged or tightened, and catches every tamper scenario", () => {
    const base = baseGateSnapshot();
    expect(auditGateIntegritySnapshots(base, base).passed).toBe(true);

    const tightened: GateIntegritySnapshot = {
      codeHealthTs: "export const HEALTH_RATCHET_CEILINGS = { oversizedFiles: 80, silentCatches: 200 } as const;\n",
      coverageRatchetTs:
        'export const DEFAULT_COVERAGE_THRESHOLDS = [\n  { prefix: "packages/core/src/", minLinePct: 88, minTrueSourceLinePct: 92, minInstrumentedFilePct: 100, requireInstrumentedFiles: ["packages/core/src/scope.ts", "packages/core/src/new.ts"] },\n] as const;\n',
      runMutationTestsTs:
        'export const DEFAULT_MUTATION_TARGETS = [\n  { file: "packages/core/src/scope.ts", tests: ["packages/core/src/scope.test.ts"], minKillRatePct: 85, retired: true },\n] as const;\n',
      checkMcpSsotTs:
        'export const MAX_MCP_TOOL_COUNT = 38;\nexport const LEGACY_MCP_BLOAT_BASELINE = { search_docs: { optionalParams: 10, schemaBytes: 3800 } } as const;\n',
      kernelGateConfigJson: JSON.stringify({
        phase: "v2",
        legacySerializerAllowlist: [],
        legacyMemoryPaginationAllowlist: [],
      }),
    };
    expect(auditGateIntegritySnapshots(base, tightened).passed).toBe(true);

    const tampered: GateIntegritySnapshot = {
      codeHealthTs: "export const HEALTH_RATCHET_CEILINGS = { oversizedFiles: 94, silentCatches: 213 } as const;\n",
      coverageRatchetTs:
        'export const DEFAULT_COVERAGE_THRESHOLDS = [\n  { prefix: "packages/core/src/", minLinePct: 84, minTrueSourceLinePct: 91, minInstrumentedFilePct: 100, requireInstrumentedFiles: [] },\n] as const;\n',
      runMutationTestsTs: 'export const DEFAULT_MUTATION_TARGETS = [] as const;\n',
      checkMcpSsotTs:
        'export const MAX_MCP_TOOL_COUNT = 43;\nexport const LEGACY_MCP_BLOAT_BASELINE = { search_docs: { optionalParams: 15, schemaBytes: 4100 }, extra_tool: { optionalParams: 13, schemaBytes: 2000 } } as const;\n',
      kernelGateConfigJson: JSON.stringify({
        phase: "pre-v2",
        legacySerializerAllowlist: ["a.ts", "b.ts"],
        legacyMemoryPaginationAllowlist: ["x.ts", "y.ts"],
      }),
    };
    const res = auditGateIntegritySnapshots(base, tampered);
    expect(res.passed).toBe(false);
    expect(res.violations.some((v) => v.includes("oversizedFiles increased (93 -> 94)"))).toBe(true);
    expect(res.violations.some((v) => v.includes("minLinePct lowered"))).toBe(true);
    expect(res.violations.some((v) => v.includes("requireInstrumentedFiles removed"))).toBe(true);
    expect(res.violations.some((v) => v.includes("removed without retired: true"))).toBe(true);
    expect(res.violations.some((v) => v.includes("MAX_MCP_TOOL_COUNT (43) > 42"))).toBe(true);
    expect(res.violations.some((v) => v.includes('LEGACY_MCP_BLOAT_BASELINE added "extra_tool"'))).toBe(true);
    expect(res.violations.some((v) => v.includes("optionalParams regressed (14 -> 15)"))).toBe(true);
    expect(res.violations.some((v) => v.includes("phase regressed"))).toBe(true);
    expect(res.violations.some((v) => v.includes("legacySerializerAllowlist grew"))).toBe(true);
    expect(res.violations.some((v) => v.includes("legacyMemoryPaginationAllowlist grew"))).toBe(true);
  });

  test("compares working tree against both base-ref and HEAD in a git repo", () => {
    const repo = createTempDir("inkade-gate-git-");
    gitIn(repo, ["init", "-b", "main"]);
    gitIn(repo, ["config", "user.email", "test@example.com"]);
    gitIn(repo, ["config", "user.name", "Test"]);
    writeRepoFile(repo, "scripts/check-code-health.ts", "export const HEALTH_RATCHET_CEILINGS = { silentCatches: 213 } as const;\n");
    writeRepoFile(repo, "scripts/check-coverage-ratchet.ts", "export const DEFAULT_COVERAGE_THRESHOLDS = [] as const;\n");
    writeRepoFile(repo, "scripts/run-mutation-tests.ts", "export const DEFAULT_MUTATION_TARGETS = [] as const;\n");
    writeRepoFile(repo, "scripts/check-mcp-ssot.ts", "export const MAX_MCP_TOOL_COUNT = 42;\n");
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "-m", "base"]);
    gitIn(repo, ["branch", "base-ref"]);
    writeRepoFile(repo, "scripts/check-code-health.ts", "export const HEALTH_RATCHET_CEILINGS = { silentCatches: 150 } as const;\n");
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "-m", "tighten"]);
    expect(auditGateIntegrity(repo, "base-ref").passed).toBe(true);

    // Working tree weakens back to 180 (still <= 213 on base-ref, but > 150 on HEAD!)
    writeRepoFile(repo, "scripts/check-code-health.ts", "export const HEALTH_RATCHET_CEILINGS = { silentCatches: 180 } as const;\n");
    const caught = auditGateIntegrity(repo, "base-ref");
    expect(caught.passed).toBe(false);
    expect(caught.comparedRefs).toEqual(["base-ref", "HEAD"]);
    expect(caught.violations.some((v) => v.includes("[HEAD]") && v.includes("150 -> 180"))).toBe(true);
  });
});

describe("check-tag-sites", () => {
  test("ignores comments/non-dim switch while catching unregistered sites and stale entries", () => {
    const repo = createTempDir();
    writeRepoFile(
      repo,
      "packages/core/src/clean.ts",
      '// tagAllowlist document_tags dimId === "tag"\nexport function kind(k: string) { switch (k) { case "tag": return 1; default: return 0; } }\n',
    );
    writeRepoFile(
      repo,
      "packages/core/src/registered.ts",
      'export const ok = (rule: { dimId: string; tagAllowlist?: string[] }) => rule.dimId === "tag" || Boolean(rule.tagAllowlist);\n',
    );
    writeRepoFile(
      repo,
      "packages/db/src/unregistered.ts",
      'export const sql = "SELECT * FROM entity_tags";\nexport const fn = (dimension: string) => dimension === "tag";\n',
    );
    writeRepoFile(repo, "packages/db/src/ignored.test.ts", "export const x = { tagAllowlist: [] };\n");

    const manifest: TagSitesManifest = {
      registeredFiles: [
        { file: "packages/core/src/registered.ts", role: "core-scope", renameCoverage: "scope-tag-allowlist" },
        { file: "packages/db/src/deleted.ts", role: "stale", renameCoverage: "none" },
      ],
    };
    const res = auditTagSites(repo, manifest);
    expect(res.passed).toBe(false);
    expect(res.unregisteredFiles).toEqual([
      { file: "packages/db/src/unregistered.ts", symbols: ['dimension === "tag"', "entity_tags"] },
    ]);
    expect(res.staleFiles).toEqual(["packages/db/src/deleted.ts"]);
    expect(res.matchedFiles.some((m) => m.file === "packages/core/src/clean.ts")).toBe(false);
  });

  test("live repo tag-sites-manifest passes", () => {
    const manifest = JSON.parse(readFileSync(resolve(REPO_ROOT, "scripts/tag-sites-manifest.json"), "utf8")) as TagSitesManifest;
    const res = auditTagSites(REPO_ROOT, manifest);
    expect(res.passed).toBe(true);
    expect(res.unregisteredFiles).toEqual([]);
    expect(res.staleFiles).toEqual([]);
  });
});
