#!/usr/bin/env bun
/**
 * One-shot TS AST codemod replacing unique `property_assignment` domain-literal write sites
 * with canonical `LiteralSet.byKey.<MemberKey>` references and boundary-safe imports.
 *
 * Reuses `analyzeDomainLiteralWrite` and `getDomainLiteralCatalog` as its single source of truth.
 * Delete together with `package.json#scripts["codemod:domain-writes"]` once writeSites hits 0.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isExcludedDomainLiteralFile, isSqlSchemaExemptFile } from "../lib/domain-literal-analysis.ts";
import {
  getDomainLiteralCatalog,
  normalizeCatalogRelPath,
  type DomainLiteralCatalog,
  type DomainLiteralSetEntry,
} from "../lib/domain-literal-catalog.ts";
import { analyzeDomainLiteralWrite, isWriteSiteExemptFile } from "../lib/domain-literal-extended.ts";
import { walkFiles } from "../lib/fs-walk.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ALL_PACKAGES = [
  "packages/core", "packages/i18n", "packages/clipper-core", "packages/db",
  "packages/sync-engine", "packages/sdk", "packages/ade-kit", "packages/cli",
  "packages/ui", "packages/editor", "packages/editor-host", "apps/server",
  "apps/web", "apps/clipper", "apps/desktop", "apps/mobile",
] as const;
const LITE_PREFIXES = [
  "packages/sdk/", "packages/clipper-core/", "packages/editor/",
  "packages/editor-host/", "packages/sync-engine/", "apps/clipper/",
] as const;

interface CliArgs {
  readonly dryRun: boolean;
  readonly packages: readonly string[] | null;
  readonly scopes: readonly string[] | null;
}
interface TextEdit { readonly start: number; readonly end: number; readonly replacement: string; }
interface SkipEntry {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
  readonly detail: string;
}
interface ImportInfo {
  readonly specifier: string;
  readonly decl: ts.ImportDeclaration;
  readonly isValueNamedImport: boolean;
}
interface FileBindings {
  readonly valueImportsByLocalName: ReadonlyMap<string, ImportInfo>;
  readonly conflictingModuleNames: ReadonlySet<string>;
  readonly moduleValueDeclPos: ReadonlyMap<string, number>;
  readonly valueNamedImportDecls: readonly ImportInfo[];
}
type ImportTarget =
  | { readonly mode: "same_file" | "existing" }
  | { readonly mode: "add"; readonly specifier: string }
  | { readonly mode: "skip"; readonly reason: string };

const normalizePosix = (p: string): string => p.replaceAll("\\", "/").replace(/^\.?\//, "");
const splitCsvArg = (raw: string): string[] =>
  raw.split(",").map((item) => normalizePosix(item.trim()).replace(/\/+$/, "")).filter(Boolean);

function parseCliArgs(argv: readonly string[]): CliArgs {
  let dryRun = false;
  let packages: string[] | null = null;
  let scopes: string[] | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    const next = argv[i + 1];
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--packages" && next) { packages = splitCsvArg(next); i += 1; }
    else if (arg.startsWith("--packages=")) packages = splitCsvArg(arg.slice("--packages=".length));
    else if (arg === "--scope" && next) { scopes = splitCsvArg(next); i += 1; }
    else if (arg.startsWith("--scope=")) scopes = splitCsvArg(arg.slice("--scope=".length));
  }
  return { dryRun, packages, scopes };
}

function loadTsConfig(tsconfigPath: string): ts.ParsedCommandLine {
  const cfg = ts.readConfigFile(tsconfigPath, (path) => readFileSync(path, "utf8"));
  if (cfg.error) {
    throw new Error(`Failed reading ${tsconfigPath}: ${ts.flattenDiagnosticMessageText(cfg.error.messageText, "\n")}`);
  }
  return ts.parseJsonConfigFileContent(cfg.config, ts.sys, dirname(tsconfigPath), {
    noEmit: true, skipLibCheck: true, incremental: false,
  });
}

function extractRelativeValueSpec(stmt: ts.Statement): string | null {
  if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
    const spec = stmt.moduleSpecifier.text;
    const c = stmt.importClause;
    if (!spec.startsWith(".") || !c || c.isTypeOnly) return null;
    if (!c.name && c.namedBindings && ts.isNamedImports(c.namedBindings)) {
      if (c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly)) return null;
    }
    return spec;
  }
  if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
    const spec = stmt.moduleSpecifier.text;
    if (!spec.startsWith(".") || stmt.isTypeOnly) return null;
    if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      if (stmt.exportClause.elements.length > 0 && stmt.exportClause.elements.every((e) => e.isTypeOnly)) return null;
    }
    return spec;
  }
  return null;
}

function buildCoreValueGraph(repoRoot: string): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  const coreFiles = walkFiles("packages/core/src", {
    rootDir: repoRoot, extensions: [".ts"], excludeTestFiles: true, excludeDeclarations: true, relativePaths: true,
  });
  for (const relFile of coreFiles) {
    const absFile = resolve(repoRoot, relFile);
    const sf = ts.createSourceFile(absFile, readFileSync(absFile, "utf8"), ts.ScriptTarget.Latest, false);
    const edges = new Set<string>();
    for (const stmt of sf.statements) {
      const spec = extractRelativeValueSpec(stmt);
      if (!spec) continue;
      const target = normalizeCatalogRelPath(repoRoot, resolve(dirname(absFile), spec));
      if (target.startsWith("packages/core/src/")) edges.add(target);
    }
    graph.set(relFile, edges);
  }
  return graph;
}

function wouldCreateCoreCycle(
  graph: ReadonlyMap<string, ReadonlySet<string>>,
  fromRel: string,
  toRel: string,
): boolean {
  if (fromRel === toRel) return false;
  const visited = new Set<string>();
  const stack = [toRel];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur)) continue;
    if (cur === fromRel) return true;
    visited.add(cur);
    const nextSet = graph.get(cur);
    if (nextSet) {
      for (const next of nextSet) {
        if (!visited.has(next)) stack.push(next);
      }
    }
  }
  return false;
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) { out.add(name.text); return; }
  for (const elem of name.elements) {
    if (ts.isBindingElement(elem)) collectBindingNames(elem.name, out);
  }
}

function bindingNamesHas(name: ts.BindingName, target: string): boolean {
  const names = new Set<string>();
  collectBindingNames(name, names);
  return names.has(target);
}

function collectImportBindings(
  stmt: ts.ImportDeclaration,
  byLocal: Map<string, ImportInfo>,
  conflicts: Set<string>,
  valueDecls: ImportInfo[],
): void {
  if (!ts.isStringLiteral(stmt.moduleSpecifier) || !stmt.importClause) return;
  const clause = stmt.importClause;
  const named = clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings : null;
  const isValueNamedImport = Boolean(!clause.isTypeOnly && named && named.elements.some((e) => !e.isTypeOnly));
  const info: ImportInfo = { specifier: stmt.moduleSpecifier.text, decl: stmt, isValueNamedImport };
  if (isValueNamedImport) valueDecls.push(info);
  if (clause.name) conflicts.add(clause.name.text);
  if (!clause.namedBindings) return;
  if (ts.isNamespaceImport(clause.namedBindings)) { conflicts.add(clause.namedBindings.name.text); return; }
  for (const el of clause.namedBindings.elements) {
    if (clause.isTypeOnly || el.isTypeOnly || el.propertyName) conflicts.add(el.name.text);
    else byLocal.set(el.name.text, info);
  }
}

function collectFileBindings(sf: ts.SourceFile): FileBindings {
  const valueImportsByLocalName = new Map<string, ImportInfo>();
  const conflictingModuleNames = new Set<string>();
  const moduleValueDeclPos = new Map<string, number>();
  const valueNamedImportDecls: ImportInfo[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      collectImportBindings(stmt, valueImportsByLocalName, conflictingModuleNames, valueNamedImportDecls);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        const names = new Set<string>();
        collectBindingNames(decl.name, names);
        for (const name of names) moduleValueDeclPos.set(name, decl.getStart(sf));
      }
    } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name) {
      moduleValueDeclPos.set(stmt.name.text, stmt.getStart(sf));
    } else if (ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) {
      conflictingModuleNames.add(stmt.name.text);
    }
  }
  return { valueImportsByLocalName, conflictingModuleNames, moduleValueDeclPos, valueNamedImportDecls };
}

function isDeclaredInStatements(stmts: readonly ts.Statement[], name: string): boolean {
  for (const stmt of stmts) {
    if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some((d) => bindingNamesHas(d.name, name))) {
      return true;
    }
    if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name?.text === name) {
      return true;
    }
  }
  return false;
}

function isLexicallyShadowed(node: ts.Node, name: string): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur && !ts.isSourceFile(cur)) {
    if (ts.isBlock(cur) && isDeclaredInStatements(cur.statements, name)) return true;
    if (ts.isCatchClause(cur) && cur.variableDeclaration && bindingNamesHas(cur.variableDeclaration.name, name)) return true;
    if ((ts.isForStatement(cur) || ts.isForInStatement(cur) || ts.isForOfStatement(cur)) &&
      cur.initializer && ts.isVariableDeclarationList(cur.initializer) &&
      cur.initializer.declarations.some((d) => bindingNamesHas(d.name, name))) return true;
    if (ts.isFunctionLike(cur)) {
      if (cur.parameters.some((p) => bindingNamesHas(p.name, name))) return true;
      if ((ts.isFunctionExpression(cur) || ts.isFunctionDeclaration(cur)) && cur.name?.text === name) return true;
    }
    if (ts.isClassExpression(cur) && cur.name?.text === name) return true;
    cur = cur.parent;
  }
  return false;
}

function isInsideDeferredBody(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur && !ts.isSourceFile(cur)) {
    if (ts.isFunctionDeclaration(cur) || ts.isFunctionExpression(cur) || ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur) || ts.isGetAccessorDeclaration(cur) || ts.isSetAccessorDeclaration(cur)) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function findPropertyAssignment(litNode: ts.StringLiteralLike): ts.PropertyAssignment | null {
  let cur: ts.Node = litNode;
  while (cur.parent) {
    const parent = cur.parent;
    if (ts.isParenthesizedExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isNonNullExpression(parent)) {
      cur = parent;
      continue;
    }
    return ts.isPropertyAssignment(parent) && parent.initializer === cur ? parent : null;
  }
  return null;
}

function isInsideSpread(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur && !ts.isSourceFile(cur)) {
    if (ts.isSpreadAssignment(cur) || ts.isSpreadElement(cur)) return true;
    if (ts.isPropertyAssignment(cur)) return false;
    cur = cur.parent;
  }
  return false;
}

function isSameCatalogImport(
  checker: ts.TypeChecker,
  info: ImportInfo,
  entry: DomainLiteralSetEntry,
  repoRoot: string,
): boolean {
  const named = info.decl.importClause?.namedBindings;
  if (!named || !ts.isNamedImports(named)) return false;
  const el = named.elements.find((item) => item.name.text === entry.exportName);
  const sym = el ? checker.getSymbolAtLocation(el.name) : undefined;
  if (!sym) return false;
  const target = (sym.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(sym) : sym;
  const declFile = target.valueDeclaration?.getSourceFile().fileName;
  return Boolean(declFile && normalizeCatalogRelPath(repoRoot, declFile) === entry.definingFile);
}

function resolveLiteSpecifier(relPath: string, entry: DomainLiteralSetEntry): string | null {
  if (entry.exportedInPure) return "@inkade/core/pure";
  if (relPath.startsWith("packages/clipper-core/") || relPath.startsWith("apps/clipper/")) {
    if (entry.exportedInClipperLite) return "@inkade/core/clipper-lite";
    if (entry.exportedInProtocolLite) return "@inkade/core/protocol-lite";
    return entry.exportedInWorkerSafe ? "@inkade/core/worker-safe" : null;
  }
  if (relPath.startsWith("packages/editor/") || relPath.startsWith("packages/editor-host/")) {
    return entry.exportedInEditorLite ? "@inkade/core/editor-lite" : null;
  }
  if (relPath.startsWith("packages/sync-engine/")) {
    if (entry.exportedInWorkerSafe) return "@inkade/core/worker-safe";
    if (entry.exportedInProtocolLite) return "@inkade/core/protocol-lite";
    if (!relPath.startsWith("packages/sync-engine/src/browser") && entry.exportedInRoot) return "@inkade/core";
  }
  return null;
}

function resolveImportTarget(
  repoRoot: string,
  relPath: string,
  entry: DomainLiteralSetEntry,
  bindings: FileBindings,
  checker: ts.TypeChecker,
  coreGraph: ReadonlyMap<string, ReadonlySet<string>>,
  sf: ts.SourceFile,
  litNode: ts.StringLiteralLike,
): ImportTarget {
  const name = entry.exportName;
  if (bindings.conflictingModuleNames.has(name)) return { mode: "skip", reason: "shadowed_identifier" };
  const existing = bindings.valueImportsByLocalName.get(name);
  if (existing) {
    return isSameCatalogImport(checker, existing, entry, repoRoot)
      ? { mode: "existing" }
      : { mode: "skip", reason: "shadowed_identifier" };
  }
  const declPos = bindings.moduleValueDeclPos.get(name);
  if (relPath === entry.definingFile) {
    if (declPos !== undefined && litNode.getStart(sf) < declPos && !isInsideDeferredBody(litNode)) {
      return { mode: "skip", reason: "same_file_tdz_risk" };
    }
    return { mode: "same_file" };
  }
  if (declPos !== undefined) return { mode: "skip", reason: "shadowed_identifier" };
  if (relPath.startsWith("packages/core/src/")) {
    if (wouldCreateCoreCycle(coreGraph, relPath, entry.definingFile)) return { mode: "skip", reason: "potential_cycle" };
    const raw = relative(dirname(resolve(repoRoot, relPath)), resolve(repoRoot, entry.definingFile)).replaceAll("\\", "/");
    return { mode: "add", specifier: raw.startsWith(".") ? raw : `./${raw}` };
  }
  if (LITE_PREFIXES.some((prefix) => relPath.startsWith(prefix))) {
    const spec = resolveLiteSpecifier(relPath, entry);
    return spec ? { mode: "add", specifier: spec } : { mode: "skip", reason: "no_safe_subpath_export" };
  }
  const hasCoreVal = bindings.valueNamedImportDecls.some((item) => item.specifier === "@inkade/core");
  const hasPureVal = bindings.valueNamedImportDecls.some((item) => item.specifier === "@inkade/core/pure");
  if (hasCoreVal && entry.exportedInRoot) return { mode: "add", specifier: "@inkade/core" };
  if (hasPureVal && entry.exportedInPure) return { mode: "add", specifier: "@inkade/core/pure" };
  if (entry.exportedInRoot) return { mode: "add", specifier: "@inkade/core" };
  if (entry.exportedInPure) return { mode: "add", specifier: "@inkade/core/pure" };
  return { mode: "skip", reason: "no_safe_subpath_export" };
}

function buildImportInsertEdit(sf: ts.SourceFile, text: string, info: ImportInfo, names: readonly string[]): TextEdit {
  const named = info.decl.importClause?.namedBindings;
  if (!named || !ts.isNamedImports(named)) throw new Error(`Expected NamedImports for ${info.specifier}`);
  const last = named.elements[named.elements.length - 1];
  const openPos = named.getStart(sf);
  const closePos = named.getEnd() - 1;
  if (!last) return { start: openPos + 1, end: closePos, replacement: ` ${names.join(", ")} ` };
  if (!text.slice(openPos, closePos + 1).includes("\n")) {
    return { start: last.getEnd(), end: last.getEnd(), replacement: `, ${names.join(", ")}` };
  }
  const lineStart = text.lastIndexOf("\n", last.getStart(sf)) + 1;
  const indent = /^\s*/.exec(text.slice(lineStart, last.getStart(sf)))?.[0] ?? "  ";
  const between = text.slice(last.getEnd(), closePos);
  const commaIdx = between.indexOf(",");
  const hasTrailingComma = commaIdx >= 0;
  const insertPos = hasTrailingComma ? last.getEnd() + commaIdx + 1 : last.getEnd();
  const formatted = names.map((n) => `\n${indent}${n}${hasTrailingComma ? "," : ""}`).join("");
  return { start: insertPos, end: insertPos, replacement: `${hasTrailingComma ? "" : ","}${formatted}` };
}

