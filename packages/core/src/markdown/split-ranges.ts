const LARGE_STRUCTURED_MARKDOWN_MIN_CHARS = 128 * 1024;
const HEADING_SPLIT_TARGET_CHARS = 64 * 1024;
const MAX_LINK_LABEL_CHARS = 999;

const LINK_REF_DEF_RE =
  /^(?:[ ]{0,3}>[ \t]?|[ ]{0,3}(?:[-+*]|\d+[.)])[ \t]+)*[ ]{0,3}\[[^\]]+\]:/m;
const FRONTMATTER_START_RE = /^---(?:\r?\n|$)/;
const TOP_LEVEL_ATX_HEADING_RE = /^#{1,6}[ \t]/;
const ATX_HEADING_LINE_RE = /^#{1,6}(?:[ \t]|$)/;
const THEMATIC_BREAK_RE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SETEXT_UNDERLINE_RE = /^(?:=+|-+)[ \t]*$/;
const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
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
const ANY_HTML_BLOCK_OPEN_RE =
  /<!--|<!\[CDATA\[|<\?|<!([A-Za-z])|<(?:pre|script|style|textarea)(?:[\s>]|$)/i;

export interface MarkdownChunkRange {
  readonly start: number;
  readonly end: number;
}

export interface LinkRefDefinitionLocation {
  readonly id: string;
  readonly start: number;
}

export interface LinkRefIndex {
  readonly rawLabelById: ReadonlyMap<string, string>;
  readonly defs: readonly LinkRefDefinitionLocation[];
}

export interface BoundedMarkdownPlan {
  readonly ranges: readonly MarkdownChunkRange[];
  readonly linkRefs: LinkRefIndex | null;
}

interface FenceState {
  readonly char: string | null;
  readonly len: number;
  readonly bqDepth: number;
}

type HtmlBlockKind = "raw_tag" | "comment" | "pi" | "decl" | "cdata";

interface HtmlBlockState {
  readonly kind: HtmlBlockKind;
  readonly tag: string | null;
  readonly bqDepth: number;
}

interface BlockLineStep {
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
}

interface ChunkBreakState {
  chunkStart: number;
  lastSafeBreak: number;
  lastSafeBlankBreak: number;
  readonly bodyStart: number;
  readonly ranges: MarkdownChunkRange[];
}

const EMPTY_FENCE_STATE: FenceState = { char: null, len: 0, bqDepth: 0 };

/** Normalizes a CommonMark link reference label identically to `micromark`. */
export function normalizeLinkRefIdentifier(rawLabel: string): string {
  return rawLabel.trim().replace(/[\t\r\n ]+/g, " ").toLowerCase().toUpperCase();
}

function findFrontmatterBodyStart(markdown: string): number {
  if (!FRONTMATTER_START_RE.test(markdown)) return 0;
  const firstNl = markdown.indexOf("\n");
  if (firstNl < 0) return 0;
  let pos = firstNl + 1;
  while (pos < markdown.length) {
    const nl = markdown.indexOf("\n", pos);
    const rawLine = markdown.slice(pos, nl >= 0 ? nl : markdown.length);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "---" || line === "...") return nl >= 0 ? nl + 1 : markdown.length;
    if (nl < 0) break;
    pos = nl + 1;
  }
  return 0;
}

function findSafeLineChunkEnd(markdown: string, start: number, targetChars: number): number {
  const hardEnd = Math.min(markdown.length, start + targetChars);
  if (hardEnd >= markdown.length) return markdown.length;
  const searchFloor = Math.max(start + Math.floor(targetChars * 0.5), start + 1);
  const blankIdx = markdown.lastIndexOf("\n\n", hardEnd);
  if (blankIdx >= searchFloor) return blankIdx + 2;
  const nlIdx = markdown.lastIndexOf("\n", hardEnd);
  if (nlIdx >= searchFloor) return nlIdx + 1;
  const wsIdx = Math.max(markdown.lastIndexOf(" ", hardEnd), markdown.lastIndexOf("\t", hardEnd));
  if (wsIdx >= start) return wsIdx + 1;
  const lastCode = markdown.charCodeAt(hardEnd - 1);
  const safeEnd = lastCode >= 0xd800 && lastCode <= 0xdbff ? hardEnd - 1 : hardEnd;
  return Math.max(start + 1, safeEnd);
}

function readLine(source: string, lineStart: number): {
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

function stripBlockquotePrefix(line: string): {
  readonly depth: number;
  readonly content: string;
  readonly offset: number;
} {
  let depth = 0;
  let pos = 0;
  while (pos < line.length) {
    let spaces = 0;
    while (spaces < 3 && pos + spaces < line.length && line.charCodeAt(pos + spaces) === 0x20) {
      spaces += 1;
    }
    if (pos + spaces < line.length && line.charCodeAt(pos + spaces) === 0x3e) {
      depth += 1;
      pos += spaces + 1;
      if (pos < line.length && line.charCodeAt(pos) === 0x20) pos += 1;
      continue;
    }
    break;
  }
  return { depth, content: line.slice(pos), offset: pos };
}

function countLeadingSpaces(text: string): number {
  let spaces = 0;
  while (spaces < text.length && text.charCodeAt(spaces) === 0x20) spaces += 1;
  return spaces;
}

function stripLeadingListMarkers(
  line: string,
  baseOffset: number,
): { readonly content: string; readonly offset: number; readonly listCount: number; readonly indentedCode: boolean } {
  let pos = 0;
  let listCount = 0;
  for (;;) {
    const spaces = countLeadingSpaces(line.slice(pos));
    if (spaces >= 4) {
      return { content: line.slice(pos), offset: baseOffset + pos, listCount, indentedCode: true };
    }
    const candidate = line.slice(pos + spaces);
    const marker = LIST_MARKER_RE.exec(candidate);
    if (!marker) {
      return { content: candidate, offset: baseOffset + pos + spaces, listCount, indentedCode: false };
    }
    listCount += 1;
    pos += spaces + marker[0].length;
  }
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

/**
 * Tracks CommonMark HTML block types 1–5 across lines. Closed blocks (including single-line
 * `<!-- closed -->` or closed multi-line comments) immediately return `null` so subsequent
 * chunks stay eligible for bounded splitting.
 */
function advanceHtmlBlockState(
  line: string,
  state: HtmlBlockState | null,
): { readonly state: HtmlBlockState | null; readonly closedSameLine: boolean } {
  const { depth, content, offset } = stripBlockquotePrefix(line);
  if (state !== null) {
    if (state.bqDepth > 0 && depth < state.bqDepth) return advanceHtmlBlockState(line, null);
    return { state: doesLineCloseHtmlBlock(content, state) ? null : state, closedSameLine: false };
  }
  const stripped = stripLeadingListMarkers(content, offset);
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

/**
 * Tracks unclosed inline HTML constructs within a single paragraph block (ignoring inline code
 * spans). Blank lines and ATX headings always terminate paragraphs and clear inline state.
 */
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

function advanceBlockLineState(
  line: string,
  fence: FenceState,
  htmlBlock: HtmlBlockState | null,
  inlineHtml: HtmlBlockState | null,
): BlockLineStep {
  const { depth, content, offset } = stripBlockquotePrefix(line);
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
  };
}

function advancePastBlockquoteOnContinuation(source: string, pos: number, bqDepth: number): number {
  let cursor = pos;
  for (let i = 0; i < bqDepth; i += 1) {
    let spaces = 0;
    while (spaces < 3 && cursor + spaces < source.length && source.charCodeAt(cursor + spaces) === 0x20) {
      spaces += 1;
    }
    if (cursor + spaces >= source.length || source.charCodeAt(cursor + spaces) !== 0x3e) break;
    cursor += spaces + 1;
    if (cursor < source.length && source.charCodeAt(cursor) === 0x20) cursor += 1;
  }
  return cursor;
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

function consumeNewlineContinuation(source: string, pos: number, code: number, bqDepth: number): number {
  const nlEnd =
    code === 0x0d && pos + 1 < source.length && source.charCodeAt(pos + 1) === 0x0a ? pos + 2 : pos + 1;
  return advancePastBlockquoteOnContinuation(source, nlEnd, bqDepth);
}

function skipOptionalSingleNewline(source: string, pos: number, bqDepth: number): number {
  const afterSpace = skipHorizontalSpace(source, pos);
  if (afterSpace >= source.length) return afterSpace;
  const code = source.charCodeAt(afterSpace);
  if (code !== 0x0a && code !== 0x0d) return afterSpace;
  return skipHorizontalSpace(source, consumeNewlineContinuation(source, afterSpace, code, bqDepth));
}

function scanLinkLabel(
  source: string,
  startOffset: number,
  bqDepth: number,
): { readonly rawLabel: string; readonly afterColon: number } | null {
  if (source.charCodeAt(startOffset) !== 0x5b) return null;
  let pos = startOffset + 1;
  let hasNonSpace = false;
  let sawNewlineInRun = false;
  const maxPos = Math.min(source.length, startOffset + 1 + MAX_LINK_LABEL_CHARS + 1);

  while (pos < maxPos) {
    const code = source.charCodeAt(pos);
    if (code === 0x5c) {
      hasNonSpace = true;
      sawNewlineInRun = false;
      pos += 2;
      continue;
    }
    if (code === 0x5b) return null;
    if (code === 0x5d) {
      if (!hasNonSpace || pos - startOffset - 1 > MAX_LINK_LABEL_CHARS) return null;
      if (pos + 1 >= source.length || source.charCodeAt(pos + 1) !== 0x3a) return null;
      return { rawLabel: source.slice(startOffset + 1, pos), afterColon: pos + 2 };
    }
    if (code === 0x0a || code === 0x0d) {
      if (sawNewlineInRun) return null;
      pos = consumeNewlineContinuation(source, pos, code, bqDepth);
      sawNewlineInRun = true;
      continue;
    }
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
      if (code === 0x0a || code === 0x0d || code === 0x3c) return -1;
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
      return endCode === 0x0a || endCode === 0x0d ? findLineEndPos(source, afterTitle).nextLine : -1;
    }
    if (open === 0x28 && code === 0x28) return -1;
    if (code === 0x0a || code === 0x0d) {
      if (blankCheck) return -1;
      pos = consumeNewlineContinuation(source, pos, code, bqDepth);
      blankCheck = true;
      continue;
    }
    if (code !== 0x20 && code !== 0x09) blankCheck = false;
    pos += 1;
  }
  return -1;
}

type LinkRefScanResult =
  | { readonly kind: "definition"; readonly rawLabel: string; readonly id: string; readonly endOffset: number }
  | { readonly kind: "footnote" }
  | null;

function tryScanLinkRefDefinition(source: string, startOffset: number, bqDepth: number): LinkRefScanResult {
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
      const nextCont = advancePastBlockquoteOnContinuation(source, afterDestLine.nextLine, bqDepth);
      const withTitleEnd = scanLinkTitle(source, skipHorizontalSpace(source, nextCont), bqDepth);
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

function recordSafeLineBreak(state: ChunkBreakState, nextPos: number, isCleanBlank: boolean): void {
  state.lastSafeBreak = nextPos;
  if (isCleanBlank) state.lastSafeBlankBreak = nextPos;
  if (nextPos - state.chunkStart < HEADING_SPLIT_TARGET_CHARS) return;
  const splitAt =
    state.lastSafeBlankBreak > state.chunkStart &&
    state.lastSafeBlankBreak - state.chunkStart >= Math.floor(HEADING_SPLIT_TARGET_CHARS * 0.5)
      ? state.lastSafeBlankBreak
      : state.lastSafeBreak;
  state.ranges.push({ start: state.bodyStart + state.chunkStart, end: state.bodyStart + splitAt });
  state.chunkStart = splitAt;
  state.lastSafeBreak = -1;
  state.lastSafeBlankBreak = -1;
}

function finalizeRanges(state: ChunkBreakState, bodyLength: number): MarkdownChunkRange[] | null {
  if (state.ranges.length === 0) return null;
  if (state.chunkStart < bodyLength) {
    state.ranges.push({ start: state.bodyStart + state.chunkStart, end: state.bodyStart + bodyLength });
  }
  return state.ranges.length >= 2 ? state.ranges : null;
}

/**
 * Splits oversized Markdown (> 128 KiB) lacking top-level heading split points into ~64 KiB
 * ranges after stripping any leading YAML frontmatter, keeping remark AST memory bounded.
 * Closed HTML blocks do not prevent splitting; only lines inside unclosed HTML blocks or
 * fenced code blocks are protected. Returns `null` when reference link definitions require
 * global resolution via {@link resolveBoundedMarkdownPlan}.
 */
export function splitOversizedMarkdownForParse(markdown: string): MarkdownChunkRange[] | null {
  if (markdown.length <= LARGE_STRUCTURED_MARKDOWN_MIN_CHARS) return null;
  const bodyStart = findFrontmatterBodyStart(markdown);
  const body = bodyStart > 0 ? markdown.slice(bodyStart) : markdown;
  if (LINK_REF_DEF_RE.test(body)) return null;
  const headingSplits = bodyStart > 0 ? splitLargeMarkdownAtTopLevelHeadings(body) : null;
  if (headingSplits) {
    return headingSplits.map((r) => ({ start: bodyStart + r.start, end: bodyStart + r.end }));
  }

  if (body.indexOf("\n") < 0) {
    if (FENCE_OPEN_RE.test(body) || ANY_HTML_BLOCK_OPEN_RE.test(body)) return null;
    const singleLineRanges: MarkdownChunkRange[] = [];
    for (let cursor = bodyStart; cursor < markdown.length; ) {
      const end = findSafeLineChunkEnd(markdown, cursor, HEADING_SPLIT_TARGET_CHARS);
      if (end <= cursor) break;
      singleLineRanges.push({ start: cursor, end });
      cursor = end;
    }
    return singleLineRanges.length >= 2 ? singleLineRanges : null;
  }

  const breakState: ChunkBreakState = {
    chunkStart: 0,
    lastSafeBreak: -1,
    lastSafeBlankBreak: -1,
    bodyStart,
    ranges: [],
  };
  let fence: FenceState = EMPTY_FENCE_STATE;
  let htmlBlock: HtmlBlockState | null = null;
  let inlineHtml: HtmlBlockState | null = null;

  for (let lineStart = 0; lineStart < body.length; ) {
    const { nlIdx, nextPos, line } = readLine(body, lineStart);
    const step = advanceBlockLineState(line, fence, htmlBlock, inlineHtml);
    fence = step.fence;
    htmlBlock = step.htmlBlock;
    inlineHtml = step.inlineHtml;
    if (fence.char === null && htmlBlock === null && inlineHtml === null && nextPos < body.length) {
      recordSafeLineBreak(breakState, nextPos, !step.wasProtected && step.isBlank);
    }
    if (nlIdx < 0) break;
    lineStart = nextPos;
  }
  return finalizeRanges(breakState, body.length);
}

/**
 * Splits structured Markdown > 128 KiB at blank-line-preceded column-0 ATX headings outside
 * fenced code blocks and unclosed HTML blocks into ~64 KiB chunks. Returns `null` when
 * frontmatter, reference link definitions, or lack of split points require a different path.
 */
export function splitLargeMarkdownAtTopLevelHeadings(markdown: string): MarkdownChunkRange[] | null {
  if (markdown.length <= LARGE_STRUCTURED_MARKDOWN_MIN_CHARS) return null;
  if (FRONTMATTER_START_RE.test(markdown) || LINK_REF_DEF_RE.test(markdown)) return null;

  const ranges: MarkdownChunkRange[] = [];
  let chunkStart = 0;
  let fence: FenceState = EMPTY_FENCE_STATE;
  let htmlBlock: HtmlBlockState | null = null;
  let inlineHtml: HtmlBlockState | null = null;
  let prevLineBlank = true;

  for (let lineStart = 0; lineStart < markdown.length; ) {
    const { nlIdx, nextPos, line } = readLine(markdown, lineStart);
    const step = advanceBlockLineState(line, fence, htmlBlock, inlineHtml);
    fence = step.fence;
    htmlBlock = step.htmlBlock;
    inlineHtml = step.inlineHtml;

    if (step.wasProtected || fence.char !== null || htmlBlock !== null || inlineHtml !== null) {
      prevLineBlank = false;
    } else {
      if (
        prevLineBlank &&
        lineStart - chunkStart >= HEADING_SPLIT_TARGET_CHARS &&
        TOP_LEVEL_ATX_HEADING_RE.test(line)
      ) {
        ranges.push({ start: chunkStart, end: lineStart });
        chunkStart = lineStart;
      }
      prevLineBlank = step.isBlank;
    }
    if (nlIdx < 0) break;
    lineStart = nextPos;
  }
  if (ranges.length === 0) return null;
  ranges.push({ start: chunkStart, end: markdown.length });
  return ranges;
}

function canLineCloseParagraphForNextDef(content: string, isAtxHeading: boolean): boolean {
  if (isAtxHeading) return true;
  const trimmed = content.trim();
  return THEMATIC_BREAK_RE.test(trimmed) || SETEXT_UNDERLINE_RE.test(trimmed);
}

interface LinkRefLineOutcome {
  readonly footnoteFound: boolean;
  readonly matchedDefEnd: number;
  readonly isBlankForNext: boolean;
  readonly canStartNext: boolean;
}

function inspectLinkRefLine(
  body: string,
  bodyStart: number,
  lineStart: number,
  step: BlockLineStep,
  prevLineCanStartDef: boolean,
  prevBqDepth: number,
  rawLabelById: Map<string, string>,
  defs: LinkRefDefinitionLocation[],
): LinkRefLineOutcome {
  if (step.wasProtected || step.fence.char !== null || step.htmlBlock !== null) {
    return {
      footnoteFound: false,
      matchedDefEnd: -1,
      isBlankForNext: step.isBlank,
      canStartNext: step.fence.char === null && step.htmlBlock === null && step.inlineHtml === null,
    };
  }
  const stripped = stripLeadingListMarkers(step.strippedContent, step.contentOffset);
  const canStartHere = prevLineCanStartDef || step.bqDepth > prevBqDepth || stripped.listCount > 0;
  if (canStartHere && !stripped.indentedCode && stripped.content.startsWith("[")) {
    const scan = tryScanLinkRefDefinition(body, lineStart + stripped.offset, step.bqDepth);
    if (scan?.kind === "footnote") {
      return { footnoteFound: true, matchedDefEnd: -1, isBlankForNext: false, canStartNext: false };
    }
    if (scan?.kind === "definition") {
      if (!rawLabelById.has(scan.id)) rawLabelById.set(scan.id, scan.rawLabel);
      defs.push({ id: scan.id, start: bodyStart + lineStart + stripped.offset });
      return { footnoteFound: false, matchedDefEnd: scan.endOffset, isBlankForNext: false, canStartNext: true };
    }
  }
  return {
    footnoteFound: false,
    matchedDefEnd: -1,
    isBlankForNext: step.isBlank,
    canStartNext:
      step.isBlank ||
      step.closedSameLineHtmlBlock ||
      canLineCloseParagraphForNextDef(step.strippedContent, step.isAtxHeading),
  };
}

/**
 * Splits oversized Markdown (> 128 KiB) containing candidate link reference definitions into
 * bounded ~64 KiB ranges while collecting all valid CommonMark link reference definitions so
 * downstream AST parsing can inject compact stub definitions for cross-chunk references.
 * Bails out (`null`) if a GFM footnote definition (`[^label]:`) is encountered.
 */
function planOversizedMarkdownWithLinkRefs(markdown: string): BoundedMarkdownPlan | null {
  if (markdown.length <= LARGE_STRUCTURED_MARKDOWN_MIN_CHARS) return null;
  const bodyStart = findFrontmatterBodyStart(markdown);
  const body = bodyStart > 0 ? markdown.slice(bodyStart) : markdown;
  if (body.indexOf("\n") < 0) return null;

  const rawLabelById = new Map<string, string>();
  const defs: LinkRefDefinitionLocation[] = [];
  const breakState: ChunkBreakState = {
    chunkStart: 0,
    lastSafeBreak: -1,
    lastSafeBlankBreak: -1,
    bodyStart,
    ranges: [],
  };
  let fence: FenceState = EMPTY_FENCE_STATE;
  let htmlBlock: HtmlBlockState | null = null;
  let inlineHtml: HtmlBlockState | null = null;
  let prevLineBlank = true;
  let prevLineCanStartDef = true;
  let prevBqDepth = 0;

  for (let lineStart = 0; lineStart < body.length; ) {
    const { nlIdx, nextPos: lineNextPos, line } = readLine(body, lineStart);
    const step = advanceBlockLineState(line, fence, htmlBlock, inlineHtml);
    fence = step.fence;
    htmlBlock = step.htmlBlock;
    const outcome = inspectLinkRefLine(
      body, bodyStart, lineStart, step, prevLineCanStartDef, prevBqDepth, rawLabelById, defs,
    );
    if (outcome.footnoteFound) return null;
    inlineHtml = outcome.matchedDefEnd >= 0 ? null : step.inlineHtml;

    const nextPos = outcome.matchedDefEnd >= 0 ? outcome.matchedDefEnd : lineNextPos;
    if (fence.char === null && htmlBlock === null && inlineHtml === null && nextPos < body.length) {
      const isHeadingBreak =
        outcome.matchedDefEnd < 0 &&
        prevLineBlank &&
        !step.wasProtected &&
        step.isAtxHeading &&
        step.bqDepth === 0 &&
        lineStart - breakState.chunkStart >= HEADING_SPLIT_TARGET_CHARS;
      if (isHeadingBreak) {
        breakState.ranges.push({ start: bodyStart + breakState.chunkStart, end: bodyStart + lineStart });
        breakState.chunkStart = lineStart;
        breakState.lastSafeBreak = -1;
        breakState.lastSafeBlankBreak = -1;
      } else {
        recordSafeLineBreak(breakState, nextPos, outcome.matchedDefEnd < 0 && !step.wasProtected && step.isBlank);
      }
    }

    prevLineBlank = outcome.isBlankForNext;
    prevLineCanStartDef = outcome.canStartNext;
    prevBqDepth = step.bqDepth;
    if (outcome.matchedDefEnd >= 0) {
      if (outcome.matchedDefEnd >= body.length) break;
      lineStart = outcome.matchedDefEnd;
      continue;
    }
    if (nlIdx < 0) break;
    lineStart = lineNextPos;
  }

  const ranges = finalizeRanges(breakState, body.length);
  if (!ranges) return null;
  return { ranges, linkRefs: rawLabelById.size > 0 ? { rawLabelById, defs } : null };
}

/**
 * Resolves bounded ~64 KiB parse ranges (plus an optional global link-reference definition index
 * when oversized documents define `[label]: url`) for `parseDocumentOnce`, `markdownToPlainText`,
 * and `extractExcerpt`.
 */
export function resolveBoundedMarkdownPlan(markdown: string): BoundedMarkdownPlan | null {
  const simpleRanges =
    splitLargeMarkdownAtTopLevelHeadings(markdown) ?? splitOversizedMarkdownForParse(markdown);
  return simpleRanges
    ? { ranges: simpleRanges, linkRefs: null }
    : planOversizedMarkdownWithLinkRefs(markdown);
}

/**
 * Builds compact `[rawLabel]: #` stub definitions for link reference labels referenced inside
 * `chunkText` that are defined elsewhere in the document. Appending these stubs after `\n\n`
 * keeps all heading byte offsets unchanged while ensuring `[text][ref]` parses identically.
 */
export function buildLinkRefStubSuffix(
  chunkText: string,
  rawLabelById: ReadonlyMap<string, string>,
  localDefIds: ReadonlySet<string>,
): string {
  if (rawLabelById.size === 0 || !chunkText.includes("[")) return "";
  const emitted = new Set<string>();
  const stubLines: string[] = [];
  let openIdx = -1;

  for (let i = 0; i < chunkText.length; i += 1) {
    const code = chunkText.charCodeAt(i);
    if (code === 0x5c) {
      i += 1;
      continue;
    }
    if (code === 0x5b) {
      openIdx = i;
      continue;
    }
    if (code === 0x5d && openIdx >= 0) {
      const len = i - openIdx - 1;
      if (len > 0 && len <= MAX_LINK_LABEL_CHARS) {
        const id = normalizeLinkRefIdentifier(chunkText.slice(openIdx + 1, i));
        if (!localDefIds.has(id) && !emitted.has(id)) {
          const rawLabel = rawLabelById.get(id);
          if (rawLabel !== undefined) {
            emitted.add(id);
            stubLines.push(`[${rawLabel}]: #`);
          }
        }
      }
      openIdx = -1;
    }
  }
  return stubLines.length > 0 ? `\n\n${stubLines.join("\n")}\n` : "";
}
