import {
  decodeHtmlEntities,
  sanitizeMarkdownUrl,
  stripControlChars,
} from "../html-safety.ts";

/**
 * Context-aware sanitizers for Liquid template interpolation.
 *
 * Untrusted page metadata (`<title>`, `og:title`, `description`, `author`, `site`, …)
 * flows into six built-in templates plus arbitrary user templates. Each interpolation
 * position has a different breakout risk, so each gets its own sanitizer:
 *
 * - inline scalar (titles, authors, frontmatter values): no raw HTML tags, no line breaks
 * - wikilink scalar (`[[{{ title }}]]`): additionally no `[[` / `]]` pairs
 * - block text (transcripts): keeps line breaks, still neutralizes raw HTML tags
 * - frontmatter: re-escapes `"` / `\` and line breaks inside YAML quoted scalars
 */

const LINE_BREAK_RE = /\r\n|\r|\n/g;
const HORIZONTAL_SPACE_RUN_RE = /[ \t]{2,}/g;

/**
 * Executable/embedding HTML element names that can never appear in page metadata.
 * Kept as a denylist (not an allowlist) so ordinary prose such as `C++ <vector>`
 * survives intact and is merely entity-escaped below.
 */
const DANGEROUS_TAG_NAMES = [
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "svg",
  "math",
  "img",
  "picture",
  "video",
  "audio",
  "source",
  "track",
  "canvas",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "select",
  "option",
  "textarea",
  "marquee",
] as const;

const DANGEROUS_TAG_ALT = DANGEROUS_TAG_NAMES.join("|");
const DANGEROUS_PAIRED_TAG_RE = new RegExp(
  `<(${DANGEROUS_TAG_ALT})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`,
  "gi",
);
const DANGEROUS_TAG_RE = new RegExp(`<\\/?(?:${DANGEROUS_TAG_ALT})\\b[^>]*>`, "gi");

/**
 * Decodes HTML entities (so double-encoded `&lt;script&gt;` cannot survive as a live tag
 * after a Markdown host decodes it), removes executable/embedding tags, and escapes any
 * remaining `<` so no raw HTML tag can be emitted into an external Markdown host.
 */
export function neutralizeRawHtmlTags(value: string): string {
  const decoded = stripControlChars(decodeHtmlEntities(value));
  return decoded
    .replace(DANGEROUS_PAIRED_TAG_RE, " ")
    .replace(DANGEROUS_TAG_RE, " ")
    .replace(/</g, "&lt;");
}

