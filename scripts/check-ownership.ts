#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { normalizePosixPath } from "./lib/fs-walk.ts";

export interface PhaseOwnerEntry {
  readonly id: string;
  readonly description?: string | undefined;
  readonly patterns: readonly string[];
}

export interface PhaseOwnershipManifest {
  readonly version: number;
  readonly owners: readonly PhaseOwnerEntry[];
}

export interface OwnershipOverlap {
  readonly file: string;
  readonly owners: readonly string[];
}

export interface OwnershipAuditResult {
  readonly passed: boolean;
  readonly totalFiles: number;
  readonly uncoveredFiles: readonly string[];
  readonly overlappingFiles: readonly OwnershipOverlap[];
  readonly ownerCounts: Readonly<Record<string, number>>;
  readonly errors: readonly string[];
}

export interface EnforceOwnerResult {
  readonly passed: boolean;
  readonly ownerId: string;
  readonly checkedFiles: number;
  readonly violations: readonly string[];
}

interface CompiledOwner {
  readonly id: string;
  readonly regexes: readonly RegExp[];
}

const JS_TS_PATTERNS = ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs"] as const;
const REGEX_META_RE = /[.+^$|()[\]\\]/;

function splitBraceGroup(
  pattern: string,
  start: number,
): { readonly alts: string[]; readonly next: number } | null {
  let depth = 0;
  let current = "";
  const alts: string[] = [];
  for (let i = start + 1; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (!ch) break;
    if (ch === "{") {
      depth += 1;
      current += ch;
    } else if (ch === "}") {
      if (depth === 0) {
        alts.push(current);
        return { alts, next: i + 1 };
      }
      depth -= 1;
      current += ch;
    } else if (ch === "," && depth === 0) {
      alts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  return null;
}

function globBodyToRegexSource(pattern: string): string {
  let regex = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (!ch) break;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        regex += pattern[i + 2] === "/" ? "(?:.+/)?" : ".*";
        i += pattern[i + 2] === "/" ? 3 : 2;
      } else {
        regex += "[^/]*";
        i += 1;
      }
      continue;
    }
    if (ch === "?") {
      regex += "[^/]";
      i += 1;
      continue;
    }
    if (ch === "{") {
      const group = splitBraceGroup(pattern, i);
      if (group) {
        regex += `(?:${group.alts.map((alt) => globBodyToRegexSource(alt)).join("|")})`;
        i = group.next;
        continue;
      }
    }
    regex += REGEX_META_RE.test(ch) ? `\\${ch}` : ch;
    i += 1;
  }
  return regex;
}

