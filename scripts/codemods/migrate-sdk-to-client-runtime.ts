import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import * as ts from "typescript";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const SCAN_ROOTS = ["apps", "packages", "scripts", "e2e"] as const;
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".git",
  ".expo",
  ".expo-export",
  "src-tauri",
  "android",
  "ios",
  "web-dist",
  "drizzle",
  "codemods",
]);

interface ExportSets {
  readonly sdkRoot: ReadonlySet<string>;
  readonly sdkReact: ReadonlySet<string>;
  readonly runtimeRoot: ReadonlySet<string>;
  readonly runtimeControllers: ReadonlySet<string>;
}

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

interface ImportedItem {
  readonly name: string;
  readonly local: string;
  readonly isTypeOnly: boolean;
}

function toPosix(p: string): string {
  return p.replaceAll("\\", "/");
}

function parseFile(filePath: string, text: string): ts.SourceFile {
  const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
}

function resolveTsFile(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function collectDeclaredExportNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const hasExport = (node: ts.Node): boolean =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);

  for (const stmt of sf.statements) {
    if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name &&
      hasExport(stmt)
    ) {
      names.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt) && hasExport(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) names.add(decl.name.text);
      }
    } else if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        names.add(el.name.text);
      }
    }
  }
  return names;
}

function collectExportsRecursive(entryAbs: string, pkgBoundaryAbs: string, visited = new Set<string>()): Set<string> {
  const norm = resolve(entryAbs);
  if (visited.has(norm) || !existsSync(norm)) return new Set();
  visited.add(norm);
  const text = readFileSync(norm, "utf8");
  const sf = parseFile(norm, text);
  const names = collectDeclaredExportNames(sf);

  for (const stmt of sf.statements) {
    if (!ts.isExportDeclaration(stmt) || !stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) {
      continue;
    }
    const spec = stmt.moduleSpecifier.text;
    if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        names.add(el.name.text);
      }
      continue;
    }
    if (stmt.exportClause && ts.isNamespaceExport(stmt.exportClause)) {
      names.add(stmt.exportClause.name.text);
      continue;
    }
    // `export * from "..."`
    if (spec.startsWith(".")) {
      const target = resolveTsFile(norm, spec);
      if (target && target.startsWith(pkgBoundaryAbs)) {
        for (const n of collectExportsRecursive(target, pkgBoundaryAbs, visited)) {
          names.add(n);
        }
      }
    }
  }
  return names;
}

function buildExportSets(): ExportSets {
  const sdkSrc = resolve(REPO_ROOT, "packages/sdk/src");
  const runtimeSrc = resolve(REPO_ROOT, "packages/client-runtime/src");
  return {
    sdkRoot: collectExportsRecursive(join(sdkSrc, "index.ts"), sdkSrc),
    sdkReact: collectExportsRecursive(join(sdkSrc, "react/index.ts"), sdkSrc),
    runtimeRoot: collectExportsRecursive(join(runtimeSrc, "index.ts"), runtimeSrc),
    runtimeControllers: collectExportsRecursive(join(runtimeSrc, "controllers/index.ts"), runtimeSrc),
  };
}

function walkTsFiles(dirAbs: string, out: string[] = []): string[] {
  if (!existsSync(dirAbs)) return out;
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkTsFiles(join(dirAbs, entry.name), out);
    } else if (/\.(?:ts|tsx|mts|cts)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(join(dirAbs, entry.name));
    }
  }
  return out;
}

function formatImportDecl(
  source: string,
  items: readonly ImportedItem[],
  declarationIsTypeOnly: boolean,
  quote: string,
): string {
  const allTypeOnly = declarationIsTypeOnly || items.every((i) => i.isTypeOnly);
  const specifiers = items.map((item) => {
    const typePrefix = !allTypeOnly && item.isTypeOnly ? "type " : "";
    return item.name === item.local
      ? `${typePrefix}${item.name}`
      : `${typePrefix}${item.name} as ${item.local}`;
  });
  const importPrefix = allTypeOnly ? "import type" : "import";
  const singleLine = `${importPrefix} { ${specifiers.join(", ")} } from ${quote}${source}${quote};`;
  if (singleLine.length <= 100 || specifiers.length <= 2) {
    return singleLine;
  }
  return `${importPrefix} {\n${specifiers.map((s) => `  ${s},`).join("\n")}\n} from ${quote}${source}${quote};`;
}

