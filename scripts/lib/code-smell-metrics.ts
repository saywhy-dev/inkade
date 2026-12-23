/**
 * AST-based code-smell collectors powering Wave 0b health metrics and the standalone
 * `scripts/check-code-smell-report.ts` baseline report.
 *
 * Self-scan exclusions are explicit so metric definitions never count their own regexes/logic.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import * as ts from "typescript";
import { isLoggingCallExpression, unwrapParensOnly, unwrapTsExprNode } from "./catch-logging-audit.ts";
import {
  CODE_SMELL_ALLOWLIST,
  computeCodeSmellNodeFingerprint,
  evaluateCodeSmellAllowlist,
  type CodeSmellAllowlistEntry,
  type CodeSmellAllowlistFinding,
} from "./code-smell-allowlist.ts";
import { classifyCodeSmellPath, type CodeSmellPathClass } from "./code-smell-path-classification.ts";
import { normalizePosixPath, walkFiles } from "./fs-walk.ts";

/** Exact self-scan exclusion allowlist replacing the broad regex (GATE-1). */
const CODE_SMELL_SELF_SCAN_EXCLUDED_FILES: ReadonlySet<string> = new Set([
  "scripts/check-code-smell-report.ts",
  "scripts/lib/code-smell-allowlist.ts",
  "scripts/lib/code-smell-metrics.ts",
  "scripts/lib/code-smell-path-classification.ts",
]);

const SCAN_ROOTS = ["packages", "apps", "scripts"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".js", ".mts", ".cts"] as const;
const ESLINT_DISABLE_RE = /^\s*eslint-disable(?:-next-line|-line)?(?:\s|$)/;

export interface CodeSmellHit {
  readonly file: string;
  readonly line: number;
  readonly pathClass: CodeSmellPathClass;
  readonly detail: string;
  readonly nodeFingerprint: string;
}

export interface CodeSmellFileMetrics {
  readonly jsonParseAs: readonly CodeSmellHit[];
  readonly jsonParseAsUnknown: number;
  readonly nestedTernaries: readonly CodeSmellHit[];
  readonly strictNestedTernaries: readonly CodeSmellHit[];
  readonly workaroundTernaries: readonly CodeSmellHit[];
  readonly orEmptyCollectionFallbacks: readonly CodeSmellHit[];
  readonly fallbackHits: readonly CodeSmellHit[];
  readonly nullishEmptyString: number;
  readonly nullishEmptyArray: number;
  readonly nullishEmptyObject: number;
  readonly orEmptyStringFallbacks: number;
  readonly loggedOnlyCatches: readonly CodeSmellHit[];
  readonly emptyCatches: number;
  readonly dotCatchEmpty: number;
  readonly asUnknownAsEscapes: number;
  readonly nonNullAssertions: number;
  readonly recordStringUnknown: number;
  readonly partialTypes: number;
  readonly voidExpressions: number;
  readonly voidAsyncIife: number;
  readonly switchesTotal: number;
  readonly switchesWithoutDefault: number;
  readonly eslintDisableDirectives: number;
}

export interface CodeSmellRepoReport {
  readonly scannedFiles: number;
  readonly jsonParseAs: readonly CodeSmellHit[];
  readonly jsonParseAsUnknown: number;
  readonly nestedTernaries: readonly CodeSmellHit[];
  readonly strictNestedTernaries: readonly CodeSmellHit[];
  readonly workaroundTernaries: readonly CodeSmellHit[];
  readonly orEmptyCollectionFallbacks: readonly CodeSmellHit[];
  readonly domainFallbackHits: readonly CodeSmellHit[];
  readonly displayFallbackHits: readonly CodeSmellHit[];
  readonly residualFallbackHits: readonly CodeSmellHit[];
  readonly loggedOnlyCatches: readonly CodeSmellHit[];
  readonly eslintDisableDirectives: number;
  readonly eslintDisableDirectivesAll: number;
  readonly eslintDisableByPackage: Readonly<Record<string, { production: number; all: number }>>;
  readonly allowlistEntries: number;
  readonly allowlistHits: number;
  readonly allowlistViolations: readonly string[];
  readonly reportOnly: {
    readonly asUnknownAsEscapes: number;
    readonly nonNullAssertions: number;
    readonly nullishEmptyString: number;
    readonly nullishEmptyArray: number;
    readonly nullishEmptyObject: number;
    readonly orEmptyStringFallbacks: number;
    readonly recordStringUnknown: number;
    readonly partialTypes: number;
    readonly voidExpressions: number;
    readonly voidAsyncIife: number;
    readonly switchesTotal: number;
    readonly switchesWithoutDefault: number;
    readonly emptyCatches: number;
    readonly dotCatchEmpty: number;
    readonly testNestedTernaries: number;
  };
}

