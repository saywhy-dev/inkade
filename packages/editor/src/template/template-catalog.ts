export type TemplateEditorPreset = "clipper" | "document";

export type TemplateVariableCategory = "basic" | "content" | "dynamic" | "ai";

export interface TemplateVariableSpec {
  readonly token: string;
  readonly insertText: string;
  readonly category: TemplateVariableCategory;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly sample: string;
}

export interface TemplateFilterSpec {
  readonly name: string;
  readonly hasArg: boolean;
  readonly defaultArg?: string | undefined;
  readonly descZh: string;
  readonly descEn: string;
}

export interface ParsedTemplateFilterStep {
  readonly name: string;
  readonly args: string;
}

export interface ParsedVariableExpression {
  readonly root: string;
  readonly filters: readonly ParsedTemplateFilterStep[];
}

export interface TemplateTokenMatch {
  readonly kind: "variable" | "prompt" | "control";
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly inner: string;
}

export interface TemplateSyntaxDiagnostic {
  readonly severity: "error" | "warning";
  readonly code: "unclosed-mustache" | "unclosed-tag" | "unbalanced-block" | "unknown-filter";
  readonly detail?: string | undefined;
}

export const INKADE_TEMPLATE_FILTERS: readonly TemplateFilterSpec[] = [
  { name: "trim", hasArg: false, descZh: "去除首尾空白", descEn: "Trim whitespace" },
  { name: "lower", hasArg: false, descZh: "转为小写", descEn: "Lowercase" },
  { name: "upper", hasArg: false, descZh: "转为大写", descEn: "Uppercase" },
  { name: "capitalize", hasArg: false, descZh: "首字母大写", descEn: "Capitalize first letter" },
  { name: "title", hasArg: false, descZh: "标题首字母大写", descEn: "Title case" },
  { name: "truncate", hasArg: true, defaultArg: "120", descZh: "截断并加省略号", descEn: "Truncate length" },
  { name: "replace", hasArg: true, defaultArg: '"old", "new"', descZh: "替换文本", descEn: "Replace text" },
  { name: "slice", hasArg: true, defaultArg: "0, 80", descZh: "切片截取", descEn: "Slice range" },
  { name: "strip_tags", hasArg: false, descZh: "剥离 HTML 标签", descEn: "Strip HTML tags" },
  { name: "markdown", hasArg: false, descZh: "HTML 转 Markdown", descEn: "HTML to Markdown" },
  { name: "blockquote", hasArg: false, descZh: "转为引用块", descEn: "Format as blockquote" },
  { name: "callout", hasArg: true, defaultArg: '"NOTE"', descZh: "转为 Callout 块", descEn: "Format as callout" },
  { name: "wikilink", hasArg: false, descZh: "包装为 [[双链]]", descEn: "Wrap as [[wikilink]]" },
  { name: "slug", hasArg: false, descZh: "生成 URL Slug", descEn: "Slugify text" },
  { name: "encode_uri", hasArg: false, descZh: "URI 编码", descEn: "Encode URI component" },
  { name: "date", hasArg: true, defaultArg: '"YYYY-MM-DD"', descZh: "格式化日期", descEn: "Format date" },
  { name: "default", hasArg: true, defaultArg: '"Untitled"', descZh: "空值回退默认", descEn: "Fallback value" },
  { name: "split", hasArg: true, defaultArg: '","', descZh: "拆分为列表", descEn: "Split into array" },
  { name: "join", hasArg: true, defaultArg: '", "', descZh: "列表拼接文本", descEn: "Join list items" },
  { name: "first", hasArg: false, descZh: "取首项", descEn: "First element" },
  { name: "last", hasArg: false, descZh: "取末项", descEn: "Last element" },
  { name: "length", hasArg: false, descZh: "求长度", descEn: "Length / count" },
  { name: "unique", hasArg: false, descZh: "列表去重", descEn: "Deduplicate list" },
  { name: "map", hasArg: true, defaultArg: '"- {{item}}"', descZh: "映射列表项", descEn: "Map list items" },
  { name: "json", hasArg: false, descZh: "序列化 JSON", descEn: "Serialize as JSON" },
];

