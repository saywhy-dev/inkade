/**
 * Shared logging and catch-clause classification helpers used by both
 * `scripts/lib/code-health-report.ts` and `scripts/lib/code-smell-metrics.ts`.
 */
import * as ts from "typescript";
import {
  isValidExpectedErrorCall,
  type ExpectedErrorAuditContext,
} from "./expected-error-audit.ts";

const CONSOLE_LOG_METHODS: ReadonlySet<string> = new Set([
  "log",
  "warn",
  "error",
  "info",
  "debug",
]);

/** Only canonical log methods count as logging; rejects `logger.noop()` or arbitrary members. */
const LOGGER_METHODS: ReadonlySet<string> = new Set([
  "warn",
  "error",
  "info",
  "debug",
  "fatal",
]);

const INERT_DOT_CATCH_HANDLER_RE = /^(?:noop|ignore|swallow|empty)/i;
/** Explicit rethrow wrappers verified to always throw (`never` return type). */
const RETHROW_HELPER_NAMES: ReadonlySet<string> = new Set([
  "rethrowAsResourceNotFound",
]);
/** Explicit diagnostic recorders that surface errors into persistent sync diagnostics. */
const DIAGNOSTIC_RECORDER_METHODS: ReadonlySet<string> = new Set([
  "recordDiagnostic",
  "appendDiagnostic",
]);

function isRethrowHelperCall(call: ts.CallExpression): boolean {
  const callee = unwrapTsExprNode(call.expression);
  if (ts.isIdentifier(callee)) return RETHROW_HELPER_NAMES.has(callee.text);
  const member = getStaticPropertyAccess(callee);
  return member !== null && RETHROW_HELPER_NAMES.has(member.name);
}

function isDiagnosticRecorderCall(call: ts.CallExpression): boolean {
  const member = getStaticPropertyAccess(call.expression);
  return member !== null && DIAGNOSTIC_RECORDER_METHODS.has(member.name);
}

export function unwrapTsExprNode(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (
    ts.isParenthesizedExpression(curr) ||
    ts.isAsExpression(curr) ||
    ts.isSatisfiesExpression(curr) ||
    ts.isNonNullExpression(curr)
  ) {
    curr = curr.expression;
  }
  return curr;
}

export function unwrapParensOnly(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (ts.isParenthesizedExpression(curr)) curr = curr.expression;
  return curr;
}

export function isFunctionBoundary(node: ts.Node): boolean {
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

export function getStaticPropertyAccess(
  expr: ts.Expression,
): { readonly target: ts.Expression; readonly name: string } | null {
  const unwrapped = unwrapTsExprNode(expr);
  if (ts.isPropertyAccessExpression(unwrapped)) {
    return { target: unwrapTsExprNode(unwrapped.expression), name: unwrapped.name.text };
  }
  if (
    ts.isElementAccessExpression(unwrapped) &&
    (ts.isStringLiteral(unwrapped.argumentExpression) ||
      ts.isNoSubstitutionTemplateLiteral(unwrapped.argumentExpression))
  ) {
    return {
      target: unwrapTsExprNode(unwrapped.expression),
      name: unwrapped.argumentExpression.text,
    };
  }
  return null;
}

export function isLoggingCallExpression(call: ts.CallExpression): boolean {
  const member = getStaticPropertyAccess(call.expression);
  if (!member) return false;
  if (
    ts.isIdentifier(member.target) &&
    member.target.text === "console" &&
    CONSOLE_LOG_METHODS.has(member.name)
  ) {
    return true;
  }
  if (!LOGGER_METHODS.has(member.name)) return false;
  if (ts.isIdentifier(member.target) && member.target.text === "logger") {
    return true;
  }
  const targetMember = getStaticPropertyAccess(member.target);
  return targetMember !== null && targetMember.name === "logger";
}

function blockHasNonNestedNodeMatch(
  block: ts.Block,
  pred: (node: ts.Node) => boolean,
): boolean {
  let found = false;
  const visit = (curr: ts.Node): void => {
    if (found || isFunctionBoundary(curr)) return;
    if (pred(curr)) {
      found = true;
      return;
    }
    ts.forEachChild(curr, visit);
  };
  for (const stmt of block.statements) {
    visit(stmt);
    if (found) return true;
  }
  return false;
}

export function blockHasNonNestedCallMatch(
  block: ts.Block,
  pred: (call: ts.CallExpression) => boolean,
): boolean {
  return blockHasNonNestedNodeMatch(block, (node) => ts.isCallExpression(node) && pred(node));
}

export function isUnresolvedDotCatchCall(
  node: ts.CallExpression,
  auditContext: ExpectedErrorAuditContext,
): boolean {
  const member = getStaticPropertyAccess(node.expression);
  if (!member || member.name !== "catch") return false;
  const firstArg = node.arguments[0];
  if (!firstArg) return false;
  const handler = unwrapParensOnly(firstArg);
  if (ts.isIdentifier(handler)) {
    return INERT_DOT_CATCH_HANDLER_RE.test(handler.text);
  }
  if (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) return false;
  if (!ts.isBlock(handler.body) || handler.body.statements.length === 0) return false;
  const hasThrow = blockHasNonNestedNodeMatch(handler.body, (n) => ts.isThrowStatement(n));
  const hasRethrowHelper = blockHasNonNestedCallMatch(handler.body, isRethrowHelperCall);
  const hasDiagnosticRecorder = blockHasNonNestedCallMatch(
    handler.body,
    isDiagnosticRecorderCall,
  );
  const hasLog = blockHasNonNestedCallMatch(handler.body, isLoggingCallExpression);
  const hasExpectedError =
    auditContext.trustedNames.size > 0 &&
    blockHasNonNestedCallMatch(handler.body, (call) =>
      isValidExpectedErrorCall(call, auditContext),
    );
  const hasReturnValue = blockHasNonNestedNodeMatch(
    handler.body,
    (n) => ts.isReturnStatement(n) && n.expression !== undefined,
  );
  return (
    !hasThrow &&
    !hasRethrowHelper &&
    !hasDiagnosticRecorder &&
    !hasLog &&
    !hasExpectedError &&
    !hasReturnValue
  );
}

export function isUnhandledCatchClause(
  block: ts.Block,
  auditContext: ExpectedErrorAuditContext,
  hasOuterIntentionalFallback: boolean,
): boolean {
  if (block.statements.length === 0 || hasOuterIntentionalFallback) return false;
  const hasThrow = blockHasNonNestedNodeMatch(block, (n) => ts.isThrowStatement(n));
  if (hasThrow) return false;
  if (blockHasNonNestedCallMatch(block, isRethrowHelperCall)) return false;
  if (blockHasNonNestedCallMatch(block, isDiagnosticRecorderCall)) return false;
  const hasReturnValue = blockHasNonNestedNodeMatch(
    block,
    (n) => ts.isReturnStatement(n) && n.expression !== undefined,
  );
  if (hasReturnValue) return false;
  if (blockHasNonNestedCallMatch(block, isLoggingCallExpression)) return false;
  if (
    auditContext.trustedNames.size > 0 &&
    blockHasNonNestedCallMatch(block, (call) => isValidExpectedErrorCall(call, auditContext))
  ) {
    return false;
  }
  return true;
}
