/**
 * Pure AST measurement, workspace scanning, and formatting helpers extracted from
 * `scripts/check-code-health.ts` so the entry file stays focused on ceilings and CLI orchestration.
 */
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import {
  blockHasNonNestedCallMatch,
  collectCatchAuditContext,
  isFunctionBoundary,
  isLoggingCallExpression,
  isUnhandledCatchClause,
  isUnresolvedDotCatchCall,
  unwrapTsExprNode,
} from "./catch-logging-audit.ts";
import {
  collectTsCommentDirectiveFindings,
  isForbiddenMathRandom,
  isInlineReplicaReaderCall,
} from "./code-hygiene-guards.ts";
import {
  collectExpectedErrorAuditContext,
  isInertExpectedErrorAliasDeclaration,
  isInvalidExpectedErrorCallExpr,
  isTrackedExpectedErrorRef,
  isValidExpectedErrorCall,
  resolveExpectedErrorReasonLiteral,
  type ExpectedErrorAuditContext,
} from "./expected-error-audit.ts";

export interface Finding {
  readonly file: string;
  readonly name?: string;
  readonly lines: number;
  readonly nodeFingerprint?: string;
}

export interface HealthMeasureThresholds {
  readonly workspaceRoots: readonly string[];
  readonly maxFunctionCyclomaticComplexity: number;
  readonly hardCapCc: number;
  readonly cjkBenignTokenAllowlist: ReadonlySet<string>;
}

export interface FileHealthMeasurement {
  readonly silentCatches: Finding[];
  readonly intentionalFallbackCatches: Finding[];
  readonly expectedErrorCalls: Finding[];
  readonly dotCatchUnresolved: Finding[];
  readonly unhandledCatches: Finding[];
  readonly cjkStrings: Finding[];
  readonly cjkTemplateLiterals: Finding[];
  readonly assertionEscapes: Finding[];
  readonly asNeverEscapes: Finding[];
  readonly asAnyEscapes: Finding[];
  readonly parenAsUnknownAs: Finding[];
  readonly tsCommentDirectives: Finding[];
  readonly highComplexity: Finding[];
  readonly hardCapComplexity: Finding[];
  readonly highComplexityInlineCallbacks: Finding[];
  readonly maxInlineCallbackComplexity: number;
  readonly oversizedFunctions250: Finding[];
  readonly forbiddenMathRandom: Finding[];
  readonly inlineReplicaReaders: Finding[];
  readonly maxComplexity: number;
}

