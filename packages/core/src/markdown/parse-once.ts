import GithubSlugger from "github-slugger";
import type { Nodes, Root } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import type { ExtractedWikilink, TocEntry } from "../types/index.ts";
import { parseInkadeArtifactPayload } from "./artifact.ts";
import { parseAst, parseAstWithoutFrontmatter } from "./ast.ts";
import { classifyInkadeFenceLang } from "./fence.ts";
import { collectInlineTagsFromText, collectWikilinksFromText } from "./links.ts";
import { buildSectionIndexFromTree } from "./sections.ts";
import { computeUtf8ByteLength } from "../utf8-pure.ts";
import {
  buildLinkRefStubSuffix,
  resolveBoundedMarkdownPlan,
  splitLargeMarkdownAtTopLevelHeadings,
  splitOversizedMarkdownForParse,
  type BoundedMarkdownPlan,
  type MarkdownChunkRange,
} from "./split-ranges.ts";

export {
  resolveBoundedMarkdownPlan,
  splitLargeMarkdownAtTopLevelHeadings,
  splitOversizedMarkdownForParse,
  type BoundedMarkdownPlan,
  type MarkdownChunkRange,
};

export interface ParsedMarkdownDocument {
  readonly plainText: string;
  readonly excerpt: string;
  readonly inlineTags: readonly string[];
  readonly wikilinks: readonly ExtractedWikilink[];
  readonly sections: readonly TocEntry[];
}

