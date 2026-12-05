import { rehypeSafeUrlAttributes } from "@inkade/core";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import type { PluggableList } from "unified";
import { unified } from "unified";

export interface MdastTextNode {
  type: "text";
  value: string;
}

export interface MdastLinkNode {
  type: "link";
  url: string;
  data?: { hProperties?: Record<string, unknown> } | undefined;
  children: MdastNode[];
}

export interface MdastParagraphNode {
  type: "paragraph";
  children: MdastNode[];
}

export interface MdastBlockquoteNode {
  type: "blockquote";
  data?: { hProperties?: Record<string, unknown> } | undefined;
  children: MdastNode[];
}

export interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  data?: { hName?: string | undefined; hProperties?: Record<string, unknown> | undefined } | undefined;
  children?: MdastNode[];
}

export interface MdastRoot {
  type: "root";
  children: MdastNode[];
}

export interface ParsedWikilink {
  readonly raw: string;
  readonly target: string;
  readonly heading: string | null;
  readonly alias: string | null;
  readonly displayText: string;
  readonly fullTarget: string;
  readonly isAdeThread: boolean;
  readonly adeBindingId?: string | undefined;
  readonly adeKind?: string | undefined;
}

/** Canonical inline wikilink syntax shared across AST plugins, ProseMirror outliner live preview, and exporters. */
export const INKADE_WIKILINK_REGEX: RegExp = /\[\[([^[\]]+?)\]\]/g;

/** Canonical outline block reference syntax `((nodeId))`. */
export const INKADE_BLOCK_REF_REGEX: RegExp = /\(\(([^()\n]+)\)\)/g;

/** Canonical `==highlighted text==` syntax shared across TipTap extensions, Remark AST, and exporters. */
export const INKADE_HIGHLIGHT_REGEX: RegExp = /==(?!=)(?!\s)([^\n=]|[^\n=][^\n]*?[^\s=])==/g;

/** Canonical GitHub/Obsidian-style callout header regex `> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`. */
export const INKADE_CALLOUT_HEADER_REGEX: RegExp =
  /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+([^\n]+))?(?:\r?\n|$)/i;

const SKIPPED_NODE_TYPES = new Set([
  "code",
  "inlineCode",
  "html",
  "link",
  "linkReference",
  "definition",
  "math",
  "inlineMath",
]);

/**
 * Parses the inner text of `[[...]]` into target, optional heading anchor, and optional alias.
 * Also recognizes `[[ade:bindingId:adeKind|Title]]` inline ADE references.
 */
export function parseWikilinkInner(rawInner: string): ParsedWikilink | null {
  const inner = rawInner.trim();
  if (!inner) return null;

  const pipeIdx = inner.indexOf("|");
  const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
  const aliasRaw = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";
  const alias = aliasRaw.length > 0 ? aliasRaw : null;

  if (targetPart.startsWith("ade:")) {
    const [, bindingId = "", adeKind = "any"] = targetPart.split(":");
    const displayText = alias ?? (bindingId || "ADE Thread");
    return {
      raw: `[[${rawInner}]]`,
      target: targetPart,
      heading: null,
      alias,
      displayText,
      fullTarget: targetPart,
      isAdeThread: true,
      adeBindingId: bindingId,
      adeKind,
    };
  }

  const hashIdx = targetPart.indexOf("#");
  const target = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
  const headingRaw = hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() : "";
  const heading = headingRaw.length > 0 ? headingRaw : null;

  if (!target) return null;

  const fullTarget = heading ? `${target}#${heading}` : target;
  const displayText = alias ?? (heading ? `${target} › ${heading}` : target);

  return {
    raw: `[[${rawInner}]]`,
    target,
    heading,
    alias,
    displayText,
    fullTarget,
    isAdeThread: false,
  };
}

