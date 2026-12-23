/**
 * Shared logging and catch-clause classification helpers used by both
 * `scripts/lib/code-health-report.ts` and `scripts/lib/code-smell-metrics.ts`.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import * as ts from "typescript";
import { isIdentifierShadowedBefore, isValidExpectedErrorCall, type ExpectedErrorAuditContext } from "./expected-error-audit.ts";

const CONSOLE_LOG_METHODS: ReadonlySet<string> = new Set(["log", "warn", "error", "info", "debug"]);
/** Only canonical log methods count as logging; rejects `logger.noop()` or arbitrary members. */
const LOGGER_METHODS: ReadonlySet<string> = new Set(["warn", "error", "info", "debug", "fatal"]);
const INERT_DOT_CATCH_HANDLER_RE = /^(?:noop|ignore|swallow|empty)/i;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CANONICAL_SCOPE_GUARD_PATH = "apps/server/src/services/scope-guard.ts";
const SCOPE_GUARD_TARGET_RE = /^apps\/server\/src\/services\/scope-guard(?:\.[cm]?[jt]s)?$/;
const ENGINE_TYPES_PATH = "packages/sync-engine/src/core/engine-types.ts";
const ENGINE_TYPES_TARGET_RE = /^packages\/sync-engine\/src\/core\/engine-types(?:\.[cm]?[jt]s)?$/;
const ENGINE_LIFECYCLE_PATH = "packages/sync-engine/src/core/engine-lifecycle.ts";
const ENGINE_LIFECYCLE_TARGET_RE = /^packages\/sync-engine\/src\/core\/engine-lifecycle(?:\.[cm]?[jt]s)?$/;
const RETHROW_HELPER_NAME = "rethrowAsResourceNotFound";
const ENGINE_RUNTIME_CONTEXT_TYPE_NAME = "EngineRuntimeContext";
const CREATE_ENGINE_CONTEXT_NAME = "createEngineContext";
const RECORD_DIAGNOSTIC_METHOD = "recordDiagnostic";
const ASSIGNMENT_OPERATOR_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

export interface CatchAuditOptions {
  readonly filePath?: string | undefined;
  readonly repoRoot?: string | undefined;
}
export interface CatchAuditContext {
  readonly relPath: string;
  readonly rethrowTrustedNames: ReadonlySet<string>;
  readonly rethrowImportedNamespaces: ReadonlySet<string>;
  readonly canRecordDiagnostic: boolean;
  readonly engineRuntimeContextTypeNames: ReadonlySet<string>;
  readonly createEngineContextTrustedNames: ReadonlySet<string>;
  readonly createEngineContextImportedNamespaces: ReadonlySet<string>;
}
interface CanonicalBindings {
  readonly trustedNames: ReadonlySet<string>;
  readonly importedNamespaces: ReadonlySet<string>;
}
interface ParsedImportEntry {
  readonly localName: string;
  readonly importedName?: string | undefined;
  readonly isNamespace?: boolean | undefined;
  readonly isTypeOnly: boolean;
  readonly specifier: string;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_BINDINGS: CanonicalBindings = { trustedNames: EMPTY_SET, importedNamespaces: EMPTY_SET };
const canonicalModuleCache = new Map<string, { readonly text: string; readonly valid: boolean }>();

function normalizeRelPath(options?: CatchAuditOptions): string {
  if (!options?.filePath) return "";
  const raw = options.repoRoot && isAbsolute(options.filePath)
    ? relative(options.repoRoot, options.filePath)
    : options.filePath;
  return raw.replaceAll("\\", "/");
}

function resolveRelativeTarget(specifier: string, options?: CatchAuditOptions): string | null {
  if ((!specifier.startsWith("./") && !specifier.startsWith("../")) || !options?.filePath || !options.repoRoot) {
    return null;
  }
  const absFile = isAbsolute(options.filePath) ? options.filePath : resolve(options.repoRoot, options.filePath);
  return relative(options.repoRoot, resolve(dirname(absFile), specifier)).replaceAll("\\", "/");
}

function hasModifier(node: ts.HasModifiers, kind: ts.SyntaxKind): boolean {
  return ts.getModifiers(node)?.some((mod) => mod.kind === kind) ?? false;
}

function sourceExportsFunction(
  sourceFile: ts.SourceFile,
  exportName: string,
  requireNever: boolean,
): boolean {
  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === exportName && hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      return !requireNever || stmt.type?.kind === ts.SyntaxKind.NeverKeyword;
    }
    if (ts.isVariableStatement(stmt) && hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.name.text !== exportName || !decl.initializer) continue;
        const init = requireNever ? unwrapTsExprNode(decl.initializer) : unwrapParensOnly(decl.initializer);
        if (!ts.isArrowFunction(init) && !ts.isFunctionExpression(init)) return false;
        return !requireNever || init.type?.kind === ts.SyntaxKind.NeverKeyword;
      }
    }
  }
  return false;
}

