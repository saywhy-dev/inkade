import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { auditVersionParity, collectVersionSurfaces } from "./check-version-parity.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function write(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function seedVersionRepo(root: string, version = "0.1.0"): void {
  write(root, "package.json", JSON.stringify({ name: "inkade", version }));
  write(root, "packages/core/package.json", JSON.stringify({ name: "@inkade/core", version }));
  write(root, "packages/core/src/version.ts", `export const INKADE_VERSION = "${version}" as const;\n`);
  write(root, "apps/mobile/package.json", JSON.stringify({ name: "@inkade/mobile", version }));
  write(
    root,
    "apps/mobile/app.config.ts",
    `export default () => ({ version: "${version}", ios: { buildNumber: "1" }, android: { versionCode: 1 } });\n`,
  );
  write(root, "apps/clipper/package.json", JSON.stringify({ name: "@inkade/clipper", version }));
  write(root, "apps/clipper/scripts/manifests.ts", "export {};\n");
  write(
    root,
    "apps/desktop/src-tauri/tauri.conf.json",
    JSON.stringify({ productName: "Inkade", version }),
  );
  write(
    root,
    "apps/desktop/src-tauri/Cargo.toml",
    `[package]\nname = "inkade-desktop"\nversion = "${version}"\n`,
  );
  write(
    root,
    "apps/desktop/src-tauri/Cargo.lock",
    `version = 4\n\n[[package]]\nname = "inkade-desktop"\nversion = "${version}"\n`,
  );
  write(root, "packaging/ade-plugins/manifest.json", JSON.stringify({ name: "inkade", version }));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("version parity gate (P1-09)", () => {
  test("repository version surfaces all align to the root version", () => {
    const result = auditVersionParity(REPO_ROOT);
    expect(result.mismatches).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.surfaces.length).toBeGreaterThanOrEqual(15);
  });

  test("flags any drifted workspace, Tauri, Cargo, Mobile, Clipper, ADE plugins, or INKADE_VERSION surface", () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-version-parity-"));
    tempDirs.push(root);
    seedVersionRepo(root);
    expect(auditVersionParity(root).passed).toBe(true);

    write(root, "apps/clipper/package.json", JSON.stringify({ name: "@inkade/clipper", version: "0.2.0" }));
    write(root, "packaging/ade-plugins/manifest.json", JSON.stringify({ name: "inkade", version: "0.2.0" }));
    write(root, "packages/core/src/version.ts", 'export const INKADE_VERSION = "0.2.0" as const;\n');
    const drifted = auditVersionParity(root);
    expect(drifted.passed).toBe(false);
    expect(drifted.mismatches.join("\n")).toContain("apps/clipper/package.json");
    expect(drifted.mismatches.join("\n")).toContain("packaging/ade-plugins/manifest.json");
    expect(drifted.mismatches.join("\n")).toContain("packages/core/src/version.ts");

    const surfaces = collectVersionSurfaces(root).surfaces;
    expect(surfaces.some((s) => s.label === "mobile-expo-config")).toBe(true);
  });
});
