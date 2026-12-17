#!/usr/bin/env bun
/**
 * Whole-repo code-health metrics with a real, non-retreatable ratchet.
 *
 *   bun run scripts/check-code-health.ts                   # readable summary (never fails)
 *   bun run scripts/check-code-health.ts --json            # machine readable
 *   bun run scripts/check-code-health.ts --strict-frontend # zero tolerance for the 4 converged workspaces
 *   bun run scripts/check-code-health.ts --strict          # zero tolerance + whole-repo ratchet ceilings
 *
 * Every workspace under packages/* and apps/* is scanned. Logic files are
 * capped at 1000 lines (declarative dictionaries/SVG catalogs exempt); mobile route
 * shells at 220 lines. All remaining metrics are only-decreasing ceilings in
 * HEALTH_RATCHET_CEILINGS, so any new silent catch, hardcoded CJK prompt, type-assertion
 * escape, or complexity regression fails `bun run check:health:strict` immediately.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import * as ts from "typescript";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
export const WORKSPACE_ROOTS = ["packages", "apps"] as const;
const SCAN_DIRS = [...WORKSPACE_ROOTS, "scripts"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"] as const;
const ENTITY_CHANGED_EVENT = ["entity", "changed"].join(".");

/**
 * No production file is exempt any more. Previously `dispatcher.ts` and
 * `services/index.ts` were described as "declaration-only tables"; they are
 * real application code and are fully inside the scan.
 */
export const SIZE_EXEMPT_FILES: ReadonlySet<string> = new Set<string>();

/** Hundreds of lines are tolerable, but thousand-line logic files are not. */
export const hardMaxLogicFileLines = 1000;
/** Pure declarative data tables (translation dictionaries, icon/SVG catalogs) are data, not business logic. */
export const DECLARATIVE_DATA_FILE_RE =
  /(?:^|\/)locales\/|(?:^|\/)(?:SiteBrandIcons|BrandIcons)\.tsx$/;
/**
 * Cyclomatic-complexity ratchet (OPT-02). Functions above this score are counted into an
 * only-decreasing ceiling so a 70-96 score god-function can never reappear unnoticed. The
 * historical worst offenders (`sync-hydrate.ts` 96, `document.repo.ts` 84,
 * `outline-diff-ops.ts` 66) are the Wave R3 paydown target; the ceiling only ever shrinks.
 */
export const MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35;
export const MAX_MOBILE_ROUTE_SHELL_LINES = 220;
export const MOBILE_ROUTE_SHELL_PREFIX = "apps/mobile/app/";