function isCanonicalModuleValid(
  repoRoot: string,
  canonicalPath: string,
  exportName: string,
  validator: (sf: ts.SourceFile) => boolean,
): boolean {
  const absPath = resolve(repoRoot, canonicalPath);
  if (!existsSync(absPath)) return false;
  const text = readFileSync(absPath, "utf8");
  const cacheKey = `${absPath}\0${exportName}`;
  const cached = canonicalModuleCache.get(cacheKey);
  if (cached && cached.text === text) return cached.valid;
  const sf = ts.createSourceFile(absPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const valid = validator(sf);
  canonicalModuleCache.set(cacheKey, { text, valid });
  return valid;
}

function collectLocalTypeDeclarations(sourceFile: ts.SourceFile): Set<string> {
  const declared = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) &&
      node.name
    ) {
      declared.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return declared;
}

function collectAllImportEntries(sourceFile: ts.SourceFile): ParsedImportEntry[] {
  const entries: ParsedImportEntry[] = [];
  for (const stmt of sourceFile.statements) {
    if (ts.isImportEqualsDeclaration(stmt)) {
      entries.push({ localName: stmt.name.text, isTypeOnly: stmt.isTypeOnly, specifier: "" });
      continue;
    }
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    const specifier = ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : "";
    const clauseTypeOnly = stmt.importClause.isTypeOnly;
    if (stmt.importClause.name) {
      entries.push({ localName: stmt.importClause.name.text, isTypeOnly: clauseTypeOnly, specifier });
    }
    const bindings = stmt.importClause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      entries.push({ localName: bindings.name.text, isNamespace: true, isTypeOnly: clauseTypeOnly, specifier });
    } else {
      for (const el of bindings.elements) {
        entries.push({
          localName: el.name.text,
          importedName: el.propertyName ? el.propertyName.text : el.name.text,
          isTypeOnly: clauseTypeOnly || el.isTypeOnly,
          specifier,
        });
      }
    }
  }
  return entries;
}

function collectCanonicalBindings(
  sourceFile: ts.SourceFile,
  relPath: string,
  entries: readonly ParsedImportEntry[],
  valueCounts: ReadonlyMap<string, number>,
  allowed: boolean,
  canonicalPath: string,
  targetRe: RegExp,
  exportName: string,
  requireNever: boolean,
  options?: CatchAuditOptions,
): CanonicalBindings {
  if (!allowed || !options?.repoRoot) return EMPTY_BINDINGS;
  const validator = (sf: ts.SourceFile): boolean => sourceExportsFunction(sf, exportName, requireNever);
  if (relPath === canonicalPath) {
    return validator(sourceFile)
      ? { trustedNames: new Set([exportName]), importedNamespaces: EMPTY_SET }
      : EMPTY_BINDINGS;
  }
  const trustedNames = new Set<string>();
  const importedNamespaces = new Set<string>();
  let needsCheck = false;
  for (const entry of entries) {
    if (entry.isTypeOnly || (valueCounts.get(entry.localName) ?? 0) > 1) continue;
    const relTarget = resolveRelativeTarget(entry.specifier, options);
    if (!relTarget || !targetRe.test(relTarget)) continue;
    if (entry.isNamespace) {
      importedNamespaces.add(entry.localName);
      needsCheck = true;
    } else if (entry.importedName === exportName) {
      trustedNames.add(entry.localName);
      needsCheck = true;
    }
  }
  return needsCheck && isCanonicalModuleValid(options.repoRoot, canonicalPath, exportName, validator)
    ? { trustedNames, importedNamespaces }
    : EMPTY_BINDINGS;
}