const CJK_RE = /[\u3400-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/;
/** Only real ideographs/kana count as user-facing copy; CJK punctuation alone is benign. */
const CJK_COPY_RE = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/;
/** Curated dictionaries/catalogs are data, not ad-hoc user-facing prompts. */
const CJK_DICTIONARY_PATH_RE =
  /(?:^|\/)(?:locales|i18n|dictionar(?:y|ies)|catalogs?)(?:\/|$)|(?:^|\/)(?:registry|descriptors|presets|messages|labels|template-catalog)\.ts$/;
const INTENTIONAL_FALLBACK_RE = /intentional-fallback:/g;
export const FUNCTION_LINE_SOFT_WALL = 250;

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
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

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

function unwrapHealthConfigExpr(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (
    ts.isAsExpression(curr) ||
    ts.isSatisfiesExpression(curr) ||
    ts.isParenthesizedExpression(curr)
  ) {
    curr = curr.expression;
  }
  return curr;
}

function hasExpectedErrorHelperCall(
  block: ts.Block,
  auditContext: ExpectedErrorAuditContext,
): boolean {
  if (auditContext.trustedNames.size === 0) return false;
  return blockHasNonNestedCallMatch(block, (call) => isValidExpectedErrorCall(call, auditContext));
}

function collectCalledLocalIdentifiers(block: ts.Block): Set<string> {
  const called = new Set<string>();
  blockHasNonNestedCallMatch(block, (call) => {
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

function isPromiseRejectReturn(stmt: ts.ReturnStatement): boolean {
  if (!stmt.expression) return false;
  const expr = unwrapTsExprNode(stmt.expression);
  if (!ts.isCallExpression(expr) || expr.arguments.length === 0) return false;
  const callee = unwrapTsExprNode(expr.expression);
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "reject" &&
    ts.isIdentifier(unwrapTsExprNode(callee.expression)) &&
    (unwrapTsExprNode(callee.expression) as ts.Identifier).text === "Promise"
  );
}

function isInertCatchStatement(
  stmt: ts.Statement,
  calledLocals: ReadonlySet<string>,
  auditContext: ExpectedErrorAuditContext,
): boolean {
  if (ts.isReturnStatement(stmt)) return !isPromiseRejectReturn(stmt);
  if (stmt.kind === ts.SyntaxKind.EmptyStatement) return true;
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
      return (
        (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
        (!ts.isIdentifier(decl.name) || !calledLocals.has(decl.name.text))
      );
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
  stopAtNestedFunction = false,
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
      if (callback(range, text.slice(range.pos, range.end)) === true) {
        stopped = true;
        return;
      }
    }
  };
  const visit = (curr: ts.Node): void => {
    if (stopped) return;
    inspectRanges(ts.getLeadingCommentRanges(text, curr.pos));
    inspectRanges(ts.getTrailingCommentRanges(text, curr.end));
    if (stopAtNestedFunction && curr !== node && isFunctionBoundary(curr)) return;
    for (const child of curr.getChildren(sourceFile)) {
      visit(child);
      if (stopped) return;
    }
  };
  visit(node);
}

function collectIntentionalFallbackComments(
  relPath: string,
  text: string,
  sourceFile: ts.SourceFile,
): Finding[] {
  if (!text.includes("intentional-fallback:")) return [];
  const findings: Finding[] = [];
  forEachCommentInNode(text, sourceFile, sourceFile, (range, commentText) => {
    INTENTIONAL_FALLBACK_RE.lastIndex = 0;
    let match = INTENTIONAL_FALLBACK_RE.exec(commentText);
    while (match !== null) {
      findings.push({
        file: relPath,
        name: "intentional-fallback",
        lines: sourceFile.getLineAndCharacterOfPosition(range.pos + match.index).line + 1,
      });
      match = INTENTIONAL_FALLBACK_RE.exec(commentText);
    }
  });
  return findings;
}

function hasIntentionalFallbackComment(
  node: ts.CatchClause,
  text: string,
  sourceFile: ts.SourceFile,
): boolean {
  if (!text.includes("intentional-fallback:")) return false;
  let found = false;
  const bounds = { minPos: node.block.getStart(sourceFile), maxEnd: node.block.getEnd() };
  forEachCommentInNode(
    text,
    node.block,
    sourceFile,
    (_r, t) => {
      if (t.includes("intentional-fallback:")) {
        found = true;
        return true;
      }
      return false;
    },
    bounds,
    true,
  );
  return found;
}

function isSilentCatch(
  node: ts.CatchClause,
  hasIntentionalFallback: boolean,
  auditContext: ExpectedErrorAuditContext,
): boolean {
  if (
    hasExpectedErrorHelperCall(node.block, auditContext) ||
    hasIntentionalFallback ||
    blockHasNonNestedCallMatch(node.block, isLoggingCallExpression)
  ) {
    return false;
  }
  if (node.block.statements.length === 0) return true;
  const calledLocals = collectCalledLocalIdentifiers(node.block);
  return node.block.statements.every((stmt) =>
    isInertCatchStatement(stmt, calledLocals, auditContext),
  );
}

/**
 * CJK copy audit covers `.ts`, `.tsx`, `.jsx`, `.mts`, and `.cts` (DEF-11 + GATE-6):
 * ignoring React components/JSX or module-typed TS files hides hardcoded UI copy.
 */
export function isCjkAuditTargetForRoots(
  relPath: string,
  workspaceRoots: readonly string[],
): boolean {
  const isTargetExt =
    relPath.endsWith(".ts") ||
    relPath.endsWith(".tsx") ||
    relPath.endsWith(".jsx") ||
    relPath.endsWith(".mts") ||
    relPath.endsWith(".cts");
  return (
    workspaceRoots.some((root) => relPath.startsWith(`${root}/`)) &&
    isTargetExt &&
    !relPath.endsWith(".d.ts") &&
    !CJK_DICTIONARY_PATH_RE.test(relPath)
  );
}

function isNonCopyStringPosition(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent) return true;
  if (ts.isTypeNode(parent)) return true;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  if (ts.isExternalModuleReference(parent)) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  return false;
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
  readonly thresholds: HealthMeasureThresholds;
  readonly highComplexity: Finding[];
  readonly hardCapComplexity: Finding[];
  readonly highComplexityInlineCallbacks: Finding[];
  readonly oversizedFunctions250: Finding[];
  readonly silentCatches: Finding[];
  readonly expectedErrorCalls: Finding[];
  readonly dotCatchUnresolved: Finding[];
  readonly unhandledCatches: Finding[];
  readonly cjkStrings: Finding[];
  readonly cjkTemplateLiterals: Finding[];
  readonly assertionEscapes: Finding[];
  readonly asNeverEscapes: Finding[];
  readonly asAnyEscapes: Finding[];
  readonly parenAsUnknownAs: Finding[];
  readonly forbiddenMathRandom: Finding[];
  readonly inlineReplicaReaders: Finding[];
  readonly lineOf: (node: ts.Node) => number;
  maxComplexity: number;
  maxInlineCallbackComplexity: number;
}

function isExportDefaultFunctionExpr(node: ts.Node): boolean {
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return false;
  let curr: ts.Node = node;
  while (
    curr.parent &&
    (ts.isParenthesizedExpression(curr.parent) ||
      ts.isAsExpression(curr.parent) ||
      ts.isSatisfiesExpression(curr.parent))
  ) {
    curr = curr.parent;
  }
  return (
    curr.parent !== undefined &&
    ts.isExportAssignment(curr.parent) &&
    curr.parent.expression === curr
  );
}

function isMeasuredFunctionNode(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessor(node) ||
    ts.isSetAccessor(node) ||
    (ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) ||
    isExportDefaultFunctionExpr(node)
  );
}