const CJK_RE = /[\u3400-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/;
/** Only real ideographs/kana count as user-facing copy; CJK punctuation alone is benign. */
const CJK_COPY_RE = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/;
/** Benign technical tokens that legitimately carry CJK glyphs. */
export const CJK_BENIGN_TOKEN_ALLOWLIST: ReadonlySet<string> = new Set([
  "zh-CN",
  "zh_CN",
  "中文字体",
  "微软雅黑",
  "宋体",
  "仿宋",
  "黑体",
  "PingFang SC",
  "Microsoft YaHei",
]);
/** Curated dictionaries/catalogs are data, not ad-hoc user-facing prompts. */
const CJK_DICTIONARY_PATH_RE =
  /(?:^|\/)(?:locales|i18n|dictionar(?:y|ies)|catalogs?)(?:\/|$)|(?:^|\/)(?:registry|descriptors|presets|messages|labels|template-catalog)\.ts$/;
const LOGGING_CALL_RE = /\b(?:console\s*\.\s*(?:log|warn|error|info|debug)|logger\s*\.\s*\w+)\s*\(/;
const INTENTIONAL_FALLBACK_RE = /intentional-fallback:/;

/**
 * Measured after the Wave R3-A convergence (mobile canvas host split + template i18n migration).
 * Every value is the live whole-repo measurement and may only ever decrease.
 */
export interface HealthRatchetCeilings {
  readonly giantLogicFiles: number;
  readonly silentCatches: number;
  readonly hardcodedCjkStrings: number;
  readonly typeAssertionEscapes: number;
  readonly highComplexityFunctions: number;
  readonly maxCyclomaticComplexity: number;
}

export const HEALTH_RATCHET_CEILINGS: HealthRatchetCeilings = {
  giantLogicFiles: 0,
  // Tightened with zero slack from the live measurement (200 -> 165).
  silentCatches: 165,
  // 97 = 68 pre-existing `.ts` literals + 29 `.tsx` UI literals that the old `.ts`-only CJK
  // audit could not even see (DEF-11). Coverage expansion, not a regression: the ceiling is frozen
  // at the newly measured value and may only ever decrease.
  hardcodedCjkStrings: 97,
  // Tightened with zero slack from the live measurement (297 -> 246).
  typeAssertionEscapes: 246,
  // OPT-02: functions scoring > 35 and the repo-wide worst score, tightened after decomposing
  // outline-diff-ops (66), deep-link (63), inline-tokenizer (59), and the remaining hot spots.
  highComplexityFunctions: 23,
  maxCyclomaticComplexity: 49,
} as const;

export interface Finding {
  readonly file: string;
  readonly name?: string;
  readonly lines: number;
}

export interface HealthReport {
  readonly sourceFiles: number;
  readonly sourceLines: number;
  readonly workspaces: readonly string[];
  readonly staleExemptFiles: readonly string[];
  readonly giantLogicFiles: readonly Finding[];
  readonly oversizedMobileRouteShells: readonly Finding[];
  readonly silentCatches: readonly Finding[];
  readonly hardcodedCjkStrings: readonly Finding[];
  readonly typeAssertionEscapes: readonly Finding[];
  /** Highest function cyclomatic score in the repo. */
  readonly maxCyclomaticComplexity: number;
  /** Functions above `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY`; `lines` carries the score. */
  readonly highComplexityFunctions: readonly Finding[];
  readonly rawPrimitives: { readonly total: number; readonly byLabel: Record<string, number> };
  readonly boilerplate: { readonly total: number; readonly byLabel: Record<string, number> };
}

export interface StrictFrontendAuditResult {
  readonly passed: boolean;
  readonly giantLogicFiles: readonly Finding[];
  readonly oversizedMobileRouteShells: readonly Finding[];
  readonly diagnostics: readonly string[];
}

export interface HealthRatchetAuditResult {
  readonly passed: boolean;
  readonly zeroToleranceDiagnostics: readonly string[];
  readonly ratchetDiagnostics: readonly string[];
  readonly diagnostics: readonly string[];
  readonly ceilings: HealthRatchetCeilings;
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

function isSilentCatch(node: ts.CatchClause, sourceFile: ts.SourceFile): boolean {
  if (INTENTIONAL_FALLBACK_RE.test(node.getText(sourceFile))) return false;
  const statements = node.block.statements;
  if (statements.length === 0) return true;
  const onlyReturnOrEmpty = statements.every(
    (statement) =>
      ts.isReturnStatement(statement) || statement.kind === ts.SyntaxKind.EmptyStatement,
  );
  if (!onlyReturnOrEmpty) return false;
  return !statements.some(
    (statement) =>
      ts.isReturnStatement(statement) && LOGGING_CALL_RE.test(statement.getText(sourceFile)),
  );
}

/**
 * CJK copy audit covers `.ts` **and** `.tsx` (DEF-11): the old `.ts`-only test ignored every
 * React component/prompt, which is exactly where hardcoded UI copy lives.
 */
export function isCjkAuditTarget(relPath: string): boolean {
  return (
    WORKSPACE_ROOTS.some((root) => relPath.startsWith(`${root}/`)) &&
    (relPath.endsWith(".ts") || relPath.endsWith(".tsx")) &&
    !relPath.endsWith(".d.ts") &&
    !CJK_DICTIONARY_PATH_RE.test(relPath)
  );
}

/** String literals in type positions, import/export specifiers and JSON-ish keys are not UI copy. */
function isNonCopyStringPosition(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent) return true;
  if (ts.isTypeNode(parent)) return true;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  if (ts.isExternalModuleReference(parent)) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  return false;
}

/** Cyclomatic complexity: 1 + every branch/decision point inside the function body. */
const CYCLOMATIC_DECISION_KINDS: ReadonlySet<ts.SyntaxKind> = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

function isFunctionBoundary(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

/** Score one function; nested functions are attributed to their own scope. */
export function cyclomaticComplexity(node: ts.Node): number {
  const root =
    ts.isVariableDeclaration(node) && node.initializer && isFunctionBoundary(node.initializer)
      ? node.initializer
      : node;
  let score = 1;
  const walk = (current: ts.Node) => {
    if (current !== root && isFunctionBoundary(current)) return;
    if (CYCLOMATIC_DECISION_KINDS.has(current.kind)) score += 1;
    ts.forEachChild(current, walk);
  };
  ts.forEachChild(root, walk);
  return score;
}

interface MeasureAccumulator {
  readonly relPath: string;
  readonly sourceFile: ts.SourceFile;
  readonly auditCjk: boolean;
  readonly highComplexity: Finding[];
  readonly silentCatches: Finding[];
  readonly cjkStrings: Finding[];
  readonly assertionEscapes: Finding[];
  readonly rawByLabel: Record<string, number>;
  readonly boilerplateByLabel: Record<string, number>;
  readonly lineOf: (node: ts.Node) => number;
  maxComplexity: number;
}

function isMeasuredFunctionNode(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessor(node) ||
    ts.isSetAccessor(node) ||
    (ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)))
  );
}