export function collectCatchAuditContext(sourceFile: ts.SourceFile, options?: CatchAuditOptions): CatchAuditContext {
  const relPath = normalizeRelPath(options);
  const entries = collectAllImportEntries(sourceFile);
  const valueCounts = new Map<string, number>();
  const allCounts = new Map<string, number>();
  for (const entry of entries) {
    allCounts.set(entry.localName, (allCounts.get(entry.localName) ?? 0) + 1);
    if (!entry.isTypeOnly) valueCounts.set(entry.localName, (valueCounts.get(entry.localName) ?? 0) + 1);
  }
  const localTypeDecls = collectLocalTypeDeclarations(sourceFile);
  const rethrow = collectCanonicalBindings(
    sourceFile, relPath, entries, valueCounts,
    relPath.startsWith("apps/server/src/"), CANONICAL_SCOPE_GUARD_PATH, SCOPE_GUARD_TARGET_RE, RETHROW_HELPER_NAME, true, options,
  );
  const canRecordDiagnostic = relPath.startsWith("packages/sync-engine/src/core/") && !TEST_FILE_RE.test(relPath);
  const engineRuntimeContextTypeNames = new Set<string>();
  if (canRecordDiagnostic) {
    for (const entry of entries) {
      if (entry.importedName !== ENGINE_RUNTIME_CONTEXT_TYPE_NAME) continue;
      if ((allCounts.get(entry.localName) ?? 0) > 1 || localTypeDecls.has(entry.localName)) continue;
      const relTarget = resolveRelativeTarget(entry.specifier, options);
      if (relTarget && ENGINE_TYPES_TARGET_RE.test(relTarget)) engineRuntimeContextTypeNames.add(entry.localName);
    }
    if (relPath === ENGINE_TYPES_PATH) engineRuntimeContextTypeNames.add(ENGINE_RUNTIME_CONTEXT_TYPE_NAME);
  }
  const factory = collectCanonicalBindings(
    sourceFile, relPath, entries, valueCounts,
    canRecordDiagnostic, ENGINE_LIFECYCLE_PATH, ENGINE_LIFECYCLE_TARGET_RE, CREATE_ENGINE_CONTEXT_NAME, false, options,
  );
  return {
    relPath,
    rethrowTrustedNames: rethrow.trustedNames,
    rethrowImportedNamespaces: rethrow.importedNamespaces,
    canRecordDiagnostic,
    engineRuntimeContextTypeNames,
    createEngineContextTrustedNames: factory.trustedNames,
    createEngineContextImportedNamespaces: factory.importedNamespaces,
  };
}

function bindingContainsName(name: ts.BindingName, target: string): boolean {
  return ts.isIdentifier(name)
    ? name.text === target
    : name.elements.some((el) => ts.isBindingElement(el) && bindingContainsName(el.name, target));
}

function findBlockDeclarationForName(container: ts.Node, target: string): ts.Node | null {
  let statements: readonly ts.Statement[] | undefined;
  if (ts.isBlock(container) || ts.isModuleBlock(container) || ts.isSourceFile(container)) {
    statements = container.statements;
  } else if (ts.isCaseBlock(container)) {
    statements = container.clauses.flatMap((clause) => clause.statements);
  }
  if (!statements) return null;
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0) {
      const hit = stmt.declarationList.declarations.find((decl) => bindingContainsName(decl.name, target));
      if (hit) return hit;
    }
    if (
      (ts.isClassDeclaration(stmt) || ts.isFunctionDeclaration(stmt) || ts.isEnumDeclaration(stmt) || ts.isImportEqualsDeclaration(stmt)) &&
      stmt.name?.text === target
    ) {
      return stmt;
    }
  }
  return null;
}

function hasHoistedValueBinding(scopeNode: ts.Node, target: string): boolean {
  let found = false;
  const visit = (curr: ts.Node): void => {
    if (found) return;
    if (curr !== scopeNode && isFunctionBoundary(curr)) {
      if (ts.isFunctionDeclaration(curr) && curr.name?.text === target) found = true;
      return;
    }
    if (ts.isFunctionDeclaration(curr) && curr.name?.text === target) found = true;
    else if (
      ts.isVariableDeclarationList(curr) &&
      (curr.flags & ts.NodeFlags.BlockScoped) === 0 &&
      curr.declarations.some((decl) => bindingContainsName(decl.name, target))
    ) {
      found = true;
    }
    if (!found) ts.forEachChild(curr, visit);
  };
  ts.forEachChild(scopeNode, visit);
  return found;
}

