#!/usr/bin/env bun
/**
 * Whole-repo code-health metrics. Re-runnable at any time:
 *
 *   bun run scripts/check-code-health.ts                   # readable summary (never fails)
 *   bun run scripts/check-code-health.ts --json            # machine readable
 *   bun run scripts/check-code-health.ts --strict-frontend # CI gate: converged frontend/shared workspaces + mobile route shells
 *   bun run scripts/check-code-health.ts --strict          # CI gate: fails while any metric is above zero
 *
 * The Wave that lands after this script is expected to drive every metric to 0,
 * which is when `--strict` can be wired into CI.
 */
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import * as ts from "typescript";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SCAN_DIRS = ["packages", "apps", "scripts"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"] as const;
const ENTITY_CHANGED_EVENT = ["entity", "changed"].join(".");

/** Declaration-only tables: long by nature, never a decomposition target. */
export const SIZE_EXEMPT_FILES: ReadonlySet<string> = new Set([
  "packages/db/src/schema/sqlite.ts",
  "apps/server/src/application/dispatcher.ts",
  "apps/server/src/services/index.ts",
]);

const MAX_FILE_LINES = 400;
const MAX_FUNCTION_LINES = 120;
const MAX_HOOKS_PER_FILE = 8;
export const MAX_MOBILE_ROUTE_SHELL_LINES = 220;
export const MOBILE_ROUTE_SHELL_PREFIX = "apps/mobile/app/";
export const STRICT_FRONTEND_PREFIXES = [
  "packages/sync-engine/",
  "packages/sdk/",
  "apps/web/",
  "apps/mobile/",
] as const;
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
  readonly staleExemptFiles: readonly string[];
  readonly oversizedFiles: readonly Finding[];
  readonly oversizedFunctions: readonly Finding[];
  readonly oversizedHooks: readonly Finding[];
  readonly oversizedMobileRouteShells: readonly Finding[];
  readonly rawPrimitives: { readonly total: number; readonly byLabel: Record<string, number> };
  readonly boilerplate: { readonly total: number; readonly byLabel: Record<string, number> };
}

export interface StrictFrontendAuditResult {
  readonly passed: boolean;
  readonly oversizedFiles: readonly Finding[];
  readonly oversizedFunctions: readonly Finding[];
  readonly oversizedHooks: readonly Finding[];
  readonly oversizedMobileRouteShells: readonly Finding[];
  readonly diagnostics: readonly string[];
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
      if (calleeName === "unzipSync") {
        incrementRecord(rawByLabel, "unzipSync(");
      } else if (calleeName === "decodeURIComponent") {
        incrementRecord(rawByLabel, "decodeURIComponent(");
      } else if (calleeName === "postMessage" && hasWildcardOriginArg(node.arguments)) {
        incrementRecord(rawByLabel, 'postMessage(…"*"');
      } else if (isUrlCreateObjectUrlCall(node.expression)) {
        incrementRecord(rawByLabel, "URL.createObjectURL(");
      }
    } else if (ts.isNewExpression(node)) {
      const ctorName = getCalleeName(node.expression);
      if (ctorName === "RegExp") {
        incrementRecord(rawByLabel, "new RegExp(");
      }
    } else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text === ENTITY_CHANGED_EVENT
    ) {
      incrementRecord(boilerplateByLabel, ENTITY_CHANGED_EVENT);
    } else if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "inkadeQueryKeys" &&
      node.name.text === "all"
    ) {
      incrementRecord(boilerplateByLabel, "inkadeQueryKeys.all");
    }

    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { functions, hooks, rawByLabel, boilerplateByLabel };
}