function collectFunctionComplexity(node: ts.Node, acc: MeasureAccumulator): void {
  if (!isMeasuredFunctionNode(node)) return;
  const score = cyclomaticComplexity(node);
  if (score > acc.maxComplexity) acc.maxComplexity = score;
  if (score > MAX_FUNCTION_CYCLOMATIC_COMPLEXITY) {
    acc.highComplexity.push({
      file: acc.relPath,
      name: functionName(node, acc.sourceFile),
      lines: score,
    });
  }
}

function collectAssertionEscapes(node: ts.Node, acc: MeasureAccumulator): void {
  if (
    ts.isAsExpression(node) &&
    node.type.kind === ts.SyntaxKind.UnknownKeyword &&
    ts.isAsExpression(node.parent)
  ) {
    acc.assertionEscapes.push({ file: acc.relPath, name: "as unknown as", lines: acc.lineOf(node) });
  } else if (ts.isNonNullExpression(node)) {
    acc.assertionEscapes.push({ file: acc.relPath, name: "non-null !", lines: acc.lineOf(node) });
  }
}

function isCjkCopyLiteral(node: ts.Node, auditCjk: boolean): boolean {
  if (!auditCjk) return false;
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return false;
  return (
    CJK_RE.test(node.text) &&
    CJK_COPY_RE.test(node.text) &&
    !CJK_BENIGN_TOKEN_ALLOWLIST.has(node.text) &&
    !isNonCopyStringPosition(node)
  );
}

function collectRawPrimitiveMetric(node: ts.Node, acc: MeasureAccumulator): void {
  if (ts.isCallExpression(node)) {
    const calleeName = getCalleeName(node.expression);
    if (calleeName === "unzipSync") {
      incrementRecord(acc.rawByLabel, "unzipSync(");
    } else if (calleeName === "decodeURIComponent") {
      incrementRecord(acc.rawByLabel, "decodeURIComponent(");
    } else if (calleeName === "postMessage" && hasWildcardOriginArg(node.arguments)) {
      incrementRecord(acc.rawByLabel, 'postMessage(…"*"');
    } else if (isUrlCreateObjectUrlCall(node.expression)) {
      incrementRecord(acc.rawByLabel, "URL.createObjectURL(");
    }
  } else if (ts.isNewExpression(node)) {
    const ctorName = getCalleeName(node.expression);
    if (ctorName === "RegExp") {
      incrementRecord(acc.rawByLabel, "new RegExp(");
    }
  }
}