function findInnermostValueDeclaration(node: ts.Node, target: string): ts.Node | null {
  for (let curr: ts.Node | undefined = node.parent; curr; curr = curr.parent) {
    if (ts.isCatchClause(curr) && curr.variableDeclaration && bindingContainsName(curr.variableDeclaration.name, target)) {
      return curr.variableDeclaration;
    }
    if (ts.isForStatement(curr) || ts.isForInStatement(curr) || ts.isForOfStatement(curr)) {
      const init = curr.initializer;
      if (init && ts.isVariableDeclarationList(init) && init.declarations.some((d) => bindingContainsName(d.name, target))) {
        return init;
      }
    }
    const blockDecl = findBlockDeclarationForName(curr, target);
    if (blockDecl) return blockDecl;
    if (isFunctionBoundary(curr)) {
      const fn = curr as ts.FunctionLikeDeclarationBase;
      if (fn.body && hasHoistedValueBinding(fn.body, target)) return null;
      const param = fn.parameters.find((p) => bindingContainsName(p.name, target));
      if (param) return param;
      if ((ts.isFunctionExpression(curr) || ts.isFunctionDeclaration(curr)) && curr.name?.text === target) return curr;
    }
    if (ts.isClassStaticBlockDeclaration(curr) && hasHoistedValueBinding(curr.body, target)) return null;
    if ((ts.isSourceFile(curr) || ts.isModuleBlock(curr)) && hasHoistedValueBinding(curr, target)) return null;
  }
  return null;
}

function collectEnclosingTypeParameterNames(node: ts.Node): Set<string> {
  const names = new Set<string>();
  for (let curr: ts.Node | undefined = node; curr; curr = curr.parent) {
    if (
      (ts.isFunctionDeclaration(curr) ||
        ts.isFunctionExpression(curr) ||
        ts.isArrowFunction(curr) ||
        ts.isMethodDeclaration(curr) ||
        ts.isClassDeclaration(curr) ||
        ts.isClassExpression(curr) ||
        ts.isInterfaceDeclaration(curr) ||
        ts.isTypeAliasDeclaration(curr)) &&
      curr.typeParameters
    ) {
      for (const tp of curr.typeParameters) names.add(tp.name.text);
    }
  }
  return names;
}

function isTypeRefToTrusted(
  typeNode: ts.TypeNode | undefined,
  trustedNames: ReadonlySet<string>,
  contextNode: ts.Node,
): boolean {
  if (!typeNode || trustedNames.size === 0) return false;
  let curr: ts.TypeNode = typeNode;
  while (ts.isParenthesizedTypeNode(curr)) curr = curr.type;
  if (!ts.isTypeReferenceNode(curr) || !ts.isIdentifier(curr.typeName)) return false;
  if (curr.typeArguments && curr.typeArguments.length > 0) return false;
  return trustedNames.has(curr.typeName.text) && !collectEnclosingTypeParameterNames(contextNode).has(curr.typeName.text);
}

function getStaticMemberName(name: ts.PropertyName): string | null {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name) ? name.text : null;
}

function unwrapWriteTarget(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (
    ts.isParenthesizedExpression(curr) ||
    ts.isAsExpression(curr) ||
    ts.isSatisfiesExpression(curr) ||
    ts.isNonNullExpression(curr) ||
    ts.isTypeAssertionExpression(curr)
  ) {
    curr = curr.expression;
  }
  return curr;
}