function isJsonParseCall(expr: ts.Expression): boolean {
  const inner = unwrapParensOnly(expr);
  if (!ts.isCallExpression(inner)) return false;
  const callee = unwrapTsExprNode(inner.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "parse") return false;
  const target = unwrapTsExprNode(callee.expression);
  if (ts.isIdentifier(target) && target.text === "JSON") return true;
  if (
    ts.isPropertyAccessExpression(target) &&
    target.name.text === "JSON" &&
    ts.isIdentifier(unwrapTsExprNode(target.expression))
  ) {
    const rootName = (unwrapTsExprNode(target.expression) as ts.Identifier).text;
    return rootName === "globalThis" || rootName === "window" || rootName === "self";
  }
  return false;
}

function isStrictNestedTernaryBoundary(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isClassExpression(node) ||
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node) ||
    ts.isNewExpression(node) ||
    ts.isTemplateExpression(node)
  );
}

function isNestedTernaryBoundary(node: ts.Node): boolean {
  return (
    isStrictNestedTernaryBoundary(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isCallExpression(node)
  );
}

function containsNestedConditional(
  node: ts.Node,
  isBoundary: (n: ts.Node) => boolean = isNestedTernaryBoundary,
): boolean {
  let found = false;
  const visit = (curr: ts.Node): void => {
    if (found) return;
    if (ts.isConditionalExpression(curr)) {
      found = true;
      return;
    }
    if (isBoundary(curr)) return;
    ts.forEachChild(curr, visit);
  };
  ts.forEachChild(node, visit);
  return found;
}

function isInsideConditional(
  node: ts.Node,
  isBoundary: (n: ts.Node) => boolean = isNestedTernaryBoundary,
): boolean {
  let curr: ts.Node | undefined = node.parent;
  while (curr) {
    if (ts.isConditionalExpression(curr)) return true;
    if (ts.isBlock(curr) || ts.isSourceFile(curr) || isBoundary(curr)) {
      return false;
    }
    curr = curr.parent;
  }
  return false;
}

function isEmptyStringLiteral(expr: ts.Expression): boolean {
  const inner = unwrapParensOnly(expr);
  return (
    (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) &&
    inner.text === ""
  );
}

function isEmptyArrayLiteral(expr: ts.Expression): boolean {
  const inner = unwrapParensOnly(expr);
  return ts.isArrayLiteralExpression(inner) && inner.elements.length === 0;
}

function isEmptyObjectLiteral(expr: ts.Expression): boolean {
  const inner = unwrapParensOnly(expr);
  return ts.isObjectLiteralExpression(inner) && inner.properties.length === 0;
}

function isWorkaroundEmptyFallback(expr: ts.Expression): boolean {
  const inner = unwrapParensOnly(expr);
  return (
    isEmptyStringLiteral(inner) ||
    isEmptyArrayLiteral(inner) ||
    isEmptyObjectLiteral(inner) ||
    inner.kind === ts.SyntaxKind.NullKeyword
  );
}

function getTypeofStringTarget(binary: ts.BinaryExpression, sf: ts.SourceFile): string | null {
  const left = unwrapParensOnly(binary.left);
  const right = unwrapParensOnly(binary.right);
  if (ts.isTypeOfExpression(left) && ts.isStringLiteral(right) && right.text === "string") {
    return unwrapParensOnly(left.expression).getText(sf);
  }
  if (ts.isTypeOfExpression(right) && ts.isStringLiteral(left) && left.text === "string") {
    return unwrapParensOnly(right.expression).getText(sf);
  }
  return null;
}

export function classifyWorkaroundTernary(node: ts.ConditionalExpression, sf: ts.SourceFile): string | null {
  const cond = unwrapParensOnly(node.condition);
  const whenTrue = unwrapParensOnly(node.whenTrue);
  const whenFalse = unwrapParensOnly(node.whenFalse);
  if (cond.getText(sf) === whenTrue.getText(sf) && isWorkaroundEmptyFallback(whenFalse)) {
    return "identity-empty-ternary";
  }
  if (!ts.isBinaryExpression(cond)) return null;
  const op = cond.operatorToken.kind;
  const target = getTypeofStringTarget(cond, sf);
  if (!target) return null;
  const isEq =
    op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
  const isNeq =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken;
  if (isEq && whenTrue.getText(sf) === target && isWorkaroundEmptyFallback(whenFalse)) {
    return "typeof-string-ternary";
  }
  if (isNeq && whenFalse.getText(sf) === target && isWorkaroundEmptyFallback(whenTrue)) {
    return "typeof-string-ternary";
  }
  return null;
}

function unwrapType(typeNode: ts.TypeNode): ts.TypeNode {
  let curr = typeNode;
  while (ts.isParenthesizedTypeNode(curr)) curr = curr.type;
  return curr;
}

function hasNonLoggingWork(node: ts.Node): boolean {
  if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAwaitExpression(node) ||
      ts.isTaggedTemplateExpression(node) || ts.isDeleteExpression(node) || ts.isPostfixUnaryExpression(node)) return true;
  if (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) return true;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return true;
  return ts.forEachChild(node, (child) => hasNonLoggingWork(child) || undefined) === true;
}

