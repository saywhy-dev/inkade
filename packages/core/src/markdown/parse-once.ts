import GithubSlugger from "github-slugger";
import type { Nodes, Root } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import type { ExtractedWikilink, TocEntry } from "../types/index.ts";
import { parseInkadeArtifactPayload } from "./artifact.ts";
import { parseAst } from "./ast.ts";
import { classifyInkadeFenceLang } from "./fence.ts";
import { collectInlineTagsFromText, collectWikilinksFromText } from "./links.ts";
import { buildSectionIndexFromTree } from "./sections.ts";

export interface ParsedMarkdownDocument {
  readonly plainText: string;
  readonly excerpt: string;
  readonly inlineTags: readonly string[];
  readonly wikilinks: readonly ExtractedWikilink[];
  readonly sections: readonly TocEntry[];
}

function isComparisonPrefixBlockquote(node: Nodes, sourceMarkdown: string | undefined): boolean {
  if (node.type !== "blockquote" || !sourceMarkdown) return false;
  const startOffset = node.position?.start?.offset;
  if (typeof startOffset !== "number") return false;
  return sourceMarkdown.slice(startOffset, startOffset + 2) === ">=";
}

function collectPlainSegments(
  node: Nodes,
  out: string[],
  options?: { readonly skipCodeBlocks?: boolean | undefined },
  sourceMarkdown?: string,
): void {
  if (isComparisonPrefixBlockquote(node, sourceMarkdown)) {
    const startIdx = out.length;
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        collectPlainSegments(child, out, options, sourceMarkdown);
      }
    }
    if (out.length > startIdx && out[startIdx] !== undefined) {
      out[startIdx] = `>${out[startIdx]}`;
    }
    return;
  }
  if (node.type === "code") {
    const fenceKind = classifyInkadeFenceLang(node.lang);
    if (options?.skipCodeBlocks || fenceKind === "view" || fenceKind === "pending") {
      return;
    }
    if (fenceKind === "artifact") {
      const payload = parseInkadeArtifactPayload(node.value ?? "");
      if (payload.title) {
        out.push(payload.title);
      }
      return;
    }
    const text = mdastToString(node).trim();
    if (text) out.push(text);
    return;
  }
  if (node.type === "heading" || node.type === "paragraph" || node.type === "tableCell") {
    const text = mdastToString(node).trim();
    if (text) out.push(text);
    return;
  }
  if (node.type === "text" || node.type === "inlineCode") {
    const text = node.value.trim();
    if (text) out.push(text);
    return;
  }
  if ("children" in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      collectPlainSegments(child, out, options, sourceMarkdown);
    }
  }
}

/**
 * Strips raw internal `inkade://...` URI literals and unclosed trailing wiki/markdown
 * tokens when slicing text down to a human-readable excerpt budget.
 */