function readMemberAccess(
  expr: ts.Expression,
  unwrap: (e: ts.Expression) => ts.Expression,
  rejectOptional: boolean,
): { readonly target: ts.Expression; readonly name: string } | null {
  const unwrapped = unwrap(expr);
  if (ts.isPropertyAccessExpression(unwrapped) && (!rejectOptional || !unwrapped.questionDotToken)) {
    return { target: unwrap(unwrapped.expression), name: unwrapped.name.text };
  }
  if (
    ts.isElementAccessExpression(unwrapped) &&
    (!rejectOptional || !unwrapped.questionDotToken) &&
    (ts.isStringLiteral(unwrapped.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(unwrapped.argumentExpression))
  ) {
    return { target: unwrap(unwrapped.expression), name: unwrapped.argumentExpression.text };
  }
  return null;
}

function getThisPropNameForWrite(expr: ts.Expression): string | null {
  const member = readMemberAccess(expr, unwrapWriteTarget, false);
  return member && member.target.kind === ts.SyntaxKind.ThisKeyword ? member.name : null;
}

function lhsContainsThisProp(expr: ts.Expression, propName: string): boolean {
  const unwrapped = unwrapWriteTarget(expr);
  if (getThisPropNameForWrite(unwrapped) === propName) return true;
  if (ts.isObjectLiteralExpression(unwrapped)) {
    return unwrapped.properties.some((prop) =>
      ts.isPropertyAssignment(prop)
        ? lhsContainsThisProp(prop.initializer, propName)
        : ts.isSpreadAssignment(prop) && lhsContainsThisProp(prop.expression, propName),
    );
  }
  if (ts.isArrayLiteralExpression(unwrapped)) {
    return unwrapped.elements.some((el) =>
      lhsContainsThisProp(ts.isSpreadElement(el) ? el.expression : el, propName),
    );
  }
  return ts.isBinaryExpression(unwrapped) && unwrapped.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ? lhsContainsThisProp(unwrapped.left, propName)
    : false;
}

function isDiagnosticCallResultHandled(call: ts.CallExpression): boolean {
  let curr: ts.Node = call;
  while (curr.parent && ts.isParenthesizedExpression(curr.parent)) curr = curr.parent;
  const parent = curr.parent;
  if (!parent) return false;
  if (ts.isAwaitExpression(parent) || ts.isVoidExpression(parent) || ts.isReturnStatement(parent)) return true;
  if (ts.isArrowFunction(parent) && parent.body === curr) return true;
  return (
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === curr &&
    parent.name.text === "catch" &&
    parent.parent !== undefined &&
    ts.isCallExpression(parent.parent)
  );
}

function lhsContainsIdentifier(expr: ts.Expression, name: string): boolean {
  const unwrapped = unwrapWriteTarget(expr);
  if (ts.isIdentifier(unwrapped)) return unwrapped.text === name;
  if (ts.isArrayLiteralExpression(unwrapped)) {
    return unwrapped.elements.some((el) => {
      if (ts.isOmittedExpression(el)) return false;
      let target: ts.Expression = el;
      if (ts.isSpreadElement(el)) target = el.expression;
      else if (ts.isBinaryExpression(el)) target = el.left;
      return lhsContainsIdentifier(target, name);
    });
  }
  if (ts.isObjectLiteralExpression(unwrapped)) {
    return unwrapped.properties.some((prop) => {
      if (ts.isShorthandPropertyAssignment(prop)) return prop.name.text === name;
      if (ts.isSpreadAssignment(prop)) return lhsContainsIdentifier(prop.expression, name);
      if (ts.isPropertyAssignment(prop)) {
        const init = ts.isBinaryExpression(prop.initializer) ? prop.initializer.left : prop.initializer;
        return lhsContainsIdentifier(init, name);
      }
      return false;
    });
  }
  return false;
}

function getFunctionLikeOwner(node: ts.Node): ts.FunctionLikeDeclarationBase | undefined {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    return node;
  }
  return undefined;
}

