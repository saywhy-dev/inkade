/**
 * Unified Markdown code-fence and inline-backtick scanner shared across syntax AST transforms,
 * streaming code stabilization, serialized Markdown entity unescaping, and mustache restoration.
 */

import { findRaggedTableLineIndexes } from "./gfm-table.ts";
import { parseBlockRefId } from "./syntax-wikilink.ts";

const INKADE_BLOCK_REF_INLINE_RE = /\(\(([^()\n]*)\)\)/g;

export interface MarkdownFenceMatch {
  readonly char: "`" | "~";
  readonly length: number;
  readonly bqDepth?: number | undefined;
}

export interface MarkdownProtectedRange {
  readonly start: number;
  readonly end: number;
  readonly kind: "fence" | "inlineCode";
}

export interface MarkdownCodeStructure {
  readonly masked: string;
  readonly openFenceAtEnd: MarkdownFenceMatch | null;
  readonly protectedRanges: readonly MarkdownProtectedRange[];
}

export interface ScanMarkdownCodeOptions {
  readonly startsAtLineBoundary?: boolean | undefined;
  readonly singleLineInlineCode?: boolean | undefined;
}

interface ParsedBlockquoteLine {
  readonly bqDepth: number;
  readonly rest: string;
}

function splitBlockquotePrefix(lineWithoutCr: string): ParsedBlockquoteLine {
  const bqMatch = /^((?: {0,3}> ?)*)(.*)$/.exec(lineWithoutCr);
  const bqPrefix = bqMatch?.[1] ?? "";
  const rest = bqMatch?.[2] ?? lineWithoutCr;
  const bqDepth = bqPrefix ? (bqPrefix.match(/>/g)?.length ?? 0) : 0;
  return { bqDepth, rest };
}

function matchFenceOpen(rest: string): MarkdownFenceMatch | null {
  const openMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(rest);
  if (!openMatch?.[1]) return null;
  const marker = openMatch[1];
  const ch = marker[0] as "`" | "~";
  const info = openMatch[2] ?? "";
  // CommonMark rejects backtick fences whose info string contains another backtick.
  if (ch === "`" && info.includes("`")) return null;
  return { char: ch, length: marker.length };
}

function isMatchingFenceClose(rest: string, openChar: "`" | "~", openLen: number): boolean {
  const closeMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(rest);
  return Boolean(
    closeMatch?.[1] &&
      closeMatch[1][0] === openChar &&
      closeMatch[1].length >= openLen,
  );
}

function findInlineCodeSpanEnd(
  src: string,
  startIdx: number,
  singleLineOnly: boolean,
): { readonly tickEnd: number; readonly closeEnd: number } | null {
  let backslashes = 0;
  for (let b = startIdx - 1; b >= 0 && src[b] === "\\"; b -= 1) {
    backslashes += 1;
  }
  let tickEnd = startIdx + 1;
  while (tickEnd < src.length && src[tickEnd] === "`") {
    tickEnd += 1;
  }
  if (backslashes % 2 === 1) {
    return null;
  }

  const tickLen = tickEnd - startIdx;
  let scan = tickEnd;
  while (scan < src.length) {
    const ch = src[scan];
    if (ch === "\n") {
      if (singleLineOnly) return null;
      if (/^[ \t]*\r?\n/.test(src.slice(scan + 1))) {
        return null;
      }
      scan += 1;
      continue;
    }
    if (ch === "`") {
      let runEnd = scan + 1;
      while (runEnd < src.length && src[runEnd] === "`") {
        runEnd += 1;
      }
      if (runEnd - scan === tickLen) {
        return { tickEnd, closeEnd: runEnd };
      }
      scan = runEnd;
      continue;
    }
    scan += 1;
  }
  return null;
}

/**
 * Scans Markdown into a space-masked mirror (preserving `\r`/`\n`), exact code intervals,
 * and whether a fenced code block remains unclosed at EOF.
 */
