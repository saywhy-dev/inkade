/**
 * Unified Markdown code-fence and inline-backtick scanner shared across syntax AST transforms,
 * streaming code stabilization, serialized Markdown entity unescaping, and mustache restoration.
 */

import { classifyGfmTableLines, findGfmTablePipePositions } from "./gfm-table.ts";
import { parseBlockRefId } from "./syntax-wikilink.ts";

const INKADE_BLOCK_REF_INLINE_RE = /\(\(([^()\n]*)\)\)/g;
const INTRAWORD_ESCAPED_UNDERSCORE_RE =
  /(?<=[A-Za-z0-9\u4e00-\u9fa5])\\_(?=[A-Za-z0-9\u4e00-\u9fa5])/g;
const TABLE_BR_VARIANT_RE = /<br\s*\/?>/gi;
const TABLE_TAG_START_CHAR_RE = /[A-Za-z/!?]/;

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

interface TableEntityState {
  inTagLike: boolean;
}

function sanitizeTableTextChunk(chunk: string, state: TableEntityState): string {
  const normalizedBr = chunk.includes("<") ? chunk.replace(TABLE_BR_VARIANT_RE, "<br>") : chunk;
  if (!normalizedBr.includes("&")) return normalizedBr;

  let out = "";
  let i = 0;
  while (i < normalizedBr.length) {
    if (normalizedBr.startsWith("&amp;", i)) {
      out += "&";
      i += 5;
      continue;
    }
    if (normalizedBr.startsWith("&lt;", i)) {
      const nextChar = normalizedBr.charAt(i + 4);
      if (TABLE_TAG_START_CHAR_RE.test(nextChar)) {
        state.inTagLike = true;
        out += "&lt;";
      } else {
        out += "<";
      }
      i += 4;
      continue;
    }
    if (normalizedBr.startsWith("&gt;", i)) {
      if (state.inTagLike) {
        state.inTagLike = false;
        out += "&gt;";
      } else {
        out += ">";
      }
      i += 4;
      continue;
    }
    out += normalizedBr[i];
    i += 1;
  }
  return out;
}

function sanitizeWellFormedTableCell(cell: string): string {
  const { protectedRanges } = scanMarkdownCodeStructure(cell, {
    startsAtLineBoundary: false,
    singleLineInlineCode: true,
  });
  const state: TableEntityState = { inTagLike: false };
  if (protectedRanges.length === 0) {
    return sanitizeTableTextChunk(cell, state);
  }
  let out = "";
  let cursor = 0;
  for (const range of protectedRanges) {
    if (range.start > cursor) {
      out += sanitizeTableTextChunk(cell.slice(cursor, range.start), state);
    }
    out += cell.slice(range.start, range.end);
    cursor = range.end;
  }
  if (cursor < cell.length) {
    out += sanitizeTableTextChunk(cell.slice(cursor), state);
  }
  return out;
}

function sanitizeWellFormedTableLine(rawLine: string): string {
  const hasCr = rawLine.endsWith("\r");
  const line = hasCr ? rawLine.slice(0, -1) : rawLine;
  const separators = findGfmTablePipePositions(line);
  if (separators.length === 0) {
    return sanitizeWellFormedTableCell(line) + (hasCr ? "\r" : "");
  }
  let out = "";
  let start = 0;
  for (const pos of separators) {
    out += sanitizeWellFormedTableCell(line.slice(start, pos));
    out += "|";
    start = pos + 1;
  }
  out += sanitizeWellFormedTableCell(line.slice(start));
  return hasCr ? `${out}\r` : out;
}

