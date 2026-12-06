import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

function findNewestMtimeMs(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = findNewestMtimeMs(full);
      if (child > newest) newest = child;
    } else if (entry.isFile() && !entry.name.includes(".test.")) {
      const mtime = statSync(full).mtimeMs;
      if (mtime > newest) newest = mtime;
    }
  }
  return newest;
}

/**
 * Pre-flight validation before spawning Playwright workers:
 * ensures `apps/web/dist/index.html` exists and warns when `apps/web/src` is newer than the build.
 */
export default function globalSetup(): void {
  if (process.env.INKADE_E2E_BASE_URL?.trim()) {
    return;
  }

  const repoRoot = resolve(import.meta.dirname, "..");
  const distIndex = resolve(repoRoot, "apps/web/dist/index.html");
  if (!existsSync(distIndex)) {
    throw new Error(
      `[e2e] Built Web SPA not found at ${distIndex}. Run "bun run build:web" before running E2E tests.`,
    );
  }

  const webSrcDir = resolve(repoRoot, "apps/web/src");
  if (existsSync(webSrcDir)) {
    const distMtime = statSync(distIndex).mtimeMs;
    const newestSrcMtime = findNewestMtimeMs(webSrcDir);
    if (newestSrcMtime > distMtime + 2_000) {
      console.warn(
        `[e2e] WARNING: apps/web/src has files newer than apps/web/dist/index.html. Run "bun run build:web" if E2E should exercise recent UI changes.`,
      );
    }
  }
}