/**
 * Matches catches containing >=1 statement where every statement is purely a logger/console call
 * (no rethrow, no return, no state mutation, no non-logging helper call).
 */
function isLoggedOnlyCatchClause(node: ts.CatchClause): boolean {
  if (node.block.statements.length === 0) return false;
  return node.block.statements.every((stmt) => {
    if (!ts.isExpressionStatement(stmt)) return false;
    const expr = unwrapTsExprNode(stmt.expression);
    return ts.isCallExpression(expr) && isLoggingCallExpression(expr) &&
      !hasNonLoggingWork(expr.expression) && !expr.arguments.some(hasNonLoggingWork);
  });
}

function isSilentFallbackExpr(expr: ts.Expression): boolean {
  const inner = unwrapParensOnly(expr);
  if (ts.isIdentifier(inner) && inner.text === "undefined") return true;
  if (inner.kind === ts.SyntaxKind.NullKeyword) return true;
  if (inner.kind === ts.SyntaxKind.FalseKeyword) return true;
  if (ts.isNumericLiteral(inner) && Number(inner.text) === 0) return true;
  if (isEmptyStringLiteral(inner) || isEmptyArrayLiteral(inner) || isEmptyObjectLiteral(inner)) {
    return true;
  }
  if (ts.isVoidExpression(inner)) {
    const operand = unwrapParensOnly(inner.expression);
    return ts.isNumericLiteral(operand) && operand.text === "0";
  }
  return false;
}

function isEmptyDotCatchCall(node: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  if (node.expression.name.text !== "catch") return false;
  const firstArg = node.arguments[0];
  if (!firstArg) return false;
  const handler = unwrapParensOnly(firstArg);
  if (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) return false;
  if (ts.isBlock(handler.body)) {
    if (handler.body.statements.length === 0) return true;
    if (handler.body.statements.length !== 1) return false;
    const onlyStmt = handler.body.statements[0];
    if (!onlyStmt || !ts.isReturnStatement(onlyStmt)) return false;
    return onlyStmt.expression === undefined || isSilentFallbackExpr(onlyStmt.expression);
  }
  return isSilentFallbackExpr(handler.body);
}

