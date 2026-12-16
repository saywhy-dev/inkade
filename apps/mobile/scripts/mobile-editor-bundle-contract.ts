import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * Single source of truth for the lean Mobile Editor bundle contract.
 *
 * The native app (iOS + Android) ships the Web canvas as a local `file://`/`appassets` payload, so
 * it must contain *only* the standalone `packages/editor-host/vite.config.ts` output. A full Web PWA copy
 * (service worker, PWA manifest, prewarm manifest, desktop-only lazily loaded engines) would bloat
 * the APK/IPA by ~20 MB and leak remote-updateable JS into the store build, so every sync/gate path
 * shares the exact same soft advisory baseline, hard accident ceiling, forbidden artifacts, and
 * forbidden chunk tokens defined here.
 */
export const MOBILE_EDITOR_ADVISORY_BYTES = 7 * 1024 * 1024;
export const MOBILE_EDITOR_MAX_BYTES = Math.round(8.5 * 1024 * 1024);

/** Files that only ever exist in the full Web PWA shell, never in the lean mobile canvas. */
export const MOBILE_EDITOR_FORBIDDEN_ARTIFACTS = [
  "sw.js",
  "manifest.webmanifest",
  "prewarm-manifest.json",
] as const;

/**
 * Desktop-only / full-PWA chunk tokens that must never reach the native bundle.
 *
 * Note: `vendor-mermaid` and `vendor-katex` are intentionally *not* listed here — the lean mobile
 * canvas keeps offline Mermaid diagrams and KaTeX math rendering, and both chunks are part of the
 * measured 6.9 MiB budget below. They are pruned only if they start pulling the exotic Mermaid
 * layouts / legacy font formats handled by `packages/editor-host/vite.config.ts`.
 */
export const FORBIDDEN_MOBILE_EDITOR_TOKENS = [
  "pdf.worker",
  "vendor-pdf",
  "vendor-graph",
  "vendor-calendar",
  "vendor-datepicker",
  "vendor-temporal",
  "SettingsModal",
  "solar-duotone",
  "phosphor",
  "pixel",
] as const;

/** Markers that prove a full Web PWA `index.html` (instead of the lean canvas shell) was copied. */
export const MOBILE_EDITOR_INDEX_FORBIDDEN_MARKERS = [
  "registerSW",
  "serviceWorker",
  "prewarm-manifest",
  "virtual:pwa-register",
] as const;

export interface BundleFileEntry {
  readonly path: string;
  readonly bytes: number;
}

export interface BundleFileDigest extends BundleFileEntry {
  readonly sha256: string;
}

export interface BundleDirectoryManifest {
  readonly root: string;
  readonly entries: readonly BundleFileDigest[];
  readonly digest: string;
}

export interface BundleParityAudit {
  readonly passed: boolean;
  readonly errors: readonly string[];
  readonly checkedFiles: number;
  readonly expectedDigest: string | null;
  readonly actualDigest: string | null;
}

export interface MobileEditorBundleAudit {
  readonly distDir: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly advisoryBytes: number;
  readonly maxBytes: number;
  readonly largestFiles: readonly BundleFileEntry[];
  readonly forbiddenMatches: readonly string[];
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

/** Recursively lists every regular file under `rootDir` with POSIX-normalized relative paths. */
export function walkBundleFiles(rootDir: string, currentDir = rootDir): BundleFileEntry[] {
  const results: BundleFileEntry[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkBundleFiles(rootDir, full));
    } else if (entry.isFile()) {
      results.push({
        path: relative(rootDir, full).replace(/\\/g, "/"),
        bytes: statSync(full).size,
      });
    }
  }
  return results;
}

