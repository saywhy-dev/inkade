import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

const ALLOWED_SPDX = new Set([
  "MIT",
  "APACHE-2.0",
  "BSD-2-CLAUSE",
  "BSD-3-CLAUSE",
  "BSD-1-CLAUSE",
  "ISC",
  "CC0-1.0",
  "0BSD",
  "UNLICENSE",
  "BLUEOAK-1.0.0",
  "WTFPL",
  "CC-BY-4.0",
  "CC-BY-3.0",
  "PYTHON-2.0",
  "ZLIB",
  // Unicode License v3 (permissive, used by Rust ICU crates in apps/desktop).
  "UNICODE-3.0",
]);

const FORBIDDEN_PATTERNS = [
  /AGPL/i,
  /GPL/i,
  /LGPL/i,
  /\bBSL\b/i,
  /SSPL/i,
  /MPL/i,
  /BUSL/i,
  /PROPRIETARY/i,
  /COMMERCIAL/i,
];

/**
 * Explicit human-approved dev/build/test-only MPL-2.0 exceptions per AGENTS.md #1 and
 * `docs/DEVELOPMENT-STANDARDS.md` §1.10 (file-level MPL-2.0 requires manual approval).
 * - `lightningcss`: direct transitive dependency of `@expo/metro-config` / `@expo/cli`
 *   used strictly at Metro bundler/CLI time and never bundled into mobile runtime binaries.
 * - `axe-core` / `@axe-core/playwright`: explicit human-approved E2E accessibility gate tools
 *   used strictly inside `e2e/` Playwright specs and forbidden from production imports via
 *   `.dependency-cruiser.cjs`.
 */
const APPROVED_MPL_BUILD_ONLY_PACKAGES: readonly RegExp[] = [
  /^lightningcss(?:-[a-z0-9-]+)?$/,
  /^axe-core$/,
  /^@axe-core\/playwright$/,
];

/**
 * Explicit human-approved MPL-2.0 Rust crates locked in `apps/desktop/src-tauri/Cargo.lock`
 * per AGENTS.md #1 and `docs/DEVELOPMENT-STANDARDS.md` §1.10 (file-level MPL-2.0 requires
 * manual approval). They are
 * transitive Tauri CSS/selector parser crates shipped in the desktop shell only; no other
 * Rust crate in the lockfile may carry MPL-2.0.
 */
export const APPROVED_CARGO_MPL_CRATES: readonly string[] = [
  "cssparser",
  "cssparser-macros",
  "dtoa-short",
  "selectors",
  "option-ext",
] as const;

/** Vendored UI assets required to retain their upstream attribution headers. */
export const VENDORED_ASSET_LICENSES: readonly {
  readonly id: string;
  readonly path: string;
  readonly requiredMarkers: readonly string[];
}[] = [
  {
    id: "Excalifont (SIL OFL-1.1)",
    path: "packages/ui/src/vendor/skins/sketch/excalifont.css",
    requiredMarkers: ["SIL Open Font License", "Version 1.1"],
  },
  {
    id: "XP.css / 98.css retro font (MIT)",
    path: "packages/ui/src/vendor/skins/retro-system-font.css",
    requiredMarkers: ["XP.css and 98.css", "Permission is hereby granted"],
  },
] as const;

const THIRD_PARTY_NOTICE_REQUIRED_MARKERS: readonly string[] = [
  "Lucide",
  "Phosphor",
  "Pixelarticons",
  "Excalifont",
  "XP.css",
  "98.css",
  "MPL-2.0",
  "Unicode-3.0",
  "OFL-1.1",
] as const;

function isApprovedBuildOnlyMplPackage(
  packageName: string | undefined,
  licenseExpr: string,
): boolean {
  if (!packageName) return false;
  if (normalizeLicenseToken(licenseExpr) !== "MPL-2.0") return false;
  return APPROVED_MPL_BUILD_ONLY_PACKAGES.some((pattern) => pattern.test(packageName));
}

interface PackageManifest {
  name?: string;
  version?: string;
  license?: string | { type?: string };
  licenses?: Array<{ type?: string }>;
}

export interface PackageViolation {
  readonly id: string;
  readonly license: string;
  readonly path: string;
  readonly reason: string;
}

