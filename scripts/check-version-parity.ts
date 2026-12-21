#!/usr/bin/env bun
/** Enforces a single release version across root, workspaces, Tauri/Cargo, Mobile, Clipper, ADE plugins, and INKADE_VERSION. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");

export interface VersionSurface {
  readonly label: string;
  readonly path: string;
  readonly version: string;
}

export interface VersionParityAudit {
  readonly passed: boolean;
  readonly expected: string | null;
  readonly surfaces: readonly VersionSurface[];
  readonly mismatches: readonly string[];
}

function readText(path: string): string | null {
  if (!existsSync(path)) return null;
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    console.error(
      `[check:version-parity] Failed to read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

function readJsonVersion(path: string): string | null {
  const text = readText(path);
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" &&
      parsed !== null &&
      "version" in parsed &&
      typeof parsed.version === "string"
      ? parsed.version
      : null;
  } catch (error) {
    console.error(
      `[check:version-parity] Failed to parse JSON ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

function readCargoPackageVersion(path: string): string | null {
  const text = readText(path);
  if (text === null) return null;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === "[package]");
  if (start < 0) return null;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^\s*\[/.test(line)) break;
    const match = /^version\s*=\s*"([^"]+)"/.exec(line.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}

function readCargoLockPackageVersion(path: string, packageName: string): string | null {
  const text = readText(path);
  if (text === null) return null;
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    if (name !== packageName) continue;
    return /^version = "([^"]+)"/m.exec(block)?.[1] ?? null;
  }
  return null;
}

function readExpoConfigVersion(path: string): string | null {
  const text = readText(path);
  if (text === null) return null;
  return /\bversion:\s*"([^"]+)"/.exec(text)?.[1] ?? null;
}

function readInkadeVersion(path: string): string | null {
  const text = readText(path);
  if (text === null) return null;
  return /export\s+const\s+INKADE_VERSION\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? null;
}

/** Collects every declared version surface under the repository root. */
export function collectVersionSurfaces(repoRoot: string): {
  readonly expected: string | null;
  readonly surfaces: readonly VersionSurface[];
} {
  const rootPkg = join(repoRoot, "package.json");
  const expected = readJsonVersion(rootPkg);
  const surfaces: VersionSurface[] = [];
  const push = (label: string, relPath: string, version: string | null): void => {
    surfaces.push({ label, path: relPath, version: version ?? "<missing>" });
  };

  push("root", "package.json", expected);
  for (const group of ["packages", "apps"]) {
    const dir = join(repoRoot, group);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (group === "apps" && entry.name === "clipper") continue;
      const rel = `${group}/${entry.name}/package.json`;
      const abs = join(repoRoot, rel);
      if (!existsSync(abs)) continue;
      push(rel.replace(/\/package\.json$/, ""), rel, readJsonVersion(abs));
    }
  }
  push(
    "desktop-tauri-config",
    "apps/desktop/src-tauri/tauri.conf.json",
    readJsonVersion(join(repoRoot, "apps/desktop/src-tauri/tauri.conf.json")),
  );
  push(
    "desktop-cargo-toml",
    "apps/desktop/src-tauri/Cargo.toml",
    readCargoPackageVersion(join(repoRoot, "apps/desktop/src-tauri/Cargo.toml")),
  );
  push(
    "desktop-cargo-lock",
    "apps/desktop/src-tauri/Cargo.lock",
    readCargoLockPackageVersion(
      join(repoRoot, "apps/desktop/src-tauri/Cargo.lock"),
      "inkade-desktop",
    ),
  );
  push(
    "mobile-expo-config",
    "apps/mobile/app.config.ts",
    readExpoConfigVersion(join(repoRoot, "apps/mobile/app.config.ts")),
  );
  push(
    "clipper",
    "apps/clipper/package.json",
    readJsonVersion(join(repoRoot, "apps/clipper/package.json")),
  );
  push(
    "ade-plugins-manifest",
    "packaging/ade-plugins/manifest.json",
    readJsonVersion(join(repoRoot, "packaging/ade-plugins/manifest.json")),
  );
  push(
    "core-INKADE_VERSION",
    "packages/core/src/version.ts",
    readInkadeVersion(join(repoRoot, "packages/core/src/version.ts")),
  );
  return { expected, surfaces };
}

export function auditVersionParity(repoRoot: string = REPO_ROOT): VersionParityAudit {
  const { expected, surfaces } = collectVersionSurfaces(repoRoot);
  const mismatches: string[] = [];
  if (!expected) {
    mismatches.push("root package.json version is missing or unparseable");
    return { passed: false, expected: null, surfaces, mismatches };
  }
  for (const surface of surfaces) {
    if (surface.version !== expected) {
      mismatches.push(
        `${surface.label} (${surface.path}) = ${surface.version}, expected ${expected}`,
      );
    }
  }
  return { passed: mismatches.length === 0, expected, surfaces, mismatches };
}

function main(): void {
  const result = auditVersionParity(REPO_ROOT);
  if (!result.passed) {
    console.error(`[check:version-parity] FAIL (${result.mismatches.length} mismatch(es)):`);
    for (const mismatch of result.mismatches) console.error(`  - ${mismatch}`);
    process.exit(1);
  }
  console.log(
    `[check:version-parity] PASS: ${result.surfaces.length} version surfaces aligned to ${result.expected}.`,
  );
}

if (import.meta.main) main();
