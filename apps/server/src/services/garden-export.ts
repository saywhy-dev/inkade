import { zipSync, strToU8, type Zippable } from "fflate";
import type { Link, Parent, PhrasingContent, Root, RootContent, Text } from "mdast";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { codeToHast } from "shiki";
import { unified } from "unified";
import {
  escapeHtml,
  formatPropertyScalar,
  parseMarkdownWithFrontmatter,
  rehypeSafeUrlAttributes,
  renderOutlineNodesToMarkdown,
  slugifyTitle,
  type OutlineNode,
  type PropertyFieldDefinition,
  type PublicSiteDocDetail,
  type PublicSiteDocSummary,
  type PublicSiteMeta,
  type PublicSiteSpaceInfo,
  type ViewQueryResponse,
} from "@inkade/core";

interface GardenDetailsNode extends Parent {
  type: "inkadeDetails";
  children: RootContent[];
}

interface GardenSummaryNode extends Parent {
  type: "inkadeSummary";
  children: PhrasingContent[];
}

interface GardenColumnsNode extends Parent {
  type: "inkadeColumns";
  children: GardenColumnNode[];
}

interface GardenColumnNode extends Parent {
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

const GARDEN_MARKDOWN_PARSER = unified().use(remarkParse).use(remarkGfm);
const RESERVED_GARDEN_FILENAMES = new Set(["index.html", "styles.css", "feed.xml"]);

function buildGardenFilenameStem(doc: Pick<PublicSiteDocSummary, "slug" | "id">): string {
  const safe = doc.slug.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (safe) return safe;
  const fallbackId = doc.id.replace(/[^a-zA-Z0-9_-]+/g, "");
  return fallbackId || "doc";
}

function buildGardenShortId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_-]+/g, "");
  return (clean.length > 8 ? clean.slice(-8) : clean) || "alt";
}

function resolveGardenDocFilename(doc: Pick<PublicSiteDocSummary, "slug" | "id">): string {
  return `${buildGardenFilenameStem(doc)}.html`;
}

/**
 * Assigns a deterministic, collision-free `.html` filename to every exported document
 * so CJK slugs or duplicate slugs never overwrite one another in the ZIP/HTML tree.
 */