function collectBoilerplateMetric(node: ts.Node, acc: MeasureAccumulator): void {
  if (
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
    node.text === ENTITY_CHANGED_EVENT
  ) {
    incrementRecord(acc.boilerplateByLabel, ENTITY_CHANGED_EVENT);
  } else if (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "inkadeQueryKeys" &&
    node.name.text === "all"
  ) {
    incrementRecord(acc.boilerplateByLabel, "inkadeQueryKeys.all");
  }
}

function measure(
  relPath: string,
  text: string,
): {
  silentCatches: Finding[];
  cjkStrings: Finding[];
  assertionEscapes: Finding[];
  highComplexity: Finding[];
  maxComplexity: number;
  rawByLabel: Record<string, number>;
  boilerplateByLabel: Record<string, number>;
} {
  const sourceKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, sourceKind);
  const highComplexity: Finding[] = [];
  const silentCatches: Finding[] = [];
  const cjkStrings: Finding[] = [];
  const assertionEscapes: Finding[] = [];
  const rawByLabel: Record<string, number> = {};
  const boilerplateByLabel: Record<string, number> = {};
  const auditCjk = isCjkAuditTarget(relPath);

  const lineOf = (node: ts.Node): number =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const acc: MeasureAccumulator = {
    relPath,
    sourceFile,
    auditCjk,
    highComplexity,
    silentCatches,
    cjkStrings,
    assertionEscapes,
    rawByLabel,
    boilerplateByLabel,
    lineOf,
    maxComplexity: 1,
  };

  const visit = (node: ts.Node) => {
    collectFunctionComplexity(node, acc);
    if (ts.isCatchClause(node) && isSilentCatch(node, sourceFile)) {
      silentCatches.push({ file: relPath, name: "silent-catch", lines: lineOf(node) });
    }
    collectAssertionEscapes(node, acc);
    if (isCjkCopyLiteral(node, auditCjk)) {
      cjkStrings.push({ file: relPath, name: "cjk-literal", lines: lineOf(node) });
    }
    collectRawPrimitiveMetric(node, acc);
    collectBoilerplateMetric(node, acc);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return {
    silentCatches,
    cjkStrings,
    assertionEscapes,
    highComplexity,
    maxComplexity: acc.maxComplexity,
    rawByLabel,
    boilerplateByLabel,
  };
}

function listWorkspaces(repoRoot: string): string[] {
  const workspaces: string[] = [];
  for (const root of WORKSPACE_ROOTS) {
    const dir = resolve(repoRoot, root);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() || (entry.isSymbolicLink() && existsSync(resolve(dir, entry.name)))) {
        workspaces.push(`${root}/${entry.name}`);
      }
    }
  }
  return workspaces.sort();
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

  const giantLogicFiles: Finding[] = [];
  const oversizedMobileRouteShells: Finding[] = [];
  const silentCatches: Finding[] = [];
  const hardcodedCjkStrings: Finding[] = [];
  const typeAssertionEscapes: Finding[] = [];
  const highComplexityFunctions: Finding[] = [];
  let maxCyclomaticComplexity = 1;
  const rawByLabel: Record<string, number> = {};
  const boilerplateByLabel: Record<string, number> = {};
  let sourceLines = 0;

  for (const file of files) {
    const relPath = normalizePosixPath(relative(repoRoot, file));
    const text = readFileSync(file, "utf8");
    sourceLines += text.split("\n").length;

    if (text.length > 0) {
      const lineCount = text.split("\n").length;
      if (
        lineCount > hardMaxLogicFileLines &&
        !exemptFiles.has(relPath) &&
        !DECLARATIVE_DATA_FILE_RE.test(relPath)
      ) {
        giantLogicFiles.push({ file: relPath, lines: lineCount });
      }
      if (
        relPath.startsWith(MOBILE_ROUTE_SHELL_PREFIX) &&
        lineCount > MAX_MOBILE_ROUTE_SHELL_LINES
      ) {
        oversizedMobileRouteShells.push({ file: relPath, lines: lineCount });
      }
      const measured = measure(relPath, text);
      silentCatches.push(...measured.silentCatches);
      hardcodedCjkStrings.push(...measured.cjkStrings);
      typeAssertionEscapes.push(...measured.assertionEscapes);
      highComplexityFunctions.push(...measured.highComplexity);
      if (measured.maxComplexity > maxCyclomaticComplexity) {
        maxCyclomaticComplexity = measured.maxComplexity;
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
    workspaces: listWorkspaces(repoRoot),
    staleExemptFiles,
    giantLogicFiles: giantLogicFiles.sort((a, b) => b.lines - a.lines),
    oversizedMobileRouteShells: oversizedMobileRouteShells.sort((a, b) => b.lines - a.lines),
    silentCatches: silentCatches.sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines),
    hardcodedCjkStrings: hardcodedCjkStrings.sort(
      (a, b) => a.file.localeCompare(b.file) || a.lines - b.lines,
    ),
    typeAssertionEscapes: typeAssertionEscapes.sort(
      (a, b) => a.file.localeCompare(b.file) || a.lines - b.lines,
    ),
    maxCyclomaticComplexity,
    highComplexityFunctions: highComplexityFunctions.sort((a, b) => b.lines - a.lines),
    rawPrimitives: { total: sum(rawByLabel), byLabel: rawByLabel },
    boilerplate: { total: sum(boilerplateByLabel), byLabel: boilerplateByLabel },
  };
}

