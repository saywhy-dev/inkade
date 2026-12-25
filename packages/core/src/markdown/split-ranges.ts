const LARGE_STRUCTURED_MARKDOWN_MIN_CHARS = 128 * 1024;
const HEADING_SPLIT_TARGET_CHARS = 64 * 1024;
const MAX_LINK_LABEL_CHARS = 999;

const FRONTMATTER_START_RE = /^---(?:\r?\n|$)/;
const TOP_LEVEL_ATX_HEADING_RE = /^#{1,6}[ \t]/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const COMMENT_START_RE = /^ {0,3}<!--/;
const PROTECTED_LINE_RE = /^(?:[ \t]|>|(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$))/;
const SETEXT_UNDERLINE_RE = /^(?:=+|-+)[ \t]*$/;
const GFM_TABLE_DELIMITER_RE = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const THEMATIC_BREAK_RE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LINK_REF_PREFIX_RE = /^[ ]{0,3}\[([^\]]+)\]:[ \t]+(.*)$/;
const TITLE_ONLY_LINE_RE = /^(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\))$/;
const HTML_DECL_OPEN_RE = /^<![A-Za-z]/;
const HTML_TAG_OPEN_RE = /^<([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/;
const HTML_CLOSE_TAG_RE = /^<\/([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/;
const HTML_TYPE1_OPEN_RE = /^<(pre|script|style|textarea)(?=[ \t>]|$)/i;
const HTML_TYPE6_TAGS: ReadonlySet<string> = new Set([
  "address", "article", "aside", "base", "basefont", "blockquote", "body", "caption", "center",
  "col", "colgroup", "dd", "details", "dialog", "dir", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "form", "frame", "frameset", "h1", "h2", "h3", "h4",
  "h5", "h6", "head", "header", "hr", "html", "iframe", "legend", "li", "link", "main",
  "menu", "menuitem", "nav", "noframes", "ol", "optgroup", "option", "p", "param", "search",
  "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "title", "tr",
  "track", "ul",
]);

export interface MarkdownChunkRange { readonly start: number; readonly end: number; }
interface LinkRefDefinitionLocation { readonly id: string; readonly start: number; }
interface LinkRefIndex { readonly rawLabelById: ReadonlyMap<string, string>; readonly defs: readonly LinkRefDefinitionLocation[]; }
export interface BoundedMarkdownPlan { readonly ranges: readonly MarkdownChunkRange[]; readonly linkRefs: LinkRefIndex | null; }

type TableScanState = "none" | "header" | "body";
type RawHtmlType1Tag = "pre" | "script" | "style" | "textarea";
interface BlockScanState {
  readonly fenceChar: string | null;
  readonly fenceLen: number;
  readonly inComment: boolean;
  readonly rawHtmlTag: RawHtmlType1Tag | null;
  readonly inType6Html: boolean;
}
interface ChunkBreakState { chunkStart: number; lastSafeBreak: number; lastSafeBlankBreak: number; readonly bodyStart: number; readonly targetChars: number; readonly ranges: MarkdownChunkRange[]; }
interface BreakDecision { readonly nextTableState: TableScanState; readonly isSafe: boolean; }
interface LineBlockStep { readonly state: BlockScanState; readonly protectedLine: boolean; readonly blockSyntaxLine: boolean; readonly blockClosedLine: boolean; readonly bail: boolean; }
interface BodyScanResult { readonly ranges: MarkdownChunkRange[]; readonly linkRefs: LinkRefIndex | null; }
type RawHtmlStartKind = "none" | "closed" | "bail" | "type1" | "type6";
interface RawHtmlStart { readonly kind: RawHtmlStartKind; readonly tag: RawHtmlType1Tag | null; }

const EMPTY_BLOCK_STATE: BlockScanState = { fenceChar: null, fenceLen: 0, inComment: false, rawHtmlTag: null, inType6Html: false };
const RAW_HTML_NONE: RawHtmlStart = { kind: "none", tag: null };
const RAW_HTML_CLOSED: RawHtmlStart = { kind: "closed", tag: null };
const RAW_HTML_BAIL: RawHtmlStart = { kind: "bail", tag: null };
const RAW_HTML_TYPE6: RawHtmlStart = { kind: "type6", tag: null };

function isOpenBlockState(state: BlockScanState): boolean {
  return state.fenceChar !== null || state.inComment || state.rawHtmlTag !== null || state.inType6Html;
}

function createChunkBreakState(bodyStart: number, targetChars: number): ChunkBreakState { return { chunkStart: 0, lastSafeBreak: -1, lastSafeBlankBreak: -1, bodyStart, targetChars, ranges: [] }; }

function readLine(source: string, lineStart: number): { nlIdx: number; nextPos: number; line: string } {
  const nlIdx = source.indexOf("\n", lineStart);
  const rawLine = source.slice(lineStart, nlIdx >= 0 ? nlIdx : source.length);
  return { nlIdx, nextPos: nlIdx >= 0 ? nlIdx + 1 : source.length, line: rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine };
}

function isBlankLine(line: string): boolean { return line.trim().length === 0; }
function isSetextUnderline(line: string): boolean { return SETEXT_UNDERLINE_RE.test(line.trim()); }
function isGfmTableDelimiter(line: string): boolean { const t = line.trim(); return t.includes("|") && GFM_TABLE_DELIMITER_RE.test(t); }
function normalizeLinkRefIdentifier(rawLabel: string): string { return rawLabel.trim().replace(/[\t\r\n ]+/g, " ").toLowerCase().toUpperCase(); }

function findFrontmatterBodyStart(markdown: string): number {
  if (!FRONTMATTER_START_RE.test(markdown)) return 0;
  const firstNl = markdown.indexOf("\n");
  if (firstNl < 0) return 0;
  for (let pos = firstNl + 1; pos < markdown.length; ) {
    const nl = markdown.indexOf("\n", pos);
    const rawLine = markdown.slice(pos, nl >= 0 ? nl : markdown.length);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "---" || line === "...") return nl >= 0 ? nl + 1 : markdown.length;
    if (nl < 0) break;
    pos = nl + 1;
  }
  return 0;
}

function matchFenceOpen(line: string): { readonly char: string; readonly len: number } | null {
  const match = FENCE_OPEN_RE.exec(line);
  const marker = match?.[1];
  if (marker === undefined) return null;
  const ch = marker[0] ?? "";
  if (ch === "`" && (match?.[2] ?? "").includes("`")) return null;
  return { char: ch, len: marker.length };
}

function isFenceCloseLine(line: string, char: string, len: number): boolean {
  let pos = /^ {0,3}/.exec(line)?.[0].length ?? 0;
  let run = 0;
  while (pos < line.length && line[pos] === char) { pos += 1; run += 1; }
  return run >= len && line.slice(pos).trim().length === 0;
}

function scanCommentState(line: string, inComment: boolean): boolean {
  let open = inComment;
  let pos = 0;
  while (pos < line.length) {
    if (open) {
      const closeIdx = line.indexOf("-->", pos);
      if (closeIdx < 0) return true;
      open = false; pos = closeIdx + 3;
    } else {
      const startIdx = line.indexOf("<!--", pos);
      if (startIdx < 0) return false;
      open = true; pos = startIdx + 2;
    }
  }
  return open;
}

function hasUnclosedInlineComment(line: string): boolean {
  if (!line.includes("<!--")) return false;
  let pos = 0;
  let codeTicks = 0;
  while (pos < line.length) {
    const ch = line[pos];
    if (codeTicks === 0 && ch === "\\") { pos += 2; continue; }
    if (ch === "`") {
      let run = 0;
      while (line[pos + run] === "`") run += 1;
      if (codeTicks === 0) codeTicks = run;
      else if (codeTicks === run) codeTicks = 0;
      pos += run; continue;
    }
    if (codeTicks === 0 && ch === "<" && line.startsWith("<!--", pos)) {
      const close = line.indexOf("-->", pos + 4);
      if (close < 0) return true;
      pos = close + 3;
    } else pos += 1;
  }
  return false;
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}
function isAsciiDigit(code: number): boolean { return code >= 0x30 && code <= 0x39; }
function isTagNameChar(code: number): boolean { return isAsciiAlpha(code) || isAsciiDigit(code) || code === 0x2d; }
function isAttrNameStart(code: number): boolean { return isAsciiAlpha(code) || code === 0x5f || code === 0x3a; }
function isAttrNameChar(code: number): boolean { return isAttrNameStart(code) || isAsciiDigit(code) || code === 0x2e || code === 0x2d; }
function isUnquotedAttrChar(code: number): boolean {
  return code > 0x20 && code !== 0x22 && code !== 0x27 && code !== 0x3d && code !== 0x3c && code !== 0x3e && code !== 0x60;
}
function skipHorizontalWs(body: string, start: number): number {
  let pos = start;
  while (pos < body.length && (body.charCodeAt(pos) === 0x20 || body.charCodeAt(pos) === 0x09)) pos += 1;
  return pos;
}
function readHtmlAttributeEnd(body: string, start: number): number {
  let pos = start;
  if (pos >= body.length || !isAttrNameStart(body.charCodeAt(pos))) return -1;
  pos += 1;
  while (pos < body.length && isAttrNameChar(body.charCodeAt(pos))) pos += 1;
  const afterName = skipHorizontalWs(body, pos);
  if (body.charCodeAt(afterName) !== 0x3d) return afterName;
  pos = skipHorizontalWs(body, afterName + 1);
  if (pos >= body.length) return -1;
  const quote = body.charCodeAt(pos);
  if (quote === 0x22 || quote === 0x27) {
    const closeIdx = body.indexOf(quote === 0x22 ? '"' : "'", pos + 1);
    return closeIdx < 0 ? -1 : closeIdx + 1;
  }
  const valueStart = pos;
  while (pos < body.length && isUnquotedAttrChar(body.charCodeAt(pos))) pos += 1;
  return pos > valueStart ? pos : -1;
}
function findSingleLineHtmlTagEnd(body: string, isClosing: boolean): number {
  let pos = isClosing ? 2 : 1;
  if (pos >= body.length || !isAsciiAlpha(body.charCodeAt(pos))) return -1;
  pos += 1;
  while (pos < body.length && isTagNameChar(body.charCodeAt(pos))) pos += 1;
  if (isClosing) {
    pos = skipHorizontalWs(body, pos);
    return body.charCodeAt(pos) === 0x3e ? pos + 1 : -1;
  }
  while (pos < body.length) {
    const afterWs = skipHorizontalWs(body, pos);
    const ch = body.charCodeAt(afterWs);
    if (ch === 0x3e) return afterWs + 1;
    if (ch === 0x2f) return body.charCodeAt(afterWs + 1) === 0x3e ? afterWs + 2 : -1;
    if (afterWs === pos) return -1;
    pos = readHtmlAttributeEnd(body, afterWs);
    if (pos < 0) return -1;
  }
  return -1;
}
function inspectInlineOrType7HtmlLine(line: string, body: string, isClosing: boolean): RawHtmlStart {
  if (hasUnclosedInlineComment(line)) return RAW_HTML_BAIL;
  const tagEnd = findSingleLineHtmlTagEnd(body, isClosing);
  if (tagEnd < 0) return RAW_HTML_BAIL;
  // Lone complete non-Type-1/6 tags act as CommonMark Type 7 blocks (protected until blank line);
  // tags followed by inline text on the same line remain ordinary paragraph content.
  return body.slice(tagEnd).trim().length === 0 ? RAW_HTML_TYPE6 : RAW_HTML_NONE;
}
function inspectTopLevelHtmlLine(line: string): RawHtmlStart {
  if (!/^ {0,3}</.test(line)) return RAW_HTML_NONE;
  const body = line.trimStart();
  if (body.startsWith("<!--")) return RAW_HTML_NONE;
  if (body.startsWith("<?")) return body.includes("?>") ? RAW_HTML_CLOSED : RAW_HTML_BAIL;
  if (body.startsWith("<![CDATA[")) return body.includes("]]>") ? RAW_HTML_CLOSED : RAW_HTML_BAIL;
  if (HTML_DECL_OPEN_RE.test(body)) return body.includes(">") ? RAW_HTML_CLOSED : RAW_HTML_BAIL;
  const type1Tag = HTML_TYPE1_OPEN_RE.exec(body)?.[1]?.toLowerCase() as RawHtmlType1Tag | undefined;
  if (type1Tag !== undefined) {
    return body.toLowerCase().includes(`</${type1Tag}>`) ? RAW_HTML_CLOSED : { kind: "type1", tag: type1Tag };
  }
  const closeTag = HTML_CLOSE_TAG_RE.exec(body)?.[1]?.toLowerCase();
  if (closeTag !== undefined) {
    return HTML_TYPE6_TAGS.has(closeTag) ? RAW_HTML_TYPE6 : inspectInlineOrType7HtmlLine(line, body, true);
  }
  const openTag = HTML_TAG_OPEN_RE.exec(body)?.[1]?.toLowerCase();
  if (openTag === undefined) return RAW_HTML_NONE;
  return HTML_TYPE6_TAGS.has(openTag) ? RAW_HTML_TYPE6 : inspectInlineOrType7HtmlLine(line, body, false);
}

function advanceLineBlockState(state: BlockScanState, line: string): LineBlockStep {
  if (state.fenceChar !== null) {
    const closed = isFenceCloseLine(line, state.fenceChar, state.fenceLen);
    return { state: closed ? EMPTY_BLOCK_STATE : state, protectedLine: true, blockSyntaxLine: true, blockClosedLine: closed, bail: false };
  }
  if (state.inComment) {
    const inComment = scanCommentState(line, true);
    return { state: inComment ? state : EMPTY_BLOCK_STATE, protectedLine: true, blockSyntaxLine: true, blockClosedLine: !inComment, bail: false };
  }
  if (state.rawHtmlTag !== null) {
    const closed = line.toLowerCase().includes(`</${state.rawHtmlTag}>`);
    return { state: closed ? EMPTY_BLOCK_STATE : state, protectedLine: true, blockSyntaxLine: true, blockClosedLine: closed, bail: false };
  }
  if (state.inType6Html) {
    if (!isBlankLine(line)) return { state, protectedLine: true, blockSyntaxLine: true, blockClosedLine: false, bail: false };
    return { state: EMPTY_BLOCK_STATE, protectedLine: false, blockSyntaxLine: false, blockClosedLine: true, bail: false };
  }
  const fence = matchFenceOpen(line);
  if (fence !== null) {
    return { state: { ...EMPTY_BLOCK_STATE, fenceChar: fence.char, fenceLen: fence.len }, protectedLine: true, blockSyntaxLine: true, blockClosedLine: false, bail: false };
  }
  if (COMMENT_START_RE.test(line)) {
    const inComment = scanCommentState(line, false);
    return { state: inComment ? { ...EMPTY_BLOCK_STATE, inComment: true } : EMPTY_BLOCK_STATE, protectedLine: true, blockSyntaxLine: true, blockClosedLine: !inComment, bail: false };
  }
  const raw = inspectTopLevelHtmlLine(line);
  if (raw.kind === "bail" || (raw.kind === "none" && hasUnclosedInlineComment(line))) {
    return { state, protectedLine: true, blockSyntaxLine: true, blockClosedLine: false, bail: true };
  }
  if (raw.kind === "closed") return { state, protectedLine: true, blockSyntaxLine: true, blockClosedLine: true, bail: false };
  if (raw.kind === "type1") {
    return { state: { ...EMPTY_BLOCK_STATE, rawHtmlTag: raw.tag }, protectedLine: true, blockSyntaxLine: true, blockClosedLine: false, bail: false };
  }
  if (raw.kind === "type6") {
    return { state: { ...EMPTY_BLOCK_STATE, inType6Html: true }, protectedLine: true, blockSyntaxLine: true, blockClosedLine: false, bail: false };
  }
  return { state, protectedLine: PROTECTED_LINE_RE.test(line), blockSyntaxLine: false, blockClosedLine: false, bail: false };
}

const SAFE_BREAK: BreakDecision = { nextTableState: "none", isSafe: true };
const UNSAFE_BREAK: BreakDecision = { nextTableState: "none", isSafe: false };

function evaluateBreakBoundary(
  body: string, nextPos: number, currentLine: string, tableState: TableScanState, directSafe: boolean,
): BreakDecision {
  const next = nextPos < body.length ? readLine(body, nextPos) : null;
  const nextLine = next?.line ?? null;
  if (nextLine === null || isBlankLine(nextLine)) return SAFE_BREAK;
  if (PROTECTED_LINE_RE.test(nextLine)) return UNSAFE_BREAK;
  if (directSafe || TOP_LEVEL_ATX_HEADING_RE.test(nextLine) || matchFenceOpen(nextLine) !== null || COMMENT_START_RE.test(nextLine)) return SAFE_BREAK;
  if (tableState !== "none") return { nextTableState: "body", isSafe: false };
  if (!THEMATIC_BREAK_RE.test(currentLine.trim()) && isSetextUnderline(nextLine)) return UNSAFE_BREAK;
  if (next !== null && next.nlIdx >= 0) {
    const afterNext = readLine(body, next.nextPos).line;
    if (!isBlankLine(afterNext) && isSetextUnderline(afterNext)) return UNSAFE_BREAK;
  }
  if (currentLine.includes("|") && isGfmTableDelimiter(nextLine)) return { nextTableState: "header", isSafe: false };
  return UNSAFE_BREAK;
}

function pickSplitAt(state: ChunkBreakState): number {
  const blank = state.lastSafeBlankBreak;
  if (blank > state.chunkStart && blank - state.chunkStart >= Math.floor(state.targetChars * 0.5)) return blank;
  return state.lastSafeBreak > state.chunkStart ? state.lastSafeBreak : -1;
}

function flushBreakAtTarget(state: ChunkBreakState, nextPos: number): void {
  if (nextPos - state.chunkStart < state.targetChars) return;
  const splitAt = pickSplitAt(state);
  if (splitAt <= state.chunkStart) return;
  state.ranges.push({ start: state.bodyStart + state.chunkStart, end: state.bodyStart + splitAt });
  state.chunkStart = splitAt; state.lastSafeBreak = -1; state.lastSafeBlankBreak = -1;
}

function recordSafeLineBreak(state: ChunkBreakState, nextPos: number, isCleanBlank: boolean, isSafe: boolean): void {
  if (state.lastSafeBreak > state.chunkStart && nextPos - state.lastSafeBreak >= state.targetChars) {
    flushBreakAtTarget(state, nextPos);
  }
  if (isSafe) {
    state.lastSafeBreak = nextPos;
    if (isCleanBlank) state.lastSafeBlankBreak = nextPos;
  }
  flushBreakAtTarget(state, nextPos);
}

function finalizeRanges(state: ChunkBreakState, bodyLength: number): MarkdownChunkRange[] | null {
  if (state.ranges.length === 0) return null;
  if (state.chunkStart < bodyLength) state.ranges.push({ start: state.bodyStart + state.chunkStart, end: state.bodyStart + bodyLength });
  return state.ranges.length >= 2 ? state.ranges : null;
}

function isBlankLineAfter(source: string, newlinePos: number): boolean {
  let pos = newlinePos + 1;
  if (source.charCodeAt(newlinePos) === 0x0d && source.charCodeAt(pos) === 0x0a) pos += 1;
  while (pos < source.length) {
    const code = source.charCodeAt(pos);
    if (code === 0x20 || code === 0x09) { pos += 1; continue; }
    return code === 0x0a || code === 0x0d;
  }
  return true;
}

/** Strictly O(N) linear detector for candidate CommonMark link reference definitions. */
export function hasCandidateLinkRefDef(body: string): boolean {
  if (!body.includes("[") || !body.includes("]:")) return false;
  let searchFrom = 0;
  for (;;) {
    const open = body.indexOf("[", searchFrom);
    if (open < 0) return false;
    let cursor = open + 1;
    let labelChars = 0;
    let hasNonSpace = false;
    while (cursor < body.length && labelChars <= MAX_LINK_LABEL_CHARS) {
      const code = body.charCodeAt(cursor);
      if (code === 0x5c && cursor + 1 < body.length) {
        const nextCode = body.charCodeAt(cursor + 1);
        if (nextCode !== 0x0a && nextCode !== 0x0d) { labelChars += 2; cursor += 2; hasNonSpace = true; continue; }
      }
      if (code === 0x5b) break;
      if (code === 0x5d) {
        if (body.charCodeAt(cursor + 1) === 0x3a && hasNonSpace) return true;
        break;
      }
      if (code === 0x0a || code === 0x0d) {
        if (isBlankLineAfter(body, cursor)) break;
      } else if (code !== 0x20 && code !== 0x09) {
        hasNonSpace = true;
      }
      labelChars += 1;
      cursor += 1;
    }
    searchFrom = open + 1;
  }
}

type DefLineOutcome = "none" | "def" | "bail";

function isLinkRefSpace(ch: string | undefined): boolean { return ch === " " || ch === "\t"; }

function isValidLinkRefDestinationAndTitle(rest: string): boolean {
  let pos = 0;
  if (rest[pos] === "<") {
    pos += 1;
    let closed = false;
    while (pos < rest.length) {
      const ch = rest[pos];
      if (ch === "\\") { pos += 2; continue; }
      if (ch === "<") return false;
      if (ch === ">") { closed = true; pos += 1; break; }
      pos += 1;
    }
    if (!closed) return false;
  } else {
    let depth = 0;
    let consumed = 0;
    while (pos < rest.length) {
      const code = rest.charCodeAt(pos);
      if (isLinkRefSpace(rest[pos])) break;
      if (code < 0x20 || code === 0x7f) return false;
      const ch = rest[pos];
      if (ch === "\\") {
        if (pos + 1 >= rest.length) return false;
        pos += 2; consumed += 2; continue;
      }
      if (ch === "(") depth += 1;
      else if (ch === ")") { if (depth === 0) return false; depth -= 1; }
      pos += 1; consumed += 1;
    }
    if (consumed === 0 || depth !== 0) return false;
  }
  if (pos < rest.length && !isLinkRefSpace(rest[pos])) return false;
  while (isLinkRefSpace(rest[pos])) pos += 1;
  if (pos >= rest.length) return true;
  const open = rest[pos];
  const close = open === "(" ? ")" : open;
  if (open !== '"' && open !== "'" && open !== "(") return false;
  pos += 1;
  while (pos < rest.length) {
    const ch = rest[pos];
    if (ch === "\\") { pos += 2; continue; }
    if (open === "(" && ch === "(") return false;
    if (ch === close) {
      pos += 1;
      while (isLinkRefSpace(rest[pos])) pos += 1;
      return pos === rest.length;
    }
    pos += 1;
  }
  return false;
}

function inspectDefLine(
  body: string, line: string, lineStart: number, nextPos: number, bodyStart: number,
  prevLineAllowsDef: boolean, prevLineWasDef: boolean,
  rawLabelById: Map<string, string>, defs: LinkRefDefinitionLocation[],
): DefLineOutcome {
  if (!line.includes("]:")) {
    return prevLineWasDef && TITLE_ONLY_LINE_RE.test(line.trim()) ? "bail" : "none";
  }
  const match = LINK_REF_PREFIX_RE.exec(line);
  const rawLabel = match?.[1];
  const rest = match?.[2];
  if (
    rawLabel === undefined || rest === undefined || rawLabel.length > MAX_LINK_LABEL_CHARS ||
    rawLabel.startsWith("^") || rawLabel.includes("[") || rawLabel.includes("\\") || !prevLineAllowsDef
  ) return "bail";
  if (!isValidLinkRefDestinationAndTitle(rest)) return "bail";
  if (nextPos < body.length && TITLE_ONLY_LINE_RE.test(readLine(body, nextPos).line.trim())) return "bail";
  const id = normalizeLinkRefIdentifier(rawLabel);
  if (!rawLabelById.has(id)) rawLabelById.set(id, rawLabel);
  defs.push({ id, start: bodyStart + lineStart });
  return "def";
}

function scanBodyForChunks(body: string, bodyStart: number, collectLinkRefs: boolean): BodyScanResult | null {
  const breakState = createChunkBreakState(bodyStart, collectLinkRefs ? 32 * 1024 : HEADING_SPLIT_TARGET_CHARS);
  const defs: LinkRefDefinitionLocation[] = [];
  const rawLabelById = new Map<string, string>();
  let blockState: BlockScanState = EMPTY_BLOCK_STATE;
  let tableState: TableScanState = "none";
  let prevLineAllowsDef = true;
  let prevLineWasDef = false;

  for (let lineStart = 0; lineStart < body.length; ) {
    const { nlIdx, nextPos, line } = readLine(body, lineStart);
    const step = advanceLineBlockState(blockState, line);
    if (step.bail) return null;
    blockState = step.state;
    let isDefLine = false;
    if (collectLinkRefs && !step.blockSyntaxLine) {
      const outcome = inspectDefLine(body, line, lineStart, nextPos, bodyStart, prevLineAllowsDef, prevLineWasDef, rawLabelById, defs);
      if (outcome === "bail") return null;
      isDefLine = outcome === "def";
    }
    const blockOpen = isOpenBlockState(blockState);
    if (blockOpen) tableState = "none";
    else if (nextPos < body.length) {
      const isBlank = !step.blockSyntaxLine && isBlankLine(line);
      const isContinuation = !step.blockSyntaxLine && !isDefLine && step.protectedLine && !isBlank;
      if (isContinuation && !step.blockClosedLine) tableState = "none";
      else if (isDefLine) {
        tableState = "none";
        recordSafeLineBreak(breakState, nextPos, false, true);
      } else {
        const directSafe = isBlank || TOP_LEVEL_ATX_HEADING_RE.test(line) || step.blockClosedLine;
        const decision = evaluateBreakBoundary(body, nextPos, line, tableState, directSafe);
        tableState = decision.nextTableState;
        recordSafeLineBreak(breakState, nextPos, isBlank, decision.isSafe);
      }
    }
    if (nextPos >= body.length && breakState.ranges.length === 0) {
      flushBreakAtTarget(breakState, nextPos);
    }
    prevLineWasDef = isDefLine;
    prevLineAllowsDef = isDefLine || isBlankLine(line) || step.blockClosedLine || TOP_LEVEL_ATX_HEADING_RE.test(line);
    if (nlIdx < 0) break;
    lineStart = nextPos;
  }
  const ranges = finalizeRanges(breakState, body.length);
  if (!ranges) return null;
  return { ranges, linkRefs: rawLabelById.size > 0 ? { rawLabelById, defs } : null };
}

/**
 * Splits oversized Markdown (> 128 KiB) lacking top-level heading split points into ~64 KiB
 * ranges after stripping any leading YAML frontmatter. Closed HTML comment blocks and CommonMark
 * Type 1/Type 6 raw HTML blocks are protected without disabling later safe splits; rare unclosed
 * declarations, link reference definitions, or single-line documents return `null`.
 */
export function splitOversizedMarkdownForParse(markdown: string): MarkdownChunkRange[] | null {
  if (markdown.length <= LARGE_STRUCTURED_MARKDOWN_MIN_CHARS) return null;
  const bodyStart = findFrontmatterBodyStart(markdown);
  const body = bodyStart > 0 ? markdown.slice(bodyStart) : markdown;
  if (hasCandidateLinkRefDef(body)) return null;
  if (bodyStart > 0) {
    const headingSplits = splitLargeMarkdownAtTopLevelHeadings(body);
    if (headingSplits) return headingSplits.map((r) => ({ start: bodyStart + r.start, end: bodyStart + r.end }));
  }
  if (body.indexOf("\n") < 0) return null;
  return scanBodyForChunks(body, bodyStart, false)?.ranges ?? null;
}

/**
 * Splits structured Markdown > 128 KiB at blank-line-preceded column-0 ATX headings outside
 * fenced code blocks and HTML comments into ~64 KiB chunks.
 */
export function splitLargeMarkdownAtTopLevelHeadings(markdown: string): MarkdownChunkRange[] | null {
  if (markdown.length <= LARGE_STRUCTURED_MARKDOWN_MIN_CHARS) return null;
  if (FRONTMATTER_START_RE.test(markdown) || hasCandidateLinkRefDef(markdown)) return null;
  const ranges: MarkdownChunkRange[] = [];
  let chunkStart = 0;
  let blockState: BlockScanState = EMPTY_BLOCK_STATE;
  let prevLineBlank = true;
  for (let lineStart = 0; lineStart < markdown.length; ) {
    const { nlIdx, nextPos, line } = readLine(markdown, lineStart);
    const step = advanceLineBlockState(blockState, line);
    if (step.bail) return null;
    blockState = step.state;
    const blockOpen = isOpenBlockState(blockState);
    if (blockOpen || step.blockSyntaxLine) {
      prevLineBlank = false;
    } else if (isBlankLine(line)) {
      prevLineBlank = true;
    } else if (step.protectedLine) {
      prevLineBlank = false;
    } else {
      if (prevLineBlank && lineStart - chunkStart >= HEADING_SPLIT_TARGET_CHARS && TOP_LEVEL_ATX_HEADING_RE.test(line)) {
        ranges.push({ start: chunkStart, end: lineStart });
        chunkStart = lineStart;
      }
      prevLineBlank = false;
    }
    if (nlIdx < 0) break;
    lineStart = nextPos;
  }
  if (ranges.length === 0) return null;
  ranges.push({ start: chunkStart, end: markdown.length });
  return ranges;
}

function planOversizedMarkdownWithLinkRefs(markdown: string): BoundedMarkdownPlan | null {
  if (markdown.length <= LARGE_STRUCTURED_MARKDOWN_MIN_CHARS) return null;
  const bodyStart = findFrontmatterBodyStart(markdown);
  const body = bodyStart > 0 ? markdown.slice(bodyStart) : markdown;
  if (body.indexOf("\n") < 0) return null;
  const scan = scanBodyForChunks(body, bodyStart, true);
  return scan === null ? null : { ranges: scan.ranges, linkRefs: scan.linkRefs };
}

/**
 * Resolves bounded ~64 KiB parse ranges (plus an optional global link-reference definition index
 * when oversized documents define single-line top-level `[label]: url`). Rare multiline,
 * blockquote/list-nested link-reference definitions or footnotes bail out (`null`).
 */
export function resolveBoundedMarkdownPlan(markdown: string): BoundedMarkdownPlan | null {
  const headingRanges = splitLargeMarkdownAtTopLevelHeadings(markdown);
  if (headingRanges) return { ranges: headingRanges, linkRefs: null };
  const simpleRanges = splitOversizedMarkdownForParse(markdown);
  if (simpleRanges) return { ranges: simpleRanges, linkRefs: null };
  return planOversizedMarkdownWithLinkRefs(markdown);
}

/**
 * Builds compact `[rawLabel]: #` stubs for remote link-reference labels used inside `chunkText`.
 */
export function buildLinkRefStubSuffix(
  chunkText: string, rawLabelById: ReadonlyMap<string, string>, localDefIds: ReadonlySet<string>,
): string {
  if (rawLabelById.size === 0 || !chunkText.includes("[")) return "";
  const emitted = new Set<string>();
  const stubLines: string[] = [];
  let openIdx = -1;
  for (let i = 0; i < chunkText.length; i += 1) {
    const code = chunkText.charCodeAt(i);
    if (code === 0x5c) { i += 1; continue; }
    if (code === 0x5b) { openIdx = i; continue; }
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
