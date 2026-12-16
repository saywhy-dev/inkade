import {
  GFM_CALLOUT_HEADER_REGEX,
  isSafeInlineMarkdownHref,
  normalizeCalloutKind,
  parseWikilinkInner,
  safeDecodeUriComponent,
  tokenizeInlineMarkdown,
  type GfmCalloutKind,
  type ParsedWikilink,
} from "@inkade/core";

export type NativeMarkdownLinkTarget =
  | {
      readonly kind: "wikilink";
      readonly target: string;
      readonly parsed: ParsedWikilink;
    }
  | {
      readonly kind: "blockref";
      readonly refId: string;
    }
  | {
      readonly kind: "tag";
      readonly tag: string;
    }
  | {
      readonly kind: "external";
      readonly url: string;
    }
  | {
      readonly kind: "unsafe";
      readonly rawUrl: string;
    };

export type NativeInlineNode =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "code"; readonly value: string }
  | { readonly kind: "bold"; readonly children: readonly NativeInlineNode[] }
  | { readonly kind: "italic"; readonly children: readonly NativeInlineNode[] }
  | { readonly kind: "strike"; readonly children: readonly NativeInlineNode[] }
  | { readonly kind: "highlight"; readonly children: readonly NativeInlineNode[] }
  | { readonly kind: "link"; readonly label: string; readonly url: string; readonly safe: boolean }
  | { readonly kind: "wikilink"; readonly parsed: ParsedWikilink }
  | { readonly kind: "blockref"; readonly refId: string }
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "citation"; readonly index: number };

export interface NativeMarkdownListItem {
  readonly text: string;
  readonly checked: boolean | null;
  readonly ordinal?: number | undefined;
}

export type NativeMarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | {
      readonly kind: "blockquote";
      readonly text: string;
      readonly calloutKind?: GfmCalloutKind | undefined;
      readonly calloutTitle?: string | undefined;
    }
  | { readonly kind: "code"; readonly language: string; readonly code: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly NativeMarkdownListItem[] }
  | { readonly kind: "hr" };

const MAX_INLINE_DEPTH = 4;

/**
 * Classifies an activated link URL from Tier 1 (`NativeInlineMarkdown`) or Tier 2 (`NativeRichText`),
 * separating Inkade internal `wikilink:` / `blockref:` targets from safe external URLs while
 * strictly rejecting unsafe schemes (`javascript:`, `vbscript:`, `data:text/html`, protocol-relative `//`).
 */
export function classifyNativeMarkdownLink(rawUrl: string): NativeMarkdownLinkTarget {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { kind: "unsafe", rawUrl };
  }

  if (trimmed.toLowerCase().startsWith("wikilink:")) {
    const rawTarget = safeDecodeUriComponent(trimmed.slice("wikilink:".length)).trim();
    const parsed = parseWikilinkInner(rawTarget);
    if (!parsed) {
      return { kind: "unsafe", rawUrl };
    }
    return {
      kind: "wikilink",
      target: parsed.target,
      parsed,
    };
  }

  if (trimmed.toLowerCase().startsWith("blockref:")) {
    const refId = safeDecodeUriComponent(trimmed.slice("blockref:".length)).trim();
    if (!refId) {
      return { kind: "unsafe", rawUrl };
    }
    return { kind: "blockref", refId };
  }

  if (trimmed.toLowerCase().startsWith("tag:")) {
    const tag = safeDecodeUriComponent(trimmed.slice("tag:".length)).trim();
    if (!tag) {
      return { kind: "unsafe", rawUrl };
    }
    return { kind: "tag", tag };
  }

  if (isSafeInlineMarkdownHref(trimmed)) {
    return { kind: "external", url: trimmed };
  }

  return { kind: "unsafe", rawUrl };
}

/**
 * Parses inline markdown into a bounded-depth tree backed by `@inkade/core`'s O(N) lexical
 * `tokenizeInlineMarkdown` scanner.
 */
export function parseNativeInlineMarkdown(
  src: string,
  options: { readonly allowCitations?: boolean | undefined } = {},
  depth = 0,
): NativeInlineNode[] {
  if (!src) return [];
  if (depth >= MAX_INLINE_DEPTH) {
    return [{ kind: "text", value: src }];
  }

  const tokens = tokenizeInlineMarkdown(src, options);
  const nodes: NativeInlineNode[] = [];

  for (const token of tokens) {
    switch (token.kind) {
      case "text":
      case "code":
      case "link":
      case "wikilink":
      case "blockref":
      case "tag":
      case "citation":
        nodes.push(token);
        break;
      case "bold":
        nodes.push({
          kind: "bold",
          children: parseNativeInlineMarkdown(token.inner, options, depth + 1),
        });
        break;
      case "italic":
        nodes.push({
          kind: "italic",
          children: parseNativeInlineMarkdown(token.inner, options, depth + 1),
        });
        break;
      case "strike":
        nodes.push({
          kind: "strike",
          children: parseNativeInlineMarkdown(token.inner, options, depth + 1),
        });
        break;
      case "highlight":
        nodes.push({
          kind: "highlight",
          children: parseNativeInlineMarkdown(token.inner, options, depth + 1),
        });
        break;
    }
  }

  return nodes;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})([^\n]*)$/;
const UNORDERED_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const TASK_ITEM_PREFIX_RE = /^\[([ xX])\]\s*(.*)$/;
const ORDERED_ITEM_RE = /^\s*(\d+)[.)]\s+(.*)$/;
const BLOCKQUOTE_RE = /^\s*>\s?(.*)$/;