/** Block tags that can execute or embed active content inside a Markdown host. */
const ACTIVE_HTML_BLOCK_RE =
  /<(script|style|iframe|frame|frameset|object|embed|applet|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const ACTIVE_HTML_TAG_RE =
  /<\/?(?:script|style|iframe|frame|frameset|object|embed|applet|template|noscript|svg|math|link|meta|base|form|input|button|select|option|textarea)\b[^>]*>/gi;
/** Inline event handlers (`onerror`, `onload`, `onclick`, …) in any quoting style. */
const INLINE_EVENT_HANDLER_RE =
  /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
/** `srcdoc` injects a full document; set/remove the attribute rather than trying to sanitize it. */
const SRCDOC_ATTRIBUTE_RE = /\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
/** `javascript:`/`vbscript:` URLs and non-image `data:` URLs in URL-bearing attributes. */
const ACTIVE_URL_ATTRIBUTE_RE =
  /\s+(?:href|src|action|formaction|xlink:href|poster|background)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;

function isActiveUrlTarget(value: string): boolean {
  const bare = stripControlChars(decodeHtmlEntities(value.replace(/^["']|["']$/g, "")))
    .replace(/\s+/g, "")
    .toLowerCase();
  if (bare.startsWith("javascript:") || bare.startsWith("vbscript:")) return true;
  return bare.startsWith("data:") && !bare.startsWith("data:image/");
}

/**
 * Sanitizes `{{ selectorHtml:… }}` lookup output before it can reach a note.
 *
 * The lookup intentionally returns page HTML so `| markdown` can convert it through the
 * URL-allowlisted Turndown pipeline, but an unfiltered interpolation used to write raw page
 * markup (inline event handlers included) straight into `contentMarkdown`. Active blocks, event
 * handlers, `srcdoc`, and script/data URLs are removed here; ordinary formatting tags survive so
 * the `| markdown` path keeps working.
 */
export function sanitizeSelectorHtml(value: string): string {
  return value
    .replace(ACTIVE_HTML_BLOCK_RE, " ")
    .replace(ACTIVE_HTML_TAG_RE, " ")
    .replace(INLINE_EVENT_HANDLER_RE, "")
    .replace(SRCDOC_ATTRIBUTE_RE, "")
    // Dropping the whole attribute (instead of rewriting it to `#`) keeps the Markdown output
    // clean: Turndown then renders the anchor text instead of a dead `[text](#)` link.
    .replace(ACTIVE_URL_ATTRIBUTE_RE, (match, rawTarget: string) =>
      isActiveUrlTarget(rawTarget) ? "" : match,
    );
}

/** Single-line metadata scalar: HTML-neutral, control-free, line breaks flattened. */
export function sanitizeInlineScalar(value: string): string {
  return neutralizeRawHtmlTags(value)
    .replace(LINE_BREAK_RE, " ")
    .replace(HORIZONTAL_SPACE_RUN_RE, " ")
    .trim();
}

/**
 * Wikilink-safe scalar: additionally collapses `[[` / `]]` so `[[{{ title }}]]` can never
 * be closed early by a hostile title (e.g. `Innocent [[Fake]]`).
 */
export function sanitizeWikilinkScalar(value: string): string {
  return sanitizeInlineScalar(value)
    .replace(/\[\[/g, "[")
    .replace(/\]\]/g, "]");
}

/** Block text: keeps line structure (transcripts, excerpts) while neutralizing raw HTML. */
export function sanitizeBlockText(value: string): string {
  return neutralizeRawHtmlTags(value).replace(/[ \t]+\n/g, "\n");
}

/** Sanitizes a metadata URL for Markdown interpolation; unsafe schemes collapse to `""`. */
export function sanitizeMetadataUrl(value: string): string {
  return sanitizeMarkdownUrl(value, "link") ?? "";
}

/** Recursively sanitizes the string leaves of adapter-provided `variables` values. */
export function sanitizeVariableValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeBlockText(value);
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item) => sanitizeVariableValue(item));
  }
  return value;
}

const FRONTMATTER_BLOCK_RE = /^(---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/;
const FRONTMATTER_KEY_LINE_RE = /^(\s*(?:-\s+)?[^\s#][^:]*:\s*)([\s\S]*)$/;

function escapeYamlDoubleQuoted(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner.charAt(i);
    if (ch === "\\") {
      const next = inner[i + 1];
      if (next === undefined) {
        out += "\\\\";
      } else {
        out += `\\${next}`;
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      out += '\\"';
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

function isEscapedQuoteAt(value: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && value[i] === "\\"; i--) backslashes += 1;
  return backslashes % 2 === 1;
}

function isClosedQuotedScalar(value: string, quote: string): boolean {
  const trimmed = value.trimEnd();
  return (
    trimmed.length >= 2 &&
    trimmed.endsWith(quote) &&
    !isEscapedQuoteAt(trimmed, trimmed.length - 1)
  );
}

function sanitizeFrontmatterLine(line: string): string {
  const match = FRONTMATTER_KEY_LINE_RE.exec(line);
  if (!match) return line;
  const prefix = match[1] ?? "";
  const value = (match[2] ?? "").trim();
  if (!value) return line;

  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return `${prefix}"${escapeYamlDoubleQuoted(value.slice(1, -1))}"`;
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return `${prefix}'${value.slice(1, -1).replace(/'/g, "''").replace(LINE_BREAK_RE, " ")}'`;
  }
  return `${prefix}${value.replace(LINE_BREAK_RE, " ")}`;
}

/**
 * Hardens a leading YAML frontmatter block rendered from a template so a hostile scalar
 * can never break out of its quoted value or inject extra keys. Multi-line quoted scalars
 * are re-folded onto one escaped line. Blocks without any `key:` line (e.g. a horizontal
 * rule) are left untouched.
 */
export function sanitizeLeadingFrontmatter(markdown: string): string {
  const match = FRONTMATTER_BLOCK_RE.exec(markdown);
  if (!match) return markdown;
  const body = match[2] ?? "";
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  let keyLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const keyMatch = FRONTMATTER_KEY_LINE_RE.exec(line);
    if (!keyMatch) {
      out.push(line);
      continue;
    }
    keyLines += 1;
    let value = keyMatch[2] ?? "";
    const firstChar = value.trimStart()[0];
    if (firstChar === '"' || firstChar === "'") {
      while (!isClosedQuotedScalar(value, firstChar) && i + 1 < lines.length) {
        i += 1;
        value += `\n${lines[i] ?? ""}`;
      }
    }
    out.push(sanitizeFrontmatterLine(`${keyMatch[1]}${value}`));
  }

  if (keyLines === 0) return markdown;
  return `${match[1]}${out.join("\n")}${match[3]}${markdown.slice(match[0].length)}`;
}

/** Sanitizes a flat/nested template variable map (every string leaf becomes a single-line scalar). */
export function sanitizeTemplateVariableMap(
  vars: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(vars)) {
    out[key] = sanitizeInlineVariableValue(value);
  }
  return out;
}

function sanitizeInlineVariableValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeInlineScalar(value);
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item) => sanitizeInlineVariableValue(item));
  }
  return value;
}
