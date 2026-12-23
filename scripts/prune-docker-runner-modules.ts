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
import { z } from "zod";

/**
 * Prunes unreachable sibling-workspace, devDependencies, and unused optionalPeerDependencies
 * (e.g. drizzle-orm -> expo-sqlite -> react-native/hermes-compiler, better-auth -> drizzle-kit/vue/typescript,
 * unpdf -> pdfjs-dist) from `node_modules/.bun` in the Docker runner stage after
 * `bun install --frozen-lockfile --production --filter '@inkade/server'`.
 *
 * Preserves full `--frozen-lockfile` supply-chain verification while ensuring only packages
 * genuinely required by `@inkade/server` at runtime ship in the production container image.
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
  "packages/sdk",
  "packages/client-runtime",
  "packages/sync-engine",
  "packages/migration-core",
  "packages/i18n",
  "packages/cli",
  "packages/ade-kit",
] as const;

interface PackageManifest {
  readonly name?: string | undefined;
  readonly dependencies?: Readonly<Record<string, string>> | undefined;
  readonly optionalDependencies?: Readonly<Record<string, string>> | undefined;
  readonly peerDependencies?: Readonly<Record<string, string>> | undefined;
  readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional?: boolean | undefined }>> | undefined;
}

const PACKAGE_MANIFEST_SCHEMA = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  peerDependenciesMeta: z.record(z.string(), z.object({ optional: z.boolean().optional() })).optional(),
});

function readJsonFile(filePath: string): PackageManifest | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = PACKAGE_MANIFEST_SCHEMA.safeParse(JSON.parse(readFileSync(filePath, "utf8")));
    return parsed.success ? parsed.data : null;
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
 * `unpdf -> pdfjs-dist`) are excluded unless directly declared by a server workspace.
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
}

export function pruneDockerRunnerModules(rootDir: string): PruneRunnerResult {
  const rootNm = join(rootDir, "node_modules");
  const bunStoreRoot = join(rootNm, ".bun");
  if (!existsSync(bunStoreRoot)) {
    return { keptStoreEntries: 0, removedStoreEntries: 0, removedDanglingLinks: 0 };
  }
  const canonicalBunStoreRoot = realpathSync(bunStoreRoot);

  const reachable = new Set<string>();
  const queue: string[] = [];
  const enqueue = (entryName: string): void => {
    if (reachable.has(entryName)) return;
    reachable.add(entryName);
    queue.push(entryName);
  };

  // Seed BFS with direct production dependencies declared by @inkade/server & its internal workspaces.
  const directDepNames = new Set<string>();
  for (const wsRel of SERVER_RUNTIME_WORKSPACES) {
    const wsDir = join(rootDir, wsRel);
    const pkg = readJsonFile(join(wsDir, "package.json"));
    const wsDeps = pkg ? requiredDepNamesFromManifest(pkg) : new Set<string>();
    for (const dep of wsDeps) directDepNames.add(dep);
    collectNodeModulesEntries(join(wsDir, "node_modules"), canonicalBunStoreRoot, enqueue, wsDeps);
  }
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
      collectNodeModulesEntries(join(canonicalBunStoreRoot, "node_modules"), canonicalBunStoreRoot, enqueue, allowedDeps);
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

  // Remove unused sibling workspaces while keeping apps/web/dist for SPA serving.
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
  };
}

if (import.meta.main) {
  const targetRoot = resolve(process.argv[2] ?? process.cwd());
  const summary = pruneDockerRunnerModules(targetRoot);
  console.log(
    `[prune-docker-runner] kept=${summary.keptStoreEntries} removed=${summary.removedStoreEntries} danglingLinks=${summary.removedDanglingLinks}`,
  );
}