function isVoidAsyncIife(node: ts.VoidExpression): boolean {
  const inner = unwrapParensOnly(node.expression);
  if (!ts.isCallExpression(inner)) return false;
  const callee = unwrapParensOnly(inner.expression);
  if (!ts.isArrowFunction(callee) && !ts.isFunctionExpression(callee)) return false;
  return Boolean(callee.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
}

function buildAstPath(node: ts.Node): string {
  const parts: string[] = [];
  let curr: ts.Node | undefined = node;
  while (curr && !ts.isSourceFile(curr)) {
    const name = ts.isVariableDeclaration(curr) || ts.isPropertyAssignment(curr) ||
      ts.isPropertyDeclaration(curr) || ts.isFunctionDeclaration(curr) || ts.isMethodDeclaration(curr) ||
      ts.isClassDeclaration(curr) || ts.isFunctionExpression(curr) ? curr.name : undefined;
    const kind = ts.SyntaxKind[curr.kind];
    parts.push(name ? `${kind}:${name.getText()}` : kind);
    curr = curr.parent;
  }
  return parts.reverse().join(">");
}

function countEslintDisableDirectivesInText(text: string, sf: ts.SourceFile): number {
  const seen = new Set<string>();
  let count = 0;
  const scanRanges = (ranges: readonly ts.CommentRange[] | undefined): void => {
    if (!ranges) return;
    for (const range of ranges) {
      const key = `${range.pos}:${range.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const block = range.kind === ts.SyntaxKind.MultiLineCommentTrivia;
      const comment = text.slice(range.pos + 2, block ? range.end - 2 : range.end);
      if (!block && !/^\s*eslint-disable-(?:line|next-line)(?:\s|$)/.test(comment)) continue;
      if (ESLINT_DISABLE_RE.test(comment)) count += 1;
    }
  };
  const visit = (node: ts.Node): void => {
    scanRanges(ts.getLeadingCommentRanges(text, node.pos));
    scanRanges(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  return count;
}

function isRecordStringUnknownType(node: ts.TypeReferenceNode): boolean {
  if (!ts.isIdentifier(node.typeName) || node.typeName.text !== "Record") return false;
  const args = node.typeArguments;
  if (!args || args.length !== 2) return false;
  const first = args[0];
  const second = args[1];
  return (
    first !== undefined &&
    second !== undefined &&
    unwrapType(first).kind === ts.SyntaxKind.StringKeyword &&
    unwrapType(second).kind === ts.SyntaxKind.UnknownKeyword
  );
}

function isPartialTypeRef(node: ts.TypeReferenceNode): boolean {
  return ts.isIdentifier(node.typeName) && node.typeName.text === "Partial";
}

function scriptKindForPath(relPath: string): ts.ScriptKind {
  if (relPath.endsWith(".tsx") || relPath.endsWith(".jsx")) return ts.ScriptKind.TSX;
  if (relPath.endsWith(".js") || relPath.endsWith(".mjs") || relPath.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

export function measureCodeSmellFile(relPath: string, text: string): CodeSmellFileMetrics {
  const pathClass = classifyCodeSmellPath(relPath);
  const sf = ts.createSourceFile(
    relPath,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(relPath),
  );
  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const makeHit = (
    rule: "domainFallbackHits" | "jsonParseAs" | "loggedOnlyCatches",
    node: ts.Node,
    detail: string,
  ): CodeSmellHit => ({
    file: relPath,
    line: lineOf(node),
    pathClass,
    detail,
    nodeFingerprint: computeCodeSmellNodeFingerprint(
      rule,
      relPath,
      buildAstPath(node),
      node.getText(sf),
    ),
  });

  const jsonParseAs: CodeSmellHit[] = [];
  const nestedTernaries: CodeSmellHit[] = [];
  const strictNestedTernaries: CodeSmellHit[] = [];
  const workaroundTernaries: CodeSmellHit[] = [];
  const orEmptyCollectionFallbacks: CodeSmellHit[] = [];
  const fallbackHits: CodeSmellHit[] = [];
  const loggedOnlyCatches: CodeSmellHit[] = [];
  let jsonParseAsUnknown = 0;
  let nullishEmptyString = 0;
  let nullishEmptyArray = 0;
  let nullishEmptyObject = 0;
  let orEmptyStringFallbacks = 0;
  let emptyCatches = 0;
  let dotCatchEmpty = 0;
  let asUnknownAsEscapes = 0;
  let nonNullAssertions = 0;
  let recordStringUnknown = 0;
  let partialTypes = 0;
  let voidExpressions = 0;
  let voidAsyncIife = 0;
  let switchesTotal = 0;
  let switchesWithoutDefault = 0;

  const visitTypeAssertionNode = (node: ts.AsExpression | ts.TypeAssertion): void => {
    if (
      ts.isAsExpression(node) &&
      unwrapType(node.type).kind === ts.SyntaxKind.UnknownKeyword &&
      ts.isAsExpression(node.parent)
    ) {
      asUnknownAsEscapes += 1;
    }
    if (!isJsonParseCall(node.expression)) return;
    if (unwrapType(node.type).kind === ts.SyntaxKind.UnknownKeyword) {
      jsonParseAsUnknown += 1;
    } else {
      jsonParseAs.push(makeHit("jsonParseAs", node, `as ${node.type.getText(sf)}`));
    }
  };

  const visitConditionalNode = (node: ts.ConditionalExpression): void => {
    if (!isInsideConditional(node) && containsNestedConditional(node)) {
      nestedTernaries.push(makeHit("domainFallbackHits", node, "nested-ternary"));
    }
    if (
      !isInsideConditional(node, isStrictNestedTernaryBoundary) &&
      containsNestedConditional(node, isStrictNestedTernaryBoundary)
    ) {
      strictNestedTernaries.push(
        makeHit("domainFallbackHits", node, "strict-nested-ternary"),
      );
    }
    const workaroundKind = classifyWorkaroundTernary(node, sf);
    if (workaroundKind) {
      workaroundTernaries.push(makeHit("domainFallbackHits", node, workaroundKind));
    }
  };

  const visitBinaryNode = (node: ts.BinaryExpression): void => {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken) {
      if (isEmptyStringLiteral(node.right)) {
        nullishEmptyString += 1;
        fallbackHits.push(makeHit("domainFallbackHits", node, '?? ""'));
      } else if (isEmptyArrayLiteral(node.right)) {
        nullishEmptyArray += 1;
        fallbackHits.push(makeHit("domainFallbackHits", node, "?? []"));
      } else if (isEmptyObjectLiteral(node.right)) {
        nullishEmptyObject += 1;
        fallbackHits.push(makeHit("domainFallbackHits", node, "?? {}"));
      }
      return;
    }
    if (op !== ts.SyntaxKind.BarBarToken) return;
    if (isEmptyStringLiteral(node.right)) {
      orEmptyStringFallbacks += 1;
      fallbackHits.push(makeHit("domainFallbackHits", node, '|| ""'));
    } else if (isEmptyArrayLiteral(node.right)) {
      orEmptyCollectionFallbacks.push(makeHit("domainFallbackHits", node, "|| []"));
    } else if (isEmptyObjectLiteral(node.right)) {
      orEmptyCollectionFallbacks.push(makeHit("domainFallbackHits", node, "|| {}"));
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      visitTypeAssertionNode(node);
    } else if (ts.isNonNullExpression(node)) {
      nonNullAssertions += 1;
    } else if (ts.isConditionalExpression(node)) {
      visitConditionalNode(node);
    } else if (ts.isBinaryExpression(node)) {
      visitBinaryNode(node);
    } else if (ts.isCatchClause(node)) {
      if (node.block.statements.length === 0) emptyCatches += 1;
      if (isLoggedOnlyCatchClause(node)) {
        loggedOnlyCatches.push(makeHit("loggedOnlyCatches", node, "logged-only-catch"));
      }
    } else if (ts.isCallExpression(node) && isEmptyDotCatchCall(node)) {
      dotCatchEmpty += 1;
    } else if (ts.isVoidExpression(node)) {
      voidExpressions += 1;
      if (isVoidAsyncIife(node)) voidAsyncIife += 1;
    } else if (ts.isSwitchStatement(node)) {
      switchesTotal += 1;
      if (!node.caseBlock.clauses.some(ts.isDefaultClause)) switchesWithoutDefault += 1;
    } else if (ts.isTypeReferenceNode(node)) {
      if (isRecordStringUnknownType(node)) recordStringUnknown += 1;
      if (isPartialTypeRef(node)) partialTypes += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  const eslintDisableDirectives = text.includes("eslint-disable")
    ? countEslintDisableDirectivesInText(text, sf)
    : 0;

  return {
    jsonParseAs,
    jsonParseAsUnknown,
    nestedTernaries,
    strictNestedTernaries,
    workaroundTernaries,
    orEmptyCollectionFallbacks,
    fallbackHits,
    nullishEmptyString,
    nullishEmptyArray,
    nullishEmptyObject,
    orEmptyStringFallbacks,
    loggedOnlyCatches,
    emptyCatches,
    dotCatchEmpty,
    asUnknownAsEscapes,
    nonNullAssertions,
    recordStringUnknown,
    partialTypes,
    voidExpressions,
    voidAsyncIife,
    switchesTotal,
    switchesWithoutDefault,
    eslintDisableDirectives,
  };
}

export function isCodeSmellSelfExcluded(relPath: string): boolean {
  return CODE_SMELL_SELF_SCAN_EXCLUDED_FILES.has(relPath.replace(/\\/g, "/"));
}

export function scanCodeSmellRepo(
  repoRoot: string,
  options?: {
    readonly allowlist?: readonly CodeSmellAllowlistEntry[] | undefined;
    readonly todayIso?: string | undefined;
    readonly allowlistMaxEntries?: number | undefined;
    readonly allowlistMaxHits?: number | undefined;
  },
): CodeSmellRepoReport {
  const prodFiles = walkFiles(SCAN_ROOTS, {
    rootDir: repoRoot,
    extensions: SOURCE_EXTENSIONS,
    extraIgnoreDirs: ["locales"],
    excludeTestFiles: true,
    excludeDeclarations: true,
  });
  const allFilesWithTests = walkFiles([...SCAN_ROOTS, "e2e"], {
    rootDir: repoRoot,
    extensions: SOURCE_EXTENSIONS,
    extraIgnoreDirs: ["locales"],
    excludeTestFiles: false,
    excludeDeclarations: true,
  });
  const prodSet = new Set(prodFiles);

  const rawJsonParseAs: CodeSmellHit[] = [];
  const nestedTernaries: CodeSmellHit[] = [];
  const strictNestedTernaries: CodeSmellHit[] = [];
  const workaroundTernaries: CodeSmellHit[] = [];
  const orEmptyCollectionFallbacks: CodeSmellHit[] = [];
  const rawDomainFallbacks: CodeSmellHit[] = [];
  const displayFallbackHits: CodeSmellHit[] = [];
  const residualFallbackHits: CodeSmellHit[] = [];
  const rawLoggedOnlyCatches: CodeSmellHit[] = [];
  let jsonParseAsUnknown = 0;
  let eslintDisableDirectives = 0;
  let eslintDisableDirectivesAll = 0;
  const byPackage = new Map<string, { production: number; all: number }>();
  let asUnknownAsEscapes = 0;
  let nonNullAssertions = 0;
  let nullishEmptyString = 0;
  let nullishEmptyArray = 0;
  let nullishEmptyObject = 0;
  let orEmptyStringFallbacks = 0;
  let recordStringUnknown = 0;
  let partialTypes = 0;
  let voidExpressions = 0;
  let voidAsyncIife = 0;
  let switchesTotal = 0;
  let switchesWithoutDefault = 0;
  let emptyCatches = 0;
  let dotCatchEmpty = 0;
  let testNestedTernaries = 0;
  let scannedFiles = 0;

  for (const abs of allFilesWithTests) {
    const rel = normalizePosixPath(relative(repoRoot, abs));
    if (isCodeSmellSelfExcluded(rel)) continue;
    const text = readFileSync(abs, "utf8");
    const isProd = prodSet.has(abs);
    if (!isProd && !text.includes("?") && !text.includes("eslint-disable")) continue;
    const m = measureCodeSmellFile(rel, text);
    if (m.eslintDisableDirectives > 0) {
      const pkg = rel.split("/").slice(0, /^(apps|packages)\//.test(rel) ? 2 : 1).join("/");
      const counts = byPackage.get(pkg) ?? { production: 0, all: 0 };
      counts.all += m.eslintDisableDirectives;
      if (isProd) counts.production += m.eslintDisableDirectives;
      byPackage.set(pkg, counts);
      eslintDisableDirectivesAll += m.eslintDisableDirectives;
    }
    if (!isProd) {
      testNestedTernaries += m.nestedTernaries.length;
      continue;
    }
    scannedFiles += 1;
    rawJsonParseAs.push(...m.jsonParseAs);
    jsonParseAsUnknown += m.jsonParseAsUnknown;
    nestedTernaries.push(...m.nestedTernaries);
    strictNestedTernaries.push(...m.strictNestedTernaries);
    workaroundTernaries.push(...m.workaroundTernaries);
    orEmptyCollectionFallbacks.push(...m.orEmptyCollectionFallbacks);
    for (const hit of m.fallbackHits) {
      if (hit.pathClass === "domain") rawDomainFallbacks.push(hit);
      else if (hit.pathClass === "display") displayFallbackHits.push(hit);
      else residualFallbackHits.push(hit);
    }
    rawLoggedOnlyCatches.push(...m.loggedOnlyCatches);
    eslintDisableDirectives += m.eslintDisableDirectives;
    asUnknownAsEscapes += m.asUnknownAsEscapes;
    nonNullAssertions += m.nonNullAssertions;
    nullishEmptyString += m.nullishEmptyString;
    nullishEmptyArray += m.nullishEmptyArray;
    nullishEmptyObject += m.nullishEmptyObject;
    orEmptyStringFallbacks += m.orEmptyStringFallbacks;
    recordStringUnknown += m.recordStringUnknown;
    partialTypes += m.partialTypes;
    voidExpressions += m.voidExpressions;
    voidAsyncIife += m.voidAsyncIife;
    switchesTotal += m.switchesTotal;
    switchesWithoutDefault += m.switchesWithoutDefault;
    emptyCatches += m.emptyCatches;
    dotCatchEmpty += m.dotCatchEmpty;
  }

  const allowlistFindings: CodeSmellAllowlistFinding[] = [
    ...rawJsonParseAs.map((h) => ({
      rule: "jsonParseAs" as const,
      file: h.file,
      line: h.line,
      nodeFingerprint: h.nodeFingerprint,
    })),
    ...rawDomainFallbacks.map((h) => ({
      rule: "domainFallbackHits" as const,
      file: h.file,
      line: h.line,
      nodeFingerprint: h.nodeFingerprint,
    })),
    ...rawLoggedOnlyCatches.map((h) => ({
      rule: "loggedOnlyCatches" as const,
      file: h.file,
      line: h.line,
      nodeFingerprint: h.nodeFingerprint,
    })),
  ];
  const todayIso = options?.todayIso ?? new Intl.DateTimeFormat("sv-SE", { timeZone: "UTC" }).format(new Date());
  const allowlistResult = evaluateCodeSmellAllowlist(
    options?.allowlist ?? CODE_SMELL_ALLOWLIST,
    allowlistFindings,
    todayIso,
    {
      maxEntries: options?.allowlistMaxEntries,
      maxHits: options?.allowlistMaxHits,
    },
  );
  const matched = allowlistResult.matchedFingerprints;

  return {
    scannedFiles,
    jsonParseAs: rawJsonParseAs.filter((h) => !matched.has(h.nodeFingerprint)),
    jsonParseAsUnknown,
    nestedTernaries,
    strictNestedTernaries,
    workaroundTernaries,
    orEmptyCollectionFallbacks,
    domainFallbackHits: rawDomainFallbacks.filter((h) => !matched.has(h.nodeFingerprint)),
    displayFallbackHits,
    residualFallbackHits,
    loggedOnlyCatches: rawLoggedOnlyCatches.filter((h) => !matched.has(h.nodeFingerprint)),
    eslintDisableDirectives,
    eslintDisableDirectivesAll,
    eslintDisableByPackage: Object.fromEntries(byPackage),
    allowlistEntries: allowlistResult.entriesCount,
    allowlistHits: allowlistResult.hitsCount,
    allowlistViolations: allowlistResult.violations,
    reportOnly: {
      asUnknownAsEscapes,
      nonNullAssertions,
      nullishEmptyString,
      nullishEmptyArray,
      nullishEmptyObject,
      orEmptyStringFallbacks,
      recordStringUnknown,
      partialTypes,
      voidExpressions,
      voidAsyncIife,
      switchesTotal,
      switchesWithoutDefault,
      emptyCatches,
      dotCatchEmpty,
      testNestedTernaries,
    },
  };
}