function scanNonCodeLineMask(lines: readonly string[]): {
  readonly nonCodeLines: string[];
  readonly isCodeLine: boolean[];
} {
  let inFenceChar: "`" | "~" | null = null;
  let inFenceLen = 0;
  let fenceBqDepth = 0;
  let inMathBlock = false;
  let mathBqDepth = 0;
  let prevBqDepth = 0;
  let listContentIndent = 0;
  let prevLineKind: "blank" | "paragraph" | "list" | "indentedCode" | "other" = "blank";

  const nonCodeLines: string[] = [];
  const isCodeLine: boolean[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (rawLine === undefined) continue;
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
      isCodeLine.push(true);
      nonCodeLines.push("");
      continue;
    }

    if (inMathBlock) {
      if (bqDepth === mathBqDepth && /^[ \t]*\$\$[ \t]*$/.test(rest)) {
        inMathBlock = false;
        mathBqDepth = 0;
        prevLineKind = "other";
      }
      isCodeLine.push(true);
      nonCodeLines.push("");
      continue;
    }

    if (rest.trim().length === 0) {
      prevLineKind = "blank";
      isCodeLine.push(false);
      nonCodeLines.push(rawLine);
      continue;
    }

    const indent = countIndentColumns(rest);
    if (indent < listContentIndent && prevLineKind !== "paragraph") {
      listContentIndent = 0;
    }

    if (indent >= listContentIndent + 4 && prevLineKind !== "paragraph") {
      prevLineKind = "indentedCode";
      isCodeLine.push(true);
      nonCodeLines.push("");
      continue;
    }

    const opened = matchFenceOpen(rest);
    if (opened) {
      inFenceChar = opened.char;
      inFenceLen = opened.length;
      fenceBqDepth = bqDepth;
      prevLineKind = "other";
      isCodeLine.push(true);
      nonCodeLines.push("");
      continue;
    }

    if (/^[ \t]*\$\$[ \t]*$/.test(rest)) {
      inMathBlock = true;
      mathBqDepth = bqDepth;
      prevLineKind = "other";
      isCodeLine.push(true);
      nonCodeLines.push("");
      continue;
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

    isCodeLine.push(false);
    nonCodeLines.push(rawLine);
  }

  return { nonCodeLines, isCodeLine };
}

/**
 * Replaces fenced code blocks, display math blocks, and CommonMark 4-space indented code blocks
 * (respecting blockquote depth and list continuation indents) with empty lines for table scanning.
 */
export function maskMarkdownNonCodeLines(lines: readonly string[]): string[] {
  return scanNonCodeLineMask(lines).nonCodeLines;
}

/**
 * Post-processes TipTap Markdown serialization output so stray `&amp;` HTML entities
 * emitted by the Markdown serializer in headings/paragraphs/links do not leak into
 * stored Markdown or revision diffs, while leaving fenced code blocks (including
 * blockquote-prefixed fences), indented code blocks, display math blocks, inline
 * code spans, and ragged GFM tables untouched.
 *
 * Inside well-formed rectangular GFM tables (outside code spans), non-tag comparisons
 * (`a &lt; b`, `c &gt; d`) are restored to literal `<`/`>` while tag-like sequences
 * (`&lt;T&gt;`, `&lt;script&gt;...&lt;/script&gt;`) stay entity-encoded, and `<br>`
 * variants normalize to lowercase `<br>`.
 *
 * Also restores `((nodeId))` block references whose `_` was escaped by the serializer
 * (`((blk\_abc123))` -> `((blk_abc123))`) so round-tripping never breaks block refs.
 */
const AUTOLINK_URL_RE = /^<[A-Za-z][A-Za-z0-9+.-]*:[^>\s]+>/;

function countPrecedingBackslashes(src: string, index: number): number {
  let bs = 0;
  for (let b = index - 1; b >= 0 && src[b] === "\\"; b -= 1) bs += 1;
  return bs;
}