function buildImportEdits(
  sf: ts.SourceFile,
  text: string,
  bindings: FileBindings,
  neededBySpec: ReadonlyMap<string, ReadonlySet<string>>,
): TextEdit[] {
  const edits: TextEdit[] = [];
  const newLines: string[] = [];
  for (const [spec, nameSet] of [...neededBySpec.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const names = [...nameSet].sort((a, b) => a.localeCompare(b));
    if (names.length === 0) continue;
    const existing = bindings.valueNamedImportDecls.find((item) => item.specifier === spec);
    if (existing) edits.push(buildImportInsertEdit(sf, text, existing, names));
    else newLines.push(`import { ${names.join(", ")} } from "${spec}";`);
  }
  if (newLines.length === 0) return edits;
  let lastImportEnd = -1;
  for (const stmt of sf.statements) if (ts.isImportDeclaration(stmt)) lastImportEnd = stmt.getEnd();
  if (lastImportEnd >= 0) {
    edits.push({ start: lastImportEnd, end: lastImportEnd, replacement: `\n${newLines.join("\n")}` });
    return edits;
  }
  let offset = 0;
  if (text.startsWith("#!")) {
    const nl = text.indexOf("\n");
    offset = nl >= 0 ? nl + 1 : text.length;
  }
  for (const stmt of sf.statements) {
    if (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression)) offset = Math.max(offset, stmt.getEnd());
    else break;
  }
  edits.push({ start: offset, end: offset, replacement: `${offset > 0 ? "\n" : ""}${newLines.join("\n")}\n` });
  return edits;
}