export function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Hashes every regular file under `rootDir` so parity compares bytes, not only file counts. */
export function buildBundleDirectoryManifest(rootDir: string): BundleDirectoryManifest | null {
  const resolved = resolve(rootDir);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) return null;
  const entries: BundleFileDigest[] = walkBundleFiles(resolved)
    .map((entry) => ({
      ...entry,
      sha256: sha256Hex(readFileSync(join(resolved, entry.path))),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  return buildBundleManifestFromEntries(resolved, entries);
}

/** Builds a manifest from already-extracted archive entries (e.g. an APK's assets/web-dist). */
export function buildBundleManifestFromEntries(
  rootDir: string,
  entries: readonly BundleFileDigest[],
): BundleDirectoryManifest {
  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  const digest = sha256Hex(sorted.map((entry) => `${entry.path}\0${entry.sha256}`).join("\n"));
  return { root: resolve(rootDir), entries: sorted, digest };
}

/**
 * Compares two bundle manifests by the exact relative-path set and per-file SHA-256. A missing file,
 * one changed byte, or a stale extra file all fail closed.
 */
export function compareBundleManifests(
  expected: BundleDirectoryManifest | null,
  actual: BundleDirectoryManifest | null,
  labels: { readonly expected: string; readonly actual: string },
): BundleParityAudit {
  const errors: string[] = [];
  if (!expected) errors.push(`Missing ${labels.expected} bundle directory.`);
  if (!actual) errors.push(`Missing ${labels.actual} bundle directory.`);
  if (!expected || !actual) {
    return {
      passed: false,
      errors,
      checkedFiles: 0,
      expectedDigest: expected?.digest ?? null,
      actualDigest: actual?.digest ?? null,
    };
  }

  const actualByPath = new Map(actual.entries.map((entry) => [entry.path, entry]));
  const expectedPaths = new Set(expected.entries.map((entry) => entry.path));
  for (const entry of expected.entries) {
    const mirror = actualByPath.get(entry.path);
    if (!mirror) {
      errors.push(`${labels.actual} is missing ${entry.path}`);
      continue;
    }
    if (mirror.sha256 !== entry.sha256) {
      errors.push(
        `${labels.actual} ${entry.path} sha256=${mirror.sha256} != ${labels.expected} ${entry.sha256}`,
      );
    }
  }
  for (const entry of actual.entries) {
    if (!expectedPaths.has(entry.path)) {
      errors.push(`${labels.actual} has unexpected stale file ${entry.path}`);
    }
  }
  if (expected.digest !== actual.digest && errors.length === 0) {
    errors.push(
      `${labels.actual} directory digest ${actual.digest} != ${labels.expected} ${expected.digest}`,
    );
  }
  return {
    passed: errors.length === 0,
    errors,
    checkedFiles: expected.entries.length,
    expectedDigest: expected.digest,
    actualDigest: actual.digest,
  };
}

/** Compares the Vite source bundle with the assets copy that is actually packaged into the app. */
export function auditBundleDirectoryParity(
  sourceDir: string,
  copyDir: string,
): BundleParityAudit {
  return compareBundleManifests(
    buildBundleDirectoryManifest(sourceDir),
    buildBundleDirectoryManifest(copyDir),
    { expected: sourceDir, actual: copyDir },
  );
}

/**
 * Audits one mobile-editor bundle directory against the shared size / artifact / chunk contract.
 * Never throws: every violation is reported in `errors` so callers can decide between `throw`
 * (sync preflight) and exit-code reporting (CI gate).
 */
export function auditMobileEditorBundle(distDir: string): MobileEditorBundleAudit {
  const resolvedDir = resolve(distDir);
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!existsSync(resolvedDir)) {
    errors.push(
      `Missing mobile-editor bundle directory at "${resolvedDir}". Run \`bun run build:mobile-editor\` and \`bun run --cwd apps/mobile sync:web-dist\` first.`,
    );
    return {
      distDir: resolvedDir,
      fileCount: 0,
      totalBytes: 0,
      advisoryBytes: MOBILE_EDITOR_ADVISORY_BYTES,
      maxBytes: MOBILE_EDITOR_MAX_BYTES,
      largestFiles: [],
      forbiddenMatches: [],
      warnings,
      errors,
    };
  }

  const indexHtmlPath = join(resolvedDir, "index.html");
  if (!existsSync(indexHtmlPath)) {
    errors.push(`Missing required entry file "${indexHtmlPath}".`);
  }

  const files = walkBundleFiles(resolvedDir);
  const totalBytes = files.reduce((sum, entry) => sum + entry.bytes, 0);
  if (totalBytes > MOBILE_EDITOR_MAX_BYTES) {
    const ceilingMiB = (MOBILE_EDITOR_MAX_BYTES / (1024 * 1024)).toFixed(2);
    errors.push(
      `Mobile editor bundle size ${(totalBytes / (1024 * 1024)).toFixed(2)} MiB (${totalBytes} bytes) exceeds ${ceilingMiB} MiB ceiling (${MOBILE_EDITOR_MAX_BYTES} bytes).`,
    );
  } else if (totalBytes > MOBILE_EDITOR_ADVISORY_BYTES) {
    const advisoryMiB = (MOBILE_EDITOR_ADVISORY_BYTES / (1024 * 1024)).toFixed(2);
    warnings.push(
      `Mobile editor bundle size ${(totalBytes / (1024 * 1024)).toFixed(2)} MiB (${totalBytes} bytes) exceeds ${advisoryMiB} MiB advisory baseline (${MOBILE_EDITOR_ADVISORY_BYTES} bytes).`,
    );
  }

  const forbiddenMatches: string[] = [];
  for (const file of files) {
    const lowerPath = file.path.toLowerCase();
    for (const artifact of MOBILE_EDITOR_FORBIDDEN_ARTIFACTS) {
      if (lowerPath === artifact || lowerPath.endsWith(`/${artifact}`)) {
        forbiddenMatches.push(`${file.path} (full Web PWA artifact "${artifact}")`);
      }
    }
    for (const token of FORBIDDEN_MOBILE_EDITOR_TOKENS) {
      if (lowerPath.includes(token.toLowerCase())) {
        forbiddenMatches.push(`${file.path} (matched "${token}")`);
      }
    }
  }
  if (forbiddenMatches.length > 0) {
    errors.push(
      `Forbidden full-PWA / desktop-only bundle entries found: ${forbiddenMatches.join(", ")}`,
    );
  }

  if (existsSync(indexHtmlPath)) {
    const indexHtml = readFileSync(indexHtmlPath, "utf8");
    const markerMatches = MOBILE_EDITOR_INDEX_FORBIDDEN_MARKERS.filter((marker) =>
      indexHtml.includes(marker),
    );
    if (markerMatches.length > 0) {
      errors.push(
        `index.html still references the full Web PWA shell (${markerMatches.join(", ")}); only the lean mobile-editor shell may be bundled.`,
      );
    }
    if (!indexHtml.includes("mobile-editor-init.js")) {
      errors.push(
        'index.html is missing the "mobile-editor-init.js" bootstrap of the lean mobile-editor shell.',
      );
    }
  }

  const largestFiles = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 12);
  return {
    distDir: resolvedDir,
    fileCount: files.length,
    totalBytes,
    advisoryBytes: MOBILE_EDITOR_ADVISORY_BYTES,
    maxBytes: MOBILE_EDITOR_MAX_BYTES,
    largestFiles,
    forbiddenMatches,
    warnings,
    errors,
  };
}

/**
 * Fail-closed preflight used before any copy into `apps/mobile/assets/web-dist`: throws with every
 * contract violation so a full Web PWA can never be bundled into the native app.
 */
export function assertMobileEditorBundle(bundleDir: string, role: string): MobileEditorBundleAudit {
  const audit = auditMobileEditorBundle(bundleDir);
  if (audit.errors.length > 0) {
    throw new Error(
      `Refusing to use "${audit.distDir}" as the ${role} bundle:\n${audit.errors.map((error) => `  - ${error}`).join("\n")}`,
    );
  }
  return audit;
}