export function buildGardenFilenameMap(
  docs: readonly Pick<PublicSiteDocSummary, "id" | "slug">[],
): Map<string, string> {
  const used = new Set<string>(RESERVED_GARDEN_FILENAMES);
  const map = new Map<string, string>();

  const claimFilename = (doc: Pick<PublicSiteDocSummary, "id" | "slug">): void => {
    const stem = buildGardenFilenameStem(doc);
    let candidate = `${stem}.html`;
    if (used.has(candidate)) {
      const shortId = buildGardenShortId(doc.id);
      candidate = `${stem}-${shortId}.html`;
      let counter = 2;
      while (used.has(candidate)) {
        candidate = `${stem}-${shortId}-${counter}.html`;
        counter += 1;
      }
    }
    used.add(candidate);
    map.set(doc.id, candidate);
  };

  // Pass 1: preserve exact ASCII slugs first; Pass 2: disambiguate remaining/CJK docs.
  const deferred: Pick<PublicSiteDocSummary, "id" | "slug">[] = [];
  for (const doc of docs) {
    if (doc.slug === buildGardenFilenameStem(doc)) {
      claimFilename(doc);
    } else {
      deferred.push(doc);
    }
  }
  for (const doc of deferred) {
    claimFilename(doc);
  }

  return map;
}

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
  const open = /\bopen\b/i.test(rawAttrs) || /\bdata-open\s*=\s*["']true["']/i.test(rawAttrs);
  return { open };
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

function findMatchingDetailsClose(html: string, searchFrom: number): {
  readonly closeStart: number;
  readonly closeEnd: number;
} | null {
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

function isColumnsOpenComment(node: RootContent): boolean {
  return node.type === "html" && /^<!--\s*inkade:columns\s*-->$/i.test(node.value.trim());
}

function isColumnsColComment(node: RootContent): boolean {
  return node.type === "html" && /^<!--\s*inkade:col\s*-->$/i.test(node.value.trim());
}

function isColumnsCloseComment(node: RootContent): boolean {
  return node.type === "html" && /^<!--\s*\/inkade:columns\s*-->$/i.test(node.value.trim());
}

function transformDetailsNodeAt(
  children: readonly RootContent[],
  startIdx: number,
): { readonly nodes: RootContent[]; readonly nextIndex: number } | null {
  const first = children[startIdx];
  if (!first || first.type !== "html") return null;
  if (!/^\s*<details\b/i.test(first.value)) return null;

  const singleBlock = parseSelfContainedDetailsHtml(first.value);
  if (singleBlock) {
    return { nodes: singleBlock, nextIndex: startIdx + 1 };
  }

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
  const afterOpen = first.value.slice(openMatch?.[0].length ?? 0);
  const splitInitial = splitSummaryFromHtmlFragment(afterOpen);
  let summaryNode = splitInitial.summaryNode;
  const afterSummary = splitInitial.remainder;

  const innerRawNodes: RootContent[] = [];
  if (afterSummary.trim()) {
    innerRawNodes.push(...GARDEN_MARKDOWN_PARSER.parse(afterSummary.trim()).children);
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
  const detailsChildren = summaryNode ? [summaryNode, ...transformedInner] : transformedInner;
  return {
    nodes: [makeDetailsNode(open, detailsChildren)],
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
    if (isColumnsOpenComment(node)) {
      depth += 1;
    } else if (isColumnsCloseComment(node)) {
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
    if (isColumnsOpenComment(node)) {
      nestedDepth += 1;
    } else if (isColumnsCloseComment(node)) {
      nestedDepth = Math.max(0, nestedDepth - 1);
    } else if (nestedDepth === 0 && isColumnsColComment(node)) {
      columnSlices.push([]);
      continue;
    }
    columnSlices[columnSlices.length - 1]!.push(node);
  }

  const columnNodes: GardenColumnNode[] = columnSlices.map((colChildren) => ({
    type: "inkadeColumn",
    data: {
      hName: "div",
      hProperties: { className: ["garden-column"] },
    },
    children: transformContainerChildren(colChildren),
  }));

  return {
    node: {
      type: "inkadeColumns",
      data: {
        hName: "div",
        hProperties: { className: ["garden-columns"] },
      },
      children: columnNodes,
    },
    nextIndex: closeIdx + 1,
  };
}

function transformContainerChildren(children: readonly RootContent[]): RootContent[] {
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

function remarkTransformInkadeContainers() {
  return (tree: Root): void => {
    tree.children = transformContainerChildren(tree.children);
  };
}

function buildInkadeViewTableNodes(
  node: Extract<RootContent, { type: "code" }>,
  embeddedViews?: Readonly<Record<string, ViewQueryResponse>>,
): RootContent[] {
  const view = embeddedViews?.[node.value] ?? embeddedViews?.[node.value.trim()];
  if (!view || view.documents.length === 0) {
    return [];
  }
  const header = "| Title | Kind | Tags | Updated |";
  const sep = "| --- | --- | --- | --- |";
  const rows = view.documents.slice(0, 50).map((doc) => {
    const tags = doc.tags.join(", ");
    return `| ${doc.title.replace(/\|/g, "\\|")} | ${doc.kind} | ${tags} | ${doc.updatedAt.slice(0, 10)} |`;
  });
  return GARDEN_MARKDOWN_PARSER.parse([header, sep, ...rows].join("\n")).children;
}

function remarkExpandInkadeViews(
  embeddedViews?: Readonly<Record<string, ViewQueryResponse>>,
) {
  const expandInList = (children: RootContent[]): RootContent[] => {
    const out: RootContent[] = [];
    for (const child of children) {
      if (child.type === "code" && (child.lang ?? "").trim().toLowerCase() === "inkade-view") {
        out.push(...buildInkadeViewTableNodes(child, embeddedViews));
        continue;
      }
      if (child.type === "blockquote") {
        child.children = expandInList(child.children) as typeof child.children;
      } else if (child.type === "inkadeDetails" || child.type === "inkadeColumn") {
        child.children = expandInList(child.children);
      } else if (child.type === "inkadeColumns") {
        for (const col of child.children) {
          col.children = expandInList(col.children);
        }
      } else if (child.type === "list") {
        for (const item of child.children) {
          item.children = expandInList(item.children) as typeof item.children;
        }
      }
      out.push(child);
    }
    return out;
  };

  return (tree: Root): void => {
    tree.children = expandInList(tree.children);
  };
}

function expandWikilinksInText(
  value: string,
  targetByName: ReadonlyMap<string, PublicSiteDocSummary>,
  filenameByDocId: ReadonlyMap<string, string>,
): PhrasingContent[] | null {
  if (!value.includes("[[")) return null;
  const regex = /\[\[([^[\]]+)\]\]/g;
  const nodes: PhrasingContent[] = [];
  let lastIndex = 0;
  let changed = false;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(value)) !== null) {
    changed = true;
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: value.slice(lastIndex, match.index) } satisfies Text);
    }

    const inner = match[1] ?? "";
    const pipeIndex = inner.indexOf("|");
    const rawTarget = (pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner).trim();
    const rawAlias = pipeIndex >= 0 ? inner.slice(pipeIndex + 1).trim() : "";
    const hashIndex = rawTarget.indexOf("#");
    const docTarget = (hashIndex >= 0 ? rawTarget.slice(0, hashIndex) : rawTarget).trim();
    const anchor = hashIndex >= 0 ? rawTarget.slice(hashIndex + 1).trim() : "";
    const label = rawAlias || rawTarget;

    const targetDoc = targetByName.get(docTarget.toLowerCase());
    if (!targetDoc) {
      nodes.push({ type: "text", value: label } satisfies Text);
    } else {
      const targetFilename =
        filenameByDocId.get(targetDoc.id) ?? resolveGardenDocFilename(targetDoc);
      const anchorFragment = anchor ? `#${slugifyTitle(anchor)}` : "";
      nodes.push({
        type: "link",
        url: `./${targetFilename}${anchorFragment}`,
        children: [{ type: "text", value: label }],
      } satisfies Link);
    }

    lastIndex = match.index + match[0].length;
  }

  if (!changed) return null;
  if (lastIndex < value.length) {
    nodes.push({ type: "text", value: value.slice(lastIndex) } satisfies Text);
  }
  return nodes;
}

