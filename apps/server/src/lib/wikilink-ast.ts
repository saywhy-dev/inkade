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
  const pattern = /(!?)\[\[([^[\]\n]+)\]\]/g;

  for (const span of spans) {
    const segment = markdown.slice(span.startOffset, span.endOffset);
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(segment)) !== null) {
      const startOffset = span.startOffset + match.index;
      const raw = match[0];
      const endOffset = startOffset + raw.length;
      const isEmbed = match[1] === "!";
      const inner = (match[2] ?? "").trim();
      const pipeIdx = inner.indexOf("|");
      const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const aliasRaw = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";
      const { target, anchor } = splitTargetAndAnchor(targetPart);
      if (!target && !anchor) continue;

      byStartOffset.set(startOffset, {
        startOffset,
        endOffset,
        isEmbed,
        target,
        anchor,
        alias: aliasRaw.length > 0 ? aliasRaw : null,
        raw,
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
