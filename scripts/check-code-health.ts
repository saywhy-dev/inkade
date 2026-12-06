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
import * as ts from "typescript";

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
const REACT_HOOK_NAMES = new Set(["useState", "useEffect"]);

/** Every metric here is a "structural zeroing" target. */
const GOALS = {
  oversizedFiles: 0,
  oversizedFunctions: 0,
  oversizedHooks: 0,
  rawPrimitives: 0,
  boilerplate: 0,
} as const;

export interface Finding {
  readonly file: string;
  readonly name?: string;
  readonly lines: number;
}

export interface HealthReport {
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

function incrementRecord(record: Record<string, number>, key: string): void {
  record[key] = (record[key] ?? 0) + 1;
}

function getCalleeName(expr: ts.LeftHandSideExpression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

function isUrlCreateObjectUrlCall(expr: ts.LeftHandSideExpression): boolean {
  if (!ts.isPropertyAccessExpression(expr) || expr.name.text !== "createObjectURL") {
    return false;
  }
  const target = expr.expression;
  if (ts.isIdentifier(target) && target.text === "URL") return true;
  if (ts.isPropertyAccessExpression(target) && target.name.text === "URL") return true;
  return false;
}

function hasWildcardOriginArg(args: ts.NodeArray<ts.Expression>): boolean {
  return args.some(
    (arg) =>
      (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && arg.text === "*",
  );
}

function measure(
  relPath: string,
  text: string,
  includePrimitives: boolean,
): {
  functions: Finding[];
  hooks: number;
  rawByLabel: Record<string, number>;
  boilerplateByLabel: Record<string, number>;
} {
  const sourceFile = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true);
  const functions: Finding[] = [];
  const rawByLabel: Record<string, number> = {};
  const boilerplateByLabel: Record<string, number> = {};
  let hooks = 0;

  const visit = (node: ts.Node) => {
    if (isFunctionLike(node)) {
      const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line;
      const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
      const lines = endLine - startLine + 1;
      if (lines > MAX_FUNCTION_LINES) {
        functions.push({ file: relPath, name: functionName(node, sourceFile), lines });
      }
    }

    if (ts.isCallExpression(node)) {
      const calleeName = getCalleeName(node.expression);
      if (calleeName && REACT_HOOK_NAMES.has(calleeName)) {
        hooks += 1;
      }
      if (includePrimitives) {
        if (calleeName === "unzipSync") {
          incrementRecord(rawByLabel, "unzipSync(");
        } else if (calleeName === "decodeURIComponent") {
          incrementRecord(rawByLabel, "decodeURIComponent(");
        } else if (calleeName === "postMessage" && hasWildcardOriginArg(node.arguments)) {
          incrementRecord(rawByLabel, 'postMessage(…"*"');
        } else if (isUrlCreateObjectUrlCall(node.expression)) {
          incrementRecord(rawByLabel, "URL.createObjectURL(");
        }
      }
    } else if (includePrimitives && ts.isNewExpression(node)) {
      const ctorName = getCalleeName(node.expression);
      if (ctorName === "RegExp") {
        incrementRecord(rawByLabel, "new RegExp(");
      }
    } else if (includePrimitives) {
      if (
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        node.text === "entity.changed"
      ) {
        incrementRecord(boilerplateByLabel, "entity.changed");
      } else if (
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "inkadeQueryKeys" &&
        node.name.text === "all"
      ) {
        incrementRecord(boilerplateByLabel, "inkadeQueryKeys.all");
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { functions, hooks, rawByLabel, boilerplateByLabel };
}

export function buildHealthReport(repoRoot: string = REPO_ROOT): HealthReport {
  const files: string[] = [];
  for (const dir of SCAN_DIRS) collectFiles(join(repoRoot, dir), files);
  files.sort();

  const oversizedFiles: Finding[] = [];
  const oversizedFunctions: Finding[] = [];
  const oversizedHooks: Finding[] = [];
  const rawByLabel: Record<string, number> = {};
  const boilerplateByLabel: Record<string, number> = {};
  let sourceLines = 0;

  for (const file of files) {
    const relPath = relative(repoRoot, file).split("\\").join("/");
    const text = readFileSync(file, "utf8");
    sourceLines += text.split("\n").length;

    if (text.length > 0) {
      const lineCount = text.split("\n").length;
      if (lineCount > MAX_FILE_LINES && !SIZE_EXEMPT_FILES.has(relPath)) {
        oversizedFiles.push({ file: relPath, lines: lineCount });
      }
      const includePrimitives = relPath !== SELF_FILE;
      const measured = measure(relPath, text, includePrimitives);
      oversizedFunctions.push(...measured.functions);
      if (measured.hooks > MAX_HOOKS_PER_FILE) {
        oversizedHooks.push({ file: relPath, lines: measured.hooks });
      }
      for (const [label, hits] of Object.entries(measured.rawByLabel)) {
        rawByLabel[label] = (rawByLabel[label] ?? 0) + hits;
      }
      for (const [label, hits] of Object.entries(measured.boilerplateByLabel)) {
        boilerplateByLabel[label] = (boilerplateByLabel[label] ?? 0) + hits;
      }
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
