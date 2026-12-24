import { maskMarkdownNonCodeLines } from "@inkade/core/pure";
import createDOMPurify, { type DOMPurify, type WindowLike } from "dompurify";
import { normalizeExternalUrl, normalizeImageUrl } from "./url-utils.ts";

const htmlPurifyByWindow = new WeakMap<object, DOMPurify>();

const EXTERNAL_HTML_FORBIDDEN_TAGS = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "meta",
  "link",
  "base",
  "svg",
  "math",
];

const EXTERNAL_HTML_FORBIDDEN_ATTRS = ["srcdoc", "formaction"];

const DANGEROUS_PAIRED_TAG_RE =
  /<(script|style|iframe|object|embed|svg|math|form)\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/\1\s*>/gi;

const DANGEROUS_STANDALONE_TAG_RE =
  /<\/?(?:script|style|iframe|object|embed|svg|math|form|meta|link|base)\b(?:"[^"]*"|'[^']*'|[^'">])*\/?>/gi;

const HTML_COMMENT_PLACEHOLDER_PREFIX = "\u0000INKADE_COMMENT_";
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const HTML_TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const HTML_ATTR_RE =
  /\s+([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const GFM_TABLE_SEPARATOR_RE =
  /^[ \t]*(?: {0,3}> ?)*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$|^[ \t]*(?: {0,3}> ?)*\|[ \t]*:?-+:?[ \t]*\|[ \t]*$/;

const MERMAID_CLICK_DANGEROUS_URI_RE =
  /(\bclick\b[^\r\n]*?)(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html)\s*:[^"']*\2/gi;
const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i;

function getOrCreateDomPurify(win?: WindowLike): DOMPurify | null {
  const targetWin: WindowLike | undefined =
    win ?? (typeof window !== "undefined" ? window : undefined);
  if (!targetWin) return null;
  let purify = htmlPurifyByWindow.get(targetWin);
  if (!purify) {
    purify = createDOMPurify(targetWin);
    if (!purify.isSupported) return null;
    htmlPurifyByWindow.set(targetWin, purify);
  }
  return purify;
}

/**
 * Sanitizes untrusted external HTML (e.g. clipboard `text/html` pastes) via DOMPurify,
 * removing scripts, inline event handlers, active embeds, and unsafe URL schemes.
 * Fails closed (`""`) when no supported DOM window is available.
 */
export function sanitizeExternalHtml(rawHtml: string, win?: WindowLike): string {
  if (!rawHtml) return "";
  const purify = getOrCreateDomPurify(win);
  if (!purify) return "";
  return purify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    ALLOW_UNKNOWN_PROTOCOLS: false,
    FORBID_TAGS: EXTERNAL_HTML_FORBIDDEN_TAGS,
    FORBID_ATTR: EXTERNAL_HTML_FORBIDDEN_ATTRS,
  });
}

function isSafeRawHtmlAttrValue(tagName: string, attrName: string, rawValue: string): boolean {
  const value = rawValue.trim();
  if (!value) return false;
  if (DANGEROUS_SCHEME_RE.test(value)) return false;
  if (attrName === "src" || attrName === "poster") {
    if (tagName === "img" || tagName === "image") {
      return normalizeImageUrl(value) !== null;
    }
    return normalizeExternalUrl(value) !== null;
  }
  return normalizeExternalUrl(value) !== null;
}

function sanitizeRawHtmlTagAttrs(tagName: string, rawAttrs: string): string {
  const lowerTag = tagName.toLowerCase();
  const kept: string[] = [];
  HTML_ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HTML_ATTR_RE.exec(rawAttrs)) !== null) {
    const rawName = match[1];
    if (!rawName) continue;
    const lowerName = rawName.toLowerCase();
    if (lowerName.startsWith("on") || lowerName === "srcdoc" || lowerName === "formaction") {
      continue;
    }
    const rawValue = match[2] ?? match[3] ?? match[4];
    if (
      lowerName === "href" ||
      lowerName === "src" ||
      lowerName === "xlink:href" ||
      lowerName === "action" ||
      lowerName === "poster" ||
      lowerName === "data"
    ) {
      if (rawValue === undefined || !isSafeRawHtmlAttrValue(lowerTag, lowerName, rawValue)) {
        continue;
      }
    }
    if (rawValue === undefined) {
      kept.push(` ${rawName}`);
    } else if (match[2] !== undefined) {
      kept.push(` ${rawName}="${match[2]}"`);
    } else if (match[3] !== undefined) {
      kept.push(` ${rawName}='${match[3]}'`);
    } else {
      kept.push(` ${rawName}=${rawValue}`);
    }
  }
  return kept.join("");
}

