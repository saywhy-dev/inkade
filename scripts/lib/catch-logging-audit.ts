/**
 * Shared logging and catch-clause classification helpers used by both
 * `scripts/lib/code-health-report.ts` and `scripts/lib/code-smell-metrics.ts`.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import * as ts from "typescript";
import {
  isIdentifierShadowedBefore,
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
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CANONICAL_SCOPE_GUARD_PATH = "apps/server/src/services/scope-guard.ts";
const SCOPE_GUARD_TARGET_RE = /^apps\/server\/src\/services\/scope-guard(?:\.[cm]?[jt]s)?$/;
const ENGINE_TYPES_PATH = "packages/sync-engine/src/core/engine-types.ts";
const ENGINE_TYPES_TARGET_RE =
  /^packages\/sync-engine\/src\/core\/engine-types(?:\.[cm]?[jt]s)?$/;
const OUTBOX_TYPE_TARGET_RE =
  /^packages\/sync-engine\/src\/(?:index|sqlite-adapter|types\/index|types\/storage|sqlite\/outbox-store|core\/memory-outbox-store)(?:\.[cm]?[jt]s)?$/;
const OUTBOX_HOLDER_TARGET_RE =
  /^(?:packages\/sync-engine\/src\/(?:index|types\/index|core\/engine-types|core\/attachment-gc)|packages\/client-runtime\/src\/(?:index|controllers\/index|controllers\/sync-runtime-coordinator))(?:\.[cm]?[jt]s)?$/;
const OUTBOX_STORE_TYPE_NAMES: ReadonlySet<string> = new Set([
  "LocalOutboxStore",
  "SyncOutboxStore",
  "SqliteOutboxStore",
  "MemoryOutboxStore",
]);
const OUTBOX_HOLDER_TYPE_NAMES: ReadonlySet<string> = new Set([
  "SyncEngineOptions",
  "EngineRuntimeContext",
  "AttachmentSyncManagerDeps",
  "SyncRuntimeCoordinatorOptions",
]);
const APPEND_DIAGNOSTIC_ALLOWED_PREFIXES: readonly string[] = [
  "packages/sync-engine/src/",
  "packages/client-runtime/src/",
  "apps/web/src/lib/sync-runtime/",
  "apps/mobile/src/",
];
const SYNC_ENGINE_PACKAGE_SPECIFIERS: ReadonlySet<string> = new Set([
  "@inkade/sync-engine",
  "@inkade/sync-engine/sqlite-adapter",
]);
const RETHROW_HELPER_NAME = "rethrowAsResourceNotFound";
const RECORD_DIAGNOSTIC_METHOD = "recordDiagnostic";
const APPEND_DIAGNOSTIC_METHOD = "appendDiagnostic";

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
  readonly canAppendDiagnostic: boolean;
  readonly outboxStoreTypeNames: ReadonlySet<string>;
  readonly outboxHolderTypeNames: ReadonlySet<string>;
  readonly localClassNames: ReadonlySet<string>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const scopeGuardNeverCache = new Map<string, { readonly text: string; readonly valid: boolean }>();

function normalizeRelPath(options?: CatchAuditOptions): string {
  if (!options?.filePath) return "";
  let raw = options.filePath;
  if (options.repoRoot && isAbsolute(options.filePath)) {
    raw = relative(options.repoRoot, options.filePath);
  }
  return raw.replaceAll("\\", "/");
}

function resolveRelativeTarget(specifier: string, options?: CatchAuditOptions): string | null {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null;
  if (!options?.filePath || !options.repoRoot) return null;
  const absCurrentFile = isAbsolute(options.filePath)
    ? options.filePath
    : resolve(options.repoRoot, options.filePath);
  const absTarget = resolve(dirname(absCurrentFile), specifier);
  return relative(options.repoRoot, absTarget).replaceAll("\\", "/");
}

function hasExportModifier(node: ts.HasModifiers): boolean {
  return ts.getModifiers(node)?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function isNeverFunctionInitializer(expr: ts.Expression): boolean {
  const unwrapped = unwrapTsExprNode(expr);
  return (
    (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) &&
    unwrapped.type?.kind === ts.SyntaxKind.NeverKeyword
  );
}

function sourceExportsRethrowAsNever(sourceFile: ts.SourceFile): boolean {
  for (const stmt of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(stmt) &&
      stmt.name?.text === RETHROW_HELPER_NAME &&
      hasExportModifier(stmt)
    ) {
      return stmt.type?.kind === ts.SyntaxKind.NeverKeyword;
    }
    if (ts.isVariableStatement(stmt) && hasExportModifier(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.name.text === RETHROW_HELPER_NAME &&
          decl.initializer
        ) {
          return isNeverFunctionInitializer(decl.initializer);
        }
      }
    }
  }
  return false;
}

function isCanonicalScopeGuardValid(repoRoot: string): boolean {
  const absPath = resolve(repoRoot, CANONICAL_SCOPE_GUARD_PATH);
  if (!existsSync(absPath)) return false;
  const text = readFileSync(absPath, "utf8");
  const cached = scopeGuardNeverCache.get(absPath);
  if (cached && cached.text === text) return cached.valid;
  const sf = ts.createSourceFile(absPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const valid = sourceExportsRethrowAsNever(sf);
  scopeGuardNeverCache.set(absPath, { text, valid });
  return valid;
}

function collectLocalTypeDeclarations(sourceFile: ts.SourceFile): Set<string> {
  const declared = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isEnumDeclaration(node)) &&
      node.name
    ) {
      declared.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return declared;
}

function collectLocalClassNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

interface ParsedImportEntry {
  readonly localName: string;
  readonly importedName?: string | undefined;
  readonly isNamespace?: boolean | undefined;
  readonly isTypeOnly: boolean;
  readonly specifier: string;
}

function collectAllImportEntries(sourceFile: ts.SourceFile): ParsedImportEntry[] {
  const entries: ParsedImportEntry[] = [];
  for (const stmt of sourceFile.statements) {
    if (ts.isImportEqualsDeclaration(stmt)) {
      entries.push({
        localName: stmt.name.text,
        isTypeOnly: stmt.isTypeOnly,
        specifier: "",
      });
      continue;
    }
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    const specifier = ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : "";
    const clauseTypeOnly = stmt.importClause.isTypeOnly;
    if (stmt.importClause.name) {
      entries.push({
        localName: stmt.importClause.name.text,
        isTypeOnly: clauseTypeOnly,
        specifier,
      });
    }
    const namedBindings = stmt.importClause.namedBindings;
    if (!namedBindings) continue;
    if (ts.isNamespaceImport(namedBindings)) {
      entries.push({
        localName: namedBindings.name.text,
        isNamespace: true,
        isTypeOnly: clauseTypeOnly,
        specifier,
      });
    } else if (ts.isNamedImports(namedBindings)) {
      for (const el of namedBindings.elements) {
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

function buildImportBindingCounts(entries: readonly ParsedImportEntry[]): {
  readonly valueCounts: Map<string, number>;
  readonly allCounts: Map<string, number>;
} {
  const valueCounts = new Map<string, number>();
  const allCounts = new Map<string, number>();
  for (const entry of entries) {
    allCounts.set(entry.localName, (allCounts.get(entry.localName) ?? 0) + 1);
    if (!entry.isTypeOnly) {
      valueCounts.set(entry.localName, (valueCounts.get(entry.localName) ?? 0) + 1);
    }
  }
  return { valueCounts, allCounts };
}

function collectRethrowBindings(
  sourceFile: ts.SourceFile,
  relPath: string,
  entries: readonly ParsedImportEntry[],
  valueCounts: ReadonlyMap<string, number>,
  options?: CatchAuditOptions,
): { readonly trustedNames: ReadonlySet<string>; readonly importedNamespaces: ReadonlySet<string> } {
  if (!relPath.startsWith("apps/server/src/") || !options?.repoRoot) {
    return { trustedNames: EMPTY_SET, importedNamespaces: EMPTY_SET };
  }
  if (relPath === CANONICAL_SCOPE_GUARD_PATH) {
    return sourceExportsRethrowAsNever(sourceFile)
      ? { trustedNames: new Set([RETHROW_HELPER_NAME]), importedNamespaces: EMPTY_SET }
      : { trustedNames: EMPTY_SET, importedNamespaces: EMPTY_SET };
  }
  const trustedNames = new Set<string>();
  const importedNamespaces = new Set<string>();
  let needsScopeGuardCheck = false;
  for (const entry of entries) {
    if (entry.isTypeOnly || (valueCounts.get(entry.localName) ?? 0) > 1) continue;
    const relTarget = resolveRelativeTarget(entry.specifier, options);
    if (!relTarget || !SCOPE_GUARD_TARGET_RE.test(relTarget)) continue;
    if (entry.isNamespace) {
      importedNamespaces.add(entry.localName);
      needsScopeGuardCheck = true;
    } else if (entry.importedName === RETHROW_HELPER_NAME) {
      trustedNames.add(entry.localName);
      needsScopeGuardCheck = true;
    }
  }
  if (!needsScopeGuardCheck || !isCanonicalScopeGuardValid(options.repoRoot)) {
    return { trustedNames: EMPTY_SET, importedNamespaces: EMPTY_SET };
  }
  return { trustedNames, importedNamespaces };
}

function collectTrustedImportedTypeNames(
  entries: readonly ParsedImportEntry[],
  allCounts: ReadonlyMap<string, number>,
  localTypeDecls: ReadonlySet<string>,
  canonicalNames: ReadonlySet<string>,
  matchesSource: (entry: ParsedImportEntry, options?: CatchAuditOptions) => boolean,
  options?: CatchAuditOptions,
): Set<string> {
  const result = new Set<string>();
  for (const entry of entries) {
    if (!entry.importedName || !canonicalNames.has(entry.importedName)) continue;
    if ((allCounts.get(entry.localName) ?? 0) > 1) continue;
    if (localTypeDecls.has(entry.localName)) continue;
    if (!matchesSource(entry, options)) continue;
    result.add(entry.localName);
  }
  return result;
}

function isEngineTypesSource(entry: ParsedImportEntry, options?: CatchAuditOptions): boolean {
  const relTarget = resolveRelativeTarget(entry.specifier, options);
  return relTarget !== null && ENGINE_TYPES_TARGET_RE.test(relTarget);
}

function isOutboxStoreTypeSource(entry: ParsedImportEntry, options?: CatchAuditOptions): boolean {
  if (SYNC_ENGINE_PACKAGE_SPECIFIERS.has(entry.specifier)) return true;
  const relTarget = resolveRelativeTarget(entry.specifier, options);
  return relTarget !== null && OUTBOX_TYPE_TARGET_RE.test(relTarget);
}

function isOutboxHolderTypeSource(entry: ParsedImportEntry, options?: CatchAuditOptions): boolean {
  if (entry.specifier === "@inkade/sync-engine") return true;
  const relTarget = resolveRelativeTarget(entry.specifier, options);
  return relTarget !== null && OUTBOX_HOLDER_TARGET_RE.test(relTarget);
}

export function collectCatchAuditContext(
  sourceFile: ts.SourceFile,
  options?: CatchAuditOptions,
): CatchAuditContext {
  const relPath = normalizeRelPath(options);
  const entries = collectAllImportEntries(sourceFile);
  const { valueCounts, allCounts } = buildImportBindingCounts(entries);
  const localTypeDecls = collectLocalTypeDeclarations(sourceFile);
  const rethrow = collectRethrowBindings(sourceFile, relPath, entries, valueCounts, options);

  const canRecordDiagnostic =
    relPath.startsWith("packages/sync-engine/src/core/") && !TEST_FILE_RE.test(relPath);
  const engineRuntimeContextTypeNames = canRecordDiagnostic
    ? collectTrustedImportedTypeNames(
        entries,
        allCounts,
        localTypeDecls,
        new Set(["EngineRuntimeContext"]),
        isEngineTypesSource,
        options,
      )
    : new Set<string>();
  if (canRecordDiagnostic && relPath === ENGINE_TYPES_PATH) {
    engineRuntimeContextTypeNames.add("EngineRuntimeContext");
  }

  const canAppendDiagnostic =
    APPEND_DIAGNOSTIC_ALLOWED_PREFIXES.some((prefix) => relPath.startsWith(prefix)) &&
    !TEST_FILE_RE.test(relPath);
  const outboxStoreTypeNames = canAppendDiagnostic
    ? collectTrustedImportedTypeNames(
        entries,
        allCounts,
        localTypeDecls,
        OUTBOX_STORE_TYPE_NAMES,
        isOutboxStoreTypeSource,
        options,
      )
    : new Set<string>();
  const outboxHolderTypeNames = canAppendDiagnostic
    ? collectTrustedImportedTypeNames(
        entries,
        allCounts,
        localTypeDecls,
        OUTBOX_HOLDER_TYPE_NAMES,
        isOutboxHolderTypeSource,
        options,
      )
    : new Set<string>();
  if (canAppendDiagnostic) {
    if (relPath === "packages/sync-engine/src/types/storage.ts") {
      outboxStoreTypeNames.add("LocalOutboxStore");
      outboxStoreTypeNames.add("SyncOutboxStore");
    } else if (relPath === "packages/sync-engine/src/sqlite/outbox-store.ts") {
      outboxStoreTypeNames.add("SqliteOutboxStore");
    } else if (relPath === "packages/sync-engine/src/core/memory-outbox-store.ts") {
      outboxStoreTypeNames.add("MemoryOutboxStore");
    } else if (relPath === "packages/sync-engine/src/core/attachment-gc.ts") {
      outboxHolderTypeNames.add("AttachmentSyncManagerDeps");
    } else if (relPath === ENGINE_TYPES_PATH) {
      outboxHolderTypeNames.add("SyncEngineOptions");
      outboxHolderTypeNames.add("EngineRuntimeContext");
    } else if (relPath === "packages/client-runtime/src/controllers/sync-runtime-coordinator.ts") {
      outboxHolderTypeNames.add("SyncRuntimeCoordinatorOptions");
    }
  }

  return {
    relPath,
    rethrowTrustedNames: rethrow.trustedNames,
    rethrowImportedNamespaces: rethrow.importedNamespaces,
    canRecordDiagnostic,
    engineRuntimeContextTypeNames,
    canAppendDiagnostic,
    outboxStoreTypeNames,
    outboxHolderTypeNames,
    localClassNames: collectLocalClassNames(sourceFile),
  };
}

function bindingContainsName(name: ts.BindingName, target: string): boolean {
  if (ts.isIdentifier(name)) return name.text === target;
  return name.elements.some((el) => ts.isBindingElement(el) && bindingContainsName(el.name, target));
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
    if (
      ts.isVariableStatement(stmt) &&
      (stmt.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0
    ) {
      const hit = stmt.declarationList.declarations.find((decl) =>
        bindingContainsName(decl.name, target),
      );
      if (hit) return hit;
    }
    if (
      (ts.isClassDeclaration(stmt) ||
        ts.isFunctionDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt) ||
        ts.isImportEqualsDeclaration(stmt)) &&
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
    if (ts.isFunctionDeclaration(curr) && curr.name?.text === target) {
      found = true;
      return;
    }
    if (
      ts.isVariableDeclarationList(curr) &&
      (curr.flags & ts.NodeFlags.BlockScoped) === 0 &&
      curr.declarations.some((decl) => bindingContainsName(decl.name, target))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(curr, visit);
  };
  ts.forEachChild(scopeNode, visit);
  return found;
}

function findInnermostValueDeclaration(node: ts.Node, target: string): ts.Node | null {
  let curr: ts.Node | undefined = node.parent;
  while (curr) {
    if (
      ts.isCatchClause(curr) &&
      curr.variableDeclaration &&
      bindingContainsName(curr.variableDeclaration.name, target)
    ) {
      return curr.variableDeclaration;
    }
    if (ts.isForStatement(curr) || ts.isForInStatement(curr) || ts.isForOfStatement(curr)) {
      const init = curr.initializer;
      if (
        init &&
        ts.isVariableDeclarationList(init) &&
        init.declarations.some((decl) => bindingContainsName(decl.name, target))
      ) {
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
      if (
        (ts.isFunctionExpression(curr) || ts.isFunctionDeclaration(curr)) &&
        curr.name?.text === target
      ) {
        return curr;
      }
    }
    if (ts.isClassStaticBlockDeclaration(curr) && hasHoistedValueBinding(curr.body, target)) {
      return null;
    }
    if ((ts.isSourceFile(curr) || ts.isModuleBlock(curr)) && hasHoistedValueBinding(curr, target)) {
      return null;
    }
    curr = curr.parent;
  }
  return null;
}

function isTypeRefToTrusted(
  typeNode: ts.TypeNode | undefined,
  trustedNames: ReadonlySet<string>,
): boolean {
  if (!typeNode || trustedNames.size === 0) return false;
  let curr: ts.TypeNode = typeNode;
  while (ts.isParenthesizedTypeNode(curr)) curr = curr.type;
  return (
    ts.isTypeReferenceNode(curr) &&
    ts.isIdentifier(curr.typeName) &&
    trustedNames.has(curr.typeName.text)
  );
}

function isSuspiciousFakeInitializer(
  expr: ts.Expression,
  localClassNames: ReadonlySet<string>,
): boolean {
  const unwrapped = unwrapTsExprNode(expr);
  if (
    ts.isObjectLiteralExpression(unwrapped) ||
    ts.isClassExpression(unwrapped) ||
    ts.isArrowFunction(unwrapped) ||
    ts.isFunctionExpression(unwrapped)
  ) {
    return true;
  }
  if (ts.isNewExpression(unwrapped) && ts.isIdentifier(unwrapped.expression)) {
    return localClassNames.has(unwrapped.expression.text);
  }
  return false;
}

function classHasFakePropAssignment(
  cls: ts.ClassLikeDeclaration,
  propName: string,
  localClassNames: ReadonlySet<string>,
): boolean {
  let fake = false;
  const visit = (node: ts.Node): void => {
    if (fake) return;
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const member = getStaticPropertyAccess(node.left);
      if (
        member &&
        member.target.kind === ts.SyntaxKind.ThisKeyword &&
        member.name === propName &&
        isSuspiciousFakeInitializer(node.right, localClassNames)
      ) {
        fake = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(cls);
  return fake;
}

function findClassDeclaredPropType(
  cls: ts.ClassLikeDeclaration,
  propName: string,
  localClassNames: ReadonlySet<string>,
): ts.TypeNode | undefined {
  const prop = cls.members.find(
    (member): member is ts.PropertyDeclaration =>
      ts.isPropertyDeclaration(member) &&
      ts.isIdentifier(member.name) &&
      member.name.text === propName,
  );
  if (prop) {
    if (prop.initializer && isSuspiciousFakeInitializer(prop.initializer, localClassNames)) {
      return undefined;
    }
    return prop.type;
  }
  const ctor = cls.members.find(ts.isConstructorDeclaration);
  const paramProp = ctor?.parameters.find(
    (param) =>
      ts.isParameterPropertyDeclaration(param, ctor) &&
      ts.isIdentifier(param.name) &&
      param.name.text === propName,
  );
  return paramProp?.type;
}

function findEnclosingClassPropertyType(
  node: ts.Node,
  propName: string,
  localClassNames: ReadonlySet<string>,
): ts.TypeNode | undefined {
  let curr: ts.Node | undefined = node.parent;
  while (curr) {
    if (ts.isClassDeclaration(curr) || ts.isClassExpression(curr)) {
      const propType = findClassDeclaredPropType(curr, propName, localClassNames);
      if (!propType) return undefined;
      if (classHasFakePropAssignment(curr, propName, localClassNames)) return undefined;
      return propType;
    }
    curr = curr.parent;
  }
  return undefined;
}

function isDiagnosticCallResultHandled(call: ts.CallExpression): boolean {
  let curr: ts.Node = call;
  while (curr.parent && ts.isParenthesizedExpression(curr.parent)) {
    curr = curr.parent;
  }
  const parent = curr.parent;
  if (!parent) return false;
  if (
    ts.isAwaitExpression(parent) ||
    ts.isVoidExpression(parent) ||
    ts.isReturnStatement(parent)
  ) {
    return true;
  }
  if (ts.isArrowFunction(parent) && parent.body === curr) return true;
  if (
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === curr &&
    parent.name.text === "catch" &&
    parent.parent !== undefined &&
    ts.isCallExpression(parent.parent)
  ) {
    return true;
  }
  return false;
}

function isVerifiedTypedBinding(
  target: ts.Expression,
  call: ts.CallExpression,
  trustedTypeNames: ReadonlySet<string>,
  localClassNames: ReadonlySet<string>,
  allowTypedVariable: boolean,
): boolean {
  if (trustedTypeNames.size === 0) return false;
  const unwrapped = unwrapTsExprNode(target);
  if (ts.isIdentifier(unwrapped)) {
    const decl = findInnermostValueDeclaration(call, unwrapped.text);
    if (!decl) return false;
    if (ts.isParameter(decl)) {
      return isTypeRefToTrusted(decl.type, trustedTypeNames);
    }
    if (allowTypedVariable && ts.isVariableDeclaration(decl)) {
      if (decl.initializer && isSuspiciousFakeInitializer(decl.initializer, localClassNames)) {
        return false;
      }
      return isTypeRefToTrusted(decl.type, trustedTypeNames);
    }
    return false;
  }
  const member = getStaticPropertyAccess(unwrapped);
  if (member && member.target.kind === ts.SyntaxKind.ThisKeyword) {
    const propType = findEnclosingClassPropertyType(call, member.name, localClassNames);
    return isTypeRefToTrusted(propType, trustedTypeNames);
  }
  return false;
}

function isVerifiedRethrowHelperCall(
  call: ts.CallExpression,
  catchAuditContext?: CatchAuditContext,
): boolean {
  if (!catchAuditContext || call.arguments.length < 1) return false;
  const callee = unwrapTsExprNode(call.expression);
  if (ts.isIdentifier(callee)) {
    return (
      catchAuditContext.rethrowTrustedNames.has(callee.text) &&
      !isIdentifierShadowedBefore(call, callee.text)
    );
  }
  const member = getStaticPropertyAccess(callee);
  if (!member || member.name !== RETHROW_HELPER_NAME) return false;
  return (
    ts.isIdentifier(member.target) &&
    catchAuditContext.rethrowImportedNamespaces.has(member.target.text) &&
    !isIdentifierShadowedBefore(call, member.target.text)
  );
}

function isVerifiedRecordDiagnosticCall(
  call: ts.CallExpression,
  catchAuditContext: CatchAuditContext,
): boolean {
  if (
    !catchAuditContext.canRecordDiagnostic ||
    catchAuditContext.engineRuntimeContextTypeNames.size === 0 ||
    call.arguments.length < 3 ||
    !isDiagnosticCallResultHandled(call)
  ) {
    return false;
  }
  const member = getStaticPropertyAccess(call.expression);
  if (!member || member.name !== RECORD_DIAGNOSTIC_METHOD) return false;
  return isVerifiedTypedBinding(
    member.target,
    call,
    catchAuditContext.engineRuntimeContextTypeNames,
    catchAuditContext.localClassNames,
    false,
  );
}

function isVerifiedAppendDiagnosticCall(
  call: ts.CallExpression,
  catchAuditContext: CatchAuditContext,
): boolean {
  if (
    !catchAuditContext.canAppendDiagnostic ||
    call.arguments.length < 1 ||
    !isDiagnosticCallResultHandled(call)
  ) {
    return false;
  }
  const member = getStaticPropertyAccess(call.expression);
  if (!member || member.name !== APPEND_DIAGNOSTIC_METHOD) return false;
  if (
    isVerifiedTypedBinding(
      member.target,
      call,
      catchAuditContext.outboxStoreTypeNames,
      catchAuditContext.localClassNames,
      true,
    )
  ) {
    return true;
  }
  const targetMember = getStaticPropertyAccess(member.target);
  if (!targetMember || targetMember.name !== "outboxStore") return false;
  if (targetMember.target.kind === ts.SyntaxKind.ThisKeyword) {
    const propType = findEnclosingClassPropertyType(
      call,
      "outboxStore",
      catchAuditContext.localClassNames,
    );
    return isTypeRefToTrusted(propType, catchAuditContext.outboxStoreTypeNames);
  }
  return isVerifiedTypedBinding(
    targetMember.target,
    call,
    catchAuditContext.outboxHolderTypeNames,
    catchAuditContext.localClassNames,
    true,
  );
}

function isVerifiedDiagnosticRecorderCall(
  call: ts.CallExpression,
  catchAuditContext?: CatchAuditContext,
): boolean {
  if (!catchAuditContext) return false;
  return (
    isVerifiedRecordDiagnosticCall(call, catchAuditContext) ||
    isVerifiedAppendDiagnosticCall(call, catchAuditContext)
  );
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
  catchAuditContext?: CatchAuditContext,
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
  const hasRethrowHelper = blockHasNonNestedCallMatch(handler.body, (call) =>
    isVerifiedRethrowHelperCall(call, catchAuditContext),
  );
  const hasDiagnosticRecorder = blockHasNonNestedCallMatch(handler.body, (call) =>
    isVerifiedDiagnosticRecorderCall(call, catchAuditContext),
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
  catchAuditContext?: CatchAuditContext,
): boolean {
  if (block.statements.length === 0 || hasOuterIntentionalFallback) return false;
  const hasThrow = blockHasNonNestedNodeMatch(block, (n) => ts.isThrowStatement(n));
  if (hasThrow) return false;
  if (
    blockHasNonNestedCallMatch(block, (call) =>
      isVerifiedRethrowHelperCall(call, catchAuditContext),
    )
  ) {
    return false;
  }
  if (
    blockHasNonNestedCallMatch(block, (call) =>
      isVerifiedDiagnosticRecorderCall(call, catchAuditContext),
    )
  ) {
    return false;
  }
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
