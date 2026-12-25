import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  EXTERNAL_MANIFEST_REL,
  generateRuntimeDepsLockfile,
  parsePrepareDockerRuntimeDepsCliArgs,
  parseRuntimeDepsExternalPackages,
  prepareDockerRuntimeDeps,
  resolveInstalledPackageVersion,
  verifyRuntimeDepsLockfile,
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

  interface SyntheticLockEntry {
    readonly id: string;
    readonly integrity?: string | undefined;
  }
  const fixtureLockEntries: readonly SyntheticLockEntry[] = [
    { id: "gpt-tokenizer@4.1.2" },
    { id: "shiki@4.6.0" },
    { id: "@shikijs/core@4.6.0" },
    { id: "@shikijs/types@4.6.0" },
    { id: "@types/hast@3.0.5" },
  ];
  function writeSyntheticRuntimeLockfile(
    outputDir: string,
    entries: readonly SyntheticLockEntry[],
  ): void {
    const packages: Record<string, unknown> = {};
    for (const entry of entries) {
      const key = entry.id.slice(0, entry.id.lastIndexOf("@"));
      const integrity = entry.integrity ?? "sha512-syntheticIntegrity==";
      packages[key] = [entry.id, "https://registry.example/pkg.tgz", {}, integrity];
    }
    writeFileSync(
      join(outputDir, "bun.lock"),
      JSON.stringify({ lockfileVersion: 1, configVersion: 1, packages }),
    );
  }

  test("verifies bun.lock pins every declared runtime package with exact version and sha integrity", () => {
    const root = createFixture();
    try {
      const result = prepareDockerRuntimeDeps({ rootDir: root, outputDir: "runtime-deps" });
      writeSyntheticRuntimeLockfile(result.outputDir, fixtureLockEntries);
      const summary = verifyRuntimeDepsLockfile(result.outputDir);
      expect(summary.packageCount).toBe(5);
      expect(summary.declaredCount).toBe(5);
      expect(summary.lockfileBytes).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects missing, empty, mismatched, integrity-less, and unrelated lockfile entries", () => {
    const root = createFixture();
    try {
      const result = prepareDockerRuntimeDeps({ rootDir: root, outputDir: "runtime-deps" });
      const lockPath = join(result.outputDir, "bun.lock");
      expect(() => verifyRuntimeDepsLockfile(result.outputDir)).toThrow(/Missing runtime deps lockfile/);
      writeFileSync(lockPath, "");
      expect(() => verifyRuntimeDepsLockfile(result.outputDir)).toThrow(/lockfile is empty/);
      writeSyntheticRuntimeLockfile(result.outputDir, fixtureLockEntries.filter((entry) => entry.id !== "@types/hast@3.0.5"));
      expect(() => verifyRuntimeDepsLockfile(result.outputDir)).toThrow(/missing "@types\/hast@3.0.5"/);
      writeSyntheticRuntimeLockfile(
        result.outputDir,
        fixtureLockEntries.map((entry) => (entry.id === "shiki@4.6.0" ? { id: "shiki@4.6.1" } : entry)),
      );
      expect(() => verifyRuntimeDepsLockfile(result.outputDir)).toThrow(/version mismatch for "shiki"/);
      writeSyntheticRuntimeLockfile(
        result.outputDir,
        fixtureLockEntries.map((entry) => (entry.id === "gpt-tokenizer@4.1.2" ? { id: entry.id, integrity: "not-a-sha" } : entry)),
      );
      expect(() => verifyRuntimeDepsLockfile(result.outputDir)).toThrow(/missing a sha integrity hash/);
      writeSyntheticRuntimeLockfile(result.outputDir, [
        ...fixtureLockEntries,
        { id: "lightningcss@1.30.2" },
      ]);
      expect(() => verifyRuntimeDepsLockfile(result.outputDir)).toThrow(/unexpected packages: lightningcss/);

      // Root bun.lock integrity verification catches tampered hashes and missing root entries.
      const rootLockPath = join(root, "bun.lock");
      const rootPackages: Record<string, unknown> = {};
      for (const entry of fixtureLockEntries) {
        const key = entry.id.slice(0, entry.id.lastIndexOf("@"));
        rootPackages[key] = [entry.id, "https://registry.example/pkg.tgz", {}, `sha512-root-${key}==`];
      }
      writeFileSync(rootLockPath, JSON.stringify({ lockfileVersion: 1, configVersion: 1, packages: rootPackages }));
      writeSyntheticRuntimeLockfile(
        result.outputDir,
        fixtureLockEntries.map((entry) => ({
          id: entry.id,
          integrity: `sha512-root-${entry.id.slice(0, entry.id.lastIndexOf("@"))}==`,
        })),
      );
      expect(verifyRuntimeDepsLockfile(result.outputDir, { rootLockfilePath: rootLockPath }).packageCount).toBe(5);

      writeSyntheticRuntimeLockfile(
        result.outputDir,
        fixtureLockEntries.map((entry) => ({
          id: entry.id,
          integrity:
            entry.id === "shiki@4.6.0"
              ? "sha512-TAMPERED=="
              : `sha512-root-${entry.id.slice(0, entry.id.lastIndexOf("@"))}==`,
        })),
      );
      expect(() => verifyRuntimeDepsLockfile(result.outputDir, { rootLockfilePath: rootLockPath })).toThrow(
        /integrity mismatch for "shiki@4\.6\.0"/,
      );

      const missingRootLock = { ...rootPackages };
      delete missingRootLock["@types/hast"];
      writeFileSync(rootLockPath, JSON.stringify({ lockfileVersion: 1, configVersion: 1, packages: missingRootLock }));
      writeSyntheticRuntimeLockfile(
        result.outputDir,
        fixtureLockEntries.map((entry) => ({
          id: entry.id,
          integrity: `sha512-root-${entry.id.slice(0, entry.id.lastIndexOf("@"))}==`,
        })),
      );
      expect(() => verifyRuntimeDepsLockfile(result.outputDir, { rootLockfilePath: rootLockPath })).toThrow(
        /missing entry for "@types\/hast@3\.0\.5"/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("CLI --verify-lockfile validates without overwriting package.json", async () => {
    const root = createFixture();
    try {
      const outputDir = join(root, "rt");
      mkdirSync(outputDir, { recursive: true });
      const sentinelPkg = '{"dependencies":{"shiki":"4.6.0"},"overrides":{},"sentinel":true}\n';
      const pkgPath = join(outputDir, "package.json");
      writeFileSync(pkgPath, sentinelPkg);
      const scriptPath = resolve(import.meta.dir, "../prepare-docker-runtime-deps.ts");
      const proc = Bun.spawn(["bun", "run", scriptPath, outputDir, "--verify-lockfile"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const exitCode = await proc.exited;
      expect(exitCode).not.toBe(0);
      expect(readFileSync(pkgPath, "utf8")).toBe(sentinelPkg);
      expect(existsSync(join(outputDir, "bun.lock"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("generateRuntimeDepsLockfile runs lockfile-only production install then verifies the output", async () => {
    const root = createFixture();
    try {
      const result = prepareDockerRuntimeDeps({ rootDir: root, outputDir: "runtime-deps" });
      let seenDir = "";
      const summary = await generateRuntimeDepsLockfile(result.outputDir, {
        runLockfileInstall: (dir) => {
          seenDir = dir;
          writeSyntheticRuntimeLockfile(dir, fixtureLockEntries);
          return Promise.resolve(0);
        },
      });
      expect(seenDir).toBe(result.outputDir);
      expect(summary.packageCount).toBe(5);
      const failed = await generateRuntimeDepsLockfile(result.outputDir, {
        runLockfileInstall: () => Promise.resolve(1),
      }).catch((err: unknown) => err);
      expect(failed).toBeInstanceOf(Error);
      expect((failed as Error).message).toContain("exited 1");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("parses the --lockfile/--verify-lockfile CLI contract and rejects unknown flags", () => {
    expect(parsePrepareDockerRuntimeDepsCliArgs(["/runtime-deps", "--lockfile"])).toEqual({
      outputDir: "/runtime-deps",
      generateLockfile: true,
      verifyLockfile: false,
    });
    expect(parsePrepareDockerRuntimeDepsCliArgs(["--verify-lockfile", "out"])).toEqual({
      outputDir: "out",
      generateLockfile: false,
      verifyLockfile: true,
    });
    expect(() => parsePrepareDockerRuntimeDepsCliArgs(["--bogus"])).toThrow(/Unknown prepare-docker-runtime-deps option/);
  });

  test("Dockerfile generates the production lockfile and installs it with --frozen-lockfile", () => {
    const dockerfile = readFileSync(resolve(import.meta.dir, "../../Dockerfile"), "utf8");
    expect(dockerfile).toContain("prepare-docker-runtime-deps.ts /runtime-deps");
    expect(dockerfile).toContain("bun install --lockfile-only --production");
    expect(dockerfile).toContain("test -s /runtime-deps/bun.lock");
    expect(dockerfile).toContain("prepare-docker-runtime-deps.ts /runtime-deps --verify-lockfile");
    expect(dockerfile).toContain("COPY --from=builder /runtime-deps/package.json ./package.json");
    expect(dockerfile).toContain("COPY --from=builder /runtime-deps/bun.lock ./bun.lock");
    expect(dockerfile).toContain("bun install --production --frozen-lockfile");
    expect(dockerfile).not.toContain("bun install --production --no-save");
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
