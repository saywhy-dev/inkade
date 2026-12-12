#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import * as ts from "typescript";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";

export interface WiringManifestEntry {
  readonly symbol: string;
  readonly sourceFile: string;
  readonly expectedConsumers: readonly string[];
}

export interface WiringManifest {
  readonly entries: readonly WiringManifestEntry[];
}

export interface WiringAuditResult {
  readonly passed: boolean;
  readonly checkedEntries: number;
  readonly productionFilesScanned: number;
  readonly errors: readonly string[];
}

const NON_PRODUCTION_FILE_RE = /\.(?:test|spec|stories|story)\.(?:[cm]?[jt]sx?)$|\.d\.(?:[cm]?ts)$/;
const NON_PRODUCTION_DIR_RE =
  /(?:^|\/)(?:__tests__|__mocks__|test-utils|test-helpers|stories|e2e)\/|^apps\/server\/src\/test\//;
const PRODUCTION_ROOTS = ["packages", "apps"] as const;
const PRODUCTION_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;

/**
 * Calls that merely *look at* a value (truthiness, logging, JSON encoding) instead of consuming it
 * as a production dependency. Passing a factory to `Boolean(fn)` or `console.log(fn)` is not wiring.
 */
const NON_CONSUMING_CALLEES = new Set([
  "Boolean",
  "String",
  "Number",
  "BigInt",
  "JSON.stringify",
  "Object.keys",
  "Object.values",
  "Object.entries",
  "Object.getOwnPropertyNames",
  "Object.getOwnPropertySymbols",
  "Reflect.has",
  "Reflect.get",
  "Array.isArray",
  "Promise.resolve",
  "Promise.all",
  "Promise.allSettled",
  "Promise.race",
  "console.log",
  "console.info",
  "console.warn",
  "console.error",
  "console.debug",
  "console.trace",
]);

const MAX_ALIAS_DEPTH = 4;

export function isNonProductionFile(relPath: string): boolean {
  const normalized = normalizePosixPath(relPath);
  return NON_PRODUCTION_FILE_RE.test(normalized) || NON_PRODUCTION_DIR_RE.test(normalized);
}

interface ProgramContext {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly sourceFilesByPath: ReadonlyMap<string, ts.SourceFile>;
}

interface ManifestTarget {
  readonly symbol: ts.Symbol;
  readonly declaration: string;
}

interface RuntimeUsage {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

interface ImportAnalysis {
  readonly imported: boolean;
  readonly typeOnly: boolean;
  readonly reexportOnly: boolean;
  readonly namespaceOnly: boolean;
  readonly wrongDeclarations: readonly string[];
}

function absolutePath(repoRoot: string, relPath: string): string {
  return resolve(repoRoot, normalizePosixPath(relPath));
}

function sourceFileKey(fileName: string): string {
  return normalizePosixPath(resolve(fileName));
}

function displayPath(repoRoot: string, fileName: string): string {
  return normalizePosixPath(relative(repoRoot, resolve(fileName)));
}

function loadCompilerOptions(repoRoot: string): ts.CompilerOptions {
  const fallback: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  };
  const configPath = resolve(repoRoot, "tsconfig.json");
  if (!existsSync(configPath)) return fallback;
  const read = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  if (read.error) return fallback;
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, repoRoot);
  return {
    ...parsed.options,
    noEmit: true,
    incremental: false,
    composite: false,
    declaration: false,
    declarationMap: false,
    emitDeclarationOnly: false,
    skipLibCheck: true,
    types: [],
  };
}

function collectProductionFiles(repoRoot: string): readonly string[] {
  return walkFiles(PRODUCTION_ROOTS, {
    rootDir: repoRoot,
    extensions: PRODUCTION_EXTENSIONS,
    extraIgnoreDirs: ["android", "ios", "modules"],
    excludeTestFiles: true,
    excludeDeclarations: true,
    relativePaths: true,
  }).filter((relPath) => !isNonProductionFile(relPath));
}

