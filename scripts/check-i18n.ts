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
  {
    id: "no-hardcoded-mac-command-symbol",
    message:
      'do not hardcode macOS "⌘" inside i18n strings; pass dynamic {{modKey}} or format via KbdChordGroup / formatShortcut (W6-02)',
    locales: ["zh-CN", "en-US"],
    pattern: /⌘/,
  },
  {
    id: "no-deprecated-threads-route",
    message:
      'do not reference retired "/threads" route in user-facing copy; use Inbox / exceptions deep links instead (W6-02)',
    locales: ["zh-CN", "en-US"],
    pattern:
      /(?:^|[\s"'`(（\[]|inkade:\/)\/threads(?:[/?#]|$|\s|[)'"）\].,;:!?。，；：！？])/i,
  },
];

/** Inverted legacy i18n key names permanently retired in W6-02. */
const FORBIDDEN_INVERTED_I18N_KEYS: Readonly<Record<string, string>> = {
  "reader.collapseResolved": "use reader.showResolvedThread instead of inverted key name",
  "reader.expandResolved": "use reader.hideResolvedThread instead of inverted key name",
};

/**
 * Key-namespace prefixes whose zh-CN string values intentionally expose developer / protocol /
 * license terms (Connect-AI setup, security isolation modes, open-source attributions, and
 * dedicated technical-details sections). `Outbox` is intentionally NOT allowlisted here.
 */
const ZH_CN_JARGON_ALLOWLIST_PREFIXES: readonly string[] = [
  "connect.",
  "settings.securityMode",
  "settings.openSource",
  "templateEditor.categoryDynamic",
  "sync.conflictTechnical",
  "daily.technicalDetails",
  "editor.technicalDetails",
];

const FORBIDDEN_ZH_CN_JARGON_RULES: ReadonlyArray<{
  readonly id: string;
  readonly pattern: RegExp;
  readonly message: string;
}> = [
  { id: "denyHardDelete", pattern: /denyHardDelete/i, message: "use plain Chinese (e.g. 禁止物理删除)" },
  { id: "local_replica_", pattern: /local_replica_/i, message: "do not expose internal SQLite table names" },
  { id: "local_rpc_dedup", pattern: /local_rpc_dedup/i, message: "do not expose internal RPC dedup table names" },
  { id: "serverInstanceId", pattern: /serverInstanceId/, message: "use 服务实例 instead of serverInstanceId" },
  { id: "tier-1-2", pattern: /Tier\s*\d+\s*\/\s*\d+/i, message: "do not expose internal extraction tiers" },
  { id: "mv3-dnr", pattern: /\bMV3\b|\bDNR\b/, message: "do not expose MV3/DNR implementation jargon" },
  { id: "navigator-storage-persist", pattern: /navigator\.storage\.persist/, message: "do not expose browser Web API names" },
  { id: "outbox", pattern: /\bOutbox\b/i, message: "use 待同步队列 or 待上传更改 instead of Outbox" },
  { id: "storage-local", pattern: /storage\.local/, message: "use 本机浏览器 instead of storage.local" },
  { id: "sandbox-env", pattern: /INKADE_SANDBOX_/, message: "do not expose internal sandbox env vars" },
  { id: "allow-same-origin", pattern: /allow-same-origin/, message: "do not expose iframe sandbox flags" },
  { id: "misdirected-request", pattern: /Misdirected Request/, message: "use plain Chinese for HTTP 421" },
  { id: "sec-fetch-site", pattern: /Sec-Fetch-Site/, message: "do not expose HTTP defense header names" },
  { id: "corp-coop", pattern: /CORP\/COOP/, message: "do not expose HTTP defense header names" },
  { id: "rebase", pattern: /\bRebase\b/, message: "use 变更合并 instead of Rebase" },
  { id: "mode-c", pattern: /\bMode C\b/, message: "do not expose internal migration mode labels" },
  { id: "dry-run", pattern: /\bDry-Run\b/i, message: "use 预览 instead of Dry-Run" },
  { id: "context-pack", pattern: /\bContextPack\b/, message: "use plain Chinese instead of ContextPack" },
  { id: "live-match-tester", pattern: /Live Match Tester/i, message: "drop redundant English suffix" },
  { id: "control-ui-skin", pattern: /Control UI Skin/i, message: "drop redundant English suffix" },
  { id: "icon-pack", pattern: /Icon Pack/i, message: "drop redundant English suffix" },
  { id: "warm-paper", pattern: /Warm Paper/i, message: "drop redundant English suffix" },
  { id: "dimmed-theme", pattern: /Dimmed (?:Light|Dark)/i, message: "drop redundant English suffix" },
  { id: "live-view", pattern: /\bLive View\b/i, message: "drop redundant English suffix" },
  { id: "vfs", pattern: /\bVFS\b/, message: "use 存储模式 instead of VFS" },
  { id: "ssrf", pattern: /\bSSRF\b/, message: "use 内网地址 / 公网地址 instead of SSRF" },
  { id: "bpe", pattern: /\bBPE\b/, message: "do not expose tokenizer jargon outside connect.*" },
  { id: "replica", pattern: /\bReplica\b/, message: "use 本地只读副本 instead of Replica" },
  {
    id: "token-scope",
    pattern: /TokenScope/i,
    message: "use 令牌作用域 / 权限范围 instead of raw TokenScope outside allowlisted technical keys (W6-02)",
  },
  {
    id: "bridge",
    pattern: /\bBridge\b/,
    message: "use 在线 Agent / 本地连接 instead of raw Bridge outside connect.* (W6-02)",
  },
];