export function scanMarkdownCodeStructure(
  src: string,
  options?: ScanMarkdownCodeOptions,
): MarkdownCodeStructure {
  const startsAtLineBoundary = options?.startsAtLineBoundary ?? true;
  const singleLineInlineCode = options?.singleLineInlineCode ?? false;

  if (!src.includes("`") && !src.includes("~")) {
    return {
      masked: src,
      openFenceAtEnd: null,
      protectedRanges: [],
    };
  }

  const lines = src.split("\n");
  let inFenceChar: "`" | "~" | null = null;
  let inFenceLen = 0;
  let fenceBqDepth = 0;

  const fenceLineRanges: Array<{ readonly start: number; readonly end: number; readonly maskedLine: string }> = [];
  let lineOffset = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? "";
    const hasCr = rawLine.endsWith("\r");
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    const suffix = hasCr ? "\r" : "";
    const { bqDepth, rest } = splitBlockquotePrefix(line);

    if (inFenceChar !== null && bqDepth < fenceBqDepth) {
      inFenceChar = null;
      inFenceLen = 0;
      fenceBqDepth = 0;
    }

    let lineIsFence = false;
    if (inFenceChar !== null) {
      lineIsFence = true;
      if (bqDepth === fenceBqDepth && isMatchingFenceClose(rest, inFenceChar, inFenceLen)) {
        inFenceChar = null;
        inFenceLen = 0;
        fenceBqDepth = 0;
      }
    } else if (idx > 0 || startsAtLineBoundary) {
      const opened = matchFenceOpen(rest);
      if (opened) {
        inFenceChar = opened.char;
        inFenceLen = opened.length;
        fenceBqDepth = bqDepth;
        lineIsFence = true;
      }
    }

    const maskedLine = lineIsFence ? " ".repeat(line.length) + suffix : rawLine;
    fenceLineRanges.push({
      start: lineOffset,
      end: lineOffset + rawLine.length,
      maskedLine,
    });
    lineOffset += rawLine.length + 1;
  }

  const openFenceAtEnd: MarkdownFenceMatch | null =
    inFenceChar !== null
      ? { char: inFenceChar, length: inFenceLen, bqDepth: fenceBqDepth }
      : null;

  const protectedRanges: MarkdownProtectedRange[] = [];
  for (const r of fenceLineRanges) {
    if (r.maskedLine !== src.slice(r.start, r.end)) {
      protectedRanges.push({ start: r.start, end: r.end, kind: "fence" });
    }
  }

  const fenceMasked = fenceLineRanges.map((r) => r.maskedLine).join("\n");
  if (!fenceMasked.includes("`")) {
    return { masked: fenceMasked, openFenceAtEnd, protectedRanges };
  }

  let out = "";
  let i = 0;
  while (i < fenceMasked.length) {
    if (fenceMasked[i] === "`") {
      let tickEnd = i + 1;
      while (tickEnd < fenceMasked.length && fenceMasked[tickEnd] === "`") {
        tickEnd += 1;
      }
      const span = findInlineCodeSpanEnd(fenceMasked, i, singleLineInlineCode);
      if (span) {
        protectedRanges.push({ start: i, end: span.closeEnd, kind: "inlineCode" });
        for (let k = i; k < span.closeEnd; k += 1) {
          const ch = fenceMasked[k];
          out += ch === "\n" || ch === "\r" ? ch : " ";
        }
        i = span.closeEnd;
        continue;
      }
      out += fenceMasked.slice(i, tickEnd);
      i = tickEnd;
      continue;
    }

    const nextTick = fenceMasked.indexOf("`", i);
    if (nextTick === -1) {
      out += fenceMasked.slice(i);
      break;
    }
    out += fenceMasked.slice(i, nextTick);
    i = nextTick;
  }

  protectedRanges.sort((a, b) => a.start - b.start);
  return { masked: out, openFenceAtEnd, protectedRanges };
}

/**
 * Applies `transform` solely to slices outside fenced code blocks and inline code spans.
 */
