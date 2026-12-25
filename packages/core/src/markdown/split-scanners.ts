export const MAX_LINK_LABEL_CHARS = 999;

export const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
export const THEMATIC_BREAK_RE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
export const ANY_HTML_BLOCK_OPEN_RE =
  /<!--|<!\[CDATA\[|<\?|<!([A-Za-z])|<(?:pre|script|style|textarea)(?:[\s>]|$)/i;

const ATX_HEADING_LINE_RE = /^#{1,6}(?:[ \t]|$)/;
const SETEXT_UNDERLINE_RE = /^(?:=+|-+)[ \t]*$/;
const GFM_TABLE_DELIMITER_RE = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const LIST_MARKER_RE = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/;
const RAW_HTML_OPEN_RE = /^<(pre|script|style|textarea)(?:[\s>]|$)/i;
const RAW_HTML_CLOSE_RE: Readonly<Record<string, RegExp>> = {
  pre: /<\/pre>/i,
  script: /<\/script>/i,
  style: /<\/style>/i,
  textarea: /<\/textarea>/i,
};
const RAW_HTML_CLOSE_GLOBAL_RE: Readonly<Record<string, RegExp>> = {
  pre: /<\/pre>/gi,
  script: /<\/script>/gi,
  style: /<\/style>/gi,
  textarea: /<\/textarea>/gi,
};
const HTML_DECL_OPEN_RE = /^<![A-Za-z]/;
const INLINE_RAW_HTML_PREFIXES = ["pre", "script", "style", "textarea"] as const;

export interface FenceState {
  readonly char: string | null;
  readonly len: number;
  readonly bqDepth: number;
}

type HtmlBlockKind = "raw_tag" | "comment" | "pi" | "decl" | "cdata";

export interface HtmlBlockState {
  readonly kind: HtmlBlockKind;
  readonly tag: string | null;
  readonly bqDepth: number;
}

export interface BlockLineStep {
  readonly fence: FenceState;
  readonly htmlBlock: HtmlBlockState | null;
  readonly inlineHtml: HtmlBlockState | null;
  readonly wasProtected: boolean;
  readonly closedSameLineHtmlBlock: boolean;
  readonly isBlank: boolean;
  readonly isAtxHeading: boolean;
  readonly bqDepth: number;
  readonly strippedContent: string;
  readonly contentOffset: number;
  readonly virtualLeadingSpaces: number;
}

export interface ConsumedBlockquote {
  readonly depth: number;
  readonly pos: number;
  readonly virtualLeadingSpaces: number;
}

export interface StrippedLine {
  readonly content: string;
  readonly offset: number;
  readonly listCount: number;
  readonly indentedCode: boolean;
}

export interface NextLinePeek {
  readonly bqDepth: number;
  readonly strippedContent: string;
  readonly isBlank: boolean;
  readonly isAtxHeading: boolean;
  readonly isFenceOrHtml: boolean;
  readonly hasPipe: boolean;
}

export type LinkRefScanResult =
  | { readonly kind: "definition"; readonly rawLabel: string; readonly id: string; readonly endOffset: number }
  | { readonly kind: "footnote" }
  | null;

export const EMPTY_FENCE_STATE: FenceState = { char: null, len: 0, bqDepth: 0 };

/** Normalizes a CommonMark link reference label identically to `micromark`. */
export function normalizeLinkRefIdentifier(rawLabel: string): string {
  return rawLabel.trim().replace(/[\t\r\n ]+/g, " ").toLowerCase().toUpperCase();
}

export function readLine(source: string, lineStart: number): {
  readonly nlIdx: number;
  readonly nextPos: number;
  readonly line: string;
} {
  const nlIdx = source.indexOf("\n", lineStart);
  const lineEnd = nlIdx >= 0 ? nlIdx : source.length;
  const rawLine = source.slice(lineStart, lineEnd);
  return {
    nlIdx,
    nextPos: nlIdx >= 0 ? nlIdx + 1 : source.length,
    line: rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine,
  };
}

export function countLeadingSpaces(text: string): number {
  let spaces = 0;
  while (spaces < text.length && text.charCodeAt(spaces) === 0x20) spaces += 1;
  return spaces;
}

function isLineEndingCode(code: number): boolean {
  return code === 0x0a || code === 0x0d;
}

/**
 * Consumes up to `maxDepth` CommonMark blockquote markers starting at `startPos`, expanding
 * `>` followed by `\t` using 4-column tab stops (eating 1 optional column and preserving the rest).
 */
export function consumeBlockquoteMarkersAt(
  source: string,
  startPos: number,
  maxDepth: number,
): ConsumedBlockquote {
  let depth = 0;
  let pos = startPos;
  let col = 0;
  let pendingSpaces = 0;

  while (pos < source.length && depth < maxDepth) {
    let scanPos = pos;
    let scanCol = col;
    let spaces = pendingSpaces;
    while (spaces <= 3 && scanPos < source.length) {
      const ch = source.charCodeAt(scanPos);
      if (ch === 0x20) {
        spaces += 1;
        scanCol += 1;
        scanPos += 1;
      } else if (ch === 0x09) {
        const tabWidth = 4 - (scanCol % 4);
        spaces += tabWidth;
        scanCol += tabWidth;
        scanPos += 1;
      } else {
        break;
      }
    }
    if (spaces > 3 || scanPos >= source.length || source.charCodeAt(scanPos) !== 0x3e) {
      break;
    }
    depth += 1;
    pos = scanPos + 1;
    col = scanCol + 1;
    pendingSpaces = 0;
    if (pos < source.length) {
      const after = source.charCodeAt(pos);
      if (after === 0x20) {
        pos += 1;
        col += 1;
      } else if (after === 0x09) {
        const tabWidth = 4 - (col % 4);
        pos += 1;
        col += tabWidth;
        pendingSpaces = tabWidth - 1;
      }
    }
  }
  return { depth, pos, virtualLeadingSpaces: pendingSpaces };
}

export function stripBlockquotePrefix(line: string): {
  readonly depth: number;
  readonly content: string;
  readonly offset: number;
  readonly virtualLeadingSpaces: number;
} {
  const bq = consumeBlockquoteMarkersAt(line, 0, Number.POSITIVE_INFINITY);
  const rawContent = line.slice(bq.pos);
  const content =
    bq.virtualLeadingSpaces > 0 ? `${" ".repeat(bq.virtualLeadingSpaces)}${rawContent}` : rawContent;
  return {
    depth: bq.depth,
    content,
    offset: bq.pos,
    virtualLeadingSpaces: bq.virtualLeadingSpaces,
  };
}

export function stripLeadingListMarkers(
  line: string,
  baseOffset: number,
  initialVirtualSpaces = 0,
): StrippedLine {
  let pos = 0;
  let pendingVirtual = initialVirtualSpaces;
  let listCount = 0;
  for (;;) {
    let col = 0;
    let scanPos = pos;
    while (scanPos < line.length) {
      const code = line.charCodeAt(scanPos);
      if (code === 0x20) {
        col += 1;
        scanPos += 1;
      } else if (code === 0x09) {
        col += 4 - (col % 4);
        scanPos += 1;
      } else {
        break;
      }
    }
    const rawConsumed = scanPos - pos;
    const rawBeforeMarker = Math.max(0, rawConsumed - pendingVirtual);
    if (col >= 4) {
      return {
        content: line.slice(pos),
        offset: baseOffset + Math.max(0, pos - initialVirtualSpaces),
        listCount,
        indentedCode: true,
      };
    }
    const candidate = line.slice(scanPos);
    const marker = LIST_MARKER_RE.exec(candidate);
    if (!marker) {
      return {
        content: candidate,
        offset: baseOffset + Math.max(0, pos - initialVirtualSpaces) + rawBeforeMarker,
        listCount,
        indentedCode: false,
      };
    }
    listCount += 1;
    pos = scanPos + marker[0].length;
    pendingVirtual = Math.max(0, pendingVirtual - rawConsumed);
  }
}

export function isSetextUnderlineContent(content: string): boolean {
  const lead = countLeadingSpaces(content);
  if (lead > 3) return false;
  return SETEXT_UNDERLINE_RE.test(content.slice(lead));
}

export function isGfmTableDelimiterLine(content: string): boolean {
  if (!content.includes("|")) return false;
  const lead = countLeadingSpaces(content);
  if (lead > 3) return false;
  return GFM_TABLE_DELIMITER_RE.test(content.slice(lead));
}

export function canLineCloseParagraphForNextDef(content: string, isAtxHeading: boolean): boolean {
  if (isAtxHeading) return true;
  const trimmed = content.trim();
  return THEMATIC_BREAK_RE.test(trimmed) || isSetextUnderlineContent(content);
}

/**
 * Peeks at the line starting at `lineStart` without consuming it, extracting only the
 * structural flags needed to protect Setext headings and GFM tables across chunk splits.
 */
export function peekNextLineForBreak(source: string, lineStart: number): NextLinePeek | null {
  if (lineStart >= source.length) return null;
  const { line } = readLine(source, lineStart);
  const { depth, content } = stripBlockquotePrefix(line);
  const isBlank = content.trim().length === 0;
  const leadSpaces = countLeadingSpaces(content);
  const trimmedLead = leadSpaces <= 3 ? content.slice(leadSpaces) : "";
  const isAtxHeading = leadSpaces <= 3 && ATX_HEADING_LINE_RE.test(trimmedLead);
  const isFenceOrHtml =
    leadSpaces <= 3 &&
    (FENCE_OPEN_RE.test(content) || (trimmedLead.startsWith("<") && matchBlockHtmlOpener(trimmedLead, depth) !== null));
  return {
    bqDepth: depth,
    strippedContent: content,
    isBlank,
    isAtxHeading,
    isFenceOrHtml,
    hasPipe: content.includes("|"),
  };
}

function advanceFenceState(line: string, state: FenceState): FenceState {
  const { depth, content } = stripBlockquotePrefix(line);
  if (state.char !== null) {
    if (state.bqDepth > 0 && depth < state.bqDepth) return advanceFenceState(line, EMPTY_FENCE_STATE);
    if (depth !== state.bqDepth) return state;
    const trimmedEnd = content.replace(/[ \t]+$/, "");
    let leadSpaces = 0;
    while (leadSpaces < 3 && trimmedEnd.charCodeAt(leadSpaces) === 0x20) leadSpaces += 1;
    const rest = trimmedEnd.slice(leadSpaces);
    const isClose =
      rest.length >= state.len && rest[0] === state.char && [...rest].every((ch) => ch === state.char);
    return isClose ? EMPTY_FENCE_STATE : state;
  }
  const fenceMatch = FENCE_OPEN_RE.exec(content);
  const marker = fenceMatch?.[1];
  if (marker !== undefined) {
    const info = fenceMatch?.[2] ?? "";
    const ch = marker[0];
    if (ch !== undefined && (ch !== "`" || !info.includes("`"))) {
      return { char: ch, len: marker.length, bqDepth: depth };
    }
  }
  return state;
}

function doesLineCloseHtmlBlock(content: string, state: HtmlBlockState): boolean {
  switch (state.kind) {
    case "comment":
      return content.includes("-->");
    case "pi":
      return content.includes("?>");
    case "cdata":
      return content.includes("]]>");
    case "decl":
      return content.includes(">");
    case "raw_tag": {
      const closeRe = state.tag !== null ? RAW_HTML_CLOSE_RE[state.tag] : undefined;
      return closeRe === undefined || closeRe.test(content);
    }
  }
}

function matchBlockHtmlOpener(trimmed: string, bqDepth: number): HtmlBlockState | null {
  if (trimmed.startsWith("<!--")) return { kind: "comment", tag: null, bqDepth };
  if (trimmed.startsWith("<![CDATA[")) return { kind: "cdata", tag: null, bqDepth };
  if (trimmed.startsWith("<?")) return { kind: "pi", tag: null, bqDepth };
  if (HTML_DECL_OPEN_RE.test(trimmed)) return { kind: "decl", tag: null, bqDepth };
  const rawMatch = RAW_HTML_OPEN_RE.exec(trimmed);
  return rawMatch?.[1] !== undefined
    ? { kind: "raw_tag", tag: rawMatch[1].toLowerCase(), bqDepth }
    : null;
}

function advanceHtmlBlockState(
  line: string,
  state: HtmlBlockState | null,
): { readonly state: HtmlBlockState | null; readonly closedSameLine: boolean } {
  const { depth, content, offset, virtualLeadingSpaces } = stripBlockquotePrefix(line);
  if (state !== null) {
    if (state.bqDepth > 0 && depth < state.bqDepth) return advanceHtmlBlockState(line, null);
    return { state: doesLineCloseHtmlBlock(content, state) ? null : state, closedSameLine: false };
  }
  const stripped = stripLeadingListMarkers(content, offset, virtualLeadingSpaces);
  if (stripped.indentedCode || !stripped.content.startsWith("<")) {
    return { state: null, closedSameLine: false };
  }
  const opener = matchBlockHtmlOpener(stripped.content, depth);
  if (opener === null) return { state: null, closedSameLine: false };
  const closed = doesLineCloseHtmlBlock(stripped.content, opener);
  return { state: closed ? null : opener, closedSameLine: closed };
}

const INLINE_HTML_CLOSE_TOKENS: Readonly<Record<Exclude<HtmlBlockKind, "raw_tag">, string>> = {
  comment: "-->",
  pi: "?>",
  cdata: "]]>",
  decl: ">",
};

function findInlineHtmlCloseEnd(content: string, pos: number, state: HtmlBlockState): number {
  if (state.kind === "raw_tag") {
    const closeRe = state.tag !== null ? RAW_HTML_CLOSE_GLOBAL_RE[state.tag] : undefined;
    if (!closeRe) return pos;
    closeRe.lastIndex = pos;
    const match = closeRe.exec(content);
    return match ? match.index + match[0].length : -1;
  }
  const token = INLINE_HTML_CLOSE_TOKENS[state.kind];
  const idx = content.indexOf(token, pos);
  return idx >= 0 ? idx + token.length : -1;
}

function skipInlineCodeSpanOnLine(content: string, tickStart: number): number {
  let tickEnd = tickStart;
  while (tickEnd < content.length && content.charCodeAt(tickEnd) === 0x60) tickEnd += 1;
  const tickLen = tickEnd - tickStart;
  let cursor = tickEnd;
  while (cursor < content.length) {
    const nextTick = content.indexOf("`", cursor);
    if (nextTick < 0) return tickEnd;
    let runEnd = nextTick;
    while (runEnd < content.length && content.charCodeAt(runEnd) === 0x60) runEnd += 1;
    if (runEnd - nextTick === tickLen) return runEnd;
    cursor = runEnd;
  }
  return tickEnd;
}

function matchInlineRawHtmlTag(content: string, pos: number): string | null {
  for (const tag of INLINE_RAW_HTML_PREFIXES) {
    const end = pos + 1 + tag.length;
    if (end > content.length || content.slice(pos + 1, end).toLowerCase() !== tag) continue;
    if (end === content.length) return tag;
    const nextCode = content.charCodeAt(end);
    if (nextCode === 0x20 || nextCode === 0x09 || nextCode === 0x3e) return tag;
  }
  return null;
}

function tryOpenInlineHtmlAt(
  content: string,
  pos: number,
  bqDepth: number,
): { readonly nextState: HtmlBlockState | null; readonly nextPos: number } | null {
  if (content.startsWith("<!--", pos)) {
    if (content.startsWith("<!-->", pos)) return { nextState: null, nextPos: pos + 5 };
    if (content.startsWith("<!--->", pos)) return { nextState: null, nextPos: pos + 6 };
    const closeIdx = content.indexOf("-->", pos + 4);
    return closeIdx >= 0
      ? { nextState: null, nextPos: closeIdx + 3 }
      : { nextState: { kind: "comment", tag: null, bqDepth }, nextPos: content.length };
  }
  if (content.startsWith("<![CDATA[", pos)) {
    const closeIdx = content.indexOf("]]>", pos + 9);
    return closeIdx >= 0
      ? { nextState: null, nextPos: closeIdx + 3 }
      : { nextState: { kind: "cdata", tag: null, bqDepth }, nextPos: content.length };
  }
  if (content.startsWith("<?", pos)) {
    const closeIdx = content.indexOf("?>", pos + 2);
    return closeIdx >= 0
      ? { nextState: null, nextPos: closeIdx + 2 }
      : { nextState: { kind: "pi", tag: null, bqDepth }, nextPos: content.length };
  }
  const tag = matchInlineRawHtmlTag(content, pos);
  return tag !== null
    ? { nextState: { kind: "raw_tag", tag, bqDepth }, nextPos: pos + 1 + tag.length }
    : null;
}

function advanceInlineHtmlState(
  content: string,
  state: HtmlBlockState | null,
  bqDepth: number,
  isBlank: boolean,
  isAtxHeading: boolean,
): HtmlBlockState | null {
  if (isBlank || isAtxHeading) return null;
  let cur: HtmlBlockState | null =
    state !== null && state.bqDepth > 0 && bqDepth < state.bqDepth ? null : state;
  let pos = 0;

  while (pos < content.length) {
    if (cur !== null) {
      const closeEnd = findInlineHtmlCloseEnd(content, pos, cur);
      if (closeEnd < 0) return cur;
      pos = closeEnd;
      cur = null;
      continue;
    }
    const ch = content.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x60) {
      pos = skipInlineCodeSpanOnLine(content, pos);
      continue;
    }
    if (ch === 0x3c) {
      const opened = tryOpenInlineHtmlAt(content, pos, bqDepth);
      if (opened !== null) {
        cur = opened.nextState;
        pos = opened.nextPos;
        continue;
      }
    }
    pos += 1;
  }
  return cur;
}

export function advanceBlockLineState(
  line: string,
  fence: FenceState,
  htmlBlock: HtmlBlockState | null,
  inlineHtml: HtmlBlockState | null,
): BlockLineStep {
  const { depth, content, offset, virtualLeadingSpaces } = stripBlockquotePrefix(line);
  const protectedStep = (
    nextFence: FenceState,
    nextHtml: HtmlBlockState | null,
  ): BlockLineStep => ({
    fence: nextFence,
    htmlBlock: nextHtml,
    inlineHtml: null,
    wasProtected: true,
    closedSameLineHtmlBlock: false,
    isBlank: false,
    isAtxHeading: false,
    bqDepth: depth,
    strippedContent: content,
    contentOffset: offset,
    virtualLeadingSpaces,
  });

  if (fence.char !== null) return protectedStep(advanceFenceState(line, fence), null);
  if (htmlBlock !== null) return protectedStep(fence, advanceHtmlBlockState(line, htmlBlock).state);
  const nextFence = advanceFenceState(line, fence);
  if (nextFence.char !== null) return protectedStep(nextFence, null);

  const htmlStep = advanceHtmlBlockState(line, null);
  const nextHtml = htmlStep.state;
  const isBlank = nextHtml === null && !htmlStep.closedSameLine && content.trim().length === 0;
  const leadSpaces = countLeadingSpaces(content);
  const isAtxHeading =
    nextHtml === null &&
    !htmlStep.closedSameLine &&
    leadSpaces <= 3 &&
    ATX_HEADING_LINE_RE.test(content.slice(leadSpaces));
  const nextInline =
    nextHtml !== null || htmlStep.closedSameLine
      ? null
      : advanceInlineHtmlState(content, inlineHtml, depth, isBlank, isAtxHeading);

  return {
    fence: nextFence,
    htmlBlock: nextHtml,
    inlineHtml: nextInline,
    wasProtected: inlineHtml !== null,
    closedSameLineHtmlBlock: htmlStep.closedSameLine,
    isBlank,
    isAtxHeading,
    bqDepth: depth,
    strippedContent: content,
    contentOffset: offset,
    virtualLeadingSpaces,
  };
}

function skipHorizontalSpace(source: string, pos: number): number {
  let cursor = pos;
  while (cursor < source.length) {
    const code = source.charCodeAt(cursor);
    if (code !== 0x20 && code !== 0x09) break;
    cursor += 1;
  }
  return cursor;
}

function findLineEndPos(source: string, pos: number): { readonly contentEnd: number; readonly nextLine: number } {
  const nlIdx = source.indexOf("\n", pos);
  if (nlIdx < 0) return { contentEnd: source.length, nextLine: source.length };
  return {
    contentEnd: nlIdx > pos && source.charCodeAt(nlIdx - 1) === 0x0d ? nlIdx - 1 : nlIdx,
    nextLine: nlIdx + 1,
  };
}

function consumeNewlineContinuation(
  source: string,
  pos: number,
  code: number,
  bqDepth: number,
): { readonly nlEnd: number; readonly pos: number; readonly virtualLeadingSpaces: number } {
  const nlEnd =
    code === 0x0d && pos + 1 < source.length && source.charCodeAt(pos + 1) === 0x0a ? pos + 2 : pos + 1;
  const bq = consumeBlockquoteMarkersAt(source, nlEnd, bqDepth);
  return { nlEnd, pos: bq.pos, virtualLeadingSpaces: bq.virtualLeadingSpaces };
}

function skipOptionalSingleNewline(source: string, pos: number, bqDepth: number): number {
  const afterSpace = skipHorizontalSpace(source, pos);
  if (afterSpace >= source.length) return afterSpace;
  const code = source.charCodeAt(afterSpace);
  if (!isLineEndingCode(code)) return afterSpace;
  return skipHorizontalSpace(source, consumeNewlineContinuation(source, afterSpace, code, bqDepth).pos);
}

function findCandidateBracketAtLineStart(
  source: string,
  lineStart: number,
  lineEnd: number,
): { readonly bracketOffset: number; readonly bqDepth: number } | null {
  let pos = lineStart;
  let bqDepth = 0;
  let pendingVirtual = 0;
  while (pos < lineEnd) {
    const bq = consumeBlockquoteMarkersAt(source, pos, Number.POSITIVE_INFINITY);
    if (bq.depth > 0) {
      bqDepth += bq.depth;
      pos = bq.pos;
      pendingVirtual = bq.virtualLeadingSpaces;
    }
    let col = pendingVirtual;
    let scanPos = pos;
    while (scanPos < lineEnd) {
      const ch = source.charCodeAt(scanPos);
      if (ch === 0x20) {
        col += 1;
        scanPos += 1;
      } else if (ch === 0x09) {
        col += 4 - (col % 4);
        scanPos += 1;
      } else {
        break;
      }
    }
    if (col >= 4 || scanPos >= lineEnd) return null;
    if (source.charCodeAt(scanPos) === 0x5b) {
      return { bracketOffset: scanPos, bqDepth };
    }
    const marker = LIST_MARKER_RE.exec(source.slice(scanPos, Math.min(lineEnd, scanPos + 16)));
    if (!marker) return null;
    pos = scanPos + marker[0].length;
    pendingVirtual = 0;
  }
  return null;
}

function scanCandidateLabelClose(body: string, bracketOffset: number, bqDepth: number): boolean {
  let pos = bracketOffset + 1;
  let labelChars = 0;
  let hasNonSpace = false;
  let sawNewlineInRun = false;

  while (pos < body.length) {
    const code = body.charCodeAt(pos);
    if (code === 0x5c) {
      labelChars += 1;
      if (labelChars > MAX_LINK_LABEL_CHARS) return false;
      hasNonSpace = true;
      sawNewlineInRun = false;
      if (pos + 1 < body.length && !isLineEndingCode(body.charCodeAt(pos + 1))) {
        labelChars += 1;
        if (labelChars > MAX_LINK_LABEL_CHARS) return false;
        pos += 2;
        continue;
      }
      pos += 1;
      continue;
    }
    if (code === 0x5b) return false;
    if (code === 0x5d) {
      return hasNonSpace && pos + 1 < body.length && body.charCodeAt(pos + 1) === 0x3a;
    }
    if (isLineEndingCode(code)) {
      if (sawNewlineInRun) return false;
      labelChars += 1;
      if (labelChars > MAX_LINK_LABEL_CHARS) return false;
      pos = consumeNewlineContinuation(body, pos, code, bqDepth).pos;
      sawNewlineInRun = true;
      continue;
    }
    labelChars += 1;
    if (labelChars > MAX_LINK_LABEL_CHARS) return false;
    if (code !== 0x20 && code !== 0x09) {
      hasNonSpace = true;
      sawNewlineInRun = false;
    }
    pos += 1;
  }
  return false;
}

/**
 * Strictly O(N) linear single-pass detector for candidate CommonMark link reference definitions
 * (including valid single-newline multiline labels and blockquote/list prefixes). Terminates
 * immediately upon encountering `[`, a blank line, or `MAX_LINK_LABEL_CHARS`.
 */
export function hasCandidateLinkRefDef(body: string): boolean {
  if (!body.includes("[") || !body.includes(":")) return false;
  for (let lineStart = 0; lineStart < body.length; ) {
    const nlIdx = body.indexOf("\n", lineStart);
    const rawEnd = nlIdx >= 0 ? nlIdx : body.length;
    const lineEnd = rawEnd > lineStart && body.charCodeAt(rawEnd - 1) === 0x0d ? rawEnd - 1 : rawEnd;
    const candidate = findCandidateBracketAtLineStart(body, lineStart, lineEnd);
    if (candidate !== null && scanCandidateLabelClose(body, candidate.bracketOffset, candidate.bqDepth)) {
      return true;
    }
    if (nlIdx < 0) break;
    lineStart = nlIdx + 1;
  }
  return false;
}

function scanLinkLabel(
  source: string,
  startOffset: number,
  bqDepth: number,
): { readonly rawLabel: string; readonly afterColon: number } | null {
  if (source.charCodeAt(startOffset) !== 0x5b) return null;
  let pos = startOffset + 1;
  let segmentStart = pos;
  let parts: string[] | null = null;
  let labelChars = 0;
  let hasNonSpace = false;
  let sawNewlineInRun = false;

  while (pos < source.length) {
    const code = source.charCodeAt(pos);
    if (code === 0x5c) {
      labelChars += 1;
      if (labelChars > MAX_LINK_LABEL_CHARS) return null;
      hasNonSpace = true;
      sawNewlineInRun = false;
      if (pos + 1 < source.length && !isLineEndingCode(source.charCodeAt(pos + 1))) {
        labelChars += 1;
        if (labelChars > MAX_LINK_LABEL_CHARS) return null;
        pos += 2;
        continue;
      }
      pos += 1;
      continue;
    }
    if (code === 0x5b) return null;
    if (code === 0x5d) {
      if (!hasNonSpace || labelChars > MAX_LINK_LABEL_CHARS) return null;
      if (pos + 1 >= source.length || source.charCodeAt(pos + 1) !== 0x3a) return null;
      if (parts === null) {
        return { rawLabel: source.slice(segmentStart, pos), afterColon: pos + 2 };
      }
      parts.push(source.slice(segmentStart, pos));
      return { rawLabel: parts.join(""), afterColon: pos + 2 };
    }
    if (isLineEndingCode(code)) {
      if (sawNewlineInRun) return null;
      labelChars += 1;
      if (labelChars > MAX_LINK_LABEL_CHARS) return null;
      const cont = consumeNewlineContinuation(source, pos, code, bqDepth);
      if (cont.pos > cont.nlEnd || cont.virtualLeadingSpaces > 0) {
        parts ??= [];
        parts.push(source.slice(segmentStart, pos), " ");
        segmentStart = cont.pos;
      }
      pos = cont.pos;
      sawNewlineInRun = true;
      continue;
    }
    labelChars += 1;
    if (labelChars > MAX_LINK_LABEL_CHARS) return null;
    if (code !== 0x20 && code !== 0x09) {
      hasNonSpace = true;
      sawNewlineInRun = false;
    }
    pos += 1;
  }
  return null;
}

function scanLinkDestination(source: string, startPos: number): number {
  if (startPos >= source.length) return -1;
  if (source.charCodeAt(startPos) === 0x3c) {
    let pos = startPos + 1;
    while (pos < source.length) {
      const code = source.charCodeAt(pos);
      if (isLineEndingCode(code) || code === 0x3c) return -1;
      if (code === 0x5c) {
        pos += 2;
        continue;
      }
      if (code === 0x3e) return pos + 1;
      pos += 1;
    }
    return -1;
  }
  let pos = startPos;
  let parenDepth = 0;
  while (pos < source.length) {
    const code = source.charCodeAt(pos);
    if (code === 0x5c) {
      pos += 2;
      continue;
    }
    if (code <= 0x20 || code === 0x7f) break;
    if (code === 0x28) parenDepth += 1;
    else if (code === 0x29) {
      if (parenDepth === 0) return -1;
      parenDepth -= 1;
    }
    pos += 1;
  }
  return pos > startPos && parenDepth === 0 ? pos : -1;
}

function closingDelimiterForLinkTitle(open: number): number {
  if (open === 0x22) return 0x22;
  if (open === 0x27) return 0x27;
  if (open === 0x28) return 0x29;
  return 0;
}

function scanLinkTitle(source: string, startPos: number, bqDepth: number): number {
  if (startPos >= source.length) return -1;
  const open = source.charCodeAt(startPos);
  const close = closingDelimiterForLinkTitle(open);
  if (close === 0) return -1;
  let pos = startPos + 1;
  let blankCheck = false;
  while (pos < source.length) {
    const code = source.charCodeAt(pos);
    if (code === 0x5c) {
      blankCheck = false;
      pos += 2;
      continue;
    }
    if (code === close) {
      const afterTitle = skipHorizontalSpace(source, pos + 1);
      if (afterTitle >= source.length) return source.length;
      const endCode = source.charCodeAt(afterTitle);
      return isLineEndingCode(endCode) ? findLineEndPos(source, afterTitle).nextLine : -1;
    }
    if (open === 0x28 && code === 0x28) return -1;
    if (isLineEndingCode(code)) {
      if (blankCheck) return -1;
      pos = consumeNewlineContinuation(source, pos, code, bqDepth).pos;
      blankCheck = true;
      continue;
    }
    if (code !== 0x20 && code !== 0x09) blankCheck = false;
    pos += 1;
  }
  return -1;
}

export function tryScanLinkRefDefinition(
  source: string,
  startOffset: number,
  bqDepth: number,
): LinkRefScanResult {
  const label = scanLinkLabel(source, startOffset, bqDepth);
  if (label === null) return null;
  if (label.rawLabel.startsWith("^")) return { kind: "footnote" };
  const destStart = skipOptionalSingleNewline(source, label.afterColon, bqDepth);
  const destEnd = scanLinkDestination(source, destStart);
  if (destEnd < 0) return null;

  const afterDestLine = findLineEndPos(source, destEnd);
  const sameLineRest = skipHorizontalSpace(source, destEnd);
  if (sameLineRest === afterDestLine.contentEnd) {
    let endOffset = afterDestLine.nextLine;
    if (afterDestLine.nextLine < source.length) {
      const nextCont = consumeBlockquoteMarkersAt(source, afterDestLine.nextLine, bqDepth);
      const withTitleEnd = scanLinkTitle(source, skipHorizontalSpace(source, nextCont.pos), bqDepth);
      if (withTitleEnd > 0) endOffset = withTitleEnd;
    }
    return {
      kind: "definition",
      rawLabel: label.rawLabel,
      id: normalizeLinkRefIdentifier(label.rawLabel),
      endOffset,
    };
  }
  const withTitleEnd = scanLinkTitle(source, sameLineRest, bqDepth);
  if (withTitleEnd < 0) return null;
  return {
    kind: "definition",
    rawLabel: label.rawLabel,
    id: normalizeLinkRefIdentifier(label.rawLabel),
    endOffset: withTitleEnd,
  };
}
