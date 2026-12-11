#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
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
const MODULE_CANDIDATE_SUFFIXES = ["", ".ts", ".tsx", ".mts", ".cts", "/index.ts", "/index.tsx"] as const;

export function isNonProductionFile(relPath: string): boolean {
  const normalized = normalizePosixPath(relPath);
  return NON_PRODUCTION_FILE_RE.test(normalized) || NON_PRODUCTION_DIR_RE.test(normalized);
}

function parseSourceFile(relPath: string, content: string): ts.SourceFile {
  const kind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, kind);
}

function collectBindingIdentifiers(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) collectBindingIdentifiers(element.name, out);
  }
}

function resolveRelativeModuleFile(repoRoot: string, fromRelPath: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const rawTarget = resolve(dirname(resolve(repoRoot, fromRelPath)), specifier);
  const candidates =
    rawTarget.endsWith(".js") || rawTarget.endsWith(".jsx")
      ? [rawTarget.replace(/\.jsx?$/, ".ts"), rawTarget.replace(/\.jsx?$/, ".tsx"), rawTarget]
      : MODULE_CANDIDATE_SUFFIXES.map((suffix) => `${rawTarget}${suffix}`);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return normalizePosixPath(relative(repoRoot, candidate));
  }
  return null;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((mod) => mod.kind === kind) ?? false);
}

function collectNamedDeclarationExports(stmt: ts.Statement, out: Set<string>): void {
  if (
    (ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)) &&
    stmt.name &&
    !hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)
  ) {
    out.add(stmt.name.text);
  } else if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
    out.add(stmt.name.text);
  } else if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) collectBindingIdentifiers(decl.name, out);
  }
}

export function collectExportedSymbols(
  repoRoot: string,
  relPath: string,
  visited: Set<string> = new Set<string>(),
): Set<string> {
  const normalized = normalizePosixPath(relPath);
  const out = new Set<string>();
  if (visited.has(normalized)) return out;
  visited.add(normalized);

  const absPath = resolve(repoRoot, normalized);
  if (!existsSync(absPath)) return out;

  const sourceFile = parseSourceFile(normalized, readFileSync(absPath, "utf8"));
  for (const stmt of sourceFile.statements) {
    if (hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      if (hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)) out.add("default");
      collectNamedDeclarationExports(stmt, out);
    } else if (ts.isExportAssignment(stmt)) {
      out.add("default");
    } else if (ts.isExportDeclaration(stmt)) {
      if (stmt.exportClause) {
        if (ts.isNamedExports(stmt.exportClause)) {
          for (const spec of stmt.exportClause.elements) out.add(spec.name.text);
        } else if (ts.isNamespaceExport(stmt.exportClause)) {
          out.add(stmt.exportClause.name.text);
        }
      } else if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const targetRel = resolveRelativeModuleFile(repoRoot, normalized, stmt.moduleSpecifier.text);
        if (targetRel) {
          for (const sym of collectExportedSymbols(repoRoot, targetRel, visited)) out.add(sym);
        }
      }
    }
  }
  return out;
}