function isParameterMutatedInOwner(param: ts.ParameterDeclaration, paramName: string): boolean {
  const owner = getFunctionLikeOwner(param.parent);
  if (!owner) return false;
  let mutated = false;
  const visit = (curr: ts.Node): void => {
    if (mutated) return;
    if (ts.isBinaryExpression(curr) && ASSIGNMENT_OPERATOR_KINDS.has(curr.operatorToken.kind)) {
      if (lhsContainsIdentifier(curr.left, paramName)) {
        mutated = true;
        return;
      }
    } else if (
      (ts.isPrefixUnaryExpression(curr) || ts.isPostfixUnaryExpression(curr)) &&
      (curr.operator === ts.SyntaxKind.PlusPlusToken || curr.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      if (lhsContainsIdentifier(curr.operand, paramName)) {
        mutated = true;
        return;
      }
    } else if (
      (ts.isForInStatement(curr) || ts.isForOfStatement(curr)) &&
      !ts.isVariableDeclarationList(curr.initializer) &&
      lhsContainsIdentifier(curr.initializer, paramName)
    ) {
      mutated = true;
      return;
    }
    ts.forEachChild(curr, visit);
  };
  for (const sibling of owner.parameters) {
    if (sibling.initializer) visit(sibling.initializer);
    if (mutated) return true;
  }
  if (owner.body) visit(owner.body);
  return mutated;
}

function isTrustedEngineContextParameter(decl: ts.ParameterDeclaration, ctx: CatchAuditContext): boolean {
  return (
    ts.isIdentifier(decl.name) &&
    decl.initializer === undefined &&
    isTypeRefToTrusted(decl.type, ctx.engineRuntimeContextTypeNames, decl) &&
    !isParameterMutatedInOwner(decl, decl.name.text)
  );
}

/** Strictly accepts only parenthesized direct `createEngineContext(...)` calls or immutable typed ctor params. */
function isTrustedEngineContextExpr(
  expr: ts.Expression,
  ctor: ts.ConstructorDeclaration | undefined,
  ctx: CatchAuditContext,
): boolean {
  const unwrapped = unwrapParensOnly(expr);
  if (ts.isCallExpression(unwrapped) && !unwrapped.questionDotToken) {
    const callee = unwrapParensOnly(unwrapped.expression);
    if (ts.isIdentifier(callee)) {
      return ctx.createEngineContextTrustedNames.has(callee.text) && !isIdentifierShadowedBefore(unwrapped, callee.text);
    }
    const member = readMemberAccess(callee, unwrapParensOnly, true);
    return (
      member !== null &&
      member.name === CREATE_ENGINE_CONTEXT_NAME &&
      ts.isIdentifier(member.target) &&
      ctx.createEngineContextImportedNamespaces.has(member.target.text) &&
      !isIdentifierShadowedBefore(unwrapped, member.target.text)
    );
  }
  if (ctor && ts.isIdentifier(unwrapped)) {
    const decl = findInnermostValueDeclaration(unwrapped, unwrapped.text);
    return (
      decl !== null &&
      ts.isParameter(decl) &&
      decl.parent === ctor &&
      isTrustedEngineContextParameter(decl, ctx)
    );
  }
  return false;
}

function findEnclosingClassForThis(node: ts.Node): ts.ClassLikeDeclaration | null {
  for (let curr: ts.Node | undefined = node.parent; curr; curr = curr.parent) {
    if (ts.isFunctionDeclaration(curr) || ts.isFunctionExpression(curr) || ts.isClassStaticBlockDeclaration(curr)) {
      return null;
    }
    if (ts.isMethodDeclaration(curr) || ts.isGetAccessorDeclaration(curr) || ts.isSetAccessorDeclaration(curr)) {
      if (ts.isObjectLiteralExpression(curr.parent) || hasModifier(curr, ts.SyntaxKind.StaticKeyword)) {
        return null;
      }
    }
    if (ts.isPropertyDeclaration(curr) && hasModifier(curr, ts.SyntaxKind.StaticKeyword)) {
      return null;
    }
    if (ts.isClassDeclaration(curr) || ts.isClassExpression(curr)) return curr;
  }
  return null;
}

function isDirectlyInsideConstructorBody(node: ts.Node, ctor: ts.ConstructorDeclaration): boolean {
  for (let curr: ts.Node | undefined = node.parent; curr; curr = curr.parent) {
    if (curr === ctor.body) return true;
    if (isFunctionBoundary(curr) || ts.isClassDeclaration(curr) || ts.isClassExpression(curr)) return false;
  }
  return false;
}

function isOtherThisPropWrite(node: ts.Node, propName: string): boolean {
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return getThisPropNameForWrite(node.operand) === propName;
  }
  if (ts.isDeleteExpression(node)) return getThisPropNameForWrite(node.expression) === propName;
  return (
    (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
    !ts.isVariableDeclarationList(node.initializer) &&
    lhsContainsThisProp(node.initializer, propName)
  );
}

function isNestedThisScopeInClass(curr: ts.Node, cls: ts.ClassLikeDeclaration): boolean {
  if (curr === cls) return false;
  if (
    ts.isClassDeclaration(curr) ||
    ts.isClassExpression(curr) ||
    ts.isFunctionDeclaration(curr) ||
    ts.isFunctionExpression(curr) ||
    ts.isClassStaticBlockDeclaration(curr)
  ) {
    return true;
  }
  if (ts.isMethodDeclaration(curr) || ts.isGetAccessorDeclaration(curr) || ts.isSetAccessorDeclaration(curr)) {
    return ts.isObjectLiteralExpression(curr.parent) || (curr.parent === cls && hasModifier(curr, ts.SyntaxKind.StaticKeyword));
  }
  return ts.isPropertyDeclaration(curr) && curr.parent === cls && hasModifier(curr, ts.SyntaxKind.StaticKeyword);
}

function scanClassThisPropWrites(
  cls: ts.ClassLikeDeclaration,
  propName: string,
  ctor: ts.ConstructorDeclaration | undefined,
): { readonly ctorAssignRhs: ts.Expression[]; hasInvalidWrite: boolean } {
  const scan = { ctorAssignRhs: [] as ts.Expression[], hasInvalidWrite: false };
  const visit = (curr: ts.Node): void => {
    if (scan.hasInvalidWrite) return;
    if (isNestedThisScopeInClass(curr, cls)) return;
    // Reject any bare `this` escape (aliasing, `Object.assign(this, ...)`, `Reflect.set(this, ...)`, `(this as T).x`, `this["x"]`).
    if (curr.kind === ts.SyntaxKind.ThisKeyword) {
      const parent = curr.parent;
      if (!parent || !ts.isPropertyAccessExpression(parent) || parent.expression !== curr) {
        scan.hasInvalidWrite = true;
        return;
      }
    }
    if (ts.isBinaryExpression(curr) && ASSIGNMENT_OPERATOR_KINDS.has(curr.operatorToken.kind)) {
      if (curr.operatorToken.kind === ts.SyntaxKind.EqualsToken && getThisPropNameForWrite(curr.left) === propName) {
        if (ctor && isDirectlyInsideConstructorBody(curr, ctor)) scan.ctorAssignRhs.push(curr.right);
        else scan.hasInvalidWrite = true;
      } else if (lhsContainsThisProp(curr.left, propName)) {
        scan.hasInvalidWrite = true;
      }
    } else if (isOtherThisPropWrite(curr, propName)) {
      scan.hasInvalidWrite = true;
    }
    if (!scan.hasInvalidWrite) ts.forEachChild(curr, visit);
  };
  visit(cls);
  return scan;
}

function isVerifiedClassEngineContextProperty(
  call: ts.CallExpression,
  propName: string,
  ctx: CatchAuditContext,
): boolean {
  const cls = findEnclosingClassForThis(call);
  if (!cls) return false;
  const ctor = cls.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && m.body !== undefined);
  const propDecls = cls.members.filter(
    (m): m is ts.PropertyDeclaration =>
      ts.isPropertyDeclaration(m) && !hasModifier(m, ts.SyntaxKind.StaticKeyword) && getStaticMemberName(m.name) === propName,
  );
  const paramPropDecls = ctor
    ? ctor.parameters.filter((p) => ts.isParameterPropertyDeclaration(p, ctor) && ts.isIdentifier(p.name) && p.name.text === propName)
    : [];
  if (propDecls.length + paramPropDecls.length !== 1) return false;

  const decl = propDecls[0] ?? paramPropDecls[0];
  if (!decl || !hasModifier(decl, ts.SyntaxKind.ReadonlyKeyword)) return false;
  if (!isTypeRefToTrusted(decl.type, ctx.engineRuntimeContextTypeNames, decl)) return false;

  const writes = scanClassThisPropWrites(cls, propName, ctor);
  if (writes.hasInvalidWrite) return false;
  if (ts.isParameter(decl)) {
    return writes.ctorAssignRhs.length === 0 && isTrustedEngineContextParameter(decl, ctx);
  }
  if (decl.initializer) {
    return writes.ctorAssignRhs.length === 0 && isTrustedEngineContextExpr(decl.initializer, undefined, ctx);
  }
  return (
    ctor !== undefined &&
    writes.ctorAssignRhs.length > 0 &&
    writes.ctorAssignRhs.every((rhs) => isTrustedEngineContextExpr(rhs, ctor, ctx))
  );
}

