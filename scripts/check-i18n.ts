import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { enUS, zhCN } from "../packages/i18n/src/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SCAN_DIRS = ["packages", "apps", "scripts"] as const;
const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".next", ".turbo", "coverage"]);
const LOCALE_DIR = join("packages", "i18n", "src", "locales");
// The checker quotes key shapes in its own docs; never let that count as usage.
const SELF_FILE = join("scripts", "check-i18n.ts");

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

function collectSourceFiles(dir: string, rootDir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    const rel = relative(rootDir, full);
    if (entry.isDirectory()) {
      if (rel === LOCALE_DIR) continue;
      collectSourceFiles(full, rootDir, out);
      continue;
    }
    const dot = entry.name.lastIndexOf(".");
    if (dot !== -1 && SOURCE_EXTS.has(entry.name.slice(dot)) && rel !== SELF_FILE) {
      out.push(full);
    }
  }
}

const DOUBLE_QUOTED = /"(?:[^"\\\n]|\\.)*"/g;
const SINGLE_QUOTED = /'(?:[^'\\\n]|\\.)*'/g;
const TEMPLATE_LITERAL = /`(?:[^`\\]|\\.)*`/g;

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
  const files: string[] = [];
  for (const dir of SCAN_DIRS) collectSourceFiles(join(rootDir, dir), rootDir, files);
  const literals = new Set<string>();
  const dynamicPrefixes = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const match of text.match(DOUBLE_QUOTED) ?? []) {
      literals.add(match.slice(1, -1));
    }
    for (const match of text.match(SINGLE_QUOTED) ?? []) {
      literals.add(match.slice(1, -1));
    }
    for (const match of text.match(TEMPLATE_LITERAL) ?? []) {
      const body = match.slice(1, -1);
      const subst = body.indexOf("${");
      if (subst === -1) {
        // A static template literal is just a plain string.
        literals.add(body);
        continue;
      }
      const prefix = body.slice(0, subst);
      if (prefix) dynamicPrefixes.add(prefix);
    }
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
  const { errors, unused, keyCount } = checkCatalogs(
    zhCN as unknown as Record<string, unknown>,
    enUS as unknown as Record<string, unknown>,
    index,
  );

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
