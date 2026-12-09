import { isSafeExportHref, isSafeExternalDeepLink } from "../url.ts";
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
const TAG_BODY_RE = /^([a-zA-Z0-9_\u4e00-\u9fa5][a-zA-Z0-9_/\-\u4e00-\u9fa5]*)/;
const TAG_BOUNDARY_BEFORE_RE = /[\s(（【「]/;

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

function findClosingInlineCode(src: string, openIdx: number): { endIdx: number; inner: string } | null {
  let tickEnd = openIdx + 1;
  while (tickEnd < src.length && src[tickEnd] === "`") {
    tickEnd += 1;
  }
  const tickLen = tickEnd - openIdx;
  let scan = tickEnd;
  while (scan < src.length) {
    if (src[scan] === "\n") return null;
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

function findDelimitedPair(
  src: string,
  startIdx: number,
  delim: string,
  requireWordBoundaries = false,
): { endIdx: number; inner: string } | null {
  const len = delim.length;
  const openCharAfter = src[startIdx + len];
  if (!openCharAfter || /\s/.test(openCharAfter)) return null;
  if (delim.length === 1 && openCharAfter === delim) return null;
  if (requireWordBoundaries && !isWordBoundaryChar(src[startIdx - 1])) {
    return null;
  }

  let scan = startIdx + len;
  while (scan < src.length) {
    if (src[scan] === "\n") return null;
    if (src.startsWith(delim, scan)) {
      const charBeforeClose = src[scan - 1];
      const charAfterClose = src[scan + len];
      if (charBeforeClose && !/\s/.test(charBeforeClose) && scan > startIdx + len) {
        if (len === 1 && (charAfterClose === delim || src[scan - 1] === delim)) {
          scan += 1;
          continue;
        }
        if (!requireWordBoundaries || isWordBoundaryChar(charAfterClose)) {
          return {
            endIdx: scan + len,
            inner: src.slice(startIdx + len, scan),
          };
        }
      }
    }
    scan += 1;
  }
  return null;
}

function parseMarkdownLinkAt(
  src: string,
  openBracketIdx: number,
): { endIdx: number; label: string; url: string } | null {
  if (src[openBracketIdx + 1] === "[") return null;
  let scan = openBracketIdx + 1;
  let bracketDepth = 1;
  let closeBracket = -1;
  while (scan < src.length) {
    const ch = src[scan];
    if (ch === "\n") return null;
    if (ch === "\\" && scan + 1 < src.length) {
      scan += 2;
      continue;
    }
    if (ch === "[") bracketDepth += 1;
    else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) {
        closeBracket = scan;
        break;
      }
    }
    scan += 1;
  }
  if (closeBracket < 0 || src[closeBracket + 1] !== "(") return null;

  let urlScan = closeBracket + 2;
  let parenDepth = 1;
  while (urlScan < src.length) {
    const ch = src[urlScan];
    if (ch === "\n" || /\s/.test(ch ?? "")) {
      if (ch === " " && parenDepth > 0) return null;
      if (ch === "\n") return null;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        const label = src.slice(openBracketIdx + 1, closeBracket);
        const url = src.slice(closeBracket + 2, urlScan).trim();
        if (!url) return null;
        return { endIdx: urlScan + 1, label, url };
      }
    }
    urlScan += 1;
  }
  return null;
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
  let i = 0;
  let plainBuf = "";

  const flushPlain = () => {
    if (plainBuf.length > 0) {
      tokens.push({ kind: "text", value: plainBuf });
      plainBuf = "";
    }
  };

  while (i < src.length) {
    const ch = src.charAt(i);

    if (ch === "\\" && i + 1 < src.length && /[\\`*_[\]()~=#$]/.test(src.charAt(i + 1))) {
      plainBuf += src.charAt(i + 1);
      i += 2;
      continue;
    }

    if (ch === "`") {
      const code = findClosingInlineCode(src, i);
      if (code) {
        flushPlain();
        tokens.push({ kind: "code", value: code.inner });
        i = code.endIdx;
        continue;
      }
    }

    if (ch === "[") {
      if (src[i + 1] === "[") {
        const closeWiki = src.indexOf("]]", i + 2);
        const lineBreak = src.indexOf("\n", i + 2);
        if (closeWiki > i + 2 && (lineBreak === -1 || closeWiki < lineBreak)) {
          const rawInner = src.slice(i + 2, closeWiki);
          if (!rawInner.includes("[")) {
            const parsed = parseWikilinkInner(rawInner);
            if (parsed) {
              flushPlain();
              tokens.push({ kind: "wikilink", parsed });
              i = closeWiki + 2;
              continue;
            }
          }
        }
      }

      const mdLink = parseMarkdownLinkAt(src, i);
      if (mdLink) {
        flushPlain();
        tokens.push({
          kind: "link",
          label: mdLink.label,
          url: mdLink.url,
          safe: isSafeInlineMarkdownHref(mdLink.url),
        });
        i = mdLink.endIdx;
        continue;
      }

      if (allowCitations) {
        const cite = matchCitationAtIndex(src, i);
        if (cite) {
          flushPlain();
          tokens.push({ kind: "citation", index: cite.num });
          i += cite.length;
          continue;
        }
      }
    }

    if (ch === "(" && src[i + 1] === "(") {
      const closeRef = src.indexOf("))", i + 2);
      const lineBreak = src.indexOf("\n", i + 2);
      if (closeRef > i + 2 && (lineBreak === -1 || closeRef < lineBreak)) {
        const refId = parseBlockRefId(src.slice(i + 2, closeRef));
        if (refId !== null) {
          flushPlain();
          tokens.push({ kind: "blockref", refId });
          i = closeRef + 2;
          continue;
        }
      }
    }

    if (ch === "=" && src[i + 1] === "=" && src[i + 2] !== "=") {
      const hl = findDelimitedPair(src, i, "==", false);
      if (hl) {
        flushPlain();
        tokens.push({ kind: "highlight", inner: hl.inner });
        i = hl.endIdx;
        continue;
      }
    }

    if (ch === "*") {
      const delim = src[i + 1] === "*" ? "**" : "*";
      const match = findDelimitedPair(src, i, delim, false);
      if (match) {
        flushPlain();
        tokens.push({ kind: delim === "**" ? "bold" : "italic", inner: match.inner });
        i = match.endIdx;
        continue;
      }
    }

    if (ch === "_") {
      const delim = src[i + 1] === "_" ? "__" : "_";
      const match = findDelimitedPair(src, i, delim, true);
      if (match) {
        flushPlain();
        tokens.push({ kind: delim === "__" ? "bold" : "italic", inner: match.inner });
        i = match.endIdx;
        continue;
      }
    }

    if (ch === "~" && src[i + 1] === "~") {
      const strike = findDelimitedPair(src, i, "~~", false);
      if (strike) {
        flushPlain();
        tokens.push({ kind: "strike", inner: strike.inner });
        i = strike.endIdx;
        continue;
      }
    }

    if (ch === "#") {
      const prevChar = i > 0 ? src[i - 1] : undefined;
      if (prevChar === undefined || TAG_BOUNDARY_BEFORE_RE.test(prevChar)) {
        const tagMatch = TAG_BODY_RE.exec(src.slice(i + 1));
        if (tagMatch?.[1] && !isCssHexColorLiteral(tagMatch[1])) {
          flushPlain();
          tokens.push({ kind: "tag", tag: tagMatch[1] });
          i += 1 + tagMatch[1].length;
          continue;
        }
      }
    }

    plainBuf += ch;
    i += 1;
  }

  flushPlain();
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