export function buildHealthReport(
  repoRoot: string = REPO_ROOT,
  exemptFiles: ReadonlySet<string> = SIZE_EXEMPT_FILES,
): HealthReport {
  const files = walkFiles(SCAN_DIRS, {
    rootDir: repoRoot,
    extensions: SOURCE_EXTENSIONS,
    extraIgnoreDirs: ["locales"],
    excludeTestFiles: true,
    excludeDeclarations: true,
  });

  const staleExemptFiles =
    resolve(repoRoot) === REPO_ROOT
      ? [...exemptFiles].filter((rel) => !existsSync(resolve(repoRoot, rel))).sort()
      : [];

  const oversizedFiles: Finding[] = [];
  const oversizedFunctions: Finding[] = [];
  const oversizedHooks: Finding[] = [];
  const oversizedMobileRouteShells: Finding[] = [];
  const rawByLabel: Record<string, number> = {};
  const boilerplateByLabel: Record<string, number> = {};
  let sourceLines = 0;

  for (const file of files) {
    const relPath = normalizePosixPath(relative(repoRoot, file));
    const text = readFileSync(file, "utf8");
    sourceLines += text.split("\n").length;

    if (text.length > 0) {
      const lineCount = text.split("\n").length;
      if (lineCount > MAX_FILE_LINES && !exemptFiles.has(relPath)) {
        oversizedFiles.push({ file: relPath, lines: lineCount });
      }
      if (
        relPath.startsWith(MOBILE_ROUTE_SHELL_PREFIX) &&
        lineCount > MAX_MOBILE_ROUTE_SHELL_LINES
      ) {
        oversizedMobileRouteShells.push({ file: relPath, lines: lineCount });
      }
      const measured = measure(relPath, text);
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
    staleExemptFiles,
    oversizedFiles: oversizedFiles.sort((a, b) => b.lines - a.lines),
    oversizedFunctions: oversizedFunctions.sort((a, b) => b.lines - a.lines),
    oversizedHooks: oversizedHooks.sort((a, b) => b.lines - a.lines),
    oversizedMobileRouteShells: oversizedMobileRouteShells.sort((a, b) => b.lines - a.lines),
    rawPrimitives: { total: sum(rawByLabel), byLabel: rawByLabel },
    boilerplate: { total: sum(boilerplateByLabel), byLabel: boilerplateByLabel },
  };
}

function printSummary(report: HealthReport): void {
  const { oversizedFiles, oversizedFunctions, oversizedHooks, staleExemptFiles } = report;
  console.log("Inkade code health");
  console.log("──────────────────");
  console.log(
    `source: ${report.sourceFiles} files / ${report.sourceLines} lines (tests & locales excluded)`,
  );
  if (staleExemptFiles.length > 0) {
    console.log(`stale SIZE_EXEMPT_FILES: ${staleExemptFiles.join(", ")}`);
  }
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
  if (report.staleExemptFiles.length > 0) {
    failures.push(`staleExemptFiles=${report.staleExemptFiles.length} (${report.staleExemptFiles.join(", ")})`);
  }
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

function isStrictFrontendFile(relPath: string): boolean {
  return STRICT_FRONTEND_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

export function auditStrictFrontendHealth(report: HealthReport): StrictFrontendAuditResult {
  const oversizedFiles = report.oversizedFiles.filter((f) => isStrictFrontendFile(f.file));
  const oversizedFunctions = report.oversizedFunctions.filter((f) => isStrictFrontendFile(f.file));
  const oversizedHooks = report.oversizedHooks.filter((f) => isStrictFrontendFile(f.file));
  const oversizedMobileRouteShells = report.oversizedMobileRouteShells;

  const diagnostics: string[] = [];
  for (const f of oversizedFiles) {
    diagnostics.push(
      `[oversized-file >${MAX_FILE_LINES}L] ${f.file} (${f.lines}L) — split into cohesive modules <= ${MAX_FILE_LINES}L.`,
    );
  }
  for (const f of oversizedFunctions) {
    diagnostics.push(
      `[oversized-function >${MAX_FUNCTION_LINES}L] ${f.file} :: ${f.name ?? "<anonymous>"} (${f.lines}L) — extract helpers <= ${MAX_FUNCTION_LINES}L.`,
    );
  }
  for (const f of oversizedHooks) {
    diagnostics.push(
      `[oversized-hooks >${MAX_HOOKS_PER_FILE}] ${f.file} (${f.lines} useState/useEffect calls) — extract custom hooks or reducers <= ${MAX_HOOKS_PER_FILE}.`,
    );
  }
  for (const f of oversizedMobileRouteShells) {
    diagnostics.push(
      `[mobile-route-shell >${MAX_MOBILE_ROUTE_SHELL_LINES}L] ${f.file} (${f.lines}L) — keep apps/mobile/app route shells <= ${MAX_MOBILE_ROUTE_SHELL_LINES}L by delegating logic to apps/mobile/src/features/.`,
    );
  }

  return {
    passed: diagnostics.length === 0,
    oversizedFiles,
    oversizedFunctions,
    oversizedHooks,
    oversizedMobileRouteShells,
    diagnostics,
  };
}

function main(): void {
  const args = new Set(process.argv.slice(2));
  const report = buildHealthReport();
  const strictFrontendMode = args.has("--strict-frontend");

  if (args.has("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else if (!strictFrontendMode || args.has("--strict")) {
    printSummary(report);
  }

  if (strictFrontendMode) {
    const strictFrontend = auditStrictFrontendHealth(report);
    if (!strictFrontend.passed) {
      console.error(
        `code health --strict-frontend FAILED with ${strictFrontend.diagnostics.length} violation(s):`,
      );
      for (const diag of strictFrontend.diagnostics) {
        console.error(`  - ${diag}`);
      }
      process.exit(1);
    }
    if (!args.has("--json") && !args.has("--strict")) {
      console.log(
        `[check:health:strict] PASS: 0 oversized files/functions/hooks across ${STRICT_FRONTEND_PREFIXES.join(", ")} and all ${MOBILE_ROUTE_SHELL_PREFIX}* route shells <= ${MAX_MOBILE_ROUTE_SHELL_LINES}L.`,
      );
    }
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
