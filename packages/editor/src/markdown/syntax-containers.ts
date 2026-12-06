import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { maskMarkdownCodeBlocksAndSpans } from "./code-mask.ts";
import { SKIPPED_INLINE_SYNTAX_NODES, type MdastNode, type MdastRoot } from "./syntax-wikilink.ts";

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

    if (Array.isArray(child.children) && !SKIPPED_INLINE_SYNTAX_NODES.has(child.type)) {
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
 * `<!-- inkade:columns -->` / `<!-- inkade:col -->` directives into structured semantic HAST nodes.
 */
export function remarkInkadeContainers(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    tree.children = transformContainerChildren(tree.children);
  };
}
