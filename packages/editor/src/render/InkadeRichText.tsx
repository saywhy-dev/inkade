"use client";

import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import type { PluggableList } from "unified";
import { registerMarginaliaSlots } from "../core/marginalia-slots.tsx";
import { GFM_CALLOUT_SPEC_MAP, type GfmCalloutKind } from "../markdown/block-specs.ts";
import { stabilizeStreamingMarkdown } from "../markdown/code-mask.ts";
import {
  createInkadeLightRemarkPlugins,
  createInkadeMarkdownUrlTransform,
  INKADE_CITATION_REGEX,
  type MdastNode,
  type MdastRoot,
} from "../markdown/syntax.ts";
import {
  RICH_TEXT_COMPONENTS,
  RichTextContext,
  type RichTextContextValue,
} from "./rich-text-renderers.tsx";

export { stabilizeStreamingMarkdown };

export interface InkadeRichTextProps {
  readonly markdown: string;
  readonly streaming?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly hideTags?: boolean | undefined;
  readonly className?: string | undefined;
  readonly renderCitation?: ((index: number) => React.ReactNode) | undefined;
  readonly onOpenWikilink?:
    | ((targetSlugOrTitle: string, event?: React.MouseEvent) => void)
    | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, event?: React.MouseEvent) => void) | undefined;
  readonly onOpenAdeThread?: ((bindingId: string, event?: React.MouseEvent) => void) | undefined;
  readonly onOpenLink?: ((url: string, event?: React.MouseEvent) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
}

const SKIPPED_CITATION_NODES = new Set([
  "code",
  "inlineCode",
  "html",
  "link",
  "linkReference",
  "definition",
  "math",
  "inlineMath",
]);

function splitTextIntoCitationNodes(value: string): MdastNode[] | null {
  if (!value.includes("[")) return null;
  INKADE_CITATION_REGEX.lastIndex = 0;
  const nodes: MdastNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let matchedAny = false;

  while ((match = INKADE_CITATION_REGEX.exec(value)) !== null) {
    const rawNum = match[1];
    if (!rawNum) continue;
    const indexNum = Number.parseInt(rawNum, 10);
    if (indexNum <= 0) continue;

    matchedAny = true;
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: value.slice(lastIndex, match.index) });
    }
    nodes.push({
      type: "inkadeCitation",
      data: {
        hName: "inkade-citation",
        hProperties: { "data-cite-index": String(indexNum) },
      },
      children: [{ type: "text", value: `[${indexNum}]` }],
    });
    lastIndex = match.index + match[0].length;
  }

  if (!matchedAny) return null;
  if (lastIndex < value.length) {
    nodes.push({ type: "text", value: value.slice(lastIndex) });
  }
  return nodes;
}

function transformCitationsInChildren(children: MdastNode[]): void {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child || SKIPPED_CITATION_NODES.has(child.type)) continue;
    if (child.type === "text" && typeof child.value === "string") {
      const replacement = splitTextIntoCitationNodes(child.value);
      if (replacement) {
        children.splice(i, 1, ...replacement);
        i += replacement.length - 1;
      }
      continue;
    }
    if (Array.isArray(child.children)) {
      transformCitationsInChildren(child.children);
    }
  }
}

function remarkInkadeCitations(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    transformCitationsInChildren(tree.children);
  };
}

let cachedMathPluginsPromise: Promise<{
  readonly remarkMath: PluggableList[number];
  readonly rehypeKatex: PluggableList[number];
}> | null = null;

function loadMathPluginsLazy(): Promise<{
  readonly remarkMath: PluggableList[number];
  readonly rehypeKatex: PluggableList[number];
}> {
  if (!cachedMathPluginsPromise) {
    cachedMathPluginsPromise = Promise.all([
      import("remark-math"),
      import("rehype-katex"),
    ])
      .then(([remarkMod, rehypeMod]) => ({
        remarkMath: remarkMod.default as PluggableList[number],
        rehypeKatex: rehypeMod.default as PluggableList[number],
      }))
      .catch((error: unknown) => {
        cachedMathPluginsPromise = null;
        console.warn("[InkadeRichText] Failed to load KaTeX/math plugins lazily:", error);
        throw error;
      });
  }
  return cachedMathPluginsPromise;
}

const BASE_REMARK_PLUGINS = createInkadeLightRemarkPlugins({ includeInkadeSyntax: true });
const BASE_WITH_CITATIONS_REMARK_PLUGINS: PluggableList = [
  ...BASE_REMARK_PLUGINS,
  remarkInkadeCitations,
];
const URL_TRANSFORM = createInkadeMarkdownUrlTransform({ allowInkadeSchemes: true });