function stripDangerousRawHtmlFragment(fragment: string): string {
  if (!fragment.includes("<")) return fragment;
  const comments: string[] = [];
  const withPlaceholders = fragment.replace(HTML_COMMENT_RE, (comment) => {
    const idx = comments.length;
    comments.push(comment);
    return `${HTML_COMMENT_PLACEHOLDER_PREFIX}${idx}\u0000`;
  });

  const withoutDangerousTags = withPlaceholders
    .replace(DANGEROUS_PAIRED_TAG_RE, "")
    .replace(DANGEROUS_STANDALONE_TAG_RE, "");

  const sanitized = withoutDangerousTags.replace(
    HTML_TAG_RE,
    (_whole: string, tagName: string, rawAttrs: string) => {
      const lowerTag = tagName.toLowerCase();
      const selfClosing = /\/\s*$/.test(rawAttrs);
      const attrsWithoutSlash = selfClosing ? rawAttrs.replace(/\/\s*$/, "") : rawAttrs;
      const cleanAttrs = sanitizeRawHtmlTagAttrs(tagName, attrsWithoutSlash);
      if (lowerTag === "img" && !/\bsrc=/i.test(cleanAttrs)) {
        return "";
      }
      return selfClosing ? `<${tagName}${cleanAttrs} />` : `<${tagName}${cleanAttrs}>`;
    },
  );

  if (comments.length === 0) return sanitized;
  return sanitized.replace(
    new RegExp(`${HTML_COMMENT_PLACEHOLDER_PREFIX}(\\d+)\\u0000`, "g"),
    (_m, idxRaw: string) => comments[Number(idxRaw)] ?? "",
  );
}

function detectGfmTableLineIndexes(nonCodeLines: readonly string[]): ReadonlySet<number> {
  const tableLines = new Set<number>();
  let i = 0;
  while (i < nonCodeLines.length) {
    const line = nonCodeLines[i] ?? "";
    const next = nonCodeLines[i + 1] ?? "";
    if (line.includes("|") && i + 1 < nonCodeLines.length && GFM_TABLE_SEPARATOR_RE.test(next)) {
      tableLines.add(i);
      tableLines.add(i + 1);
      let j = i + 2;
      while (j < nonCodeLines.length) {
        const row = nonCodeLines[j] ?? "";
        if (!row.trim() || !row.includes("|")) break;
        tableLines.add(j);
        j += 1;
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return tableLines;
}

const DANGEROUS_PAIRED_TAG_NAMES = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "form",
]);

function findClosingBacktickRunOnLine(text: string, from: number, tickLen: number): number {
  const nlIdx = text.indexOf("\n", from);
  const lineEnd = nlIdx >= 0 ? nlIdx : text.length;
  let pos = from;
  while (pos < lineEnd) {
    if (text.charCodeAt(pos) === 0x60) {
      let runEnd = pos + 1;
      while (runEnd < lineEnd && text.charCodeAt(runEnd) === 0x60) runEnd += 1;
      if (runEnd - pos === tickLen) return runEnd;
      pos = runEnd;
      continue;
    }
    pos += 1;
  }
  return -1;
}

function scanHtmlTagEnd(text: string, openIdx: number): number {
  let quote: number | null = null;
  for (let i = openIdx + 1; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === 0x22 || ch === 0x27) {
      quote = ch;
    } else if (ch === 0x3e) {
      return i + 1;
    } else if (ch === 0x3c) {
      return -1;
    }
  }
  return -1;
}

function isPrecededByOddBackslashes(text: string, idx: number): boolean {
  let count = 0;
  let pos = idx - 1;
  while (pos >= 0 && text.charCodeAt(pos) === 0x5c) {
    count += 1;
    pos -= 1;
  }
  return count % 2 === 1;
}

function findHtmlCommentEnd(text: string, openIdx: number): number {
  if (text.startsWith("<!-->", openIdx)) return openIdx + 5;
  if (text.startsWith("<!--->", openIdx)) return openIdx + 6;
  const standardEnd = text.indexOf("-->", openIdx + 4);
  const bangEnd = text.indexOf("--!>", openIdx + 4);
  if (standardEnd >= 0 && (bangEnd < 0 || standardEnd < bangEnd)) {
    return standardEnd + 3;
  }
  return bangEnd >= 0 ? bangEnd + 4 : -1;
}

/**
 * CommonMark-precedence raw-HTML sanitizer for a non-code, non-table Markdown segment:
 * inline code spans outside open tags stay verbatim, HTML comments stay verbatim, and
 * raw HTML tags (including quoted attributes containing backticks or spanning lines)
 * are parsed whole before inline code spans can split them.
 */
