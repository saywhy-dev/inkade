import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditProductionWiring, type WiringManifest } from "../check-production-wiring.ts";

const tempDirs: string[] = [];

function createRepoFixture(): string {
  const repo = mkdtempSync(join(tmpdir(), "inkade-wiring-symbols-"));
  tempDirs.push(repo);
  return repo;
}

function writeRepoFile(root: string, relPath: string, contents: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, contents, "utf8");
}

function writeTsconfig(root: string): void {
  writeRepoFile(
    root,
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
          strict: true,
        },
        include: ["packages/**/*.ts", "apps/**/*.ts"],
      },
      null,
      2,
    ),
  );
}

/**
 * A miniature workspace with one real exported function, a barrel re-export, a decoy module that
 * exports the same name, and consumers covering every way the old name-matching gate was fooled.
 */
function createWiringRepo(): string {
  const repo = createRepoFixture();
  writeTsconfig(repo);
  writeRepoFile(
    repo,
    "packages/core/src/target.ts",
    [
      "export function targetFn() {",
      "  return 1;",
      "}",
      "export type TargetType = string;",
      "",
    ].join("\n"),
  );
  writeRepoFile(
    repo,
    "packages/core/src/other.ts",
    ["export function targetFn() {", "  return 2;", "}", ""].join("\n"),
  );
  writeRepoFile(repo, "packages/core/src/index.ts", 'export * from "./target.ts";\n');
  writeRepoFile(
    repo,
    "packages/core/src/dead.ts",
    ["export function deadFn() {", "  return 3;", "}", ""].join("\n"),
  );

  writeRepoFile(
    repo,
    "apps/server/src/consumer-ok.ts",
    [
      'import { targetFn as aliasFn } from "@inkade/core";',
      "export function run() {",
      "  return aliasFn();",
      "}",
      "",
    ].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-ns.ts",
    [
      'import * as core from "@inkade/core";',
      "export function run() {",
      "  return core.targetFn();",
      "}",
      "",
    ].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-direct.ts",
    [
      'import { targetFn } from "../../../packages/core/src/target.ts";',
      "export function run() {",
      "  return targetFn();",
      "}",
      "",
    ].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-missing.ts",
    ["export function run() {", "  return 0;", "}", ""].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-wrong.ts",
    [
      'import { targetFn } from "../../../packages/core/src/other.ts";',
      "export function run() {",
      "  return targetFn();",
      "}",
      "",
    ].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-unused.ts",
    ['import { targetFn } from "@inkade/core";', "export const marker = 1;", ""].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-boolean.ts",
    ['import { targetFn } from "@inkade/core";', "export const marker = Boolean(targetFn);", ""].join(
      "\n",
    ),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-void.ts",
    ['import { targetFn } from "@inkade/core";', "export const marker = void targetFn;", ""].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-typeof.ts",
    ['import { targetFn } from "@inkade/core";', "export const marker = typeof targetFn;", ""].join(
      "\n",
    ),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-type-only.ts",
    [
      'import type { targetFn } from "@inkade/core";',
      "export type Marker = typeof targetFn;",
      "",
    ].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-reexport.ts",
    ['export { targetFn } from "@inkade/core";', ""].join("\n"),
  );
  writeRepoFile(
    repo,
    "apps/server/src/consumer-type-symbol.ts",
    [
      'import type { TargetType } from "@inkade/core";',
      "export type Marker = TargetType;",
      "",
    ].join("\n"),
  );
  return repo;
}

function manifestWith(
  entries: WiringManifest["entries"],
): WiringManifest {
  return { entries };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("check-production-wiring symbol resolution", () => {
  test("fixture 1: a consumer with no import fails", () => {
    const repo = createWiringRepo();
    const result = auditProductionWiring(
      repo,
      manifestWith([
        {
          symbol: "targetFn",
          sourceFile: "packages/core/src/index.ts",
          expectedConsumers: ["apps/server/src/consumer-missing.ts"],
        },
      ]),
    );

    expect(result.passed).toBe(false);
    expect(result.errors.join("\n")).toContain("consumer-missing.ts");
    expect(result.errors.join("\n")).toContain("does NOT import");
  });

  test("fixture 2: importing a same-named function from another module fails", () => {
    const repo = createWiringRepo();
    const result = auditProductionWiring(
      repo,
      manifestWith([
        {
          symbol: "targetFn",
          sourceFile: "packages/core/src/index.ts",
          expectedConsumers: ["apps/server/src/consumer-wrong.ts"],
        },
      ]),
    );

    expect(result.passed).toBe(false);
    const errors = result.errors.join("\n");
    expect(errors).toContain("consumer-wrong.ts");
    expect(errors).toContain("other.ts");
  });

  test("fixture 3: imported-but-never-runtime-consumed references fail", () => {
    const repo = createWiringRepo();
    const result = auditProductionWiring(
      repo,
      manifestWith([
        {
          symbol: "targetFn",
          sourceFile: "packages/core/src/index.ts",
          expectedConsumers: [
            "apps/server/src/consumer-unused.ts",
            "apps/server/src/consumer-boolean.ts",
            "apps/server/src/consumer-void.ts",
            "apps/server/src/consumer-typeof.ts",
            "apps/server/src/consumer-type-only.ts",
            "apps/server/src/consumer-reexport.ts",
          ],
        },
      ]),
    );

    expect(result.passed).toBe(false);
    const errors = result.errors.join("\n");
    for (const consumer of [
      "consumer-unused.ts",
      "consumer-boolean.ts",
      "consumer-void.ts",
      "consumer-typeof.ts",
      "consumer-type-only.ts",
      "consumer-reexport.ts",
    ]) {
      expect(errors).toContain(consumer);
    }
  });

  test("fixture 4: aliased, namespace, barrel, and direct imports with real calls pass", () => {
    const repo = createWiringRepo();
    const result = auditProductionWiring(
      repo,
      manifestWith([
        {
          symbol: "targetFn",
          sourceFile: "packages/core/src/index.ts",
          expectedConsumers: [
            "apps/server/src/consumer-ok.ts",
            "apps/server/src/consumer-ns.ts",
            "apps/server/src/consumer-direct.ts",
          ],
        },
      ]),
    );

    expect(result.errors).toEqual([]);
    expect(result.passed).toBe(true);
  });

  test("fails closed for a type-only source symbol and a production-dead export", () => {
    const repo = createWiringRepo();
    const typeOnly = auditProductionWiring(
      repo,
      manifestWith([
        {
          symbol: "TargetType",
          sourceFile: "packages/core/src/target.ts",
          expectedConsumers: ["apps/server/src/consumer-type-symbol.ts"],
        },
      ]),
    );
    expect(typeOnly.passed).toBe(false);
    expect(typeOnly.errors.join("\n")).toContain("type-only");

    const dead = auditProductionWiring(
      repo,
      manifestWith([
        {
          symbol: "deadFn",
          sourceFile: "packages/core/src/dead.ts",
          expectedConsumers: [],
        },
      ]),
    );
    expect(dead.passed).toBe(false);
    expect(dead.errors.join("\n")).toContain("0 real non-test production runtime consumers");
  });

  test("fails closed when the source module does not export the symbol", () => {
    const repo = createWiringRepo();
    const result = auditProductionWiring(
      repo,
      manifestWith([
        {
          symbol: "missingFn",
          sourceFile: "packages/core/src/target.ts",
          expectedConsumers: ["apps/server/src/consumer-ok.ts"],
        },
      ]),
    );

    expect(result.passed).toBe(false);
    expect(result.errors.join("\n")).toContain("NOT exported");
  });
});