export interface LicenseAuditResult {
  readonly verifiedPackages: ReadonlyMap<string, string>;
  readonly verifiedCargoPackages: ReadonlyMap<string, string>;
  readonly verifiedVendoredAssets: readonly string[];
  readonly violations: readonly PackageViolation[];
}

function normalizeLicenseToken(raw: string): string {
  const trimmed = raw.trim().replace(/^\(+|\)+$/g, "").trim();
  if (trimmed === "Apache 2.0" || trimmed === "Apache2" || trimmed === "Apache-2") {
    return "APACHE-2.0";
  }
  if (trimmed === "BSD" || trimmed === "BSD-3") {
    return "BSD-3-CLAUSE";
  }
  return trimmed.toUpperCase();
}

/**
 * Evaluates an SPDX license expression (handling parentheses, AND, OR).
 */
function isPermissiveExpression(expr: string): boolean {
  const cleaned = expr.trim();
  if (!cleaned) return false;

  // Strip balanced outer parentheses.
  let unwrapped = cleaned;
  while (unwrapped.startsWith("(") && unwrapped.endsWith(")")) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < unwrapped.length; i++) {
      const ch = unwrapped[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      if (depth === 0 && i < unwrapped.length - 1) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole) break;
    unwrapped = unwrapped.slice(1, -1).trim();
  }

  // Split top-level OR first (lower precedence than AND in SPDX, safe if at least one branch is permissive).
  const orParts = splitTopLevel(unwrapped, /\s+OR\s+/i);
  if (orParts.length > 1) {
    return orParts.some((part) => isPermissiveExpression(part));
  }

  // Split top-level AND (every branch must be permissive).
  const andParts = splitTopLevel(unwrapped, /\s+AND\s+/i);
  if (andParts.length > 1) {
    return andParts.every((part) => isPermissiveExpression(part));
  }

  // Split top-level WITH exception (base must be permissive and exception must not contain forbidden copyleft).
  const withParts = splitTopLevel(unwrapped, /\s+WITH\s+/i);
  if (withParts.length === 2) {
    const [baseExpr, exceptionExpr] = withParts;
    if (
      !exceptionExpr ||
      !exceptionExpr.trim() ||
      FORBIDDEN_PATTERNS.some((pattern) => pattern.test(exceptionExpr))
    ) {
      return false;
    }
    return isPermissiveExpression(baseExpr ?? "");
  }

  // Reject explicit forbidden licenses in a single leaf token.
  if (FORBIDDEN_PATTERNS.some((pattern) => pattern.test(unwrapped))) {
    return false;
  }

  // Handle legacy slash syntax like "MIT/X11", "MIT/Apache-2.0", or "Apache-2.0 / MIT".
  if (unwrapped.includes("/") && !/\s+(?:AND|OR|WITH)\s+/i.test(unwrapped)) {
    const slashParts = unwrapped
      .split("/")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (slashParts.length > 1) {
      return slashParts.some((part) => isPermissiveExpression(part));
    }
  }

  return ALLOWED_SPDX.has(normalizeLicenseToken(unwrapped));
}

function splitTopLevel(input: string, separatorRegex: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let lastIndex = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") {
      depth++;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      const slice = input.slice(i);
      const match = slice.match(separatorRegex);
      if (match && match.index === 0) {
        parts.push(input.slice(lastIndex, i));
        i += match[0].length - 1;
        lastIndex = i + 1;
      }
    }
  }

  parts.push(input.slice(lastIndex));
  return parts;
}