function isVerifiedRethrowHelperCall(call: ts.CallExpression, ctx?: CatchAuditContext): boolean {
  if (!ctx || call.arguments.length < 1) return false;
  const callee = unwrapTsExprNode(call.expression);
  if (ts.isIdentifier(callee)) {
    return ctx.rethrowTrustedNames.has(callee.text) && !isIdentifierShadowedBefore(call, callee.text);
  }
  const member = getStaticPropertyAccess(callee);
  return (
    member !== null &&
    member.name === RETHROW_HELPER_NAME &&
    ts.isIdentifier(member.target) &&
    ctx.rethrowImportedNamespaces.has(member.target.text) &&
    !isIdentifierShadowedBefore(call, member.target.text)
  );
}

function isVerifiedRecordDiagnosticCall(call: ts.CallExpression, ctx?: CatchAuditContext): boolean {
  if (!ctx || !ctx.canRecordDiagnostic || ctx.engineRuntimeContextTypeNames.size === 0 || call.arguments.length < 3 || !isDiagnosticCallResultHandled(call)) {
    return false;
  }
  const member = readMemberAccess(call.expression, unwrapParensOnly, true);
  if (!member || member.name !== RECORD_DIAGNOSTIC_METHOD) return false;
  if (ts.isIdentifier(member.target)) {
    const decl = findInnermostValueDeclaration(call, member.target.text);
    return decl !== null && ts.isParameter(decl) && isTrustedEngineContextParameter(decl, ctx);
  }
  const targetMember = readMemberAccess(member.target, unwrapParensOnly, true);
  return targetMember !== null && targetMember.target.kind === ts.SyntaxKind.ThisKeyword
    ? isVerifiedClassEngineContextProperty(call, targetMember.name, ctx)
    : false;
}

