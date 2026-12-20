/**
 * Dry-run mutation target coverage audit matching CI's fail-closed protected-source check
 * without executing mutants. Also supports enumerating all unprotected protected files repo-wide.
 */
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { normalizePosixPath, walkFiles } from "./fs-walk.ts";

export interface MutationCoverageTargetRef {
  readonly file: string;
  readonly retired?: boolean | undefined;
}

export interface MutationTargetCoverageReport {
  readonly passed: boolean;
  readonly checked: readonly string[];
  readonly covered: readonly string[];
  readonly retired: readonly string[];
  readonly zeroMutantBarrels: readonly string[];
  readonly unprotected: readonly string[];
}

export interface AuditMutationTargetCoverageOptions {
  readonly mutateFiles: readonly string[];
  readonly targets: readonly MutationCoverageTargetRef[];
  readonly repoRoot: string;
  readonly isProtected: (relPath: string) => boolean;
  readonly collectMutantCount: (relPath: string, sourceText: string) => number;
}

export function normalizeMutationRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isTypeOnlyImport(stmt: ts.ImportDeclaration): boolean {
  const c = stmt.importClause;
  if (!c) return false;
  if (c.isTypeOnly) return true;
  return (
    !c.name &&
    c.namedBindings !== undefined &&
    ts.isNamedImports(c.namedBindings) &&
    c.namedBindings.elements.length > 0 &&
    c.namedBindings.elements.every((el) => el.isTypeOnly)
  );
}

/**
 * A changed protected source may only skip `--mutate` when it is retired or an on-disk pure
 * re-export/type barrel with zero AST mutants and no executable statements (DEF-04).
 */
function isOnDiskZeroMutantBarrel(
  baseRepoRoot: string,
  relFile: string,
  collectMutantCount: (relPath: string, sourceText: string) => number,
): boolean {
  const absPath = resolve(baseRepoRoot, relFile);
  if (!existsSync(absPath)) return false;
  const sourceText = readFileSync(absPath, "utf8");
  if (collectMutantCount(relFile, sourceText) !== 0) return false;
  const extKind: Readonly<Record<string, ts.ScriptKind>> = {
    ".tsx": ts.ScriptKind.TSX,
    ".jsx": ts.ScriptKind.JSX,
    ".js": ts.ScriptKind.JS,
    ".mjs": ts.ScriptKind.JS,
    ".cjs": ts.ScriptKind.JS,
  };
  const kind = extKind[relFile.slice(relFile.lastIndexOf("."))] ?? ts.ScriptKind.TS;
  const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.Latest, true, kind);
  return sf.statements.every(
    (s) =>
      (ts.isExportDeclaration(s) && s.moduleSpecifier !== undefined) ||
      ts.isTypeAliasDeclaration(s) ||
      ts.isInterfaceDeclaration(s) ||
      (ts.isImportDeclaration(s) && isTypeOnlyImport(s)) ||
      ts.isEmptyStatement(s),
  );
}

export function auditMutationTargetCoverage(
  options: AuditMutationTargetCoverageOptions,
): MutationTargetCoverageReport {
  const activeTargetFiles = new Set(
    options.targets
      .filter((t) => t.retired !== true)
      .map((t) => normalizeMutationRelPath(t.file)),
  );
  const retiredTargetFiles = new Set(
    options.targets
      .filter((t) => t.retired === true)
      .map((t) => normalizeMutationRelPath(t.file)),
  );

  const uniqueFiles = [...new Set(options.mutateFiles.map(normalizeMutationRelPath))].sort();
  const checked: string[] = [];
  const covered: string[] = [];
  const retired: string[] = [];
  const zeroMutantBarrels: string[] = [];
  const unprotected: string[] = [];

  for (const file of uniqueFiles) {
    if (!options.isProtected(file)) continue;
    checked.push(file);
    if (activeTargetFiles.has(file)) {
      covered.push(file);
    } else if (retiredTargetFiles.has(file)) {
      retired.push(file);
    } else if (isOnDiskZeroMutantBarrel(options.repoRoot, file, options.collectMutantCount)) {
      zeroMutantBarrels.push(file);
    } else {
      unprotected.push(file);
    }
  }

  return {
    passed: unprotected.length === 0,
    checked,
    covered,
    retired,
    zeroMutantBarrels,
    unprotected,
  };
}

export function auditAllProtectedMutationCoverage(
  options: Omit<AuditMutationTargetCoverageOptions, "mutateFiles">,
): MutationTargetCoverageReport {
  const allFiles = walkFiles(["packages", "apps"], {
    rootDir: options.repoRoot,
    extensions: [".ts", ".tsx", ".mts", ".cts"],
    excludeTestFiles: true,
    excludeDeclarations: true,
  });
  const relFiles = allFiles.map((abs) => normalizePosixPath(relative(options.repoRoot, abs)));
  return auditMutationTargetCoverage({ ...options, mutateFiles: relFiles });
}

export function formatMutationCoverageReport(
  report: MutationTargetCoverageReport,
  mode: "changed" | "all",
): string {
  const heading = mode === "all" ? "all protected sources" : "changed protected sources";
  if (report.checked.length === 0) return `[mutation:coverage] N/A: no ${heading} (checked=0).`;
  const lines = [
    `[mutation:coverage] ${heading}: checked=${report.checked.length}, covered=${report.covered.length}, retired=${report.retired.length}, zeroMutantBarrels=${report.zeroMutantBarrels.length}, unprotected=${report.unprotected.length}`,
  ];
  if (report.unprotected.length > 0) {
    lines.push(`[mutation:coverage] FAIL: ${report.unprotected.length} unprotected file(s):`);
    for (const file of report.unprotected) lines.push(`  - ${file}`);
  } else {
    lines.push("[mutation:coverage] PASS: target mapping only; configuration and kill rates not tested.");
  }
  return lines.join("\n");
}
