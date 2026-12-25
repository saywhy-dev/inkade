#!/usr/bin/env bun
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

/**
 * Docker 5-entry isolated server bundler.
 *
 * Builds five strictly isolated Bun bundles (`splitting: false`, `metafile: true`) into
 * `apps/server/dist/` and writes `apps/server/dist/external-manifest.json` so the zero-zod
 * Docker runner pruner preserves externalized runtime packages (`gpt-tokenizer`, `shiki`) and
 * their transitive closures.
 *
 * Hard packaging rule: NEVER externalize `@shikijs/*` (unhoisted stores emit bare imports that
 * crash on boot); only externalize `shiki/langs/*`, `shiki/themes/*`, and `gpt-tokenizer` where
 * explicitly declared.
 */

const REPO_ROOT = resolve(import.meta.dir, "..");
export const EXTERNAL_MANIFEST_OUT_REL = "apps/server/dist/external-manifest.json";

export type ServerBundleEntryName = "index" | "worker" | "job-pdf" | "job-parse" | "job-export";

export interface ServerBundleEntrySpec {
  readonly name: ServerBundleEntryName;
  readonly entrypoint: string;
  readonly outfile: string;
  readonly external: readonly string[];
  readonly forbiddenModules: readonly string[];
}

export const SERVER_BUNDLE_ENTRIES: readonly ServerBundleEntrySpec[] = [
  {
    name: "index",
    entrypoint: "apps/server/src/index.ts",
    outfile: "apps/server/dist/index.js",
    external: ["shiki/langs/*", "shiki/themes/*", "gpt-tokenizer", "gpt-tokenizer/*"],
    forbiddenModules: ["unpdf", "@shikijs/langs", "@shikijs/themes", "job-pdf", "job-parse", "job-export"],
  },
  {
    name: "worker",
    entrypoint: "apps/server/src/worker.ts",
    outfile: "apps/server/dist/worker.js",
    external: [],
    forbiddenModules: ["@inkade/db", "hono", "drizzle-orm", "docx", "shiki"],
  },
  {
    name: "job-pdf",
    entrypoint: "apps/server/src/services/compute/job-pdf.ts",
    outfile: "apps/server/dist/job-pdf.js",
    external: [],
    forbiddenModules: ["docx", "shiki", "zod", "@inkade/db"],
  },
  {
    name: "job-parse",
    entrypoint: "apps/server/src/services/compute/job-parse.ts",
    outfile: "apps/server/dist/job-parse.js",
    external: [],
    forbiddenModules: ["unpdf", "docx", "shiki", "zod", "@inkade/db"],
  },
  {
    name: "job-export",
    entrypoint: "apps/server/src/services/compute/job-export.ts",
    outfile: "apps/server/dist/job-export.js",
    external: ["shiki/langs/*", "shiki/themes/*"],
    forbiddenModules: ["unpdf", "@inkade/db"],
  },
] as const;

export interface BundleMetafileImport {
  readonly path: string;
  readonly kind?: string | undefined;
  readonly original?: string | undefined;
  readonly external?: boolean | undefined;
}

export interface BundleMetafileInput {
  readonly bytes?: number | undefined;
  readonly imports?: readonly BundleMetafileImport[] | undefined;
}

export interface BundleMetafileOutput {
  readonly bytes?: number | undefined;
  readonly inputs?: Readonly<Record<string, { readonly bytesInOutput?: number | undefined }>> | undefined;
  readonly imports?: readonly BundleMetafileImport[] | undefined;
}

export interface BundleMetafile {
  readonly inputs: Readonly<Record<string, BundleMetafileInput>>;
  readonly outputs: Readonly<Record<string, BundleMetafileOutput>>;
}

export interface ForbiddenCheckResult {
  readonly passed: boolean;
  readonly entryName: ServerBundleEntryName;
  readonly forbiddenModules: readonly string[];
  readonly violations: readonly string[];
}

export interface ExternalManifestEntry {
  readonly name: ServerBundleEntryName;
  readonly entrypoint: string;
  readonly outfile: string;
  readonly external: readonly string[];
  readonly externalPackages: readonly string[];
  readonly outputs: readonly string[];
  readonly inputsCount: number;
  readonly bytes: number;
  readonly forbiddenCheck: ForbiddenCheckResult;
}

export interface ExternalManifest {
  readonly version: 1;
  readonly externalPackages: readonly string[];
  readonly entries: readonly ExternalManifestEntry[];
}

const ENTRY_BY_NAME: ReadonlyMap<ServerBundleEntryName, ServerBundleEntrySpec> = new Map(
  SERVER_BUNDLE_ENTRIES.map((spec) => [spec.name, spec]),
);

