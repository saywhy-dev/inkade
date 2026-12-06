import type { Nodes } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

export interface ParsedObsidianWikiLink {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly isEmbed: boolean;
  readonly target: string;
  readonly anchor: string | null;
  readonly alias: string | null;
  readonly raw: string;
}

const obsidianWikiLinkProcessor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkGfm);

function splitTargetAndAnchor(rawTarget: string): {
  readonly target: string;
  readonly anchor: string | null;
} {
  const hashIdx = rawTarget.indexOf("#");
  if (hashIdx < 0) {
    return { target: rawTarget.trim(), anchor: null };
  }
  const target = rawTarget.slice(0, hashIdx).trim();
  const anchorRaw = rawTarget.slice(hashIdx + 1).trim();
  return {
    target,
    anchor: anchorRaw.length > 0 ? anchorRaw : null,
  };
}

function collectTextSpans(
  node: Nodes,
  out: Array<{ readonly startOffset: number; readonly endOffset: number }>,
): void {
  if (node.type === "code" || node.type === "inlineCode" || node.type === "html" || node.type === "yaml") {
    return;
  }
  if (node.type === "text") {
    const startOffset = node.position?.start?.offset;
    const endOffset = node.position?.end?.offset;
    if (typeof startOffset === "number" && typeof endOffset === "number" && endOffset > startOffset) {
      out.push({ startOffset, endOffset });
    }
    return;
  }
  if ("children" in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      collectTextSpans(child, out);
    }
  }
}

export type ObsidianWikiLinkSegment =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "wikilink"; readonly link: ParsedObsidianWikiLink };

function parseWikiLinkInner(
  raw: string,
  isEmbed: boolean,
  inner: string,
  startOffset: number,
): ParsedObsidianWikiLink | null {
  const trimmedInner = inner.trim();
  const pipeIdx = trimmedInner.indexOf("|");
  const targetPart = (pipeIdx >= 0 ? trimmedInner.slice(0, pipeIdx) : trimmedInner).trim();
  const aliasRaw = pipeIdx >= 0 ? trimmedInner.slice(pipeIdx + 1).trim() : "";
  const { target, anchor } = splitTargetAndAnchor(targetPart);
  if (!target && !anchor) return null;
  return {
    startOffset,
    endOffset: startOffset + raw.length,
    isEmbed,
    target,
    anchor,
    alias: aliasRaw.length > 0 ? aliasRaw : null,
    raw,
  };
}

/**
 * Splits a single Markdown text node into alternating plain text and parsed Obsidian `[[...]]` tokens.
 * Intended for Remark text visitors inside AST transforms where fenced/inline code has already been excluded.
 */
export function splitObsidianWikiLinkTokens(text: string): readonly ObsidianWikiLinkSegment[] | null {
  if (!text || !text.includes("[[")) return null;
  const pattern = /(!?)\[\[([^[\]\n]+)\]\]/g;
  const segments: ObsidianWikiLinkSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const parsed = parseWikiLinkInner(match[0], match[1] === "!", match[2] ?? "", match.index);
    if (!parsed) continue;
    if (match.index > lastIndex) {
      segments.push({ kind: "text", value: text.slice(lastIndex, match.index) });
    }
    segments.push({ kind: "wikilink", link: parsed });
    lastIndex = match.index + match[0].length;
  }
  if (segments.length === 0) return null;
  if (lastIndex < text.length) {
    segments.push({ kind: "text", value: text.slice(lastIndex) });
  }
  return segments;
}

/**
 * Parses Obsidian `[[target#anchor|alias]]` and `![[asset]]` tokens directly from Remark AST text spans
 * while excluding code fences, inline code, HTML comments, and YAML frontmatter.
 */
export function parseObsidianWikiLinks(markdown: string): ParsedObsidianWikiLink[] {
  if (!markdown || !markdown.includes("[[")) {
    return [];
  }

  const tree = obsidianWikiLinkProcessor.parse(markdown);
  const spans: Array<{ readonly startOffset: number; readonly endOffset: number }> = [];
  collectTextSpans(tree, spans);

  const byStartOffset = new Map<number, ParsedObsidianWikiLink>();

  for (const span of spans) {
    const segment = markdown.slice(span.startOffset, span.endOffset);
    const tokens = splitObsidianWikiLinkTokens(segment);
    if (!tokens) continue;
    for (const token of tokens) {
      if (token.kind !== "wikilink") continue;
      const startOffset = span.startOffset + token.link.startOffset;
      byStartOffset.set(startOffset, {
        ...token.link,
        startOffset,
        endOffset: span.startOffset + token.link.endOffset,
      });
    }
  }

  return [...byStartOffset.values()].sort((a, b) => a.startOffset - b.startOffset);
}

/**
 * Rewrites Obsidian `[[WikiLink]]` and `![[asset]]` tokens via descending-offset surgical AST edits.
 * Return `null` from `resolver` to leave a link unchanged.
 */
export function rewriteObsidianWikiLinks(
  markdown: string,
  resolver: (link: ParsedObsidianWikiLink) => string | null,
): { readonly markdown: string; readonly rewrittenCount: number } {
  const links = parseObsidianWikiLinks(markdown);
  if (links.length === 0) {
    return { markdown, rewrittenCount: 0 };
  }

  const edits: Array<{ readonly start: number; readonly end: number; readonly replacement: string }> = [];
  for (const link of links) {
    const replacement = resolver(link);
    if (replacement !== null && replacement !== link.raw) {
      edits.push({ start: link.startOffset, end: link.endOffset, replacement });
    }
  }

  if (edits.length === 0) {
    return { markdown, rewrittenCount: 0 };
  }

  edits.sort((a, b) => b.start - a.start);
  let output = markdown;
  for (const edit of edits) {
    output = `${output.slice(0, edit.start)}${edit.replacement}${output.slice(edit.end)}`;
  }
  return { markdown: output, rewrittenCount: edits.length };
}