const KNOWN_FILTER_NAMES = new Set<string>([
  ...INKADE_TEMPLATE_FILTERS.map((f) => f.name),
  // Built-in LiquidJS standard filters commonly used in templates
  "size",
  "append",
  "prepend",
  "remove",
  "escape",
  "strip",
  "newline_to_br",
  "sort",
  "reverse",
  "compact",
  "where",
]);

export const DOCUMENT_TEMPLATE_VARIABLES: readonly TemplateVariableSpec[] = [
  { token: "title", insertText: "{{title}}", category: "basic", labelZh: "文档标题", labelEn: "Document Title", sample: "Architecture RFC" },
  { token: "date", insertText: "{{date}}", category: "basic", labelZh: "当前日期", labelEn: "Current Date", sample: "2026-12-06" },
  { token: "time", insertText: "{{time}}", category: "basic", labelZh: "当前时间", labelEn: "Current Time", sample: "21:30" },
  { token: "datetime", insertText: "{{datetime}}", category: "basic", labelZh: "日期时间", labelEn: "Date & Time", sample: "2026-12-06 21:30" },
  { token: "space", insertText: "{{space}}", category: "basic", labelZh: "所属空间", labelEn: "Space Name", sample: "Research" },
  { token: "author", insertText: "{{author}}", category: "basic", labelZh: "作者", labelEn: "Author", sample: "Inkade User" },
  { token: "tags", insertText: "{{tags}}", category: "basic", labelZh: "标签列表", labelEn: "Tags", sample: "rfc, architecture" },
];

export const CLIPPER_TEMPLATE_VARIABLES: readonly TemplateVariableSpec[] = [
  { token: "title", insertText: "{{title}}", category: "basic", labelZh: "页面标题", labelEn: "Page Title", sample: "Understanding Local-First Software" },
  { token: "url", insertText: "{{url}}", category: "basic", labelZh: "规范化链接", labelEn: "Normalized URL", sample: "https://inkandswitch.com/local-first" },
  { token: "domain", insertText: "{{domain}}", category: "basic", labelZh: "站点域名", labelEn: "Domain", sample: "inkandswitch.com" },
  { token: "site", insertText: "{{site}}", category: "basic", labelZh: "站点名称", labelEn: "Site Name", sample: "Ink & Switch" },
  { token: "author", insertText: "{{author}}", category: "basic", labelZh: "文章作者", labelEn: "Author", sample: "Martin Kleppmann" },
  { token: "published", insertText: "{{published}}", category: "basic", labelZh: "发布时间", labelEn: "Published Date", sample: "2026-11-18" },
  { token: "date", insertText: "{{date}}", category: "basic", labelZh: "剪藏日期", labelEn: "Clip Date", sample: "2026-12-06" },
  { token: "time", insertText: "{{time}}", category: "basic", labelZh: "剪藏时间", labelEn: "Clip Time", sample: "21:30" },
  { token: "wordCount", insertText: "{{wordCount}}", category: "basic", labelZh: "正文字数", labelEn: "Word Count", sample: "2480" },
  { token: "content", insertText: "{{content}}", category: "content", labelZh: "清洗后正文", labelEn: "Clean Markdown Body", sample: "# Article Content…" },
  { token: "excerpt", insertText: "{{excerpt}}", category: "content", labelZh: "正文摘要", labelEn: "Excerpt", sample: "Local-first software keeps data on your device…" },
  { token: "selection", insertText: "{{selection}}", category: "content", labelZh: "当前划词选区", labelEn: "Active Selection", sample: "Selected paragraph…" },
  { token: "highlights", insertText: "{{highlights}}", category: "content", labelZh: "本页高亮汇总", labelEn: "Page Highlights", sample: "> Highlighted quote…" },
  { token: "transcript", insertText: "{{transcript}}", category: "content", labelZh: "视频/播客字幕", labelEn: "Video / Podcast Transcript", sample: "[00:12] Opening…" },
  { token: "meta:description", insertText: "{{meta:description}}", category: "dynamic", labelZh: "Meta 描述", labelEn: "Meta Description", sample: "Essay on local-first apps" },
  { token: "meta:og:image", insertText: "{{meta:og:image}}", category: "dynamic", labelZh: "封面图 URL", labelEn: "OG Cover Image", sample: "https://example.com/cover.png" },
  { token: "schema:headline", insertText: "{{schema:headline}}", category: "dynamic", labelZh: "Schema 标题", labelEn: "Schema.org Field", sample: "Structured Headline" },
  { token: "selector:h1", insertText: "{{selector:h1}}", category: "dynamic", labelZh: "CSS 选择器文本", labelEn: "CSS Selector Text", sample: "Main Heading" },
  { token: 'prompt:"..."', insertText: '{{"Summarize key takeaways in 3 bullet points"}}', category: "ai", labelZh: "AI 提示词求值", labelEn: "AI Prompt Output", sample: "✨ AI generated summary" },
];