function remarkRewriteWikilinks(
  targetByName: ReadonlyMap<string, PublicSiteDocSummary>,
  filenameByDocId: ReadonlyMap<string, string>,
) {
  const rewritePhrasing = (children: PhrasingContent[]): PhrasingContent[] => {
    const out: PhrasingContent[] = [];
    for (const child of children) {
      if (child.type === "inlineCode" || child.type === "html" || child.type === "link") {
        out.push(child);
        continue;
      }
      if (child.type === "text") {
        const expanded = expandWikilinksInText(child.value, targetByName, filenameByDocId);
        if (expanded) {
          out.push(...expanded);
        } else {
          out.push(child);
        }
        continue;
      }
      if ("children" in child && Array.isArray(child.children)) {
        (child as { children: PhrasingContent[] }).children = rewritePhrasing(child.children);
      }
      out.push(child);
    }
    return out;
  };

  const walkBlock = (node: RootContent): void => {
    if (node.type === "code" || node.type === "html" || node.type === "definition") {
      return;
    }
    if (node.type === "paragraph" || node.type === "heading" || node.type === "inkadeSummary") {
      node.children = rewritePhrasing(node.children);
      return;
    }
    if (node.type === "table") {
      for (const row of node.children) {
        for (const cell of row.children) {
          cell.children = rewritePhrasing(cell.children);
        }
      }
      return;
    }
    if (
      node.type === "blockquote" ||
      node.type === "inkadeDetails" ||
      node.type === "inkadeColumn"
    ) {
      for (const child of node.children) {
        walkBlock(child);
      }
      return;
    }
    if (node.type === "inkadeColumns") {
      for (const col of node.children) {
        for (const child of col.children) {
          walkBlock(child);
        }
      }
      return;
    }
    if (node.type === "list") {
      for (const item of node.children) {
        for (const child of item.children) {
          walkBlock(child);
        }
      }
    }
  };

  return (tree: Root): void => {
    for (const child of tree.children) {
      walkBlock(child);
    }
  };
}

interface HastTextNode {
  readonly type: "text";
  readonly value: string;
}

interface HastElementNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastChildNode[];
}

type HastChildNode = HastTextNode | HastElementNode | { readonly type: string };

function isHastText(node: HastChildNode): node is HastTextNode {
  return node.type === "text" && typeof (node as { value?: unknown }).value === "string";
}