function evaluateCandidateLiteral(
  repoRoot: string,
  relPath: string,
  sf: ts.SourceFile,
  node: ts.StringLiteralLike,
  checker: ts.TypeChecker,
  catalog: DomainLiteralCatalog,
  bindings: FileBindings,
  coreGraph: Map<string, Set<string>>,
): { readonly edit?: TextEdit; readonly skip?: SkipEntry; readonly addImport?: readonly [string, string, string] } | null {
  const hit = analyzeDomainLiteralWrite(node, checker, catalog, relPath);
  if (!hit) return null;
  const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const detail = `"${hit.literal}" -> ${hit.setName}.byKey.${hit.memberKey}`;
  const skip = (reason: string) => ({ skip: { file: relPath, line, reason, detail } });
  if (hit.kind !== "property_assignment") return skip(`non_property_kind:${hit.kind}`);
  if (isInsideSpread(node)) return skip("spread");
  const propAssign = findPropertyAssignment(node);
  if (!propAssign || ts.isComputedPropertyName(propAssign.name)) return skip("computed_property_key");
  if (isLexicallyShadowed(node, hit.setName)) return skip("shadowed_identifier");
  const entry = catalog.byName.get(hit.setName);
  if (!entry) return skip("missing_catalog_entry");
  const target = resolveImportTarget(repoRoot, relPath, entry, bindings, checker, coreGraph, sf, node);
  if (target.mode === "skip") return skip(target.reason);
  const edit: TextEdit = { start: node.getStart(sf), end: node.getEnd(), replacement: `${hit.setName}.byKey.${hit.memberKey}` };
  return target.mode === "add" ? { edit, addImport: [target.specifier, entry.exportName, entry.definingFile] } : { edit };
}