export function extractImportedSymbols(sourceFile: ts.SourceFile): ReadonlySet<string> {
  const imported = new Set<string>();
  const namespaceAliases = new Set<string>();

  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    if (stmt.importClause.name) imported.add("default");
    const bindings = stmt.importClause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      namespaceAliases.add(bindings.name.text);
    } else if (ts.isNamedImports(bindings)) {
      for (const spec of bindings.elements) {
        imported.add(spec.propertyName ? spec.propertyName.text : spec.name.text);
      }
    }
  }
  if (namespaceAliases.size === 0) return imported;

  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaceAliases.has(node.expression.text)
    ) {
      imported.add(node.name.text);
    } else if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaceAliases.has(node.expression.text) &&
      (ts.isStringLiteral(node.argumentExpression) ||
        ts.isNoSubstitutionTemplateLiteral(node.argumentExpression))
    ) {
      imported.add(node.argumentExpression.text);
    } else if (
      ts.isQualifiedName(node) &&
      ts.isIdentifier(node.left) &&
      namespaceAliases.has(node.left.text)
    ) {
      imported.add(node.right.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return imported;
}

function collectProductionImports(repoRoot: string): {
  readonly filesScanned: number;
  readonly importersBySymbol: ReadonlyMap<string, ReadonlySet<string>>;
  readonly importedByFile: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const productionFiles = walkFiles(PRODUCTION_ROOTS, {
    rootDir: repoRoot,
    extensions: PRODUCTION_EXTENSIONS,
    extraIgnoreDirs: ["android", "ios", "modules"],
    excludeTestFiles: true,
    excludeDeclarations: true,
    relativePaths: true,
  }).filter((relPath) => !isNonProductionFile(relPath));

  const importersBySymbol = new Map<string, Set<string>>();
  const importedByFile = new Map<string, ReadonlySet<string>>();
  for (const relPath of productionFiles) {
    const sf = parseSourceFile(relPath, readFileSync(resolve(repoRoot, relPath), "utf8"));
    const imported = extractImportedSymbols(sf);
    importedByFile.set(relPath, imported);
    for (const sym of imported) {
      let holders = importersBySymbol.get(sym);
      if (!holders) {
        holders = new Set<string>();
        importersBySymbol.set(sym, holders);
      }
      holders.add(relPath);
    }
  }
  return { filesScanned: productionFiles.length, importersBySymbol, importedByFile };
}

function validateManifestEntry(
  repoRoot: string,
  entry: WiringManifestEntry,
  index: number,
  importedByFile: ReadonlyMap<string, ReadonlySet<string>>,
  importersBySymbol: ReadonlyMap<string, ReadonlySet<string>>,
  errors: string[],
): void {
  const symbol = entry.symbol.trim();
  const sourceFile = normalizePosixPath(entry.sourceFile.trim());
  if (!symbol || !sourceFile) {
    errors.push(`Manifest entry[${index}] must provide non-empty "symbol" and "sourceFile".`);
    return;
  }

  if (!existsSync(resolve(repoRoot, sourceFile))) {
    errors.push(`Symbol "${symbol}" sourceFile "${sourceFile}" does not exist.`);
  } else if (!collectExportedSymbols(repoRoot, sourceFile).has(symbol)) {
    errors.push(`Symbol "${symbol}" is NOT exported by "${sourceFile}".`);
  }

  for (const rawConsumer of entry.expectedConsumers) {
    const consumer = normalizePosixPath(rawConsumer.trim());
    if (!consumer) {
      errors.push(`Symbol "${symbol}" has an empty expectedConsumer path.`);
      continue;
    }
    if (isNonProductionFile(consumer)) {
      errors.push(`Symbol "${symbol}" expectedConsumer "${consumer}" is a test/spec/stories file.`);
      continue;
    }
    const absConsumer = resolve(repoRoot, consumer);
    if (!existsSync(absConsumer)) {
      errors.push(`Symbol "${symbol}" expectedConsumer "${consumer}" does not exist.`);
      continue;
    }
    const imported =
      importedByFile.get(consumer) ??
      extractImportedSymbols(parseSourceFile(consumer, readFileSync(absConsumer, "utf8")));
    if (!imported.has(symbol)) {
      errors.push(`Expected consumer "${consumer}" does NOT import "${symbol}".`);
    }
  }

  const prodImporters = new Set(importersBySymbol.get(symbol) ?? []);
  prodImporters.delete(sourceFile);
  if (prodImporters.size === 0) {
    errors.push(`Symbol "${symbol}" (${sourceFile}) has 0 real non-test production imports.`);
  }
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
  const { filesScanned, importersBySymbol, importedByFile } = collectProductionImports(repoRoot);
  for (let i = 0; i < manifest.entries.length; i += 1) {
    const entry = manifest.entries[i];
    if (entry) validateManifestEntry(repoRoot, entry, i, importedByFile, importersBySymbol, errors);
  }
  return {
    passed: errors.length === 0,
    checkedEntries: manifest.entries.length,
    productionFilesScanned: filesScanned,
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