export function unwrapTsExprNode(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (ts.isParenthesizedExpression(curr) || ts.isAsExpression(curr) || ts.isSatisfiesExpression(curr) || ts.isNonNullExpression(curr)) {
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

export function getStaticPropertyAccess(expr: ts.Expression): { readonly target: ts.Expression; readonly name: string } | null {
  return readMemberAccess(expr, unwrapTsExprNode, false);
}

export function isLoggingCallExpression(call: ts.CallExpression): boolean {
  const member = getStaticPropertyAccess(call.expression);
  if (!member) return false;
  if (ts.isIdentifier(member.target) && member.target.text === "console" && CONSOLE_LOG_METHODS.has(member.name)) return true;
  if (!LOGGER_METHODS.has(member.name)) return false;
  if (ts.isIdentifier(member.target) && member.target.text === "logger") return true;
  const targetMember = getStaticPropertyAccess(member.target);
  return targetMember !== null && targetMember.name === "logger";
}

function blockHasNonNestedNodeMatch(block: ts.Block, pred: (node: ts.Node) => boolean): boolean {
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

export function blockHasNonNestedCallMatch(block: ts.Block, pred: (call: ts.CallExpression) => boolean): boolean {
  return blockHasNonNestedNodeMatch(block, (node) => ts.isCallExpression(node) && pred(node));
}

function blockHandlesError(
  block: ts.Block,
  auditContext: ExpectedErrorAuditContext,
  catchAuditContext?: CatchAuditContext,
): boolean {
  if (blockHasNonNestedNodeMatch(block, (n) => ts.isThrowStatement(n))) return true;
  if (blockHasNonNestedCallMatch(block, (call) => isVerifiedRethrowHelperCall(call, catchAuditContext))) return true;
  if (blockHasNonNestedCallMatch(block, (call) => isVerifiedRecordDiagnosticCall(call, catchAuditContext))) return true;
  if (blockHasNonNestedNodeMatch(block, (n) => ts.isReturnStatement(n) && n.expression !== undefined)) return true;
  if (blockHasNonNestedCallMatch(block, isLoggingCallExpression)) return true;
  return (
    auditContext.trustedNames.size > 0 &&
    blockHasNonNestedCallMatch(block, (call) => isValidExpectedErrorCall(call, auditContext))
  );
}

export function isUnresolvedDotCatchCall(
  node: ts.CallExpression,
  auditContext: ExpectedErrorAuditContext,
  catchAuditContext?: CatchAuditContext,
): boolean {
  const member = getStaticPropertyAccess(node.expression);
  if (!member || member.name !== "catch" || !node.arguments[0]) return false;
  const handler = unwrapParensOnly(node.arguments[0]);
  if (ts.isIdentifier(handler)) return INERT_DOT_CATCH_HANDLER_RE.test(handler.text);
  if (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) return false;
  if (!ts.isBlock(handler.body) || handler.body.statements.length === 0) return false;
  return !blockHandlesError(handler.body, auditContext, catchAuditContext);
}

export function isUnhandledCatchClause(
  block: ts.Block,
  auditContext: ExpectedErrorAuditContext,
  hasOuterIntentionalFallback: boolean,
  catchAuditContext?: CatchAuditContext,
): boolean {
  if (block.statements.length === 0 || hasOuterIntentionalFallback) return false;
  return !blockHandlesError(block, auditContext, catchAuditContext);
}
