import * as ts from "typescript";

export const RN_MOTION_TARGET_DIRS = [
  "apps/mobile/app",
  "apps/mobile/src",
] as const;

export interface RnMotionViolation {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly detail: string;
}

const RN_ANIMATED_DRIVER_METHODS = new Set(["timing", "spring"]);
const REDUCED_MOTION_GUARD_RE =
  /\b(?:reducedMotion|reduceMotion|effectiveReducedMotion|systemReduceMotion|prefersReducedMotion|isReduceMotionEnabled)\b/i;
const NEGATED_GUARD_RE = /!|\bfalse\b|!==\s*true|!=\s*true/i;

const RN_LAYOUT_DRIVER_COMMENT_RE =
  /^rn-layout-driver:\s*(?:layout|width|height|flex|padding|margin|border|color|backgroundColor|shadow|elevation|fontSize|lineHeight)\b/;

function hasMeaningfulCommentText(rawComment: string): boolean {
  const cleaned = rawComment
    .replace(/^\/\//, "")
    .replace(/^\/\*/, "")
    .replace(/\*\/$/, "")
    .replace(/^\s*\*\s?/gm, "")
    .trim();
  return RN_LAYOUT_DRIVER_COMMENT_RE.test(cleaned);
}

function hasMeaningfulCommentRanges(
  raw: string,
  ranges: readonly ts.CommentRange[] | undefined,
): boolean {
  if (!ranges || ranges.length === 0) return false;
  return ranges.some((range) => hasMeaningfulCommentText(raw.slice(range.pos, range.end)));
}

function hasSameLineTrailingComment(raw: string, pos: number): boolean {
  const lineEndIdx = raw.indexOf("\n", pos);
  const tail = lineEndIdx === -1 ? raw.slice(pos) : raw.slice(pos, lineEndIdx);
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, tail);
  while (true) {
    const token = scanner.scan();
    if (token === ts.SyntaxKind.EndOfFileToken) break;
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      if (hasMeaningfulCommentText(scanner.getTokenText())) {
        return true;
      }
    }
  }
  return false;
}

function findEnclosingStatement(node: ts.Node): ts.Statement | null {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isStatement(cur) && !ts.isBlock(cur)) {
      return cur;
    }
    cur = cur.parent;
  }
  return null;
}

function hasLayoutAnimationComment(
  raw: string,
  prop: ts.ObjectLiteralElementLike,
  callNode: ts.CallExpression,
): boolean {
  if (hasMeaningfulCommentRanges(raw, ts.getLeadingCommentRanges(raw, prop.getFullStart()))) {
    return true;
  }
  if (hasSameLineTrailingComment(raw, prop.getEnd())) {
    return true;
  }
  if (hasMeaningfulCommentRanges(raw, ts.getLeadingCommentRanges(raw, callNode.getFullStart()))) {
    return true;
  }
  const stmt = findEnclosingStatement(callNode);
  if (stmt && hasMeaningfulCommentRanges(raw, ts.getLeadingCommentRanges(raw, stmt.getFullStart()))) {
    return true;
  }
  return false;
}

function getPropertyKeyName(prop: ts.ObjectLiteralElementLike): string | null {
  if (ts.isShorthandPropertyAssignment(prop)) {
    return prop.name.text;
  }
  if (ts.isPropertyAssignment(prop)) {
    if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) {
      return prop.name.text;
    }
  }
  return null;
}

function findUseNativeDriverProperty(
  config: ts.ObjectLiteralExpression,
): ts.ObjectLiteralElementLike | null {
  for (const prop of config.properties) {
    if (getPropertyKeyName(prop) === "useNativeDriver") {
      return prop;
    }
  }
  return null;
}

function statementAlwaysReturns(stmt: ts.Statement): boolean {
  if (ts.isReturnStatement(stmt)) return true;
  if (ts.isBlock(stmt)) {
    return stmt.statements.some((inner) => ts.isReturnStatement(inner));
  }
  return false;
}

function blockHasEarlyReducedMotionReturn(
  block: ts.Block,
  containingChild: ts.Node,
  sourceFile: ts.SourceFile,
): boolean {
  for (const stmt of block.statements) {
    if (stmt === containingChild || (stmt.pos <= containingChild.pos && containingChild.end <= stmt.end)) {
      break;
    }
    if (!ts.isIfStatement(stmt)) continue;
    const condText = stmt.expression.getText(sourceFile);
    if (REDUCED_MOTION_GUARD_RE.test(condText) && statementAlwaysReturns(stmt.thenStatement)) {
      return true;
    }
  }
  return false;
}