function splitTextIntoWikilinkNodes(value: string): Array<MdastTextNode | MdastLinkNode> | null {
  if (!value.includes("[[")) return null;
  INKADE_WIKILINK_REGEX.lastIndex = 0;

  const nodes: Array<MdastTextNode | MdastLinkNode> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let matchedAny = false;

  while ((match = INKADE_WIKILINK_REGEX.exec(value)) !== null) {
    const rawInner = match[1] ?? "";
    const parsed = parseWikilinkInner(rawInner);
    if (!parsed) continue;

    matchedAny = true;
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: value.slice(lastIndex, match.index) });
    }

    const url = parsed.isAdeThread
      ? `ade-thread:${encodeURIComponent(parsed.adeBindingId ?? "")}?kind=${encodeURIComponent(parsed.adeKind ?? "any")}&title=${encodeURIComponent(parsed.displayText)}`
      : `wikilink:${encodeURIComponent(parsed.fullTarget)}`;

    nodes.push({
      type: "link",
      url,
      data: {
        hProperties: {
          "data-wikilink": parsed.fullTarget,
          "data-wikilink-target": parsed.target,
          ...(parsed.heading ? { "data-wikilink-heading": parsed.heading } : {}),
          ...(parsed.alias ? { "data-wikilink-alias": parsed.alias } : {}),
        },
      },
      children: [{ type: "text", value: parsed.displayText }],
    });

    lastIndex = match.index + match[0].length;
  }

  if (!matchedAny) return null;

  if (lastIndex < value.length) {
    nodes.push({ type: "text", value: value.slice(lastIndex) });
  }
  return nodes;
}

function transformChildren(children: MdastNode[]): void {
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child || SKIPPED_NODE_TYPES.has(child.type)) continue;

    if (child.type === "text" && typeof child.value === "string") {
      const replacement = splitTextIntoWikilinkNodes(child.value);
      if (replacement) {
        children.splice(i, 1, ...replacement);
        i += replacement.length - 1;
      }
      continue;
    }

    if (Array.isArray(child.children)) {
      transformChildren(child.children);
    }
  }
}

/**
 * MIT remark AST plugin converting `[[Title]]` and `[[Title#Heading|Alias]]`
 * into interactive `wikilink:` AST nodes while ignoring fenced and inline code.
 */
export function remarkInkadeWikilinks(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    transformChildren(tree.children);
  };
}

export type GfmCalloutKind = "note" | "tip" | "important" | "warning" | "caution";

function transformCalloutsInChildren(children: MdastNode[]): void {
  for (const child of children) {
    if (!child) continue;
    if (child.type === "blockquote" && Array.isArray(child.children)) {
      const bq = child as MdastBlockquoteNode;
      const firstPara = bq.children[0];
      if (firstPara && firstPara.type === "paragraph" && Array.isArray(firstPara.children)) {
        const para = firstPara as MdastParagraphNode;
        const firstInline = para.children[0];
        if (firstInline && firstInline.type === "text" && typeof firstInline.value === "string") {
          const match = INKADE_CALLOUT_HEADER_REGEX.exec(firstInline.value);
          if (match) {
            const kind = (match[1] ?? "note").toLowerCase() as GfmCalloutKind;
            const customTitle = match[2]?.trim();
            const remaining = firstInline.value.slice(match[0].length);
            if (remaining.length > 0) {
              firstInline.value = remaining;
            } else {
              para.children.shift();
              if (para.children[0]?.type === "break") {
                para.children.shift();
              }
            }
            if (para.children.length === 0) {
              bq.children.shift();
            }
            bq.data = {
              ...bq.data,
              hProperties: {
                ...(bq.data?.hProperties ?? {}),
                "data-callout": kind,
                ...(customTitle ? { "data-callout-title": customTitle } : {}),
              },
            };
          }
        }
      }
    }
    if (Array.isArray(child.children)) {
      transformCalloutsInChildren(child.children);
    }
  }
}

/**
 * MIT remark AST plugin converting GitHub-style `> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`
 * blockquotes into structured semantic callout metadata for `ArticleReader`.
 */
export function remarkInkadeCallouts(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    transformCalloutsInChildren(tree.children);
  };
}