export function globToRegExp(pattern: string): RegExp {
  const normalized = normalizePosixPath(pattern).replace(/^\.\//, "");
  return new RegExp(`^${globBodyToRegexSource(normalized)}$`);
}

function compileOwners(manifest: PhaseOwnershipManifest): {
  readonly compiled: readonly CompiledOwner[];
  readonly errors: readonly string[];
} {
  const rawOwners: unknown = manifest?.owners;
  if (!Array.isArray(rawOwners) || rawOwners.length === 0) {
    return {
      compiled: [],
      errors: ["Ownership manifest has no owners (owners.length === 0); fail-closed."],
    };
  }
  const seenIds = new Set<string>();
  const compiled: CompiledOwner[] = [];
  const errors: string[] = [];

  for (const owner of manifest.owners) {
    const id = owner.id.trim();
    const rawPatterns: unknown = owner.patterns;
    if (!id) {
      errors.push("Ownership manifest contains an owner with an empty id.");
    } else if (seenIds.has(id)) {
      errors.push(`Duplicate owner id "${id}" in ownership manifest.`);
    } else if (!Array.isArray(rawPatterns) || rawPatterns.length === 0) {
      errors.push(`Owner "${id}" has no patterns.`);
    } else {
      seenIds.add(id);
      compiled.push({ id, regexes: owner.patterns.map((p: string) => globToRegExp(p)) });
    }
  }
  return { compiled, errors };
}

function matchFileOwners(filePath: string, compiled: readonly CompiledOwner[]): string[] {
  const normalized = normalizePosixPath(filePath).replace(/^\.\//, "");
  return compiled.filter((owner) => owner.regexes.some((rx) => rx.test(normalized))).map((o) => o.id);
}

export function auditOwnership(
  files: readonly string[],
  manifest: PhaseOwnershipManifest,
): OwnershipAuditResult {
  const { compiled, errors: compileErrors } = compileOwners(manifest);
  const errors = [...compileErrors];
  const ownerCounts: Record<string, number> = {};
  for (const owner of compiled) ownerCounts[owner.id] = 0;
  if (files.length === 0) errors.push("No JS/TS source files were provided to auditOwnership.");

  const uncoveredFiles: string[] = [];
  const overlappingFiles: OwnershipOverlap[] = [];
  for (const rawFile of files) {
    const file = normalizePosixPath(rawFile).replace(/^\.\//, "");
    const matched = matchFileOwners(file, compiled);
    if (matched.length === 0) {
      uncoveredFiles.push(file);
    } else {
      for (const ownerId of matched) ownerCounts[ownerId] = (ownerCounts[ownerId] ?? 0) + 1;
      if (matched.length > 1) overlappingFiles.push({ file, owners: matched });
    }
  }

  return {
    passed: errors.length === 0 && uncoveredFiles.length === 0 && overlappingFiles.length === 0,
    totalFiles: files.length,
    uncoveredFiles,
    overlappingFiles,
    ownerCounts,
    errors,
  };
}

export function auditEnforcedOwnerChanges(
  changedFiles: readonly string[],
  manifest: PhaseOwnershipManifest,
  ownerId: string,
): EnforceOwnerResult {
  const { compiled, errors } = compileOwners(manifest);
  if (errors.length > 0) {
    return { passed: false, ownerId, checkedFiles: changedFiles.length, violations: errors };
  }
  if (!compiled.some((owner) => owner.id === ownerId)) {
    return {
      passed: false,
      ownerId,
      checkedFiles: changedFiles.length,
      violations: [`Unknown owner "${ownerId}" not found in phase-ownership manifest.`],
    };
  }

  const violations: string[] = [];
  for (const rawFile of changedFiles) {
    const file = normalizePosixPath(rawFile).replace(/^\.\//, "");
    const matched = matchFileOwners(file, compiled);
    if (matched.length === 0) {
      violations.push(`Unowned changed/added file "${file}" (expected owner "${ownerId}").`);
    } else if (matched.length > 1 || matched[0] !== ownerId) {
      violations.push(
        `Out-of-scope file "${file}" owned by [${matched.join(", ")}] (expected "${ownerId}").`,
      );
    }
  }
  return { passed: violations.length === 0, ownerId, checkedFiles: changedFiles.length, violations };
}

function runGitLines(repoRoot: string, args: readonly string[]): string[] {
  const proc = spawnSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (proc.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${proc.stderr?.trim() || proc.stdout?.trim() || String(proc.status)}`,
    );
  }
  return (proc.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function parseCliArgs(argv: readonly string[]): {
  readonly manifestPath: string;
  readonly enforceOwner: string | null;
  readonly baseRef: string;
  readonly json: boolean;
} {
  let manifestPath = resolve(REPO_ROOT, "scripts/phase-ownership.json");
  let enforceOwner: string | null = null;
  let baseRef = "HEAD";
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--manifest" && argv[i + 1]) {
      manifestPath = resolve(REPO_ROOT, argv[i + 1] ?? "");
      i += 1;
    } else if (arg?.startsWith("--manifest=")) {
      manifestPath = resolve(REPO_ROOT, arg.slice("--manifest=".length));
    } else if (arg === "--enforce-owner" && argv[i + 1]) {
      enforceOwner = argv[i + 1] ?? null;
      i += 1;
    } else if (arg?.startsWith("--enforce-owner=")) {
      enforceOwner = arg.slice("--enforce-owner=".length);
    } else if (arg === "--base" && argv[i + 1]) {
      baseRef = argv[i + 1] ?? "HEAD";
      i += 1;
    } else if (arg?.startsWith("--base=")) {
      baseRef = arg.slice("--base=".length);
    }
  }
  return { manifestPath, enforceOwner, baseRef, json };
}

function loadManifest(manifestPath: string): PhaseOwnershipManifest {
  if (!existsSync(manifestPath)) throw new Error(`Missing ownership manifest at ${manifestPath}`);
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("owners" in parsed)) {
    throw new Error(`Invalid ownership manifest JSON in ${manifestPath}`);
  }
  return parsed as PhaseOwnershipManifest;
}

function main(): void {
  const args = parseCliArgs(process.argv.slice(2));
  let manifest: PhaseOwnershipManifest;
  let trackedFiles: string[];
  let enforceResult: EnforceOwnerResult | null = null;
  try {
    manifest = loadManifest(args.manifestPath);
    trackedFiles = runGitLines(REPO_ROOT, ["ls-files", ...JS_TS_PATTERNS]);
    if (args.enforceOwner !== null) {
      const diffFiles = runGitLines(REPO_ROOT, ["diff", "--name-only", args.baseRef]);
      const untrackedJsTs = runGitLines(REPO_ROOT, [
        "ls-files",
        "--others",
        "--exclude-standard",
        ...JS_TS_PATTERNS,
      ]);
      const uniqueChanged = Array.from(new Set([...diffFiles, ...untrackedJsTs])).sort();
      enforceResult = auditEnforcedOwnerChanges(uniqueChanged, manifest, args.enforceOwner);
    }
  } catch (err) {
    console.error(`[check:ownership] FAIL (${err instanceof Error ? err.message : String(err)})`);
    process.exit(1);
  }

  const partition = auditOwnership(trackedFiles, manifest);
  if (args.json) console.log(JSON.stringify({ partition, enforce: enforceResult }, null, 2));

  if (!partition.passed || (enforceResult !== null && !enforceResult.passed)) {
    console.error("[check:ownership] FAIL:");
    for (const err of partition.errors) console.error(`  - [manifest] ${err}`);
    for (const file of partition.uncoveredFiles) console.error(`  - [uncovered] ${file}`);
    for (const ov of partition.overlappingFiles) {
      console.error(`  - [overlap] ${ov.file} -> [${ov.owners.join(", ")}]`);
    }
    for (const v of enforceResult?.violations ?? []) {
      console.error(`  - [enforce:${args.enforceOwner ?? ""}] ${v}`);
    }
    process.exit(1);
  }

  const owners = Object.keys(partition.ownerCounts).length;
  const enforceNote = enforceResult
    ? `; enforce-owner=${enforceResult.ownerId} checked ${enforceResult.checkedFiles} changed/added file(s)`
    : "";
  console.log(
    `[check:ownership] PASS (${partition.totalFiles} tracked JS/TS files uniquely partitioned across ${owners} owners${enforceNote}).`,
  );
}

if (import.meta.main) main();
