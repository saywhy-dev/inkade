import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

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

function countTreeStats(dir: string): { readonly files: number; readonly bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = countTreeStats(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += statSync(full).size;
    }
  }
  return { files, bytes };
}

/**
 * Deterministically bundles built `apps/web/dist-mobile-editor` static canvas assets into
 * `apps/mobile/assets/web-dist` for App Store 2.5.2 / 4.7.2-compliant offline cold boot
 * (zero remote JS downloads or hot updates).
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

  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  cpSync(sourceDir, targetDir, { recursive: true });

  const targetIndex = join(targetDir, "index.html");
  if (!existsSync(targetIndex)) {
    throw new Error(`Failed to copy index.html into "${targetDir}".`);
  }

  const stats = countTreeStats(targetDir);
  return {
    sourceDir,
    targetDir,
    copiedFiles: stats.files,
    totalBytes: stats.bytes,
  };
}

if (import.meta.main) {
  const result = syncWebDistDirectory();
  console.log(
    `[sync-web-dist] Bundled ${result.copiedFiles} files (${result.totalBytes} bytes) from ${result.sourceDir} -> ${result.targetDir}`,
  );
}
