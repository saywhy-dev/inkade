#!/usr/bin/env bun
/**
 * Whole-repo code-health metrics. Re-runnable at any time:
 *
 *   bun run scripts/check-code-health.ts           # readable summary (never fails)
 *   bun run scripts/check-code-health.ts --json    # machine readable
 *   bun run scripts/check-code-health.ts --strict  # CI gate: fails while any metric is above zero
 *
 * The Wave that lands after this script is expected to drive every metric to 0,
 * which is when `--strict` can be wired into CI.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import * as tsModule from "typescript";

const ts = ((tsModule as unknown as { default?: typeof tsModule }).default ??
  tsModule) as typeof tsModule;

const REPO_ROOT = resolve(import.meta.dir, "..");
const SCAN_DIRS = ["packages", "apps", "scripts"] as const;
const SOURCE_EXTS = new Set([".ts", ".tsx", ".mjs", ".js"]);
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".expo",
  ".expo-export",
  "coverage",
  "locales",
]);
const TEST_FILE = /(\.test\.|\.spec\.)/;
// This file's own pattern tables spell the primitives out; never let it count itself.
const SELF_FILE = "scripts/check-code-health.ts";

/** Declaration-only tables: long by nature, never a decomposition target. */
const SIZE_EXEMPT_FILES = new Set([
  "packages/db/src/schema/sqlite.ts",
  "packages/core/src/tool-definitions.ts",
  "apps/server/src/application/dispatcher.ts",
  "apps/server/src/services/index.ts",
]);