function printSummary(report: HealthReport): void {
  const { staleExemptFiles } = report;
  console.log("Inkade code health");
  console.log("──────────────────");
  console.log(
    `source: ${report.sourceFiles} files / ${report.sourceLines} lines (${report.workspaces.length} workspaces; tests & locales excluded)`,
  );
  if (staleExemptFiles.length > 0) {
    console.log(`stale SIZE_EXEMPT_FILES: ${staleExemptFiles.join(", ")}`);
  }
  console.log("");
  const ratchetLine = (label: string, value: number, ceiling: number) =>
    `${label}: ${value} (ratchet ceiling ${ceiling}${value > ceiling ? " — REGRESSION" : ""})`;
  console.log(ratchetLine(
    `logic files > ${hardMaxLogicFileLines}L (declarative data exempt)`,
    report.giantLogicFiles.length,
    HEALTH_RATCHET_CEILINGS.giantLogicFiles,
  ));
  for (const finding of report.giantLogicFiles) console.log(`  ${finding.lines}L  ${finding.file}`);
  console.log(ratchetLine(
    `mobile route shells > ${MAX_MOBILE_ROUTE_SHELL_LINES}L`,
    report.oversizedMobileRouteShells.length,
    0,
  ));
  console.log("");
  console.log(ratchetLine("silent catch { return … }", report.silentCatches.length, HEALTH_RATCHET_CEILINGS.silentCatches));
  console.log(ratchetLine("hardcoded CJK prompts (.ts/.tsx)", report.hardcodedCjkStrings.length, HEALTH_RATCHET_CEILINGS.hardcodedCjkStrings));
  console.log(ratchetLine("type assertion escapes (as unknown as / !)", report.typeAssertionEscapes.length, HEALTH_RATCHET_CEILINGS.typeAssertionEscapes));
  console.log(
    ratchetLine(
      `functions with cyclomatic complexity > ${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY}`,
      report.highComplexityFunctions.length,
      HEALTH_RATCHET_CEILINGS.highComplexityFunctions,
    ) + ` [max ${report.maxCyclomaticComplexity} / ceiling ${HEALTH_RATCHET_CEILINGS.maxCyclomaticComplexity}]`,
  );
  for (const finding of report.highComplexityFunctions.slice(0, 10)) {
    console.log(`  complexity ${finding.lines}  ${finding.file} :: ${finding.name}`);
  }
  console.log("");
  console.log(`raw dangerous primitives (zero-tolerance workspaces): ${report.rawPrimitives.total}`);
  for (const [label, hits] of Object.entries(report.rawPrimitives.byLabel).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${hits}   ${label}`);
  }
  console.log("");
  console.log(`boilerplate: ${report.boilerplate.total}`);
  for (const [label, hits] of Object.entries(report.boilerplate.byLabel).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${hits}   ${label}`);
  }
}