export function mapMarkdownOutsideCode(
  src: string,
  transform: (chunk: string) => string,
  options?: ScanMarkdownCodeOptions,
): string {
  const { protectedRanges } = scanMarkdownCodeStructure(src, options);
  if (protectedRanges.length === 0) {
    return transform(src);
  }
  let out = "";
  let cursor = 0;
  for (const range of protectedRanges) {
    if (range.start > cursor) {
      out += transform(src.slice(cursor, range.start));
    }
    out += src.slice(range.start, range.end);
    cursor = range.end;
  }
  if (cursor < src.length) {
    out += transform(src.slice(cursor));
  }
  return out;
}

/**
 * Masks fenced code blocks and inline code spans with equal-length spaces while preserving newlines
 * so offset-based scanners stay aligned 1:1 without matching inside code.
 */
export function maskMarkdownCodeBlocksAndSpans(
  src: string,
  startsAtLineBoundary = true,
): string {
  return scanMarkdownCodeStructure(src, { startsAtLineBoundary }).masked;
}

/**
 * Closes any trailing unclosed fenced code block during active streaming
 * so partial markdown buffers remain readable and properly styled.
 */
export function stabilizeStreamingMarkdown(markdown: string): string {
  const { openFenceAtEnd } = scanMarkdownCodeStructure(markdown);
  if (!openFenceAtEnd) return markdown;
  const suffix = markdown.endsWith("\n") ? "" : "\n";
  const bqDepth = openFenceAtEnd.bqDepth ?? 0;
  const bqPrefix = bqDepth > 0 ? "> ".repeat(bqDepth) : "";
  return `${markdown}${suffix}${bqPrefix}${openFenceAtEnd.char.repeat(openFenceAtEnd.length)}\n`;
}

function countIndentColumns(line: string): number {
  let cols = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") {
      cols += 1;
    } else if (ch === "\t") {
      cols += 4 - (cols % 4);
    } else {
      break;
    }
  }
  return cols;
}

/**
 * Post-processes TipTap Markdown serialization output so stray `&amp;` HTML entities
 * emitted by the Markdown serializer in headings/paragraphs/links do not leak into
 * stored Markdown or revision diffs, while leaving fenced code blocks (including
 * blockquote-prefixed fences), indented code blocks, display math blocks, and
 * inline code spans untouched.
 *
 * Also restores `((nodeId))` block references whose `_` was escaped by the serializer
 * (`((blk\_abc123))` -> `((blk_abc123))`) so round-tripping never breaks block refs.
 */