export function getVariablesForPreset(
  preset: TemplateEditorPreset,
  extra?: readonly TemplateVariableSpec[],
): readonly TemplateVariableSpec[] {
  const base = preset === "clipper" ? CLIPPER_TEMPLATE_VARIABLES : DOCUMENT_TEMPLATE_VARIABLES;
  if (!extra || extra.length === 0) return base;
  const seen = new Set(base.map((v) => v.token));
  return [...base, ...extra.filter((v) => !seen.has(v.token))];
}

/**
 * Splits a Liquid variable pipeline (`title | truncate: 80 | default: "Untitled"`)
 * while respecting quoted strings that may contain `|`.
 */
export function parseVariableExpression(inner: string): ParsedVariableExpression {
  const segments: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (quote) {
      current += ch;
      if (ch === "\\" && i + 1 < inner.length) {
        current += inner[++i]!;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "|") {
      segments.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim() || segments.length === 0) {
    segments.push(current.trim());
  }

  const root = segments[0] ?? "";
  const filters: ParsedTemplateFilterStep[] = [];
  for (const seg of segments.slice(1)) {
    if (!seg) continue;
    const colonIdx = seg.indexOf(":");
    if (colonIdx === -1) {
      filters.push({ name: seg.trim(), args: "" });
    } else {
      filters.push({
        name: seg.slice(0, colonIdx).trim(),
        args: seg.slice(colonIdx + 1).trim(),
      });
    }
  }
  return { root, filters };
}

export function serializeVariableExpression(expr: ParsedVariableExpression): string {
  const root = expr.root.trim();
  if (!root) return "";
  const parts = [root];
  for (const filter of expr.filters) {
    const name = filter.name.trim();
    if (!name) continue;
    const args = filter.args.trim();
    parts.push(args ? `${name}: ${args}` : name);
  }
  return `{{${parts.join(" | ")}}}`;
}

export function isPromptVariableInner(inner: string): boolean {
  const trimmed = inner.trim();
  return (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  );
}

/**
 * Scans template source text for semantic Liquid tokens (`{{var}}`, `{{"prompt"}}`, `{% control %}`).
 */
export function parseTemplateTokens(source: string): readonly TemplateTokenMatch[] {
  const matches: TemplateTokenMatch[] = [];
  const regex = /(\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\})/g;
  for (const match of source.matchAll(regex)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const end = start + raw.length;
    if (raw.startsWith("{{")) {
      const inner = raw.slice(2, -2).trim();
      matches.push({
        kind: isPromptVariableInner(inner) ? "prompt" : "variable",
        start,
        end,
        raw,
        inner,
      });
    } else {
      const inner = raw.slice(2, -2).trim();
      matches.push({
        kind: "control",
        start,
        end,
        raw,
        inner,
      });
    }
  }
  return matches;
}

/**
 * Static syntax diagnostics for Liquid templates (unclosed delimiters, unbalanced if/for blocks,
 * and unrecognized filter names).
 */