function collectCandidateRoots(
  repoRoot: string,
  manifest: WiringManifest,
  productionFiles: readonly string[],
): {
  readonly rootNames: readonly string[];
  readonly candidateFilesBySymbol: ReadonlyMap<string, ReadonlySet<string>>;
  readonly symbols: readonly string[];
} {
  const rootNames = new Set<string>();
  const candidateFilesBySymbol = new Map<string, Set<string>>();
  const symbols = [
    ...new Set(
      manifest.entries
        .map((entry) => entry.symbol.trim())
        .filter((symbol) => symbol.length > 0),
    ),
  ];

  for (const symbol of symbols) candidateFilesBySymbol.set(symbol, new Set<string>());

  for (const entry of manifest.entries) {
    const symbolName = entry.symbol.trim();
    const sourceFile = normalizePosixPath(entry.sourceFile.trim());
    if (sourceFile) rootNames.add(absolutePath(repoRoot, sourceFile));
    const holders = candidateFilesBySymbol.get(symbolName);
    for (const rawConsumer of entry.expectedConsumers) {
      const consumer = normalizePosixPath(rawConsumer.trim());
      if (!consumer) continue;
      rootNames.add(absolutePath(repoRoot, consumer));
      holders?.add(consumer);
    }
  }

  for (const relPath of productionFiles) {
    const text = readFileSync(absolutePath(repoRoot, relPath), "utf8");
    let matched = false;
    for (const symbol of symbols) {
      if (!text.includes(symbol)) continue;
      matched = true;
      candidateFilesBySymbol.get(symbol)?.add(relPath);
    }
    if (matched) rootNames.add(absolutePath(repoRoot, relPath));
  }

  return {
    rootNames: [...rootNames].sort(),
    candidateFilesBySymbol,
    symbols,
  };
}

function createProgramContext(
  repoRoot: string,
  rootNames: readonly string[],
): ProgramContext | null {
  try {
    const program = ts.createProgram({
      rootNames: [...rootNames],
      options: loadCompilerOptions(repoRoot),
    });
    const sourceFilesByPath = new Map<string, ts.SourceFile>();
    for (const sourceFile of program.getSourceFiles()) {
      sourceFilesByPath.set(sourceFileKey(sourceFile.fileName), sourceFile);
    }
    return { program, checker: program.getTypeChecker(), sourceFilesByPath };
  } catch {
    // intentional-fallback: a program that cannot be constructed must fail the audit below.
    return null;
  }
}