function extractLicenseString(pkg: PackageManifest, pkgDir: string): string | null {
  if (typeof pkg.license === "string" && pkg.license.trim().length > 0) {
    return pkg.license.trim();
  }
  if (pkg.license && typeof pkg.license === "object" && typeof pkg.license.type === "string") {
    return pkg.license.type.trim();
  }
  if (Array.isArray(pkg.licenses) && pkg.licenses.length > 0) {
    const types = pkg.licenses
      .map((item) => item?.type?.trim())
      .filter((value): value is string => Boolean(value));
    if (types.length > 0) {
      return types.join(" OR ");
    }
  }
  // Fallback: check LICENSE file header case-insensitively (e.g. lowercase `license` on Linux) if package.json omitted `license`.
  let licenseFiles: string[] = [];
  try {
    licenseFiles = readdirSync(pkgDir).filter((name) =>
      /^licen[cs]e(?:\.(?:md|txt))?$/i.test(name),
    );
  } catch {
    licenseFiles = [];
  }
  for (const filename of licenseFiles) {
    const candidate = join(pkgDir, filename);
    if (existsSync(candidate)) {
      const header = readFileSync(candidate, "utf8").slice(0, 800);
      if (/MIT License|Permission is hereby granted, free of charge/i.test(header)) {
        return "MIT";
      }
      if (/Apache License\s*,?\s*Version 2\.0/i.test(header)) {
        return "Apache-2.0";
      }
      if (/ISC License/i.test(header)) {
        return "ISC";
      }
      if (/Creative Commons Zero|CC0 1\.0/i.test(header)) {
        return "CC0-1.0";
      }
    }
  }
  return null;
}

function collectNodeModulesRoots(repoRoot: string): string[] {
  const roots: string[] = [];
  const rootNm = join(repoRoot, "node_modules");
  if (existsSync(rootNm)) roots.push(rootNm);

  for (const group of ["packages", "apps"]) {
    const groupDir = join(repoRoot, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const nm = join(groupDir, entry.name, "node_modules");
      if (existsSync(nm)) roots.push(nm);
    }
  }
  return roots;
}

function scanNodeModulesDir(
  nmDir: string,
  visitedDirs: Set<string>,
  verifiedPackages: Map<string, string>,
  violations: PackageViolation[],
): void {
  let entries;
  try {
    entries = readdirSync(nmDir, { withFileTypes: true });
  } catch (err) {
    console.warn("[check-licenses] unable to read node_modules directory:", nmDir, err);
    return;
  }

  for (const entry of entries) {
    if (entry.name === ".bin" || entry.name === ".cache" || entry.name === ".vite") continue;
    const fullPath = join(nmDir, entry.name);

    if (entry.name === ".bun") {
      try {
        for (const bunEntry of readdirSync(fullPath, { withFileTypes: true })) {
          const nestedNm = join(fullPath, bunEntry.name, "node_modules");
          if (existsSync(nestedNm)) {
            scanNodeModulesDir(nestedNm, visitedDirs, verifiedPackages, violations);
          }
        }
      } catch (err) {
        console.warn("[check-licenses] unable to scan .bun subdirectory:", fullPath, err);
      }
      continue;
    }

    if (entry.name.startsWith("@")) {
      try {
        for (const scopedEntry of readdirSync(fullPath, { withFileTypes: true })) {
          if (scopedEntry.isDirectory() || scopedEntry.isSymbolicLink()) {
            inspectPackageDir(
              join(fullPath, scopedEntry.name),
              visitedDirs,
              verifiedPackages,
              violations,
            );
          }
        }
      } catch (err) {
        console.warn("[check-licenses] unable to scan scoped package directory:", fullPath, err);
      }
      continue;
    }

    if (entry.isDirectory() || entry.isSymbolicLink()) {
      inspectPackageDir(fullPath, visitedDirs, verifiedPackages, violations);
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parsePackageManifest(raw: string): PackageManifest {
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) {
    throw new Error("package.json must be a JSON object");
  }
  const manifest: PackageManifest = {};
  if (typeof parsed.name === "string") manifest.name = parsed.name;
  if (typeof parsed.version === "string") manifest.version = parsed.version;
  if (typeof parsed.license === "string") {
    manifest.license = parsed.license;
  } else if (isPlainObject(parsed.license) && typeof parsed.license.type === "string") {
    manifest.license = { type: parsed.license.type };
  }
  if (Array.isArray(parsed.licenses)) {
    manifest.licenses = parsed.licenses
      .filter(isPlainObject)
      .map((entry) => (typeof entry.type === "string" ? { type: entry.type } : {}));
  }
  return manifest;
}

function parseCargoLicenseManifest(raw: string): CargoLicenseManifest {
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) {
    throw new Error("cargo-licenses.json must be a JSON object");
  }
  if (parsed.packages === undefined) return {};
  if (!isPlainObject(parsed.packages)) {
    throw new Error("cargo-licenses.json packages field must be an object");
  }
  const packages: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(parsed.packages)) {
    if (typeof value === "string" || value === null) packages[key] = value;
  }
  return { packages };
}

