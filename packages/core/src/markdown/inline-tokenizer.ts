import { isSafeExportHref, isSafeExternalDeepLink } from "../utils/url.ts";
import {
  INKADE_CITATION_REGEX,
  isCssHexColorLiteral,
  parseBlockRefId,
  parseWikilinkInner,
  type ParsedWikilink,
} from "./syntax-wikilink.ts";

export type InlineToken =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "code"; readonly value: string }
  | { readonly kind: "bold"; readonly inner: string }
  | { readonly kind: "italic"; readonly inner: string }
  | { readonly kind: "strike"; readonly inner: string }
  | { readonly kind: "highlight"; readonly inner: string }
  | { readonly kind: "link"; readonly label: string; readonly url: string; readonly safe: boolean }
  | { readonly kind: "wikilink"; readonly parsed: ParsedWikilink }
  | { readonly kind: "blockref"; readonly refId: string }
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "citation"; readonly index: number };

const WORD_OR_UNDERSCORE_RE = /[\p{L}\p{N}_]/u;
const WHITESPACE_RE = /\s/;

/**
 * Shared single-source-of-truth boundary and pattern definitions for inline `#tag` tokens.
 * Accepts start-of-string, whitespace, ASCII opening `(`, and CJK fullwidth
 * punctuation/opening delimiters while rejecting word characters, ASCII `[`
 * (Markdown link text `[#anchor](url)` and wikilink anchors `[[#section]]`),
 * URL fragments (`/#frag`), and CSS hex color literals (checked via `isCssHexColorLiteral`).
 */
export const INLINE_TAG_BOUNDARY_BEFORE_CHARS = "\\s(，。、；：！？（【「『《“‘";
export const INLINE_TAG_BOUNDARY_BEFORE_RE = new RegExp(`[${INLINE_TAG_BOUNDARY_BEFORE_CHARS}]`);
export const INLINE_TAG_BODY_PATTERN =
  "([a-zA-Z0-9_\\u4e00-\\u9fa5][a-zA-Z0-9_/\\-\\u4e00-\\u9fa5]*)";
export const INLINE_TAG_TRIGGER_BODY_PATTERN = "([a-zA-Z0-9_/\\-\\u4e00-\\u9fa5]*)";
const TAG_BODY_RE = new RegExp(`^${INLINE_TAG_BODY_PATTERN}`);
const TAG_BOUNDARY_BEFORE_RE = INLINE_TAG_BOUNDARY_BEFORE_RE;

/** Creates a fresh inline `#tag` regex so callers never share mutable `lastIndex`. */
export function createInlineTagRegex(flags = "g"): RegExp {
  return new RegExp(`(^|[${INLINE_TAG_BOUNDARY_BEFORE_CHARS}])#${INLINE_TAG_BODY_PATTERN}`, flags);
}

/** Creates a fresh inline `#tag` cursor-trigger regex for autocomplete popovers. */
export function createInlineTagTriggerRegex(): RegExp {
  return new RegExp(`(?:^|[${INLINE_TAG_BOUNDARY_BEFORE_CHARS}])#${INLINE_TAG_TRIGGER_BODY_PATTERN}$`);
}

function isWordBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  return !WORD_OR_UNDERSCORE_RE.test(ch);
}

/**
 * Validates rendered `[label](url)` targets against `@inkade/core`'s entity/percent-decoding
 * allowlist (`https:`, `http:`, `mailto:`, `tel:`, `/path`, `#anchor`, `inkade://`),
 * explicitly rejecting `javascript:`, `vbscript:`, `data:image/svg+xml`, `data:text/html`, and `//`.
 */
export function isSafeInlineMarkdownHref(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("//")) return false;
  if (trimmed.startsWith("wikilink:") || trimmed.startsWith("ade-thread:")) return false;
  return isSafeExportHref(trimmed) || isSafeExternalDeepLink(trimmed);
}

