#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
export const EXTERNAL_MANIFEST_REL = "apps/server/dist/external-manifest.json";
const BUN_LOCK_REL = "bun.lock";
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PRODUCTION_DEP_FIELDS = ["dependencies", "optionalDependencies"] as const;
export interface PrepareDockerRuntimeDepsOptions {
  readonly rootDir?: string | undefined; readonly manifestPath?: string | undefined; readonly outputDir?: string | undefined;
}
export interface PrepareDockerRuntimeDepsResult {
  readonly manifestPath: string; readonly outputDir: string; readonly packageJsonPath: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly overrides: Readonly<Record<string, string>>;
}
export interface RuntimeDepsLockfileSummary {
  readonly lockfilePath: string; readonly packageCount: number; readonly declaredCount: number; readonly lockfileBytes: number;
}
export type RuntimeDepsLockfileRunner = (outputDir: string) => Promise<number>;
export interface PrepareDockerRuntimeDepsCliOptions {
  readonly outputDir: string; readonly generateLockfile: boolean; readonly verifyLockfile: boolean;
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
function readInstalledPackageManifest(packageName: string, rootDir: string): Record<string, unknown> | null {
  for (const nodeModulesDir of candidateNodeModulesDirs(rootDir)) {
    const manifestPath = join(nodeModulesDir, packageName, "package.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const raw: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
      return isRecord(raw) ? raw : null;
    } catch { return null; }
  }
  return null;
}
/** Resolves the exact installed version from workspace/root `node_modules` (never `.bun/`). */
export function resolveInstalledPackageVersion(packageName: string, rootDir: string = REPO_ROOT): string | null {
  const raw = readInstalledPackageManifest(packageName, rootDir);
  if (raw === null || typeof raw.version !== "string") return null;
  return EXACT_VERSION_RE.test(raw.version) ? raw.version : null;
}
function productionDependencyNames(manifest: Record<string, unknown>): readonly string[] {
  const names = new Set<string>();
  for (const field of PRODUCTION_DEP_FIELDS) {
    const deps = manifest[field];
    if (!isRecord(deps)) continue;
    for (const depName of Object.keys(deps)) {
      const name = extractPackageName(depName);
      if (name !== null) names.add(name);
    }
  }
  return [...names].sort();
}
interface LockPackageEntry {
  readonly name: string; readonly version: string; readonly dependencies: readonly string[];
}
function parseLockPackageEntry(entry: unknown): LockPackageEntry | null {
  if (!Array.isArray(entry) || typeof entry[0] !== "string") return null;
  const id = entry[0];
  const at = id.lastIndexOf("@");
  if (at <= 0) return null;
  const name = id.slice(0, at);
  const version = id.slice(at + 1);
  if (!EXACT_VERSION_RE.test(version)) return null;
  const meta = isRecord(entry[2]) ? entry[2] : {};
  return { name, version, dependencies: productionDependencyNames(meta) };
}
function readBunLockPackages(rootDir: string): Readonly<Record<string, unknown>> | null {
  const lockPath = join(rootDir, BUN_LOCK_REL);
  if (!existsSync(lockPath)) return null;
  try {
    const parsed: unknown = Bun.JSONC.parse(readFileSync(lockPath, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.packages)) return null;
    return parsed.packages;
  } catch { return null; }
}
function resolveLockPackage(packages: Readonly<Record<string, unknown>>, packageName: string): LockPackageEntry | null {
  const direct = packages[packageName];
  if (direct !== undefined) return parseLockPackageEntry(direct);
  const nestedKeys = Object.keys(packages).filter((key) => key.endsWith(`/${packageName}`)).sort();
  for (const key of nestedKeys) {
    const parsed = parseLockPackageEntry(packages[key]);
    if (parsed !== null && parsed.name === packageName) return parsed;
  }
  return null;
}
function collectLockfileRuntimeClosure(rootDir: string, rootPackages: readonly string[]): Readonly<Record<string, string>> | null {
  const packages = readBunLockPackages(rootDir);
  if (packages === null) return null;
  const resolved = new Map<string, string>();
  const queue = [...rootPackages];
  while (queue.length > 0) {
    const name = queue.shift();
    if (name === undefined) break;
    const entry = resolveLockPackage(packages, name);
    if (entry === null) throw new Error(`Unable to resolve lockfile entry for runtime package "${name}"`);
    const existing = resolved.get(entry.name);
    if (existing !== undefined) {
      if (existing !== entry.version) throw new Error(`Conflicting lockfile versions for runtime package "${entry.name}": ${existing} vs ${entry.version}`);
      continue;
    }
    resolved.set(entry.name, entry.version);
    queue.push(...entry.dependencies);
  }
  return Object.fromEntries([...resolved.entries()].sort(([a], [b]) => a.localeCompare(b)));
}
function collectNodeModulesRuntimeClosure(rootDir: string, rootPackages: readonly string[]): Readonly<Record<string, string>> {
  const resolved = new Map<string, string>();
  const queue = [...rootPackages];
  while (queue.length > 0) {
    const name = queue.shift();
    if (name === undefined) break;
    const manifest = readInstalledPackageManifest(name, rootDir);
    if (manifest === null || typeof manifest.version !== "string" || !EXACT_VERSION_RE.test(manifest.version)) {
      throw new Error(`Unable to resolve installed exact version for runtime package "${name}"`);
    }
    const existing = resolved.get(name);
    if (existing !== undefined) {
      if (existing !== manifest.version) throw new Error(`Conflicting installed versions for runtime package "${name}": ${existing} vs ${manifest.version}`);
      continue;
    }
    resolved.set(name, manifest.version);
    queue.push(...productionDependencyNames(manifest));
  }
  return Object.fromEntries([...resolved.entries()].sort(([a], [b]) => a.localeCompare(b)));
}
function collectRuntimeClosure(rootDir: string, rootPackages: readonly string[]): Readonly<Record<string, string>> {
  return collectLockfileRuntimeClosure(rootDir, rootPackages) ?? collectNodeModulesRuntimeClosure(rootDir, rootPackages);
}
/** Writes a minimal `package.json` pinning exact top-level deps and transitive `overrides`. */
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
  const closure = collectRuntimeClosure(rootDir, packageNames);
  const rootSet = new Set(packageNames);
  const overrides: Record<string, string> = {};
  for (const [name, version] of Object.entries(closure)) {
    if (rootSet.has(name)) {
      if (dependencies[name] !== version) {
        throw new Error(`Lockfile version mismatch for runtime package "${name}": installed ${dependencies[name] ?? "missing"} vs locked ${version}`);
      }
      continue;
    }
    overrides[name] = version;
  }
  const packageJsonPath = join(outputDir, "package.json");
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(packageJsonPath, `${JSON.stringify({ dependencies, overrides }, null, 2)}\n`, "utf8");
  return { manifestPath, outputDir, packageJsonPath, dependencies, overrides };
}
function readRuntimeDepsManifestFields(packageJsonPath: string): {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly overrides: Readonly<Record<string, string>>;
} {
  if (!existsSync(packageJsonPath)) throw new Error(`Missing runtime deps package.json at ${packageJsonPath}`);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(packageJsonPath, "utf8")); }
  catch (err) {
    throw new Error(`Invalid runtime deps package.json at ${packageJsonPath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(raw)) throw new Error(`Invalid runtime deps package.json at ${packageJsonPath}: expected object`);
  const manifest = raw;
  const readExactPins = (field: "dependencies" | "overrides"): Readonly<Record<string, string>> => {
    const value = manifest[field];
    if (!isRecord(value)) throw new Error(`Invalid ${field} in runtime deps package.json at ${packageJsonPath}`);
    const pins: Record<string, string> = {};
    for (const [name, version] of Object.entries(value)) {
      if (typeof version !== "string" || !EXACT_VERSION_RE.test(version)) {
        throw new Error(`Non-exact ${field} version for "${name}" in ${packageJsonPath}: ${String(version)}`);
      }
      pins[name] = version;
    }
    return pins;
  };
  const dependencies = readExactPins("dependencies");
  const overrides = readExactPins("overrides");
  for (const [name, version] of Object.entries(overrides)) {
    const dependencyVersion = dependencies[name];
    if (dependencyVersion !== undefined && dependencyVersion !== version) {
      throw new Error(`Conflicting dependency/override versions for "${name}": ${dependencyVersion} vs ${version}`);
    }
  }
  return { dependencies, overrides };
}
function parseLockedRuntimePackages(
  packages: Readonly<Record<string, unknown>>,
  lockfilePath: string,
): ReadonlyMap<string, { readonly version: string; readonly integrity: string }> {
  const locked = new Map<string, { readonly version: string; readonly integrity: string }>();
  for (const [key, entry] of Object.entries(packages)) {
    if (!Array.isArray(entry)) {
      throw new Error(`Invalid lockfile package entry "${key}" in ${lockfilePath}`);
    }
    const rawEntry: readonly unknown[] = entry as readonly unknown[];
    const id = rawEntry[0];
    if (typeof id !== "string") {
      throw new Error(`Invalid lockfile package entry "${key}" in ${lockfilePath}`);
    }
    const at = id.lastIndexOf("@");
    if (at <= 0) throw new Error(`Invalid lockfile package id "${id}" for "${key}" in ${lockfilePath}`);
    const name = id.slice(0, at);
    const version = id.slice(at + 1);
    if (!EXACT_VERSION_RE.test(version)) {
      throw new Error(`Non-exact locked version for "${name}" in ${lockfilePath}: ${version}`);
    }
    const integrity = rawEntry[3];
    if (typeof integrity !== "string" || !/^sha(?:256|384|512)-/.test(integrity)) {
      throw new Error(`Lockfile entry "${key}" (${id}) in ${lockfilePath} is missing a sha integrity hash`);
    }
    const existing = locked.get(name);
    if (existing !== undefined && existing.version !== version) {
      throw new Error(`Conflicting locked versions for "${name}" in ${lockfilePath}: ${existing.version} vs ${version}`);
    }
    locked.set(name, { version, integrity });
  }
  return locked;
}
export interface VerifyRuntimeDepsLockfileOptions {
  readonly rootLockfilePath?: string | undefined;
}
function parseRootLockfileIntegrities(rootLockfilePath: string): ReadonlyMap<string, string> {
  if (!existsSync(rootLockfilePath)) throw new Error(`Missing root lockfile at ${rootLockfilePath}`);
  let parsed: unknown;
  try { parsed = Bun.JSONC.parse(readFileSync(rootLockfilePath, "utf8")); }
  catch (err) {
    throw new Error(`Invalid root lockfile JSONC at ${rootLockfilePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.packages)) {
    throw new Error(`Invalid root lockfile at ${rootLockfilePath}: missing packages map`);
  }
  const integrities = new Map<string, string>();
  for (const [key, entry] of Object.entries(parsed.packages)) {
    if (!Array.isArray(entry)) continue;
    const rawEntry: readonly unknown[] = entry as readonly unknown[];
    const id = rawEntry[0];
    const integrity = rawEntry[3];
    if (typeof id !== "string" || typeof integrity !== "string" || !/^sha(?:256|384|512)-/.test(integrity)) continue;
    const at = id.lastIndexOf("@");
    if (at <= 0) continue;
    const name = id.slice(0, at);
    const version = id.slice(at + 1);
    if (!EXACT_VERSION_RE.test(version)) continue;
    const pkgKey = `${name}@${version}`;
    const existing = integrities.get(pkgKey);
    if (existing !== undefined && existing !== integrity) {
      throw new Error(`Conflicting integrity hashes for "${pkgKey}" in ${rootLockfilePath} (entry "${key}")`);
    }
    integrities.set(pkgKey, integrity);
  }
  return integrities;
}
/** Validates that `bun.lock` pins every declared runtime dependency/override with exact versions and sha integrity. */
export function verifyRuntimeDepsLockfile(
  outputDir: string = "runtime-deps",
  options: VerifyRuntimeDepsLockfileOptions = {},
): RuntimeDepsLockfileSummary {
  const resolvedOutputDir = resolve(outputDir);
  const { dependencies, overrides } = readRuntimeDepsManifestFields(join(resolvedOutputDir, "package.json"));
  const expected: Readonly<Record<string, string>> = { ...overrides, ...dependencies };
  const declaredCount = Object.keys(expected).length;
  const lockfilePath = join(resolvedOutputDir, BUN_LOCK_REL);
  if (!existsSync(lockfilePath)) {
    throw new Error(`Missing runtime deps lockfile at ${lockfilePath}; run bun install --lockfile-only --production`);
  }
  const lockfileBytes = statSync(lockfilePath).size;
  if (lockfileBytes <= 0) throw new Error(`Runtime deps lockfile is empty at ${lockfilePath}`);
  let parsed: unknown;
  try { parsed = Bun.JSONC.parse(readFileSync(lockfilePath, "utf8")); }
  catch (err) {
    throw new Error(`Invalid runtime deps lockfile JSONC at ${lockfilePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.packages)) {
    throw new Error(`Invalid runtime deps lockfile at ${lockfilePath}: missing packages map`);
  }
  const locked = parseLockedRuntimePackages(parsed.packages, lockfilePath);
  for (const [name, version] of Object.entries(expected)) {
    const entry = locked.get(name);
    if (entry === undefined) throw new Error(`Runtime deps lockfile is missing "${name}@${version}" in ${lockfilePath}`);
    if (entry.version !== version) {
      throw new Error(`Runtime deps lockfile version mismatch for "${name}": expected ${version}, locked ${entry.version}`);
    }
  }
  const unexpected = [...locked.keys()].filter((name) => expected[name] === undefined).sort();
  if (unexpected.length > 0) {
    throw new Error(`Runtime deps lockfile contains unexpected packages: ${unexpected.join(", ")}`);
  }
  if (locked.size !== declaredCount) {
    throw new Error(`Runtime deps lockfile package count ${locked.size} does not match declared count ${declaredCount}`);
  }
  if (options.rootLockfilePath !== undefined) {
    const resolvedRootLockfile = resolve(options.rootLockfilePath);
    const rootIntegrities = parseRootLockfileIntegrities(resolvedRootLockfile);
    for (const [name, entry] of locked.entries()) {
      const pkgKey = `${name}@${entry.version}`;
      const expectedIntegrity = rootIntegrities.get(pkgKey);
      if (expectedIntegrity === undefined) {
        throw new Error(`Root lockfile ${resolvedRootLockfile} is missing entry for "${pkgKey}"`);
      }
      if (entry.integrity !== expectedIntegrity) {
        throw new Error(`Runtime deps lockfile integrity mismatch for "${pkgKey}": expected ${expectedIntegrity}, got ${entry.integrity}`);
      }
    }
  }
  return { lockfilePath, packageCount: locked.size, declaredCount, lockfileBytes };
}
async function defaultRuntimeDepsLockfileRunner(outputDir: string): Promise<number> {
  const proc = Bun.spawn(["bun", "install", "--lockfile-only", "--production"], {
    cwd: outputDir, stdout: "pipe", stderr: "pipe",
  });
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (exitCode !== 0) {
    throw new Error(`bun install --lockfile-only --production failed (${exitCode}) in ${outputDir}:\n${stderr}`);
  }
  return exitCode;
}
/** Runs `bun install --lockfile-only --production` in `outputDir`, then verifies the generated lockfile. */
export async function generateRuntimeDepsLockfile(
  outputDir: string = "runtime-deps",
  options: { readonly runLockfileInstall?: RuntimeDepsLockfileRunner; readonly rootLockfilePath?: string | undefined } = {},
): Promise<RuntimeDepsLockfileSummary> {
  const resolvedOutputDir = resolve(outputDir);
  const exitCode = await (options.runLockfileInstall ?? defaultRuntimeDepsLockfileRunner)(resolvedOutputDir);
  if (exitCode !== 0) {
    throw new Error(`bun install --lockfile-only --production exited ${exitCode} in ${resolvedOutputDir}`);
  }
  return verifyRuntimeDepsLockfile(resolvedOutputDir, { rootLockfilePath: options.rootLockfilePath });
}
export function parsePrepareDockerRuntimeDepsCliArgs(argv: readonly string[]): PrepareDockerRuntimeDepsCliOptions {
  let outputDir = "runtime-deps";
  let generateLockfile = false;
  let verifyLockfile = false;
  for (const arg of argv) {
    if (arg === "--lockfile") generateLockfile = true;
    else if (arg === "--verify-lockfile") verifyLockfile = true;
    else if (arg.startsWith("-")) throw new Error(`Unknown prepare-docker-runtime-deps option: ${arg}`);
    else outputDir = arg;
  }
  return { outputDir, generateLockfile, verifyLockfile };
}
if (import.meta.main) {
  const options = parsePrepareDockerRuntimeDepsCliArgs(process.argv.slice(2));
  const rootLockfilePath = join(REPO_ROOT, BUN_LOCK_REL);
  if (options.verifyLockfile && !options.generateLockfile) {
    const lock = verifyRuntimeDepsLockfile(options.outputDir, { rootLockfilePath });
    console.log(`[prepare-docker-runtime-deps] verified ${lock.lockfilePath} (packages=${lock.packageCount}, bytes=${lock.lockfileBytes}, sha-integrity=ok, root-lock-match=ok)`);
  } else {
    const result = prepareDockerRuntimeDeps({ outputDir: options.outputDir });
    const pins = Object.entries(result.dependencies).map(([name, version]) => `${name}@${version}`).join(", ");
    console.log(`[prepare-docker-runtime-deps] wrote ${result.packageJsonPath} (${pins}; overrides=${Object.keys(result.overrides).length})`);
    if (options.generateLockfile) {
      const lock = await generateRuntimeDepsLockfile(result.outputDir, { rootLockfilePath });
      console.log(`[prepare-docker-runtime-deps] generated and verified ${lock.lockfilePath} (packages=${lock.packageCount}, bytes=${lock.lockfileBytes}, sha-integrity=ok, root-lock-match=ok)`);
    }
  }
}
