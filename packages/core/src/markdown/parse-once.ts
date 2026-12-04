import type { Nodes, Root } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import type { ExtractedWikilink, TocEntry } from "../types/index.ts";
import { INKADE_ARTIFACT_FENCE_LANG, parseInkadeArtifactPayload } from "./artifact.ts";
import { parseAst } from "./ast.ts";
import { collectInlineTagsFromText, collectWikilinksFromText } from "./links.ts";
import { INKADE_PENDING_FENCE_LANG } from "./pending.ts";
import { buildSectionIndexFromTree } from "./sections.ts";

export interface ParsedMarkdownDocument {
  readonly plainText: string;
  readonly excerpt: string;
  readonly inlineTags: readonly string[];
  readonly wikilinks: readonly ExtractedWikilink[];
  readonly sections: readonly TocEntry[];
}

function collectPlainSegments(
  node: Nodes,
  out: string[],
  options?: { readonly skipCodeBlocks?: boolean | undefined },
): void {
  if (node.type === "code") {
    const lang = (node.lang ?? "").trim().toLowerCase();
    if (
      options?.skipCodeBlocks ||
      lang === "inkade-view" ||
      lang === "inkade_view" ||
      lang === INKADE_PENDING_FENCE_LANG
    ) {
      return;
    }
    if (lang === INKADE_ARTIFACT_FENCE_LANG || lang === "inkade_artifact") {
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
      collectPlainSegments(child, out, options);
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

function finalizePlainTextSegments(segments: readonly string[]): string {
  return segments
    .join(" ")
    .replace(/\[\[([^[\]]+?)\]\]/g, (_, inner: string) => {
      const pipeIdx = inner.indexOf("|");
      if (pipeIdx >= 0) {
        return inner.slice(pipeIdx + 1).trim();
      }
      const hashIdx = inner.indexOf("#");
      return (hashIdx >= 0 ? inner.slice(0, hashIdx) : inner).trim();
    })
    .replace(/\s+/g, " ")
    .trim();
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
  collectPlainSegments(tree, segments, options);

  return finalizePlainTextSegments(segments);
}

/**
 * Extracts a concise plain-text excerpt from Markdown content (excluding code/query blocks).
 */
export function extractExcerpt(markdown: string, maxLength = 200): string {
  const plain = markdownToPlainText(markdown, { skipCodeBlocks: true });
  return trimReadableExcerpt(plain, maxLength);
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
): void {
  if (node.type === "code") {
    if (!inPlainBlock) {
      const lang = (node.lang ?? "").trim().toLowerCase();
      if (
        lang !== "inkade-view" &&
        lang !== "inkade_view" &&
        lang !== INKADE_PENDING_FENCE_LANG
      ) {
        if (lang === INKADE_ARTIFACT_FENCE_LANG || lang === "inkade_artifact") {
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
        walkNodeForDocumentSignals(child, buffers, true, inLinkOrDef);
      }
    }
    return;
  }

  const nextInLinkOrDef = inLinkOrDef || node.type === "link" || node.type === "definition";
  if ("children" in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      walkNodeForDocumentSignals(child, buffers, inPlainBlock, nextInLinkOrDef);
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

  walkNodeForDocumentSignals(tree, buffers, false, false);

  return {
    plainText: finalizePlainTextSegments(buffers.plainSegments),
    excerpt: trimReadableExcerpt(finalizePlainTextSegments(buffers.excerptSegments), maxLength),
    inlineTags: [...buffers.seenTags],
    wikilinks: buffers.wikilinks,
    sections,
  };
}

const RECENT_PARSE_CACHE_MAX = 4;
const recentParseCache = new Map<string, ParsedMarkdownDocument>();

/**
 * Bounded micro-cache over `parseDocumentOnce` for write paths where service-layer
 * scope validation and repo persistence inspect the exact same Markdown payload.
 */
export function parseDocumentOnceCached(markdown: string): ParsedMarkdownDocument {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  if (!safeMarkdown.trim()) {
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
