#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
export const EXTERNAL_MANIFEST_REL = "apps/server/dist/external-manifest.json";
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export interface PrepareDockerRuntimeDepsOptions {
  readonly rootDir?: string | undefined; readonly manifestPath?: string | undefined; readonly outputDir?: string | undefined;
}
export interface PrepareDockerRuntimeDepsResult {
  readonly manifestPath: string; readonly outputDir: string; readonly packageJsonPath: string;
  readonly dependencies: Readonly<Record<string, string>>;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
function extractPackageName(specifier: string): string | null {
  const trimmed = specifier.trim();
  if (!trimmed || /^(?:\.|\/|node:|bun:)/.test(trimmed)) return null;
  const segments = trimmed.split("/");
  let name: string | null;
  if (trimmed.startsWith("@")) name = segments.length >= 2 && segments[1] ? `${segments[0]}/${segments[1]}` : null;
  else name = segments[0] ?? null;
  return name && !name.includes("*") ? name : null;
}
/** Validates and normalizes `external-manifest.json` `externalPackages` entries. */
export function parseRuntimeDepsExternalPackages(value: unknown): readonly string[] | null {
  if (!isRecord(value) || !Array.isArray(value.externalPackages)) return null;
  const packages = new Set<string>();
  for (const item of value.externalPackages) {
    if (typeof item !== "string") return null;
    const name = extractPackageName(item);
    if (name === null) return null;
    packages.add(name);
  }
  return [...packages].sort();
}
function candidateNodeModulesDirs(rootDir: string): readonly string[] {
  const dirs = [join(rootDir, "node_modules")];
  for (const group of ["apps", "packages"]) {
    const groupDir = join(rootDir, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(join(groupDir, entry.name, "node_modules"));
    }
  }
  return dirs;
}
/** Resolves the exact installed version from workspace/root `node_modules` (never `.bun/`). */
export function resolveInstalledPackageVersion(packageName: string, rootDir: string = REPO_ROOT): string | null {
  for (const nodeModulesDir of candidateNodeModulesDirs(rootDir)) {
    const manifestPath = join(nodeModulesDir, packageName, "package.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const raw: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (!isRecord(raw) || typeof raw.version !== "string") return null;
      return EXACT_VERSION_RE.test(raw.version) ? raw.version : null;
    } catch { return null; }
  }
  return null;
}
/** Writes a minimal `package.json` pinning only locked exact versions from the external manifest. */
export function prepareDockerRuntimeDeps(options: PrepareDockerRuntimeDepsOptions = {}): PrepareDockerRuntimeDepsResult {
  const rootDir = resolve(options.rootDir ?? REPO_ROOT);
  const manifestPath = resolve(rootDir, options.manifestPath ?? EXTERNAL_MANIFEST_REL);
  const outputDir = resolve(rootDir, options.outputDir ?? "runtime-deps");
  if (!existsSync(manifestPath)) throw new Error(`Missing external manifest at ${manifestPath}`);
  let manifestRaw: unknown;
  try { manifestRaw = JSON.parse(readFileSync(manifestPath, "utf8")); }
  catch (err) {
    throw new Error(`Invalid external manifest JSON at ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const packageNames = parseRuntimeDepsExternalPackages(manifestRaw);
  if (packageNames === null) throw new Error(`Invalid external manifest at ${manifestPath}: expected externalPackages:string[]`);
  const dependencies: Record<string, string> = {};
  for (const name of packageNames) {
    const version = resolveInstalledPackageVersion(name, rootDir);
    if (version === null) throw new Error(`Unable to resolve installed exact version for runtime package "${name}"`);
    dependencies[name] = version;
  }
  const packageJsonPath = join(outputDir, "package.json");
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(packageJsonPath, `${JSON.stringify({ dependencies }, null, 2)}\n`, "utf8");
  return { manifestPath, outputDir, packageJsonPath, dependencies };
}
if (import.meta.main) {
  const result = prepareDockerRuntimeDeps({ outputDir: process.argv[2] ?? "runtime-deps" });
  const pins = Object.entries(result.dependencies).map(([name, version]) => `${name}@${version}`).join(", ");
  console.log(`[prepare-docker-runtime-deps] wrote ${result.packageJsonPath} (${pins})`);
}