export function auditStrictFrontendHealth(report: HealthReport): StrictFrontendAuditResult {
  const diagnostics: string[] = [];
  for (const f of report.giantLogicFiles) {
    diagnostics.push(
      `[giant-logic-file >${hardMaxLogicFileLines}L] ${f.file} (${f.lines}L) — split into cohesive modules <= ${hardMaxLogicFileLines}L.`,
    );
  }
  for (const f of report.oversizedMobileRouteShells) {
    diagnostics.push(
      `[mobile-route-shell >${MAX_MOBILE_ROUTE_SHELL_LINES}L] ${f.file} (${f.lines}L) — keep apps/mobile/app route shells <= ${MAX_MOBILE_ROUTE_SHELL_LINES}L by delegating logic to apps/mobile/src/features/.`,
    );
  }

  return {
    passed: diagnostics.length === 0,
    giantLogicFiles: report.giantLogicFiles,
    oversizedMobileRouteShells: report.oversizedMobileRouteShells,
    diagnostics,
  };
}

export const CEILING_METRICS = [
  "giantLogicFiles",
  "silentCatches",
  "hardcodedCjkStrings",
  "typeAssertionEscapes",
  "highComplexityFunctions",
] as const;

const ALL_CEILING_KEYS = [...CEILING_METRICS, "maxCyclomaticComplexity"] as const;

function unwrapTsExpr(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (ts.isAsExpression(curr) || ts.isSatisfiesExpression(curr) || ts.isParenthesizedExpression(curr)) {
    curr = curr.expression;
  }
  return curr;
}

export function parseHealthRatchetCeilingsFromSource(sourceText: string): HealthRatchetCeilings {
  const sf = ts.createSourceFile("check-code-health.ts", sourceText, ts.ScriptTarget.Latest, true);
  let objectLit: ts.ObjectLiteralExpression | undefined;
  const findDecl = (node: ts.Node): void => {
    if (objectLit) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "HEALTH_RATCHET_CEILINGS" && node.initializer) {
      const expr = unwrapTsExpr(node.initializer);
      if (ts.isObjectLiteralExpression(expr)) objectLit = expr;
      return;
    }
    ts.forEachChild(node, findDecl);
  };
  findDecl(sf);
  if (!objectLit) throw new Error("HEALTH_RATCHET_CEILINGS object literal not found in source");

  const parsed: Record<string, number> = {};
  for (const prop of objectLit.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
    const init = unwrapTsExpr(prop.initializer);
    if (key && ts.isNumericLiteral(init)) parsed[key] = Number(init.text);
  }
  const getMetric = (key: keyof HealthRatchetCeilings): number => {
    const val = parsed[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new Error(`Missing or non-numeric HEALTH_RATCHET_CEILINGS.${key} in source`);
    }
    return val;
  };
  return {
    giantLogicFiles: getMetric("giantLogicFiles"), silentCatches: getMetric("silentCatches"),
    hardcodedCjkStrings: getMetric("hardcodedCjkStrings"), typeAssertionEscapes: getMetric("typeAssertionEscapes"),
    highComplexityFunctions: getMetric("highComplexityFunctions"), maxCyclomaticComplexity: getMetric("maxCyclomaticComplexity"),
  };
}

export function auditCeilingRegression(base: HealthRatchetCeilings, current: HealthRatchetCeilings): readonly string[] {
  return ALL_CEILING_KEYS.flatMap((key) =>
    current[key] > base[key]
      ? [`HEALTH_RATCHET_CEILINGS.${key} increased from ${base[key]} to ${current[key]} (+${current[key] - base[key]})`]
      : [],
  );
}

function parseBaseRefArg(argv: readonly string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base-ref") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) throw new Error("--base-ref requires a git ref argument");
      return next;
    }
    if (arg?.startsWith("--base-ref=")) {
      const value = arg.slice("--base-ref=".length).trim();
      if (!value) throw new Error("--base-ref= requires a non-empty git ref");
      return value;
    }
  }
  return "main";
}

