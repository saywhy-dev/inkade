import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  type Dirent,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/**
 * Zero-dependency runner-stage pruner for Docker production images.
 *
 * Prunes unreachable sibling-workspace, devDependencies, unused optionalPeerDependencies
 * (e.g. drizzle-orm -> expo-sqlite -> react-native/hermes-compiler, better-auth -> drizzle-kit/vue/typescript,
 * unpdf -> pdfjs-dist), and unreachable `packages/db/drizzle/` migration SQL files (server and
 * sidecar run with `useInlineMigrations: true`) from `node_modules/.bun` after
 * `bun install --frozen-lockfile --production --filter '@inkade/server'`.
 *
 * Keeps any externalized runtime packages declared in the optional
 * `apps/server/dist/external-manifest.json` (such as `gpt-tokenizer` and `shiki`) together with
 * their transitive dependency closures. Deliberately uses zero third-party imports because Bun's
 * filtered production install does not hoist `zod` or other deps into `/app/node_modules`.
 */

const SERVER_RUNTIME_WORKSPACES = [
  "apps/server",
  "packages/core",
  "packages/clipper-core",
  "packages/db",
] as const;

const UNUSED_WORKSPACE_DIRS = [
  "apps/mobile",
  "apps/clipper",
  "apps/desktop",
  "packages/ui",
  "packages/editor",
  "packages/editor-host",
  "packages/sdk",
  "packages/client-runtime",
  "packages/sync-engine",
  "packages/migration-core",
  "packages/i18n",
  "packages/cli",
  "packages/ade-kit",
] as const;

const PRUNED_SOURCE_DIRS = [
  "apps/server/src",
  "packages/core/src",
  "packages/db/src",
  "packages/clipper-core/src",
] as const;

const UNREACHABLE_DRIZZLE_DIR = "packages/db/drizzle";
const EXTERNAL_MANIFEST_REL_PATH = "apps/server/dist/external-manifest.json";

export interface PruneDockerRunnerOptions {
  readonly requireExternalManifest?: boolean | undefined;
}

export interface PeerDependencyMeta {
  readonly optional?: boolean | undefined;
}

export interface PackageManifest {
  readonly name?: string | undefined;
  readonly dependencies?: Readonly<Record<string, string>> | undefined;
  readonly optionalDependencies?: Readonly<Record<string, string>> | undefined;
  readonly peerDependencies?: Readonly<Record<string, string>> | undefined;
  readonly peerDependenciesMeta?: Readonly<Record<string, PeerDependencyMeta>> | undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOptionalStringRecord(
  value: unknown,
): Record<string, string> | undefined | null {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) return null;
  const entries: [string, string][] = [];
  for (const [key, entryValue] of Object.entries(value)) {
    if (typeof entryValue !== "string") return null;
    entries.push([key, entryValue]);
  }
  return Object.fromEntries(entries);
}

function parseOptionalPeerDependenciesMeta(
  value: unknown,
): Record<string, PeerDependencyMeta> | undefined | null {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) return null;
  const entries: [string, PeerDependencyMeta][] = [];
  for (const [key, entryValue] of Object.entries(value)) {
    if (!isPlainRecord(entryValue)) return null;
    const optionalFlag = entryValue.optional;
    if (optionalFlag !== undefined && typeof optionalFlag !== "boolean") return null;
    entries.push([key, optionalFlag === undefined ? {} : { optional: optionalFlag }]);
  }
  return Object.fromEntries(entries);
}

/**
 * Strict runtime validator for `package.json` manifests (zero third-party deps, zero casts).
 * Returns `null` when any recognized field violates its expected type.
 */
