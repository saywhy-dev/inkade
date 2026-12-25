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
  mkdirSync(join(root, "node_modules/@shikijs/core"), { recursive: true });
  mkdirSync(join(root, "node_modules/@shikijs/types"), { recursive: true });
  mkdirSync(join(root, "node_modules/@types/hast"), { recursive: true });
  mkdirSync(join(root, "node_modules/lightningcss"), { recursive: true });
  mkdirSync(join(root, "node_modules/react-native"), { recursive: true });
  mkdirSync(join(root, "packages/core/node_modules/gpt-tokenizer"), { recursive: true });
  writeFileSync(
    join(root, EXTERNAL_MANIFEST_REL),
    JSON.stringify({ version: 1, externalPackages: ["gpt-tokenizer", "shiki"] }),
  );
  writeFileSync(
    join(root, "node_modules/shiki/package.json"),
    JSON.stringify({
      name: "shiki",
      version: "4.6.0",
      dependencies: { "@shikijs/core": "4.6.0", "@types/hast": "^3.0.5" },
    }),
  );
  writeFileSync(
    join(root, "node_modules/@shikijs/core/package.json"),
    JSON.stringify({
      name: "@shikijs/core",
      version: "4.6.0",
      dependencies: { "@shikijs/types": "4.6.0" },
    }),
  );
  writeFileSync(
    join(root, "node_modules/@shikijs/types/package.json"),
    JSON.stringify({ name: "@shikijs/types", version: "4.6.0" }),
  );
  writeFileSync(
    join(root, "node_modules/@types/hast/package.json"),
    JSON.stringify({ name: "@types/hast", version: "3.0.5" }),
  );
  writeFileSync(
    join(root, "node_modules/lightningcss/package.json"),
    JSON.stringify({ name: "lightningcss", version: "1.30.2" }),
  );
  writeFileSync(
    join(root, "node_modules/react-native/package.json"),
    JSON.stringify({ name: "react-native", version: "0.81.0" }),
  );
  writeFileSync(
    join(root, "packages/core/node_modules/gpt-tokenizer/package.json"),
    JSON.stringify({ name: "gpt-tokenizer", version: "4.1.2" }),
  );
  return root;
}

describe("prepare-docker-runtime-deps", () => {
  test("writes exact top-level versions plus transitive overrides without unrelated packages", () => {
    const root = createFixture();
    try {
      const result = prepareDockerRuntimeDeps({ rootDir: root, outputDir: "runtime-deps" });
      expect(result.dependencies).toEqual({ "gpt-tokenizer": "4.1.2", shiki: "4.6.0" });
      expect(result.overrides).toEqual({
        "@shikijs/core": "4.6.0",
        "@shikijs/types": "4.6.0",
        "@types/hast": "3.0.5",
      });
      const written = JSON.parse(readFileSync(result.packageJsonPath, "utf8")) as unknown;
      expect(written).toEqual({
        dependencies: { "gpt-tokenizer": "4.1.2", shiki: "4.6.0" },
        overrides: {
          "@shikijs/core": "4.6.0",
          "@shikijs/types": "4.6.0",
          "@types/hast": "3.0.5",
        },
      });
      const serialized = JSON.stringify(written);
      expect(serialized).not.toContain("lightningcss");
      expect(serialized).not.toContain("react-native");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("collects transitive overrides from bun.lock and ignores unrelated lock entries", () => {
    const root = createFixture();
    try {
      rmSync(join(root, "node_modules/@shikijs"), { recursive: true, force: true });
      rmSync(join(root, "node_modules/@types"), { recursive: true, force: true });
      writeFileSync(
        join(root, "bun.lock"),
        JSON.stringify({
          lockfileVersion: 1,
          packages: {
            shiki: ["shiki@4.6.0", "", { dependencies: { "@shikijs/core": "4.6.0", "@types/hast": "^3.0.5" } }],
            "gpt-tokenizer": ["gpt-tokenizer@4.1.2", "", {}],
            "@shikijs/core": ["@shikijs/core@4.6.0", "", { dependencies: { "@shikijs/types": "4.6.0" } }],
            "@shikijs/types": ["@shikijs/types@4.6.0", "", {}],
            "@types/hast": ["@types/hast@3.0.5", "", {}],
            lightningcss: ["lightningcss@1.30.2", "", {}],
            "react-native": ["react-native@0.81.0", "", {}],
          },
        }),
      );
      const result = prepareDockerRuntimeDeps({ rootDir: root, outputDir: "runtime-deps" });
      expect(result.dependencies).toEqual({ "gpt-tokenizer": "4.1.2", shiki: "4.6.0" });
      expect(result.overrides).toEqual({
        "@shikijs/core": "4.6.0",
        "@shikijs/types": "4.6.0",
        "@types/hast": "3.0.5",
      });
      const serialized = readFileSync(result.packageJsonPath, "utf8");
      expect(serialized).not.toContain("lightningcss");
      expect(serialized).not.toContain("react-native");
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
