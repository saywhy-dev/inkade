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

const PURE_HTML_COMMENT_RE = /^\s*<!--[\s\S]*?-->\s*$/;

function collectTextSpans(
  node: Nodes,
  out: Array<{ readonly startOffset: number; readonly endOffset: number }>,
  includeHtmlComments: boolean,
): void {
  if (node.type === "code" || node.type === "inlineCode" || node.type === "yaml") {
    return;
  }
  if (node.type === "html") {
    if (!includeHtmlComments && PURE_HTML_COMMENT_RE.test(node.value)) {
      return;
    }
    const startOffset = node.position?.start?.offset;
    const endOffset = node.position?.end?.offset;
    if (typeof startOffset === "number" && typeof endOffset === "number" && endOffset > startOffset) {
      out.push({ startOffset, endOffset });
    }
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
      collectTextSpans(child, out, includeHtmlComments);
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

function findBalancedWikiLinkClose(text: string, contentStart: number): number {
  let depth = 0;
  for (let pos = contentStart; pos < text.length; pos += 1) {
    const ch = text.charCodeAt(pos);
    if (ch === 10) return -1;
    if (ch === 91 /* [ */) {
      depth += 1;
      continue;
    }
    if (ch === 93 /* ] */) {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      if (text.charCodeAt(pos + 1) === 93 /* ] */) {
        return pos;
      }
    }
  }
  return -1;
}

/**
 * Splits a single Markdown text (or HTML) span into alternating plain text and parsed Obsidian
 * `[[...]]` tokens using balanced-bracket scanning so nested aliases like `[[A|see [note]]]` or
 * `[[A|[[B]]]]` are recognized as a single outer wikilink token.
 */
export function splitObsidianWikiLinkTokens(text: string): readonly ObsidianWikiLinkSegment[] | null {
  if (!text || !text.includes("[[")) return null;
  const segments: ObsidianWikiLinkSegment[] = [];
  let lastIndex = 0;
  let cursor = 0;
  while (cursor < text.length) {
    const openIdx = text.indexOf("[[", cursor);
    if (openIdx < 0) break;
    const nextClose = text.indexOf("]]", openIdx + 2);
    if (nextClose < 0) break;
    const nextNl = text.indexOf("\n", openIdx + 2);
    if (nextNl >= 0 && nextClose > nextNl) {
      cursor = nextNl + 1;
      continue;
    }
    const balancedCloseIdx = findBalancedWikiLinkClose(text, openIdx + 2);
    let closeIdx = balancedCloseIdx;
    if (closeIdx < 0) {
      const innerUntilNextClose = text.slice(openIdx + 2, nextClose);
      const nestedOpenIdx = innerUntilNextClose.indexOf("[[");
      const pipeIdx = innerUntilNextClose.indexOf("|");
      const hasNestedOpenBeforePipe =
        nestedOpenIdx >= 0 && (pipeIdx < 0 || nestedOpenIdx < pipeIdx);
      if (!hasNestedOpenBeforePipe) {
        closeIdx = nextClose;
      }
    }
    if (closeIdx < 0) {
      cursor = openIdx + 2;
      continue;
    }
    const isEmbed = openIdx > lastIndex && text.charCodeAt(openIdx - 1) === 33 /* ! */;
    const startOffset = isEmbed ? openIdx - 1 : openIdx;
    const endOffset = closeIdx + 2;
    const raw = text.slice(startOffset, endOffset);
    const inner = text.slice(openIdx + 2, closeIdx);
    const parsed = parseWikiLinkInner(raw, isEmbed, inner, startOffset);
    if (!parsed) {
      cursor = openIdx + 2;
      continue;
    }
    if (startOffset > lastIndex) {
      segments.push({ kind: "text", value: text.slice(lastIndex, startOffset) });
    }
    segments.push({ kind: "wikilink", link: parsed });
    lastIndex = endOffset;
    cursor = endOffset;
  }
  if (segments.length === 0) return null;
  if (lastIndex < text.length) {
    segments.push({ kind: "text", value: text.slice(lastIndex) });
  }
  return segments;
}

export interface ObsidianWikiLinkParseOptions {
  /** Include pure HTML comments (`<!-- ... -->`) in scanned spans (used for fail-closed public sanitization). */
  readonly includeHtmlComments?: boolean | undefined;
}

/**
 * Parses Obsidian `[[target#anchor|alias]]` and `![[asset]]` tokens directly from Remark AST text
 * and HTML spans while excluding code fences, inline code, YAML frontmatter, and (by default) pure
 * HTML comments.
 */
export function parseObsidianWikiLinks(
  markdown: string,
  options?: ObsidianWikiLinkParseOptions,
): ParsedObsidianWikiLink[] {
  if (!markdown || !markdown.includes("[[")) {
    return [];
  }

  const tree = obsidianWikiLinkProcessor.parse(markdown);
  const spans: Array<{ readonly startOffset: number; readonly endOffset: number }> = [];
  collectTextSpans(tree, spans, options?.includeHtmlComments === true);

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
  options?: ObsidianWikiLinkParseOptions,
): { readonly markdown: string; readonly rewrittenCount: number } {
  const links = parseObsidianWikiLinks(markdown, options);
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
