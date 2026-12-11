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
import {
  remarkInkadeAgentMentions,
  remarkInkadeCallouts,
  remarkInkadeContainers,
  remarkInkadeHighlights,
  remarkInkadeWikilinks,
} from "../markdown/syntax.ts";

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