export function parsePackageManifest(value: unknown): PackageManifest | null {
  if (!isPlainRecord(value)) return null;
  if (value.name !== undefined && typeof value.name !== "string") return null;

  const dependencies = parseOptionalStringRecord(value.dependencies);
  if (dependencies === null) return null;

  const optionalDependencies = parseOptionalStringRecord(value.optionalDependencies);
  if (optionalDependencies === null) return null;

  const peerDependencies = parseOptionalStringRecord(value.peerDependencies);
  if (peerDependencies === null) return null;

  const peerDependenciesMeta = parseOptionalPeerDependenciesMeta(value.peerDependenciesMeta);
  if (peerDependenciesMeta === null) return null;

  return {
    ...(value.name !== undefined ? { name: value.name } : {}),
    ...(dependencies !== undefined ? { dependencies } : {}),
    ...(optionalDependencies !== undefined ? { optionalDependencies } : {}),
    ...(peerDependencies !== undefined ? { peerDependencies } : {}),
    ...(peerDependenciesMeta !== undefined ? { peerDependenciesMeta } : {}),
  };
}

function extractExternalPackageName(specifier: string): string | null {
  const trimmed = specifier.trim();
  if (
    !trimmed ||
    trimmed.startsWith(".") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("node:") ||
    trimmed.startsWith("bun:")
  ) {
    return null;
  }
  const segments = trimmed.split("/");
  let pkgName: string | null;
  if (trimmed.startsWith("@")) {
    pkgName = segments.length >= 2 && segments[1] ? `${segments[0]}/${segments[1]}` : null;
  } else {
    pkgName = segments[0] ?? null;
  }
  if (!pkgName || pkgName.includes("*")) return null;
  return pkgName;
}

function addExternalPackageList(raw: unknown, out: Set<string>): boolean {
  if (!Array.isArray(raw)) return false;
  for (const item of raw) {
    if (typeof item !== "string") return false;
    const pkgName = extractExternalPackageName(item);
    if (pkgName) out.add(pkgName);
  }
  return true;
}

/**
 * Parses `apps/server/dist/external-manifest.json` and extracts the union of package names
 * referenced by top-level `externalPackages` and per-entry `entries[].externalPackages` / `external`.
 */
export function parseExternalManifestPackages(value: unknown): Set<string> | null {
  if (!isPlainRecord(value)) return null;
  const packages = new Set<string>();
  let sawPackageList = false;

  if (value.externalPackages !== undefined) {
    if (!addExternalPackageList(value.externalPackages, packages)) return null;
    sawPackageList = true;
  }

  if (value.entries !== undefined) {
    if (!Array.isArray(value.entries)) return null;
    for (const entry of value.entries) {
      if (!isPlainRecord(entry)) return null;
      if (entry.externalPackages !== undefined) {
        if (!addExternalPackageList(entry.externalPackages, packages)) return null;
        sawPackageList = true;
      }
      if (entry.external !== undefined) {
        if (!addExternalPackageList(entry.external, packages)) return null;
        sawPackageList = true;
      }
    }
  }

  return sawPackageList ? packages : null;
}

function readExternalManifestPackages(
  rootDir: string,
  requireExternalManifest: boolean,
): Set<string> {
  const manifestPath = join(rootDir, EXTERNAL_MANIFEST_REL_PATH);
  if (!existsSync(manifestPath)) {
    if (requireExternalManifest) {
      throw new Error(`Missing required external manifest at ${manifestPath}`);
    }
    return new Set<string>();
  }
  const raw: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  const packages = parseExternalManifestPackages(raw);
  if (packages === null) {
    throw new Error(`Invalid external manifest at ${manifestPath}`);
  }
  return packages;
}

function readJsonFile(filePath: string): PackageManifest | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return parsePackageManifest(raw);
  } catch {
    return null;
  }
}

function resolveSymlinkTarget(linkPath: string): string | null {
  try {
    return realpathSync(linkPath);
  } catch {
    try {
      const target = readlinkSync(linkPath);
      return resolve(dirname(linkPath), target);
    } catch {
      return null;
    }
  }
}

