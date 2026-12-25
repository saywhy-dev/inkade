import {
  advanceBlockLineState,
  ANY_HTML_BLOCK_OPEN_RE,
  canLineCloseParagraphForNextDef,
  EMPTY_FENCE_STATE,
  FENCE_OPEN_RE,
  hasCandidateLinkRefDef,
  isGfmTableDelimiterLine,
  isSetextUnderlineContent,
  MAX_LINK_LABEL_CHARS,
  normalizeLinkRefIdentifier,
  peekNextLineForBreak,
  readLine,
  stripLeadingListMarkers,
  THEMATIC_BREAK_RE,
  tryScanLinkRefDefinition,
  type BlockLineStep,
  type FenceState,
  type HtmlBlockState,
} from "./split-scanners.ts";

export { normalizeLinkRefIdentifier };

const LARGE_STRUCTURED_MARKDOWN_MIN_CHARS = 128 * 1024;
const HEADING_SPLIT_TARGET_CHARS = 64 * 1024;

const FRONTMATTER_START_RE = /^---(?:\r?\n|$)/;
const TOP_LEVEL_ATX_HEADING_RE = /^#{1,6}[ \t]/;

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

type TableScanState = "none" | "header" | "body";

interface ChunkBreakState {
  chunkStart: number;
  lastSafeBreak: number;
  lastSafeBlankBreak: number;
  lastFallbackBreak: number;
  readonly bodyStart: number;
  readonly ranges: MarkdownChunkRange[];
}

interface BreakDecision {
  readonly nextTableState: TableScanState;
  readonly isSafe: boolean;
  readonly isTableRowFallback: boolean;
}