const MAX_FILE_LINES = 400;
const MAX_FUNCTION_LINES = 120;
const MAX_HOOKS_PER_FILE = 8;
const HOOK_PATTERN = /\buse(State|Effect)\s*\(/g;

const RAW_PRIMITIVES: { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "unzipSync(", pattern: /\bunzipSync\s*\(/g },
  { label: "new RegExp(", pattern: /\bnew RegExp\s*\(/g },
  { label: "decodeURIComponent(", pattern: /\bdecodeURIComponent\s*\(/g },
  { label: 'postMessage(…"*"', pattern: /\bpostMessage\s*\([^)]*["']\*["']/g },
  { label: "URL.createObjectURL(", pattern: /\bURL\.createObjectURL\s*\(/g },
];

const BOILERPLATE: { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "entity.changed", pattern: /\bentity\.changed\b/g },
  { label: "inkadeQueryKeys.all", pattern: /\binkadeQueryKeys\.all\b/g },
];

/** Every metric here is a "structural zeroing" target. */
const GOALS = {
  oversizedFiles: 0,
  oversizedFunctions: 0,
  oversizedHooks: 0,
  rawPrimitives: 0,
  boilerplate: 0,
} as const;

interface Finding {
  readonly file: string;
  readonly name?: string;
  readonly lines: number;
}

interface HealthReport {
  readonly sourceFiles: number;
  readonly sourceLines: number;
  readonly oversizedFiles: readonly Finding[];
  readonly oversizedFunctions: readonly Finding[];
  readonly oversizedHooks: readonly Finding[];
  readonly rawPrimitives: { readonly total: number; readonly byLabel: Record<string, number> };
  readonly boilerplate: { readonly total: number; readonly byLabel: Record<string, number> };
}

function collectFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, out);
      continue;
    }
    if (TEST_FILE.test(entry.name)) continue;
    const dot = entry.name.lastIndexOf(".");
    if (dot !== -1 && SOURCE_EXTS.has(entry.name.slice(dot)) && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
}

function countMatches(text: string, pattern: RegExp): number {
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  return text.match(re)?.length ?? 0;
}

function functionName(node: ts.Node, sourceFile: ts.SourceFile): string {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;
  if (ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
    return node.name.getText(sourceFile);
  }
  if (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.initializer &&
    (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
  ) {
    return node.name.text;
  }
  return "<anonymous>";
}

function isFunctionLike(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    (ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)))
  );
}

function measure(relPath: string, text: string): {
  functions: Finding[];
  hooks: number;
} {
  const sourceFile = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true);
  const functions: Finding[] = [];
  const visit = (node: ts.Node) => {
    if (isFunctionLike(node)) {
      const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line;
      const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
      const lines = endLine - startLine + 1;
      if (lines > MAX_FUNCTION_LINES) {
        functions.push({ file: relPath, name: functionName(node, sourceFile), lines });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { functions, hooks: countMatches(text, HOOK_PATTERN) };
}

export function buildHealthReport(): HealthReport {
  const files: string[] = [];
  for (const dir of SCAN_DIRS) collectFiles(join(REPO_ROOT, dir), files);
  files.sort();

  const oversizedFiles: Finding[] = [];
  const oversizedFunctions: Finding[] = [];
  const oversizedHooks: Finding[] = [];
  const rawByLabel: Record<string, number> = {};
  const boilerplateByLabel: Record<string, number> = {};
  let sourceLines = 0;

  for (const file of files) {
    const relPath = relative(REPO_ROOT, file).split("\\").join("/");
    const text = readFileSync(file, "utf8");
    sourceLines += text.split("\n").length;

    if (text.length > 0) {
      const lineCount = text.split("\n").length;
      if (lineCount > MAX_FILE_LINES && !SIZE_EXEMPT_FILES.has(relPath)) {
        oversizedFiles.push({ file: relPath, lines: lineCount });
      }
      const { functions, hooks } = measure(relPath, text);
      oversizedFunctions.push(...functions);
      if (hooks > MAX_HOOKS_PER_FILE) oversizedHooks.push({ file: relPath, lines: hooks });
    }

    if (relPath === SELF_FILE) continue;

    for (const { label, pattern } of RAW_PRIMITIVES) {
      const hits = countMatches(text, pattern);
      if (hits > 0) rawByLabel[label] = (rawByLabel[label] ?? 0) + hits;
    }
    for (const { label, pattern } of BOILERPLATE) {
      const hits = countMatches(text, pattern);
      if (hits > 0) boilerplateByLabel[label] = (boilerplateByLabel[label] ?? 0) + hits;
    }
  }

  const sum = (record: Record<string, number>) =>
    Object.values(record).reduce((total, value) => total + value, 0);

  return {
    sourceFiles: files.length,
    sourceLines,
    oversizedFiles: oversizedFiles.sort((a, b) => b.lines - a.lines),
    oversizedFunctions: oversizedFunctions.sort((a, b) => b.lines - a.lines),
    oversizedHooks: oversizedHooks.sort((a, b) => b.lines - a.lines),
    rawPrimitives: { total: sum(rawByLabel), byLabel: rawByLabel },
    boilerplate: { total: sum(boilerplateByLabel), byLabel: boilerplateByLabel },
  };
}

function printSummary(report: HealthReport): void {
  const { oversizedFiles, oversizedFunctions, oversizedHooks } = report;
  console.log("Inkade code health");
  console.log("──────────────────");
  console.log(
    `source: ${report.sourceFiles} files / ${report.sourceLines} lines (tests & locales excluded)`,
  );
  console.log("");
  console.log(
    `files > ${MAX_FILE_LINES}L: ${oversizedFiles.length}${SIZE_EXEMPT_FILES.size ? ` (exempt: ${[...SIZE_EXEMPT_FILES].join(", ")})` : ""}`,
  );
  for (const finding of oversizedFiles) console.log(`  ${finding.lines}L  ${finding.file}`);
  console.log("");
  console.log(`functions/components > ${MAX_FUNCTION_LINES}L: ${oversizedFunctions.length}`);
  for (const finding of oversizedFunctions.slice(0, 40)) {
    console.log(`  ${finding.lines}L  ${finding.file} :: ${finding.name}`);
  }
  if (oversizedFunctions.length > 40) {
    console.log(`  … ${oversizedFunctions.length - 40} more (use --json for the full list)`);
  }
  console.log("");
  console.log(`hooks (useState+useEffect > ${MAX_HOOKS_PER_FILE}) files: ${oversizedHooks.length}`);
  for (const finding of oversizedHooks) console.log(`  ${finding.lines}   ${finding.file}`);
  console.log("");
  console.log(`raw dangerous primitives: ${report.rawPrimitives.total}`);
  for (const [label, hits] of Object.entries(report.rawPrimitives.byLabel).sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${hits}   ${label}`);
  }
  console.log("");
  console.log(`boilerplate: ${report.boilerplate.total}`);
  for (const [label, hits] of Object.entries(report.boilerplate.byLabel).sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${hits}   ${label}`);
  }
}

function strictFailures(report: HealthReport): string[] {
  const failures: string[] = [];
  if (report.oversizedFiles.length > GOALS.oversizedFiles) {
    failures.push(`oversizedFiles=${report.oversizedFiles.length} (goal ${GOALS.oversizedFiles})`);
  }
  if (report.oversizedFunctions.length > GOALS.oversizedFunctions) {
    failures.push(
      `oversizedFunctions=${report.oversizedFunctions.length} (goal ${GOALS.oversizedFunctions})`,
    );
  }
  if (report.oversizedHooks.length > GOALS.oversizedHooks) {
    failures.push(`oversizedHooks=${report.oversizedHooks.length} (goal ${GOALS.oversizedHooks})`);
  }
  if (report.rawPrimitives.total > GOALS.rawPrimitives) {
    failures.push(
      `rawPrimitives=${report.rawPrimitives.total} (goal ${GOALS.rawPrimitives})`,
    );
  }
  if (report.boilerplate.total > GOALS.boilerplate) {
    failures.push(`boilerplate=${report.boilerplate.total} (goal ${GOALS.boilerplate})`);
  }
  return failures;
}

function main(): void {
  const args = new Set(process.argv.slice(2));
  const report = buildHealthReport();

  if (args.has("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printSummary(report);
  }

  if (args.has("--strict")) {
    const failures = strictFailures(report);
    if (failures.length > 0) {
      console.error(`\ncode health --strict FAILED: ${failures.join(", ")}`);
      process.exit(1);
    }
  }
}

if (import.meta.main) main();