function extractBunStoreEntry(bunStoreRoot: string, targetPath: string): string | null {
  const rel = relative(bunStoreRoot, targetPath);
  if (!rel || rel.startsWith("..") || rel.startsWith(sep)) {
    return null;
  }
  const firstSegment = rel.split(sep)[0];
  return firstSegment && firstSegment !== "." && firstSegment !== ".." ? firstSegment : null;
}

/**
 * Computes the set of package names a package actually needs at runtime:
 * `dependencies` + `optionalDependencies` + required (non-optional) `peerDependencies`.
 * Optional peer adapters (such as `drizzle-orm -> expo-sqlite`, `better-auth -> drizzle-kit/vue`,
 * `unpdf -> pdfjs-dist`) are excluded unless directly declared by a server workspace or
 * `apps/server/dist/external-manifest.json`.
 */
function requiredDepNamesFromManifest(pkg: PackageManifest): Set<string> {
  const names = new Set<string>();
  for (const dep of Object.keys(pkg.dependencies ?? {})) names.add(dep);
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) names.add(dep);
  for (const peer of Object.keys(pkg.peerDependencies ?? {})) {
    if (pkg.peerDependenciesMeta?.[peer]?.optional === true) continue;
    names.add(peer);
  }
  return names;
}

/**
 * Locates the primary package's own `package.json` inside `node_modules/.bun/<entry>/node_modules/`.
 * Bun stores the owning package as a real directory while its dependencies are symlinks.
 */
function findPrimaryPackageManifestInBunEntry(entryNmDir: string): PackageManifest | null {
  if (!existsSync(entryNmDir)) return null;
  for (const dirent of readdirSync(entryNmDir, { withFileTypes: true })) {
    if (dirent.name.startsWith(".")) continue;
    const fullPath = join(entryNmDir, dirent.name);
    if (dirent.name.startsWith("@") && dirent.isDirectory() && !dirent.isSymbolicLink()) {
      for (const scoped of readdirSync(fullPath, { withFileTypes: true })) {
        const scopedPath = join(fullPath, scoped.name);
        if (scoped.isDirectory() && !scoped.isSymbolicLink()) {
          const manifest = readJsonFile(join(scopedPath, "package.json"));
          if (manifest) return manifest;
        }
      }
      continue;
    }
    if (dirent.isDirectory() && !dirent.isSymbolicLink()) {
      const manifest = readJsonFile(join(fullPath, "package.json"));
      if (manifest) return manifest;
    }
  }
  return null;
}

function collectNodeModulesEntries(
  nmDir: string,
  bunStoreRoot: string,
  onStoreEntry: (entryName: string) => void,
  filterTopLevelNames?: ReadonlySet<string>,
): void {
  if (!existsSync(nmDir)) return;
  for (const dirent of readdirSync(nmDir, { withFileTypes: true })) {
    if (dirent.name === ".bun" || dirent.name === ".bin" || dirent.name === ".cache") continue;
    const fullPath = join(nmDir, dirent.name);
    if (dirent.name.startsWith("@")) {
      if (!dirent.isDirectory() && !dirent.isSymbolicLink()) continue;
      let scopedEntries: Dirent[] = [];
      try {
        scopedEntries = readdirSync(fullPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const scoped of scopedEntries) {
        const pkgName = `${dirent.name}/${scoped.name}`;
        if (filterTopLevelNames && !filterTopLevelNames.has(pkgName)) continue;
        const resolved = resolveSymlinkTarget(join(fullPath, scoped.name));
        if (!resolved) continue;
        const storeEntry = extractBunStoreEntry(bunStoreRoot, resolved);
        if (storeEntry) onStoreEntry(storeEntry);
      }
      continue;
    }
    if (filterTopLevelNames && !filterTopLevelNames.has(dirent.name)) continue;
    const resolved = resolveSymlinkTarget(fullPath);
    if (!resolved) continue;
    const storeEntry = extractBunStoreEntry(bunStoreRoot, resolved);
    if (storeEntry) onStoreEntry(storeEntry);
  }
}

function pruneDanglingLinksInNodeModules(nmDir: string): number {
  if (!existsSync(nmDir)) return 0;
  let removed = 0;
  for (const dirent of readdirSync(nmDir, { withFileTypes: true })) {
    if (dirent.name === ".bun") continue;
    const fullPath = join(nmDir, dirent.name);
    if (dirent.name.startsWith("@") && dirent.isDirectory() && !dirent.isSymbolicLink()) {
      for (const scoped of readdirSync(fullPath, { withFileTypes: true })) {
        const scopedPath = join(fullPath, scoped.name);
        const stat = lstatSync(scopedPath);
        if (stat.isSymbolicLink() && !existsSync(scopedPath)) {
          rmSync(scopedPath, { force: true });
          removed += 1;
        }
      }
      if (readdirSync(fullPath).length === 0) {
        rmSync(fullPath, { recursive: true, force: true });
      }
      continue;
    }
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink() && !existsSync(fullPath)) {
      rmSync(fullPath, { force: true });
      removed += 1;
    }
  }
  return removed;
}