function processSourceFile(
  repoRoot: string,
  relPath: string,
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  catalog: DomainLiteralCatalog,
  coreGraph: Map<string, Set<string>>,
  skips: SkipEntry[],
): { readonly replaced: number; readonly updatedText: string | null } {
  const bindings = collectFileBindings(sf);
  const neededBySpec = new Map<string, Set<string>>();
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const outcome = evaluateCandidateLiteral(repoRoot, relPath, sf, node, checker, catalog, bindings, coreGraph);
      if (outcome?.skip) skips.push(outcome.skip);
      if (outcome?.edit) edits.push(outcome.edit);
      if (outcome?.addImport) {
        const [spec, name, definingFile] = outcome.addImport;
        const set = neededBySpec.get(spec) ?? new Set<string>();
        set.add(name);
        neededBySpec.set(spec, set);
        if (relPath.startsWith("packages/core/src/")) {
          const edges = coreGraph.get(relPath) ?? new Set<string>();
          edges.add(definingFile);
          coreGraph.set(relPath, edges);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (edits.length === 0) return { replaced: 0, updatedText: null };
  const text = sf.getFullText();
  const allEdits = [...edits, ...buildImportEdits(sf, text, bindings, neededBySpec)]
    .sort((a, b) => b.start - a.start || b.end - a.end);
  let output = text;
  for (const e of allEdits) output = `${output.slice(0, e.start)}${e.replacement}${output.slice(e.end)}`;
  return { replaced: edits.length, updatedText: output };
}

function main(): void {
  const args = parseCliArgs(process.argv.slice(2));
  const catalog = getDomainLiteralCatalog(REPO_ROOT);
  const selectedPackages = args.packages
    ? ALL_PACKAGES.filter((pkg) => args.packages?.includes(pkg))
    : [...ALL_PACKAGES];
  const coreGraph = buildCoreValueGraph(REPO_ROOT);
  const scanned = new Set<string>();
  const skips: SkipEntry[] = [];
  let modifiedFiles = 0;
  let totalReplaced = 0;

  for (const pkg of selectedPackages) {
    for (const cfgName of ["tsconfig.json", "tsconfig.verify.json"] as const) {
      const tsconfigPath = resolve(REPO_ROOT, pkg, cfgName);
      if (!existsSync(tsconfigPath)) continue;
      const parsed = loadTsConfig(tsconfigPath);
      const program = ts.createProgram(parsed.fileNames, parsed.options);
      const checker = program.getTypeChecker();
      for (const sf of program.getSourceFiles()) {
        const relPath = normalizeCatalogRelPath(REPO_ROOT, sf.fileName);
        const inScope = !args.scopes?.length || args.scopes.some((s) => relPath === s || relPath.startsWith(`${s}/`));
        if (!relPath.startsWith(`${pkg}/`) || scanned.has(relPath) || !inScope) continue;
        if (isExcludedDomainLiteralFile(relPath) || isSqlSchemaExemptFile(relPath) || isWriteSiteExemptFile(relPath)) continue;
        if (pkg === "packages/editor-host" && !relPath.startsWith("packages/editor-host/src/")) continue;
        scanned.add(relPath);
        const res = processSourceFile(REPO_ROOT, relPath, sf, checker, catalog, coreGraph, skips);
        if (res.replaced > 0 && res.updatedText !== null) {
          modifiedFiles += 1;
          totalReplaced += res.replaced;
          if (!args.dryRun) writeFileSync(resolve(REPO_ROOT, relPath), res.updatedText, "utf8");
        }
      }
    }
  }

  console.log(`[codemod:domain-writes] ${args.dryRun ? "DRY RUN" : "APPLIED"}: scannedFiles=${scanned.size} modifiedFiles=${modifiedFiles} replaced=${totalReplaced} skipped=${skips.length}`);
  if (skips.length > 0) {
    const byReason: Record<string, number> = {};
    for (const s of skips) byReason[s.reason] = (byReason[s.reason] ?? 0) + 1;
    console.log(`[codemod:domain-writes] skips by reason: ${JSON.stringify(byReason)}`);
    for (const s of skips) console.log(`  - ${s.file}:${s.line} [${s.reason}] ${s.detail}`);
  }
}

if (import.meta.main) main();