function isHastElement(node: HastChildNode): node is HastElementNode {
  return node.type === "element" && typeof (node as { tagName?: unknown }).tagName === "string";
}

function extractCodeText(node: HastElementNode): string {
  let out = "";
  for (const child of node.children ?? []) {
    if (isHastText(child)) {
      out += child.value;
    } else if (isHastElement(child)) {
      out += extractCodeText(child);
    }
  }
  return out;
}

async function highlightCodeElement(codeEl: HastElementNode): Promise<HastChildNode | null> {
  const rawClassName = codeEl.properties?.className;
  const classNames = Array.isArray(rawClassName) ? rawClassName.map((item) => String(item)) : [];
  const langClass = classNames.find((c: string) => c.startsWith("language-"));
  const rawLang = langClass ? langClass.slice("language-".length).trim().toLowerCase() : "text";
  if (rawLang === "mermaid") {
    return null;
  }
  const codeText = extractCodeText(codeEl).replace(/\n$/, "");
  try {
    const hast = (await codeToHast(codeText, {
      lang: rawLang || "text",
      themes: {
        light: "github-light",
        dark: "github-dark",
      },
    })) as { readonly children: readonly HastChildNode[] };
    const preNode = hast.children.find((child) => isHastElement(child));
    return preNode ?? null;
  } catch {
    return null;
  }
}

function rehypeHighlightCodeBlocks() {
  return async (tree: unknown): Promise<void> => {
    const root = tree as { children?: HastChildNode[] };
    const visitChildren = async (children: HastChildNode[]): Promise<void> => {
      for (let i = 0; i < children.length; i++) {
        const node = children[i];
        if (!node || !isHastElement(node)) continue;
        if (node.tagName === "pre" && node.children?.length === 1) {
          const codeEl = node.children[0];
          if (codeEl && isHastElement(codeEl) && codeEl.tagName === "code") {
            const replacement = await highlightCodeElement(codeEl);
            if (replacement) {
              children[i] = replacement;
              continue;
            }
          }
        }
        if (node.children) {
          await visitChildren(node.children);
        }
      }
    };
    if (Array.isArray(root?.children)) {
      await visitChildren(root.children);
    }
  };
}

export async function renderGardenMarkdownToHtml(
  markdown: string,
  options?: {
    readonly allDocs?: readonly PublicSiteDocSummary[] | undefined;
    readonly embeddedViews?: Readonly<Record<string, ViewQueryResponse>> | undefined;
    readonly filenameByDocId?: ReadonlyMap<string, string> | undefined;
  },
): Promise<string> {
  const { bodyMarkdown } = parseMarkdownWithFrontmatter(markdown);
  const allDocs = options?.allDocs ?? [];
  const filenameByDocId = options?.filenameByDocId ?? buildGardenFilenameMap(allDocs);
  const targetMap = new Map<string, PublicSiteDocSummary>();
  for (const item of allDocs) {
    targetMap.set(item.title.trim().toLowerCase(), item);
    targetMap.set(item.slug.trim().toLowerCase(), item);
  }

  const file = await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkExpandInkadeViews, options?.embeddedViews)
    .use(remarkTransformInkadeContainers)
    .use(remarkRewriteWikilinks, targetMap, filenameByDocId)
    .use(remarkRehype, { allowDangerousHtml: false })
    .use(rehypeSlug)
    .use(rehypeHighlightCodeBlocks)
    // Drop every unsafe `href`/`src` (javascript:, vbscript:, data:text/html,
    // data:image/svg+xml, whitespace and entity obfuscations) before serialization.
    .use(rehypeSafeUrlAttributes)
    .use(rehypeStringify)
    .process(bodyMarkdown);

  return String(file);
}