const UNIVERSAL_ENGLISH_PARENTHETICAL_TERMS = new Set([
  "markdown",
  "html",
  "pdf",
  "docx",
  "csv",
  "zip",
  "json",
  "latex",
  "url",
  "uri",
  "ai",
  "api",
  "pwa",
  "byok",
  "whisper",
  "mcp",
  "owner",
  "agent",
  "rss",
  "ics",
  "yaml",
  "sql",
  "sqlite",
  "fts5",
  "esc",
  "n",
  "f",
  "shift+enter",
  "enter",
  "cmd+enter",
  "mod+enter",
  "v",
]);

const ALLOWED_EXTENSION_PARENTHETICAL_RE =
  /^\.(?:md|markdown|docx|pdf|zip|csv|html|json|txt)$/i;
const ALLOWED_MEDIA_LIST_PARENTHETICAL_RE =
  /^(?:mp3|wav|m4a|webm|ogg|flac)(?:\s*\/\s*(?:mp3|wav|m4a|webm|ogg|flac))+$/i;
const ENGLISH_ONLY_PARENTHETICAL_RE = /^[A-Za-z.][A-Za-z0-9\s\-_\/.&+:*]*$/;
const ANY_PARENTHETICAL_RE = /[（(]([^()（）]+)[）)]/g;

function isAllowedZhCnJargonKey(key: string): boolean {
  return ZH_CN_JARGON_ALLOWLIST_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isAllowedEnglishToken(token: string): boolean {
  const normalized = token.trim().toLowerCase();
  if (!normalized) return false;
  if (UNIVERSAL_ENGLISH_PARENTHETICAL_TERMS.has(normalized)) return true;
  if (ALLOWED_EXTENSION_PARENTHETICAL_RE.test(normalized)) return true;
  return false;
}

function isAllowedEnglishParenthetical(inner: string): boolean {
  const normalized = inner.trim().toLowerCase();
  if (isAllowedEnglishToken(normalized)) return true;
  if (ALLOWED_MEDIA_LIST_PARENTHETICAL_RE.test(normalized)) return true;
  if (normalized.includes("/")) {
    const parts = normalized.split("/").map((part) => part.trim());
    if (parts.length > 1 && parts.every((part) => isAllowedEnglishToken(part))) {
      return true;
    }
  }
  return false;
}

/**
 * Value-only guard for plain-language zh-CN copy: inspects string values (never object keys)
 * outside explicit technical namespaces and universal-term allowlists.
 */
function checkZhCnJargonHygiene(key: string, value: string): string[] {
  if (isAllowedZhCnJargonKey(key)) return [];
  const stripped = value.replace(/\{\{[^}]+\}\}/g, "");
  const violations: string[] = [];

  for (const rule of FORBIDDEN_ZH_CN_JARGON_RULES) {
    if (rule.pattern.test(stripped)) {
      violations.push(
        `[zh-CN] zh-jargon-${rule.id} on "${key}": ${rule.message} — got ${JSON.stringify(value)}`,
      );
    }
  }

  for (const match of stripped.matchAll(ANY_PARENTHETICAL_RE)) {
    const inner = match[1]?.trim() ?? "";
    if (!inner || !ENGLISH_ONLY_PARENTHETICAL_RE.test(inner)) continue;
    if (isAllowedEnglishParenthetical(inner)) continue;
    violations.push(
      `[zh-CN] zh-redundant-english-parenthetical on "${key}": remove redundant English suffix "${match[0]}" — got ${JSON.stringify(value)}`,
    );
  }

  return violations;
}

/** Every locale string that breaks a {@link LOCALE_STYLE_RULES} entry or zh-CN jargon guard. */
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
  for (const [key, value] of catalogs["zh-CN"].entries()) {
    violations.push(...checkZhCnJargonHygiene(key, value));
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
    const invertedReason = FORBIDDEN_INVERTED_I18N_KEYS[key];
    if (invertedReason) {
      errors.push(`[key-hygiene] Forbidden inverted key "${key}": ${invertedReason}`);
    }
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
      const invertedReason = FORBIDDEN_INVERTED_I18N_KEYS[key];
      if (invertedReason) {
        errors.push(`[key-hygiene] Forbidden inverted key "${key}": ${invertedReason}`);
      }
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