function splitTextIntoHighlightNodes(value: string): MdastNode[] | null {
  if (!value.includes("==")) return null;
  INKADE_HIGHLIGHT_REGEX.lastIndex = 0;

  const nodes: MdastNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let matchedAny = false;

  while ((match = INKADE_HIGHLIGHT_REGEX.exec(value)) !== null) {
    const innerText = match[1];
    if (!innerText) continue;
    matchedAny = true;
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: value.slice(lastIndex, match.index) });
    }
    nodes.push({
      type: "emphasis",
      data: {
        hName: "mark",
        hProperties: {
          "data-inkade-mark": "true",
          "data-color": "amber",
        },
      },
      children: [{ type: "text", value: innerText }],
    });
    lastIndex = match.index + match[0].length;
  }

  if (!matchedAny) return null;
  if (lastIndex < value.length) {
    nodes.push({ type: "text", value: value.slice(lastIndex) });
  }
  return nodes;
}

function transformHighlightsInChildren(children: MdastNode[]): void {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child || SKIPPED_NODE_TYPES.has(child.type)) continue;
    if (child.type === "text" && typeof child.value === "string") {
      const replacement = splitTextIntoHighlightNodes(child.value);
      if (replacement) {
        children.splice(i, 1, ...replacement);
        i += replacement.length - 1;
      }
      continue;
    }
    if (Array.isArray(child.children)) {
      transformHighlightsInChildren(child.children);
    }
  }
}

/**
 * MIT remark AST plugin converting `==highlighted text==` syntax into `<mark data-inkade-mark="true" data-color="amber">`
 * for parity between `ArticleEditor` and `ArticleReader`.
 */
export function remarkInkadeHighlights(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    transformHighlightsInChildren(tree.children);
  };
}

/**
 * Masks fenced code blocks (including 4+ char markers and blockquote-prefixed fences)
 * and inline code spans with equal-length spaces (preserving `\r`/`\n`) so offset-based
 * scanners maintain 1:1 character indices with `src` without matching code contents.
 */
export function maskMarkdownCodeBlocksAndSpans(
  src: string,
  startsAtLineBoundary = true,
): string {
  if (!src.includes("`") && !src.includes("~")) return src;

  // Pass 1: Mask fenced code blocks line-by-line while preserving exact line breaks.
  const lines = src.split("\n");
  let inFenceChar: "`" | "~" | null = null;
  let inFenceLen = 0;
  let fenceBqDepth = 0;

  const fenceMaskedLines = lines.map((rawLine, idx) => {
    const hasCr = rawLine.endsWith("\r");
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    const suffix = hasCr ? "\r" : "";

    const bqMatch = /^((?: {0,3}> ?)*)(.*)$/.exec(line);
    const bqPrefix = bqMatch?.[1] ?? "";
    const rest = bqMatch?.[2] ?? line;
    const bqDepth = bqPrefix ? (bqPrefix.match(/>/g)?.length ?? 0) : 0;

    if (inFenceChar !== null && bqDepth < fenceBqDepth) {
      inFenceChar = null;
      inFenceLen = 0;
      fenceBqDepth = 0;
    }

    if (inFenceChar !== null) {
      if (bqDepth === fenceBqDepth) {
        const closeMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(rest);
        if (
          closeMatch?.[1] &&
          closeMatch[1][0] === inFenceChar &&
          closeMatch[1].length >= inFenceLen
        ) {
          inFenceChar = null;
          inFenceLen = 0;
          fenceBqDepth = 0;
        }
      }
      return " ".repeat(line.length) + suffix;
    }

    if (idx > 0 || startsAtLineBoundary) {
      const openMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(rest);
      if (openMatch?.[1]) {
        const marker = openMatch[1];
        const ch = marker[0] as "`" | "~";
        const info = openMatch[2] ?? "";
        // CommonMark: backtick fence info strings cannot contain backticks (those are inline code spans).
        if (ch !== "`" || !info.includes("`")) {
          inFenceChar = ch;
          inFenceLen = marker.length;
          fenceBqDepth = bqDepth;
          return " ".repeat(line.length) + suffix;
        }
      }
    }

    return rawLine;
  });

  const fenceMasked = fenceMaskedLines.join("\n");
  if (!fenceMasked.includes("`")) return fenceMasked;

  // Pass 2: Mask inline backtick code spans (staying within a single paragraph — never crossing blank lines).
  let out = "";
  let i = 0;
  while (i < fenceMasked.length) {
    if (fenceMasked[i] === "`") {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && fenceMasked[b] === "\\"; b -= 1) {
        backslashes += 1;
      }
      let tickEnd = i + 1;
      while (tickEnd < fenceMasked.length && fenceMasked[tickEnd] === "`") {
        tickEnd += 1;
      }
      const tickLen = tickEnd - i;

      if (backslashes % 2 === 1) {
        out += fenceMasked.slice(i, tickEnd);
        i = tickEnd;
        continue;
      }

      let scan = tickEnd;
      let closeStart = -1;
      let closeEnd = -1;
      while (scan < fenceMasked.length) {
        if (fenceMasked[scan] === "\n") {
          const blankMatch = /^[ \t]*\r?\n/.exec(fenceMasked.slice(scan + 1));
          if (blankMatch) break;
          scan += 1;
          continue;
        }
        if (fenceMasked[scan] === "`") {
          let runEnd = scan + 1;
          while (runEnd < fenceMasked.length && fenceMasked[runEnd] === "`") {
            runEnd += 1;
          }
          if (runEnd - scan === tickLen) {
            closeStart = scan;
            closeEnd = runEnd;
            break;
          }
          scan = runEnd;
          continue;
        }
        scan += 1;
      }

      if (closeStart >= 0 && closeEnd >= 0) {
        for (let k = i; k < closeEnd; k += 1) {
          const ch = fenceMasked[k];
          out += ch === "\n" || ch === "\r" ? ch : " ";
        }
        i = closeEnd;
        continue;
      }

      out += fenceMasked.slice(i, tickEnd);
      i = tickEnd;
      continue;
    }

    const nextTick = fenceMasked.indexOf("`", i);
    if (nextTick === -1) {
      out += fenceMasked.slice(i);
      break;
    }
    out += fenceMasked.slice(i, nextTick);
    i = nextTick;
  }

  return out;
}

