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
 * soft-capped at 1000 lines (declarative dictionaries/SVG catalogs exempt) with a
 * hard ceiling of 1500 lines; mobile route shells at 220 lines; functions are
 * soft-capped at CC 35 with a hard ceiling of 60. All remaining metrics are
 * only-decreasing ceilings in HEALTH_RATCHET_CEILINGS, plus MAX_AS_NEVER_ESCAPES = 3,
 * so any new silent catch, free-text intentional-fallback comment, hardcoded CJK prompt,
 * type-assertion escape, `as never` escape, or complexity regression fails
 * `bun run check:health:strict` immediately.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import * as ts from "typescript";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";
import {
  collectExpectedErrorAuditContext,
  EXPECTED_ERROR_REASON_CODES,
  isInertExpectedErrorAliasDeclaration,
  isInvalidExpectedErrorCallExpr,
  isTrackedExpectedErrorRef,
  isValidExpectedErrorCall,
  type ExpectedErrorAuditContext,
} from "./lib/expected-error-audit.ts";
export { EXPECTED_ERROR_REASON_CODES };

const REPO_ROOT = resolve(import.meta.dir, "..");
export const WORKSPACE_ROOTS = ["packages", "apps"] as const;
const SCAN_DIRS = [...WORKSPACE_ROOTS, "scripts"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"] as const;

/**
 * No production file is exempt any more. Previously `dispatcher.ts` and
 * `services/index.ts` were described as "declaration-only tables"; they are
 * real application code and are fully inside the scan.
 */
export const SIZE_EXEMPT_FILES: ReadonlySet<string> = new Set<string>();

/** Hundreds of lines are tolerable, but thousand-line logic files are not. */
export const hardMaxLogicFileLines = 1000;
/** Absolute hard ceiling for any non-declarative logic file (zero legacy entries above 1500L). */
export const HARD_CAP_LOGIC_FILE_LINES = 1500;
/** Pure declarative data tables (translation dictionaries, icon/SVG catalogs) are data, not business logic. */
export const DECLARATIVE_DATA_FILE_RE =
  /(?:^|\/)locales\/|(?:^|\/)(?:SiteBrandIcons|BrandIcons)\.tsx$/;
/**
 * Cyclomatic-complexity ratchet (OPT-02). Functions above this score are counted into an
 * only-decreasing ceiling so a 70-96 score god-function can never reappear unnoticed.
 */
export const MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35;
/** Absolute hard ceiling for cyclomatic complexity across every function (zero legacy entries > 60). */
export const HARD_CAP_CC = 60;
/** Frozen zero-slack cap on `as never` escapes (third-party adapter sites). */
export const MAX_AS_NEVER_ESCAPES = 3;
export const MAX_MOBILE_ROUTE_SHELL_LINES = 220;
export const MOBILE_ROUTE_SHELL_PREFIX = "apps/mobile/app/";

/**
 * Frozen legacy functions between MAX_FUNCTION_CYCLOMATIC_COMPLEXITY (35) and HARD_CAP_CC (60),
 * measured on main@8fb7a264. May only shrink; never add entries or let any function exceed HARD_CAP_CC.
 */
export const LEGACY_HIGH_COMPLEXITY_FREEZE_LIST: ReadonlySet<string> = new Set<string>([
  "apps/server/src/realtime/scope-filter.ts::isEventVisibleToScope",
  "packages/ui/src/icons/SiteBrandIcons.tsx::renderBrandPaths",
  "apps/mobile/src/test-utils/rn-mock-project-routes.ts::handleMockSpaceAndProjectRoutes",
  "apps/server/src/services/ingest/feed-parser.ts::extractFeedEntries",
  "packages/core/src/markdown/inline-tokenizer.ts::tokenizeInlineMarkdown",
  "apps/server/src/mcp/resolvers.ts::executeUpsertDocument",
  "packages/db/src/repositories/sqlite/scope-pushdown.ts::buildEntityScopeConditions",
  "packages/core/src/projections/library-projection.ts::projectLibraryDocuments",
  "packages/sync-engine/src/core/memory-query-evaluator.ts::readScalarValue",
  "apps/mobile/src/shell/deep-link-mapper.ts::mapParsedRouteToShellAction",
  "apps/server/src/lib/trust.ts::inferProvenanceTrustTier",
  "packages/db/src/repositories/sqlite/sync-hydrate-core.ts::loadAllowedTargetRoots",
  "packages/core/src/markdown/parse-once.ts::walkNodeForDocumentSignals",
  "apps/server/src/lib/context-pack-assembler.ts::assembleContextPack",
  "apps/web/src/features/sync/WebSyncProvider.tsx::syncConnectivitySignals",
  "packages/editor-host/vite.config.ts::resolveMobileEditorChunk",
  "packages/editor/src/article/article-editor/article-commands.ts::executeArticleEditorCommand",
  "apps/clipper/src/core/clip-sync.ts::syncClipPage",
  "apps/server/src/services/import/parsers/readwise.ts::parseReadwiseCsv",
  "apps/web/src/features/inbox/inbox-engine-collectors.ts::collectTerminalAndAttentionBindings",
  "scripts/run-tests-parallel.ts::mergeLcovFiles",
]);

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
const CONSOLE_LOG_METHODS: ReadonlySet<string> = new Set(["log", "warn", "error", "info", "debug"]);
const INTENTIONAL_FALLBACK_RE = /intentional-fallback:/g;

/**
 * Measured after the Wave R3-A convergence (mobile canvas host split + template i18n migration).
 * Original 6 keys remain frozen untouched; `intentionalFallbackCatches` is added monotonically
 * to block any new free-text fallback marker comment without touching old baselines.
 */
export interface HealthRatchetCeilings {
  readonly giantLogicFiles: number;
  readonly silentCatches: number;
  readonly hardcodedCjkStrings: number;
  readonly typeAssertionEscapes: number;
  readonly highComplexityFunctions: number;
  readonly maxCyclomaticComplexity: number;
  readonly intentionalFallbackCatches: number;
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
  // outline-diff-ops (66), deep-link (63), inline-tokenizer (59), isSafeRegexPattern (29),
  // and removing library-keyboard.ts::processLibraryKeyDown in the TanStack Hotkeys migration.
  highComplexityFunctions: 21,
  maxCyclomaticComplexity: 49,
  // main@8fb7a264 had 326 raw matches (325 AST comments + 1 regex literal in this file);
  // Stage 1.1 removed 1 comment in check-artifacts.ts, leaving 324 live AST comment matches.
  // Pinned with zero slack: any single new free-text fallback marker comment fails closed.
  intentionalFallbackCatches: 324,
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
  readonly hardCapLogicFiles: readonly Finding[];
  readonly oversizedMobileRouteShells: readonly Finding[];
  readonly silentCatches: readonly Finding[];
  readonly intentionalFallbackCatches: readonly Finding[];
  readonly hardcodedCjkStrings: readonly Finding[];
  readonly typeAssertionEscapes: readonly Finding[];
  readonly asNeverEscapes: readonly Finding[];
  /** Highest function cyclomatic score in the repo. */
  readonly maxCyclomaticComplexity: number;
  /** Functions above `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY`; `lines` carries the score. */
  readonly highComplexityFunctions: readonly Finding[];
  /** Functions above `HARD_CAP_CC`; `lines` carries the score. */
  readonly hardCapComplexityFunctions: readonly Finding[];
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
  if (ts.isConstructorDeclaration(node)) return "constructor";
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

function unwrapTsExprNode(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (ts.isParenthesizedExpression(curr) || ts.isAsExpression(curr) || ts.isSatisfiesExpression(curr) || ts.isNonNullExpression(curr)) {
    curr = curr.expression;
  }
  return curr;
}

function getStaticPropertyAccess(expr: ts.Expression): { readonly target: ts.Expression; readonly name: string } | null {
  const u = unwrapTsExprNode(expr);
  if (ts.isPropertyAccessExpression(u)) return { target: unwrapTsExprNode(u.expression), name: u.name.text };
  if (ts.isElementAccessExpression(u) && (ts.isStringLiteral(u.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(u.argumentExpression))) {
    return { target: unwrapTsExprNode(u.expression), name: u.argumentExpression.text };
  }
  return null;
}

function isLoggingCallExpression(call: ts.CallExpression): boolean {
  const member = getStaticPropertyAccess(call.expression);
  if (!member) return false;
  if (ts.isIdentifier(member.target) && member.target.text === "console" && CONSOLE_LOG_METHODS.has(member.name)) return true;
  if (ts.isIdentifier(member.target) && member.target.text === "logger") return true;
  const targetMember = getStaticPropertyAccess(member.target);
  return targetMember !== null && targetMember.name === "logger";
}

function blockHasNonNestedMatch(block: ts.Block, pred: (call: ts.CallExpression) => boolean): boolean {
  let found = false;
  const visit = (curr: ts.Node): void => {
    if (found || isFunctionBoundary(curr)) return;
    if (ts.isCallExpression(curr) && pred(curr)) { found = true; return; }
    ts.forEachChild(curr, visit);
  };
  for (const stmt of block.statements) { visit(stmt); if (found) return true; }
  return false;
}

function hasExpectedErrorHelperCall(block: ts.Block, auditContext: ExpectedErrorAuditContext): boolean {
  if (auditContext.trustedNames.size === 0) return false;
  return blockHasNonNestedMatch(block, (call) => isValidExpectedErrorCall(call, auditContext));
}

function collectCalledLocalIdentifiers(block: ts.Block): Set<string> {
  const called = new Set<string>();
  blockHasNonNestedMatch(block, (call) => {
    const callee = unwrapTsExprNode(call.expression);
    if (ts.isIdentifier(callee)) called.add(callee.text);
    return false;
  });
  return called;
}

function isInertExpectedErrorAssignment(
  expr: ts.Expression,
  auditContext: ExpectedErrorAuditContext,
): boolean {
  return (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(expr.left) &&
    isTrackedExpectedErrorRef(expr.right, auditContext)
  );
}

function isInertCatchStatement(stmt: ts.Statement, calledLocals: ReadonlySet<string>, auditContext: ExpectedErrorAuditContext): boolean {
  if (ts.isReturnStatement(stmt) || stmt.kind === ts.SyntaxKind.EmptyStatement) return true;
  if (ts.isExpressionStatement(stmt)) {
    const expr = unwrapTsExprNode(stmt.expression);
    return (
      ts.isVoidExpression(expr) ||
      isInvalidExpectedErrorCallExpr(expr, auditContext) ||
      isInertExpectedErrorAssignment(expr, auditContext) ||
      ts.isArrowFunction(expr) ||
      ts.isFunctionExpression(expr)
    );
  }
  if (ts.isFunctionDeclaration(stmt)) return !stmt.name || !calledLocals.has(stmt.name.text);
  if (ts.isVariableStatement(stmt)) {
    return stmt.declarationList.declarations.every((decl) => {
      if (!decl.initializer) return false;
      const init = unwrapTsExprNode(decl.initializer);
      if (
        ts.isVoidExpression(init) ||
        isInvalidExpectedErrorCallExpr(init, auditContext) ||
        isInertExpectedErrorAliasDeclaration(decl, auditContext)
      ) {
        return true;
      }
      return (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && (!ts.isIdentifier(decl.name) || !calledLocals.has(decl.name.text));
    });
  }
  return false;
}

function forEachCommentInNode(
  text: string,
  node: ts.Node,
  sourceFile: ts.SourceFile,
  callback: (range: ts.CommentRange, commentText: string) => boolean | void,
  explicitBounds?: { readonly minPos: number; readonly maxEnd: number },
): void {
  let bounds = explicitBounds;
  if (!bounds) {
    if (ts.isCatchClause(node)) {
      bounds = { minPos: node.block.getStart(sourceFile), maxEnd: node.block.getEnd() };
    } else if (ts.isBlock(node)) {
      bounds = { minPos: node.getStart(sourceFile), maxEnd: node.getEnd() };
    }
  }
  const seen = new Set<string>();
  let stopped = false;
  const inspectRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
    if (!ranges || stopped) return;
    for (const range of ranges) {
      if (bounds && !(range.pos > bounds.minPos && range.end < bounds.maxEnd)) continue;
      const key = `${range.pos}:${range.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (callback(range, text.slice(range.pos, range.end)) === true) { stopped = true; return; }
    }
  };
  const visit = (curr: ts.Node): void => {
    if (stopped) return;
    inspectRanges(ts.getLeadingCommentRanges(text, curr.pos));
    inspectRanges(ts.getTrailingCommentRanges(text, curr.end));
    for (const child of curr.getChildren(sourceFile)) { visit(child); if (stopped) return; }
  };
  visit(node);
}

function collectIntentionalFallbackComments(relPath: string, text: string, sourceFile: ts.SourceFile): Finding[] {
  if (!text.includes("intentional-fallback:")) return [];
  const findings: Finding[] = [];
  forEachCommentInNode(text, sourceFile, sourceFile, (range, commentText) => {
    INTENTIONAL_FALLBACK_RE.lastIndex = 0;
    let match = INTENTIONAL_FALLBACK_RE.exec(commentText);
    while (match !== null) {
      findings.push({ file: relPath, name: "intentional-fallback", lines: sourceFile.getLineAndCharacterOfPosition(range.pos + match.index).line + 1 });
      match = INTENTIONAL_FALLBACK_RE.exec(commentText);
    }
  });
  return findings;
}

function hasIntentionalFallbackComment(node: ts.CatchClause, text: string, sourceFile: ts.SourceFile): boolean {
  if (!text.includes("intentional-fallback:")) return false;
  let found = false;
  const bounds = { minPos: node.block.getStart(sourceFile), maxEnd: node.block.getEnd() };
  forEachCommentInNode(text, node.block, sourceFile, (_r, t) => {
    if (t.includes("intentional-fallback:")) {
      found = true;
      return true;
    }
    return false;
  }, bounds);
  return found;
}

function isSilentCatch(node: ts.CatchClause, text: string, sourceFile: ts.SourceFile, auditContext: ExpectedErrorAuditContext): boolean {
  if (hasExpectedErrorHelperCall(node.block, auditContext) || hasIntentionalFallbackComment(node, text, sourceFile) || blockHasNonNestedMatch(node.block, isLoggingCallExpression)) return false;
  if (node.block.statements.length === 0) return true;
  const calledLocals = collectCalledLocalIdentifiers(node.block);
  return node.block.statements.every((stmt) => isInertCatchStatement(stmt, calledLocals, auditContext));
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
  readonly hardCapComplexity: Finding[];
  readonly silentCatches: Finding[];
  readonly cjkStrings: Finding[];
  readonly assertionEscapes: Finding[];
  readonly asNeverEscapes: Finding[];
  readonly lineOf: (node: ts.Node) => number;
  maxComplexity: number;
}

function isExportDefaultFunctionExpr(node: ts.Node): boolean {
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return false;
  let curr: ts.Node = node;
  while (curr.parent && (ts.isParenthesizedExpression(curr.parent) || ts.isAsExpression(curr.parent) || ts.isSatisfiesExpression(curr.parent))) {
    curr = curr.parent;
  }
  return curr.parent !== undefined && ts.isExportAssignment(curr.parent) && curr.parent.expression === curr;
}

function isMeasuredFunctionNode(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
    ts.isGetAccessor(node) || ts.isSetAccessor(node) ||
    (ts.isVariableDeclaration(node) && node.initializer !== undefined && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) ||
    isExportDefaultFunctionExpr(node)
  );
}

function unwrapTypeNode(typeNode: ts.TypeNode): ts.TypeNode {
  let curr = typeNode;
  while (ts.isParenthesizedTypeNode(curr)) curr = curr.type;
  return curr;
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
  if (score > HARD_CAP_CC) {
    acc.hardCapComplexity.push({
      file: acc.relPath,
      name: functionName(node, acc.sourceFile),
      lines: score,
    });
  }
}

function collectAssertionEscapes(node: ts.Node, acc: MeasureAccumulator): void {
  if (
    (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
    unwrapTypeNode(node.type).kind === ts.SyntaxKind.NeverKeyword
  ) {
    acc.asNeverEscapes.push({
      file: acc.relPath,
      name: ts.isTypeAssertionExpression(node) ? "<never>" : "as never",
      lines: acc.lineOf(node),
    });
  } else if (
    ts.isAsExpression(node) &&
    unwrapTypeNode(node.type).kind === ts.SyntaxKind.UnknownKeyword &&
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

function measure(
  relPath: string,
  text: string,
  repoRoot: string,
): {
  silentCatches: Finding[];
  intentionalFallbackCatches: Finding[];
  cjkStrings: Finding[];
  assertionEscapes: Finding[];
  asNeverEscapes: Finding[];
  highComplexity: Finding[];
  hardCapComplexity: Finding[];
  maxComplexity: number;
} {
  const sourceKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, sourceKind);
  const highComplexity: Finding[] = [];
  const hardCapComplexity: Finding[] = [];
  const silentCatches: Finding[] = [];
  const cjkStrings: Finding[] = [];
  const assertionEscapes: Finding[] = [];
  const asNeverEscapes: Finding[] = [];
  const auditCjk = isCjkAuditTarget(relPath);
  const auditContext = collectExpectedErrorAuditContext(sourceFile, {
    filePath: relPath,
    repoRoot,
  });

  const lineOf = (node: ts.Node): number =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const acc: MeasureAccumulator = {
    relPath,
    sourceFile,
    auditCjk,
    highComplexity,
    hardCapComplexity,
    silentCatches,
    cjkStrings,
    assertionEscapes,
    asNeverEscapes,
    lineOf,
    maxComplexity: 1,
  };

  const visit = (node: ts.Node) => {
    collectFunctionComplexity(node, acc);
    if (ts.isCatchClause(node) && isSilentCatch(node, text, sourceFile, auditContext)) {
      silentCatches.push({ file: relPath, name: "silent-catch", lines: lineOf(node) });
    }
    collectAssertionEscapes(node, acc);
    if (isCjkCopyLiteral(node, auditCjk)) {
      cjkStrings.push({ file: relPath, name: "cjk-literal", lines: lineOf(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  const intentionalFallbackCatches = collectIntentionalFallbackComments(relPath, text, sourceFile);
  return {
    silentCatches,
    intentionalFallbackCatches,
    cjkStrings,
    assertionEscapes,
    asNeverEscapes,
    highComplexity,
    hardCapComplexity,
    maxComplexity: acc.maxComplexity,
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
  const hardCapLogicFiles: Finding[] = [];
  const oversizedMobileRouteShells: Finding[] = [];
  const silentCatches: Finding[] = [];
  const intentionalFallbackCatches: Finding[] = [];
  const hardcodedCjkStrings: Finding[] = [];
  const typeAssertionEscapes: Finding[] = [];
  const asNeverEscapes: Finding[] = [];
  const highComplexityFunctions: Finding[] = [];
  const hardCapComplexityFunctions: Finding[] = [];
  let maxCyclomaticComplexity = 1;
  let sourceLines = 0;

  for (const file of files) {
    const relPath = normalizePosixPath(relative(repoRoot, file));
    const text = readFileSync(file, "utf8");
    sourceLines += text.split("\n").length;

    if (text.length > 0) {
      const lineCount = text.split("\n").length;
      if (!exemptFiles.has(relPath) && !DECLARATIVE_DATA_FILE_RE.test(relPath)) {
        if (lineCount > hardMaxLogicFileLines) {
          giantLogicFiles.push({ file: relPath, lines: lineCount });
        }
        if (lineCount > HARD_CAP_LOGIC_FILE_LINES) {
          hardCapLogicFiles.push({ file: relPath, lines: lineCount });
        }
      }
      if (
        relPath.startsWith(MOBILE_ROUTE_SHELL_PREFIX) &&
        lineCount > MAX_MOBILE_ROUTE_SHELL_LINES
      ) {
        oversizedMobileRouteShells.push({ file: relPath, lines: lineCount });
      }
      const measured = measure(relPath, text, repoRoot);
      silentCatches.push(...measured.silentCatches);
      intentionalFallbackCatches.push(...measured.intentionalFallbackCatches);
      hardcodedCjkStrings.push(...measured.cjkStrings);
      typeAssertionEscapes.push(...measured.assertionEscapes);
      asNeverEscapes.push(...measured.asNeverEscapes);
      highComplexityFunctions.push(...measured.highComplexity);
      hardCapComplexityFunctions.push(...measured.hardCapComplexity);
      if (measured.maxComplexity > maxCyclomaticComplexity) {
        maxCyclomaticComplexity = measured.maxComplexity;
      }
    }
  }

  return {
    sourceFiles: files.length,
    sourceLines,
    workspaces: listWorkspaces(repoRoot),
    staleExemptFiles,
    giantLogicFiles: giantLogicFiles.sort((a, b) => b.lines - a.lines),
    hardCapLogicFiles: hardCapLogicFiles.sort((a, b) => b.lines - a.lines),
    oversizedMobileRouteShells: oversizedMobileRouteShells.sort((a, b) => b.lines - a.lines),
    silentCatches: silentCatches.sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines),
    intentionalFallbackCatches: intentionalFallbackCatches.sort(
      (a, b) => a.file.localeCompare(b.file) || a.lines - b.lines,
    ),
    hardcodedCjkStrings: hardcodedCjkStrings.sort(
      (a, b) => a.file.localeCompare(b.file) || a.lines - b.lines,
    ),
    typeAssertionEscapes: typeAssertionEscapes.sort(
      (a, b) => a.file.localeCompare(b.file) || a.lines - b.lines,
    ),
    asNeverEscapes: asNeverEscapes.sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines),
    maxCyclomaticComplexity,
    highComplexityFunctions: highComplexityFunctions.sort((a, b) => b.lines - a.lines),
    hardCapComplexityFunctions: hardCapComplexityFunctions.sort((a, b) => b.lines - a.lines),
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
    `logic files > ${hardMaxLogicFileLines}L (hard cap ${HARD_CAP_LOGIC_FILE_LINES}L; declarative data exempt)`,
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
  console.log(ratchetLine("intentional-fallback: comments", report.intentionalFallbackCatches.length, HEALTH_RATCHET_CEILINGS.intentionalFallbackCatches));
  console.log(ratchetLine("hardcoded CJK prompts (.ts/.tsx)", report.hardcodedCjkStrings.length, HEALTH_RATCHET_CEILINGS.hardcodedCjkStrings));
  console.log(ratchetLine("type assertion escapes (as unknown as / !)", report.typeAssertionEscapes.length, HEALTH_RATCHET_CEILINGS.typeAssertionEscapes));
  console.log(ratchetLine("as never escapes", report.asNeverEscapes.length, MAX_AS_NEVER_ESCAPES));
  console.log(
    ratchetLine(
      `functions with cyclomatic complexity > ${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY}`,
      report.highComplexityFunctions.length,
      HEALTH_RATCHET_CEILINGS.highComplexityFunctions,
    ) + ` [max ${report.maxCyclomaticComplexity} / ceiling ${HEALTH_RATCHET_CEILINGS.maxCyclomaticComplexity}; hard cap ${HARD_CAP_CC}]`,
  );
  for (const finding of report.highComplexityFunctions.slice(0, 10)) {
    console.log(`  complexity ${finding.lines}  ${finding.file} :: ${finding.name}`);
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
  "intentionalFallbackCatches",
] as const;

const ALL_CEILING_KEYS = [...CEILING_METRICS, "maxCyclomaticComplexity"] as const;

function unwrapTsExpr(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (ts.isAsExpression(curr) || ts.isSatisfiesExpression(curr) || ts.isParenthesizedExpression(curr)) {
    curr = curr.expression;
  }
  return curr;
}

function readHealthRatchetCeilingsObject(sourceText: string): Record<string, number> {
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
  return parsed;
}

export function parseHealthRatchetCeilingsFromSource(sourceText: string): HealthRatchetCeilings {
  const parsed = readHealthRatchetCeilingsObject(sourceText);
  const getMetric = (key: keyof HealthRatchetCeilings): number => {
    const val = parsed[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new Error(`Missing or non-numeric HEALTH_RATCHET_CEILINGS.${key} in source`);
    }
    return val;
  };
  return {
    giantLogicFiles: getMetric("giantLogicFiles"),
    silentCatches: getMetric("silentCatches"),
    hardcodedCjkStrings: getMetric("hardcodedCjkStrings"),
    typeAssertionEscapes: getMetric("typeAssertionEscapes"),
    highComplexityFunctions: getMetric("highComplexityFunctions"),
    maxCyclomaticComplexity: getMetric("maxCyclomaticComplexity"),
    intentionalFallbackCatches: getMetric("intentionalFallbackCatches"),
  };
}

export function parseBaseHealthRatchetCeilingsFromSource(
  sourceText: string,
): Partial<HealthRatchetCeilings> {
  const parsed = readHealthRatchetCeilingsObject(sourceText);
  const result: Partial<Record<keyof HealthRatchetCeilings, number>> = {};
  for (const key of ALL_CEILING_KEYS) {
    const val = parsed[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      result[key] = val;
    }
  }
  return result;
}

export function auditCeilingRegression(
  base: Partial<HealthRatchetCeilings>,
  current: HealthRatchetCeilings,
): readonly string[] {
  return ALL_CEILING_KEYS.flatMap((key) => {
    const baseVal = base[key];
    if (typeof baseVal !== "number" || !Number.isFinite(baseVal)) return [];
    return current[key] > baseVal
      ? [`HEALTH_RATCHET_CEILINGS.${key} increased from ${baseVal} to ${current[key]} (+${current[key] - baseVal})`]
      : [];
  });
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
  const regressions = auditCeilingRegression(
    parseBaseHealthRatchetCeilingsFromSource(gitRes.stdout),
    HEALTH_RATCHET_CEILINGS,
  );
  if (regressions.length > 0) {
    reportFailures(`code health ceiling increase against ${baseRef}`, regressions);
    process.exit(1);
  }
  if (!quietJson) console.log(`[check:health] ceiling increase check passed against ${baseRef}.`);
}

export function auditHealthRatchet(
  report: HealthReport,
  ceilings: HealthRatchetCeilings = HEALTH_RATCHET_CEILINGS,
  frozenHighComplexity: ReadonlySet<string> = LEGACY_HIGH_COMPLEXITY_FREEZE_LIST,
): HealthRatchetAuditResult {
  const zeroToleranceDiagnostics = [...auditStrictFrontendHealth(report).diagnostics];
  if (report.staleExemptFiles.length > 0) {
    zeroToleranceDiagnostics.push(`staleExemptFiles=${report.staleExemptFiles.length} (${report.staleExemptFiles.join(", ")})`);
  }
  for (const f of report.hardCapLogicFiles) {
    zeroToleranceDiagnostics.push(
      `[hard-cap-logic-file >${HARD_CAP_LOGIC_FILE_LINES}L] ${f.file} (${f.lines}L) exceeds absolute hard cap ${HARD_CAP_LOGIC_FILE_LINES}L.`,
    );
  }
  for (const f of report.hardCapComplexityFunctions) {
    zeroToleranceDiagnostics.push(
      `[hard-cap-cc >${HARD_CAP_CC}] ${f.file} :: ${f.name} (CC=${f.lines}) exceeds absolute hard cap ${HARD_CAP_CC}.`,
    );
  }
  const liveHighComplexityKeys = new Set<string>();
  for (const f of report.highComplexityFunctions) {
    const freezeKey = `${f.file}::${f.name ?? "<anonymous>"}`;
    liveHighComplexityKeys.add(freezeKey);
    if (!frozenHighComplexity.has(freezeKey)) {
      zeroToleranceDiagnostics.push(
        `[unfrozen-high-cc >${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY}] ${freezeKey} (CC=${f.lines}) is not in LEGACY_HIGH_COMPLEXITY_FREEZE_LIST — decompose it to <= ${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY}.`,
      );
    }
  }
  for (const freezeKey of [...frozenHighComplexity].sort()) {
    if (!liveHighComplexityKeys.has(freezeKey)) {
      zeroToleranceDiagnostics.push(
        `[stale-freeze-entry] ${freezeKey} in LEGACY_HIGH_COMPLEXITY_FREEZE_LIST is no longer above CC ${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY} — remove it to tighten the ratchet.`,
      );
    }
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
  if (report.asNeverEscapes.length > MAX_AS_NEVER_ESCAPES) {
    ratchetDiagnostics.push(`asNeverEscapes=${report.asNeverEscapes.length} exceeds cap ${MAX_AS_NEVER_ESCAPES} (+${report.asNeverEscapes.length - MAX_AS_NEVER_ESCAPES})`);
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
      console.log(`[check:health:strict] PASS: ${report.workspaces.length} workspaces inside only-decreasing ceilings (${CEILING_METRICS.map((m) => `${m}=${report[m].length}/${ratchet.ceilings[m]}`).join(", ")}, asNeverEscapes=${report.asNeverEscapes.length}/${MAX_AS_NEVER_ESCAPES}).`);
    }
  }
}

if (import.meta.main) main();