export function diagnoseTemplateSyntax(source: string): readonly TemplateSyntaxDiagnostic[] {
  const diagnostics: TemplateSyntaxDiagnostic[] = [];
  const tokens = parseTemplateTokens(source);

  // Check for leftover unclosed `{{` or `{%` outside matched tokens
  let stripped = "";
  let cursor = 0;
  for (const token of tokens) {
    stripped += source.slice(cursor, token.start);
    cursor = token.end;
  }
  stripped += source.slice(cursor);

  if (stripped.includes("{{")) {
    diagnostics.push({ severity: "error", code: "unclosed-mustache" });
  }
  if (stripped.includes("{%")) {
    diagnostics.push({ severity: "error", code: "unclosed-tag" });
  }

  // Check balanced block tags (`if`/`for`/`unless`/`capture`) and filter names
  const blockStack: string[] = [];
  const openBlocks = new Set(["if", "for", "unless", "capture"]);
  for (const token of tokens) {
    if (token.kind === "control") {
      const head = token.inner.split(/\s+/)[0]?.toLowerCase() ?? "";
      if (openBlocks.has(head)) {
        blockStack.push(head);
      } else if (head.startsWith("end")) {
        const expected = head.slice(3);
        if (openBlocks.has(expected)) {
          const top = blockStack[blockStack.length - 1];
          if (top === expected) {
            blockStack.pop();
          } else {
            diagnostics.push({
              severity: "error",
              code: "unbalanced-block",
              detail: `{% ${head} %}`,
            });
          }
        }
      }
    } else if (token.kind === "variable") {
      const parsed = parseVariableExpression(token.inner);
      for (const filter of parsed.filters) {
        if (filter.name && !KNOWN_FILTER_NAMES.has(filter.name)) {
          diagnostics.push({
            severity: "warning",
            code: "unknown-filter",
            detail: filter.name,
          });
        }
      }
    }
  }

  for (const open of blockStack) {
    diagnostics.push({
      severity: "error",
      code: "unbalanced-block",
      detail: `{% ${open} %}`,
    });
  }

  return diagnostics;
}

export interface TriggerPreviewResult {
  readonly valid: boolean;
  readonly matched: boolean;
  readonly error?: string | undefined;
  readonly matchedSegment?: string | undefined;
}

/**
 * Pure validator & live URL matcher for Clipper template trigger rules.
 */
export function evaluateTriggerRulePreview(
  type: "url-prefix" | "glob" | "regex" | "schema-type",
  pattern: string,
  testUrl?: string,
  schemaTypes?: readonly string[],
): TriggerPreviewResult {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return { valid: true, matched: false };
  }

  if (type === "regex") {
    try {
      const re = new RegExp(trimmed, "i");
      if (!testUrl) return { valid: true, matched: false };
      const hit = testUrl.match(re);
      return {
        valid: true,
        matched: Boolean(hit),
        matchedSegment: hit?.[0],
      };
    } catch (error) {
      // intentional-fallback: best-effort operation failed; return structured fallback result
      return {
        valid: false,
        matched: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  if (type === "url-prefix") {
    if (!testUrl) return { valid: true, matched: false };
    const matched = testUrl.toLowerCase().startsWith(trimmed.toLowerCase());
    return {
      valid: true,
      matched,
      matchedSegment: matched ? testUrl.slice(0, trimmed.length) : undefined,
    };
  }

  if (type === "glob") {
    const escaped = trimmed
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".");
    try {
      const re = new RegExp(`^${escaped}$`, "i");
      if (!testUrl) return { valid: true, matched: false };
      const hit = testUrl.match(re);
      return {
        valid: true,
        matched: Boolean(hit),
        matchedSegment: hit?.[0],
      };
    } catch (error) {
      // intentional-fallback: best-effort operation failed; return structured fallback result
      return {
        valid: false,
        matched: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  // schema-type
  if (!schemaTypes || schemaTypes.length === 0) {
    return { valid: true, matched: false };
  }
  const needle = trimmed.toLowerCase();
  const matched = schemaTypes.some((s) => s.toLowerCase() === needle);
  return { valid: true, matched, matchedSegment: matched ? trimmed : undefined };
}