const GARDEN_STATIC_CSS = `
:root {
  color-scheme: light dark;
  --bg: #fcfbf9;
  --fg: #1c1917;
  --muted: #6b655d;
  --border: #e7e2d9;
  --surface: #f4f1ea;
  --accent: #2563eb;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #141517;
    --fg: #eeeeef;
    --muted: #9b9ea8;
    --border: #262930;
    --surface: #1b1d22;
    --accent: #60a5fa;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--bg);
  color: var(--fg);
  line-height: 1.68;
}
.garden-layout {
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  min-height: 100vh;
}
.garden-sidebar {
  border-right: 1px solid var(--border);
  background: var(--surface);
  padding: 1.5rem 1rem;
}
.garden-brand { font-size: 1.05rem; font-weight: 600; text-decoration: none; color: inherit; display: block; }
.garden-subtitle { margin: 0.25rem 0 1rem; font-size: 0.85rem; color: var(--muted); }
.garden-nav { list-style: none; padding: 0; margin: 1rem 0 0; display: grid; gap: 0.25rem; }
.garden-nav a {
  display: block; padding: 0.35rem 0.6rem; border-radius: 6px;
  color: var(--fg); text-decoration: none; font-size: 0.88rem;
}
.garden-nav a:hover, .garden-nav a.active { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.garden-main { padding: 2.5rem 2rem; }
.garden-article { max-width: 72ch; margin: 0 auto; }
.garden-meta { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.75rem 0 1.5rem; font-size: 0.8rem; color: var(--muted); }
.garden-badge { padding: 0.15rem 0.5rem; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); }
.garden-prose img { max-width: 100%; border-radius: 8px; }
.garden-prose a { color: var(--accent); }
.garden-prose pre { padding: 1rem; border-radius: 8px; overflow-x: auto; border: 1px solid var(--border); }
.garden-prose table { width: 100%; border-collapse: collapse; margin: 1rem 0; font-size: 0.9rem; }
.garden-prose th, .garden-prose td { border: 1px solid var(--border); padding: 0.45rem 0.65rem; text-align: left; }
.garden-prose details.garden-details { margin: 1rem 0; padding: 0.65rem 0.9rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
.garden-prose details.garden-details > summary { cursor: pointer; font-weight: 600; }
.garden-prose details.garden-details[open] > summary { margin-bottom: 0.6rem; }
.garden-prose .garden-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 1.25rem; margin: 1rem 0; align-items: start; }
.garden-prose .garden-column { min-width: 0; }
.garden-backlinks { margin-top: 2.5rem; padding-top: 1.25rem; border-top: 1px solid var(--border); }
@media (max-width: 820px) {
  .garden-layout { grid-template-columns: 1fr; }
  .garden-sidebar { border-right: none; border-bottom: 1px solid var(--border); }
  .garden-prose .garden-columns { grid-template-columns: 1fr; }
}
`;

function renderDocumentMarkdownSource(
  doc: PublicSiteDocDetail,
  outlineNodes?: readonly OutlineNode[],
): string {
  const { bodyMarkdown } = parseMarkdownWithFrontmatter(doc.contentMarkdown);
  if (doc.kind === "outline" && outlineNodes && outlineNodes.length > 0) {
    const outlineMd = renderOutlineNodesToMarkdown(outlineNodes);
    return bodyMarkdown.trim() ? `${bodyMarkdown.trim()}\n\n${outlineMd}` : outlineMd;
  }
  return bodyMarkdown;
}

