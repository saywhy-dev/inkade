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
  const tree = parseAst(safeMarkdown);
  const segments: string[] = [];
  collectPlainSegments(tree, segments, options, safeMarkdown);

  return finalizePlainTextSegments(segments);
}

/**
 * Extracts a concise plain-text excerpt from Markdown content (excluding code/query blocks).
 */
export function extractExcerpt(markdown: string, maxLength = 200): string {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  if (!safeMarkdown.trim()) return "";
  const tree = parseAst(safeMarkdown);
  const segments: string[] = [];
  collectPlainSegments(tree, segments, { skipCodeBlocks: true }, safeMarkdown);
  return finalizeExcerptSegments(segments, maxLength);
}

interface DocumentSignalBuffers {
  readonly plainSegments: string[];
  readonly excerptSegments: string[];
  readonly wikilinks: ExtractedWikilink[];
  readonly seenTags: Set<string>;
}

function walkNodeForDocumentSignals(
  node: Nodes,
  buffers: DocumentSignalBuffers,
  inPlainBlock: boolean,
  inLinkOrDef: boolean,
  sourceMarkdown?: string,
): void {
  if (isComparisonPrefixBlockquote(node, sourceMarkdown)) {
    const plainStart = buffers.plainSegments.length;
    const excerptStart = buffers.excerptSegments.length;
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        walkNodeForDocumentSignals(child, buffers, inPlainBlock, inLinkOrDef, sourceMarkdown);
      }
    }
    if (!inPlainBlock) {
      if (buffers.plainSegments.length > plainStart && buffers.plainSegments[plainStart] !== undefined) {
        buffers.plainSegments[plainStart] = `>${buffers.plainSegments[plainStart]}`;
      }
      if (buffers.excerptSegments.length > excerptStart && buffers.excerptSegments[excerptStart] !== undefined) {
        buffers.excerptSegments[excerptStart] = `>${buffers.excerptSegments[excerptStart]}`;
      }
    }
    return;
  }

  if (node.type === "code") {
    if (!inPlainBlock) {
      const fenceKind = classifyInkadeFenceLang(node.lang);
      if (fenceKind !== "view" && fenceKind !== "pending") {
        if (fenceKind === "artifact") {
          const payload = parseInkadeArtifactPayload(node.value ?? "");
          if (payload.title) {
            buffers.plainSegments.push(payload.title);
          }
        } else {
          const text = mdastToString(node).trim();
          if (text) buffers.plainSegments.push(text);
        }
      }
    }
    return;
  }

  if (node.type === "inlineCode") {
    if (!inPlainBlock) {
      const text = node.value.trim();
      if (text) {
        buffers.plainSegments.push(text);
        buffers.excerptSegments.push(text);
      }
    }
    return;
  }

  if (node.type === "html") {
    return;
  }

  if (node.type === "text") {
    if (!inPlainBlock) {
      const text = node.value.trim();
      if (text) {
        buffers.plainSegments.push(text);
        buffers.excerptSegments.push(text);
      }
    }
    collectWikilinksFromText(node.value, buffers.wikilinks);
    if (!inLinkOrDef) {
      collectInlineTagsFromText(node.value, buffers.seenTags);
    }
    return;
  }

  if (node.type === "heading" || node.type === "paragraph" || node.type === "tableCell") {
    if (!inPlainBlock) {
      const text = mdastToString(node).trim();
      if (text) {
        buffers.plainSegments.push(text);
        buffers.excerptSegments.push(text);
      }
    }
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        walkNodeForDocumentSignals(child, buffers, true, inLinkOrDef, sourceMarkdown);
      }
    }
    return;
  }

  const nextInLinkOrDef = inLinkOrDef || node.type === "link" || node.type === "definition";
  if ("children" in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      walkNodeForDocumentSignals(child, buffers, inPlainBlock, nextInLinkOrDef, sourceMarkdown);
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
