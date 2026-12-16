import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneDockerRunnerModules } from "./prune-docker-runner-modules.ts";

describe("Dockerfile runner pruning (L4-02)", () => {
  test("Dockerfile runner stage invokes scripts/prune-docker-runner-modules.ts after frozen production install", () => {
    const dockerfile = readFileSync(join(process.cwd(), "Dockerfile"), "utf8");
    expect(dockerfile).toContain("bun install --frozen-lockfile --production --filter '@inkade/server'");
    expect(dockerfile).toContain("bun run scripts/prune-docker-runner-modules.ts");
  });

  test("pruneDockerRunnerModules keeps runtime dependency closure while dropping optional peers and sibling workspaces", () => {
    const root = join(tmpdir(), `inkade-prune-unit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    try {
      // Workspaces
      mkdirSync(join(root, "apps/server/node_modules"), { recursive: true });
      mkdirSync(join(root, "apps/mobile/src"), { recursive: true });
      mkdirSync(join(root, "apps/web/dist"), { recursive: true });
      mkdirSync(join(root, "apps/web/src"), { recursive: true });
      mkdirSync(join(root, "packages/core/node_modules"), { recursive: true });
      mkdirSync(join(root, "packages/clipper-core/node_modules"), { recursive: true });
      mkdirSync(join(root, "packages/db/node_modules"), { recursive: true });
      mkdirSync(join(root, "packages/ui/src"), { recursive: true });

      writeFileSync(
        join(root, "apps/server/package.json"),
        JSON.stringify({ name: "@inkade/server", dependencies: { hono: "^4.0.0" } }),
      );
      writeFileSync(
        join(root, "packages/db/package.json"),
        JSON.stringify({ name: "@inkade/db", dependencies: { "drizzle-orm": "^0.45.0" } }),
      );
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
      const expoSqliteDir = mkPkg("expo-sqlite@58.0.0", "expo-sqlite", {
        name: "expo-sqlite",
        dependencies: { "hermes-compiler": "*" },
      });
      const hermesDir = mkPkg("hermes-compiler@26.0.0", "hermes-compiler", { name: "hermes-compiler" });
      const tsDir = mkPkg("typescript@5.9.0", "typescript", { name: "typescript" });

      // Wire symlinks mimicking Bun workspace installation
      symlinkSync(honoDir, join(root, "apps/server/node_modules/hono"));
      symlinkSync(drizzleDir, join(root, "packages/db/node_modules/drizzle-orm"));
      symlinkSync(expoSqliteDir, join(bunDir, "drizzle-orm@0.45.0/node_modules/expo-sqlite"));
      symlinkSync(hermesDir, join(bunDir, "expo-sqlite@58.0.0/node_modules/hermes-compiler"));
      symlinkSync(tsDir, join(root, "node_modules/typescript"));

      const summary = pruneDockerRunnerModules(root);

      expect(summary.keptStoreEntries).toBe(2);
      expect(summary.removedStoreEntries).toBe(3);
      expect(existsSync(join(bunDir, "hono@4.0.0"))).toBe(true);
      expect(existsSync(join(bunDir, "drizzle-orm@0.45.0"))).toBe(true);
      expect(existsSync(join(bunDir, "expo-sqlite@58.0.0"))).toBe(false);
      expect(existsSync(join(bunDir, "hermes-compiler@26.0.0"))).toBe(false);
      expect(existsSync(join(bunDir, "typescript@5.9.0"))).toBe(false);
      expect(existsSync(join(root, "apps/mobile"))).toBe(false);
      expect(existsSync(join(root, "packages/ui"))).toBe(false);
      expect(existsSync(join(root, "apps/web/src"))).toBe(false);
      expect(existsSync(join(root, "apps/web/dist/index.html"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