export async function buildStaticGardenZip(input: {
  readonly site: PublicSiteMeta;
  readonly spaces: readonly PublicSiteSpaceInfo[];
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly docs: readonly {
    readonly detail: PublicSiteDocDetail;
    readonly outlineNodes?: readonly OutlineNode[] | undefined;
  }[];
  readonly feedXml?: string | undefined;
}): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
  const summaries = input.docs.map((item) => item.detail);
  const filenameByDocId = buildGardenFilenameMap(summaries);
  const getDocFilename = (doc: Pick<PublicSiteDocSummary, "id" | "slug">): string =>
    filenameByDocId.get(doc.id) ?? resolveGardenDocFilename(doc);

  const files: Zippable = {
    "styles.css": strToU8(GARDEN_STATIC_CSS.trimStart()),
  };

  if (input.feedXml) {
    files["feed.xml"] = strToU8(input.feedXml);
  }

  const fieldLabelMap = new Map(input.schemaFields.map((field) => [field.key, field.label]));

  const renderSidebar = (activeDocId?: string) => {
    const spaceNameById = new Map(input.spaces.map((s) => [s.id, s.name]));
    const navItems = summaries
      .map((doc) => {
        const href = `./${getDocFilename(doc)}`;
        const activeClass = doc.id === activeDocId ? ' class="active"' : "";
        const spaceHint = spaceNameById.get(doc.spaceId);
        return `<li><a${activeClass} href="${escapeHtml(href)}">${escapeHtml(doc.title)}${spaceHint ? ` <small style="opacity:.6">(${escapeHtml(spaceHint)})</small>` : ""}</a></li>`;
      })
      .join("\n");
    const rssLink = input.feedXml
      ? `<p style="margin-top:1.25rem;font-size:0.8rem"><a href="./feed.xml">RSS Feed</a></p>`
      : "";
    return `<aside class="garden-sidebar">
  <a class="garden-brand" href="./index.html">${escapeHtml(input.site.title)}</a>
  ${input.site.subtitle ? `<p class="garden-subtitle">${escapeHtml(input.site.subtitle)}</p>` : ""}
  <ul class="garden-nav">${navItems}</ul>
  ${rssLink}
</aside>`;
  };

  const indexCards = summaries
    .map(
      (doc) => `<article style="padding:1rem 0;border-bottom:1px solid var(--border)">
  <h2 style="margin:0 0 0.35rem;font-size:1.15rem"><a href="./${escapeHtml(getDocFilename(doc))}">${escapeHtml(doc.title)}</a></h2>
  <p style="margin:0 0 0.5rem;color:var(--muted);font-size:0.9rem">${escapeHtml(doc.excerpt || "")}</p>
  <div class="garden-meta">
    <span>${escapeHtml(doc.updatedAt.slice(0, 10))}</span>
    ${doc.tags.map((tag) => `<span class="garden-badge">#${escapeHtml(tag)}</span>`).join("")}
  </div>
</article>`,
    )
    .join("\n");

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.site.title)}</title>
  <link rel="stylesheet" href="./styles.css" />
  ${input.feedXml ? `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(input.site.title)}" href="./feed.xml" />` : ""}
</head>
<body>
  <div class="garden-layout">
    ${renderSidebar()}
    <main class="garden-main">
      <section class="garden-article">
        <header>
          <h1>${escapeHtml(input.site.title)}</h1>
          ${input.site.subtitle ? `<p style="color:var(--muted)">${escapeHtml(input.site.subtitle)}</p>` : ""}
        </header>
        ${indexCards || "<p>No published notes yet.</p>"}
      </section>
    </main>
  </div>
</body>
</html>
`;
  files["index.html"] = strToU8(indexHtml);

  for (const item of input.docs) {
    const doc = item.detail;
    const rawMd = renderDocumentMarkdownSource(doc, item.outlineNodes);
    const bodyHtml = await renderGardenMarkdownToHtml(rawMd, {
      allDocs: summaries,
      embeddedViews: doc.embeddedViews,
      filenameByDocId,
    });
    const propertyEntries = Object.entries(doc.properties)
      .filter(([key]) => input.site.exposedFields.includes(key))
      .map(([key, val]) => {
        const label = fieldLabelMap.get(key) ?? key;
        const formatted = formatPropertyScalar(val);
        return formatted ? `<span class="garden-badge">${escapeHtml(label)}: ${escapeHtml(formatted)}</span>` : "";
      })
      .filter(Boolean)
      .join("");
    const backlinksHtml =
      doc.backlinks.length > 0
        ? `<section class="garden-backlinks">
  <h2>Backlinks</h2>
  <ul>
    ${doc.backlinks.map((b) => `<li><a href="./${escapeHtml(getDocFilename(b))}">${escapeHtml(b.title)}</a></li>`).join("\n")}
  </ul>
</section>`
        : "";

    const pageHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(doc.title)} — ${escapeHtml(input.site.title)}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <div class="garden-layout">
    ${renderSidebar(doc.id)}
    <main class="garden-main">
      <article class="garden-article">
        <header>
          <h1>${escapeHtml(doc.title)}</h1>
          <div class="garden-meta">
            <span>${escapeHtml(doc.updatedAt.slice(0, 10))}</span>
            ${doc.tags.map((tag) => `<span class="garden-badge">#${escapeHtml(tag)}</span>`).join("")}
            ${propertyEntries}
          </div>
        </header>
        <div class="garden-prose">${bodyHtml}</div>
        ${backlinksHtml}
      </article>
    </main>
  </div>
</body>
</html>
`;
    files[getDocFilename(doc)] = strToU8(pageHtml);
  }

  return {
    filename: `${input.site.slug}-garden.zip`,
    bytes: zipSync(files, { level: 6 }),
  };
}