function formatReexportDecl(
  source: string,
  items: readonly ImportedItem[],
  declarationIsTypeOnly: boolean,
  quote: string,
): string {
  const allTypeOnly = declarationIsTypeOnly || items.every((i) => i.isTypeOnly);
  const specifiers = items.map((item) => {
    const typePrefix = !allTypeOnly && item.isTypeOnly ? "type " : "";
    return item.name === item.local
      ? `${typePrefix}${item.name}`
      : `${typePrefix}${item.name} as ${item.local}`;
  });
  const exportPrefix = allTypeOnly ? "export type" : "export";
  const singleLine = `${exportPrefix} { ${specifiers.join(", ")} } from ${quote}${source}${quote};`;
  if (singleLine.length <= 100 || specifiers.length <= 2) {
    return singleLine;
  }
  return `${exportPrefix} {\n${specifiers.map((s) => `  ${s},`).join("\n")}\n} from ${quote}${source}${quote};`;
}

function applyTextEdits(source: string, edits: readonly TextEdit[]): string {
  if (edits.length === 0) return source;
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = source;
  for (const edit of sorted) {
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
  }
  return out;
}

function groupNamedItems(
  items: readonly ImportedItem[],
  classify: (name: string) => string,
): Map<string, ImportedItem[]> {
  const groups = new Map<string, ImportedItem[]>();
  for (const item of items) {
    const target = classify(item.name);
    const list = groups.get(target);
    if (list) list.push(item);
    else groups.set(target, [item]);
  }
  return groups;
}

