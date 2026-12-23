import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { auditProtectedPaths } from "./check-protected-paths.ts";
import {
  buildFullRepoLintShards,
  getSuppressionsFileForShard,
  groupPathsByLintShard,
  LINT_SHARD_LABELS,
  resolveLintShardForPath,
  type LintShardLabel,
} from "./run-lint.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeRepoFile(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function createTempRepo(files: Readonly<Record<string, string>>): {
  readonly repo: string;
  readonly baseSha: string;
} {
  const repo = mkdtempSync(join(tmpdir(), "inkade-g2-"));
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
  return { repo, baseSha: git(["rev-parse", "HEAD"]) };
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const ESLINT_BIN = resolve(REPO_ROOT, "node_modules/eslint/bin/eslint.js");

const VIRTUAL_LINT_RUNNER_SCRIPT = `
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

const repoRoot = process.cwd();
const entries = JSON.parse(readFileSync(0, "utf8"));
const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: resolve(repoRoot, "eslint.config.mjs"),
  overrideConfig: [
    {
      files: ["**/*.{ts,tsx,mts,cts}"],
      ...tseslint.configs.disableTypeChecked,
    },
  ],
});
const ruleIds = [];
for (const entry of entries) {
  const results = await eslint.lintText(entry.code, {
    filePath: resolve(repoRoot, entry.relPath),
  });
  for (const result of results) {
    for (const message of result.messages) {
      ruleIds.push(message.ruleId ?? \`fatal:\${message.message}\`);
    }
  }
}
process.stdout.write(JSON.stringify(ruleIds));
`;

/**
 * Runs ESLint's full `eslint.config.mjs` graph in a short-lived Bun subprocess so Bun's test-runner
 * module FD cache does not accumulate ~8,500 open descriptors in a shared parallel shard (crossing
 * macOS's 10,240 pipe ceiling silently breaks subsequent `Bun.spawn` stdout/stderr pipes).
 */
function lintVirtualRepoFiles(
  entries: readonly { readonly relPath: string; readonly code: string }[],
): readonly string[] {
  const proc = spawnSync(process.execPath, ["-e", VIRTUAL_LINT_RUNNER_SCRIPT], {
    cwd: REPO_ROOT,
    input: JSON.stringify(entries),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(
      `lintVirtualRepoFiles subprocess exited ${String(proc.status)}: ${proc.stderr}`,
    );
  }
  return JSON.parse(proc.stdout) as readonly string[];
}

describe("lint shard routing and bulk suppressions", () => {
  test("routes all five canonical shards, '.', and cross-shard directories", () => {
    const expectedLabels: readonly LintShardLabel[] = [
      "packages-core",
      "packages-ui",
      "apps-web",
      "apps-server",
      "apps-other-root",
    ];
    expect([...LINT_SHARD_LABELS]).toEqual([...expectedLabels]);
    expect(getSuppressionsFileForShard("packages-core")).toBe(
      ".eslint-suppressions/packages-core.json",
    );
    expect(getSuppressionsFileForShard("apps-other-root")).toBe(
      ".eslint-suppressions/apps-other-root.json",
    );

    expect(resolveLintShardForPath("packages/core/src/index.ts")).toBe("packages-core");
    expect(resolveLintShardForPath("packages/db/src/kernel.ts")).toBe("packages-core");
    expect(resolveLintShardForPath("packages/ui/src/primitives/button.tsx")).toBe("packages-ui");
    expect(resolveLintShardForPath("packages/editor/src/core/katex.ts")).toBe("packages-ui");
    expect(resolveLintShardForPath("apps/web/src/main.tsx")).toBe("apps-web");
    expect(resolveLintShardForPath("apps/server/src/index.ts")).toBe("apps-server");
    expect(resolveLintShardForPath("apps/mobile/src/shell/bootstrap.ts")).toBe(
      "apps-other-root",
    );
    expect(resolveLintShardForPath("scripts/run-lint.ts")).toBe("apps-other-root");
    expect(resolveLintShardForPath(".\\apps\\web\\src\\main.tsx")).toBe("apps-web");

    const grouped = groupPathsByLintShard([
      "packages/core/src/index.ts",
      "packages/ui/src/primitives/button.tsx",
      "apps/web/src/main.tsx",
      "apps/server/src/index.ts",
      "apps/mobile/src/shell/bootstrap.ts",
    ]);
    expect([...grouped.keys()]).toEqual([...expectedLabels]);
    expect(grouped.get("packages-core")).toEqual(["packages/core/src/index.ts"]);
    expect(grouped.get("packages-ui")).toEqual(["packages/ui/src/primitives/button.tsx"]);
    expect(grouped.get("apps-web")).toEqual(["apps/web/src/main.tsx"]);
    expect(grouped.get("apps-server")).toEqual(["apps/server/src/index.ts"]);
    expect(grouped.get("apps-other-root")).toEqual(["apps/mobile/src/shell/bootstrap.ts"]);

    const fullShards = buildFullRepoLintShards();
    expect(fullShards.map((shard) => shard.label)).toEqual([...expectedLabels]);
    const rootGrouped = groupPathsByLintShard(["."]);
    expect([...rootGrouped.keys()]).toEqual([...expectedLabels]);
    for (const shard of fullShards) {
      expect(rootGrouped.get(shard.label)).toEqual(shard.targets);
      expect(shard.targets.length).toBeGreaterThan(0);
    }

    const packagesGrouped = groupPathsByLintShard(["packages"]);
    expect([...packagesGrouped.keys()]).toEqual(["packages-core", "packages-ui"]);
    expect(packagesGrouped.get("packages-core")).toContain("packages/core");
    expect(packagesGrouped.get("packages-ui")).toContain("packages/ui");

    const appsGrouped = groupPathsByLintShard(["apps"]);
    expect([...appsGrouped.keys()]).toEqual(["apps-web", "apps-server", "apps-other-root"]);
    expect(appsGrouped.get("apps-web")).toEqual(["apps/web"]);
    expect(appsGrouped.get("apps-server")).toEqual(["apps/server"]);
    expect(appsGrouped.get("apps-other-root")).toContain("apps/mobile");
  });

  test("production @ts-expect-error fails while described test directive passes", () => {
    const ruleIds = lintVirtualRepoFiles([
      {
        relPath: "scripts/lint-suppressions-probe-prod.ts",
        code: "// @ts-expect-error production directives are banned\nexport const value = 1;\n",
      },
      {
        relPath: "scripts/lint-suppressions-probe-prod.test.ts",
        code: "// @ts-expect-error intentional negative type check\nexport const value = 1;\n",
      },
    ]);
    expect(ruleIds).toContain("@typescript-eslint/ban-ts-comment");
    expect(ruleIds.filter((id) => id === "@typescript-eslint/ban-ts-comment")).toHaveLength(1);
  });

  test("new production file trips all six shared-helper and nested-ternary rules", () => {
    const longBody = Array.from({ length: 255 }, (_, index) => `  total += ${index};`).join("\n");
    const code = `declare function useLocalVaultReplicaValue(a: unknown, b: boolean, c: () => unknown): unknown;
export const nested = (a: boolean, b: boolean, c: number, d: number) => (a ? c : (b ? d : 0));
export const workaround = (x: string | null) => (x ? x : "");
export const cast = (x: unknown) => (x as unknown) as string;
export const id = Math.random();
export const reader = useLocalVaultReplicaValue(null, true, () => []);
export function oversized() {
  let total = 0;
${longBody}
  return total;
}
`;
    const ruleIds = lintVirtualRepoFiles([
      { relPath: "scripts/lint-suppressions-probe-rules.ts", code },
    ]);
    for (const expectedRule of [
      "no-nested-ternary",
      "inkade-arch/no-ternary-fallback-evasion",
      "inkade-arch/no-wrapped-double-cast",
      "inkade-arch/no-math-random-id",
      "inkade-arch/no-inline-replica-reader",
      "inkade-arch/max-function-span-250",
    ]) {
      expect(ruleIds).toContain(expectedRule);
    }
  });

  test("unpruned suppressions exit 2 without pass flag and exit 0 with it", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-lint-suppress-"));
    tempDirs.push(dir);
    writeFileSync(
      join(dir, "eslint.config.mjs"),
      'export default [{ files: ["**/*.js"], rules: { "no-nested-ternary": "error" } }];\n',
    );
    writeFileSync(
      join(dir, "a.js"),
      "export const first = (x, y) => (x ? 1 : (y ? 2 : 3));\nexport const second = (x, y) => (x ? 4 : (y ? 5 : 6));\n",
    );
    const runEslint = (extraArgs: readonly string[]) =>
      spawnSync(
        "node",
        [
          ESLINT_BIN,
          "--suppressions-location",
          "suppressions.json",
          ...extraArgs,
          "a.js",
        ],
        { cwd: dir, encoding: "utf8" },
      );
    const suppressAll = runEslint(["--suppress-all"]);
    expect(suppressAll.status).toBe(0);
    const suppressionJson: unknown = JSON.parse(
      readFileSync(join(dir, "suppressions.json"), "utf8"),
    );
    expect(suppressionJson).toEqual({ "a.js": { "no-nested-ternary": { count: 2 } } });

    writeFileSync(join(dir, "a.js"), "export const first = (x, y) => (x ? 1 : (y ? 2 : 3));\n");
    const withoutPass = runEslint([]);
    expect(withoutPass.status).toBe(2);
    const withPass = runEslint(["--pass-on-unpruned-suppressions"]);
    expect(withPass.status).toBe(0);
  });

  test("check-protected-paths feature mode rejects suppression count increases and allows reductions", () => {
    const suppressionPath = ".eslint-suppressions/packages-core.json";
    const baseJson = JSON.stringify(
      {
        "packages/core/src/a.ts": {
          "no-nested-ternary": { count: 2 },
        },
      },
      null,
      2,
    );
    const temp = createTempRepo({ [suppressionPath]: baseJson });
    const audit = (currentJson: string) => {
      writeRepoFile(temp.repo, suppressionPath, currentJson);
      return auditProtectedPaths(temp.repo, {
        baseRef: temp.baseSha,
        env: { INKADE_TASK_KIND: "feature" },
      });
    };

    const raised = audit(
      JSON.stringify({ "packages/core/src/a.ts": { "no-nested-ternary": { count: 3 } } }),
    );
    expect(raised.passed).toBe(false);
    expect(
      raised.violations.some((violation) => violation.includes("total count increased")),
    ).toBe(true);

    const lowered = audit(
      JSON.stringify({ "packages/core/src/a.ts": { "no-nested-ternary": { count: 1 } } }),
    );
    expect(lowered.passed).toBe(true);
    expect(
      lowered.controlledExceptions.some((entry) => entry.includes("eslint suppressions")),
    ).toBe(true);

    const deleted = audit(JSON.stringify({}));
    expect(deleted.passed).toBe(true);
  });
});