function unwrapTypeNode(typeNode: ts.TypeNode): ts.TypeNode {
  let curr = typeNode;
  while (ts.isParenthesizedTypeNode(curr)) curr = curr.type;
  return curr;
}

/**
 * Measures the inclusive line span of a function boundary using the exact same
 * `getStart`/`getEnd` semantics as the health report's `oversizedFunctions250` metric.
 */
export function measureFunctionSpan(
  node: ts.Node,
  sourceFile: ts.SourceFile,
): { readonly startLine: number; readonly endLine: number; readonly span: number } {
  const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
  return { startLine, endLine, span: endLine - startLine + 1 };
}

/**
 * Shared `(x as unknown) as T` detection used by the health report's
 * `parenAsUnknownAs` metric and the `no-wrapped-double-cast` ESLint rule.
 */
export function isParenAsUnknownAsAssertion(
  node: ts.AsExpression | ts.TypeAssertion,
): boolean {
  if (unwrapTypeNode(node.type).kind !== ts.SyntaxKind.UnknownKeyword) return false;
  let parent: ts.Node | undefined = node.parent;
  let crossedParen = false;
  while (parent && ts.isParenthesizedExpression(parent)) {
    crossedParen = true;
    parent = parent.parent;
  }
  return (
    crossedParen &&
    parent !== undefined &&
    (ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent))
  );
}

function collectFunctionComplexity(node: ts.Node, acc: MeasureAccumulator): void {
  const isNamedMeasured = isMeasuredFunctionNode(node);
  const isInlineCallback = !isNamedMeasured && isFunctionBoundary(node);
  if (isNamedMeasured) {
    const score = cyclomaticComplexity(node);
    if (score > acc.maxComplexity) acc.maxComplexity = score;
    if (score > acc.thresholds.maxFunctionCyclomaticComplexity) {
      acc.highComplexity.push({
        file: acc.relPath,
        name: functionName(node, acc.sourceFile),
        lines: score,
      });
    }
    if (score > acc.thresholds.hardCapCc) {
      acc.hardCapComplexity.push({
        file: acc.relPath,
        name: functionName(node, acc.sourceFile),
        lines: score,
      });
    }
  } else if (isInlineCallback) {
    const score = cyclomaticComplexity(node);
    if (score > acc.maxInlineCallbackComplexity) acc.maxInlineCallbackComplexity = score;
    if (score > acc.thresholds.maxFunctionCyclomaticComplexity) {
      acc.highComplexityInlineCallbacks.push({
        file: acc.relPath,
        name: `<inline:${acc.lineOf(node)}>`,
        lines: score,
      });
    }
  }
  if (isFunctionBoundary(node)) {
    const { startLine, endLine, span } = measureFunctionSpan(node, acc.sourceFile);
    if (span > FUNCTION_LINE_SOFT_WALL) {
      acc.oversizedFunctions250.push({
        file: acc.relPath,
        name: `L${startLine}-${endLine}`,
        lines: span,
      });
    }
  }
}

function parentIsAsExpression(parent: ts.Node): boolean {
  return ts.isAsExpression(parent);
}