export class MarkdownBoundedParseLimitError extends Error {
  readonly utf8Bytes: number;
  readonly maxUnboundedBytes: number;
  readonly reason: string;
  constructor(details: { readonly utf8Bytes: number; readonly maxUnboundedBytes: number; readonly reason: string }) {
    super(
      `Unbounded Markdown parse required (${details.reason}): ${details.utf8Bytes} UTF-8 bytes exceeds limit ${details.maxUnboundedBytes}`,
    );
    this.name = "MarkdownBoundedParseLimitError";
    this.utf8Bytes = details.utf8Bytes;
    this.maxUnboundedBytes = details.maxUnboundedBytes;
    this.reason = details.reason;
  }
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

export function parseChunkSliceForPlan(
  chunkText: string,
  range: MarkdownChunkRange,
  plan: BoundedMarkdownPlan,
  defCursor: { index: number },
): Root {
  const parse = range.start > 0 ? parseAstWithoutFrontmatter : parseAst;
  const linkRefs = plan.linkRefs;
  if (linkRefs === null) {
    return parse(chunkText);
  }
  const defs = linkRefs.defs;
  while (defCursor.index < defs.length && (defs[defCursor.index]?.start ?? range.end) < range.start) {
    defCursor.index += 1;
  }
  const localDefIds = new Set<string>();
  while (defCursor.index < defs.length) {
    const def = defs[defCursor.index];
    if (!def || def.start >= range.end) break;
    localDefIds.add(def.id);
    defCursor.index += 1;
  }
  const stubSuffix = buildLinkRefStubSuffix(chunkText, linkRefs.rawLabelById, localDefIds);
  const parseInput = stubSuffix.length > 0 ? `${chunkText}${stubSuffix}` : chunkText;
  return parse(parseInput);
}

function normalizeMarkdownInput(markdown: string): string {
  if (typeof markdown !== "string") return "";
  return markdown;
}

/**
 * Converts Markdown into clean plain text suitable for FTS5 indexing.
 */
export function markdownToPlainText(
  markdown: string,
  options?: { readonly skipCodeBlocks?: boolean | undefined },
): string {
  const safeMarkdown = normalizeMarkdownInput(markdown);
  if (!safeMarkdown.trim()) return "";
  const segments: string[] = [];
  const plan = resolveBoundedMarkdownPlan(safeMarkdown);
  if (plan) {
    const defCursor = { index: 0 };
    for (const range of plan.ranges) {
      const chunkText = safeMarkdown.slice(range.start, range.end);
      if (isPlainProseWithoutMarkdownSyntax(chunkText)) {
        const plainChunk = chunkText.replace(/\s+/g, " ").trim();
        if (plainChunk) segments.push(plainChunk);
        continue;
      }
      const tree = parseChunkSliceForPlan(chunkText, range, plan, defCursor);
      collectPlainSegments(tree, segments, options, chunkText);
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
  const safeMarkdown = normalizeMarkdownInput(markdown);
  if (!safeMarkdown.trim()) return "";
  const segments: string[] = [];
  const plan = resolveBoundedMarkdownPlan(safeMarkdown);
  if (plan) {
    const defCursor = { index: 0 };
    const stopLength = Math.max(2_048, maxLength * 8);
    let accumulatedLength = 0;
    for (const range of plan.ranges) {
      const chunkText = safeMarkdown.slice(range.start, range.end);
      const startIdx = segments.length;
      if (isPlainProseWithoutMarkdownSyntax(chunkText)) {
        for (const seg of extractPlainProseExcerptSegments(chunkText, maxLength)) {
          segments.push(seg);
        }
      } else {
        const tree = parseChunkSliceForPlan(chunkText, range, plan, defCursor);
        collectPlainSegments(tree, segments, { skipCodeBlocks: true }, chunkText);
      }
      for (let i = startIdx; i < segments.length; i += 1) {
        accumulatedLength += (segments[i]?.length ?? 0) + (i > 0 ? 1 : 0);
      }
      if (accumulatedLength > stopLength) break;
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
const PLAIN_PROSE_FORBIDDEN_RE =
  /[\u0000\r\t\u000b\u000c#$`~*_<>[\]\\|&!+=@]|^[ ]{0,3}(?:-|\d+[.)](?:[ \t]|$))|^[ ]{4}|[ ]{2,}\n|:\/\/|www\.|mailto:|xmpp:/im;

/**
 * Conservatively detects oversized plain-prose Markdown (> 64 KiB) that contains zero syntax
 * characters or block constructs capable of changing remark/GFM/wikilink/tag/excerpt output.
 */
export function isPlainProseWithoutMarkdownSyntax(markdown: string): boolean {
  if (markdown.length <= PLAIN_PROSE_MIN_CHARS) return false;
  return !PLAIN_PROSE_FORBIDDEN_RE.test(markdown);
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
  plan: BoundedMarkdownPlan,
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
  const defCursor = { index: 0 };

  for (const range of plan.ranges) {
    const chunkText = markdown.slice(range.start, range.end);
    if (isPlainProseWithoutMarkdownSyntax(chunkText)) {
      const plainChunk = chunkText.replace(/\s+/g, " ").trim();
      if (plainChunk) buffers.plainSegments.push(plainChunk);
      for (const seg of extractPlainProseExcerptSegments(chunkText, maxLength)) {
        buffers.excerptSegments.push(seg);
      }
      continue;
    }
    const tree = parseChunkSliceForPlan(chunkText, range, plan, defCursor);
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

function assertChunkPlanWithinUnboundedLimit(
  markdown: string,
  chunkPlan: BoundedMarkdownPlan,
  maxUnboundedBytes: number,
): void {
  for (const range of chunkPlan.ranges) {
    // Each UTF-16 code unit encodes to at most 3 UTF-8 bytes (BMP: <=3, surrogate pairs: 2/unit).
    if ((range.end - range.start) * 3 <= maxUnboundedBytes) continue;
    const chunkText = markdown.slice(range.start, range.end);
    // Plain-prose chunks bypass remark AST construction completely.
    if (isPlainProseWithoutMarkdownSyntax(chunkText)) continue;
    const chunkUtf8Bytes = computeUtf8ByteLength(chunkText);
    if (chunkUtf8Bytes > maxUnboundedBytes) {
      throw new MarkdownBoundedParseLimitError({
        utf8Bytes: chunkUtf8Bytes,
        maxUnboundedBytes,
        reason: "chunk-exceeds-unbounded-limit",
      });
    }
  }
}

/**
 * Plan-only guard that verifies `markdown` can be parsed without exceeding `maxUnboundedBytes`
 * for either the full unsegmented document or any single chunk slice.
 */
export function assertBoundedMarkdownParseLimit(markdown: string, maxUnboundedBytes: number): void {
  const safeMarkdown = normalizeMarkdownInput(markdown);
  if (!safeMarkdown.trim()) return;
  const totalUtf8Bytes = computeUtf8ByteLength(safeMarkdown);
  if (totalUtf8Bytes <= maxUnboundedBytes) return;
  if (isPlainProseWithoutMarkdownSyntax(safeMarkdown)) return;
  const chunkPlan = resolveBoundedMarkdownPlan(safeMarkdown);
  if (chunkPlan !== null) {
    assertChunkPlanWithinUnboundedLimit(safeMarkdown, chunkPlan, maxUnboundedBytes);
    return;
  }
  throw new MarkdownBoundedParseLimitError({
    utf8Bytes: totalUtf8Bytes,
    maxUnboundedBytes,
    reason: "bounded-plan-unavailable",
  });
}

/**
 * Parses Markdown into a single remark AST and synchronously derives plainText,
 * excerpt, inlineTags, wikilinks, and section TOC entries in one pass. When
 * `maxUnboundedBytes` is set, documents that cannot be safely chunked (or contain any single
 * chunk) exceeding the UTF-8 byte ceiling fail explicitly with {@link MarkdownBoundedParseLimitError}.
 */
export function parseDocumentOnce(
  markdown: string,
  options?: { readonly excerptMaxLength?: number | undefined; readonly maxUnboundedBytes?: number | undefined },
): ParsedMarkdownDocument {
  const safeMarkdown = normalizeMarkdownInput(markdown);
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

  const chunkPlan = resolveBoundedMarkdownPlan(safeMarkdown);
  if (chunkPlan) {
    if (options?.maxUnboundedBytes !== undefined) {
      assertChunkPlanWithinUnboundedLimit(safeMarkdown, chunkPlan, options.maxUnboundedBytes);
    }
    return parseChunkedStructuredDocument(safeMarkdown, chunkPlan, maxLength);
  }

  if (options?.maxUnboundedBytes !== undefined) {
    const utf8Bytes = computeUtf8ByteLength(safeMarkdown);
    if (utf8Bytes > options.maxUnboundedBytes) {
      throw new MarkdownBoundedParseLimitError({
        utf8Bytes,
        maxUnboundedBytes: options.maxUnboundedBytes,
        reason: "bounded-plan-unavailable",
      });
    }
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
  const safeMarkdown = normalizeMarkdownInput(markdown);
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