function computeRelativeSpecifier(fromFileAbs: string, toFileAbs: string): string {
  let rel = toPosix(relative(dirname(fromFileAbs), toFileAbs));
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

function migrateClientRuntimeInternalImports(
  fileAbs: string,
  sf: ts.SourceFile,
  exports: ExportSets,
  edits: TextEdit[],
  warnings: string[],
): void {
  const relFile = toPosix(relative(REPO_ROOT, fileAbs));
  const runtimeSrc = resolve(REPO_ROOT, "packages/client-runtime/src");
  const sdkSrc = resolve(REPO_ROOT, "packages/sdk/src");

  const rewriteSpec = (spec: string, items: readonly ImportedItem[] | null): Map<string, ImportedItem[]> | string | null => {
    if (!spec.startsWith(".")) return null;
    const rawTarget = posix.normalize(posix.join(posix.dirname(relFile), spec));
    const sdkReactCandidates = [
      "packages/sdk/src/react/provider.tsx",
      "packages/sdk/src/react/query-cache-bounds.ts",
    ];
    const sdkRootCandidates = [
      "packages/sdk/src/client.ts",
      "packages/sdk/src/errors.ts",
      "packages/sdk/src/http-transport.ts",
      "packages/sdk/src/query-keys.ts",
      "packages/sdk/src/query-invalidations.ts",
      "packages/sdk/src/entity-invalidation-dispatch.ts",
      "packages/sdk/src/sse.ts",
      "packages/sdk/src/property-index.ts",
      "packages/sdk/src/resources/documents.ts",
    ];

    // Check if the relative import jumped out of packages/client-runtime/src/ into packages/sdk/src/
    // Remember: before `git mv`, files at `packages/sdk/src/react/foo.ts` imported `../query-keys.ts`.
    // After `git mv` to `packages/client-runtime/src/foo.ts`, `../query-keys.ts` resolves to `packages/client-runtime/query-keys.ts`!
    const oldRelFile = relFile.startsWith("packages/client-runtime/src/controllers/")
      ? `packages/sdk/src/controllers/${relFile.slice("packages/client-runtime/src/controllers/".length)}`
      : `packages/sdk/src/react/${relFile.slice("packages/client-runtime/src/".length)}`;
    const oldTarget = posix.normalize(posix.join(posix.dirname(oldRelFile), spec));
    const target = rawTarget.startsWith("packages/sdk/src/") ? rawTarget : oldTarget;

    if (target === "packages/sdk/src/test-helpers.ts") {
      return computeRelativeSpecifier(fileAbs, join(runtimeSrc, "test-helpers/index.ts"));
    }
    if (sdkReactCandidates.includes(target)) {
      return "@inkade/sdk/react";
    }
    if (sdkRootCandidates.includes(target)) {
      return "@inkade/sdk";
    }
    if (target === "packages/sdk/src/react/index.ts") {
      if (!items) return null;
      return groupNamedItems(items, (name) =>
        exports.sdkReact.has(name)
          ? "@inkade/sdk/react"
          : computeRelativeSpecifier(fileAbs, join(runtimeSrc, "index.ts")),
      );
    }
    if (target === "packages/sdk/src/controllers/index.ts") {
      if (!items) return null;
      return groupNamedItems(items, (name) =>
        exports.runtimeControllers.has(name)
          ? computeRelativeSpecifier(fileAbs, join(runtimeSrc, "controllers/index.ts"))
          : "@inkade/sdk",
      );
    }
    if (target.startsWith("packages/sdk/src/") && !target.startsWith("packages/sdk/src/react/") && !target.startsWith("packages/sdk/src/controllers/")) {
      warnings.push(`${relFile}: unhandled relative SDK target ${target} (from "${spec}")`);
    }
    return null;
  };

  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    const quote = stmt.moduleSpecifier.getText(sf)[0] ?? '"';
    const clause = stmt.importClause;
    if (!clause || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
    const items: ImportedItem[] = clause.namedBindings.elements.map((el) => ({
      name: (el.propertyName ?? el.name).text,
      local: el.name.text,
      isTypeOnly: el.isTypeOnly,
    }));
    const result = rewriteSpec(spec, items);
    if (!result) continue;
    const isTypeOnly = clause.isTypeOnly;
    if (typeof result === "string") {
      edits.push({
        start: stmt.getStart(sf),
        end: stmt.getEnd(),
        replacement: formatImportDecl(result, items, isTypeOnly, quote),
      });
    } else {
      const replacement = [...result.entries()]
        .map(([src, group]) => formatImportDecl(src, group, isTypeOnly, quote))
        .join("\n");
      edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), replacement });
    }
  }
  void sdkSrc;
}

