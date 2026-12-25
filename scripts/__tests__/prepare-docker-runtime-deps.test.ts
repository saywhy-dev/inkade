import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EXTERNAL_MANIFEST_REL,
  parseRuntimeDepsExternalPackages,
  prepareDockerRuntimeDeps,
  resolveInstalledPackageVersion,
} from "../prepare-docker-runtime-deps.ts";

function createFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "inkade-runtime-deps-"));
  mkdirSync(join(root, "apps/server/dist"), { recursive: true });
  mkdirSync(join(root, "node_modules/shiki"), { recursive: true });
  mkdirSync(join(root, "packages/core/node_modules/gpt-tokenizer"), { recursive: true });
  writeFileSync(
    join(root, EXTERNAL_MANIFEST_REL),
    JSON.stringify({ version: 1, externalPackages: ["gpt-tokenizer", "shiki"] }),
  );
  writeFileSync(
    join(root, "node_modules/shiki/package.json"),
    JSON.stringify({ name: "shiki", version: "4.6.0" }),
  );
  writeFileSync(
    join(root, "packages/core/node_modules/gpt-tokenizer/package.json"),
    JSON.stringify({ name: "gpt-tokenizer", version: "4.1.2" }),
  );
  return root;
}

describe("prepare-docker-runtime-deps", () => {
  test("writes a minimal package.json with exact locked versions only", () => {
    const root = createFixture();
    try {
      const result = prepareDockerRuntimeDeps({ rootDir: root, outputDir: "runtime-deps" });
      expect(result.dependencies).toEqual({ "gpt-tokenizer": "4.1.2", shiki: "4.6.0" });
      const written = JSON.parse(readFileSync(result.packageJsonPath, "utf8")) as unknown;
      expect(written).toEqual({
        dependencies: { "gpt-tokenizer": "4.1.2", shiki: "4.6.0" },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("accepts subpath specifiers and rejects malformed manifests or missing packages", () => {
    expect(
      parseRuntimeDepsExternalPackages({
        externalPackages: ["shiki/langs", "gpt-tokenizer", "shiki"],
      }),
    ).toEqual(["gpt-tokenizer", "shiki"]);
    expect(parseRuntimeDepsExternalPackages({ externalPackages: [42] })).toBeNull();
    expect(parseRuntimeDepsExternalPackages({})).toBeNull();

    const root = createFixture();
    try {
      const badManifest = join(root, EXTERNAL_MANIFEST_REL);
      writeFileSync(badManifest, JSON.stringify({ externalPackages: ["missing-pkg"] }));
      expect(() => prepareDockerRuntimeDeps({ rootDir: root })).toThrow(/exact version/);
      writeFileSync(badManifest, "{not-json");
      expect(() => prepareDockerRuntimeDeps({ rootDir: root })).toThrow(/Invalid external manifest JSON/);
      expect(() => prepareDockerRuntimeDeps({ rootDir: join(root, "missing") })).toThrow(/Missing external manifest/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("never reads or rewrites node_modules/.bun internals", () => {
    const root = createFixture();
    try {
      mkdirSync(join(root, "node_modules/.bun/sentinel@1.0.0/node_modules/sentinel"), { recursive: true });
      const sentinel = join(root, "node_modules/.bun/sentinel@1.0.0/node_modules/sentinel/package.json");
      writeFileSync(sentinel, JSON.stringify({ name: "sentinel", version: "1.0.0" }));
      prepareDockerRuntimeDeps({ rootDir: root, outputDir: "out" });
      expect(existsSync(sentinel)).toBe(true);
      expect(readFileSync(sentinel, "utf8")).toBe(JSON.stringify({ name: "sentinel", version: "1.0.0" }));
      const pkg = readFileSync(join(root, "out/package.json"), "utf8");
      expect(pkg).not.toContain("sentinel");
      expect(resolveInstalledPackageVersion("sentinel", root)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