function inspectPackageDir(
  pkgDir: string,
  visitedDirs: Set<string>,
  verifiedPackages: Map<string, string>,
  violations: PackageViolation[],
): void {
  let realDir: string;
  try {
    realDir = realpathSync(pkgDir);
  } catch (err) {
    console.warn("[check-licenses] unable to resolve package directory:", pkgDir, err);
    return;
  }
  if (visitedDirs.has(realDir)) return;
  visitedDirs.add(realDir);

  const manifestPath = join(realDir, "package.json");
  if (existsSync(manifestPath)) {
    try {
      const manifest = parsePackageManifest(readFileSync(manifestPath, "utf8"));
      if (manifest.name && manifest.version) {
        const pkgId = `${manifest.name}@${manifest.version}`;
        const licenseStr = extractLicenseString(manifest, realDir);
        if (!licenseStr) {
          violations.push({
            id: pkgId,
            license: "<missing>",
            path: realDir,
            reason: "Missing license field and recognizable LICENSE file",
          });
        } else if (
          !isPermissiveExpression(licenseStr) &&
          !isApprovedBuildOnlyMplPackage(manifest.name, licenseStr)
        ) {
          violations.push({
            id: pkgId,
            license: licenseStr,
            path: realDir,
            reason: "License is not in the approved permissive allowlist",
          });
        } else {
          verifiedPackages.set(pkgId, licenseStr);
        }
      }
    } catch (error) {
      violations.push({
        id: realDir,
        license: "<parse-error>",
        path: realDir,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const nestedNm = join(realDir, "node_modules");
  if (existsSync(nestedNm)) {
    scanNodeModulesDir(nestedNm, visitedDirs, verifiedPackages, violations);
  }
}

interface CargoLicenseManifest {
  readonly packages?: Record<string, string | null>;
}

interface CargoLockPackage {
  readonly name: string;
  readonly version: string;
}

function parseCargoLockPackages(lockText: string): CargoLockPackage[] {
  const packages: CargoLockPackage[] = [];
  for (const block of lockText.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    if (name && version) packages.push({ name, version });
  }
  return packages;
}

/**
 * Audits the desktop Tauri Cargo.lock against the checked-in license manifest generated from
 * `cargo metadata --locked --offline`. Only the five explicitly approved MPL-2.0 crates may use
 * MPL-2.0; every other crate must resolve to a permissive SPDX expression (including Unicode-3.0).
 * The manifest also documents the desktop tree's OFL-1.1/vendored assets separately.
 */
export function auditCargoLock(
  repoRoot: string,
  violations: PackageViolation[],
): ReadonlyMap<string, string> {
  const verified = new Map<string, string>();
  const lockPath = join(repoRoot, "apps/desktop/src-tauri/Cargo.lock");
  if (!existsSync(lockPath)) return verified;
  const lockText = readFileSync(lockPath, "utf8");
  const packages = parseCargoLockPackages(lockText);
  if (packages.length === 0) {
    violations.push({
      id: "apps/desktop/src-tauri/Cargo.lock",
      license: "<unparseable>",
      path: lockPath,
      reason: "Cargo.lock contained zero [[package]] entries",
    });
    return verified;
  }
  const manifestPath = join(repoRoot, "packaging/cargo-licenses.json");
  if (!existsSync(manifestPath)) {
    violations.push({
      id: "packaging/cargo-licenses.json",
      license: "<missing>",
      path: manifestPath,
      reason: "Missing Cargo license manifest required to audit Cargo.lock",
    });
    return verified;
  }
  let manifest: CargoLicenseManifest;
  try {
    manifest = parseCargoLicenseManifest(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    violations.push({
      id: manifestPath,
      license: "<parse-error>",
      path: manifestPath,
      reason: error instanceof Error ? error.message : String(error),
    });
    return verified;
  }
  const entries = manifest.packages ?? {};
  for (const pkg of packages) {
    const key = `${pkg.name}@${pkg.version}`;
    const license = entries[key];
    if (typeof license !== "string" || license.trim().length === 0) {
      violations.push({
        id: `[cargo] ${key}`,
        license: "<missing>",
        path: lockPath,
        reason: "Cargo.lock package is missing from packaging/cargo-licenses.json",
      });
      continue;
    }
    const normalized = normalizeLicenseToken(license);
    const isApprovedMpl =
      normalized === "MPL-2.0" &&
      license.trim().toUpperCase() === "MPL-2.0" &&
      APPROVED_CARGO_MPL_CRATES.includes(pkg.name);
    if (!isPermissiveExpression(license) && !isApprovedMpl) {
      violations.push({
        id: `[cargo] ${key}`,
        license,
        path: lockPath,
        reason: "Cargo crate license is not permissive or an explicitly approved MPL-2.0 crate",
      });
      continue;
    }
    verified.set(key, license);
  }
  return verified;
}

/** Audits vendored fonts/skins and the THIRD-PARTY-NOTICES.md attribution surface. */
export function auditVendoredAssets(
  repoRoot: string,
  violations: PackageViolation[],
): readonly string[] {
  const vendorRoot = join(repoRoot, "packages/ui/src/vendor");
  if (!existsSync(vendorRoot)) return [];
  const verified: string[] = [];
  for (const asset of VENDORED_ASSET_LICENSES) {
    const assetPath = join(repoRoot, asset.path);
    if (!existsSync(assetPath)) {
      violations.push({
        id: asset.id,
        license: asset.id,
        path: assetPath,
        reason: "Missing required vendored asset with license header",
      });
      continue;
    }
    const header = readFileSync(assetPath, "utf8").slice(0, 8000);
    const missing = asset.requiredMarkers.filter((marker) => !header.includes(marker));
    if (missing.length > 0) {
      violations.push({
        id: asset.id,
        license: asset.id,
        path: assetPath,
        reason: `Vendored asset header missing license markers: ${missing.join(", ")}`,
      });
      continue;
    }
    verified.push(asset.path);
  }
  const noticesPath = join(repoRoot, "THIRD-PARTY-NOTICES.md");
  if (!existsSync(noticesPath)) {
    violations.push({
      id: "THIRD-PARTY-NOTICES.md",
      license: "<missing>",
      path: noticesPath,
      reason: "Missing third-party attribution notice file",
    });
  } else {
    const notices = readFileSync(noticesPath, "utf8");
    const missing = THIRD_PARTY_NOTICE_REQUIRED_MARKERS.filter((token) => !notices.includes(token));
    if (missing.length > 0) {
      violations.push({
        id: "THIRD-PARTY-NOTICES.md",
        license: "<incomplete>",
        path: noticesPath,
        reason: `Third-party notices missing required attributions: ${missing.join(", ")}`,
      });
    } else {
      verified.push("THIRD-PARTY-NOTICES.md");
    }
  }
  return verified;
}

export function auditLicenses(repoRoot: string): LicenseAuditResult {
  const roots = collectNodeModulesRoots(repoRoot);
  const visitedDirs = new Set<string>();
  const verifiedPackages = new Map<string, string>();
  const violations: PackageViolation[] = [];

  for (const nmRoot of roots) {
    scanNodeModulesDir(nmRoot, visitedDirs, verifiedPackages, violations);
  }
  const verifiedCargoPackages = auditCargoLock(repoRoot, violations);
  const verifiedVendoredAssets = auditVendoredAssets(repoRoot, violations);

  return {
    verifiedPackages,
    verifiedCargoPackages,
    verifiedVendoredAssets,
    violations,
  };
}

function main(): void {
  const repoRoot = resolve(import.meta.dir, "..");
  const { verifiedPackages, verifiedCargoPackages, verifiedVendoredAssets, violations } =
    auditLicenses(repoRoot);

  if (violations.length > 0) {
    console.error(`License check FAILED with ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  - ${v.id} [${v.license}] (${v.reason}) -> ${v.path}`);
    }
    process.exit(1);
  }

  console.log(
    `License check passed: ${verifiedPackages.size} Node packages, ${verifiedCargoPackages.size} Cargo.lock packages (5 approved Tauri MPL-2.0 crates + Unicode-3.0), and ${verifiedVendoredAssets.length} vendored asset attribution check(s) verified.`,
  );
}

if (import.meta.main) {
  main();
}