export function sanitizeSerializedMarkdown(rawMarkdown: string): string {
  const markdown = unescapeSerializedBlockRefs(rawMarkdown);
  if (!markdown.includes("&amp;")) return markdown;
  const lines = markdown.split("\n");
  let inFenceChar: "`" | "~" | null = null;
  let inFenceLen = 0;
  let fenceBqDepth = 0;
  let inMathBlock = false;
  let mathBqDepth = 0;
  let prevBqDepth = 0;
  let listContentIndent = 0;
  let prevLineKind: "blank" | "paragraph" | "list" | "indentedCode" | "other" = "blank";
  const raggedTableLines = findRaggedTableLineIndexes(lines);

  const processed = lines.map((rawLine, lineIndex) => {
    const lineNoCr = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const { bqDepth, rest } = splitBlockquotePrefix(lineNoCr);

    if (bqDepth !== prevBqDepth) {
      listContentIndent = 0;
      prevLineKind = "blank";
      prevBqDepth = bqDepth;
    }

    if (inFenceChar !== null && bqDepth < fenceBqDepth) {
      inFenceChar = null;
      inFenceLen = 0;
      fenceBqDepth = 0;
    }
    if (inMathBlock && bqDepth < mathBqDepth) {
      inMathBlock = false;
      mathBqDepth = 0;
    }

    if (inFenceChar !== null) {
      if (bqDepth === fenceBqDepth && isMatchingFenceClose(rest, inFenceChar, inFenceLen)) {
        inFenceChar = null;
        inFenceLen = 0;
        fenceBqDepth = 0;
        prevLineKind = "other";
      }
      return rawLine;
    }

    if (inMathBlock) {
      if (bqDepth === mathBqDepth && /^[ \t]*\$\$[ \t]*$/.test(rest)) {
        inMathBlock = false;
        mathBqDepth = 0;
        prevLineKind = "other";
      }
      return rawLine;
    }

    if (rest.trim().length === 0) {
      prevLineKind = "blank";
      return rawLine;
    }

    const indent = countIndentColumns(rest);
    if (indent < listContentIndent && prevLineKind !== "paragraph") {
      listContentIndent = 0;
    }

    if (indent >= listContentIndent + 4 && prevLineKind !== "paragraph") {
      prevLineKind = "indentedCode";
      return rawLine;
    }

    const opened = matchFenceOpen(rest);
    if (opened) {
      inFenceChar = opened.char;
      inFenceLen = opened.length;
      fenceBqDepth = bqDepth;
      prevLineKind = "other";
      return rawLine;
    }

    if (/^[ \t]*\$\$[ \t]*$/.test(rest)) {
      inMathBlock = true;
      mathBqDepth = bqDepth;
      prevLineKind = "other";
      return rawLine;
    }

    const listMatch = /^( *)((?:[-*+]|\d{1,9}[.)]) +)/.exec(rest);
    if (listMatch && indent < listContentIndent + 4) {
      listContentIndent = (listMatch[1] ?? "").length + (listMatch[2] ?? "").length;
      prevLineKind = "list";
    } else if (/^ {0,3}(?:#{1,6}(?:\s|$)|<!--|(?:[-*_] *){3,}$)/.test(rest)) {
      prevLineKind = "other";
    } else {
      prevLineKind = "paragraph";
    }

    // A ragged GFM table is a verbatim line block (the serializer writes it from its raw source),
    // so its `&amp;`/`\|` cells must not be rewritten here.
    if (raggedTableLines.has(lineIndex)) {
      prevLineKind = "other";
      return rawLine;
    }

    return mapMarkdownOutsideCode(
      rawLine,
      (chunk) => chunk.replace(/&amp;/g, "&"),
      { startsAtLineBoundary: false, singleLineInlineCode: true },
    );
  });

  return processed.join("\n");
}

/**
 * Restores `((nodeId))` block references whose identifier characters were backslash-escaped by a
 * Markdown serializer (`((blk\_abc123))` -> `((blk_abc123))`), leaving fenced/inline code untouched.
 * References whose unescaped body is not a safe block-ref id are left exactly as written.
 */
function unescapeSerializedBlockRefs(markdown: string): string {
  if (!markdown.includes("((") || !markdown.includes("\\")) return markdown;
  return mapMarkdownOutsideCode(markdown, (chunk) => {
    if (!chunk.includes("((") || !chunk.includes("\\")) return chunk;
    return chunk.replace(INKADE_BLOCK_REF_INLINE_RE, (whole: string, inner: string) => {
      if (!inner.includes("\\")) return whole;
      const refId = parseBlockRefId(inner);
      return refId === null ? whole : `((${refId}))`;
    });
  });
}

/**
 * Restores template interpolation tokens (`{{date}}`, `{{space.name}}`, `{{title}}`)
 * escaped by rich-text Markdown serializers while keeping fenced/inline code untouched.
 */
export function unescapeTemplateMustaches(markdown: string): string {
  if (!markdown.includes("\\{")) return markdown;
  return mapMarkdownOutsideCode(markdown, (chunk) =>
    chunk
      .replace(/\\\{\\?\{([^}\r\n]+?)\\\}\\?\}/g, "{{$1}}")
      .replace(/\\\{\\?%([^%\r\n]+?)\\?%\\\}/g, "{%$1%}"),
  );
}