function migrateUiPackageRequirePaths(
  fileAbs: string,
  sf: ts.SourceFile,
  edits: TextEdit[],
): void {
  const knownTargets: readonly [string, string][] = [
    ["/ui/package.json", resolve(REPO_ROOT, "packages/ui/package.json")],
    ["/apps/web/package.json", resolve(REPO_ROOT, "apps/web/package.json")],
  ];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node)) {
      const match = knownTargets.find(([suffix]) => node.text.endsWith(suffix));
      if (match) {
        const expected = toPosix(relative(dirname(fileAbs), match[1]));
        if (node.text !== expected) {
          const quote = node.getText(sf)[0] ?? '"';
          edits.push({
            start: node.getStart(sf),
            end: node.getEnd(),
            replacement: `${quote}${expected}${quote}`,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function migrateSdkInternalTestHelpers(
  fileAbs: string,
  sf: ts.SourceFile,
  edits: TextEdit[],
): void {
  const sdkTestHelpersAbs = resolve(REPO_ROOT, "packages/sdk/src/test-helpers/index.ts");
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    if (!spec.endsWith("/test-helpers.ts") && spec !== "./test-helpers.ts") continue;
    const quote = stmt.moduleSpecifier.getText(sf)[0] ?? '"';
    const newSpec = computeRelativeSpecifier(fileAbs, sdkTestHelpersAbs);
    edits.push({
      start: stmt.moduleSpecifier.getStart(sf),
      end: stmt.moduleSpecifier.getEnd(),
      replacement: `${quote}${newSpec}${quote}`,
    });
  }
}

function migratePackageImports(
  fileAbs: string,
  sf: ts.SourceFile,
  exports: ExportSets,
  edits: TextEdit[],
  warnings: string[],
): void {
  const relFile = toPosix(relative(REPO_ROOT, fileAbs));
  // packages/client-runtime/src/index.ts intentionally re-exports shared Context symbols from @inkade/sdk/react.
  if (relFile === "packages/client-runtime/src/index.ts") return;

  const classifyFromSdkRoot = (name: string): string => {
    if (exports.sdkRoot.has(name)) return "@inkade/sdk";
    if (exports.runtimeControllers.has(name)) return "@inkade/client-runtime/controllers";
    if (exports.runtimeRoot.has(name)) return "@inkade/client-runtime";
    warnings.push(`${relFile}: unknown @inkade/sdk export "${name}"`);
    return "@inkade/sdk";
  };

  const classifyFromSdkReact = (name: string): string => {
    if (exports.sdkReact.has(name)) return "@inkade/sdk/react";
    if (exports.runtimeRoot.has(name)) return "@inkade/client-runtime";
    if (exports.runtimeControllers.has(name)) return "@inkade/client-runtime/controllers";
    warnings.push(`${relFile}: unknown @inkade/sdk/react export "${name}"`);
    return "@inkade/sdk/react";
  };

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (spec !== "@inkade/sdk" && spec !== "@inkade/sdk/react") continue;
      const clause = stmt.importClause;
      if (!clause || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
      const quote = stmt.moduleSpecifier.getText(sf)[0] ?? '"';
      const items: ImportedItem[] = clause.namedBindings.elements.map((el) => ({
        name: (el.propertyName ?? el.name).text,
        local: el.name.text,
        isTypeOnly: el.isTypeOnly,
      }));
      const classifier = spec === "@inkade/sdk" ? classifyFromSdkRoot : classifyFromSdkReact;
      const groups = groupNamedItems(items, classifier);
      if (groups.size === 1 && groups.has(spec)) continue;
      const replacement = [...groups.entries()]
        .map(([targetSrc, group]) => formatImportDecl(targetSrc, group, clause.isTypeOnly, quote))
        .join("\n");
      edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), replacement });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.exportClause &&
      ts.isNamedExports(stmt.exportClause)
    ) {
      const spec = stmt.moduleSpecifier.text;
      if (spec !== "@inkade/sdk" && spec !== "@inkade/sdk/react") continue;
      const quote = stmt.moduleSpecifier.getText(sf)[0] ?? '"';
      const items: ImportedItem[] = stmt.exportClause.elements.map((el) => ({
        name: (el.propertyName ?? el.name).text,
        local: el.name.text,
        isTypeOnly: el.isTypeOnly,
      }));
      const classifier = spec === "@inkade/sdk" ? classifyFromSdkRoot : classifyFromSdkReact;
      const groups = groupNamedItems(items, classifier);
      if (groups.size === 1 && groups.has(spec)) continue;
      const replacement = [...groups.entries()]
        .map(([targetSrc, group]) => formatReexportDecl(targetSrc, group, stmt.isTypeOnly, quote))
        .join("\n");
      edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), replacement });
    }
  }

  // Handle simple destructured dynamic imports: `const { ... } = await import("@inkade/sdk/react");`
  // Handle inline TS import types: `import("@inkade/sdk").IsolatedOwnerEscapeBundle`
  const visitDynamic = (node: ts.Node): void => {
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal) &&
      (node.argument.literal.text === "@inkade/sdk" || node.argument.literal.text === "@inkade/sdk/react") &&
      node.qualifier
    ) {
      const lit = node.argument.literal;
      const spec = lit.text;
      const quote = lit.getText(sf)[0] ?? '"';
      const rootName = ts.isQualifiedName(node.qualifier)
        ? node.qualifier.left.getText(sf)
        : node.qualifier.text;
      const classifier = spec === "@inkade/sdk" ? classifyFromSdkRoot : classifyFromSdkReact;
      const target = classifier(rootName);
      if (target !== spec) {
        edits.push({
          start: lit.getStart(sf),
          end: lit.getEnd(),
          replacement: `${quote}${target}${quote}`,
        });
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      ts.isAwaitExpression(node.initializer) &&
      ts.isCallExpression(node.initializer.expression) &&
      node.initializer.expression.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const arg0 = node.initializer.expression.arguments[0];
      if (arg0 && ts.isStringLiteral(arg0) && (arg0.text === "@inkade/sdk" || arg0.text === "@inkade/sdk/react")) {
        const spec = arg0.text;
        const quote = arg0.getText(sf)[0] ?? '"';
        const classifier = spec === "@inkade/sdk" ? classifyFromSdkRoot : classifyFromSdkReact;
        const targets = new Set(
          node.name.elements.map((el) =>
            classifier(el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.getText(sf)),
          ),
        );
        if (targets.size === 1) {
          const [only] = targets;
          if (only && only !== spec) {
            edits.push({
              start: arg0.getStart(sf),
              end: arg0.getEnd(),
              replacement: `${quote}${only}${quote}`,
            });
          }
        } else if (targets.size > 1) {
          warnings.push(`${relFile}: manual split needed for mixed dynamic import("${spec}")`);
        }
      }
    }
    ts.forEachChild(node, visitDynamic);
  };
  visitDynamic(sf);
}

