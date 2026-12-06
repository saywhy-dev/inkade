import type { Parent, PhrasingContent, Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

export interface GardenDetailsNode extends Parent {
  type: "inkadeDetails";
  children: RootContent[];
}

export interface GardenSummaryNode extends Parent {
  type: "inkadeSummary";
  children: PhrasingContent[];
}

export interface GardenColumnsNode extends Parent {
  type: "inkadeColumns";
  children: GardenColumnNode[];
}

export interface GardenColumnNode extends Parent {
  type: "inkadeColumn";
  children: RootContent[];
}

declare module "mdast" {
  interface BlockContentMap {
    inkadeDetails: GardenDetailsNode;
    inkadeColumns: GardenColumnsNode;
    inkadeColumn: GardenColumnNode;
  }
  interface RootContentMap {
    inkadeDetails: GardenDetailsNode;
    inkadeSummary: GardenSummaryNode;
    inkadeColumns: GardenColumnsNode;
    inkadeColumn: GardenColumnNode;
  }
}

export const GARDEN_MARKDOWN_PARSER = unified().use(remarkParse).use(remarkGfm);

function createSummaryNode(rawSummaryInner: string): GardenSummaryNode {
  const trimmed = rawSummaryInner.trim();
  const parsed = GARDEN_MARKDOWN_PARSER.parse(trimmed);
  const firstChild = parsed.children[0];
  const inlineChildren: PhrasingContent[] =
    firstChild && firstChild.type === "paragraph"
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

function parseDetailsAttributes(rawAttrs: string): { readonly open: boolean } {
  if (/\bdata-open\s*=\s*["']false["']/i.test(rawAttrs)) {
    return { open: false };
  }
  return { open: /\bopen\b/i.test(rawAttrs) || /\bdata-open\s*=\s*["']true["']/i.test(rawAttrs) };
}

function makeDetailsNode(open: boolean, children: RootContent[]): GardenDetailsNode {
  return {
    type: "inkadeDetails",
    data: {
      hName: "details",
      hProperties: {
        className: ["garden-details"],
        ...(open ? { open: true } : {}),
      },
    },
    children,
  };
}

function countDetailsDepthDelta(html: string): number {
  const tagRegex = /<\/?details\b[^>]*>/gi;
  let delta = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    delta += match[0].startsWith("</") ? -1 : 1;
  }
  return delta;
}

function findMatchingDetailsClose(
  html: string,
  searchFrom: number,
): { readonly closeStart: number; readonly closeEnd: number } | null {
  const tagRegex = /<\/?details\b[^>]*>/gi;
  tagRegex.lastIndex = searchFrom;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) {
      return { closeStart: match.index, closeEnd: match.index + match[0].length };
    }
  }
  return null;
}

function splitSummaryFromHtmlFragment(fragment: string): {
  readonly summaryNode: GardenSummaryNode | null;
  readonly remainder: string;
} {
  const match = /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary>\s*/i.exec(fragment);
  if (!match) {
    return { summaryNode: null, remainder: fragment };
  }
  return {
    summaryNode: createSummaryNode(match[1] ?? ""),
    remainder: fragment.slice(match[0].length),
  };
}

function parseSelfContainedDetailsHtml(rawHtml: string): RootContent[] | null {
  const openMatch = /^\s*<details(\b[^>]*)?>/i.exec(rawHtml);
  if (!openMatch) return null;
  const close = findMatchingDetailsClose(rawHtml, openMatch[0].length);
  if (!close) return null;

  const { open } = parseDetailsAttributes(openMatch[1] ?? "");
  const innerRaw = rawHtml.slice(openMatch[0].length, close.closeStart);
  const { summaryNode, remainder } = splitSummaryFromHtmlFragment(innerRaw);
  const bodyTrimmed = remainder.trim();
  const bodyChildren = bodyTrimmed
    ? transformContainerChildren(GARDEN_MARKDOWN_PARSER.parse(bodyTrimmed).children)
    : [];

  const detailsChildren: RootContent[] = summaryNode
    ? [summaryNode, ...bodyChildren]
    : bodyChildren;
  const result: RootContent[] = [makeDetailsNode(open, detailsChildren)];

  const trailing = rawHtml.slice(close.closeEnd).trim();
  if (trailing) {
    result.push(...transformContainerChildren(GARDEN_MARKDOWN_PARSER.parse(trailing).children));
  }
  return result;
}

const isColumnsOpenComment = (node: RootContent): boolean =>
  node.type === "html" && /^<!--\s*inkade:columns\s*-->$/i.test(node.value.trim());

const isColumnsColComment = (node: RootContent): boolean =>
  node.type === "html" && /^<!--\s*inkade:col\s*-->$/i.test(node.value.trim());

const isColumnsCloseComment = (node: RootContent): boolean =>
  node.type === "html" && /^<!--\s*\/inkade:columns\s*-->$/i.test(node.value.trim());

function transformDetailsNodeAt(
  children: readonly RootContent[],
  startIdx: number,
): { readonly nodes: RootContent[]; readonly nextIndex: number } | null {
  const first = children[startIdx];
  if (!first || first.type !== "html" || !/^\s*<details\b/i.test(first.value)) return null;

  const singleBlock = parseSelfContainedDetailsHtml(first.value);
  if (singleBlock) return { nodes: singleBlock, nextIndex: startIdx + 1 };

  let depth = countDetailsDepthDelta(first.value);
  if (depth <= 0) return null;

  let closeIdx = -1;
  for (let j = startIdx + 1; j < children.length; j += 1) {
    const candidate = children[j];
    if (!candidate || candidate.type !== "html") continue;
    depth += countDetailsDepthDelta(candidate.value);
    if (depth <= 0) {
      closeIdx = j;
      break;
    }
  }
  if (closeIdx < 0) return null;

  const openMatch = /^\s*<details(\b[^>]*)?>/i.exec(first.value);
  const { open } = parseDetailsAttributes(openMatch?.[1] ?? "");
  const splitInitial = splitSummaryFromHtmlFragment(first.value.slice(openMatch?.[0].length ?? 0));
  let summaryNode = splitInitial.summaryNode;
  const innerRawNodes: RootContent[] = [];
  if (splitInitial.remainder.trim()) {
    innerRawNodes.push(...GARDEN_MARKDOWN_PARSER.parse(splitInitial.remainder.trim()).children);
  }

  let middleSlice = children.slice(startIdx + 1, closeIdx);
  if (!summaryNode && middleSlice[0]?.type === "html") {
    const splitNext = splitSummaryFromHtmlFragment(middleSlice[0].value);
    if (splitNext.summaryNode) {
      summaryNode = splitNext.summaryNode;
      middleSlice = middleSlice.slice(1);
      if (splitNext.remainder.trim()) {
        innerRawNodes.push(...GARDEN_MARKDOWN_PARSER.parse(splitNext.remainder.trim()).children);
      }
    }
  }
  innerRawNodes.push(...middleSlice);

  const closeNode = children[closeIdx];
  if (closeNode && closeNode.type === "html") {
    const closeTagIdx = closeNode.value.search(/<\/details\s*>/i);
    const beforeClose = closeTagIdx > 0 ? closeNode.value.slice(0, closeTagIdx).trim() : "";
    if (beforeClose) {
      innerRawNodes.push(...GARDEN_MARKDOWN_PARSER.parse(beforeClose).children);
    }
  }

  const transformedInner = transformContainerChildren(innerRawNodes);
  return {
    nodes: [makeDetailsNode(open, summaryNode ? [summaryNode, ...transformedInner] : transformedInner)],
    nextIndex: closeIdx + 1,
  };
}

function transformColumnsNodeAt(
  children: readonly RootContent[],
  startIdx: number,
): { readonly node: GardenColumnsNode; readonly nextIndex: number } | null {
  const first = children[startIdx];
  if (!first || !isColumnsOpenComment(first)) return null;

  let depth = 1;
  let closeIdx = -1;
  for (let j = startIdx + 1; j < children.length; j += 1) {
    const node = children[j];
    if (!node) continue;
    if (isColumnsOpenComment(node)) depth += 1;
    else if (isColumnsCloseComment(node)) {
      depth -= 1;
      if (depth === 0) {
        closeIdx = j;
        break;
      }
    }
  }
  if (closeIdx < 0) return null;

  const columnSlices: RootContent[][] = [[]];
  let nestedDepth = 0;
  for (let k = startIdx + 1; k < closeIdx; k += 1) {
    const node = children[k];
    if (!node) continue;
    if (isColumnsOpenComment(node)) nestedDepth += 1;
    else if (isColumnsCloseComment(node)) nestedDepth = Math.max(0, nestedDepth - 1);
    else if (nestedDepth === 0 && isColumnsColComment(node)) {
      columnSlices.push([]);
      continue;
    }
    columnSlices[columnSlices.length - 1]!.push(node);
  }

  return {
    node: {
      type: "inkadeColumns",
      data: { hName: "div", hProperties: { className: ["garden-columns"] } },
      children: columnSlices.map((colChildren) => ({
        type: "inkadeColumn",
        data: { hName: "div", hProperties: { className: ["garden-column"] } },
        children: transformContainerChildren(colChildren),
      })),
    },
    nextIndex: closeIdx + 1,
  };
}

export function transformContainerChildren(children: readonly RootContent[]): RootContent[] {
  const out: RootContent[] = [];
  let i = 0;
  while (i < children.length) {
    const node = children[i];
    if (!node) {
      i += 1;
      continue;
    }
    const columnsMatch = transformColumnsNodeAt(children, i);
    if (columnsMatch) {
      out.push(columnsMatch.node);
      i = columnsMatch.nextIndex;
      continue;
    }
    const detailsMatch = transformDetailsNodeAt(children, i);
    if (detailsMatch) {
      out.push(...detailsMatch.nodes);
      i = detailsMatch.nextIndex;
      continue;
    }
    if (node.type === "blockquote") {
      node.children = transformContainerChildren(node.children) as typeof node.children;
    } else if (node.type === "list") {
      for (const item of node.children) {
        item.children = transformContainerChildren(item.children) as typeof item.children;
      }
    }
    out.push(node);
    i += 1;
  }
  return out;
}

export function remarkTransformInkadeContainers() {
  return (tree: Root): void => {
    tree.children = transformContainerChildren(tree.children);
  };
}
