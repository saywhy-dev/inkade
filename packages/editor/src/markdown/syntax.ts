import {
  GFM_CALLOUT_HEADER_REGEX,
  INKADE_BLOCK_REF_REGEX,
  INKADE_CITATION_REGEX,
  INKADE_HIGHLIGHT_REGEX,
  INKADE_WIKILINK_REGEX,
  isSafeExportHref,
  isSafeExternalDeepLink,
  maskMarkdownCodeBlocksAndSpans,
  normalizeCalloutKind,
  parseWikilinkInner,
  remarkInkadeHighlights,
  remarkInkadeWikilinks,
  type CalloutIconId,
  type GfmCalloutKind,
  type GfmCalloutSpec,
  type HighlightColorSpec,
  type MdastBlockquoteNode,
  type MdastLinkNode,
  type MdastNode,
  type MdastParagraphNode,
  type MdastRoot,
  type MdastTextNode,
  type ParsedWikilink,
} from "@inkade/core";
import remarkGfm from "remark-gfm";
import type { PluggableList } from "unified";
import { remarkInkadeContainers } from "./syntax-containers.ts";

export {
  GFM_CALLOUT_HEADER_REGEX as INKADE_CALLOUT_HEADER_REGEX,
  INKADE_BLOCK_REF_REGEX,
  INKADE_CITATION_REGEX,
  INKADE_HIGHLIGHT_REGEX,
  INKADE_WIKILINK_REGEX,
  maskMarkdownCodeBlocksAndSpans,
  parseWikilinkInner,
  remarkInkadeContainers,
  remarkInkadeHighlights,
  remarkInkadeWikilinks,
  type CalloutIconId,
  type GfmCalloutKind,
  type GfmCalloutSpec,
  type HighlightColorSpec,
  type MdastBlockquoteNode,
  type MdastLinkNode,
  type MdastNode,
  type MdastParagraphNode,
  type MdastRoot,
  type MdastTextNode,
  type ParsedWikilink,
};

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
          const match = GFM_CALLOUT_HEADER_REGEX.exec(firstInline.value);
          if (match) {
            const kind = normalizeCalloutKind(match[1]);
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
 * blockquotes into structured semantic callout metadata.
 */
export function remarkInkadeCallouts(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    transformCalloutsInChildren(tree.children);
  };
}

export function remarkInkadeAgentMentions(): (tree: MdastRoot) => void {
  const walkChildren = (children: MdastNode[]): void => {
    for (let i = 0; i < children.length; i += 1) {
      const curr = children[i];
      if (!curr) continue;
      const next = children[i + 1];
      if (
        curr.type === "text" &&
        typeof curr.value === "string" &&
        next?.type === "link" &&
        typeof next.url === "string" &&
        next.url.startsWith("binding:") &&
        /(?:^|\s)@$/.test(curr.value)
      ) {
        const bindingId = next.url.slice("binding:".length).trim();
        if (bindingId) {
          curr.value = curr.value.slice(0, -1);
          next.url = `ade-thread:${encodeURIComponent(bindingId)}`;
          const firstChild = next.children?.[0];
          if (firstChild && firstChild.type === "text" && typeof firstChild.value === "string") {
            if (!firstChild.value.startsWith("@")) {
              firstChild.value = `@${firstChild.value}`;
            }
          } else {
            next.children = [{ type: "text", value: `@${bindingId}` }];
          }
          if (!curr.value) {
            children.splice(i, 1);
            i -= 1;
          }
          continue;
        }
      }
      if (Array.isArray(curr.children)) {
        walkChildren(curr.children);
      }
    }
  };
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    walkChildren(tree.children);
  };
}

/**
 * Lightweight zero-heavy-dep remark plugins shared by `@inkade/editor/render` (`<InkadeRichText>`)
 * without statically importing `remark-math` or `rehype-katex`.
 */
export function createInkadeLightRemarkPlugins(options?: {
  readonly includeInkadeSyntax?: boolean | undefined;
}): PluggableList {
  const includeInkadeSyntax = options?.includeInkadeSyntax ?? true;
  const plugins: PluggableList = [remarkGfm];
  if (includeInkadeSyntax) {
    plugins.push(
      remarkInkadeContainers,
      remarkInkadeCallouts,
      remarkInkadeHighlights,
      remarkInkadeWikilinks,
      remarkInkadeAgentMentions,
    );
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
    const trimmed = url.trim();
    if (!trimmed || trimmed.startsWith("//")) return "";
    if (
      allowInkadeSchemes &&
      (trimmed.startsWith("wikilink:") ||
        trimmed.startsWith("ade-thread:") ||
        trimmed.startsWith("binding:"))
    ) {
      return trimmed;
    }
    return isSafeExportHref(trimmed) || isSafeExternalDeepLink(trimmed) ? trimmed : "";
  };
}