/**
 * Lightweight AST-based Markdown renderer (`@inkade/editor/render`) supporting callouts,
 * `==highlight==`, `[[wikilink]]`, `ade-thread:`, GFM tables/tasklists, citation slots,
 * streaming partial-fence tolerance, and strictly on-demand lazy KaTeX loading.
 */
export function InkadeRichText({
  markdown,
  streaming = false,
  compact = false,
  hideTags = false,
  className,
  renderCitation,
  onOpenWikilink,
  onOpenDocument,
  onOpenAdeThread,
  onOpenLink,
  onClickTag,
}: InkadeRichTextProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasCitationRenderer = Boolean(renderCitation);
  const normalizedMarkdown = useMemo(
    () =>
      streaming || markdown.includes("```") || markdown.includes("~~~")
        ? stabilizeStreamingMarkdown(markdown)
        : markdown,
    [markdown, streaming],
  );

  const hasMathSyntax = useMemo(() => /(^|[^\\])\$/.test(normalizedMarkdown), [normalizedMarkdown]);
  const [mathPlugins, setMathPlugins] = useState<{
    readonly remarkMath: PluggableList[number];
    readonly rehypeKatex: PluggableList[number];
  } | null>(null);

  useEffect(() => {
    if (!hasMathSyntax || mathPlugins) return;
    let cancelled = false;
    void loadMathPluginsLazy()
      .then((loaded) => {
        if (!cancelled) {
          setMathPlugins(loaded);
        }
      })
      .catch(() => {
        // Already warned & cache cleared inside loadMathPluginsLazy for subsequent retries.
      });
    return () => {
      cancelled = true;
    };
  }, [hasMathSyntax, mathPlugins]);

  const callbacksRef = useRef({
    renderCitation,
    onOpenWikilink,
    onOpenDocument,
    onOpenAdeThread,
    onOpenLink,
    onClickTag,
  });
  useEffect(() => {
    callbacksRef.current = {
      renderCitation,
      onOpenWikilink,
      onOpenDocument,
      onOpenAdeThread,
      onOpenLink,
      onClickTag,
    };
  });

  const calloutTitles = useMemo<Readonly<Record<GfmCalloutKind, string>>>(
    () => ({
      note: t(GFM_CALLOUT_SPEC_MAP.note.i18nKey),
      tip: t(GFM_CALLOUT_SPEC_MAP.tip.i18nKey),
      important: t(GFM_CALLOUT_SPEC_MAP.important.i18nKey),
      warning: t(GFM_CALLOUT_SPEC_MAP.warning.i18nKey),
      caution: t(GFM_CALLOUT_SPEC_MAP.caution.i18nKey),
    }),
    [t],
  );

  const remarkPlugins = useMemo<PluggableList>(() => {
    const base = hasCitationRenderer
      ? BASE_WITH_CITATIONS_REMARK_PLUGINS
      : BASE_REMARK_PLUGINS;
    return hasMathSyntax && mathPlugins ? [mathPlugins.remarkMath, ...base] : base;
  }, [hasCitationRenderer, hasMathSyntax, mathPlugins]);

  const rehypePlugins = useMemo<PluggableList>(
    () => (hasMathSyntax && mathPlugins ? [mathPlugins.rehypeKatex] : []),
    [hasMathSyntax, mathPlugins],
  );

  const contextValue = useMemo<RichTextContextValue>(
    () => ({ compact, hideTags, calloutTitles, callbacksRef }),
    [compact, hideTags, calloutTitles],
  );

  return (
    <RichTextContext.Provider value={contextValue}>
      <div
        className={cn(
          "inkade-rich-text min-w-0 max-w-full leading-relaxed [overflow-wrap:anywhere] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_code]:rounded [&_code]:bg-muted/80 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.88em] [&_h1]:mt-3 [&_h1]:mb-1.5 [&_h1]:font-semibold [&_h2]:mt-2.5 [&_h2]:mb-1 [&_h2]:font-semibold [&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:font-medium [&_li]:my-0.5 [&_mark]:rounded-sm [&_mark]:bg-amber-500/20 [&_mark]:px-0.5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_td]:border [&_td]:border-border/60 [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border/60 [&_th]:bg-muted/50 [&_th]:px-2 [&_th]:py-1 [&_th]:font-medium [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5",
          compact ? "text-xs" : "text-sm",
          className,
        )}
        data-slot="inkade-rich-text"
      >
        <Markdown
          components={RICH_TEXT_COMPONENTS}
          rehypePlugins={rehypePlugins}
          remarkPlugins={remarkPlugins}
          urlTransform={URL_TRANSFORM}
        >
          {normalizedMarkdown}
        </Markdown>
      </div>
    </RichTextContext.Provider>
  );
}

registerMarginaliaSlots({ RichText: InkadeRichText });
