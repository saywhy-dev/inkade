import { findRaggedTableLineIndexes, maskMarkdownNonCodeLines } from "@inkade/core/pure";
import { rehypeSafeUrlAttributes } from "@inkade/core/editor-lite";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import type { PluggableList } from "unified";
import { unified } from "unified";
import {
  remarkInkadeAgentMentions,
  remarkInkadeCallouts,
  remarkInkadeContainers,
  remarkInkadeHighlights,
  remarkInkadeWikilinks,
  type MdastNode,
  type MdastRoot,
} from "../markdown/syntax.ts";

const TABLE_BR_TAG_RE = /^<br\s*\/?>$/i;

interface VFileLike {
  readonly value?: unknown;
}

function readNodeLineRange(node: MdastNode): readonly [number, number] | null {
  if (!("position" in node)) return null;
  const pos: unknown = node.position;
  if (typeof pos !== "object" || pos === null) return null;
  if (!("start" in pos) || !("end" in pos)) return null;
  const start: unknown = pos.start;
  const end: unknown = pos.end;
  if (typeof start !== "object" || start === null || typeof end !== "object" || end === null) {
    return null;
  }
  if (!("line" in start) || !("line" in end)) return null;
  const startLine: unknown = start.line;
  const endLine: unknown = end.line;
  return typeof startLine === "number" && typeof endLine === "number"
    ? [startLine, endLine]
    : null;
}

function groupConsecutiveLineRanges(indexes: ReadonlySet<number>): Array<readonly [number, number]> {
  const sorted = [...indexes].sort((a, b) => a - b);
  const ranges: Array<readonly [number, number]> = [];
  for (const idx of sorted) {
    const prev = ranges[ranges.length - 1];
    if (prev && idx === prev[1] + 1) {
      ranges[ranges.length - 1] = [prev[0], idx];
    } else {
      ranges.push([idx, idx]);
    }
  }
  return ranges;
}

function createRaggedTableMdastNode(rawBlock: string): MdastNode {
  return {
    type: "paragraph",
    data: {
      hProperties: {
        className: ["inkade-ragged-table"],
        "data-type": "inkadeRaggedTable",
        "data-inkade-ragged-table": "true",
        style: "white-space: pre-wrap;",
      },
    },
    children: [{ type: "text", value: rawBlock }],
  };
}

/**
 * Protects ragged GFM table blocks from being mangled into headings or truncated tables in
 * `ArticleReader` and HTML exports, rendering them verbatim as escaped text inside
 * `p[data-type="inkadeRaggedTable"]` matching the editor's `INKADE_RAGGED_TABLE_GUARD`.
 */
export function remarkInkadeRaggedTables(): (tree: MdastRoot, file?: VFileLike) => void {
  return (tree: MdastRoot, file?: VFileLike) => {
    if (!Array.isArray(tree.children) || typeof file?.value !== "string") return;
    const rawLines = file.value.split("\n");
    const maskedLines = maskMarkdownNonCodeLines(rawLines);
    const raggedIndexes = findRaggedTableLineIndexes(maskedLines);
    if (raggedIndexes.size === 0) return;
    const ranges = groupConsecutiveLineRanges(raggedIndexes);

    const nextChildren: MdastNode[] = [];
    let rangeIdx = 0;
    for (let i = 0; i < tree.children.length; i += 1) {
      const node = tree.children[i];
      if (!node) continue;
      const lineRange = readNodeLineRange(node);
      if (lineRange === null) {
        nextChildren.push(node);
        continue;
      }
      const [startLine, endLine] = lineRange;

      while (rangeIdx < ranges.length) {
        const candidate = ranges[rangeIdx];
        if (!candidate || candidate[1] + 1 >= startLine) break;
        rangeIdx += 1;
      }
      const range = ranges[rangeIdx];
      if (!range) {
        nextChildren.push(node);
        continue;
      }
      const rStart = range[0] + 1;
      const rEnd = range[1] + 1;
      if (endLine < rStart) {
        nextChildren.push(node);
        continue;
      }

      // Skip all subsequent nodes fully covered by this ragged block range.
      let coverEnd = endLine;
      while (i + 1 < tree.children.length) {
        const nextNode = tree.children[i + 1];
        const nextRange = nextNode ? readNodeLineRange(nextNode) : null;
        if (nextRange !== null && nextRange[1] <= rEnd) {
          i += 1;
          coverEnd = nextRange[1];
        } else {
          break;
        }
      }

      if (startLine < rStart) {
        const prefix = rawLines.slice(startLine - 1, rStart - 1).join("\n").trimEnd();
        if (prefix) {
          nextChildren.push({ type: "paragraph", children: [{ type: "text", value: prefix }] });
        }
      }
      const rawBlock = rawLines
        .slice(rStart - 1, rEnd)
        .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
        .join("\n");
      nextChildren.push(createRaggedTableMdastNode(rawBlock));
      if (coverEnd > rEnd) {
        const suffix = rawLines.slice(rEnd, coverEnd).join("\n").trimStart();
        if (suffix) {
          nextChildren.push({ type: "paragraph", children: [{ type: "text", value: suffix }] });
        }
      }
      rangeIdx += 1;
    }

    tree.children = nextChildren;
  };
}

function replaceTableCellBrNodes(children: MdastNode[], inTableCell: boolean): void {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child || child.type === "code" || child.type === "inlineCode") continue;
    if (
      inTableCell &&
      child.type === "html" &&
      typeof child.value === "string" &&
      TABLE_BR_TAG_RE.test(child.value.trim())
    ) {
      children[i] = { type: "break" };
      continue;
    }
    if (Array.isArray(child.children)) {
      replaceTableCellBrNodes(child.children, inTableCell || child.type === "tableCell");
    }
  }
}

/**
 * Narrow allowlist remark transform converting ONLY exact `<br>` / `<br/>` / `<BR>` HTML tokens
 * inside GFM table cells/headers into standard mdast `break` nodes (`<br />`), keeping `rehype-raw`
 * disabled and leaving every other raw HTML token safely escaped as text.
 */
export function remarkInkadeTableBr(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    replaceTableCellBrNodes(tree.children, false);
  };
}

export {
  createInkadeMarkdownUrlTransform,
  INKADE_BLOCK_REF_REGEX,
  INKADE_CALLOUT_HEADER_REGEX,
  INKADE_HIGHLIGHT_REGEX,
  INKADE_WIKILINK_REGEX,
  parseWikilinkInner,
  remarkInkadeAgentMentions,
  remarkInkadeCallouts,
  remarkInkadeHighlights,
  remarkInkadeWikilinks,
  type GfmCalloutKind,
  type MdastBlockquoteNode,
  type MdastLinkNode,
  type MdastNode,
  type MdastParagraphNode,
  type MdastRoot,
  type MdastTextNode,
  type ParsedWikilink,
} from "../markdown/syntax.ts";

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
    plugins.push(
      remarkInkadeCallouts,
      remarkInkadeHighlights,
      remarkInkadeWikilinks,
      remarkInkadeAgentMentions,
    );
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
 * Builds the canonical unified Markdown-to-HTML compiler used by document exporters,
 * neutralizing inline/block raw HTML into literal escaped text.
 */
export function createInkadeMarkdownHtmlProcessor(extraRehypePlugins: PluggableList = []) {
  return unified()
    .use(remarkParse)
    .use(createInkadeRemarkPlugins({ includeMath: false, includeInkadeSyntax: true }))
    .use(remarkInkadeRaggedTables)
    .use(remarkInkadeTableBr)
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
