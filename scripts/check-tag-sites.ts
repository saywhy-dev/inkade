#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";

export interface TagSiteManifestEntry {
  readonly file: string;
  readonly role: string;
  readonly renameCoverage: string;
}

export interface TagSitesManifest {
  readonly registeredFiles: readonly TagSiteManifestEntry[];
}

export interface TagSiteScanResult {
  readonly file: string;
  readonly symbols: readonly string[];
}

export interface TagSitesAuditResult {
  readonly passed: boolean;
  readonly scannedFiles: number;
  readonly matchedFiles: readonly TagSiteScanResult[];
  readonly unregisteredFiles: readonly TagSiteScanResult[];
  readonly staleFiles: readonly string[];
  readonly errors: readonly string[];
}

const TARGET_ROOTS = ["packages", "apps"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx"] as const;
const NON_PRODUCTION_FILE_RE = /\.(?:test|spec|stories|story)\.(?:[cm]?[jt]sx?)$|\.d\.(?:[cm]?ts)$/;
const NON_PRODUCTION_DIR_RE =
  /(?:^|\/)(?:__tests__|__mocks__|test-utils|test-helpers|stories|e2e)\/|^apps\/server\/src\/test\//;

const TAG_IDENTIFIERS: ReadonlySet<string> = new Set([
  "tagAllowlist",
  "documentTags",
  "document_tags",
  "entity_tags",
  "entityTags",
  "rewriteSavedViewFilterJson",
]);

const TAG_SQL_TABLE_RE = /\b(document_tags|entity_tags)\b/;
const TAG_DIM_KEYS: ReadonlySet<string> = new Set(["dimId", "dimension", "field"]);
const COMPARISON_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

export function isNonTestTagAuditTarget(relPath: string): boolean {
  const normalized = normalizePosixPath(relPath);
  if (!normalized.startsWith("packages/") && !normalized.startsWith("apps/")) return false;
  if (!normalized.endsWith(".ts") && !normalized.endsWith(".tsx")) return false;
  if (NON_PRODUCTION_FILE_RE.test(normalized)) return false;
  if (NON_PRODUCTION_DIR_RE.test(normalized)) return false;
  return true;
}

function getStringLiteralText(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function getTrailingDimensionKey(expr: ts.Expression): string | null {
  if (ts.isIdentifier(expr) && TAG_DIM_KEYS.has(expr.text)) {
    return expr.text;
  }
  if (ts.isPropertyAccessExpression(expr) && TAG_DIM_KEYS.has(expr.name.text)) {
    return expr.name.text;
  }
  return null;
}

function recordTagNodeHit(node: ts.Node, symbols: Set<string>): void {
  if (ts.isIdentifier(node) && TAG_IDENTIFIERS.has(node.text)) {
    symbols.add(node.text);
    return;
  }
  if (ts.isElementAccessExpression(node)) {
    const prop = getStringLiteralText(node.argumentExpression);
    if (prop && TAG_IDENTIFIERS.has(prop)) symbols.add(prop);
    return;
  }
  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    const tableMatch = TAG_SQL_TABLE_RE.exec(node.text);
    if (tableMatch?.[1]) symbols.add(tableMatch[1]);
    return;
  }
  if (ts.isBinaryExpression(node) && COMPARISON_OPERATORS.has(node.operatorToken.kind)) {
    const leftStr = getStringLiteralText(node.left);
    const rightStr = getStringLiteralText(node.right);
    const rightDim = getTrailingDimensionKey(node.right);
    const leftDim = getTrailingDimensionKey(node.left);
    if (leftStr === "tag" && rightDim) symbols.add(`${rightDim} === "tag"`);
    else if (rightStr === "tag" && leftDim) symbols.add(`${leftDim} === "tag"`);
    return;
  }
  if (ts.isSwitchStatement(node)) {
    const dim = getTrailingDimensionKey(node.expression);
    if (!dim) return;
    for (const clause of node.caseBlock.clauses) {
      if (ts.isCaseClause(clause) && getStringLiteralText(clause.expression) === "tag") {
        symbols.add(`${dim} === "tag"`);
      }
    }
  }
}

export function scanSourceForTagSites(relPath: string, sourceText: string): readonly string[] {
  const kind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true, kind);
  const symbols = new Set<string>();
  const visit = (node: ts.Node): void => {
    recordTagNodeHit(node, symbols);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...symbols].sort();
}