function resolveAliasedSymbol(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  let current = symbol;
  const seen = new Set<ts.Symbol>();
  while ((current.flags & ts.SymbolFlags.Alias) !== 0 && !seen.has(current)) {
    seen.add(current);
    const next = checker.getAliasedSymbol(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

function describeSymbol(
  repoRoot: string,
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
): string {
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (!declaration) return "<unknown declaration>";
  const sourceFile = declaration.getSourceFile();
  const position = sourceFile.getLineAndCharacterOfPosition(declaration.getStart());
  return `${displayPath(repoRoot, sourceFile.fileName)}:${position.line + 1}`;
}

function getSourceFile(context: ProgramContext, absPath: string): ts.SourceFile | null {
  return context.sourceFilesByPath.get(sourceFileKey(absPath)) ?? null;
}

function getExportedSymbol(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  symbolName: string,
): ts.Symbol | null {
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return null;
  const exports = checker.getExportsOfModule(moduleSymbol);
  return exports.find((candidate) => candidate.getName() === symbolName) ?? null;
}

function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
      ts.isPropertyAssignment(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  return false;
}

function isImportOrExportName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isExportAssignment(parent)
  );
}

function isInTypePosition(node: ts.Node): boolean {
  let current: ts.Node | undefined = node;
  while (current && !ts.isSourceFile(current)) {
    if (
      ts.isTypeNode(current) ||
      ts.isTypeQueryNode(current) ||
      ts.isExpressionWithTypeArguments(current) ||
      ts.isHeritageClause(current) ||
      ts.isImportTypeNode(current)
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function calleeDisplayName(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    const left = calleeDisplayName(expression.expression);
    return left ? `${left}.${expression.name.text}` : expression.name.text;
  }
  return null;
}

function isNonConsumingCall(call: ts.CallExpression | ts.NewExpression): boolean {
  const name = calleeDisplayName(call.expression);
  return name !== null && NON_CONSUMING_CALLEES.has(name);
}

class RuntimeUsageAnalyzer {
  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly target: ts.Symbol,
  ) {}

  collect(sourceFile: ts.SourceFile): readonly RuntimeUsage[] {
    const usages: RuntimeUsage[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && this.isTargetReference(node) && this.isConsumed(node, 0)) {
        const position = sourceFile.getLineAndCharacterOfPosition(node.getStart());
        usages.push({
          file: sourceFile.fileName,
          line: position.line + 1,
          column: position.character + 1,
        });
      } else if (ts.isElementAccessExpression(node)) {
        const target = this.resolveElementAccessTarget(node);
        if (target === this.target && this.isConsumed(node, 0)) {
          const position = sourceFile.getLineAndCharacterOfPosition(node.getStart());
          usages.push({
            file: sourceFile.fileName,
            line: position.line + 1,
            column: position.character + 1,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return usages;
  }

  private isTargetReference(node: ts.Identifier): boolean {
    if (isImportOrExportName(node) || isDeclarationName(node) || isInTypePosition(node)) {
      return false;
    }
    const symbol = this.checker.getSymbolAtLocation(node);
    return symbol !== undefined && resolveAliasedSymbol(this.checker, symbol) === this.target;
  }

  private resolveElementAccessTarget(node: ts.ElementAccessExpression): ts.Symbol | null {
    const argument = node.argumentExpression;
    if (!ts.isStringLiteral(argument) && !ts.isNoSubstitutionTemplateLiteral(argument)) {
      return null;
    }
    const container = this.checker.getSymbolAtLocation(node.expression);
    if (!container) return null;
    const resolvedContainer = resolveAliasedSymbol(this.checker, container);
    if ((resolvedContainer.flags & ts.SymbolFlags.Module) === 0) return null;
    const exported = this.checker
      .getExportsOfModule(resolvedContainer)
      .find((candidate) => candidate.getName() === argument.text);
    return exported ? resolveAliasedSymbol(this.checker, exported) : null;
  }

  private climbValueExpression(node: ts.Expression): ts.Expression {
    let current = node;
    while (true) {
      const parent = current.parent;
      if (
        ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isNonNullExpression(parent)
      ) {
        current = parent;
        continue;
      }
      if (
        ts.isPropertyAccessExpression(parent) &&
        (parent.name === current || parent.expression === current)
      ) {
        current = parent;
        continue;
      }
      if (ts.isElementAccessExpression(parent) && parent.expression === current) {
        current = parent;
        continue;
      }
      break;
    }
    return current;
  }

  private isConsumed(node: ts.Expression, depth: number): boolean {
    if (depth > MAX_ALIAS_DEPTH) return false;
    const expression = this.climbValueExpression(node);
    return this.classifyExpression(expression, depth);
  }

  private classifyExpression(expression: ts.Expression, depth: number): boolean {
    const parent = expression.parent;

    if (ts.isCallExpression(parent) && parent.expression === expression) {
      return !isNonConsumingCall(parent);
    }
    if (ts.isNewExpression(parent) && parent.expression === expression) {
      return true;
    }
    if (ts.isTaggedTemplateExpression(parent) && parent.tag === expression) {
      return true;
    }
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.some((argument) => argument === expression)
    ) {
      return !isNonConsumingCall(parent);
    }
    if (ts.isPropertyAssignment(parent) && parent.initializer === expression) {
      return this.classifyExpression(parent.parent, depth);
    }
    if (ts.isShorthandPropertyAssignment(parent)) {
      return this.classifyExpression(parent.parent, depth);
    }
    if (
      (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) &&
      parent.tagName === expression
    ) {
      return true;
    }
    if (ts.isDecorator(parent)) {
      return true;
    }
    if (ts.isSpreadElement(parent)) {
      return this.classifyExpression(parent, depth);
    }
    if (ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent)) {
      return this.classifyExpression(parent, depth);
    }
    if (ts.isConditionalExpression(parent)) {
      if (parent.condition === expression) return false;
      return this.classifyExpression(parent, depth);
    }
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      return this.classifyExpression(parent, depth);
    }
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === expression &&
      ts.isIdentifier(parent.name)
    ) {
      return this.hasConsumingVariableUsage(parent.name, depth + 1);
    }
    return false;
  }

  private hasConsumingVariableUsage(name: ts.Identifier, depth: number): boolean {
    if (depth > MAX_ALIAS_DEPTH) return false;
    const symbol = this.checker.getSymbolAtLocation(name);
    if (!symbol) return false;
    const resolvedSymbol = resolveAliasedSymbol(this.checker, symbol);
    let found = false;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(node) && node !== name) {
        if (!isImportOrExportName(node) && !isDeclarationName(node) && !isInTypePosition(node)) {
          const usageSymbol = this.checker.getSymbolAtLocation(node);
          if (
            usageSymbol !== undefined &&
            resolveAliasedSymbol(this.checker, usageSymbol) === resolvedSymbol &&
            this.isConsumed(node, depth + 1)
          ) {
            found = true;
            return;
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(name.getSourceFile());
    return found;
  }
}

function analyzeImports(
  repoRoot: string,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  symbolName: string,
  target: ts.Symbol,
): ImportAnalysis {
  let imported = false;
  let typeOnly = false;
  let reexportOnly = false;
  let namespaceOnly = false;
  const wrongDeclarations: string[] = [];

  const record = (localName: ts.Identifier, isTypeOnly: boolean): void => {
    imported = true;
    if (isTypeOnly) typeOnly = true;
    const symbol = checker.getSymbolAtLocation(localName);
    if (!symbol) return;
    const resolved = resolveAliasedSymbol(checker, symbol);
    if (resolved !== target) {
      wrongDeclarations.push(describeSymbol(repoRoot, checker, resolved));
    }
  };

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (!clause) continue;
      if (clause.name && symbolName === "default") {
        record(clause.name, clause.isTypeOnly);
      }
      const bindings = clause.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) {
        namespaceOnly = true;
        continue;
      }
      for (const specifier of bindings.elements) {
        const importedName = (specifier.propertyName ?? specifier.name).text;
        if (importedName !== symbolName) continue;
        record(specifier.name, clause.isTypeOnly || specifier.isTypeOnly);
      }
      continue;
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause) {
      if (!ts.isNamedExports(statement.exportClause)) continue;
      for (const specifier of statement.exportClause.elements) {
        const exportedName = (specifier.propertyName ?? specifier.name).text;
        if (exportedName === symbolName) reexportOnly = true;
      }
    }
  }

  return {
    imported,
    typeOnly,
    reexportOnly,
    namespaceOnly: namespaceOnly && !imported,
    wrongDeclarations,
  };
}

function resolveManifestTarget(
  repoRoot: string,
  context: ProgramContext,
  entry: WiringManifestEntry,
  sourceFile: ts.SourceFile,
  symbolName: string,
): { readonly target?: ManifestTarget; readonly error?: string } {
  const exported = getExportedSymbol(context.checker, sourceFile, symbolName);
  if (!exported) {
    return { error: `Symbol "${symbolName}" is NOT exported by "${normalizePosixPath(entry.sourceFile.trim())}".` };
  }
  const target = resolveAliasedSymbol(context.checker, exported);
  if ((target.flags & ts.SymbolFlags.Value) === 0) {
    return {
      error: `Symbol "${symbolName}" (${normalizePosixPath(entry.sourceFile.trim())}) is type-only; production wiring must be a runtime value.`,
    };
  }
  return {
    target: {
      symbol: target,
      declaration: describeSymbol(repoRoot, context.checker, target),
    },
  };
}

function validateConsumer(
  repoRoot: string,
  context: ProgramContext,
  entry: WiringManifestEntry,
  symbolName: string,
  target: ManifestTarget,
  consumer: string,
  usagesBySymbolAndFile: ReadonlyMap<string, ReadonlyMap<string, readonly RuntimeUsage[]>>,
): string | null {
  const absConsumer = absolutePath(repoRoot, consumer);
  if (!existsSync(absConsumer)) {
    return `Symbol "${symbolName}" expectedConsumer "${consumer}" does not exist.`;
  }
  const consumerSource = getSourceFile(context, absConsumer);
  if (!consumerSource) {
    return `Symbol "${symbolName}" expectedConsumer "${consumer}" could not be loaded into the TypeScript program.`;
  }

  const usages = usagesBySymbolAndFile.get(symbolName)?.get(consumer) ?? [];
  if (usages.length > 0) return null;

  const imports = analyzeImports(repoRoot, context.checker, consumerSource, symbolName, target.symbol);
  if (imports.wrongDeclarations.length > 0) {
    return `Symbol "${symbolName}" expectedConsumer "${consumer}" imports a same-named symbol declared at ${imports.wrongDeclarations.join(", ")} instead of ${target.declaration}.`;
  }
  if (imports.typeOnly) {
    return `Symbol "${symbolName}" expectedConsumer "${consumer}" imports the symbol only as a type; runtime wiring is required.`;
  }
  if (imports.reexportOnly) {
    return `Symbol "${symbolName}" expectedConsumer "${consumer}" only re-exports the symbol; no runtime call/registration was found.`;
  }
  if (imports.namespaceOnly) {
    return `Symbol "${symbolName}" expectedConsumer "${consumer}" imports the namespace but never consumes "${symbolName}" at runtime.`;
  }
  if (!imports.imported) {
    return `Symbol "${symbolName}" expectedConsumer "${consumer}" does NOT import the symbol.`;
  }
  return `Symbol "${symbolName}" expectedConsumer "${consumer}" imports the symbol but does NOT consume it at runtime (no CallExpression/NewExpression/registration value).`;
}

export function auditProductionWiring(
  repoRoot: string,
  manifest: WiringManifest,
): WiringAuditResult {
  const errors: string[] = [];
  const rawEntries: unknown = manifest?.entries;
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    return {
      passed: false,
      checkedEntries: 0,
      productionFilesScanned: 0,
      errors: ["Wiring manifest is empty (entries.length === 0); fail-closed."],
    };
  }

  const productionFiles = collectProductionFiles(repoRoot);
  const { rootNames, candidateFilesBySymbol, symbols } = collectCandidateRoots(
    repoRoot,
    manifest,
    productionFiles,
  );
  const context = createProgramContext(repoRoot, rootNames);
  if (!context) {
    return {
      passed: false,
      checkedEntries: manifest.entries.length,
      productionFilesScanned: productionFiles.length,
      errors: ["Unable to construct the TypeScript program for production wiring verification."],
    };
  }

  const targetsBySymbol = new Map<string, ManifestTarget>();
  for (let index = 0; index < manifest.entries.length; index += 1) {
    const entry = manifest.entries[index];
    if (!entry) continue;
    const symbolName = entry.symbol.trim();
    const sourceRel = normalizePosixPath(entry.sourceFile.trim());
    if (!symbolName || !sourceRel) {
      errors.push(`Manifest entry[${index}] must provide non-empty "symbol" and "sourceFile".`);
      continue;
    }
    const absSource = absolutePath(repoRoot, sourceRel);
    if (!existsSync(absSource)) {
      errors.push(`Symbol "${symbolName}" sourceFile "${sourceRel}" does not exist.`);
      continue;
    }
    const sourceFile = getSourceFile(context, absSource);
    if (!sourceFile) {
      errors.push(
        `Symbol "${symbolName}" sourceFile "${sourceRel}" could not be loaded into the TypeScript program.`,
      );
      continue;
    }
    const resolved = resolveManifestTarget(repoRoot, context, entry, sourceFile, symbolName);
    if (resolved.error) {
      errors.push(resolved.error);
      continue;
    }
    if (!resolved.target) continue;
    targetsBySymbol.set(symbolName, resolved.target);
  }

  const usagesBySymbolAndFile = new Map<string, Map<string, readonly RuntimeUsage[]>>();
  const filesWithRuntimeUsageBySymbol = new Map<string, Set<string>>();
  for (const symbolName of symbols) {
    const target = targetsBySymbol.get(symbolName);
    if (!target) continue;
    const analyzer = new RuntimeUsageAnalyzer(context.checker, target.symbol);
    const files = candidateFilesBySymbol.get(symbolName) ?? new Set<string>();
    for (const relPath of files) {
      if (isNonProductionFile(relPath)) continue;
      const sourceFile = getSourceFile(context, absolutePath(repoRoot, relPath));
      if (!sourceFile) continue;
      const usages = analyzer.collect(sourceFile);
      if (usages.length === 0) continue;
      let byFile = usagesBySymbolAndFile.get(symbolName);
      if (!byFile) {
        byFile = new Map<string, readonly RuntimeUsage[]>();
        usagesBySymbolAndFile.set(symbolName, byFile);
      }
      byFile.set(relPath, usages);
      let holders = filesWithRuntimeUsageBySymbol.get(symbolName);
      if (!holders) {
        holders = new Set<string>();
        filesWithRuntimeUsageBySymbol.set(symbolName, holders);
      }
      holders.add(relPath);
    }
  }
  for (let index = 0; index < manifest.entries.length; index += 1) {
    const entry = manifest.entries[index];
    if (!entry) continue;
    const symbolName = entry.symbol.trim();
    const sourceRel = normalizePosixPath(entry.sourceFile.trim());
    if (!symbolName || !sourceRel) continue;
    const target = targetsBySymbol.get(symbolName);
    if (!target) continue;

    for (const rawConsumer of entry.expectedConsumers) {
      const consumer = normalizePosixPath(rawConsumer.trim());
      if (!consumer) {
        errors.push(`Symbol "${symbolName}" has an empty expectedConsumer path.`);
        continue;
      }
      if (isNonProductionFile(consumer)) {
        errors.push(`Symbol "${symbolName}" expectedConsumer "${consumer}" is a test/spec/stories file.`);
        continue;
      }
      if (consumer === sourceRel) {
        errors.push(
          `Symbol "${symbolName}" expectedConsumer "${consumer}" is the declaration file itself, not a consumer.`,
        );
        continue;
      }
      const error = validateConsumer(
        repoRoot,
        context,
        entry,
        symbolName,
        target,
        consumer,
        usagesBySymbolAndFile,
      );
      if (error) errors.push(error);
    }

    const productionConsumers = [...(filesWithRuntimeUsageBySymbol.get(symbolName) ?? [])].filter(
      (file) => file !== sourceRel && !isNonProductionFile(file),
    );
    if (productionConsumers.length === 0) {
      errors.push(
        `Symbol "${symbolName}" (${sourceRel}) has 0 real non-test production runtime consumers.`,
      );
    }
  }

  return {
    passed: errors.length === 0,
    checkedEntries: manifest.entries.length,
    productionFilesScanned: productionFiles.length,
    errors,
  };
}

