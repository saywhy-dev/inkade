import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");

function readRepo(relPath: string): string {
  return readFileSync(join(REPO_ROOT, relPath), "utf8");
}

function parseEnvVarNames(content: string): string[] {
  const names: string[] = [];
  for (const match of content.matchAll(/^(?:#\s*)?([A-Z][A-Z0-9_]*)=/gm)) {
    const name = match[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

describe("Docker and desktop packaging parity (P0-10 / P1-02 / P1-08)", () => {
  test("docker-compose forwards every variable documented in .env.example", () => {
    const exampleVars = parseEnvVarNames(readRepo(".env.example"));
    expect(exampleVars.length).toBeGreaterThan(20);
    const compose = readRepo("docker-compose.yml");
    expect(compose).toMatch(/^\s+env_file:/m);
    const environmentBlock = /^\s{4}environment:\n((?:\s{6,}.*\n)+)/m.exec(compose)?.[1] ?? "";
    const composeVars = new Set(
      [...environmentBlock.matchAll(/^\s+([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]),
    );
    const missing = exampleVars.filter((name) => !composeVars.has(name));
    expect(missing).toEqual([]);
  });

  test("Dockerfile builds/copies ADE plugin zip + license files and healthcheck honors INKADE_BASE_PATH", () => {
    const dockerfile = readRepo("Dockerfile");
    expect(dockerfile).toContain("bun run build:plugins");
    expect(dockerfile).toContain("dist/ade-plugins/inkade-ade-plugins.zip");
    expect(dockerfile).toContain("THIRD-PARTY-NOTICES.md");
    expect(dockerfile).toContain("LICENSE");
    expect(dockerfile).toContain("INKADE_BASE_PATH");
    expect(dockerfile).toContain("prefix + '/api/v1/health'");
    expect(dockerfile).toContain("deploy/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh");
    expect(dockerfile).toContain("chmod 0755 /usr/local/bin/docker-entrypoint.sh");
    expect(dockerfile).not.toContain("--chmod=");
    expect(dockerfile).toContain('ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]');
    expect(dockerfile).toContain("WORKDIR /app");
    expect(dockerfile).toContain('CMD ["bun", "apps/server/dist/index.js"]');
    expect(readRepo(".dockerignore")).not.toMatch(/^packaging$/m);
    expect(readRepo(".dockerignore")).not.toMatch(/^deploy$/m);
    expect(readRepo("docs/DEPLOYMENT.md")).toContain("1000:1000");

    const splitCompose = readRepo("docker-compose.split.yml");
    const workerSection = /^\s{2}inkade-worker:\n((?:\s{4,}.*\n)+)/m.exec(splitCompose)?.[1] ?? "";
    expect(workerSection).toContain('command: ["bun", "apps/server/dist/worker.js"]');
    expect(workerSection).toContain("INKADE_WORKER_MAX_RSS_MB: ${INKADE_WORKER_MAX_RSS_MB:-}");
    expect(workerSection).not.toContain("INKADE_WORKER_MAX_RSS_MB: ${INKADE_WORKER_MAX_RSS_MB:-768}");
  });

  test("desktop Tauri config bundles web-dist, wires entitlements, allows https sandbox frames, and sidecar pins loopback HOST", () => {
    const conf = JSON.parse(readRepo("apps/desktop/src-tauri/tauri.conf.json")) as {
      bundle: { resources?: Record<string, string>; macOS?: { entitlements?: string } };
      app: { security: { csp: string } };
    };
    expect(conf.bundle.resources?.["../../web/dist"]).toBe("web-dist");
    expect(conf.bundle.macOS?.entitlements).toBe("entitlements.plist");
    expect(existsSync(join(REPO_ROOT, "apps/desktop/src-tauri", conf.bundle.macOS?.entitlements ?? ""))).toBe(true);
    const frameSrc = /frame-src([^;]+)/.exec(conf.app.security.csp)?.[1] ?? "";
    expect(frameSrc).toContain("https:");
    const lifecycle = readRepo("apps/desktop/src-tauri/src/sidecar/lifecycle.rs");
    expect(lifecycle).toContain('.env("HOST", "127.0.0.1")');
  });

  test("root scripts expose build:sidecar, build:desktop, init:env, privacy and version parity gates", () => {
    const pkg = JSON.parse(readRepo("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["build:sidecar"]).toContain("scripts/build-sidecar.ts");
    expect(pkg.scripts["build:desktop"]).toContain("build:sidecar");
    expect(pkg.scripts["init:env"]).toContain("scripts/init-env.ts");
    expect(pkg.scripts["check:privacy-hygiene"]).toContain("scripts/check-privacy-hygiene.ts");
    expect(pkg.scripts["check:version-parity"]).toContain("scripts/check-version-parity.ts");
  });
});

describe("check:artifacts is read-only and fails on clipper manifest drift", () => {
  test("runs only clipper bundle verification and fails without auto-rebuilding when verify reports drift", async () => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { runArtifactChecks } = await import("./check-artifacts.ts");
    const root = mkdtempSync(join(tmpdir(), "inkade-clipper-drift-"));
    try {
      mkdirSync(join(root, "apps/clipper/dist/chrome"), { recursive: true });
      mkdirSync(join(root, "apps/clipper/dist/firefox"), { recursive: true });
      writeFileSync(join(root, "apps/clipper/package.json"), JSON.stringify({ name: "@inkade/clipper", version: "0.1.0" }));
      for (const rel of ["dist/manifest.json", "dist/chrome/manifest.json", "dist/firefox/manifest.json"]) {
        writeFileSync(join(root, "apps/clipper", rel), JSON.stringify({ manifest_version: 3, version: "0.2.0" }));
      }
      const commands: string[][] = [];
      const passed = await runArtifactChecks(root, (spec) => {
        commands.push([...spec.cmd]);
        return Promise.resolve({
          label: spec.label,
          exitCode: spec.cmd.some((part) => part.includes("verify-bundles.ts")) ? 1 : 0,
          durationMs: 0,
          stdout: "",
          stderr: "manifest version drift",
        });
      });
      expect(passed).toBe(false);
      expect(commands).toEqual([["bun", "run", "apps/clipper/scripts/verify-bundles.ts"]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("check:artifacts fails on ADE plugin bridge hash drift without rebuilding", () => {
  test("fails parity audit when embedded CLI bridges drift from packages/cli/dist", async () => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { runArtifactChecks } = await import("./check-artifacts.ts");
    const root = mkdtempSync(join(tmpdir(), "inkade-ade-drift-"));
    const plugins = ["antigravity", "claude-code", "codex", "copilot", "cursor", "opencode", "pi"];
    const bridgeRel = "skills/inkade/bin/inkade-bridge.mjs";
    const canonical = "export const bridge = 'current';\n";
    try {
      mkdirSync(join(root, "packages/cli/dist"), { recursive: true });
      writeFileSync(join(root, "packages/cli/dist/inkade-bridge.mjs"), canonical);
      for (const plugin of plugins) {
        const dest = join(root, "dist/ade-plugins", plugin, bridgeRel);
        mkdirSync(join(dest, ".."), { recursive: true });
        writeFileSync(dest, "export const bridge = 'stale';\n");
      }
      const commands: string[][] = [];
      const passed = await runArtifactChecks(root, (spec) => {
        commands.push([...spec.cmd]);
        return Promise.resolve({ label: spec.label, exitCode: 0, durationMs: 0, stdout: "", stderr: "" });
      });
      expect(passed).toBe(false);
      expect(commands).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