function isFunctionBoundary(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

function isInsideReducedMotionGuard(
  callNode: ts.CallExpression,
  sourceFile: ts.SourceFile,
): boolean {
  let child: ts.Node = callNode;
  let cur: ts.Node | undefined = callNode.parent;

  while (cur) {
    if (ts.isIfStatement(cur)) {
      const condText = cur.expression.getText(sourceFile);
      if (REDUCED_MOTION_GUARD_RE.test(condText)) {
        if (child === cur.elseStatement) return true;
        if (child === cur.thenStatement && NEGATED_GUARD_RE.test(condText)) return true;
      }
    } else if (ts.isConditionalExpression(cur)) {
      const condText = cur.condition.getText(sourceFile);
      if (REDUCED_MOTION_GUARD_RE.test(condText)) {
        if (child === cur.whenFalse) return true;
        if (child === cur.whenTrue && NEGATED_GUARD_RE.test(condText)) return true;
      }
    } else if (ts.isBinaryExpression(cur) && child === cur.right) {
      const leftText = cur.left.getText(sourceFile);
      if (REDUCED_MOTION_GUARD_RE.test(leftText)) {
        if (cur.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && NEGATED_GUARD_RE.test(leftText)) {
          return true;
        }
        if (cur.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
          return true;
        }
      }
    } else if (ts.isBlock(cur)) {
      if (blockHasEarlyReducedMotionReturn(cur, child, sourceFile)) {
        return true;
      }
    } else if (isFunctionBoundary(cur)) {
      break;
    }

    child = cur;
    cur = cur.parent;
  }

  return false;
}

/**
 * Audits a single React Native TypeScript/TSX module for:
 * 1. Explicit `useNativeDriver` on `Animated.timing` / `Animated.spring` (and explanatory comment when `false`).
 * 2. Reduced-motion guards wrapping `LayoutAnimation.configureNext`.
 */
export function auditReactNativeMotionSource(
  relFile: string,
  raw: string,
  violations: RnMotionViolation[],
): void {
  const sourceFile = ts.createSourceFile(relFile, raw, ts.ScriptTarget.Latest, true);

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const target = node.expression.expression;
      const methodName = node.expression.name.text;

      if (ts.isIdentifier(target) && target.text === "Animated" && RN_ANIMATED_DRIVER_METHODS.has(methodName)) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        const configArg = node.arguments[1];
        if (!configArg || !ts.isObjectLiteralExpression(configArg)) {
          violations.push({
            file: relFile,
            line,
            rule: "rn-animated-use-native-driver",
            detail: `Animated.${methodName}() must pass an explicit config object with useNativeDriver.`,
          });
        } else {
          const driverProp = findUseNativeDriverProperty(configArg);
          if (!driverProp) {
            violations.push({
              file: relFile,
              line,
              rule: "rn-animated-use-native-driver",
              detail: `Animated.${methodName}() is missing explicit useNativeDriver (set useNativeDriver: true, or useNativeDriver: false with a comment explaining layout animation).`,
            });
          } else if (
            ts.isPropertyAssignment(driverProp) &&
            driverProp.initializer.kind === ts.SyntaxKind.FalseKeyword &&
            !hasLayoutAnimationComment(raw, driverProp, node)
          ) {
            violations.push({
              file: relFile,
              line,
              rule: "rn-animated-native-driver-false-comment",
              detail: `Animated.${methodName}() sets useNativeDriver: false without a comment explaining why layout animation cannot use the native driver.`,
            });
          }
        }
      } else if (
        ts.isIdentifier(target) &&
        target.text === "LayoutAnimation" &&
        methodName === "configureNext"
      ) {
        if (!isInsideReducedMotionGuard(node, sourceFile)) {
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
          violations.push({
            file: relFile,
            line,
            rule: "rn-layout-animation-reduced-motion",
            detail:
              "LayoutAnimation.configureNext() must be inside a reduced-motion-checked wrapper (e.g. if (reducedMotion) return; or if (!theme.effectiveReducedMotion) { ... }).",
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
}