function findProtectedInlineSpanEnd(chunk: string, i: number): number {
  const ch = chunk[i];
  if (ch === "$" && countPrecedingBackslashes(chunk, i) % 2 === 0) {
    // Single-line display math: `$$ x\_1 + x\_2 $$` (spaces allowed inside).
    if (chunk[i + 1] === "$") {
      let close = chunk.indexOf("$$", i + 2);
      while (close > i + 1) {
        if (countPrecedingBackslashes(chunk, close) % 2 === 0) return close + 2;
        close = chunk.indexOf("$$", close + 2);
      }
      return -1;
    }
    const nextCh = chunk[i + 1];
    if (nextCh !== undefined && nextCh !== " " && nextCh !== "\t") {
      let close = chunk.indexOf("$", i + 1);
      while (close > i) {
        const prevCh = chunk[close - 1];
        if (countPrecedingBackslashes(chunk, close) % 2 === 0 && prevCh !== " " && prevCh !== "\t") {
          return close + 1;
        }
        close = chunk.indexOf("$", close + 1);
      }
    }
    return -1;
  }
  if (ch === "]" && chunk[i + 1] === "(" && countPrecedingBackslashes(chunk, i) % 2 === 0) {
    let depth = 1;
    for (let j = i + 2; j < chunk.length; j += 1) {
      if (chunk[j] === "\\" && j + 1 < chunk.length) {
        j += 1;
        continue;
      }
      if (chunk[j] === "(") depth += 1;
      else if (chunk[j] === ")") {
        depth -= 1;
        if (depth === 0) return j + 1;
      }
    }
    return -1;
  }
  if (ch === "<" && countPrecedingBackslashes(chunk, i) % 2 === 0) {
    const m = AUTOLINK_URL_RE.exec(chunk.slice(i));
    if (m) return i + m[0].length;
  }
  return -1;
}

/**
 * Restores TipTap-escaped intraword underscores (`FOO\_BAR\_BAZ` -> `FOO_BAR_BAZ`)
 * while preserving inline `$...$` / single-line `$$...$$` math, link/autolink URL targets,
 * and literal `\\_` escapes.
 */
function unescapeIntrawordUnderscoresInChunk(chunk: string): string {
  if (!chunk.includes("\\_")) return chunk;
  if (!chunk.includes("$") && !chunk.includes("](") && !chunk.includes("<")) {
    return chunk.replace(INTRAWORD_ESCAPED_UNDERSCORE_RE, "_");
  }
  let out = "";
  let runStart = 0;
  let i = 0;
  while (i < chunk.length) {
    const spanEnd = findProtectedInlineSpanEnd(chunk, i);
    if (spanEnd > i) {
      if (i > runStart) {
        out += chunk.slice(runStart, i).replace(INTRAWORD_ESCAPED_UNDERSCORE_RE, "_");
      }
      out += chunk.slice(i, spanEnd);
      i = spanEnd;
      runStart = spanEnd;
      continue;
    }
    i += 1;
  }
  if (runStart < chunk.length) {
    out += chunk.slice(runStart).replace(INTRAWORD_ESCAPED_UNDERSCORE_RE, "_");
  }
  return out;
}

export function sanitizeSerializedMarkdown(rawMarkdown: string): string {
  const markdown = unescapeSerializedBlockRefs(rawMarkdown);
  const mayHaveTableBr = markdown.includes("<") && /<br\s*\/?>/i.test(markdown);
  const mayHaveEscapedUnderscore = markdown.includes("\\_");
  if (
    !markdown.includes("&amp;") &&
    !markdown.includes("&lt;") &&
    !markdown.includes("&gt;") &&
    !mayHaveTableBr &&
    !mayHaveEscapedUnderscore
  ) {
    return markdown;
  }

  const lines = markdown.split("\n");
  const { nonCodeLines, isCodeLine } = scanNonCodeLineMask(lines);
  const { ragged: raggedTableLines, wellFormed: wellFormedTableLines } =
    classifyGfmTableLines(nonCodeLines);

  const processed = lines.map((rawLine, lineIndex) => {
    if (isCodeLine[lineIndex] || raggedTableLines.has(lineIndex)) {
      return rawLine;
    }
    if (rawLine.trim().length === 0) {
      return rawLine;
    }
    if (wellFormedTableLines.has(lineIndex)) {
      const sanitizedTableLine = sanitizeWellFormedTableLine(rawLine);
      return sanitizedTableLine.includes("\\_")
        ? mapMarkdownOutsideCode(
            sanitizedTableLine,
            unescapeIntrawordUnderscoresInChunk,
            { startsAtLineBoundary: false, singleLineInlineCode: true },
          )
        : sanitizedTableLine;
    }
    if (!rawLine.includes("&amp;") && !rawLine.includes("\\_")) {
      return rawLine;
    }
    return mapMarkdownOutsideCode(
      rawLine,
      (chunk) => unescapeIntrawordUnderscoresInChunk(chunk.replace(/&amp;/g, "&")),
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
