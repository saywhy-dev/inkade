import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export const DEFAULT_WALK_IGNORE_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "dist-mobile-editor",
  "web-dist",
  "build",
  "target",
  ".gradle",
  "src-tauri",
  ".git",
  ".next",
  ".turbo",
  ".expo",
  ".expo-export",
  "coverage",
  "test-results",
  "playwright-report",
]);

export const TEST_FILE_SUFFIX_RE = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/;

export function normalizePosixPath(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

export interface WalkFilesOptions {
  readonly extensions?: readonly string[] | ReadonlySet<string> | undefined;
  readonly filePattern?: RegExp | undefined;
  readonly ignoreDirs?: ReadonlySet<string> | undefined;
  readonly extraIgnoreDirs?: readonly string[] | undefined;
  readonly excludeTestFiles?: boolean | undefined;
  readonly excludeDeclarations?: boolean | undefined;
  readonly excludeRelDirs?: readonly string[] | undefined;
  readonly excludeRelFiles?: readonly string[] | undefined;
  readonly rootDir?: string | undefined;
  readonly relativePaths?: boolean | undefined;
  readonly sort?: boolean | undefined;
}

function hasAllowedExtension(fileName: string, allowed: ReadonlySet<string> | null): boolean {
  if (!allowed) return true;
  for (const ext of allowed) {
    if (fileName.endsWith(ext)) return true;
  }
  return false;
}

/**
 * Recursively collects files under one or more directories with consistent ignore-dir
 * filtering, extension matching, test/declaration exclusions, and POSIX `/` normalization.
 */
export function walkFiles(
  dirs: string | readonly string[],
  options: WalkFilesOptions = {},
): string[] {
  const dirList = typeof dirs === "string" ? [dirs] : dirs;
  const rootDir = options.rootDir ? resolve(options.rootDir) : null;
  const ignoreDirs = new Set(options.ignoreDirs ?? DEFAULT_WALK_IGNORE_DIRS);
  if (options.extraIgnoreDirs) {
    for (const dirName of options.extraIgnoreDirs) {
      ignoreDirs.add(dirName);
    }
  }
  const allowedExts = options.extensions
    ? new Set(
        Array.from(options.extensions, (ext) => (ext.startsWith(".") ? ext : `.${ext}`)),
      )
    : null;
  const excludedRelDirs = new Set(
    (options.excludeRelDirs ?? []).map((dir) => normalizePosixPath(dir).replace(/\/+$/, "")),
  );
  const excludedRelFiles = new Set(
    (options.excludeRelFiles ?? []).map((file) => normalizePosixPath(file)),
  );
  const shouldSort = options.sort ?? true;
  const out: string[] = [];

  const visit = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (ignoreDirs.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (rootDir && excludedRelDirs.size > 0) {
          const relDir = normalizePosixPath(relative(rootDir, full));
          if (excludedRelDirs.has(relDir)) continue;
        }
        visit(full);
        continue;
      }

      if (!entry.isFile()) continue;
      if (options.excludeDeclarations && entry.name.endsWith(".d.ts")) continue;
      if (options.excludeTestFiles && TEST_FILE_SUFFIX_RE.test(entry.name)) continue;
      if (options.filePattern && !options.filePattern.test(entry.name)) continue;
      if (!hasAllowedExtension(entry.name, allowedExts)) continue;

      const full = join(dir, entry.name);
      const rel = rootDir ? normalizePosixPath(relative(rootDir, full)) : null;
      if (rel && excludedRelFiles.has(rel)) continue;

      out.push(options.relativePaths && rel !== null ? rel : normalizePosixPath(full));
    }
  };

  for (const dir of dirList) {
    visit(rootDir ? resolve(rootDir, dir) : resolve(dir));
  }

  return shouldSort ? out.sort() : out;
}
