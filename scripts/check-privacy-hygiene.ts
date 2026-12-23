#!/usr/bin/env bun
/** Fail-closed privacy hygiene guard for public documentation and shipped skill prompts. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");

export interface PrivacyRule {
  readonly id: string;
  readonly description: string;
  readonly pattern: RegExp;
}

export interface PrivacyViolation {
  readonly file: string;
  readonly line: number;
  readonly ruleId: string;
  readonly match: string;
}

export interface PrivacyAuditResult {
  readonly passed: boolean;
  readonly scannedFiles: number;
  readonly agentsFiles: readonly string[];
  readonly violations: readonly PrivacyViolation[];
}

/**
 * Patterns that must never appear in documentation or shipped skill prompts:
 * personal workstation absolute paths, internal BB thread storage/identifiers,
 * and the private deployment hostname.
 */
export const PRIVACY_RULES: readonly PrivacyRule[] = [
  {
    id: "personal-home-path",
    description: "personal macOS/Linux home directory path",
    pattern: /\/Users\/[A-Za-z0-9._-]+/g,
  },
  {
    id: "thread-storage",
    description: "internal BB thread storage path",
    pattern: /\.bb\/thread-storage/g,
  },
  {
    id: "thread-reference",
    description: "internal BB thread reference (@thread:thr_* or bare thr_*)",
    pattern: /(?:@thread:)?thr_[A-Za-z0-9]+/g,
  },
  {
    id: "bb-runtime",
    description: "internal BB runtime skill path",
    pattern: /\.bb\/runtime/g,
  },
  {
    id: "private-hostname",
    description: "private deployment hostname",
    pattern: /inkade\.saywhy\.dev/g,
  },
];

export const DEFAULT_PRIVACY_SCAN_ROOTS: readonly string[] = [
  "docs",
  "openspec",
  ".agents/skills",
  ".github",
  "AGENTS.md",
  "SECURITY.md",
  "GATES.md",
  "README.md",
  "README.zh-CN.md",
  "CHANGELOG.md",
  "THIRD-PARTY-NOTICES.md",
  "Dockerfile",
  "docker-compose.yml",
  ".env.example",
  "package.json",
] as const;

const TEXT_FILE_RE = /\.(?:md|mdx|txt|ya?ml|json|ts|tsx|js|mjs|rs|toml|css|html)$/i;
const AGENTS_FILENAME = "AGENTS.md";
const SKIP_AGENTS_DISCOVERY_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "target",
  ".expo",
  ".expo-export",
  ".build-stage",
  "coverage",
  "web-dist",
  ".cache",
  "data",
]);

function collectFiles(absPath: string): string[] {
  if (!existsSync(absPath)) return [];
  const info = statSync(absPath);
  if (info.isFile()) return [absPath];
  if (!info.isDirectory()) return [];
  const out: string[] = [];
  for (const entry of readdirSync(absPath, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    const child = join(absPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(child));
    } else if (TEXT_FILE_RE.test(entry.name)) {
      out.push(child);
    }
  }
  return out;
}

function collectNestedAgentsFiles(absDir: string): string[] {
  if (!existsSync(absDir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_AGENTS_DISCOVERY_DIRS.has(entry.name)) continue;
      out.push(...collectNestedAgentsFiles(join(absDir, entry.name)));
    } else if (entry.isFile() && entry.name === AGENTS_FILENAME) {
      out.push(join(absDir, entry.name));
    }
  }
  return out;
}

/**
 * Scans the configured roots (plus recursively discovered `**\/AGENTS.md` when `roots` includes
 * `AGENTS.md`, skipping `node_modules`/`.git`/build output dirs) for private paths, internal
 * thread IDs, and private hosts.
 */
export function auditPrivacyHygiene(
  repoRoot: string = REPO_ROOT,
  roots: readonly string[] = DEFAULT_PRIVACY_SCAN_ROOTS,
): PrivacyAuditResult {
  const resolvedRoot = resolve(repoRoot);
  const files = new Set<string>();
  for (const root of roots) {
    for (const file of collectFiles(resolve(resolvedRoot, root))) {
      files.add(file);
    }
  }
  if (roots.includes(AGENTS_FILENAME)) {
    for (const agentsFile of collectNestedAgentsFiles(resolvedRoot)) {
      files.add(agentsFile);
    }
  }
  const sortedFiles = [...files].sort();
  const agentsFiles = sortedFiles
    .map((file) => relative(resolvedRoot, file).replace(/\\/g, "/"))
    .filter((rel) => rel === AGENTS_FILENAME || rel.endsWith(`/${AGENTS_FILENAME}`));
  const violations: PrivacyViolation[] = [];
  for (const file of sortedFiles) {
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (content.includes("\u0000")) continue;
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      for (const rule of PRIVACY_RULES) {
        rule.pattern.lastIndex = 0;
        for (const match of line.matchAll(rule.pattern)) {
          violations.push({
            file: relative(resolvedRoot, file).replace(/\\/g, "/"),
            line: index + 1,
            ruleId: rule.id,
            match: match[0],
          });
        }
      }
    }
  }
  return { passed: violations.length === 0, scannedFiles: files.size, agentsFiles, violations };
}

function main(): void {
  const result = auditPrivacyHygiene(REPO_ROOT);
  if (!result.passed) {
    console.error(
      `[check:privacy-hygiene] FAIL: ${result.violations.length} private reference(s) found in ${result.scannedFiles} scanned file(s):`,
    );
    for (const violation of result.violations) {
      console.error(
        `  - ${violation.file}:${violation.line} [${violation.ruleId}] ${violation.match}`,
      );
    }
    process.exit(1);
  }
  console.log(
    `[check:privacy-hygiene] PASS: 0 private references across ${result.scannedFiles} tracked doc/skill file(s) (AGENTS.md: ${result.agentsFiles.length} [${result.agentsFiles.join(", ")}]).`,
  );
}

if (import.meta.main) main();