function sanitizeSegmentOutsideInlineCode(segment: string): string {
  if (!segment.includes("<")) return segment;
  let out = "";
  let i = 0;
  while (i < segment.length) {
    const ch = segment.charCodeAt(i);
    if (ch === 0x60 && !isPrecededByOddBackslashes(segment, i)) {
      let runEnd = i + 1;
      while (runEnd < segment.length && segment.charCodeAt(runEnd) === 0x60) runEnd += 1;
      const closeEnd = findClosingBacktickRunOnLine(segment, runEnd, runEnd - i);
      const nextIdx = closeEnd >= 0 ? closeEnd : runEnd;
      out += segment.slice(i, nextIdx);
      i = nextIdx;
      continue;
    }
    if (ch === 0x3c && segment.startsWith("<!--", i)) {
      const commentEnd = findHtmlCommentEnd(segment, i);
      if (commentEnd > i) {
        out += segment.slice(i, commentEnd);
        i = commentEnd;
        continue;
      }
    }
    if (ch === 0x3c && i + 1 < segment.length) {
      const next = segment.charCodeAt(i + 1);
      const isTagStart =
        next === 0x2f || (next >= 0x41 && next <= 0x5a) || (next >= 0x61 && next <= 0x7a);
      if (isTagStart) {
        const tagEnd = scanHtmlTagEnd(segment, i);
        if (tagEnd > i) {
          const rawTag = segment.slice(i, tagEnd);
          const openNameMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])/.exec(rawTag);
          const openTagLower = openNameMatch?.[1]?.toLowerCase() ?? "";
          if (openTagLower && DANGEROUS_PAIRED_TAG_NAMES.has(openTagLower)) {
            const closeRe = new RegExp(`</${openTagLower}\\s*>`, "gi");
            closeRe.lastIndex = tagEnd;
            const closeMatch = closeRe.exec(segment);
            i = closeMatch ? closeMatch.index + closeMatch[0].length : tagEnd;
            continue;
          }
          out += stripDangerousRawHtmlFragment(rawTag);
          i = tagEnd;
          continue;
        }
      }
    }
    out += segment[i] ?? "";
    i += 1;
  }
  return out;
}

/**
 * Strips executable raw HTML tags, inline `on*` event handlers, and dangerous URL schemes
 * from Markdown inputs before handing them to TipTap's Markdown parser, while leaving fenced
 * code blocks, indented code, display math, inline code spans, GFM table cells (so literal
 * `<img ...>` / `<script>` examples inside tables round-trip escaped), and Inkade HTML
 * comment directives (`<!-- inkade:... -->`, `<!-- notes:... -->`) intact.
 */
export function sanitizeMarkdownRawHtml(rawMarkdown: string): string {
  if (!rawMarkdown || !rawMarkdown.includes("<")) return rawMarkdown;
  const lines = rawMarkdown.split("\n");
  const nonCodeLines = maskMarkdownNonCodeLines(lines);
  const tableLines = detectGfmTableLineIndexes(nonCodeLines);

  const nextLines: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const isCodeLine = line !== "" && !nonCodeLines[i];
    if (isCodeLine || tableLines.has(i)) {
      nextLines.push(line);
      i += 1;
      continue;
    }

    const start = i;
    let hasAngleBracket = line.includes("<");
    i += 1;
    while (i < lines.length) {
      const curr = lines[i] ?? "";
      const currIsCode = curr !== "" && !nonCodeLines[i];
      if (currIsCode || tableLines.has(i)) break;
      if (curr.includes("<")) hasAngleBracket = true;
      i += 1;
    }

    const segmentLines = lines.slice(start, i);
    if (!hasAngleBracket) {
      nextLines.push(...segmentLines);
      continue;
    }

    const sanitizedSegment = sanitizeSegmentOutsideInlineCode(segmentLines.join("\n"));
    nextLines.push(...sanitizedSegment.split("\n"));
  }

  return nextLines.join("\n");
}

/**
 * Sanitizes Mermaid chart source before invoking `mermaid.render`, preventing Mermaid's
 * off-screen DOM parsing from executing inline HTML event handlers or unsafe URIs before
 * post-render SVG sanitization runs.
 */
export function sanitizeMermaidChart(rawChart: string): string {
  if (!rawChart) return "";
  let cleaned = rawChart
    .replace(DANGEROUS_PAIRED_TAG_RE, "")
    .replace(DANGEROUS_STANDALONE_TAG_RE, "");

  cleaned = cleaned.replace(
    HTML_TAG_RE,
    (_whole: string, tagName: string, rawAttrs: string) => {
      const lowerTag = tagName.toLowerCase();
      if (lowerTag === "img" || lowerTag === "image") {
        return "";
      }
      const selfClosing = /\/\s*$/.test(rawAttrs);
      const attrsWithoutSlash = selfClosing ? rawAttrs.replace(/\/\s*$/, "") : rawAttrs;
      const cleanAttrs = sanitizeRawHtmlTagAttrs(tagName, attrsWithoutSlash);
      return selfClosing ? `<${tagName}${cleanAttrs} />` : `<${tagName}${cleanAttrs}>`;
    },
  );

  cleaned = cleaned.replace(MERMAID_CLICK_DANGEROUS_URI_RE, '$1""');
  return cleaned;
}