const CONTAINER_INNER_PARSER = unified().use(remarkParse).use(remarkGfm);

function parseContainerMarkdownChildren(rawMarkdown: string): MdastNode[] {
  const trimmed = rawMarkdown.trim();
  if (!trimmed) return [];
  const parsed = CONTAINER_INNER_PARSER.parse(trimmed) as unknown as MdastRoot;
  return Array.isArray(parsed.children) ? transformContainerChildren(parsed.children) : [];
}

function createSummaryMdastNode(rawSummaryInner: string): MdastNode {
  const trimmed = rawSummaryInner.trim();
  const parsed = trimmed
    ? (CONTAINER_INNER_PARSER.parse(trimmed) as unknown as MdastRoot)
    : null;
  const firstChild = parsed?.children[0];
  const inlineChildren: MdastNode[] =
    firstChild && firstChild.type === "paragraph" && Array.isArray(firstChild.children)
      ? firstChild.children
      : trimmed
        ? [{ type: "text", value: trimmed }]
        : [];
  return {
    type: "inkadeSummary",
    data: { hName: "summary" },
    children: inlineChildren,
  };
}

function parseDetailsOpenAttribute(rawAttrs: string): boolean {
  if (/\bdata-open\s*=\s*["']false["']/i.test(rawAttrs)) {
    return false;
  }
  return /\bopen\b/i.test(rawAttrs) || /\bdata-open\s*=\s*["']true["']/i.test(rawAttrs);
}

function makeDetailsMdastNode(open: boolean, children: MdastNode[]): MdastNode {
  return {
    type: "inkadeDetails",
    data: {
      hName: "details",
      hProperties: {
        className: ["inkade-toggle"],
        "data-type": "inkade-toggle",
        ...(open ? { open: true } : {}),
      },
    },
    children,
  };
}

function splitSummaryFromHtmlFragment(fragment: string): {
  readonly summaryNode: MdastNode | null;
  readonly remainder: string;
} {
  const match = /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary>\s*/i.exec(fragment);
  if (!match) {
    return { summaryNode: null, remainder: fragment };
  }
  return {
    summaryNode: createSummaryMdastNode(match[1] ?? ""),
    remainder: fragment.slice(match[0].length),
  };
}

function findMatchingDetailsCloseOffset(
  rawHtml: string,
  searchFrom: number,
  initialDepth = 1,
): {
  readonly closeStart: number;
  readonly closeEnd: number;
  readonly finalDepth: number;
} {
  const masked = maskMarkdownCodeBlocksAndSpans(rawHtml);
  const tagRegex = /<\/?details\b[^>]*>/gi;
  tagRegex.lastIndex = searchFrom;
  let depth = initialDepth;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(masked)) !== null) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) {
      return {
        closeStart: match.index,
        closeEnd: match.index + match[0].length,
        finalDepth: 0,
      };
    }
  }
  return { closeStart: -1, closeEnd: -1, finalDepth: depth };
}