function findClosingInlineCode(
  src: string,
  openIdx: number,
  lineEnd: number,
): { endIdx: number; inner: string } | null {
  let tickEnd = openIdx + 1;
  while (tickEnd < src.length && src[tickEnd] === "`") {
    tickEnd += 1;
  }
  const tickLen = tickEnd - openIdx;
  let scan = tickEnd;
  while (scan < lineEnd) {
    if (src[scan] === "`") {
      let runEnd = scan + 1;
      while (runEnd < src.length && src[runEnd] === "`") {
        runEnd += 1;
      }
      if (runEnd - scan === tickLen) {
        return { endIdx: runEnd, inner: src.slice(tickEnd, scan) };
      }
      scan = runEnd;
      continue;
    }
    scan += 1;
  }
  return null;
}

type ForwardOccurrenceIndex = (fromIndex: number) => number;

/**
 * Amortized-O(1) "first occurrence of `needle` at or after `fromIndex`" lookup.
 *
 * The tokenizer only queries with monotonically non-decreasing indexes, so one forward cursor keeps
 * the whole pass linear instead of re-walking the rest of the document for every candidate opener
 * (the previous `while (scan < src.length)` rescans made `"**a ".repeat(16_000)` take ~10s).
 */
function createForwardOccurrenceIndex(src: string, needle: string): ForwardOccurrenceIndex {
  let scannedFrom = 0;
  let found = src.indexOf(needle);
  return (fromIndex: number): number => {
    if (fromIndex < scannedFrom) return src.indexOf(needle, fromIndex);
    while (found !== -1 && found < fromIndex) {
      scannedFrom = found + 1;
      found = src.indexOf(needle, scannedFrom);
    }
    return found;
  };
}

interface DelimitedCloserIndex {
  readonly positions: readonly number[];
  cursor: number;
}

/**
 * Per-tokenize-pass scan state. Every expensive "next useful position" question is answered from a
 * precomputed forward index (built once per pass) instead of a fresh full-to-EOL rescan, which keeps
 * `tokenizeInlineMarkdown` O(N) for adversarial single-line input.
 */
interface InlineScanContext {
  readonly src: string;
  readonly nextDoubleCloseBracket: ForwardOccurrenceIndex;
  readonly nextDoubleCloseParen: ForwardOccurrenceIndex;
  readonly delimitedClosers: Map<string, DelimitedCloserIndex>;
  readonly bracketMatches: Map<number, number>;
  readonly parenMatches: Map<number, number>;
  bracketMatchesBuilt: boolean;
  parenMatchesBuilt: boolean;
  /** Index of the first `\n` at or after the current cursor, or `src.length` when the rest is one line. */
  lineEnd: number;
}

function createInlineScanContext(src: string): InlineScanContext {
  const firstLineBreak = src.indexOf("\n");
  return {
    src,
    nextDoubleCloseBracket: createForwardOccurrenceIndex(src, "]]"),
    nextDoubleCloseParen: createForwardOccurrenceIndex(src, "))"),
    delimitedClosers: new Map(),
    bracketMatches: new Map(),
    parenMatches: new Map(),
    bracketMatchesBuilt: false,
    parenMatchesBuilt: false,
    lineEnd: firstLineBreak === -1 ? src.length : firstLineBreak,
  };
}

/**
 * Escape-aware, newline-bounded `[` → `]` pairing: `matches.get(openIndex)` is the first `]` that
 * closes `openIndex` (exactly what the per-opener depth scan used to compute, but in one pass).
 */
