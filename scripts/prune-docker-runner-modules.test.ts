import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  parseExternalManifestPackages,
  parsePackageManifest,
  pruneDockerRunnerModules,
} from "./prune-docker-runner-modules.ts";

function createTempRoot(prefix: string): string {
  return join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
}

describe("Dockerfile runner pruning (L4-02 / P3a zero-zod)", () => {
  test("Dockerfile builds 5 server bundles, copies only workspace manifests, avoids chown -R /app, and invokes zero-zod prune script", () => {
    const dockerfile = readFileSync(join(process.cwd(), "Dockerfile"), "utf8");
    expect(dockerfile).toContain("bun run build:server");
    expect(dockerfile).toContain("/runner-manifests/");
    expect(dockerfile).not.toContain("COPY --chown=bun:bun --from=builder /app/apps ./apps");
    expect(dockerfile).not.toContain("chown -R bun:bun /app /data");
    expect(dockerfile).toContain("chown bun:bun /data");
    expect(dockerfile).toContain("bun install --frozen-lockfile --production --filter '@inkade/server'");
    expect(dockerfile).toContain("bun run scripts/prune-docker-runner-modules.ts");
    expect(dockerfile).toContain('CMD ["bun", "apps/server/dist/index.js"]');
    expect(dockerfile).toContain("STOPSIGNAL SIGTERM");
    expect(dockerfile).toContain("HEALTHCHECK");
  });

  test("prune-docker-runner-modules.ts has zero zod imports and loads in an isolated temp dir without node_modules", () => {
    const scriptPath = resolve(import.meta.dir, "prune-docker-runner-modules.ts");
    const source = readFileSync(scriptPath, "utf8");
    expect(source).not.toMatch(/from\s+["']zod["']/);
    expect(source).not.toMatch(/require\(\s*["']zod["']\s*\)/);

    const isolatedDir = createTempRoot("inkade-prune-isolated");
    try {
      mkdirSync(isolatedDir, { recursive: true });
      const copiedScript = join(isolatedDir, "prune-docker-runner-modules.ts");
      writeFileSync(copiedScript, source);
      const result = Bun.spawnSync(
        [
          process.execPath,
          "-e",
          `import { parsePackageManifest, parseExternalManifestPackages, pruneDockerRunnerModules } from ${JSON.stringify(copiedScript)}; const ok = parsePackageManifest({ name: "pkg", dependencies: { a: "1.0.0" } }); const pkgs = parseExternalManifestPackages({ externalPackages: ["gpt-tokenizer", "shiki"] }); const sum = pruneDockerRunnerModules(${JSON.stringify(isolatedDir)}); if (!ok || !pkgs || !pkgs.has("gpt-tokenizer") || !pkgs.has("shiki") || sum.keptStoreEntries !== 0) process.exit(2); console.log("ZERO_ZOD_OK");`,
        ],
        { cwd: isolatedDir, stdout: "pipe", stderr: "pipe" },
      );
      expect(result.exitCode).toBe(0);
      expect(new TextDecoder().decode(result.stdout).trim()).toBe("ZERO_ZOD_OK");
    } finally {
      rmSync(isolatedDir, { recursive: true, force: true });
    }
  });

  test("parsePackageManifest strictly validates package.json fields without zod or type casts", () => {
    expect(
      parsePackageManifest({
        name: "@inkade/server",
        version: "0.1.0",
        dependencies: { hono: "^4.0.0" },
        optionalDependencies: { fsevents: "^2.0.0" },
        peerDependencies: { "expo-sqlite": "*" },
        peerDependenciesMeta: { "expo-sqlite": { optional: true } },
      }),
    ).toEqual({
      name: "@inkade/server",
      dependencies: { hono: "^4.0.0" },
      optionalDependencies: { fsevents: "^2.0.0" },
      peerDependencies: { "expo-sqlite": "*" },
      peerDependenciesMeta: { "expo-sqlite": { optional: true } },
    });

    expect(parsePackageManifest(null)).toBeNull();
    expect(parsePackageManifest([])).toBeNull();
    expect(parsePackageManifest({ name: 123 })).toBeNull();
    expect(parsePackageManifest({ dependencies: { hono: 4 } })).toBeNull();
    expect(parsePackageManifest({ dependencies: ["hono"] })).toBeNull();
    expect(parsePackageManifest({ optionalDependencies: { bad: null } })).toBeNull();
    expect(parsePackageManifest({ peerDependencies: { bad: true } })).toBeNull();
    expect(parsePackageManifest({ peerDependenciesMeta: { x: "optional" } })).toBeNull();
    expect(parsePackageManifest({ peerDependenciesMeta: { x: { optional: "yes" } } })).toBeNull();
  });

  test("parseExternalManifestPackages normalizes subpath external specifiers and rejects malformed shapes", () => {
    const parsed = parseExternalManifestPackages({
      version: 1,
      externalPackages: ["gpt-tokenizer", "shiki"],
      entries: [
        {
          name: "index",
          external: ["shiki/langs/*", "shiki/themes/*", "gpt-tokenizer", "gpt-tokenizer/*", "node:fs"],
          externalPackages: ["@scope/pkg/sub"],
        },
      ],
    });
    expect(parsed ? [...parsed].sort() : null).toEqual(["@scope/pkg", "gpt-tokenizer", "shiki"]);
    expect(parseExternalManifestPackages(null)).toBeNull();
    expect(parseExternalManifestPackages({})).toBeNull();
    expect(parseExternalManifestPackages({ externalPackages: [42] })).toBeNull();
    expect(parseExternalManifestPackages({ entries: "invalid" })).toBeNull();
  });

  test("pruneDockerRunnerModules keeps runtime closure + external-manifest packages while dropping optional peers, sibling workspaces, and packages/db/drizzle", () => {
    const root = createTempRoot("inkade-prune-unit");
    try {
      // Workspaces + server dist manifest + unreachable drizzle dir + src dirs to prune
      mkdirSync(join(root, "apps/server/node_modules"), { recursive: true });
      mkdirSync(join(root, "apps/server/dist"), { recursive: true });
      mkdirSync(join(root, "apps/server/src"), { recursive: true });
      mkdirSync(join(root, "apps/mobile/src"), { recursive: true });
      mkdirSync(join(root, "apps/web/dist"), { recursive: true });
      mkdirSync(join(root, "apps/web/src"), { recursive: true });
      mkdirSync(join(root, "packages/core/node_modules"), { recursive: true });
      mkdirSync(join(root, "packages/core/src"), { recursive: true });
      mkdirSync(join(root, "packages/clipper-core/node_modules"), { recursive: true });
      mkdirSync(join(root, "packages/clipper-core/src"), { recursive: true });
      mkdirSync(join(root, "packages/db/node_modules"), { recursive: true });
      mkdirSync(join(root, "packages/db/src"), { recursive: true });
      mkdirSync(join(root, "packages/db/drizzle/meta"), { recursive: true });
      mkdirSync(join(root, "packages/ui/src"), { recursive: true });
      writeFileSync(join(root, "apps/server/src/index.ts"), "export {};");
      writeFileSync(join(root, "packages/core/src/index.test.ts"), "export {};");
      writeFileSync(join(root, "packages/db/src/index.ts"), "export {};");
      writeFileSync(join(root, "packages/clipper-core/src/index.ts"), "export {};");

      writeFileSync(
        join(root, "apps/server/package.json"),
        JSON.stringify({ name: "@inkade/server", dependencies: { hono: "^4.0.0" } }),
      );
      writeFileSync(
        join(root, "apps/server/dist/external-manifest.json"),
        JSON.stringify({
          version: 1,
          externalPackages: ["gpt-tokenizer", "shiki"],
          entries: [
            {
              name: "index",
              external: ["shiki/langs/*", "shiki/themes/*", "gpt-tokenizer", "gpt-tokenizer/*"],
              externalPackages: ["gpt-tokenizer", "shiki"],
            },
          ],
        }),
      );
      writeFileSync(
        join(root, "packages/db/package.json"),
        JSON.stringify({ name: "@inkade/db", dependencies: { "drizzle-orm": "^0.45.0" } }),
      );
      writeFileSync(join(root, "packages/db/drizzle/0000_enterprise_kernel.sql"), "-- sql");
      writeFileSync(join(root, "packages/db/drizzle/meta/_journal.json"), "{}");
      writeFileSync(join(root, "packages/core/package.json"), JSON.stringify({ name: "@inkade/core", dependencies: {} }));
      writeFileSync(join(root, "packages/clipper-core/package.json"), JSON.stringify({ name: "@inkade/clipper-core", dependencies: {} }));
      writeFileSync(join(root, "apps/web/dist/index.html"), "<html></html>");

      // Simulated .bun store entries
      const bunDir = join(root, "node_modules/.bun");
      const mkPkg = (entry: string, pkgName: string, manifest: Record<string, unknown>) => {
        const dir = join(bunDir, entry, "node_modules", pkgName);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
        return dir;
      };

      const honoDir = mkPkg("hono@4.0.0", "hono", { name: "hono", dependencies: {} });
      const drizzleDir = mkPkg("drizzle-orm@0.45.0", "drizzle-orm", {
        name: "drizzle-orm",
        dependencies: {},
        peerDependencies: { "expo-sqlite": "*" },
        peerDependenciesMeta: { "expo-sqlite": { optional: true } },
      });
      const gptTokenizerDir = mkPkg("gpt-tokenizer@4.1.2", "gpt-tokenizer", {
        name: "gpt-tokenizer",
        dependencies: {},
      });
      const shikiDir = mkPkg("shiki@4.6.0", "shiki", {
        name: "shiki",
        dependencies: { "@shikijs/langs": "4.6.0" },
      });
      const shikiLangsDir = mkPkg("@shikijs+langs@4.6.0", "@shikijs/langs", {
        name: "@shikijs/langs",
        dependencies: {},
      });
      const expoSqliteDir = mkPkg("expo-sqlite@58.0.0", "expo-sqlite", {
        name: "expo-sqlite",
        dependencies: { "hermes-compiler": "*" },
      });
      const hermesDir = mkPkg("hermes-compiler@26.0.0", "hermes-compiler", { name: "hermes-compiler" });
      const tsDir = mkPkg("typescript@5.9.0", "typescript", { name: "typescript" });

      // Wire symlinks mimicking Bun workspace installation:
      // gpt-tokenizer lives under packages/core/node_modules, shiki under apps/server/node_modules.
      symlinkSync(honoDir, join(root, "apps/server/node_modules/hono"));
      symlinkSync(shikiDir, join(root, "apps/server/node_modules/shiki"));
      mkdirSync(join(bunDir, "shiki@4.6.0/node_modules/@shikijs"), { recursive: true });
      symlinkSync(shikiLangsDir, join(bunDir, "shiki@4.6.0/node_modules/@shikijs/langs"));
      symlinkSync(gptTokenizerDir, join(root, "packages/core/node_modules/gpt-tokenizer"));
      symlinkSync(drizzleDir, join(root, "packages/db/node_modules/drizzle-orm"));
      symlinkSync(expoSqliteDir, join(bunDir, "drizzle-orm@0.45.0/node_modules/expo-sqlite"));
      symlinkSync(hermesDir, join(bunDir, "expo-sqlite@58.0.0/node_modules/hermes-compiler"));
      symlinkSync(tsDir, join(root, "node_modules/typescript"));

      const summary = pruneDockerRunnerModules(root);

      expect(summary.keptStoreEntries).toBe(5);
      expect(summary.removedStoreEntries).toBe(3);
      expect(summary.removedDrizzleMigrations).toBe(true);
      expect(summary.externalManifestPackages).toBe(2);
      expect(existsSync(join(bunDir, "hono@4.0.0"))).toBe(true);
      expect(existsSync(join(bunDir, "drizzle-orm@0.45.0"))).toBe(true);
      expect(existsSync(join(bunDir, "gpt-tokenizer@4.1.2"))).toBe(true);
      expect(existsSync(join(bunDir, "shiki@4.6.0"))).toBe(true);
      expect(existsSync(join(bunDir, "@shikijs+langs@4.6.0"))).toBe(true);
      expect(existsSync(join(bunDir, "expo-sqlite@58.0.0"))).toBe(false);
      expect(existsSync(join(bunDir, "hermes-compiler@26.0.0"))).toBe(false);
      expect(existsSync(join(bunDir, "typescript@5.9.0"))).toBe(false);
      expect(existsSync(join(root, "packages/db/drizzle"))).toBe(false);
      expect(existsSync(join(root, "apps/server/src"))).toBe(false);
      expect(existsSync(join(root, "packages/core/src"))).toBe(false);
      expect(existsSync(join(root, "packages/db/src"))).toBe(false);
      expect(existsSync(join(root, "packages/clipper-core/src"))).toBe(false);
      expect(existsSync(join(root, "packages/core/package.json"))).toBe(true);
      expect(existsSync(join(root, "packages/db/package.json"))).toBe(true);
      expect(existsSync(join(root, "packages/clipper-core/package.json"))).toBe(true);
      expect(existsSync(join(root, "apps/server/package.json"))).toBe(true);
      expect(existsSync(join(root, "apps/mobile"))).toBe(false);
      expect(existsSync(join(root, "packages/ui"))).toBe(false);
      expect(existsSync(join(root, "apps/web/src"))).toBe(false);
      expect(existsSync(join(root, "apps/web/dist/index.html"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("pruneDockerRunnerModules fails closed when external-manifest.json is malformed or required and missing", () => {
    const root = createTempRoot("inkade-prune-bad-manifest");
    try {
      mkdirSync(join(root, "node_modules/.bun"), { recursive: true });
      mkdirSync(join(root, "apps/server/dist"), { recursive: true });
      expect(() => pruneDockerRunnerModules(root, { requireExternalManifest: true })).toThrow(
        /Missing required external manifest/,
      );
      expect(pruneDockerRunnerModules(root, { requireExternalManifest: false }).externalManifestPackages).toBe(0);
      writeFileSync(join(root, "apps/server/dist/external-manifest.json"), JSON.stringify({ broken: true }));
      expect(() => pruneDockerRunnerModules(root)).toThrow(/Invalid external manifest/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