function collectAssertionEscapes(node: ts.Node, acc: MeasureAccumulator): void {
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    const targetKind = unwrapTypeNode(node.type).kind;
    if (targetKind === ts.SyntaxKind.NeverKeyword) {
      acc.asNeverEscapes.push({
        file: acc.relPath,
        name: ts.isTypeAssertionExpression(node) ? "<never>" : "as never",
        lines: acc.lineOf(node),
      });
    } else if (targetKind === ts.SyntaxKind.AnyKeyword) {
      acc.asAnyEscapes.push({
        file: acc.relPath,
        name: ts.isTypeAssertionExpression(node) ? "<any>" : "as any",
        lines: acc.lineOf(node),
      });
    } else if (targetKind === ts.SyntaxKind.UnknownKeyword) {
      if (isParenAsUnknownAsAssertion(node)) {
        acc.parenAsUnknownAs.push({
          file: acc.relPath,
          name: "(as unknown) as",
          lines: acc.lineOf(node),
        });
      } else if (ts.isAsExpression(node) && parentIsAsExpression(node.parent)) {
        acc.assertionEscapes.push({
          file: acc.relPath,
          name: "as unknown as",
          lines: acc.lineOf(node),
        });
      }
    }
  } else if (ts.isNonNullExpression(node)) {
    acc.assertionEscapes.push({ file: acc.relPath, name: "non-null !", lines: acc.lineOf(node) });
  }
}

function isCjkCopyLiteral(
  node: ts.Node,
  auditCjk: boolean,
  allowlist: ReadonlySet<string>,
): boolean {
  if (!auditCjk) return false;
  if (ts.isJsxText(node)) {
    const trimmed = node.text.trim();
    return (
      trimmed.length > 0 &&
      CJK_RE.test(trimmed) &&
      CJK_COPY_RE.test(trimmed) &&
      !allowlist.has(trimmed)
    );
  }
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return false;
  return (
    CJK_RE.test(node.text) &&
    CJK_COPY_RE.test(node.text) &&
    !allowlist.has(node.text) &&
    !isNonCopyStringPosition(node)
  );
}

function hasCjkTemplatePart(node: ts.TemplateExpression, allowlist: ReadonlySet<string>): boolean {
  const parts = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
  return parts.some(
    (part) => CJK_RE.test(part) && CJK_COPY_RE.test(part) && !allowlist.has(part.trim()),
  );
}