function main(): void {
  const dryRun = process.argv.includes("--dry-run");
  const exports = buildExportSets();
  console.log(
    `[codemod] exports indexed: sdkRoot=${exports.sdkRoot.size} sdkReact=${exports.sdkReact.size} runtimeRoot=${exports.runtimeRoot.size} runtimeControllers=${exports.runtimeControllers.size}`,
  );

  const files: string[] = [];
  for (const root of SCAN_ROOTS) {
    walkTsFiles(resolve(REPO_ROOT, root), files);
  }
  files.sort();

  const warnings: string[] = [];
  let changedFiles = 0;
  let totalEdits = 0;

  for (const fileAbs of files) {
    const original = readFileSync(fileAbs, "utf8");
    if (
      !original.includes("@inkade/sdk") &&
      !original.includes("test-helpers.ts") &&
      !toPosix(relative(REPO_ROOT, fileAbs)).startsWith("packages/client-runtime/src/")
    ) {
      continue;
    }

    const sf = parseFile(fileAbs, original);
    const edits: TextEdit[] = [];
    const relFile = toPosix(relative(REPO_ROOT, fileAbs));

    if (relFile.startsWith("packages/client-runtime/src/")) {
      migrateClientRuntimeInternalImports(fileAbs, sf, exports, edits, warnings);
      migrateUiPackageRequirePaths(fileAbs, sf, edits);
    }
    if (relFile.startsWith("packages/sdk/src/")) {
      migrateSdkInternalTestHelpers(fileAbs, sf, edits);
    }
    migratePackageImports(fileAbs, sf, exports, edits, warnings);

    if (edits.length === 0) continue;
    const updated = applyTextEdits(original, edits);
    if (updated === original) continue;
    changedFiles += 1;
    totalEdits += edits.length;
    if (!dryRun) {
      writeFileSync(fileAbs, updated, "utf8");
    } else {
      console.log(`  [dry-run] ${relFile} (${edits.length} edits)`);
    }
  }

  console.log(`[codemod] ${dryRun ? "would change" : "changed"} ${changedFiles} files (${totalEdits} edits)`);
  if (warnings.length > 0) {
    console.log(`[codemod] warnings (${warnings.length}):`);
    for (const w of warnings) console.log(`  WARN: ${w}`);
  }
}

main();