const WORKSPACE_PACKAGE_PATH_ALIASES: Readonly<Record<string, string>> = {
  "@inkade/db": "packages/db",
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePosix(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function extractExternalPackageName(specifier: string): string | null {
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

export function deriveExternalPackages(externalPatterns: readonly string[]): readonly string[] {
  const packages = new Set<string>();
  for (const pattern of externalPatterns) {
    const pkgName = extractExternalPackageName(pattern);
    if (pkgName) packages.add(pkgName);
  }
  return [...packages].sort();
}

export function assertAllowedExternalPatterns(
  entryName: ServerBundleEntryName,
  externalPatterns: readonly string[],
): void {
  for (const pattern of externalPatterns) {
    const normalized = pattern.trim();
    if (normalized === "@shikijs" || normalized.startsWith("@shikijs/")) {
      throw new Error(
        `Entry "${entryName}" must never externalize "${normalized}": only "shiki/langs/*" and "shiki/themes/*" are permitted.`,
      );
    }
  }
}

function matchesWorkspaceAlias(normalizedPath: string, forbidden: string): boolean {
  const workspaceDir = WORKSPACE_PACKAGE_PATH_ALIASES[forbidden];
  if (!workspaceDir) return false;
  const aliasRe = new RegExp(`(?:^|/)${escapeRegExp(workspaceDir)}(?:/|$)`);
  return aliasRe.test(normalizedPath);
}

function matchesForbiddenModule(candidatePath: string, forbidden: string): boolean {
  const normalized = normalizePosix(candidatePath);
  if (matchesWorkspaceAlias(normalized, forbidden)) return true;

  if (forbidden.startsWith("job-")) {
    const jobRe = new RegExp(`(?:^|/)${escapeRegExp(forbidden)}(?:\\.[cm]?[jt]s|/|$)`);
    return jobRe.test(normalized);
  }

  if (normalized === forbidden || normalized.startsWith(`${forbidden}/`)) {
    return true;
  }

  const escaped = escapeRegExp(forbidden);
  if (new RegExp(`(?:^|/)node_modules/${escaped}(?:/|$)`).test(normalized)) {
    return true;
  }

  const bunStoreKey = forbidden.startsWith("@") ? forbidden.replace("/", "+") : forbidden;
  return new RegExp(`(?:^|/)node_modules/\\.bun/${escapeRegExp(bunStoreKey)}@[^/]+(?:/|$)`).test(normalized);
}

function recordForbiddenMatch(
  candidate: string,
  sourceLabel: string,
  forbiddenModules: readonly string[],
  violations: Set<string>,
): void {
  for (const forbidden of forbiddenModules) {
    if (matchesForbiddenModule(candidate, forbidden)) {
      violations.add(`${sourceLabel}:${forbidden}:${normalizePosix(candidate)}`);
    }
  }
}

function isForbiddenShikiJsExternal(specifier: string): boolean {
  const normalized = specifier.trim();
  return normalized === "@shikijs" || normalized.startsWith("@shikijs/");
}

function checkOutputImports(
  outKey: string,
  imports: readonly BundleMetafileImport[] | undefined,
  forbiddenModules: readonly string[],
  violations: Set<string>,
): void {
  if (!imports) return;
  for (const imp of imports) {
    if (imp.external !== false && isForbiddenShikiJsExternal(imp.path)) {
      violations.add(`external-shikijs:${imp.path}`);
    }
    if (imp.original && imp.external !== false && isForbiddenShikiJsExternal(imp.original)) {
      violations.add(`external-shikijs:${imp.original}`);
    }
    recordForbiddenMatch(imp.path, `output-import(${outKey})`, forbiddenModules, violations);
    if (imp.original) {
      recordForbiddenMatch(imp.original, `output-import(${outKey})`, forbiddenModules, violations);
    }
  }
}

/**
 * Pure metafile boundary validator for each of the 5 isolated server bundle entries.
 * Checks bundled input paths, input import specifiers, output imports, and forbids externalizing
 * `@shikijs/*`.
 */
export function validateServerBundleMetafile(
  entryName: ServerBundleEntryName,
  metafile: BundleMetafile,
): ForbiddenCheckResult {
  const spec = ENTRY_BY_NAME.get(entryName);
  if (!spec) {
    throw new Error(`Unknown server bundle entry: "${String(entryName)}"`);
  }
  assertAllowedExternalPatterns(spec.name, spec.external);

  const violations = new Set<string>();

  for (const [inputPath, inputMeta] of Object.entries(metafile.inputs)) {
    recordForbiddenMatch(inputPath, "input", spec.forbiddenModules, violations);
    for (const imp of inputMeta.imports ?? []) {
      recordForbiddenMatch(imp.path, "input-import", spec.forbiddenModules, violations);
      if (imp.original) {
        recordForbiddenMatch(imp.original, "input-import", spec.forbiddenModules, violations);
      }
      if (imp.external === true && isForbiddenShikiJsExternal(imp.path)) {
        violations.add(`external-shikijs:${imp.path}`);
      }
      if (imp.external === true && imp.original && isForbiddenShikiJsExternal(imp.original)) {
        violations.add(`external-shikijs:${imp.original}`);
      }
    }
  }

  for (const [outKey, outMeta] of Object.entries(metafile.outputs)) {
    checkOutputImports(outKey, outMeta.imports, spec.forbiddenModules, violations);
  }

  const sortedViolations = [...violations].sort();
  return {
    passed: sortedViolations.length === 0,
    entryName: spec.name,
    forbiddenModules: [...spec.forbiddenModules],
    violations: sortedViolations,
  };
}

export interface ServerBuildResult {
  readonly success: boolean;
  readonly logs: readonly { readonly message: string }[];
  readonly metafile?: BundleMetafile | undefined;
  readonly outputs: readonly { readonly path: string; readonly size?: number | undefined }[];
}

export type ServerBuildFn = (
  spec: ServerBundleEntrySpec,
  absEntry: string,
  absOutfile: string,
) => Promise<ServerBuildResult>;

async function defaultBunBuild(
  spec: ServerBundleEntrySpec,
  absEntry: string,
  absOutfile: string,
): Promise<ServerBuildResult> {
  const result = await Bun.build({
    entrypoints: [absEntry],
    outdir: dirname(absOutfile),
    naming: basename(absOutfile),
    target: "bun",
    splitting: false,
    metafile: true,
    external: [...spec.external],
    sourcemap: "none",
    minify: false,
  });
  return {
    success: result.success,
    logs: result.logs.map((log) => ({ message: log.message })),
    metafile: result.metafile,
    outputs: result.outputs.map((output) => ({ path: output.path, size: output.size })),
  };
}

export interface BuildServerOptions {
  readonly rootDir?: string | undefined;
  readonly entries?: readonly ServerBundleEntrySpec[] | undefined;
  readonly buildFn?: ServerBuildFn | undefined;
}

function measureOutputBytes(
  result: ServerBuildResult,
  absOutfile: string,
): number {
  if (result.outputs.length > 0) {
    let total = 0;
    for (const out of result.outputs) {
      if (typeof out.size === "number") {
        total += out.size;
      } else if (existsSync(out.path)) {
        total += statSync(out.path).size;
      }
    }
    return total;
  }
  return existsSync(absOutfile) ? statSync(absOutfile).size : 0;
}

export async function buildServerBundles(
  options: BuildServerOptions = {},
): Promise<ExternalManifest> {
  const rootDir = resolve(options.rootDir ?? REPO_ROOT);
  const entries = options.entries ?? SERVER_BUNDLE_ENTRIES;
  const buildFn = options.buildFn ?? defaultBunBuild;

  const manifestEntries: ExternalManifestEntry[] = [];
  const allExternalPackages = new Set<string>();

  for (const spec of entries) {
    assertAllowedExternalPatterns(spec.name, spec.external);
    const absEntry = resolve(rootDir, spec.entrypoint);
    const absOutfile = resolve(rootDir, spec.outfile);
    mkdirSync(dirname(absOutfile), { recursive: true });

    const result = await buildFn(spec, absEntry, absOutfile);
    if (!result.success) {
      const details = result.logs.map((log) => log.message).join("\n");
      throw new Error(`build-server failed for entry "${spec.name}" (${spec.entrypoint}):\n${details}`);
    }
    if (!result.metafile) {
      throw new Error(`build-server did not return a metafile for entry "${spec.name}"`);
    }

    const forbiddenCheck = validateServerBundleMetafile(spec.name, result.metafile);
    if (!forbiddenCheck.passed) {
      throw new Error(
        `Bundle isolation check failed for "${spec.name}":\n  ${forbiddenCheck.violations.join("\n  ")}`,
      );
    }

    const externalPackages = deriveExternalPackages(spec.external);
    for (const pkg of externalPackages) allExternalPackages.add(pkg);

    const outputPaths =
      result.outputs.length > 0
        ? result.outputs.map((out) => normalizePosix(relative(rootDir, out.path)))
        : [normalizePosix(spec.outfile)];

    manifestEntries.push({
      name: spec.name,
      entrypoint: normalizePosix(spec.entrypoint),
      outfile: normalizePosix(spec.outfile),
      external: [...spec.external],
      externalPackages,
      outputs: outputPaths,
      inputsCount: Object.keys(result.metafile.inputs).length,
      bytes: measureOutputBytes(result, absOutfile),
      forbiddenCheck,
    });
  }

  const manifest: ExternalManifest = {
    version: 1,
    externalPackages: [...allExternalPackages].sort(),
    entries: manifestEntries,
  };

  const manifestPath = join(rootDir, EXTERNAL_MANIFEST_OUT_REL);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  return manifest;
}

if (import.meta.main) {
  const manifest = await buildServerBundles();
  for (const entry of manifest.entries) {
    const sizeMiB = (entry.bytes / (1024 * 1024)).toFixed(2);
    console.log(
      `[build-server] ${entry.name}: ${entry.outfile} (${sizeMiB} MiB, inputs=${entry.inputsCount}, externals=[${entry.externalPackages.join(", ")}])`,
    );
  }
  console.log(
    `[build-server] wrote ${EXTERNAL_MANIFEST_OUT_REL} (externalPackages=[${manifest.externalPackages.join(", ")}])`,
  );
}
