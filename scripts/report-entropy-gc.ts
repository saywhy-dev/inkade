#!/usr/bin/env bun
/**
 * Read-only technical-debt entropy GC hotspot report.
 *
 *   bun run report:entropy-gc             # Markdown summary (default)
 *   bun run report:entropy-gc -- --json   # Machine-readable JSON summary
 *
 * Reuses `scripts/check-code-health.ts`, `scripts/lib/code-health-report.ts`,
 * `scripts/lib/fs-walk.ts`, `scripts/lib/domain-literal-open-strings.ts`,
 * `scripts/check-domain-literals.ts`, and `.eslint-suppressions/*.json`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import * as ts from "typescript";
import {
  DECLARATIVE_DATA_FILE_RE,
  WORKSPACE_ROOTS,
  cyclomaticComplexity,
} from "./check-code-health.ts";
import {
  MAX_AMBIGUOUS_TYPE_UNION_HITS,
  MAX_CORE_RAW_ENUM_HITS,
  MAX_DOMAIN_TYPE_UNION_HITS,
  MAX_DOMAIN_WRITE_SITE_HITS,
  auditDomainLiterals,
} from "./check-domain-literals.ts";
import { isFunctionBoundary, unwrapTsExprNode } from "./lib/catch-logging-audit.ts";
import { measureFunctionSpan } from "./lib/code-health-report.ts";
import { OPEN_STRING_REGISTRY } from "./lib/domain-literal-open-strings.ts";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";
import {
  createSharedTsProgramCache,
  type SharedTsProgramCache,
} from "./lib/shared-ts-program-cache.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SCAN_DIRS = [...WORKSPACE_ROOTS, "scripts"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".js", ".mts", ".cts"] as const;
const FILE_LINE_THRESHOLD = 750;
const FUNCTION_LINE_THRESHOLD = 180;
const FUNCTION_CC_THRESHOLD = 28;
const TOP_LIMIT = 10;

interface FileHotspot {
  readonly file: string;
  readonly lines: number;
}

interface FunctionHotspot {
  readonly file: string;
  readonly name: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly lines: number;
  readonly kind: "named" | "inline";
}

interface ComplexityHotspot {
  readonly file: string;
  readonly name: string;
  readonly startLine: number;
  readonly cc: number;
  readonly kind: "named" | "inline";
}

interface FileCountEntry {
  readonly file: string;
  readonly count: number;
}

interface RuleCountEntry {
  readonly rule: string;
  readonly count: number;
}

interface SuppressionSummary {
  readonly files: number;
  readonly totalEntries: number;
  readonly byRule: readonly RuleCountEntry[];
  readonly topFiles: readonly FileCountEntry[];
}

interface EntropyGcReport {
  readonly scannedFiles: number;
  readonly productionFiles: number;
  readonly thresholds: {
    readonly fileLinesGt: number;
    readonly functionLinesGt: number;
    readonly functionCcGte: number;
  };
  readonly largeFiles: readonly FileHotspot[];
  readonly longFunctions: readonly FunctionHotspot[];
  readonly highComplexityFunctions: readonly ComplexityHotspot[];
  readonly eslintSuppressions: SuppressionSummary;
  readonly openStringRegistry: {
    readonly total: number;
    readonly byCategory: Readonly<Record<string, number>>;
  };
  readonly domainLiterals: {
    readonly scannedFiles: number;
    readonly bucketA: number;
    readonly ambiguous: number;
    readonly duplicateSubsets: number;
    readonly unregisteredBucketB: number;
    readonly staleRegistry: number;
    readonly missingSwitches: number;
    readonly typeUnions: string;
    readonly ambiguousTypeUnions: string;
    readonly coreRawEnums: string;
    readonly writeSites: string;
  };
  readonly productionJsonParse: {
    readonly totalCalls: number;
    readonly totalFiles: number;
    readonly topFiles: readonly FileCountEntry[];
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scriptKindForPath(relPath: string): ts.ScriptKind {
  if (relPath.endsWith(".tsx") || relPath.endsWith(".jsx")) return ts.ScriptKind.TSX;
  if (relPath.endsWith(".js") || relPath.endsWith(".mjs") || relPath.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function getFunctionLabel(node: ts.Node, sourceFile: ts.SourceFile, startLine: number): {
  readonly name: string;
  readonly kind: "named" | "inline";
} {
  if (ts.isFunctionDeclaration(node) && node.name) {
    return { name: node.name.text, kind: "named" };
  }
  if (ts.isConstructorDeclaration(node)) {
    return { name: "constructor", kind: "named" };
  }
  if (ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
    return { name: node.name.getText(sourceFile), kind: "named" };
  }
  const parent = node.parent;
  if (
    parent &&
    ts.isVariableDeclaration(parent) &&
    ts.isIdentifier(parent.name) &&
    parent.initializer === node
  ) {
    return { name: parent.name.text, kind: "named" };
  }
  return { name: `<inline:L${startLine}>`, kind: "inline" };
}

function isJsonParseCallExpr(node: ts.CallExpression): boolean {
  const callee = unwrapTsExprNode(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "parse") return false;
  const receiver = unwrapTsExprNode(callee.expression);
  if (ts.isIdentifier(receiver) && receiver.text === "JSON") return true;
  if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === "JSON") {
    const root = unwrapTsExprNode(receiver.expression);
    return (
      ts.isIdentifier(root) &&
      (root.text === "globalThis" || root.text === "window" || root.text === "self")
    );
  }
  return false;
}

const TEST_FIXTURE_PATH_RE = /(?:^|\/)(?:test-utils|__tests__|src\/test)\/|test-helpers/;

function isProductionWorkspaceFile(relPath: string): boolean {
  if (TEST_FIXTURE_PATH_RE.test(relPath)) return false;
  return WORKSPACE_ROOTS.some((root) => relPath.startsWith(`${root}/`));
}

function scanSourceHotspots(
  repoRoot: string,
  sharedCache?: SharedTsProgramCache,
): {
  readonly scannedFiles: number;
  readonly productionFiles: number;
  readonly largeFiles: readonly FileHotspot[];
  readonly longFunctions: readonly FunctionHotspot[];
  readonly highComplexityFunctions: readonly ComplexityHotspot[];
  readonly productionJsonParse: EntropyGcReport["productionJsonParse"];
} {
  const files = walkFiles(SCAN_DIRS, {
    rootDir: repoRoot,
    extensions: SOURCE_EXTENSIONS,
    extraIgnoreDirs: ["locales"],
    excludeTestFiles: true,
    excludeDeclarations: true,
  });

  const largeFiles: FileHotspot[] = [];
  const longFunctions: FunctionHotspot[] = [];
  const highComplexityFunctions: ComplexityHotspot[] = [];
  const jsonParseByFile = new Map<string, number>();
  let productionFiles = 0;
  let totalJsonParseCalls = 0;

  for (const absPath of files) {
    const relPath = normalizePosixPath(relative(repoRoot, absPath));
    const isProd = isProductionWorkspaceFile(relPath);
    if (isProd) productionFiles += 1;
    const cachedSf = sharedCache?.getCachedSourceFileByPath(absPath);
    const text = cachedSf ? cachedSf.text : readFileSync(absPath, "utf8");
    const lineCount = text.length === 0 ? 0 : text.split("\n").length;
    if (lineCount > FILE_LINE_THRESHOLD && !DECLARATIVE_DATA_FILE_RE.test(relPath)) {
      largeFiles.push({ file: relPath, lines: lineCount });
    }
    const sourceFile =
      cachedSf ??
      ts.createSourceFile(
        relPath,
        text,
        ts.ScriptTarget.Latest,
        true,
        scriptKindForPath(relPath),
      );
    const visit = (node: ts.Node): void => {
      if (isFunctionBoundary(node)) {
        const { startLine, endLine, span } = measureFunctionSpan(node, sourceFile);
        const label = getFunctionLabel(node, sourceFile, startLine);
        if (span > FUNCTION_LINE_THRESHOLD) {
          longFunctions.push({
            file: relPath,
            name: label.name,
            startLine,
            endLine,
            lines: span,
            kind: label.kind,
          });
        }
        const cc = cyclomaticComplexity(node);
        if (cc >= FUNCTION_CC_THRESHOLD) {
          highComplexityFunctions.push({
            file: relPath,
            name: label.name,
            startLine,
            cc,
            kind: label.kind,
          });
        }
      }
      if (isProd && ts.isCallExpression(node) && isJsonParseCallExpr(node)) {
        totalJsonParseCalls += 1;
        jsonParseByFile.set(relPath, (jsonParseByFile.get(relPath) ?? 0) + 1);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  largeFiles.sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file));
  longFunctions.sort(
    (a, b) => b.lines - a.lines || a.file.localeCompare(b.file) || a.startLine - b.startLine,
  );
  highComplexityFunctions.sort(
    (a, b) => b.cc - a.cc || a.file.localeCompare(b.file) || a.startLine - b.startLine,
  );
  const jsonParseTopFiles = [...jsonParseByFile.entries()]
    .map(([file, count]) => ({ file, count }))
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))
    .slice(0, TOP_LIMIT);

  return {
    scannedFiles: files.length,
    productionFiles,
    largeFiles,
    longFunctions,
    highComplexityFunctions,
    productionJsonParse: {
      totalCalls: totalJsonParseCalls,
      totalFiles: jsonParseByFile.size,
      topFiles: jsonParseTopFiles,
    },
  };
}

function summarizeEslintSuppressions(repoRoot: string): SuppressionSummary {
  const dir = resolve(repoRoot, ".eslint-suppressions");
  if (!existsSync(dir)) {
    return { files: 0, totalEntries: 0, byRule: [], topFiles: [] };
  }
  const byRule = new Map<string, number>();
  const byFile = new Map<string, number>();
  let totalEntries = 0;

  for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".json")).sort()) {
    const raw: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
    if (!isRecord(raw)) continue;
    for (const [filePath, ruleMap] of Object.entries(raw)) {
      if (!isRecord(ruleMap)) continue;
      let fileTotal = 0;
      for (const [ruleId, meta] of Object.entries(ruleMap)) {
        if (!isRecord(meta) || typeof meta.count !== "number" || !Number.isFinite(meta.count)) {
          continue;
        }
        const count = meta.count;
        byRule.set(ruleId, (byRule.get(ruleId) ?? 0) + count);
        fileTotal += count;
        totalEntries += count;
      }
      if (fileTotal > 0) {
        byFile.set(filePath, (byFile.get(filePath) ?? 0) + fileTotal);
      }
    }
  }

  return {
    files: byFile.size,
    totalEntries,
    byRule: [...byRule.entries()]
      .map(([rule, count]) => ({ rule, count }))
      .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule)),
    topFiles: [...byFile.entries()]
      .map(([file, count]) => ({ file, count }))
      .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))
      .slice(0, TOP_LIMIT),
  };
}

function summarizeOpenStringRegistry(): EntropyGcReport["openStringRegistry"] {
  const byCategory: Record<string, number> = {};
  for (const entry of OPEN_STRING_REGISTRY) {
    byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1;
  }
  return {
    total: OPEN_STRING_REGISTRY.length,
    byCategory: Object.fromEntries(
      Object.entries(byCategory).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ),
  };
}

function buildEntropyGcReport(repoRoot: string = REPO_ROOT): EntropyGcReport {
  const sharedCache = createSharedTsProgramCache(repoRoot);
  // Run domain-literal audit first so scanSourceHotspots reuses parsed SourceFiles from cache.
  const domainReport = auditDomainLiterals(repoRoot, null, sharedCache);
  const sourceStats = scanSourceHotspots(repoRoot, sharedCache);
  return {
    scannedFiles: sourceStats.scannedFiles,
    productionFiles: sourceStats.productionFiles,
    thresholds: {
      fileLinesGt: FILE_LINE_THRESHOLD,
      functionLinesGt: FUNCTION_LINE_THRESHOLD,
      functionCcGte: FUNCTION_CC_THRESHOLD,
    },
    largeFiles: sourceStats.largeFiles,
    longFunctions: sourceStats.longFunctions,
    highComplexityFunctions: sourceStats.highComplexityFunctions,
    eslintSuppressions: summarizeEslintSuppressions(repoRoot),
    openStringRegistry: summarizeOpenStringRegistry(),
    domainLiterals: {
      scannedFiles: domainReport.scannedFiles,
      bucketA: domainReport.bucketAHits.total,
      ambiguous: domainReport.ambiguousBucketAHits.total,
      duplicateSubsets: domainReport.duplicateSubsetHits.total,
      unregisteredBucketB: domainReport.unregisteredBucketBHits.total,
      staleRegistry: domainReport.staleRegistryEntries.length,
      missingSwitches: domainReport.missingExhaustiveSwitches.total,
      typeUnions: `${domainReport.typeUnionHits.total}/${MAX_DOMAIN_TYPE_UNION_HITS}`,
      ambiguousTypeUnions: `${domainReport.ambiguousTypeUnions.total}/${MAX_AMBIGUOUS_TYPE_UNION_HITS}`,
      coreRawEnums: `${domainReport.coreRawEnumArrays.total}/${MAX_CORE_RAW_ENUM_HITS}`,
      writeSites: `${domainReport.writeSiteHits.total}/${MAX_DOMAIN_WRITE_SITE_HITS}`,
    },
    productionJsonParse: sourceStats.productionJsonParse,
  };
}

function formatMarkdownReport(report: EntropyGcReport): string {
  const lines: string[] = [
    "# Inkade Entropy GC Hotspot Report",
    "",
    `- Scanned files: **${report.scannedFiles}** (production: **${report.productionFiles}**; tests, declarations, and locales excluded)`,
    `- Thresholds: files \`>${report.thresholds.fileLinesGt}L\`, functions \`>${report.thresholds.functionLinesGt}L\`, cyclomatic complexity \`CC>=${report.thresholds.functionCcGte}\``,
    "",
    `## 1. Logic files > ${report.thresholds.fileLinesGt}L (${report.largeFiles.length})`,
    "",
  ];
  if (report.largeFiles.length === 0) {
    lines.push("_None._");
  } else {
    lines.push("| Lines | File |", "| ---: | :--- |");
    for (const item of report.largeFiles) lines.push(`| ${item.lines} | \`${item.file}\` |`);
  }

  lines.push("", `## 2. Functions > ${report.thresholds.functionLinesGt}L (${report.longFunctions.length})`, "");
  if (report.longFunctions.length === 0) {
    lines.push("_None._");
  } else {
    lines.push("| Lines | Function | Kind | File |", "| ---: | :--- | :--- | :--- |");
    for (const item of report.longFunctions) {
      lines.push(
        `| ${item.lines} | \`${item.name}\` | ${item.kind} | \`${item.file}:${item.startLine}-${item.endLine}\` |`,
      );
    }
  }

  lines.push(
    "",
    `## 3. Functions with CC >= ${report.thresholds.functionCcGte} (${report.highComplexityFunctions.length})`,
    "",
  );
  if (report.highComplexityFunctions.length === 0) {
    lines.push("_None._");
  } else {
    lines.push("| CC | Function | Kind | File |", "| ---: | :--- | :--- | :--- |");
    for (const item of report.highComplexityFunctions) {
      lines.push(`| ${item.cc} | \`${item.name}\` | ${item.kind} | \`${item.file}:${item.startLine}\` |`);
    }
  }

  lines.push(
    "",
    `## 4. ESLint suppressions (${report.eslintSuppressions.totalEntries} entries across ${report.eslintSuppressions.files} files)`,
    "",
    "### By rule",
    "",
    "| Rule | Count |",
    "| :--- | ---: |",
  );
  for (const item of report.eslintSuppressions.byRule) {
    lines.push(`| \`${item.rule}\` | ${item.count} |`);
  }
  lines.push("", "### Top 10 files", "", "| Count | File |", "| ---: | :--- |");
  for (const item of report.eslintSuppressions.topFiles) {
    lines.push(`| ${item.count} | \`${item.file}\` |`);
  }

  lines.push(
    "",
    "## 5. OPEN_STRING_REGISTRY & check:domain-literals",
    "",
    `- \`OPEN_STRING_REGISTRY\`: **${report.openStringRegistry.total}** entries (${Object.entries(report.openStringRegistry.byCategory).map(([k, v]) => `\`${k}\`=${v}`).join(", ")})`,
    `- \`check:domain-literals\` (${report.domainLiterals.scannedFiles} files): bucketA=${report.domainLiterals.bucketA}, ambiguous=${report.domainLiterals.ambiguous}, duplicateSubsets=${report.domainLiterals.duplicateSubsets}, unregisteredBucketB=${report.domainLiterals.unregisteredBucketB}, staleRegistry=${report.domainLiterals.staleRegistry}, missingSwitches=${report.domainLiterals.missingSwitches}, typeUnions=${report.domainLiterals.typeUnions}, ambiguousTypeUnions=${report.domainLiterals.ambiguousTypeUnions}, coreRawEnums=${report.domainLiterals.coreRawEnums}, writeSites=${report.domainLiterals.writeSites}`,
    "",
    `## 6. Production bare JSON.parse (${report.productionJsonParse.totalCalls} calls across ${report.productionJsonParse.totalFiles} files)`,
    "",
    "| Calls | File |",
    "| ---: | :--- |",
  );
  for (const item of report.productionJsonParse.topFiles) {
    lines.push(`| ${item.count} | \`${item.file}\` |`);
  }
  return `${lines.join("\n")}\n`;
}

function main(): void {
  const killTimer = setTimeout(() => {
    console.error("[report:entropy-gc] FATAL: self-kill timeout (180s) reached");
    process.exit(124);
  }, 180_000);
  try {
    const jsonMode = process.argv.includes("--json");
    const report = buildEntropyGcReport(REPO_ROOT);
    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      process.stdout.write(formatMarkdownReport(report));
    }
  } finally {
    clearTimeout(killTimer);
  }
}

if (import.meta.main) {
  main();
}