export function auditTagSites(repoRoot: string, manifest: TagSitesManifest): TagSitesAuditResult {
  const errors: string[] = [];
  const rawRegistered: unknown = manifest?.registeredFiles;
  if (!Array.isArray(rawRegistered) || rawRegistered.length === 0) {
    return {
      passed: false,
      scannedFiles: 0,
      matchedFiles: [],
      unregisteredFiles: [],
      staleFiles: [],
      errors: ["Tag-sites manifest is empty (registeredFiles.length === 0); fail-closed."],
    };
  }

  const registeredSet = new Set<string>();
  const staleFiles: string[] = [];
  for (let i = 0; i < manifest.registeredFiles.length; i += 1) {
    const entry = manifest.registeredFiles[i];
    if (!entry) continue;
    const file = normalizePosixPath(entry.file.trim());
    if (!file || !entry.role.trim() || !entry.renameCoverage.trim()) {
      errors.push(`Manifest registeredFiles[${i}] must have non-empty file, role, and renameCoverage.`);
      continue;
    }
    if (registeredSet.has(file)) {
      errors.push(`Duplicate registered file "${file}" in tag-sites manifest.`);
      continue;
    }
    registeredSet.add(file);
    if (!existsSync(resolve(repoRoot, file))) {
      staleFiles.push(file);
    }
  }

  const candidates = walkFiles(TARGET_ROOTS, {
    rootDir: repoRoot,
    extensions: SOURCE_EXTENSIONS,
    extraIgnoreDirs: ["android", "ios", "modules"],
    excludeTestFiles: true,
    excludeDeclarations: true,
    relativePaths: true,
  }).filter((rel) => isNonTestTagAuditTarget(rel));

  const matchedFiles: TagSiteScanResult[] = [];
  const unregisteredFiles: TagSiteScanResult[] = [];
  for (const relPath of candidates) {
    const symbols = scanSourceForTagSites(relPath, readFileSync(resolve(repoRoot, relPath), "utf8"));
    if (symbols.length === 0) continue;
    const scanHit = { file: relPath, symbols };
    matchedFiles.push(scanHit);
    if (!registeredSet.has(relPath)) {
      unregisteredFiles.push(scanHit);
    }
  }

  return {
    passed: errors.length === 0 && unregisteredFiles.length === 0 && staleFiles.length === 0,
    scannedFiles: candidates.length,
    matchedFiles,
    unregisteredFiles,
    staleFiles: staleFiles.sort(),
    errors,
  };
}

function loadManifest(manifestPath: string): TagSitesManifest {
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing tag-sites manifest at ${manifestPath}`);
  }
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("registeredFiles" in parsed)) {
    throw new Error(`Invalid tag-sites manifest JSON in ${manifestPath}`);
  }
  return parsed as TagSitesManifest;
}

function parseCliArgs(argv: readonly string[]): {
  readonly manifestPath: string;
  readonly json: boolean;
} {
  let manifestPath = resolve(REPO_ROOT, "scripts/tag-sites-manifest.json");
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--json") json = true;
    else if (arg === "--manifest" && argv[i + 1]) {
      manifestPath = resolve(REPO_ROOT, argv[i + 1] ?? "");
      i += 1;
    } else if (arg.startsWith("--manifest=")) {
      manifestPath = resolve(REPO_ROOT, arg.slice("--manifest=".length));
    }
  }
  return { manifestPath, json };
}

function main(): void {
  const { manifestPath, json } = parseCliArgs(process.argv.slice(2));
  let manifest: TagSitesManifest;
  try {
    manifest = loadManifest(manifestPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[check:tag-sites] FAIL (${msg})`);
    process.exit(1);
  }

  const result = auditTagSites(REPO_ROOT, manifest);
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  }
  if (!result.passed) {
    console.error("[check:tag-sites] FAIL:");
    for (const err of result.errors) {
      console.error(`  - [manifest] ${err}`);
    }
    for (const hit of result.unregisteredFiles) {
      console.error(`  - [unregistered] ${hit.file} (matched: ${hit.symbols.join(", ")})`);
    }
    for (const stale of result.staleFiles) {
      console.error(`  - [stale] ${stale} (no longer exists on disk)`);
    }
    process.exit(1);
  }
  console.log(
    `[check:tag-sites] PASS (${result.matchedFiles.length} tag-site file(s) registered across ${result.scannedFiles} non-test files).`,
  );
}

if (import.meta.main) {
  main();
}