function scriptKindForHealthPath(relPath: string): ts.ScriptKind {
  if (relPath.endsWith(".tsx") || relPath.endsWith(".jsx")) return ts.ScriptKind.TSX;
  if (relPath.endsWith(".js") || relPath.endsWith(".mjs") || relPath.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

export function measureHealthFile(
  relPath: string,
  text: string,
  repoRoot: string,
  thresholds: HealthMeasureThresholds,
): FileHealthMeasurement {
  const sourceFile = ts.createSourceFile(
    relPath,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForHealthPath(relPath),
  );
  const highComplexity: Finding[] = [];
  const hardCapComplexity: Finding[] = [];
  const highComplexityInlineCallbacks: Finding[] = [];
  const oversizedFunctions250: Finding[] = [];
  const silentCatches: Finding[] = [];
  const expectedErrorCalls: Finding[] = [];
  const dotCatchUnresolved: Finding[] = [];
  const unhandledCatches: Finding[] = [];
  const cjkStrings: Finding[] = [];
  const cjkTemplateLiterals: Finding[] = [];
  const assertionEscapes: Finding[] = [];
  const asNeverEscapes: Finding[] = [];
  const asAnyEscapes: Finding[] = [];
  const parenAsUnknownAs: Finding[] = [];
  const forbiddenMathRandom: Finding[] = [];
  const inlineReplicaReaders: Finding[] = [];
  const auditCjk = isCjkAuditTargetForRoots(relPath, thresholds.workspaceRoots);
  const auditContext = collectExpectedErrorAuditContext(sourceFile, {
    filePath: relPath,
    repoRoot,
  });
  const catchAuditContext = collectCatchAuditContext(sourceFile, {
    filePath: relPath,
    repoRoot,
  });
  const lineOf = (node: ts.Node): number =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const acc: MeasureAccumulator = {
    relPath,
    sourceFile,
    auditCjk,
    thresholds,
    highComplexity,
    hardCapComplexity,
    highComplexityInlineCallbacks,
    oversizedFunctions250,
    silentCatches,
    expectedErrorCalls,
    dotCatchUnresolved,
    unhandledCatches,
    cjkStrings,
    cjkTemplateLiterals,
    assertionEscapes,
    asNeverEscapes,
    asAnyEscapes,
    parenAsUnknownAs,
    forbiddenMathRandom,
    inlineReplicaReaders,
    lineOf,
    maxComplexity: 1,
    maxInlineCallbackComplexity: 1,
  };

  const inspectCallExpr = (node: ts.CallExpression): void => {
    const secondArg = node.arguments[1];
    if (
      secondArg !== undefined &&
      auditContext.trustedNames.size > 0 &&
      isValidExpectedErrorCall(node, auditContext)
    ) {
      const reason = resolveExpectedErrorReasonLiteral(secondArg, auditContext) ?? "unknown";
      expectedErrorCalls.push({ file: relPath, name: reason, lines: lineOf(node) });
    }
    if (isUnresolvedDotCatchCall(node, auditContext, catchAuditContext)) {
      dotCatchUnresolved.push({
        file: relPath,
        name: "dot-catch-unresolved",
        lines: lineOf(node),
      });
    }
    if (isInlineReplicaReaderCall(node)) {
      inlineReplicaReaders.push({
        file: relPath,
        name: "inline-replica-reader",
        lines: lineOf(node),
      });
    }
  };

  const inspectCatch = (node: ts.CatchClause): void => {
    const hasOuterIntentional = hasIntentionalFallbackComment(node, text, sourceFile);
    if (isSilentCatch(node, hasOuterIntentional, auditContext)) {
      silentCatches.push({ file: relPath, name: "silent-catch", lines: lineOf(node) });
    }
    if (isUnhandledCatchClause(node.block, auditContext, hasOuterIntentional, catchAuditContext)) {
      unhandledCatches.push({ file: relPath, name: "unhandled-catch", lines: lineOf(node) });
    }
  };

  const inspectCjkNode = (node: ts.Node): void => {
    if (isCjkCopyLiteral(node, auditCjk, thresholds.cjkBenignTokenAllowlist)) {
      cjkStrings.push({ file: relPath, name: "cjk-literal", lines: lineOf(node) });
      return;
    }
    if (
      auditCjk &&
      ts.isTemplateExpression(node) &&
      !isNonCopyStringPosition(node) &&
      hasCjkTemplatePart(node, thresholds.cjkBenignTokenAllowlist)
    ) {
      cjkTemplateLiterals.push({ file: relPath, name: "cjk-template", lines: lineOf(node) });
    }
  };

  const visit = (node: ts.Node) => {
    collectFunctionComplexity(node, acc);
    if (ts.isCatchClause(node)) inspectCatch(node);
    if (ts.isCallExpression(node)) inspectCallExpr(node);
    if (isForbiddenMathRandom(relPath, node)) {
      forbiddenMathRandom.push({
        file: relPath,
        name: "math-random",
        lines: lineOf(node),
      });
    }
    collectAssertionEscapes(node, acc);
    inspectCjkNode(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return {
    silentCatches,
    intentionalFallbackCatches: collectIntentionalFallbackComments(relPath, text, sourceFile),
    expectedErrorCalls,
    dotCatchUnresolved,
    unhandledCatches,
    cjkStrings,
    cjkTemplateLiterals,
    assertionEscapes,
    asNeverEscapes,
    asAnyEscapes,
    parenAsUnknownAs,
    tsCommentDirectives: collectTsCommentDirectiveFindings(relPath, text, sourceFile),
    highComplexity,
    hardCapComplexity,
    highComplexityInlineCallbacks,
    maxInlineCallbackComplexity: acc.maxInlineCallbackComplexity,
    oversizedFunctions250,
    forbiddenMathRandom,
    inlineReplicaReaders,
    maxComplexity: acc.maxComplexity,
  };
}

export function listWorkspaces(
  repoRoot: string,
  workspaceRoots: readonly string[],
): string[] {
  const workspaces: string[] = [];
  for (const root of workspaceRoots) {
    const dir = resolve(repoRoot, root);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.isDirectory() ||
        (entry.isSymbolicLink() && existsSync(resolve(dir, entry.name)))
      ) {
        workspaces.push(`${root}/${entry.name}`);
      }
    }
  }
  return workspaces.sort();
}

export function readHealthRatchetCeilingsObject(sourceText: string): Record<string, number> {
  const sf = ts.createSourceFile("check-code-health.ts", sourceText, ts.ScriptTarget.Latest, true);
  let objectLit: ts.ObjectLiteralExpression | undefined;
  const findDecl = (node: ts.Node): void => {
    if (objectLit) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "HEALTH_RATCHET_CEILINGS" &&
      node.initializer
    ) {
      const expr = unwrapHealthConfigExpr(node.initializer);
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
    const init = unwrapHealthConfigExpr(prop.initializer);
    if (key && ts.isNumericLiteral(init)) parsed[key] = Number(init.text);
  }
  return parsed;
}

export function parseBaseRefArg(argv: readonly string[]): string {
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

export function reportHealthFailures(title: string, diagnostics: readonly string[]): void {
  console.error(`${title} FAILED with ${diagnostics.length} violation(s):`);
  for (const diag of diagnostics) console.error(`  - ${diag}`);
}