export function trimReadableExcerpt(text: string, maxLength = 200): string {
  const normalized = text
    .replace(/`?inkade:\/\/[^\s)\]`"'<>]+`?/gi, "")
    .replace(/(?:^|\s)>?\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, " ")
    .replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  let sliced = normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd();
  sliced = sliced
    .replace(/\[\[[^[\]]*$/, "")
    .replace(/\[[^[\]]*$/, "")
    .replace(/[`*_]+$/, "")
    .replace(/[\s:：·\-—(/（【]+$/, "")
    .trimEnd();
  if (!sliced) {
    sliced = normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd();
  }
  return `${sliced}…`;
}

const EXCERPT_SEGMENT_TERMINAL_PUNCT_RE = /[.。!！?？:：;；·•—–\-]$/;

function unwrapWikilinkDisplay(text: string): string {
  return text.replace(/\[\[([^[\]]+?)\]\]/g, (_, inner: string) => {
    const pipeIdx = inner.indexOf("|");
    if (pipeIdx >= 0) {
      return inner.slice(pipeIdx + 1).trim();
    }
    const hashIdx = inner.indexOf("#");
    return (hashIdx >= 0 ? inner.slice(0, hashIdx) : inner).trim();
  });
}

function finalizePlainTextSegments(segments: readonly string[]): string {
  return unwrapWikilinkDisplay(segments.join(" "))
    .replace(/\s+/g, " ")
    .trim();
}

function cleanExcerptSegment(segment: string): string {
  return unwrapWikilinkDisplay(segment)
    .replace(/`?inkade:\/\/[^\s)\]`"'<>]+`?/gi, "")
    .replace(/(?:^|\s)>?\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, " ")
    .replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Joins block-level excerpt segments with `" · "` whenever the preceding block lacks terminal or
 * separator punctuation (preserving heading-to-paragraph boundaries), then trims to `maxLength`
 * without leaving a dangling separator.
 */
export function finalizeExcerptSegments(
  segments: readonly string[],
  maxLength = 200,
): string {
  let joined = "";
  for (const raw of segments) {
    const segment = cleanExcerptSegment(raw);
    if (!segment) continue;
    if (!joined) {
      joined = segment;
    } else {
      const separator = EXCERPT_SEGMENT_TERMINAL_PUNCT_RE.test(joined) ? " " : " · ";
      joined = `${joined}${separator}${segment}`;
    }
    if (joined.length > maxLength) {
      break;
    }
  }
  return trimReadableExcerpt(joined, maxLength);
}

/**
 * Converts Markdown into clean plain text suitable for FTS5 indexing.
 */
export function markdownToPlainText(
  markdown: string,
  options?: { readonly skipCodeBlocks?: boolean | undefined },
): string {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  if (!safeMarkdown.trim()) return "";
  const segments: string[] = [];
  const ranges = resolveBoundedMarkdownRanges(safeMarkdown);
  if (ranges) {
    for (const range of ranges) {
      const slice = safeMarkdown.slice(range.start, range.end);
      const tree = parseAst(slice);
      collectPlainSegments(tree, segments, options, slice);
    }
    return finalizePlainTextSegments(segments);
  }
  const tree = parseAst(safeMarkdown);
  collectPlainSegments(tree, segments, options, safeMarkdown);

  return finalizePlainTextSegments(segments);
}

/**
 * Extracts a concise plain-text excerpt from Markdown content (excluding code/query blocks).
 */
export function extractExcerpt(markdown: string, maxLength = 200): string {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  if (!safeMarkdown.trim()) return "";
  const segments: string[] = [];
  const ranges = resolveBoundedMarkdownRanges(safeMarkdown);
  if (ranges) {
    for (const range of ranges) {
      const slice = safeMarkdown.slice(range.start, range.end);
      const tree = parseAst(slice);
      collectPlainSegments(tree, segments, { skipCodeBlocks: true }, slice);
      if (segments.join(" ").length > Math.max(2_048, maxLength * 8)) break;
    }
    return finalizeExcerptSegments(segments, maxLength);
  }
  const tree = parseAst(safeMarkdown);
  collectPlainSegments(tree, segments, { skipCodeBlocks: true }, safeMarkdown);
  return finalizeExcerptSegments(segments, maxLength);
}

interface DocumentSignalBuffers {
  readonly plainSegments: string[];
  readonly excerptSegments: string[];
  readonly wikilinks: ExtractedWikilink[];
  readonly seenTags: Set<string>;
}

function walkChildrenForDocumentSignals(
  node: Nodes,
  buffers: DocumentSignalBuffers,
  inPlainBlock: boolean,
  inLinkOrDef: boolean,
  sourceMarkdown?: string,
): void {
  if (!("children" in node) || !Array.isArray(node.children)) return;
  for (const child of node.children) {
    walkNodeForDocumentSignals(child, buffers, inPlainBlock, inLinkOrDef, sourceMarkdown);
  }
}

function walkComparisonBlockquote(
  node: Nodes,
  buffers: DocumentSignalBuffers,
  inPlainBlock: boolean,
  inLinkOrDef: boolean,
  sourceMarkdown?: string,
): void {
  const plainStart = buffers.plainSegments.length;
  const excerptStart = buffers.excerptSegments.length;
  walkChildrenForDocumentSignals(node, buffers, inPlainBlock, inLinkOrDef, sourceMarkdown);
  if (inPlainBlock) return;
  if (buffers.plainSegments.length > plainStart && buffers.plainSegments[plainStart] !== undefined) {
    buffers.plainSegments[plainStart] = `>${buffers.plainSegments[plainStart]}`;
  }
  if (buffers.excerptSegments.length > excerptStart && buffers.excerptSegments[excerptStart] !== undefined) {
    buffers.excerptSegments[excerptStart] = `>${buffers.excerptSegments[excerptStart]}`;
  }
}

function collectCodeNodeSignal(
  node: Extract<Nodes, { readonly type: "code" }>,
  buffers: DocumentSignalBuffers,
  inPlainBlock: boolean,
): void {
  if (inPlainBlock) return;
  const fenceKind = classifyInkadeFenceLang(node.lang);
  if (fenceKind === "view" || fenceKind === "pending") return;
  if (fenceKind === "artifact") {
    const payload = parseInkadeArtifactPayload(node.value ?? "");
    if (payload.title) buffers.plainSegments.push(payload.title);
    return;
  }
  const text = mdastToString(node).trim();
  if (text) buffers.plainSegments.push(text);
}

function collectTextSignal(
  value: string,
  buffers: DocumentSignalBuffers,
  inPlainBlock: boolean,
  inLinkOrDef: boolean,
  parseLinksAndTags: boolean,
): void {
  if (!inPlainBlock) {
    const text = value.trim();
    if (text) {
      buffers.plainSegments.push(text);
      buffers.excerptSegments.push(text);
    }
  }
  if (!parseLinksAndTags) return;
  collectWikilinksFromText(value, buffers.wikilinks);
  if (!inLinkOrDef) {
    collectInlineTagsFromText(value, buffers.seenTags);
  }
}

function walkNodeForDocumentSignals(
  node: Nodes,
  buffers: DocumentSignalBuffers,
  inPlainBlock: boolean,
  inLinkOrDef: boolean,
  sourceMarkdown?: string,
): void {
  if (isComparisonPrefixBlockquote(node, sourceMarkdown)) {
    walkComparisonBlockquote(node, buffers, inPlainBlock, inLinkOrDef, sourceMarkdown);
    return;
  }
  switch (node.type) {
    case "code":
      collectCodeNodeSignal(node, buffers, inPlainBlock);
      return;
    case "inlineCode":
      collectTextSignal(node.value, buffers, inPlainBlock, inLinkOrDef, false);
      return;
    case "html":
      return;
    case "text":
      collectTextSignal(node.value, buffers, inPlainBlock, inLinkOrDef, true);
      return;
    case "heading":
    case "paragraph":
    case "tableCell": {
      if (!inPlainBlock) {
        const text = mdastToString(node).trim();
        if (text) {
          buffers.plainSegments.push(text);
          buffers.excerptSegments.push(text);
        }
      }
      walkChildrenForDocumentSignals(node, buffers, true, inLinkOrDef, sourceMarkdown);
      return;
    }
    default: {
      const nextInLinkOrDef = inLinkOrDef || node.type === "link" || node.type === "definition";
      walkChildrenForDocumentSignals(node, buffers, inPlainBlock, nextInLinkOrDef, sourceMarkdown);
    }
  }
}

function extractSectionsFromTree(tree: Root, markdownLength: number): TocEntry[] {
  return buildSectionIndexFromTree(tree, markdownLength).map(
    ({ depth, text, slug, path, startOffset, endOffset }) => ({
      depth,
      text,
      slug,
      path,
      startOffset,
      endOffset,
    }),
  );
}

const PLAIN_PROSE_MIN_CHARS = 65_536;
const LARGE_STRUCTURED_MARKDOWN_MIN_CHARS = 128 * 1024;
const HEADING_SPLIT_TARGET_CHARS = 64 * 1024;
const PLAIN_PROSE_FORBIDDEN_RE =
  /[\r\t\u000b\u000c#$`~*_<>[\]\\|&!+=@]|^[ ]{0,3}(?:-|\d+[.)](?:[ \t]|$))|^[ ]{4}|[ ]{2,}\n|:\/\/|www\.|mailto:|xmpp:/im;
const LINK_REF_DEF_RE = /^(?:[ ]{0,3}>[ \t]?|[ ]{0,3}(?:[-+*]|\d+[.)])[ \t]+)*[ ]{0,3}\[[^\]]+\]:/m;
const MULTILINE_HTML_BLOCK_RE =
  /<!--|<!\[CDATA\[|<\?|<(?:pre|script|style|textarea)(?:[\s>/]|$)/i;
const FRONTMATTER_START_RE = /^---(?:\r?\n|$)/;
const TOP_LEVEL_ATX_HEADING_RE = /^#{1,6}[ \t]/;
const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;

export interface MarkdownChunkRange {
  readonly start: number;
  readonly end: number;
}

function findFrontmatterBodyStart(markdown: string): number {
  if (!FRONTMATTER_START_RE.test(markdown)) return 0;
  const firstNl = markdown.indexOf("\n");
  if (firstNl < 0) return 0;
  let pos = firstNl + 1;
  while (pos < markdown.length) {
    const nl = markdown.indexOf("\n", pos);
    const lineEnd = nl >= 0 ? nl : markdown.length;
    const rawLine = markdown.slice(pos, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "---" || line === "...") {
      return nl >= 0 ? nl + 1 : markdown.length;
    }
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
  // Fall back to a whitespace boundary before hard-cutting so identifiers spanning ~64 KiB stay intact.
  const spaceIdx = markdown.lastIndexOf(" ", hardEnd);
  const tabIdx = markdown.lastIndexOf("\t", hardEnd);
  const wsIdx = Math.max(spaceIdx, tabIdx);
  if (wsIdx >= start) return wsIdx + 1;
  let safeEnd = hardEnd;
  const lastCode = markdown.charCodeAt(safeEnd - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    safeEnd -= 1;
  }
  return Math.max(start + 1, safeEnd);
}

interface FenceState {
  readonly char: string | null;
  readonly len: number;
  readonly bqDepth: number;
}

const EMPTY_FENCE_STATE: FenceState = { char: null, len: 0, bqDepth: 0 };

function stripBlockquotePrefix(line: string): { readonly depth: number; readonly content: string } {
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
      if (pos < line.length && line.charCodeAt(pos) === 0x20) {
        pos += 1;
      }
      continue;
    }
    break;
  }
  return { depth, content: line.slice(pos) };
}

function advanceFenceState(line: string, state: FenceState): FenceState {
  const { depth, content } = stripBlockquotePrefix(line);
  if (state.char !== null) {
    if (state.bqDepth > 0 && depth < state.bqDepth) {
      return advanceFenceState(line, EMPTY_FENCE_STATE);
    }
    if (depth !== state.bqDepth) {
      return state;
    }
    const trimmedEnd = content.replace(/[ \t]+$/, "");
    let leadSpaces = 0;
    while (leadSpaces < 3 && trimmedEnd.charCodeAt(leadSpaces) === 0x20) {
      leadSpaces += 1;
    }
    const rest = trimmedEnd.slice(leadSpaces);
    if (
      rest.length >= state.len &&
      rest[0] === state.char &&
      [...rest].every((ch) => ch === state.char)
    ) {
      return EMPTY_FENCE_STATE;
    }
    return state;
  }
  const fenceMatch = FENCE_OPEN_RE.exec(content);
  if (fenceMatch && fenceMatch[1] !== undefined) {
    const marker = fenceMatch[1];
    const info = fenceMatch[2] === undefined ? "" : fenceMatch[2];
    const ch = marker[0];
    if (ch !== undefined && (ch !== "`" || !info.includes("`"))) {
      return { char: ch, len: marker.length, bqDepth: depth };
    }
  }
  return state;
}

/**
 * Splits oversized Markdown (> 128 KiB) lacking top-level heading split points into ~64 KiB
 * ranges after stripping any leading YAML frontmatter, keeping remark AST memory bounded.
 * Bails out on reference link definitions or multi-line HTML blocks, and never splits inside
 * fenced code blocks.
 */
export function splitOversizedMarkdownForParse(markdown: string): MarkdownChunkRange[] | null {
  if (markdown.length <= LARGE_STRUCTURED_MARKDOWN_MIN_CHARS) return null;
  const bodyStart = findFrontmatterBodyStart(markdown);
  const body = bodyStart > 0 ? markdown.slice(bodyStart) : markdown;
  if (LINK_REF_DEF_RE.test(body) || MULTILINE_HTML_BLOCK_RE.test(body)) return null;
  const headingSplits = bodyStart > 0 ? splitLargeMarkdownAtTopLevelHeadings(body) : null;
  if (headingSplits) {
    return headingSplits.map((r) => ({ start: bodyStart + r.start, end: bodyStart + r.end }));
  }

  // Keep oversized single-line documents bounded when they cannot contain fenced blocks.
  if (body.indexOf("\n") < 0) {
    if (FENCE_OPEN_RE.test(body)) return null;
    const singleLineRanges: MarkdownChunkRange[] = [];
    let cursor = bodyStart;
    while (cursor < markdown.length) {
      const end = findSafeLineChunkEnd(markdown, cursor, HEADING_SPLIT_TARGET_CHARS);
      if (end > cursor) singleLineRanges.push({ start: cursor, end });
      if (end <= cursor) break;
      cursor = end;
    }
    return singleLineRanges.length >= 2 ? singleLineRanges : null;
  }

  const ranges: MarkdownChunkRange[] = [];
  let chunkStart = 0;
  let fence: FenceState = EMPTY_FENCE_STATE;
  let lastSafeBreak = -1;
  let lastSafeBlankBreak = -1;
  let lineStart = 0;

  while (lineStart < body.length) {
    const nlIdx = body.indexOf("\n", lineStart);
    const lineEnd = nlIdx >= 0 ? nlIdx : body.length;
    const nextPos = nlIdx >= 0 ? nlIdx + 1 : body.length;
    const rawLine = body.slice(lineStart, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const wasInFence = fence.char !== null;
    fence = advanceFenceState(line, fence);
    const isLineBlank = !wasInFence && fence.char === null && line.trim().length === 0;

    if (fence.char === null && nextPos < body.length) {
      lastSafeBreak = nextPos;
      if (isLineBlank) {
        lastSafeBlankBreak = nextPos;
      }
      if (nextPos - chunkStart >= HEADING_SPLIT_TARGET_CHARS) {
        const splitAt =
          lastSafeBlankBreak > chunkStart &&
          lastSafeBlankBreak - chunkStart >= Math.floor(HEADING_SPLIT_TARGET_CHARS * 0.5)
            ? lastSafeBlankBreak
            : lastSafeBreak;
        ranges.push({ start: bodyStart + chunkStart, end: bodyStart + splitAt });
        chunkStart = splitAt;
        lastSafeBreak = -1;
        lastSafeBlankBreak = -1;
      }
    }

    if (nlIdx < 0) break;
    lineStart = nlIdx + 1;
  }

  if (ranges.length === 0) return null;
  if (chunkStart < body.length) {
    ranges.push({ start: bodyStart + chunkStart, end: bodyStart + body.length });
  }
  return ranges.length >= 2 ? ranges : null;
}

function resolveBoundedMarkdownRanges(markdown: string): MarkdownChunkRange[] | null {
  return (
    splitLargeMarkdownAtTopLevelHeadings(markdown) ??
    splitOversizedMarkdownForParse(markdown)
  );
}

/**
 * Conservatively detects oversized plain-prose Markdown (> 64 KiB) that contains zero syntax
 * characters or block constructs capable of changing remark/GFM/wikilink/tag/excerpt output.
 */
export function isPlainProseWithoutMarkdownSyntax(markdown: string): boolean {
  if (markdown.length <= PLAIN_PROSE_MIN_CHARS) return false;
  return !PLAIN_PROSE_FORBIDDEN_RE.test(markdown);
}

/**
 * Splits structured Markdown > 128 KiB at blank-line-preceded column-0 ATX headings outside
 * fenced code blocks into ~64 KiB chunks. Returns `null` when frontmatter, reference link
 * definitions, multi-line HTML blocks, or lack of split points require a full-document parse.
 */
export function splitLargeMarkdownAtTopLevelHeadings(
  markdown: string,
): MarkdownChunkRange[] | null {
  if (markdown.length <= LARGE_STRUCTURED_MARKDOWN_MIN_CHARS) return null;
  if (FRONTMATTER_START_RE.test(markdown)) return null;
  if (LINK_REF_DEF_RE.test(markdown)) return null;
  if (MULTILINE_HTML_BLOCK_RE.test(markdown)) return null;

  const ranges: MarkdownChunkRange[] = [];
  let chunkStart = 0;
  let fence: FenceState = EMPTY_FENCE_STATE;
  let prevLineBlank = true;
  let lineStart = 0;

  while (lineStart < markdown.length) {
    const nlIdx = markdown.indexOf("\n", lineStart);
    const lineEnd = nlIdx >= 0 ? nlIdx : markdown.length;
    const rawLine = markdown.slice(lineStart, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const wasInFence = fence.char !== null;
    fence = advanceFenceState(line, fence);

    if (wasInFence || fence.char !== null) {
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
      prevLineBlank = line.trim().length === 0;
    }

    if (nlIdx < 0) break;
    lineStart = nlIdx + 1;
  }

  if (ranges.length === 0) return null;
  ranges.push({ start: chunkStart, end: markdown.length });
  return ranges;
}

function extractPlainProseExcerptSegments(markdown: string, maxLength: number): string[] {
  const scanBudget = Math.max(2_048, maxLength * 8);
  const sepRe = /\n[ \t]*\n+/g;
  const segments: string[] = [];
  let accumulated = 0;
  let cursor = 0;

  while (cursor < markdown.length && accumulated <= scanBudget) {
    sepRe.lastIndex = cursor;
    const match = sepRe.exec(markdown);
    const segEnd = match ? match.index : markdown.length;
    const rawSeg = markdown.slice(cursor, segEnd);
    cursor = match ? match.index + match[0].length : markdown.length;

    const candidate =
      rawSeg.length > scanBudget ? rawSeg.slice(0, scanBudget) : rawSeg;
    const cleaned = candidate.replace(/\s+/g, " ").trim();
    if (rawSeg.length > scanBudget && cleaned.length <= maxLength) {
      const fullCleaned = rawSeg.replace(/\s+/g, " ").trim();
      if (fullCleaned) {
        segments.push(fullCleaned);
        accumulated += fullCleaned.length + 3;
      }
    } else if (cleaned) {
      segments.push(cleaned);
      accumulated += cleaned.length + 3;
    }

    if (!match) break;
  }
  return segments;
}

function parsePlainProseDocument(
  markdown: string,
  maxLength: number,
): ParsedMarkdownDocument {
  return {
    plainText: markdown.replace(/\s+/g, " ").trim(),
    excerpt: finalizeExcerptSegments(
      extractPlainProseExcerptSegments(markdown, maxLength),
      maxLength,
    ),
    inlineTags: [],
    wikilinks: [],
    sections: [],
  };
}

function parseChunkedStructuredDocument(
  markdown: string,
  ranges: readonly MarkdownChunkRange[],
  maxLength: number,
): ParsedMarkdownDocument {
  const slugger = new GithubSlugger();
  const entries: Array<{
    depth: number;
    text: string;
    slug: string;
    path: string[];
    startOffset: number;
    endOffset: number;
  }> = [];
  const stack: Array<{ depth: number; entryIdx: number }> = [];
  const buffers: DocumentSignalBuffers = {
    plainSegments: [],
    excerptSegments: [],
    wikilinks: [],
    seenTags: new Set<string>(),
  };

  for (const range of ranges) {
    const chunkText = markdown.slice(range.start, range.end);
    const tree = parseAst(chunkText);
    for (const child of tree.children) {
      if (child.type !== "heading") continue;
      const text = mdastToString(child).trim();
      const slug = slugger.slug(text || "section");
      const posStart = child.position?.start.offset;
      const startOffset = range.start + (typeof posStart === "number" ? posStart : 0);

      while (stack.length > 0) {
        const top = stack.at(-1);
        const topEntry = top ? entries[top.entryIdx] : undefined;
        if (!topEntry || topEntry.depth < child.depth) break;
        const closed = stack.pop();
        if (closed) {
          const closedEntry = entries[closed.entryIdx];
          if (closedEntry) closedEntry.endOffset = startOffset;
        }
      }

      const top = stack.at(-1);
      const parent = top ? entries[top.entryIdx] : undefined;
      const path = parent ? [...parent.path, text] : [text];
      const entryIdx = entries.length;
      entries.push({
        depth: child.depth,
        text,
        slug,
        path,
        startOffset,
        endOffset: markdown.length,
      });
      stack.push({ depth: child.depth, entryIdx });
    }
    walkNodeForDocumentSignals(tree, buffers, false, false, chunkText);
  }

  return {
    plainText: finalizePlainTextSegments(buffers.plainSegments),
    excerpt: finalizeExcerptSegments(buffers.excerptSegments, maxLength),
    inlineTags: [...buffers.seenTags],
    wikilinks: buffers.wikilinks,
    sections: entries,
  };
}

/**
 * Parses Markdown into a single remark AST and synchronously derives plainText,
 * excerpt, inlineTags, wikilinks, and section TOC entries in one pass.
 */
export function parseDocumentOnce(
  markdown: string,
  options?: { readonly excerptMaxLength?: number | undefined },
): ParsedMarkdownDocument {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  const maxLength = options?.excerptMaxLength ?? 200;
  if (!safeMarkdown.trim()) {
    return {
      plainText: "",
      excerpt: "",
      inlineTags: [],
      wikilinks: [],
      sections: [],
    };
  }

  if (isPlainProseWithoutMarkdownSyntax(safeMarkdown)) {
    return parsePlainProseDocument(safeMarkdown, maxLength);
  }

  const chunkRanges = resolveBoundedMarkdownRanges(safeMarkdown);
  if (chunkRanges) {
    return parseChunkedStructuredDocument(safeMarkdown, chunkRanges, maxLength);
  }

  const tree = parseAst(safeMarkdown);
  const sections = extractSectionsFromTree(tree, safeMarkdown.length);
  const buffers: DocumentSignalBuffers = {
    plainSegments: [],
    excerptSegments: [],
    wikilinks: [],
    seenTags: new Set<string>(),
  };

  walkNodeForDocumentSignals(tree, buffers, false, false, safeMarkdown);

  return {
    plainText: finalizePlainTextSegments(buffers.plainSegments),
    excerpt: finalizeExcerptSegments(buffers.excerptSegments, maxLength),
    inlineTags: [...buffers.seenTags],
    wikilinks: buffers.wikilinks,
    sections,
  };
}

const RECENT_PARSE_CACHE_MAX = 4;
/** Only cache small/medium documents so multi-MiB payloads are never pinned in module memory. */
const RECENT_PARSE_CACHE_MAX_INPUT_CHARS = 64 * 1024;
const recentParseCache = new Map<string, ParsedMarkdownDocument>();

/**
 * Bounded micro-cache over `parseDocumentOnce` for small/medium write paths where service-layer
 * scope validation and repo persistence inspect the exact same Markdown payload.
 */
export function parseDocumentOnceCached(markdown: string): ParsedMarkdownDocument {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  if (!safeMarkdown.trim() || safeMarkdown.length > RECENT_PARSE_CACHE_MAX_INPUT_CHARS) {
    return parseDocumentOnce(safeMarkdown);
  }
  const cached = recentParseCache.get(safeMarkdown);
  if (cached) {
    return cached;
  }
  const parsed = parseDocumentOnce(safeMarkdown);
  if (recentParseCache.size >= RECENT_PARSE_CACHE_MAX) {
    const oldestKey = recentParseCache.keys().next().value;
    if (oldestKey !== undefined) {
      recentParseCache.delete(oldestKey);
    }
  }
  recentParseCache.set(safeMarkdown, parsed);
  return parsed;
}