function isClosingFence(line: string, fenceChar: "`" | "~", fenceLen: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fenceLen) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fenceChar) return false;
  }
  return true;
}

function parseUnorderedListItem(body: string): NativeMarkdownListItem {
  const taskMatch = TASK_ITEM_PREFIX_RE.exec(body);
  if (taskMatch) {
    return {
      checked: taskMatch[1]?.toLowerCase() === "x",
      text: taskMatch[2] ?? "",
    };
  }
  return {
    checked: null,
    text: body,
  };
}

function finalizeBlockquote(quoteLines: readonly string[]): NativeMarkdownBlock {
  const firstLine = quoteLines[0] ?? "";
  const headerMatch = GFM_CALLOUT_HEADER_REGEX.exec(firstLine);
  if (headerMatch?.[1]) {
    const calloutKind = normalizeCalloutKind(headerMatch[1]);
    const explicitTitle = headerMatch[2]?.trim();
    const restText = quoteLines.slice(1).join("\n").trim();
    return {
      kind: "blockquote",
      text: restText || explicitTitle || "",
      calloutKind,
      ...(explicitTitle ? { calloutTitle: explicitTitle } : {}),
    };
  }
  return {
    kind: "blockquote",
    text: quoteLines.join("\n").trim(),
  };
}

function consumeFencedCodeBlock(
  lines: readonly string[],
  startIndex: number,
  fenceMatch: RegExpExecArray,
): { readonly block: NativeMarkdownBlock; readonly nextIndex: number } {
  const marker = fenceMatch[1]!;
  const fenceChar = marker[0] as "`" | "~";
  const fenceLen = marker.length;
  const language = (fenceMatch[2] ?? "").trim().split(/\s+/)[0] ?? "";
  const codeLines: string[] = [];
  let i = startIndex + 1;
  while (i < lines.length) {
    const nextLine = lines[i] ?? "";
    if (isClosingFence(nextLine, fenceChar, fenceLen)) {
      i += 1;
      break;
    }
    codeLines.push(nextLine);
    i += 1;
  }
  return { block: { kind: "code", language, code: codeLines.join("\n") }, nextIndex: i };
}

function consumeListBlock(
  lines: readonly string[],
  startIndex: number,
  ordered: boolean,
  firstMatch: RegExpExecArray,
): { readonly block: NativeMarkdownBlock; readonly nextIndex: number } {
  const items: NativeMarkdownListItem[] = ordered
    ? [{ checked: null, ordinal: Number.parseInt(firstMatch[1]!, 10), text: firstMatch[2] ?? "" }]
    : [parseUnorderedListItem(firstMatch[1] ?? "")];
  let i = startIndex + 1;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (ordered) {
      const m = ORDERED_ITEM_RE.exec(line);
      if (!m?.[1]) break;
      items.push({ checked: null, ordinal: Number.parseInt(m[1], 10), text: m[2] ?? "" });
    } else {
      const m = UNORDERED_ITEM_RE.exec(line);
      if (!m) break;
      items.push(parseUnorderedListItem(m[1] ?? ""));
    }
    i += 1;
  }
  return { block: { kind: "list", ordered, items }, nextIndex: i };
}

function isBlockBoundaryLine(line: string): boolean {
  return (
    !line.trim() ||
    FENCE_OPEN_RE.test(line) ||
    HR_RE.test(line) ||
    HEADING_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UNORDERED_ITEM_RE.test(line) ||
    ORDERED_ITEM_RE.test(line)
  );
}

/**
 * Splits a Markdown document into block-level nodes (`heading`, `paragraph`, `blockquote`,
 * `code`, `list`, `hr`) for the zero-WebView pure-RN fallback renderer and Bun unit tests.
 */
export function splitMarkdownBlocks(markdown: string): NativeMarkdownBlock[] {
  if (!markdown.trim()) return [];

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: NativeMarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch?.[1]) {
      const res = consumeFencedCodeBlock(lines, i, fenceMatch);
      blocks.push(res.block);
      i = res.nextIndex;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = Math.min(6, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ kind: "heading", level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    const quoteMatch = BLOCKQUOTE_RE.exec(line);
    if (quoteMatch) {
      const quoteLines: string[] = [quoteMatch[1] ?? ""];
      i += 1;
      while (i < lines.length) {
        const nextQuote = BLOCKQUOTE_RE.exec(lines[i] ?? "");
        if (!nextQuote) break;
        quoteLines.push(nextQuote[1] ?? "");
        i += 1;
      }
      blocks.push(finalizeBlockquote(quoteLines));
      continue;
    }

    const ulMatch = UNORDERED_ITEM_RE.exec(line);
    if (ulMatch) {
      const res = consumeListBlock(lines, i, false, ulMatch);
      blocks.push(res.block);
      i = res.nextIndex;
      continue;
    }

    const olMatch = ORDERED_ITEM_RE.exec(line);
    if (olMatch?.[1]) {
      const res = consumeListBlock(lines, i, true, olMatch);
      blocks.push(res.block);
      i = res.nextIndex;
      continue;
    }

    const paraLines: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && !isBlockBoundaryLine(lines[i] ?? "")) {
      paraLines.push((lines[i] ?? "").trim());
      i += 1;
    }
    blocks.push({ kind: "paragraph", text: paraLines.join(" ") });
  }

  return blocks;
}