export interface PruneRunnerResult {
  readonly keptStoreEntries: number;
  readonly removedStoreEntries: number;
  readonly removedDanglingLinks: number;
  readonly removedDrizzleMigrations: boolean;
  readonly externalManifestPackages: number;
}

function removeUnreachableDrizzleDir(rootDir: string): boolean {
  const drizzleDir = join(rootDir, UNREACHABLE_DRIZZLE_DIR);
  if (!existsSync(drizzleDir)) return false;
  rmSync(drizzleDir, { recursive: true, force: true });
  return true;
}

function removeUnusedWorkspacesAndWebSources(rootDir: string): void {
  for (const wsRel of UNUSED_WORKSPACE_DIRS) {
    const full = join(rootDir, wsRel);
    if (existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
    }
  }
  const webDir = join(rootDir, "apps/web");
  if (existsSync(webDir)) {
    for (const dirent of readdirSync(webDir, { withFileTypes: true })) {
      if (dirent.name === "dist") continue;
      rmSync(join(webDir, dirent.name), { recursive: true, force: true });
    }
  }
  for (const srcRel of PRUNED_SOURCE_DIRS) {
    const full = join(rootDir, srcRel);
    if (existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
    }
  }
}

export function pruneDockerRunnerModules(
  rootDir: string,
  options?: PruneDockerRunnerOptions,
): PruneRunnerResult {
  const externalManifestPackages = readExternalManifestPackages(
    rootDir,
    options?.requireExternalManifest === true,
  );
  const rootNm = join(rootDir, "node_modules");
  const bunStoreRoot = join(rootNm, ".bun");
  if (!existsSync(bunStoreRoot)) {
    return {
      keptStoreEntries: 0,
      removedStoreEntries: 0,
      removedDanglingLinks: 0,
      removedDrizzleMigrations: false,
      externalManifestPackages: externalManifestPackages.size,
    };
  }
  const canonicalBunStoreRoot = realpathSync(bunStoreRoot);

  const reachable = new Set<string>();
  const queue: string[] = [];
  const enqueue = (entryName: string): void => {
    if (reachable.has(entryName)) return;
    reachable.add(entryName);
    queue.push(entryName);
  };

  // Seed BFS with direct production dependencies declared by @inkade/server, its internal
  // workspaces, and any externalized runtime packages listed in external-manifest.json.
  const directDepNames = new Set<string>(externalManifestPackages);
  for (const wsRel of SERVER_RUNTIME_WORKSPACES) {
    const wsDir = join(rootDir, wsRel);
    const pkg = readJsonFile(join(wsDir, "package.json"));
    const wsDeps = pkg ? requiredDepNamesFromManifest(pkg) : new Set<string>();
    const seedDeps = new Set<string>(wsDeps);
    for (const extPkg of externalManifestPackages) seedDeps.add(extPkg);
    for (const dep of wsDeps) directDepNames.add(dep);
    collectNodeModulesEntries(join(wsDir, "node_modules"), canonicalBunStoreRoot, enqueue, seedDeps);
  }
  collectNodeModulesEntries(
    join(canonicalBunStoreRoot, "node_modules"),
    canonicalBunStoreRoot,
    enqueue,
    directDepNames,
  );
  collectNodeModulesEntries(rootNm, canonicalBunStoreRoot, enqueue, directDepNames);

  // Follow only dependencies + optionalDependencies + required peerDependencies (skip optional peers).
  while (queue.length > 0) {
    const entryName = queue.shift()!;
    const entryNmDir = join(canonicalBunStoreRoot, entryName, "node_modules");
    const manifest = findPrimaryPackageManifestInBunEntry(entryNmDir);
    const allowedDeps = manifest ? requiredDepNamesFromManifest(manifest) : undefined;
    collectNodeModulesEntries(entryNmDir, canonicalBunStoreRoot, enqueue, allowedDeps);
    // Also resolve hoisted deps from root node_modules/.bun/node_modules or root node_modules if missing locally
    if (allowedDeps && allowedDeps.size > 0) {
      collectNodeModulesEntries(
        join(canonicalBunStoreRoot, "node_modules"),
        canonicalBunStoreRoot,
        enqueue,
        allowedDeps,
      );
      collectNodeModulesEntries(rootNm, canonicalBunStoreRoot, enqueue, allowedDeps);
    }
  }

  // Delete unreachable `.bun/*` store entries.
  let removedStoreEntries = 0;
  for (const dirent of readdirSync(canonicalBunStoreRoot, { withFileTypes: true })) {
    if (dirent.name === "node_modules" || dirent.name.startsWith(".")) continue;
    if (!reachable.has(dirent.name)) {
      rmSync(join(canonicalBunStoreRoot, dirent.name), { recursive: true, force: true });
      removedStoreEntries += 1;
    }
  }

  removeUnusedWorkspacesAndWebSources(rootDir);
  const removedDrizzleMigrations = removeUnreachableDrizzleDir(rootDir);

  // Clean dangling symlinks across root, hoisted `.bun/node_modules`, workspaces, and surviving entries.
  let removedDanglingLinks = pruneDanglingLinksInNodeModules(rootNm);
  removedDanglingLinks += pruneDanglingLinksInNodeModules(join(canonicalBunStoreRoot, "node_modules"));
  for (const wsRel of SERVER_RUNTIME_WORKSPACES) {
    removedDanglingLinks += pruneDanglingLinksInNodeModules(join(rootDir, wsRel, "node_modules"));
  }
  for (const entryName of reachable) {
    removedDanglingLinks += pruneDanglingLinksInNodeModules(
      join(canonicalBunStoreRoot, entryName, "node_modules"),
    );
  }
  const binDir = join(rootNm, ".bin");
  if (existsSync(binDir)) {
    for (const dirent of readdirSync(binDir, { withFileTypes: true })) {
      const binPath = join(binDir, dirent.name);
      if (lstatSync(binPath).isSymbolicLink() && !existsSync(binPath)) {
        rmSync(binPath, { force: true });
        removedDanglingLinks += 1;
      }
    }
  }

  return {
    keptStoreEntries: reachable.size,
    removedStoreEntries,
    removedDanglingLinks,
    removedDrizzleMigrations,
    externalManifestPackages: externalManifestPackages.size,
  };
}

if (import.meta.main) {
  const targetRoot = resolve(process.argv[2] ?? process.cwd());
  const summary = pruneDockerRunnerModules(targetRoot, { requireExternalManifest: true });
  console.log(
    `[prune-docker-runner] kept=${summary.keptStoreEntries} removed=${summary.removedStoreEntries} danglingLinks=${summary.removedDanglingLinks} externalManifest=${summary.externalManifestPackages} removedDrizzle=${String(summary.removedDrizzleMigrations)}`,
  );
}
