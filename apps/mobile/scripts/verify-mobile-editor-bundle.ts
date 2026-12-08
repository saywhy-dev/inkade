import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export const MOBILE_EDITOR_MAX_BYTES = 7 * 1024 * 1024;

export const FORBIDDEN_MOBILE_EDITOR_TOKENS = [
  "pdf.worker",
  "vendor-pdf",
  "vendor-graph",
  "vendor-calendar",
  "vendor-temporal",
  "SettingsModal",
  "solar-duotone",
  "phosphor",
  "pixel",
] as const;

export interface BundleFileEntry {
  readonly path: string;
  readonly bytes: number;
}

export interface MobileEditorBundleAudit {
  readonly distDir: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly maxBytes: number;
  readonly largestFiles: readonly BundleFileEntry[];
  readonly forbiddenMatches: readonly string[];
  readonly errors: readonly string[];
}

function walkBundleFiles(rootDir: string, currentDir = rootDir): BundleFileEntry[] {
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

export function verifyMobileEditorBundle(distDirOverride?: string): MobileEditorBundleAudit {
  const mobileRoot = resolve(dirname(import.meta.path), "..");
  const repoRoot = resolve(mobileRoot, "../..");
  const distDir = resolve(distDirOverride ?? join(repoRoot, "apps/web/dist-mobile-editor"));
  const errors: string[] = [];

  if (!existsSync(distDir)) {
    errors.push(
      `Missing mobile-editor dist directory at "${distDir}". Run \`bun run build:mobile-editor\` first.`,
    );
    return {
      distDir,
      fileCount: 0,
      totalBytes: 0,
      maxBytes: MOBILE_EDITOR_MAX_BYTES,
      largestFiles: [],
      forbiddenMatches: [],
      errors,
    };
  }

  if (!existsSync(join(distDir, "index.html"))) {
    errors.push(`Missing required entry file "${join(distDir, "index.html")}".`);
  }

  const files = walkBundleFiles(distDir);
  const totalBytes = files.reduce((sum, entry) => sum + entry.bytes, 0);
  if (totalBytes > MOBILE_EDITOR_MAX_BYTES) {
    errors.push(
      `Mobile editor bundle size ${(totalBytes / (1024 * 1024)).toFixed(2)} MiB (${totalBytes} bytes) exceeds 7.00 MiB budget (${MOBILE_EDITOR_MAX_BYTES} bytes).`,
    );
  }

  const forbiddenMatches: string[] = [];
  for (const file of files) {
    const lowerPath = file.path.toLowerCase();
    for (const token of FORBIDDEN_MOBILE_EDITOR_TOKENS) {
      if (lowerPath.includes(token.toLowerCase())) {
        forbiddenMatches.push(`${file.path} (matched "${token}")`);
      }
    }
  }
  if (forbiddenMatches.length > 0) {
    errors.push(`Forbidden desktop-only chunks found: ${forbiddenMatches.join(", ")}`);
  }

  const largestFiles = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 12);
  return {
    distDir,
    fileCount: files.length,
    totalBytes,
    maxBytes: MOBILE_EDITOR_MAX_BYTES,
    largestFiles,
    forbiddenMatches,
    errors,
  };
}

function formatKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

if (import.meta.main) {
  const audit = verifyMobileEditorBundle(process.argv[2]);
  const totalMiB = (audit.totalBytes / (1024 * 1024)).toFixed(2);
  const budgetMiB = (audit.maxBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[verify:mobile-editor] ${audit.fileCount} files, ${totalMiB} MiB / ${budgetMiB} MiB (${audit.totalBytes} bytes) in ${audit.distDir}`,
  );
  for (const entry of audit.largestFiles) {
    console.log(`  - ${entry.path}: ${formatKiB(entry.bytes)}`);
  }
  if (audit.errors.length > 0) {
    for (const err of audit.errors) {
      console.error(`[FAIL] ${err}`);
    }
    process.exit(1);
  }
  console.log("[PASS] Standalone mobile-editor bundle satisfies size and chunk isolation budgets.");
}
