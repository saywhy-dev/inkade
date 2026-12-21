import type { InkadeTranslationKey } from "../core/editor-formatters.ts";
import { CLIPPER_TRIGGER_TYPES } from "@inkade/core/pure";

export type TemplateEditorPreset = "clipper" | "document";

export type TemplateVariableCategory = "basic" | "content" | "dynamic" | "ai";

export interface TemplateVariableSpec {
  readonly token: string;
  readonly insertText: string;
  readonly category: TemplateVariableCategory;
  /** Canonical `@inkade/i18n` key under `template.variables.{preset}`. */
  readonly labelKey: InkadeTranslationKey;
  readonly sample: string;
}

export interface TemplateFilterSpec {
  readonly name: string;
  readonly hasArg: boolean;
  readonly defaultArg?: string | undefined;
  /** Canonical `@inkade/i18n` key under `template.filters`. */
  readonly descKey: InkadeTranslationKey;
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
  { name: "trim", hasArg: false, descKey: "template.filters.trim" },
  { name: "lower", hasArg: false, descKey: "template.filters.lower" },
  { name: "upper", hasArg: false, descKey: "template.filters.upper" },
  { name: "capitalize", hasArg: false, descKey: "template.filters.capitalize" },
  { name: "title", hasArg: false, descKey: "template.filters.title" },
  { name: "truncate", hasArg: true, defaultArg: "120", descKey: "template.filters.truncate" },
  { name: "replace", hasArg: true, defaultArg: '"old", "new"', descKey: "template.filters.replace" },
  { name: "slice", hasArg: true, defaultArg: "0, 80", descKey: "template.filters.slice" },
  { name: "strip_tags", hasArg: false, descKey: "template.filters.strip_tags" },
  { name: "markdown", hasArg: false, descKey: "template.filters.markdown" },
  { name: "blockquote", hasArg: false, descKey: "template.filters.blockquote" },
  { name: "callout", hasArg: true, defaultArg: '"NOTE"', descKey: "template.filters.callout" },
  { name: "wikilink", hasArg: false, descKey: "template.filters.wikilink" },
  { name: "slug", hasArg: false, descKey: "template.filters.slug" },
  { name: "encode_uri", hasArg: false, descKey: "template.filters.encode_uri" },
  { name: "date", hasArg: true, defaultArg: '"YYYY-MM-DD"', descKey: "template.filters.date" },
  { name: "default", hasArg: true, defaultArg: '"Untitled"', descKey: "template.filters.default" },
  { name: "split", hasArg: true, defaultArg: '","', descKey: "template.filters.split" },
  { name: "join", hasArg: true, defaultArg: '", "', descKey: "template.filters.join" },
  { name: "first", hasArg: false, descKey: "template.filters.first" },
  { name: "last", hasArg: false, descKey: "template.filters.last" },
  { name: "length", hasArg: false, descKey: "template.filters.length" },
  { name: "unique", hasArg: false, descKey: "template.filters.unique" },
  { name: "map", hasArg: true, defaultArg: '"- {{item}}"', descKey: "template.filters.map" },
  { name: "json", hasArg: false, descKey: "template.filters.json" },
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
  { token: "title", insertText: "{{title}}", category: "basic", labelKey: "template.variables.document.title", sample: "Architecture RFC" },
  { token: "date", insertText: "{{date}}", category: "basic", labelKey: "template.variables.document.date", sample: "2026-12-06" },
  { token: "time", insertText: "{{time}}", category: "basic", labelKey: "template.variables.document.time", sample: "21:30" },
  { token: "datetime", insertText: "{{datetime}}", category: "basic", labelKey: "template.variables.document.datetime", sample: "2026-12-06 21:30" },
  { token: "space", insertText: "{{space}}", category: "basic", labelKey: "template.variables.document.space", sample: "Research" },
  { token: "author", insertText: "{{author}}", category: "basic", labelKey: "template.variables.document.author", sample: "Inkade User" },
  { token: "tags", insertText: "{{tags}}", category: "basic", labelKey: "template.variables.document.tags", sample: "rfc, architecture" },
];

export const CLIPPER_TEMPLATE_VARIABLES: readonly TemplateVariableSpec[] = [
  { token: "title", insertText: "{{title}}", category: "basic", labelKey: "template.variables.clipper.title", sample: "Understanding Local-First Software" },
  { token: "url", insertText: "{{url}}", category: "basic", labelKey: "template.variables.clipper.url", sample: "https://inkandswitch.com/local-first" },
  { token: "domain", insertText: "{{domain}}", category: "basic", labelKey: "template.variables.clipper.domain", sample: "inkandswitch.com" },
  { token: "site", insertText: "{{site}}", category: "basic", labelKey: "template.variables.clipper.site", sample: "Ink & Switch" },
  { token: "author", insertText: "{{author}}", category: "basic", labelKey: "template.variables.clipper.author", sample: "Martin Kleppmann" },
  { token: "published", insertText: "{{published}}", category: "basic", labelKey: "template.variables.clipper.published", sample: "2026-11-18" },
  { token: "date", insertText: "{{date}}", category: "basic", labelKey: "template.variables.clipper.date", sample: "2026-12-06" },
  { token: "time", insertText: "{{time}}", category: "basic", labelKey: "template.variables.clipper.time", sample: "21:30" },
  { token: "wordCount", insertText: "{{wordCount}}", category: "basic", labelKey: "template.variables.clipper.wordCount", sample: "2480" },
  { token: "content", insertText: "{{content}}", category: "content", labelKey: "template.variables.clipper.content", sample: "# Article Content…" },
  { token: "excerpt", insertText: "{{excerpt}}", category: "content", labelKey: "template.variables.clipper.excerpt", sample: "Local-first software keeps data on your device…" },
  { token: "selection", insertText: "{{selection}}", category: "content", labelKey: "template.variables.clipper.selection", sample: "Selected paragraph…" },
  { token: "highlights", insertText: "{{highlights}}", category: "content", labelKey: "template.variables.clipper.highlights", sample: "> Highlighted quote…" },
  { token: "transcript", insertText: "{{transcript}}", category: "content", labelKey: "template.variables.clipper.transcript", sample: "[00:12] Opening…" },
  { token: "meta:description", insertText: "{{meta:description}}", category: "dynamic", labelKey: "template.variables.clipper.metaDescription", sample: "Essay on local-first apps" },
  { token: "meta:og:image", insertText: "{{meta:og:image}}", category: "dynamic", labelKey: "template.variables.clipper.ogImage", sample: "https://example.com/cover.png" },
  { token: "schema:headline", insertText: "{{schema:headline}}", category: "dynamic", labelKey: "template.variables.clipper.schemaHeadline", sample: "Structured Headline" },
  { token: "selector:h1", insertText: "{{selector:h1}}", category: "dynamic", labelKey: "template.variables.clipper.selectorText", sample: "Main Heading" },
  { token: 'prompt:"..."', insertText: '{{"Summarize key takeaways in 3 bullet points"}}', category: "ai", labelKey: "template.variables.clipper.prompt", sample: "✨ AI generated summary" },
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

  if (type === CLIPPER_TRIGGER_TYPES.byKey.Regex) {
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

  if (type === CLIPPER_TRIGGER_TYPES.byKey.UrlPrefix) {
    if (!testUrl) return { valid: true, matched: false };
    const matched = testUrl.toLowerCase().startsWith(trimmed.toLowerCase());
    return {
      valid: true,
      matched,
      matchedSegment: matched ? testUrl.slice(0, trimmed.length) : undefined,
    };
  }

  if (type === CLIPPER_TRIGGER_TYPES.byKey.Glob) {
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