function parseSelfContainedDetailsHtml(rawHtml: string): MdastNode[] | null {
  const openMatch = /^\s*<details(\b[^>]*)?>/i.exec(rawHtml);
  if (!openMatch) return null;
  const close = findMatchingDetailsCloseOffset(rawHtml, openMatch[0].length, 1);
  if (close.closeStart < 0 || close.closeEnd < 0) return null;

  const open = parseDetailsOpenAttribute(openMatch[1] ?? "");
  const innerRaw = rawHtml.slice(openMatch[0].length, close.closeStart);
  const { summaryNode, remainder } = splitSummaryFromHtmlFragment(innerRaw);
  const bodyChildren = parseContainerMarkdownChildren(remainder);
  const detailsChildren = summaryNode ? [summaryNode, ...bodyChildren] : bodyChildren;
  const result: MdastNode[] = [makeDetailsMdastNode(open, detailsChildren)];

  const trailing = rawHtml.slice(close.closeEnd);
  if (trailing.trim()) {
    result.push(...parseContainerMarkdownChildren(trailing));
  }
  return result;
}

function transformDetailsNodeAt(
  children: readonly MdastNode[],
  startIdx: number,
): { readonly nodes: MdastNode[]; readonly nextIndex: number } | null {
  const first = children[startIdx];
  if (!first || first.type !== "html" || typeof first.value !== "string") return null;
  if (!/^\s*<details\b/i.test(first.value)) return null;

  const singleBlock = parseSelfContainedDetailsHtml(first.value);
  if (singleBlock) {
    return { nodes: singleBlock, nextIndex: startIdx + 1 };
  }

  const openMatch = /^\s*<details(\b[^>]*)?>/i.exec(first.value);
  if (!openMatch) return null;
  const afterOpenScan = findMatchingDetailsCloseOffset(first.value, openMatch[0].length, 1);
  let depth = afterOpenScan.finalDepth;
  if (depth <= 0) return null;

  let closeIdx = -1;
  let closeTagStart = -1;
  let closeTagEnd = -1;
  for (let j = startIdx + 1; j < children.length; j += 1) {
    const candidate = children[j];
    if (!candidate || candidate.type !== "html" || typeof candidate.value !== "string") continue;
    const scan = findMatchingDetailsCloseOffset(candidate.value, 0, depth);
    depth = scan.finalDepth;
    if (depth === 0 && scan.closeStart >= 0) {
      closeIdx = j;
      closeTagStart = scan.closeStart;
      closeTagEnd = scan.closeEnd;
      break;
    }
  }
  if (closeIdx < 0) return null;

  const open = parseDetailsOpenAttribute(openMatch[1] ?? "");
  const afterOpen = first.value.slice(openMatch[0].length);
  const splitInitial = splitSummaryFromHtmlFragment(afterOpen);
  let summaryNode = splitInitial.summaryNode;

  const innerRawNodes: MdastNode[] = [];
  if (splitInitial.remainder.trim()) {
    innerRawNodes.push(...parseContainerMarkdownChildren(splitInitial.remainder));
  }

  let middleSlice = children.slice(startIdx + 1, closeIdx);
  if (!summaryNode && middleSlice[0]?.type === "html" && typeof middleSlice[0].value === "string") {
    const splitNext = splitSummaryFromHtmlFragment(middleSlice[0].value);
    if (splitNext.summaryNode) {
      summaryNode = splitNext.summaryNode;
      middleSlice = middleSlice.slice(1);
      if (splitNext.remainder.trim()) {
        innerRawNodes.push(...parseContainerMarkdownChildren(splitNext.remainder));
      }
    }
  }
  innerRawNodes.push(...middleSlice);

  const closeNode = children[closeIdx];
  const trailingNodes: MdastNode[] = [];
  if (closeNode && closeNode.type === "html" && typeof closeNode.value === "string") {
    const beforeClose = closeTagStart > 0 ? closeNode.value.slice(0, closeTagStart) : "";
    if (beforeClose.trim()) {
      innerRawNodes.push(...parseContainerMarkdownChildren(beforeClose));
    }
    const afterClose = closeTagEnd >= 0 ? closeNode.value.slice(closeTagEnd) : "";
    if (afterClose.trim()) {
      trailingNodes.push(...parseContainerMarkdownChildren(afterClose));
    }
  }

  const transformedInner = transformContainerChildren(innerRawNodes);
  const detailsChildren = summaryNode ? [summaryNode, ...transformedInner] : transformedInner;
  return {
    nodes: [makeDetailsMdastNode(open, detailsChildren), ...trailingNodes],
    nextIndex: closeIdx + 1,
  };
}

