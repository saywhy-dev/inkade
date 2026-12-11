import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import * as ts from "typescript";
import { enUS, zhCN } from "../packages/i18n/src/index.ts";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SCAN_DIRS = ["packages", "apps", "scripts"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"] as const;
const LOCALE_DIR = join("packages", "i18n", "src", "locales");
// The checker quotes key shapes in its own docs; never let that count as usage.
const SELF_FILE = join("scripts", "check-i18n.ts");
const TEST_OR_STORY_FILE_RE =
  /(?:\.(?:test|spec|stories)\.[cm]?[jt]sx?$)|(?:^|\/)__tests__\//;

export function isI18nTestOrStoryFile(relPath: string): boolean {
  return TEST_OR_STORY_FILE_RE.test(normalizePosixPath(relPath));
}

export function flattenCatalog(
  node: Record<string, unknown>,
  prefix = "",
): Map<string, string> {
  const result = new Map<string, string>();
  for (const [key, val] of Object.entries(node)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof val === "string") {
      result.set(full, val);
    } else if (val && typeof val === "object" && !Array.isArray(val)) {
      for (const [k, v] of flattenCatalog(val as Record<string, unknown>, full)) {
        result.set(k, v);
      }
    } else {
      throw new Error(`Invalid i18n catalog entry at "${full}": expected string or nested object`);
    }
  }
  return result;
}

export function extractPlaceholders(value: string): string[] {
  const found = value.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g) ?? [];
  return [...new Set(found.map((m) => m.replace(/^\{\{\s*|\s*\}\}$/g, "")))].sort();
}

export interface I18nReferenceIndex {
  /** Every string literal found in source (exact key matches). */
  readonly literals: Set<string>;
  /** Static prefixes of template literals, e.g. `common.kind${x}` -> "common.kind". */
  readonly dynamicPrefixes: Set<string>;
}

function extractStringRefsFromAst(
  filePath: string,
  text: string,
  literals: Set<string>,
  dynamicPrefixes: Set<string>,
  collectDynamicPrefixes: boolean,
): void {
  const scriptKind =
    filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : undefined;
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false, scriptKind);
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      literals.add(node.text);
    } else if (
      collectDynamicPrefixes &&
      (ts.isTemplateExpression(node) || ts.isTemplateLiteralTypeNode(node)) &&
      node.head.text.length > 0
    ) {
      dynamicPrefixes.add(node.head.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

/**
 * Collect every string and template literal in the given sources, then decide
 * which i18n leaf keys are never referenced. A key counts as referenced when
 *   1. some literal equals it exactly (`t("common.save")`, key tables, `<Trans i18nKey>`), or
 *   2. its static template prefix matches (`t(` + "`common.kind${kind}`" + `)`).
 * Both rules only ever keep keys, so a live key can never be reported unused.
 */
export function findUnusedKeys(
  keys: Iterable<string>,
  index: I18nReferenceIndex,
): string[] {
  const unused: string[] = [];
  for (const key of keys) {
    if (index.literals.has(key)) continue;
    let referenced = false;
    for (const prefix of index.dynamicPrefixes) {
      if (key.startsWith(prefix)) {
        referenced = true;
        break;
      }
    }
    if (!referenced) unused.push(key);
  }
  return unused.sort();
}

export function buildReferenceIndex(rootDir: string): I18nReferenceIndex {
  const resolvedRoot = resolve(rootDir);
  const files = walkFiles(SCAN_DIRS, {
    rootDir: resolvedRoot,
    extensions: SOURCE_EXTENSIONS,
    excludeRelDirs: [LOCALE_DIR],
    excludeRelFiles: [SELF_FILE],
    excludeDeclarations: true,
  });
  const literals = new Set<string>();
  const dynamicPrefixes = new Set<string>();
  for (const file of files) {
    const relPath = normalizePosixPath(relative(resolvedRoot, file));
    const text = readFileSync(file, "utf8");
    // Do not collect template dynamicPrefixes from test/spec/stories files so a test helper
    // like `t(\`foo.\${x}\`)` can never mask unused production catalog keys.
    extractStringRefsFromAst(
      file,
      text,
      literals,
      dynamicPrefixes,
      !isI18nTestOrStoryFile(relPath),
    );
  }
  return { literals, dynamicPrefixes };
}

export interface CatalogCheckResult {
  readonly errors: string[];
  readonly unused: string[];
  readonly keyCount: number;
}

export function checkCatalogs(
  zhCatalog: Record<string, unknown>,
  enCatalog: Record<string, unknown>,
  index: I18nReferenceIndex,
): CatalogCheckResult {
  const zh = flattenCatalog(zhCatalog);
  const en = flattenCatalog(enCatalog);
  const errors: string[] = [];

  for (const [key, zhVal] of zh.entries()) {
    if (!zhVal.trim()) {
      errors.push(`[zh-CN] Empty translation value for key "${key}"`);
    }
    const enVal = en.get(key);
    if (enVal === undefined) {
      errors.push(`[en-US] Missing key "${key}"`);
      continue;
    }
    if (!enVal.trim()) {
      errors.push(`[en-US] Empty translation value for key "${key}"`);
    }
    const zhVars = extractPlaceholders(zhVal);
    const enVars = extractPlaceholders(enVal);
    if (zhVars.join(",") !== enVars.join(",")) {
      errors.push(
        `Placeholder mismatch for "${key}": zh-CN=[${zhVars.join(", ")}] vs en-US=[${enVars.join(", ")}]`,
      );
    }
  }

  for (const key of en.keys()) {
    if (!zh.has(key)) {
      errors.push(`[zh-CN] Missing key "${key}" (present in en-US)`);
    }
  }

  const unused = findUnusedKeys(zh.keys(), index);
  return { errors, unused, keyCount: zh.size };
}

function main(): void {
  const index = buildReferenceIndex(REPO_ROOT);
  const { errors, unused, keyCount } = checkCatalogs(zhCN, enUS, index);

  const problems = [
    ...errors,
    ...unused.map((key) => `[unused] Key "${key}" is never referenced by any source file`),
  ];

  if (problems.length > 0) {
    console.error(`i18n check FAILED with ${problems.length} issue(s):`);
    for (const problem of problems) {
      console.error(`  - ${problem}`);
    }
    process.exit(1);
  }

  console.log(
    `i18n check passed: ${keyCount} keys verified symmetrically across zh-CN and en-US, 0 unused keys.`,
  );
}

if (import.meta.main) main();
