import { dirname, isAbsolute, relative, resolve } from "node:path";
import * as ts from "typescript";

const EXPECTED_ERROR_HELPER_NAME = "ignoreExpectedError";
const EXPECTED_ERROR_REASON_SET_NAME = "EXPECTED_ERROR_REASON_CODES";

/** Closed reason-code set mirrored from `ExpectedErrorReasonCode` in `packages/core/src/errors.ts`. */
export const EXPECTED_ERROR_REASON_CODES: ReadonlySet<string> = new Set<string>([
  "storage_unavailable",
  "storage_quota",
  "abort_cancelled",
  "not_found",
  "parse_invalid",
  "unsupported_platform",
  "stream_closed",
  "network_offline",
  "cleanup_best_effort",
  "optimistic_secondary",
]);

function toReasonConstantKey(value: string): string {
  const normalized = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  const parts = normalized.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (parts.length === 0) return value;
  const key = parts
    .map((part) => {
      if (/^\d+$/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join("");
  return /^\d/.test(key) ? `V${key}` : key;
}

const EXPECTED_ERROR_REASON_BY_KEY: ReadonlyMap<string, string> = new Map(
  [...EXPECTED_ERROR_REASON_CODES].map((code) => [toReasonConstantKey(code), code]),
);

const TRUSTED_RELATIVE_TARGET_RE =
  /^packages\/core\/src\/(?:errors|index)(?:\.[cm]?[jt]s)?$|^packages\/core\/src$/;

export interface ExpectedErrorAuditOptions {
  readonly filePath?: string | undefined;
  readonly repoRoot?: string | undefined;
}

export interface ExpectedErrorScopedBinding {
  readonly name: string;
  readonly scopeNode: ts.Node;
}

export interface ExpectedErrorAuditContext {
  readonly trustedNames: ReadonlySet<string>;
  readonly trustedReasonCodeNames?: ReadonlySet<string> | undefined;
  readonly importedHelperAliases: ReadonlySet<string>;
  readonly importedNamespaces: ReadonlySet<string>;
  readonly localHelperAliases: readonly ExpectedErrorScopedBinding[];
  readonly localNamespaceAliases: readonly ExpectedErrorScopedBinding[];
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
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

function getStaticMemberAccess(
  expr: ts.Expression,
): { readonly target: ts.Expression; readonly name: string } | null {
  const u = unwrapExpr(expr);
  if (ts.isPropertyAccessExpression(u)) {
    return { target: unwrapExpr(u.expression), name: u.name.text };
  }
  if (
    ts.isElementAccessExpression(u) &&
    (ts.isStringLiteral(u.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(u.argumentExpression))
  ) {
    return { target: unwrapExpr(u.expression), name: u.argumentExpression.text };
  }
  return null;
}

function isFunctionScope(node: ts.Node): boolean {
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

function isTrustedExpectedErrorModuleSpecifier(
  specifier: string,
  options?: ExpectedErrorAuditOptions,
): boolean {
  if (
    specifier === "@inkade/core" ||
    specifier === "@inkade/core/pure" ||
    specifier === "@inkade/core/worker-safe" ||
    specifier === "@inkade/core/clipper-lite"
  ) {
    return true;
  }
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return false;
  if (!options?.filePath || !options.repoRoot) return false;
  const absCurrentFile = isAbsolute(options.filePath)
    ? options.filePath
    : resolve(options.repoRoot, options.filePath);
  const absTarget = resolve(dirname(absCurrentFile), specifier);
  const relTarget = relative(options.repoRoot, absTarget).replace(/\\/g, "/");
  return TRUSTED_RELATIVE_TARGET_RE.test(relTarget);
}

interface ImportBindingEntry {
  readonly localName: string;
  readonly importedName?: string | undefined;
  readonly isNamespace?: boolean | undefined;
  readonly isFromTrusted: boolean;
}

function collectValueImportBindings(
  sourceFile: ts.SourceFile,
  options?: ExpectedErrorAuditOptions,
): ImportBindingEntry[] {
  const entries: ImportBindingEntry[] = [];
  for (const stmt of sourceFile.statements) {
    if (ts.isImportEqualsDeclaration(stmt)) {
      if (!stmt.isTypeOnly) {
        entries.push({ localName: stmt.name.text, isFromTrusted: false });
      }
      continue;
    }
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause || stmt.importClause.isTypeOnly) {
      continue;
    }
    const isFromTrusted =
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      isTrustedExpectedErrorModuleSpecifier(stmt.moduleSpecifier.text, options);
    if (stmt.importClause.name) {
      entries.push({ localName: stmt.importClause.name.text, isFromTrusted: false });
    }
    const namedBindings = stmt.importClause.namedBindings;
    if (!namedBindings) continue;
    if (ts.isNamespaceImport(namedBindings)) {
      entries.push({ localName: namedBindings.name.text, isNamespace: true, isFromTrusted });
    } else if (ts.isNamedImports(namedBindings)) {
      for (const el of namedBindings.elements) {
        if (el.isTypeOnly) continue;
        entries.push({
          localName: el.name.text,
          importedName: el.propertyName ? el.propertyName.text : el.name.text,
          isFromTrusted,
        });
      }
    }
  }
  return entries;
}

function isWithinNode(node: ts.Node, container: ts.Node): boolean {
  let curr: ts.Node | undefined = node;
  while (curr) {
    if (curr === container) return true;
    curr = curr.parent;
  }
  return false;
}

function findBlockScopeContainer(node: ts.Node): ts.Node {
  let curr: ts.Node | undefined = node.parent;
  while (curr) {
    if (
      ts.isBlock(curr) ||
      ts.isModuleBlock(curr) ||
      ts.isCaseBlock(curr) ||
      ts.isSourceFile(curr) ||
      ts.isForStatement(curr) ||
      ts.isForInStatement(curr) ||
      ts.isForOfStatement(curr) ||
      ts.isCatchClause(curr)
    ) {
      return curr;
    }
    curr = curr.parent;
  }
  return node.getSourceFile();
}

function findHoistedScopeContainer(node: ts.Node): ts.Node {
  let curr: ts.Node | undefined = node.parent;
  while (curr) {
    if (isFunctionScope(curr)) {
      return (curr as ts.FunctionLikeDeclarationBase).body ?? curr;
    }
    if (ts.isClassStaticBlockDeclaration(curr)) return curr.body;
    if (ts.isModuleBlock(curr) || ts.isSourceFile(curr)) return curr;
    curr = curr.parent;
  }
  return node.getSourceFile();
}

function findDeclarationScopeForVar(decl: ts.VariableDeclaration): ts.Node {
  const list = decl.parent;
  if (ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.BlockScoped) !== 0) {
    return findBlockScopeContainer(decl);
  }
  return findHoistedScopeContainer(decl);
}

function bindingNameContains(name: ts.BindingName, target: string): boolean {
  if (ts.isIdentifier(name)) return name.text === target;
  return name.elements.some(
    (el) => ts.isBindingElement(el) && bindingNameContains(el.name, target),
  );
}

function hasHoistedShadowInScope(scopeNode: ts.Node, target: string): boolean {
  let found = false;
  const visit = (curr: ts.Node): void => {
    if (found) return;
    if (curr !== scopeNode && isFunctionScope(curr)) {
      if (ts.isFunctionDeclaration(curr) && curr.name?.text === target) found = true;
      return;
    }
    if (ts.isFunctionDeclaration(curr) && curr.name?.text === target) {
      found = true;
      return;
    }
    if (
      ts.isVariableDeclarationList(curr) &&
      (curr.flags & ts.NodeFlags.BlockScoped) === 0 &&
      curr.declarations.some((decl) => bindingNameContains(decl.name, target))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(curr, visit);
  };
  ts.forEachChild(scopeNode, visit);
  return found;
}

function hasBlockScopedShadowInContainer(container: ts.Node, target: string): boolean {
  let statements: readonly ts.Statement[] | undefined;
  if (ts.isBlock(container) || ts.isModuleBlock(container) || ts.isSourceFile(container)) {
    statements = container.statements;
  } else if (ts.isCaseBlock(container)) {
    statements = container.clauses.flatMap((clause) => clause.statements);
  }
  if (!statements) return false;
  return statements.some((stmt) => {
    if (
      ts.isVariableStatement(stmt) &&
      (stmt.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0
    ) {
      return stmt.declarationList.declarations.some((decl) =>
        bindingNameContains(decl.name, target),
      );
    }
    if (ts.isClassDeclaration(stmt) && stmt.name?.text === target) return true;
    if (ts.isEnumDeclaration(stmt) && stmt.name.text === target) return true;
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === target) return true;
    if (ts.isImportEqualsDeclaration(stmt) && stmt.name.text === target) return true;
    return false;
  });
}

export function isIdentifierShadowedBefore(
  node: ts.Node,
  target: string,
  stopAtScope?: ts.Node,
): boolean {
  let curr: ts.Node | undefined = node.parent;
  while (curr) {
    if (stopAtScope !== undefined && curr === stopAtScope) return false;
    if (
      ts.isCatchClause(curr) &&
      curr.variableDeclaration &&
      bindingNameContains(curr.variableDeclaration.name, target)
    ) {
      return true;
    }
    if (ts.isForStatement(curr) || ts.isForInStatement(curr) || ts.isForOfStatement(curr)) {
      const init = curr.initializer;
      if (
        init &&
        ts.isVariableDeclarationList(init) &&
        init.declarations.some((decl) => bindingNameContains(decl.name, target))
      ) {
        return true;
      }
    }
    if (hasBlockScopedShadowInContainer(curr, target)) return true;
    if (isFunctionScope(curr)) {
      const fn = curr as ts.FunctionLikeDeclarationBase;
      if (fn.parameters.some((param) => bindingNameContains(param.name, target))) return true;
      if (
        (ts.isFunctionExpression(curr) || ts.isFunctionDeclaration(curr)) &&
        curr.name?.text === target
      ) {
        return true;
      }
      if (fn.body && hasHoistedShadowInScope(fn.body, target)) return true;
    }
    if (ts.isClassStaticBlockDeclaration(curr) && hasHoistedShadowInScope(curr.body, target)) {
      return true;
    }
    if (
      (ts.isSourceFile(curr) || ts.isModuleBlock(curr)) &&
      hasHoistedShadowInScope(curr, target)
    ) {
      return true;
    }
    curr = curr.parent;
  }
  return false;
}

function matchesScopedBinding(
  ref: ts.Node,
  name: string,
  bindings: readonly ExpectedErrorScopedBinding[],
): boolean {
  return bindings.some(
    (binding) =>
      binding.name === name &&
      isWithinNode(ref, binding.scopeNode) &&
      !isIdentifierShadowedBefore(ref, name, binding.scopeNode),
  );
}

/**
 * Returns true when `expr` references a tracked namespace (`import * as core from "@inkade/core"`
 * or a local alias of it) without inner shadowing.
 */
function isTrackedExpectedErrorNamespaceRef(
  expr: ts.Expression,
  context: ExpectedErrorAuditContext,
): boolean {
  const u = unwrapExpr(expr);
  if (!ts.isIdentifier(u)) return false;
  if (
    context.importedNamespaces.has(u.text) &&
    !isIdentifierShadowedBefore(u, u.text)
  ) {
    return true;
  }
  return matchesScopedBinding(u, u.text, context.localNamespaceAliases);
}

/**
 * Returns true when `expr` references `ignoreExpectedError` (direct trusted import,
 * import alias, namespace member access, or local copy) without inner shadowing.
 */
export function isTrackedExpectedErrorRef(
  expr: ts.Expression,
  context: ExpectedErrorAuditContext,
): boolean {
  const u = unwrapExpr(expr);
  if (ts.isIdentifier(u)) {
    if (
      (context.trustedNames.has(u.text) || context.importedHelperAliases.has(u.text)) &&
      !isIdentifierShadowedBefore(u, u.text)
    ) {
      return true;
    }
    return matchesScopedBinding(u, u.text, context.localHelperAliases);
  }
  const member = getStaticMemberAccess(u);
  return (
    member !== null &&
    member.name === EXPECTED_ERROR_HELPER_NAME &&
    isTrackedExpectedErrorNamespaceRef(member.target, context)
  );
}

function addScopedBinding(
  targetList: ExpectedErrorScopedBinding[],
  seenKeys: Map<ts.Node, Set<string>>,
  name: string,
  scopeNode: ts.Node,
): boolean {
  let names = seenKeys.get(scopeNode);
  if (!names) {
    names = new Set<string>();
    seenKeys.set(scopeNode, names);
  }
  if (names.has(name)) return false;
  names.add(name);
  targetList.push({ name, scopeNode });
  return true;
}

function collectLocalAliasCandidates(sourceFile: ts.SourceFile): {
  readonly varDecls: ts.VariableDeclaration[];
  readonly assignments: ts.BinaryExpression[];
} {
  const varDecls: ts.VariableDeclaration[] = [];
  const assignments: ts.BinaryExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      varDecls.push(node);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      assignments.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { varDecls, assignments };
}

function tryBindHelperFromObjectPattern(
  pattern: ts.ObjectBindingPattern,
  scopeNode: ts.Node,
  localHelperAliases: ExpectedErrorScopedBinding[],
  seenHelperKeys: Map<ts.Node, Set<string>>,
): boolean {
  let added = false;
  for (const el of pattern.elements) {
    const propName = el.propertyName ?? el.name;
    const key =
      ts.isIdentifier(propName) || ts.isStringLiteral(propName) ? propName.text : null;
    if (key === EXPECTED_ERROR_HELPER_NAME && ts.isIdentifier(el.name)) {
      if (addScopedBinding(localHelperAliases, seenHelperKeys, el.name.text, scopeNode)) {
        added = true;
      }
    }
  }
  return added;
}

function propagateLocalAliasBindings(
  candidates: ReturnType<typeof collectLocalAliasCandidates>,
  context: ExpectedErrorAuditContext,
  localHelperAliases: ExpectedErrorScopedBinding[],
  localNamespaceAliases: ExpectedErrorScopedBinding[],
  seenHelperKeys: Map<ts.Node, Set<string>>,
  seenNsKeys: Map<ts.Node, Set<string>>,
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const decl of candidates.varDecls) {
      const init = decl.initializer!;
      const scopeNode = findDeclarationScopeForVar(decl);
      if (isTrackedExpectedErrorRef(init, context) && ts.isIdentifier(decl.name)) {
        if (addScopedBinding(localHelperAliases, seenHelperKeys, decl.name.text, scopeNode)) {
          changed = true;
        }
      } else if (isTrackedExpectedErrorNamespaceRef(init, context)) {
        if (ts.isIdentifier(decl.name)) {
          if (addScopedBinding(localNamespaceAliases, seenNsKeys, decl.name.text, scopeNode)) {
            changed = true;
          }
        } else if (ts.isObjectBindingPattern(decl.name)) {
          if (tryBindHelperFromObjectPattern(decl.name, scopeNode, localHelperAliases, seenHelperKeys)) {
            changed = true;
          }
        }
      }
    }
    for (const assign of candidates.assignments) {
      if (!ts.isIdentifier(assign.left)) continue;
      const scopeNode = findHoistedScopeContainer(assign);
      if (isTrackedExpectedErrorRef(assign.right, context)) {
        if (addScopedBinding(localHelperAliases, seenHelperKeys, assign.left.text, scopeNode)) {
          changed = true;
        }
      } else if (isTrackedExpectedErrorNamespaceRef(assign.right, context)) {
        if (addScopedBinding(localNamespaceAliases, seenNsKeys, assign.left.text, scopeNode)) {
          changed = true;
        }
      }
    }
  }
}

/**
 * Builds the trusted import + alias + namespace + local-copy audit context for `ignoreExpectedError`.
 * Duplicate value-level import bindings taint the local identifier and exclude it from `trustedNames`.
 */
export function collectExpectedErrorAuditContext(
  sourceFile: ts.SourceFile,
  options?: ExpectedErrorAuditOptions,
): ExpectedErrorAuditContext {
  const entries = collectValueImportBindings(sourceFile, options);
  const bindingCounts = new Map<string, number>();
  for (const entry of entries) {
    bindingCounts.set(entry.localName, (bindingCounts.get(entry.localName) ?? 0) + 1);
  }

  const trustedNames = new Set<string>();
  const trustedReasonCodeNames = new Set<string>();
  const importedHelperAliases = new Set<string>();
  const importedNamespaces = new Set<string>();
  for (const entry of entries) {
    const isDuplicate = (bindingCounts.get(entry.localName) ?? 0) > 1;
    if (!entry.isFromTrusted) continue;
    if (entry.isNamespace) {
      if (!isDuplicate) importedNamespaces.add(entry.localName);
      continue;
    }
    if (
      entry.importedName === EXPECTED_ERROR_REASON_SET_NAME &&
      entry.localName === EXPECTED_ERROR_REASON_SET_NAME &&
      !isDuplicate
    ) {
      trustedReasonCodeNames.add(entry.localName);
      continue;
    }
    if (entry.importedName !== EXPECTED_ERROR_HELPER_NAME) continue;
    if (entry.localName === EXPECTED_ERROR_HELPER_NAME) {
      if (!isDuplicate) {
        trustedNames.add(entry.localName);
      } else {
        importedHelperAliases.add(entry.localName);
      }
    } else {
      importedHelperAliases.add(entry.localName);
    }
  }

  const localHelperAliases: ExpectedErrorScopedBinding[] = [];
  const localNamespaceAliases: ExpectedErrorScopedBinding[] = [];
  const context: ExpectedErrorAuditContext = {
    trustedNames,
    trustedReasonCodeNames,
    importedHelperAliases,
    importedNamespaces,
    localHelperAliases,
    localNamespaceAliases,
  };

  if (
    trustedNames.size > 0 ||
    importedHelperAliases.size > 0 ||
    importedNamespaces.size > 0
  ) {
    const candidates = collectLocalAliasCandidates(sourceFile);
    propagateLocalAliasBindings(
      candidates,
      context,
      localHelperAliases,
      localNamespaceAliases,
      new Map<ts.Node, Set<string>>(),
      new Map<ts.Node, Set<string>>(),
    );
  }
  return context;
}

/**
 * Resolves an `ignoreExpectedError` reason argument from either a string literal
 * (`"parse_invalid"`) or a `EXPECTED_ERROR_REASON_CODES.byKey.*` constant member
 * (including `<namespace>.EXPECTED_ERROR_REASON_CODES.byKey.*`).
 */
export function resolveExpectedErrorReasonLiteral(
  expr: ts.Expression,
  context?: ExpectedErrorAuditContext,
): string | null {
  const reasonArg = unwrapExpr(expr);
  if (ts.isStringLiteral(reasonArg) || ts.isNoSubstitutionTemplateLiteral(reasonArg)) {
    return EXPECTED_ERROR_REASON_CODES.has(reasonArg.text) ? reasonArg.text : null;
  }
  const keyMember = getStaticMemberAccess(reasonArg);
  if (!keyMember) return null;
  const byKeyMember = getStaticMemberAccess(keyMember.target);
  if (!byKeyMember || byKeyMember.name !== "byKey") return null;
  const resolved = EXPECTED_ERROR_REASON_BY_KEY.get(keyMember.name);
  if (!resolved) return null;
  const root = unwrapExpr(byKeyMember.target);
  if (ts.isIdentifier(root)) {
    if (root.text !== EXPECTED_ERROR_REASON_SET_NAME) return null;
    if (isIdentifierShadowedBefore(root, root.text)) return null;
    if (context?.trustedReasonCodeNames && !context.trustedReasonCodeNames.has(root.text)) {
      return null;
    }
    return resolved;
  }
  const nsMember = getStaticMemberAccess(root);
  if (!nsMember || nsMember.name !== EXPECTED_ERROR_REASON_SET_NAME) return null;
  if (context) {
    if (!isTrackedExpectedErrorNamespaceRef(nsMember.target, context)) return null;
  } else if (ts.isIdentifier(nsMember.target) && isIdentifierShadowedBefore(nsMember.target, nsMember.target.text)) {
    return null;
  }
  return resolved;
}

/**
 * Verifies a call invokes an unshadowed `ignoreExpectedError` imported from a trusted module
 * with a literal or `EXPECTED_ERROR_REASON_CODES.byKey.*` reason code inside
 * `EXPECTED_ERROR_REASON_CODES`.
 */
export function isValidExpectedErrorCall(
  call: ts.CallExpression,
  trustedNamesOrContext: ReadonlySet<string> | ExpectedErrorAuditContext,
): boolean {
  let context: ExpectedErrorAuditContext | undefined;
  let trustedNames: ReadonlySet<string>;
  if ("trustedNames" in trustedNamesOrContext) {
    context = trustedNamesOrContext;
    trustedNames = trustedNamesOrContext.trustedNames;
  } else {
    trustedNames = trustedNamesOrContext;
  }
  const callee = unwrapExpr(call.expression);
  if (!ts.isIdentifier(callee) || callee.text !== EXPECTED_ERROR_HELPER_NAME) return false;
  if (!trustedNames.has(callee.text) || isIdentifierShadowedBefore(call, callee.text)) return false;
  if (call.arguments.length !== 2) return false;
  return resolveExpectedErrorReasonLiteral(call.arguments[1]!, context) !== null;
}

/**
 * Returns true when `expr` is an invalid call to `ignoreExpectedError`, any import alias,
 * any namespace member access, or any tracked local copy.
 */
export function isInvalidExpectedErrorCallExpr(
  expr: ts.Expression,
  context: ExpectedErrorAuditContext,
): boolean {
  const u = unwrapExpr(expr);
  if (!ts.isCallExpression(u)) return false;
  const callee = unwrapExpr(u.expression);
  if (ts.isIdentifier(callee) && callee.text === EXPECTED_ERROR_HELPER_NAME) {
    return !isValidExpectedErrorCall(u, context);
  }
  const member = getStaticMemberAccess(callee);
  if (member !== null && member.name === EXPECTED_ERROR_HELPER_NAME) {
    return true;
  }
  return isTrackedExpectedErrorRef(callee, context);
}

/**
 * Returns true when a variable declaration only aliases `ignoreExpectedError` or destructures it
 * from a tracked namespace without performing any side effects.
 */
export function isInertExpectedErrorAliasDeclaration(
  decl: ts.VariableDeclaration,
  context: ExpectedErrorAuditContext,
): boolean {
  if (!decl.initializer) return false;
  if (
    isTrackedExpectedErrorRef(decl.initializer, context) ||
    isTrackedExpectedErrorNamespaceRef(decl.initializer, context)
  ) {
    if (ts.isIdentifier(decl.name)) return true;
    if (
      isTrackedExpectedErrorNamespaceRef(decl.initializer, context) &&
      ts.isObjectBindingPattern(decl.name) &&
      decl.name.elements.length > 0
    ) {
      return decl.name.elements.every((el) => {
        const propName = el.propertyName ?? el.name;
        const key =
          ts.isIdentifier(propName) || ts.isStringLiteral(propName) ? propName.text : null;
        return key === EXPECTED_ERROR_HELPER_NAME;
      });
    }
  }
  return false;
}