function buildBracketMatches(src: string, matches: Map<number, number>): void {
  const openBrackets: number[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src.charAt(i);
    if (ch === "\\" && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (ch === "\n") {
      openBrackets.length = 0;
    } else if (ch === "[") {
      openBrackets.push(i);
    } else if (ch === "]") {
      const openBracket = openBrackets.pop();
      if (openBracket !== undefined) matches.set(openBracket, i);
    }
    i += 1;
  }
}

/** Multi-line markdown-link URL scans abort on spaces and newlines, so those reset the paren stack. */
function buildParenMatches(src: string, matches: Map<number, number>): void {
  const openParens: number[] = [];
  for (let i = 0; i < src.length; i += 1) {
    const ch = src.charAt(i);
    if (ch === " " || ch === "\n") {
      openParens.length = 0;
    } else if (ch === "(") {
      openParens.push(i);
    } else if (ch === ")") {
      const openParen = openParens.pop();
      if (openParen !== undefined) matches.set(openParen, i);
    }
  }
}

function buildDelimitedCloserPositions(
  src: string,
  delim: string,
  requireWordBoundaries: boolean,
): number[] {
  const len = delim.length;
  const positions: number[] = [];
  for (let scan = src.indexOf(delim, 1); scan !== -1; scan = src.indexOf(delim, scan + 1)) {
    const charBeforeClose = src.charAt(scan - 1);
    if (!charBeforeClose || WHITESPACE_RE.test(charBeforeClose)) continue;
    const charAfterClose = src.charAt(scan + len);
    if (len === 1 && (charAfterClose === delim || charBeforeClose === delim)) continue;
    if (requireWordBoundaries && !isWordBoundaryChar(charAfterClose)) continue;
    positions.push(scan);
  }
  return positions;
}

function getDelimitedCloserIndex(
  ctx: InlineScanContext,
  delim: string,
  requireWordBoundaries: boolean,
): DelimitedCloserIndex {
  const cacheKey = requireWordBoundaries ? `${delim}\u0000w` : delim;
  const cached = ctx.delimitedClosers.get(cacheKey);
  if (cached) return cached;
  const created: DelimitedCloserIndex = {
    positions: buildDelimitedCloserPositions(ctx.src, delim, requireWordBoundaries),
    cursor: 0,
  };
  ctx.delimitedClosers.set(cacheKey, created);
  return created;
}

function findDelimitedPair(
  ctx: InlineScanContext,
  startIdx: number,
  delim: string,
  requireWordBoundaries = false,
): { endIdx: number; inner: string } | null {
  const len = delim.length;
  const openCharAfter = ctx.src[startIdx + len];
  if (!openCharAfter || WHITESPACE_RE.test(openCharAfter)) return null;
  if (len === 1 && openCharAfter === delim) return null;
  if (requireWordBoundaries && !isWordBoundaryChar(ctx.src[startIdx - 1])) return null;

  const closers = getDelimitedCloserIndex(ctx, delim, requireWordBoundaries);
  const minCloser = startIdx + len + 1;
  let closer = closers.positions[closers.cursor];
  while (closer !== undefined && closer < minCloser) {
    closers.cursor += 1;
    closer = closers.positions[closers.cursor];
  }
  if (closer === undefined || closer >= ctx.lineEnd) return null;
  return { endIdx: closer + len, inner: ctx.src.slice(startIdx + len, closer) };
}

function parseMarkdownLinkAt(
  ctx: InlineScanContext,
  openBracketIdx: number,
): { endIdx: number; label: string; url: string } | null {
  const src = ctx.src;
  if (src[openBracketIdx + 1] === "[") return null;
  if (!ctx.bracketMatchesBuilt) {
    buildBracketMatches(src, ctx.bracketMatches);
    ctx.bracketMatchesBuilt = true;
  }
  const closeBracket = ctx.bracketMatches.get(openBracketIdx) ?? -1;
  if (closeBracket < 0 || src[closeBracket + 1] !== "(") return null;

  if (!ctx.parenMatchesBuilt) {
    buildParenMatches(src, ctx.parenMatches);
    ctx.parenMatchesBuilt = true;
  }
  const closeParen = ctx.parenMatches.get(closeBracket + 1) ?? -1;
  if (closeParen < 0) return null;
  const url = src.slice(closeBracket + 2, closeParen).trim();
  if (!url) return null;
  return { endIdx: closeParen + 1, label: src.slice(openBracketIdx + 1, closeBracket), url };
}

function matchCitationAtIndex(src: string, index: number): { readonly num: number; readonly length: number } | null {
  const stickyRegex = new RegExp(INKADE_CITATION_REGEX.source, "y");
  stickyRegex.lastIndex = index;
  const match = stickyRegex.exec(src);
  if (!match?.[1] || src[index + match[0].length] === ":") return null;
  const num = Number.parseInt(match[1], 10);
  if (num <= 0) return null;
  return { num, length: match[0].length };
}

function flushInlinePlain(tokens: InlineToken[], plainBuf: string): string {
  if (plainBuf.length > 0) {
    tokens.push({ kind: "text", value: plainBuf });
  }
  return "";
}

function tryMatchOpenBracketToken(
  ctx: InlineScanContext,
  i: number,
  lineEnd: number,
  allowCitations: boolean,
): { readonly token: InlineToken; readonly nextIndex: number } | null {
  const src = ctx.src;
  if (src[i + 1] === "[") {
    const closeWiki = ctx.nextDoubleCloseBracket(i + 2);
    if (closeWiki > i + 2 && closeWiki < lineEnd) {
      const rawInner = src.slice(i + 2, closeWiki);
      if (!rawInner.includes("[")) {
        const parsed = parseWikilinkInner(rawInner);
        if (parsed) {
          return { token: { kind: "wikilink", parsed }, nextIndex: closeWiki + 2 };
        }
      }
    }
  }

  const mdLink = parseMarkdownLinkAt(ctx, i);
  if (mdLink) {
    return {
      token: {
        kind: "link",
        label: mdLink.label,
        url: mdLink.url,
        safe: isSafeInlineMarkdownHref(mdLink.url),
      },
      nextIndex: mdLink.endIdx,
    };
  }

  if (allowCitations) {
    const cite = matchCitationAtIndex(src, i);
    if (cite) {
      return { token: { kind: "citation", index: cite.num }, nextIndex: i + cite.length };
    }
  }
  return null;
}

function tryMatchEmphasisOrDelimToken(
  ctx: InlineScanContext,
  i: number,
  ch: string,
): { readonly token: InlineToken; readonly nextIndex: number } | null {
  const src = ctx.src;
  if (ch === "=" && src[i + 1] === "=" && src[i + 2] !== "=") {
    const hl = findDelimitedPair(ctx, i, "==", false);
    return hl ? { token: { kind: "highlight", inner: hl.inner }, nextIndex: hl.endIdx } : null;
  }
  if (ch === "*") {
    const delim = src[i + 1] === "*" ? "**" : "*";
    const match = findDelimitedPair(ctx, i, delim, false);
    return match
      ? { token: { kind: delim === "**" ? "bold" : "italic", inner: match.inner }, nextIndex: match.endIdx }
      : null;
  }
  if (ch === "_") {
    const delim = src[i + 1] === "_" ? "__" : "_";
    const match = findDelimitedPair(ctx, i, delim, true);
    return match
      ? { token: { kind: delim === "__" ? "bold" : "italic", inner: match.inner }, nextIndex: match.endIdx }
      : null;
  }
  if (ch === "~" && src[i + 1] === "~") {
    const strike = findDelimitedPair(ctx, i, "~~", false);
    return strike ? { token: { kind: "strike", inner: strike.inner }, nextIndex: strike.endIdx } : null;
  }
  return null;
}

function tryMatchStructuredToken(
  ctx: InlineScanContext,
  i: number,
  lineEnd: number,
  allowCitations: boolean,
): { readonly token: InlineToken; readonly nextIndex: number } | null {
  const src = ctx.src;
  const ch = src.charAt(i);
  if (ch === "`") {
    const code = findClosingInlineCode(src, i, lineEnd);
    return code ? { token: { kind: "code", value: code.inner }, nextIndex: code.endIdx } : null;
  }
  if (ch === "[") {
    return tryMatchOpenBracketToken(ctx, i, lineEnd, allowCitations);
  }
  if (ch === "(" && src[i + 1] === "(") {
    const closeRef = ctx.nextDoubleCloseParen(i + 2);
    if (closeRef > i + 2 && closeRef < lineEnd) {
      const refId = parseBlockRefId(src.slice(i + 2, closeRef));
      if (refId !== null) {
        return { token: { kind: "blockref", refId }, nextIndex: closeRef + 2 };
      }
    }
    return null;
  }
  if (ch === "#") {
    const prevChar = i > 0 ? src[i - 1] : undefined;
    if (prevChar === undefined || TAG_BOUNDARY_BEFORE_RE.test(prevChar)) {
      const tagMatch = TAG_BODY_RE.exec(src.slice(i + 1));
      if (tagMatch?.[1] && !isCssHexColorLiteral(tagMatch[1])) {
        return { token: { kind: "tag", tag: tagMatch[1] }, nextIndex: i + 1 + tagMatch[1].length };
      }
    }
    return null;
  }
  return tryMatchEmphasisOrDelimToken(ctx, i, ch);
}

/**
 * Single-pass O(N) lexical inline tokenizer with zero catastrophic backtracking regexes.
 * Never treats word-internal underscores (`snake_case_identifier`) as emphasis delimiters.
 */
export function tokenizeInlineMarkdown(
  src: string,
  options: { readonly allowCitations?: boolean | undefined } = {},
): InlineToken[] {
  const tokens: InlineToken[] = [];
  const allowCitations = Boolean(options.allowCitations);
  const ctx = createInlineScanContext(src);
  let i = 0;
  let plainBuf = "";

  while (i < src.length) {
    while (ctx.lineEnd < i) {
      const nextLineBreak = src.indexOf("\n", ctx.lineEnd + 1);
      ctx.lineEnd = nextLineBreak === -1 ? src.length : nextLineBreak;
    }
    const ch = src.charAt(i);
    if (ch === "\\" && i + 1 < src.length && /[\\`*_[\]()~=#$]/.test(src.charAt(i + 1))) {
      plainBuf += src.charAt(i + 1);
      i += 2;
      continue;
    }
    const matched = tryMatchStructuredToken(ctx, i, ctx.lineEnd, allowCitations);
    if (matched) {
      plainBuf = flushInlinePlain(tokens, plainBuf);
      tokens.push(matched.token);
      i = matched.nextIndex;
      continue;
    }
    plainBuf += ch;
    i += 1;
  }

  flushInlinePlain(tokens, plainBuf);
  return tokens;
}

const EXCERPT_TITLE_SEPARATOR_RE = /[:：\-–—|·•.,，。;；!！?？/]/;

function isHighlightMarkerAt(src: string, index: number): boolean {
  return src[index] === "=" && src[index + 1] === "=" && src[index + 2] !== "=";
}

function consumeExcerptHeadingPrefix(src: string): {
  readonly startIndex: number;
  readonly hadHeadingPrefix: boolean;
} {
  if (src[0] !== "#") return { startIndex: 0, hadHeadingPrefix: false };
  let hashEnd = 0;
  while (hashEnd < src.length && hashEnd < 6 && src[hashEnd] === "#") {
    hashEnd += 1;
  }
  if (hashEnd >= src.length || (src[hashEnd] !== " " && src[hashEnd] !== "\t")) {
    return { startIndex: 0, hadHeadingPrefix: false };
  }
  let p = hashEnd;
  while (p < src.length && (src[p] === " " || src[p] === "\t")) {
    p += 1;
  }
  return { startIndex: p, hadHeadingPrefix: true };
}

function consumeTrailingHeadingHashes(src: string, startIndex: number): number {
  let p = startIndex;
  while (p < src.length && (src[p] === " " || src[p] === "\t")) {
    p += 1;
  }
  if (src[p] !== "#") return startIndex;
  while (p < src.length && src[p] === "#") {
    p += 1;
  }
  return p;
}

function matchExcerptTitlePrefix(
  src: string,
  startIndex: number,
  normalizedTitle: string,
): { readonly nextIndex: number; readonly inHighlight: boolean } | null {
  let p = startIndex;
  let inHighlight = false;

  for (let t = 0; t < normalizedTitle.length; t += 1) {
    const expected = normalizedTitle.charAt(t);
    if (expected === " ") {
      let sawSpace = false;
      while (p < src.length) {
        if (isHighlightMarkerAt(src, p)) {
          inHighlight = !inHighlight;
          p += 2;
          continue;
        }
        if (/\s/.test(src.charAt(p))) {
          sawSpace = true;
          p += 1;
          continue;
        }
        break;
      }
      if (!sawSpace) return null;
      continue;
    }

    while (p < src.length && isHighlightMarkerAt(src, p)) {
      inHighlight = !inHighlight;
      p += 2;
    }
    if (p >= src.length || src.charAt(p).toLowerCase() !== expected) {
      return null;
    }
    p += 1;
  }

  if (inHighlight && isHighlightMarkerAt(src, p)) {
    inHighlight = false;
    p += 2;
  }
  return { nextIndex: p, inHighlight };
}

function consumeExcerptTitleSeparators(
  src: string,
  startIndex: number,
  initialInHighlight: boolean,
): { readonly nextIndex: number; readonly inHighlight: boolean } {
  let p = startIndex;
  let inHighlight = initialInHighlight;
  let scan = p;
  while (scan < src.length && (src[scan] === " " || src[scan] === "\t")) {
    scan += 1;
  }
  if (src[scan] === "\r" || src[scan] === "\n") {
    p = scan;
    while (p < src.length && (src[p] === "\r" || src[p] === "\n" || src[p] === " " || src[p] === "\t")) {
      p += 1;
    }
    return { nextIndex: p, inHighlight };
  }

  while (
    p < src.length &&
    (src[p] === " " || src[p] === "\t" || EXCERPT_TITLE_SEPARATOR_RE.test(src.charAt(p)))
  ) {
    if (inHighlight && isHighlightMarkerAt(src, p)) {
      inHighlight = false;
      p += 2;
      continue;
    }
    p += 1;
  }
  if (inHighlight && isHighlightMarkerAt(src, p)) {
    inHighlight = false;
    p += 2;
  }
  while (p < src.length && /\s/.test(src.charAt(p))) {
    p += 1;
  }
  return { nextIndex: p, inHighlight };
}

/**
 * Strips a leading duplicate document title from a list/search excerpt preview,
 * tolerating Markdown `#` heading markers, `==match==` highlight wrappers, and
 * trailing separator punctuation/whitespace without breaking word boundaries or
 * dropping highlights in the remaining preview text.
 */
export function stripLeadingDuplicateExcerptTitle(excerpt: string, title: string): string {
  const safeExcerpt = typeof excerpt === "string" ? excerpt.trim() : "";
  const safeTitle = typeof title === "string" ? title.trim() : "";
  if (!safeExcerpt || !safeTitle) return safeExcerpt;

  const normalizedTitle = safeTitle.replace(/\s+/g, " ").toLowerCase();
  if (!normalizedTitle) return safeExcerpt;

  const { startIndex, hadHeadingPrefix } = consumeExcerptHeadingPrefix(safeExcerpt);
  const matched = matchExcerptTitlePrefix(safeExcerpt, startIndex, normalizedTitle);
  if (!matched) return safeExcerpt;

  const afterHashes = hadHeadingPrefix
    ? consumeTrailingHeadingHashes(safeExcerpt, matched.nextIndex)
    : matched.nextIndex;
  if (afterHashes >= safeExcerpt.length) {
    return "";
  }

  const boundaryChar = safeExcerpt.charAt(afterHashes);
  if (!/\s/.test(boundaryChar) && !EXCERPT_TITLE_SEPARATOR_RE.test(boundaryChar)) {
    return safeExcerpt;
  }

  const afterSep = consumeExcerptTitleSeparators(safeExcerpt, afterHashes, matched.inHighlight);
  const remainder = safeExcerpt.slice(afterSep.nextIndex).trim();
  if (!remainder) return "";
  if (afterSep.inHighlight) {
    return isHighlightMarkerAt(remainder, 0)
      ? remainder.slice(2).trimStart()
      : `==${remainder}`;
  }
  return remainder;
}
