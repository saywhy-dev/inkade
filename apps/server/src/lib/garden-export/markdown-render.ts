import type { Link, PhrasingContent, Root, RootContent, Text } from "mdast";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { codeToHast } from "shiki";
import { unified } from "unified";
import {
  parseMarkdownWithFrontmatter,
  rehypeSafeUrlAttributes,
  slugifyTitle,
  type PublicSiteDocSummary,
  type ViewQueryResponse,
} from "@inkade/core";
import { splitObsidianWikiLinkTokens } from "../wikilink-ast.ts";
import { GARDEN_MARKDOWN_PARSER, remarkTransformInkadeContainers } from "./containers.ts";
import { buildGardenFilenameMap, resolveGardenDocFilename } from "./html-template.ts";

function buildInkadeViewTableNodes(
  node: Extract<RootContent, { type: "code" }>,
  embeddedViews?: Readonly<Record<string, ViewQueryResponse>>,
): RootContent[] {
  const view = embeddedViews?.[node.value] ?? embeddedViews?.[node.value.trim()];
  if (!view || view.documents.length === 0) return [];
  const header = "| Title | Kind | Tags | Updated |";
  const sep = "| --- | --- | --- | --- |";
  const rows = view.documents.slice(0, 50).map((doc) => {
    const tags = doc.tags.join(", ");
    return `| ${doc.title.replace(/\|/g, "\\|")} | ${doc.kind} | ${tags} | ${doc.updatedAt.slice(0, 10)} |`;
  });
  return GARDEN_MARKDOWN_PARSER.parse([header, sep, ...rows].join("\n")).children;
}

function remarkExpandInkadeViews(embeddedViews?: Readonly<Record<string, ViewQueryResponse>>) {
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
  const segments = splitObsidianWikiLinkTokens(value);
  if (!segments) return null;

  const nodes: PhrasingContent[] = [];
  for (const segment of segments) {
    if (segment.kind === "text") {
      nodes.push({ type: "text", value: segment.value } satisfies Text);
      continue;
    }
    const { link } = segment;
    if (link.isEmbed) {
      nodes.push({ type: "text", value: "!" } satisfies Text);
    }
    const label = link.alias ?? (link.anchor ? `${link.target}#${link.anchor}` : link.target);
    const targetDoc = targetByName.get(link.target.toLowerCase());
    if (!targetDoc) {
      nodes.push({ type: "text", value: label } satisfies Text);
    } else {
      const targetFilename = filenameByDocId.get(targetDoc.id) ?? resolveGardenDocFilename(targetDoc);
      const anchorFragment = link.anchor ? `#${slugifyTitle(link.anchor)}` : "";
      nodes.push({
        type: "link",
        url: `./${targetFilename}${anchorFragment}`,
        children: [{ type: "text", value: label }],
      } satisfies Link);
    }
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
        if (expanded) out.push(...expanded);
        else out.push(child);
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
    if (node.type === "code" || node.type === "html" || node.type === "definition") return;
    if (node.type === "paragraph" || node.type === "heading" || node.type === "inkadeSummary") {
      node.children = rewritePhrasing(node.children);
      return;
    }
    if (node.type === "table") {
      for (const row of node.children) {
        for (const cell of row.children) cell.children = rewritePhrasing(cell.children);
      }
      return;
    }
    if (node.type === "blockquote" || node.type === "inkadeDetails" || node.type === "inkadeColumn") {
      for (const child of node.children) walkBlock(child);
      return;
    }
    if (node.type === "inkadeColumns") {
      for (const col of node.children) {
        for (const child of col.children) walkBlock(child);
      }
      return;
    }
    if (node.type === "list") {
      for (const item of node.children) {
        for (const child of item.children) walkBlock(child);
      }
    }
  };

  return (tree: Root): void => {
    for (const child of tree.children) walkBlock(child);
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

const isHastText = (node: HastChildNode): node is HastTextNode =>
  node.type === "text" && typeof (node as { value?: unknown }).value === "string";

const isHastElement = (node: HastChildNode): node is HastElementNode =>
  node.type === "element" && typeof (node as { tagName?: unknown }).tagName === "string";

function extractCodeText(node: HastElementNode): string {
  let out = "";
  for (const child of node.children ?? []) {
    if (isHastText(child)) out += child.value;
    else if (isHastElement(child)) out += extractCodeText(child);
  }
  return out;
}

async function highlightCodeElement(codeEl: HastElementNode): Promise<HastChildNode | null> {
  const rawClassName = codeEl.properties?.className;
  const classNames = Array.isArray(rawClassName) ? rawClassName.map((item) => String(item)) : [];
  const langClass = classNames.find((c: string) => c.startsWith("language-"));
  const rawLang = langClass ? langClass.slice("language-".length).trim().toLowerCase() : "text";
  if (rawLang === "mermaid") return null;

  const codeText = extractCodeText(codeEl).replace(/\n$/, "");
  try {
    const hast = (await codeToHast(codeText, {
      lang: rawLang || "text",
      themes: { light: "github-light", dark: "github-dark" },
    })) as { readonly children: readonly HastChildNode[] };
    return hast.children.find((child) => isHastElement(child)) ?? null;
  } catch {
    // Unsupported or unrecognized Shiki grammar falls back to plain HTML <pre><code>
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
        if (node.children) await visitChildren(node.children);
      }
    };
    if (Array.isArray(root?.children)) await visitChildren(root.children);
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
    // Drop every unsafe `href`/`src` (javascript:, vbscript:, data:text/html, data:image/svg+xml, etc.) before serialization.
    .use(rehypeSafeUrlAttributes)
    .use(rehypeStringify)
    .process(bodyMarkdown);

  return String(file);
}