function isColumnsOpenComment(node: MdastNode): boolean {
  return (
    node.type === "html" &&
    typeof node.value === "string" &&
    /^<!--\s*inkade:columns\s*-->$/i.test(node.value.trim())
  );
}

function isColumnsColComment(node: MdastNode): boolean {
  return (
    node.type === "html" &&
    typeof node.value === "string" &&
    /^<!--\s*inkade:col\s*-->$/i.test(node.value.trim())
  );
}

function isColumnsCloseComment(node: MdastNode): boolean {
  return (
    node.type === "html" &&
    typeof node.value === "string" &&
    /^<!--\s*\/inkade:columns\s*-->$/i.test(node.value.trim())
  );
}

function transformColumnsNodeAt(
  children: readonly MdastNode[],
  startIdx: number,
): { readonly node: MdastNode; readonly nextIndex: number } | null {
  const first = children[startIdx];
  if (!first || !isColumnsOpenComment(first)) return null;

  let depth = 1;
  let closeIdx = -1;
  for (let j = startIdx + 1; j < children.length; j += 1) {
    const candidate = children[j];
    if (!candidate) continue;
    if (isColumnsOpenComment(candidate)) {
      depth += 1;
    } else if (isColumnsCloseComment(candidate)) {
      depth -= 1;
      if (depth === 0) {
        closeIdx = j;
        break;
      }
    }
  }
  if (closeIdx < 0) return null;

  const columnSlices: MdastNode[][] = [[]];
  let nestedDepth = 0;
  for (let k = startIdx + 1; k < closeIdx; k += 1) {
    const candidate = children[k];
    if (!candidate) continue;
    if (isColumnsOpenComment(candidate)) {
      nestedDepth += 1;
    } else if (isColumnsCloseComment(candidate)) {
      nestedDepth = Math.max(0, nestedDepth - 1);
    } else if (nestedDepth === 0 && isColumnsColComment(candidate)) {
      columnSlices.push([]);
      continue;
    }
    columnSlices[columnSlices.length - 1]!.push(candidate);
  }

  const columnNodes: MdastNode[] = columnSlices.map((colChildren) => ({
    type: "inkadeColumn",
    data: {
      hName: "div",
      hProperties: {
        className: ["inkade-column"],
        "data-type": "inkade-column",
      },
    },
    children: transformContainerChildren(colChildren),
  }));

  return {
    node: {
      type: "inkadeColumns",
      data: {
        hName: "div",
        hProperties: {
          className: ["inkade-columns"],
          "data-type": "inkade-columns",
        },
      },
      children: columnNodes,
    },
    nextIndex: closeIdx + 1,
  };
}

