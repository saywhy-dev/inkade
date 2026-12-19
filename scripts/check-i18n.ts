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

export type LocaleId = "zh-CN" | "en-US";

/**
 * Copy-style rules that must never reach a shipped surface again. They are the
 * permanent gate for RC-7 ("文案成品度"): machine plurals, design-doc wildcards,
 * and the Chinese terminology drift that three separate audit lanes kept finding.
 */
export interface LocaleStyleRule {
  readonly id: string;
  readonly message: string;
  readonly locales: readonly LocaleId[];
  readonly pattern: RegExp;
}

export const LOCALE_STYLE_RULES: readonly LocaleStyleRule[] = [
  {
    id: "machine-plural",
    message: 'machine plural "(s)" — write a natural count phrase, e.g. "{{count}} nodes"',
    locales: ["zh-CN", "en-US"],
    pattern: /\(s\)/,
  },
  {
    id: "machine-wildcard",
    message: 'stray design-doc wildcard "(*)" — drop the marker, e.g. "All Spaces"',
    locales: ["zh-CN", "en-US"],
    pattern: /\(\*\)/,
  },
  {
    id: "cjk-highlight-synonym",
    message: "use 高亮 for a highlight — only the text format 下划线 (underline) may contain 划线",
    locales: ["zh-CN"],
    pattern: /(?<!下)划线/,
  },
  {
    id: "cjk-bare-inspector",
    message: 'use 检查器 for the Inspector panel — never the bare English word "Inspector"',
    locales: ["zh-CN"],
    pattern: /\bInspector\b/,
  },
];

/** Every locale string that breaks a {@link LOCALE_STYLE_RULES} entry. */
export function findStyleViolations(
  zhCatalog: Record<string, unknown>,
  enCatalog: Record<string, unknown>,
): string[] {
  const catalogs: Readonly<Record<LocaleId, Map<string, string>>> = {
    "zh-CN": flattenCatalog(zhCatalog),
    "en-US": flattenCatalog(enCatalog),
  };
  const violations: string[] = [];
  for (const rule of LOCALE_STYLE_RULES) {
    for (const locale of rule.locales) {
      for (const [key, value] of catalogs[locale].entries()) {
        if (!rule.pattern.test(value)) continue;
        violations.push(
          `[${locale}] ${rule.id} on "${key}": ${rule.message} — got ${JSON.stringify(value)}`,
        );
      }
    }
  }
  return violations.sort();
}

export interface I18nReferenceIndex {
  /** Every string literal found in source (exact key matches). */
  readonly literals: Set<string>;
  /** Static prefixes of template literals, e.g. `common.kind${x}` -> "common.kind". */
  readonly dynamicPrefixes: Set<string>;
}

export const MIN_DYNAMIC_I18N_PREFIX_LENGTH = 6;
const VALID_DYNAMIC_I18N_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]*)+$/;

/**
 * Only clean dotted i18n namespace template prefixes of at least 6 characters (e.g.
 * `settings.`, `command.`, `ns.dyn`) may keep catalog keys alive dynamically. Single-character,
 * dotless, leading-dot, whitespace/newline, SQL/HTML, or short namespace templates fail closed.
 */
export function isValidDynamicI18nPrefix(prefix: string): boolean {
  return (
    prefix.length >= MIN_DYNAMIC_I18N_PREFIX_LENGTH &&
    VALID_DYNAMIC_I18N_PREFIX_RE.test(prefix)
  );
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
      ts.isTemplateExpression(node) &&
      isValidDynamicI18nPrefix(node.head.text)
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
 *   2. its static dotted template prefix (length >= 6) matches (`t(` + "`common.kind${kind}`" + `)`).
 */
export function findUnusedKeys(
  keys: Iterable<string>,
  index: I18nReferenceIndex,
): string[] {
  const validPrefixes = [...index.dynamicPrefixes].filter((prefix) =>
    isValidDynamicI18nPrefix(prefix),
  );
  const unused: string[] = [];
  for (const key of keys) {
    if (index.literals.has(key)) continue;
    let referenced = false;
    for (const prefix of validPrefixes) {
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
    // Test/spec/story fixtures are not production consumers: neither exact literal maps nor
    // template prefixes from them may keep an otherwise unused catalog key alive.
    if (isI18nTestOrStoryFile(relPath)) continue;
    const text = readFileSync(file, "utf8");
    extractStringRefsFromAst(file, text, literals, dynamicPrefixes, true);
  }
  return { literals, dynamicPrefixes };
}

export interface CatalogCheckResult {
  readonly errors: string[];
  readonly unused: string[];
  readonly styleViolations: string[];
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
  const styleViolations = findStyleViolations(zhCatalog, enCatalog);
  return { errors, unused, styleViolations, keyCount: zh.size };
}

function main(): void {
  const index = buildReferenceIndex(REPO_ROOT);
  const { errors, unused, styleViolations, keyCount } = checkCatalogs(zhCN, enUS, index);

  const problems = [
    ...errors,
    ...styleViolations,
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
    `i18n check passed: ${keyCount} keys verified symmetrically across zh-CN and en-US, ` +
      `0 unused keys, ` +
      `0 copy-style violations (${LOCALE_STYLE_RULES.length} rules).`,
  );
}

if (import.meta.main) main();