function createChunkBreakState(bodyStart: number): ChunkBreakState {
  return {
    chunkStart: 0,
    lastSafeBreak: -1,
    lastSafeBlankBreak: -1,
    lastFallbackBreak: -1,
    bodyStart,
    ranges: [],
  };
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

function evaluateBreakBoundary(
  body: string,
  nextPos: number,
  step: BlockLineStep,
  tableState: TableScanState,
): BreakDecision {
  if (
    step.wasProtected ||
    step.isBlank ||
    step.isAtxHeading ||
    step.closedSameLineHtmlBlock
  ) {
    return { nextTableState: "none", isSafe: true, isTableRowFallback: false };
  }
  const next = peekNextLineForBreak(body, nextPos);
  if (next === null || next.isBlank || next.isAtxHeading || next.isFenceOrHtml || next.bqDepth !== step.bqDepth) {
    return { nextTableState: "none", isSafe: true, isTableRowFallback: false };
  }
  if (tableState === "header") {
    return next.hasPipe
      ? { nextTableState: "body", isSafe: false, isTableRowFallback: false }
      : { nextTableState: "none", isSafe: true, isTableRowFallback: false };
  }
  if (tableState === "body") {
    return next.hasPipe
      ? { nextTableState: "body", isSafe: false, isTableRowFallback: true }
      : { nextTableState: "none", isSafe: true, isTableRowFallback: false };
  }
  if (
    !THEMATIC_BREAK_RE.test(step.strippedContent.trim()) &&
    isSetextUnderlineContent(next.strippedContent)
  ) {
    return { nextTableState: "none", isSafe: false, isTableRowFallback: false };
  }
  if (step.strippedContent.includes("|") && isGfmTableDelimiterLine(next.strippedContent)) {
    return { nextTableState: "header", isSafe: false, isTableRowFallback: false };
  }
  return { nextTableState: "none", isSafe: true, isTableRowFallback: false };
}

function pickSplitAt(state: ChunkBreakState): number {
  const hasCleanBlank =
    state.lastSafeBlankBreak > state.chunkStart &&
    state.lastSafeBlankBreak - state.chunkStart >= Math.floor(HEADING_SPLIT_TARGET_CHARS * 0.5);
  if (hasCleanBlank) return state.lastSafeBlankBreak;
  if (state.lastSafeBreak > state.chunkStart) return state.lastSafeBreak;
  return state.lastFallbackBreak;
}

function flushBreakAtTarget(state: ChunkBreakState, nextPos: number): void {
  if (nextPos - state.chunkStart < HEADING_SPLIT_TARGET_CHARS) return;
  const splitAt = pickSplitAt(state);
  if (splitAt <= state.chunkStart) return;
  state.ranges.push({ start: state.bodyStart + state.chunkStart, end: state.bodyStart + splitAt });
  state.chunkStart = splitAt;
  state.lastSafeBreak = -1;
  state.lastSafeBlankBreak = -1;
  state.lastFallbackBreak = -1;
}

function recordSafeLineBreak(
  state: ChunkBreakState,
  nextPos: number,
  isCleanBlank: boolean,
  isSafe: boolean,
  isTableRowFallback: boolean,
): void {
  if (isSafe) {
    state.lastSafeBreak = nextPos;
    if (isCleanBlank) state.lastSafeBlankBreak = nextPos;
  } else if (isTableRowFallback) {
    state.lastFallbackBreak = nextPos;
  }
  flushBreakAtTarget(state, nextPos);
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
  if (hasCandidateLinkRefDef(body)) return null;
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

  const breakState = createChunkBreakState(bodyStart);
  let fence: FenceState = EMPTY_FENCE_STATE;
  let htmlBlock: HtmlBlockState | null = null;
  let inlineHtml: HtmlBlockState | null = null;
  let tableState: TableScanState = "none";

  for (let lineStart = 0; lineStart < body.length; ) {
    const { nlIdx, nextPos, line } = readLine(body, lineStart);
    const step = advanceBlockLineState(line, fence, htmlBlock, inlineHtml);
    fence = step.fence;
    htmlBlock = step.htmlBlock;
    inlineHtml = step.inlineHtml;
    if (fence.char === null && htmlBlock === null && inlineHtml === null) {
      if (nextPos < body.length) {
        const decision = evaluateBreakBoundary(body, nextPos, step, tableState);
        tableState = decision.nextTableState;
        recordSafeLineBreak(
          breakState,
          nextPos,
          !step.wasProtected && step.isBlank,
          decision.isSafe,
          decision.isTableRowFallback,
        );
      } else if (breakState.ranges.length === 0) {
        flushBreakAtTarget(breakState, nextPos);
      }
    } else {
      tableState = "none";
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
  if (FRONTMATTER_START_RE.test(markdown) || hasCandidateLinkRefDef(markdown)) return null;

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
  const stripped = stripLeadingListMarkers(
    step.strippedContent,
    step.contentOffset,
    step.virtualLeadingSpaces,
  );
  const canStartHere = prevLineCanStartDef || step.bqDepth > prevBqDepth || stripped.listCount > 0;
  if (!stripped.indentedCode && stripped.content.startsWith("[")) {
    // GFM footnote definitions can interrupt paragraphs; always probe `[^...]` candidates.
    const isFootnoteCandidate = stripped.content.startsWith("[^");
    if (canStartHere || isFootnoteCandidate) {
      const scan = tryScanLinkRefDefinition(body, lineStart + stripped.offset, step.bqDepth);
      if (scan?.kind === "footnote") {
        return { footnoteFound: true, matchedDefEnd: -1, isBlankForNext: false, canStartNext: false };
      }
      if (canStartHere && scan?.kind === "definition") {
        if (!rawLabelById.has(scan.id)) rawLabelById.set(scan.id, scan.rawLabel);
        defs.push({ id: scan.id, start: bodyStart + lineStart + stripped.offset });
        return { footnoteFound: false, matchedDefEnd: scan.endOffset, isBlankForNext: false, canStartNext: true };
      }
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
  const breakState = createChunkBreakState(bodyStart);
  let fence: FenceState = EMPTY_FENCE_STATE;
  let htmlBlock: HtmlBlockState | null = null;
  let inlineHtml: HtmlBlockState | null = null;
  let tableState: TableScanState = "none";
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
        breakState.lastFallbackBreak = -1;
        tableState = "none";
      } else if (outcome.matchedDefEnd >= 0) {
        tableState = "none";
        recordSafeLineBreak(breakState, nextPos, false, true, false);
      } else {
        const decision = evaluateBreakBoundary(body, nextPos, step, tableState);
        tableState = decision.nextTableState;
        recordSafeLineBreak(
          breakState,
          nextPos,
          !step.wasProtected && step.isBlank,
          decision.isSafe,
          decision.isTableRowFallback,
        );
      }
    } else {
      tableState = "none";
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