function transformContainerChildren(children: readonly MdastNode[]): MdastNode[] {
  const result: MdastNode[] = [];
  let i = 0;
  while (i < children.length) {
    const child = children[i];
    if (!child) {
      i += 1;
      continue;
    }

    const columnsResult = transformColumnsNodeAt(children, i);
    if (columnsResult) {
      result.push(columnsResult.node);
      i = columnsResult.nextIndex;
      continue;
    }

    const detailsResult = transformDetailsNodeAt(children, i);
    if (detailsResult) {
      result.push(...detailsResult.nodes);
      i = detailsResult.nextIndex;
      continue;
    }

    if (Array.isArray(child.children) && !SKIPPED_NODE_TYPES.has(child.type)) {
      result.push({
        ...child,
        children: transformContainerChildren(child.children),
      });
    } else {
      result.push(child);
    }
    i += 1;
  }
  return result;
}

/**
 * MIT remark AST plugin converting balanced `<details>/<summary>` toggles and
 * `<!-- inkade:columns -->` / `<!-- inkade:col -->` directives into structured
 * semantic HAST nodes without enabling unsafe arbitrary raw HTML.
 */
export function remarkInkadeContainers(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    tree.children = transformContainerChildren(tree.children);
  };
}

export interface InkadeRemarkOptions {
  readonly includeMath?: boolean | undefined;
  readonly includeInkadeSyntax?: boolean | undefined;
}

/**
 * Shared remark plugin list builder unifying `ArticleReader`, `InlineTrackChangesViewer`,
 * `InkadeArtifactBlock`, and `renderExportMarkdownToHtml`.
 */
export function createInkadeRemarkPlugins(options?: InkadeRemarkOptions): PluggableList {
  const { includeMath = true, includeInkadeSyntax = true } = options ?? {};
  const plugins: PluggableList = [remarkGfm];
  if (includeInkadeSyntax) {
    plugins.push(remarkInkadeContainers);
  }
  if (includeMath) {
    plugins.push(remarkMath);
  }
  if (includeInkadeSyntax) {
    plugins.push(remarkInkadeCallouts, remarkInkadeHighlights, remarkInkadeWikilinks);
  }
  return plugins;
}

export interface InkadeRehypeOptions {
  readonly includeSlug?: boolean | undefined;
  readonly includeMath?: boolean | undefined;
}

/**
 * Shared rehype plugin list builder paired with `createInkadeRemarkPlugins`.
 */
export function createInkadeRehypePlugins(options?: InkadeRehypeOptions): PluggableList {
  const { includeSlug = true, includeMath = true } = options ?? {};
  const plugins: PluggableList = [];
  if (includeSlug) {
    plugins.push(rehypeSlug);
  }
  if (includeMath) {
    plugins.push(rehypeKatex);
  }
  return plugins;
}

/**
 * Shared URL whitelist sanitizer for `react-markdown`, preserving internal
 * `wikilink:` / `ade-thread:` schemes when enabled while blocking `javascript:`.
 */
export function createInkadeMarkdownUrlTransform(options?: {
  readonly allowInkadeSchemes?: boolean | undefined;
}): (url: string) => string {
  const allowInkadeSchemes = options?.allowInkadeSchemes ?? true;
  return (url: string): string => {
    if (allowInkadeSchemes && (url.startsWith("wikilink:") || url.startsWith("ade-thread:"))) {
      return url;
    }
    return /^(https?:|mailto:|tel:|#|\/)/i.test(url) ? url : "";
  };
}

/**
 * Builds the canonical unified Markdown-to-HTML compiler used by document exporters,
 * neutralizing inline/block raw HTML into literal escaped text.
 */
export function createInkadeMarkdownHtmlProcessor(extraRehypePlugins: PluggableList = []) {
  return unified()
    .use(remarkParse)
    .use(createInkadeRemarkPlugins({ includeMath: false, includeInkadeSyntax: true }))
    .use(remarkRehype, {
      handlers: {
        // Convert inline/block raw HTML into literal escaped text instead of executable markup.
        html: (_state: unknown, node: { readonly value?: unknown }) => ({
          type: "text",
          value: typeof node.value === "string" ? node.value : "",
        }),
      },
    })
    .use(extraRehypePlugins)
    // Runs last so wikilink/placeholder transforms see their original hrefs, and every
    // remaining `href`/`src` goes through the shared export URL allowlist.
    .use(rehypeSafeUrlAttributes)
    .use(rehypeStringify, {
      characterReferences: {
        useShortestReferences: false,
        useNamedReferences: true,
      },
    });
}