function loadManifest(manifestPath: string): WiringManifest {
  if (!existsSync(manifestPath)) throw new Error(`Missing wiring manifest at ${manifestPath}`);
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("entries" in parsed)) {
    throw new Error(`Invalid wiring manifest JSON in ${manifestPath}`);
  }
  return parsed as WiringManifest;
}

function parseCliArgs(argv: readonly string[]): { readonly manifestPath: string; readonly json: boolean } {
  let manifestPath = resolve(REPO_ROOT, "scripts/wiring-manifest.json");
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--manifest" && argv[i + 1]) {
      manifestPath = resolve(REPO_ROOT, argv[i + 1] ?? "");
      i += 1;
    } else if (arg?.startsWith("--manifest=")) {
      manifestPath = resolve(REPO_ROOT, arg.slice("--manifest=".length));
    }
  }
  return { manifestPath, json };
}

function main(): void {
  const { manifestPath, json } = parseCliArgs(process.argv.slice(2));
  let manifest: WiringManifest;
  try {
    manifest = loadManifest(manifestPath);
  } catch (err) {
    console.error(`[check:production-wiring] FAIL (${err instanceof Error ? err.message : String(err)})`);
    process.exit(1);
  }
  const result = auditProductionWiring(REPO_ROOT, manifest);
  if (json) console.log(JSON.stringify(result, null, 2));
  if (!result.passed) {
    console.error(`[check:production-wiring] FAIL (${result.errors.length} violation(s)):`);
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(
    `[check:production-wiring] PASS (${result.checkedEntries} entries verified across ${result.productionFilesScanned} production files).`,
  );
}

if (import.meta.main) main();