function assertNoCeilingIncrease(baseRef: string, quietJson: boolean): void {
  const gitRes = spawnSync("git", ["show", `${baseRef}:scripts/check-code-health.ts`], { cwd: REPO_ROOT, encoding: "utf8" });
  if (gitRes.status !== 0 || !gitRes.stdout) {
    console.error(`[check:health] FAIL: unable to read scripts/check-code-health.ts from "${baseRef}": ${gitRes.stderr.trim()}`);
    process.exit(1);
  }
  const regressions = auditCeilingRegression(parseHealthRatchetCeilingsFromSource(gitRes.stdout), HEALTH_RATCHET_CEILINGS);
  if (regressions.length > 0) {
    reportFailures(`code health ceiling increase against ${baseRef}`, regressions);
    process.exit(1);
  }
  if (!quietJson) console.log(`[check:health] ceiling increase check passed against ${baseRef}.`);
}

export function auditHealthRatchet(
  report: HealthReport,
  ceilings: HealthRatchetCeilings = HEALTH_RATCHET_CEILINGS,
): HealthRatchetAuditResult {
  const zeroToleranceDiagnostics = [...auditStrictFrontendHealth(report).diagnostics];
  if (report.staleExemptFiles.length > 0) {
    zeroToleranceDiagnostics.push(`staleExemptFiles=${report.staleExemptFiles.length} (${report.staleExemptFiles.join(", ")})`);
  }
  const ratchetDiagnostics: string[] = [];
  for (const metric of CEILING_METRICS) {
    const ceiling = ceilings[metric];
    if (!Number.isInteger(ceiling) || ceiling < 0) {
      ratchetDiagnostics.push(`invalid ratchet ceiling ${metric}=${String(ceiling)}`);
      continue;
    }
    const count = report[metric].length;
    if (count > ceiling) ratchetDiagnostics.push(`${metric}=${count} exceeds ratchet ceiling ${ceiling} (+${count - ceiling})`);
  }
  if (report.maxCyclomaticComplexity > ceilings.maxCyclomaticComplexity) {
    ratchetDiagnostics.push(`maxCyclomaticComplexity=${report.maxCyclomaticComplexity} exceeds ceiling ${ceilings.maxCyclomaticComplexity}`);
  }
  const diagnostics = [...zeroToleranceDiagnostics, ...ratchetDiagnostics];
  return { passed: diagnostics.length === 0, zeroToleranceDiagnostics, ratchetDiagnostics, diagnostics, ceilings };
}

function reportFailures(title: string, diagnostics: readonly string[]): void {
  console.error(`${title} FAILED with ${diagnostics.length} violation(s):`);
  for (const diag of diagnostics) console.error(`  - ${diag}`);
}

function main(): void {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const report = buildHealthReport();
  const strictFrontendMode = args.has("--strict-frontend");
  const strictMode = args.has("--strict");
  if (args.has("--json")) console.log(JSON.stringify(report, null, 2));
  else if (!strictFrontendMode || strictMode) printSummary(report);

  if (args.has("--assert-no-ceiling-increase")) {
    assertNoCeilingIncrease(parseBaseRefArg(argv), args.has("--json"));
  }
  if (strictFrontendMode || strictMode) {
    const strictFrontend = auditStrictFrontendHealth(report);
    if (!strictFrontend.passed) {
      reportFailures("code health --strict-frontend", strictFrontend.diagnostics);
      process.exit(1);
    }
    if (!strictMode && !args.has("--json")) {
      console.log(`[check:health:strict] PASS: 0 logic files > ${hardMaxLogicFileLines}L and all ${MOBILE_ROUTE_SHELL_PREFIX}* route shells <= ${MAX_MOBILE_ROUTE_SHELL_LINES}L.`);
    }
  }
  if (strictMode) {
    const ratchet = auditHealthRatchet(report);
    if (!ratchet.passed) {
      reportFailures("code health --strict ratchet", ratchet.diagnostics);
      process.exit(1);
    }
    if (!args.has("--json")) {
      console.log(`[check:health:strict] PASS: ${report.workspaces.length} workspaces inside only-decreasing ceilings (${CEILING_METRICS.map((m) => `${m}=${report[m].length}/${ratchet.ceilings[m]}`).join(", ")}).`);
    }
  }
}

if (import.meta.main) main();
