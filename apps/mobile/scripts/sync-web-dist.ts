import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  assertMobileEditorBundle,
  auditMobileEditorBundle,
  walkBundleFiles,
} from "./mobile-editor-bundle-contract.ts";

export interface SyncWebDistOptions {
  readonly sourceDir?: string | undefined;
  readonly targetDir?: string | undefined;
}

export interface SyncWebDistResult {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly copiedFiles: number;
  readonly totalBytes: number;
}

/**
 * Deterministically bundles the built lean `apps/web/dist-mobile-editor` canvas assets into
 * `apps/mobile/assets/web-dist` for App Store 2.5.2 / 4.7.2-compliant offline cold boot
 * (zero remote JS downloads or hot updates).
 *
 * Fail-closed: the source directory is audited against the shared mobile-editor bundle contract
 * *before* any copy, so a full Web PWA build (service worker, PWA manifest, prewarm manifest,
 * desktop-only lazily loaded engines, or anything above the 7 MiB budget) can never be shipped
 * inside the native APK/IPA. The copied target is audited again afterwards.
 */
export function syncWebDistDirectory(options?: SyncWebDistOptions): SyncWebDistResult {
  const mobileRoot = resolve(dirname(import.meta.path), "..");
  const repoRoot = resolve(mobileRoot, "../..");
  const sourceDir = resolve(options?.sourceDir ?? join(repoRoot, "apps/web/dist-mobile-editor"));
  const targetDir = resolve(options?.targetDir ?? join(mobileRoot, "assets/web-dist"));

  const sourceIndex = join(sourceDir, "index.html");
  if (!existsSync(sourceDir) || !existsSync(sourceIndex)) {
    throw new Error(
      `Missing built web shell at "${sourceDir}". Run \`bun run build:mobile-editor\` before bundling mobile offline assets.`,
    );
  }

  const sourceAudit = assertMobileEditorBundle(
    sourceDir,
    "mobile offline canvas source (expected apps/web/dist-mobile-editor)",
  );
  for (const warning of sourceAudit.warnings) {
    console.warn(`[WARN] ${warning}`);
  }

  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  cpSync(sourceDir, targetDir, { recursive: true });

  const targetIndex = join(targetDir, "index.html");
  if (!existsSync(targetIndex)) {
    throw new Error(`Failed to copy index.html into "${targetDir}".`);
  }

  const targetAudit = auditMobileEditorBundle(targetDir);
  if (targetAudit.errors.length > 0) {
    throw new Error(
      `Copied bundle at "${targetDir}" violates the mobile-editor contract:\n${targetAudit.errors
        .map((error) => `  - ${error}`)
        .join("\n")}`,
    );
  }

  return {
    sourceDir,
    targetDir,
    copiedFiles: walkBundleFiles(targetDir).length,
    totalBytes: targetAudit.totalBytes,
  };
}

if (import.meta.main) {
  const result = syncWebDistDirectory();
  console.log(
    `[sync-web-dist] Bundled ${result.copiedFiles} files (${result.totalBytes} bytes, ${(result.totalBytes / (1024 * 1024)).toFixed(2)} MiB) from ${result.sourceDir} -> ${result.targetDir}`,
  );
}
