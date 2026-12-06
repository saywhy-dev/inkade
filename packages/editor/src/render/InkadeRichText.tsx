"use client";

import { asDocumentId, safeDecodeUriComponent, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Checkbox, cn, TagPill } from "@inkade/ui";
import { DangerCircleIcon } from "@solar-icons/react/linear/danger-circle";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { InfoCircleIcon } from "@solar-icons/react/linear/info-circle";
import { LightbulbIcon } from "@solar-icons/react/linear/lightbulb";
import { ShieldWarningIcon } from "@solar-icons/react/linear/shield-warning";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import React, {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Markdown from "react-markdown";
import type { PluggableList } from "unified";
import {
  createInkadeLightRemarkPlugins,
  createInkadeMarkdownUrlTransform,
  type GfmCalloutKind,
  type MdastNode,
  type MdastRoot,
} from "../markdown/syntax.ts";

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

const CALLOUT_META: Readonly<
  Record<
    GfmCalloutKind,
    { readonly icon: React.ComponentType<{ className?: string }>; readonly titleClass: string }
  >
> = {
  note: { icon: InfoCircleIcon, titleClass: "text-info-text" },
  tip: { icon: LightbulbIcon, titleClass: "text-success-text" },
  important: { icon: DangerCircleIcon, titleClass: "text-violet-600 dark:text-violet-400" },
  warning: { icon: DangerTriangleIcon, titleClass: "text-warning-text" },
  caution: { icon: ShieldWarningIcon, titleClass: "text-destructive-text" },
};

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

/**
 * Closes any trailing unclosed fenced code block during active streaming
 * so partial markdown buffers remain readable and properly styled.
 */
export function stabilizeStreamingMarkdown(markdown: string): string {
  const lines = markdown.split("\n");
  let openChar: "`" | "~" | null = null;
  let openLen = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.replace(/\r$/, "").trimStart();
    if (openChar === null) {
      const openMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (openMatch?.[1]) {
        const marker = openMatch[1];
        const ch = marker[0] as "`" | "~";
        const info = openMatch[2] ?? "";
        if (ch !== "`" || !info.includes("`")) {
          openChar = ch;
          openLen = marker.length;
        }
      }
    } else {
      const closeMatch = /^(`{3,}|~{3,})[ \t]*$/.exec(trimmed);
      if (closeMatch?.[1] && closeMatch[1][0] === openChar && closeMatch[1].length >= openLen) {
        openChar = null;
        openLen = 0;
      }
    }
  }

  if (openChar === null) return markdown;
  const suffix = markdown.endsWith("\n") ? "" : "\n";
  return `${markdown}${suffix}${openChar.repeat(openLen)}\n`;
}

function splitTextIntoCitationNodes(value: string): MdastNode[] | null {
  if (!value.includes("[")) return null;
  const citeRegex = /\[(\d{1,3})\](?!\()/g;
  const nodes: MdastNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let matchedAny = false;

  while ((match = citeRegex.exec(value)) !== null) {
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
    ]).then(([remarkMod, rehypeMod]) => ({
      remarkMath: remarkMod.default as PluggableList[number],
      rehypeKatex: rehypeMod.default as PluggableList[number],
    }));
  }
  return cachedMathPluginsPromise;
}

interface RichTextContextValue {
  readonly compact: boolean;
  readonly hideTags: boolean;
  readonly calloutTitles: Readonly<Record<GfmCalloutKind, string>>;
  readonly callbacksRef: React.RefObject<{
    readonly renderCitation?: ((index: number) => React.ReactNode) | undefined;
    readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
    readonly onOpenDocument?: ((docId: DocumentId, event?: React.MouseEvent) => void) | undefined;
    readonly onOpenAdeThread?: ((bindingId: string, event?: React.MouseEvent) => void) | undefined;
    readonly onOpenLink?: ((url: string, event?: React.MouseEvent) => void) | undefined;
    readonly onClickTag?: ((tag: string) => void) | undefined;
  }>;
}

const RichTextContext = createContext<RichTextContextValue | null>(null);

const BASE_REMARK_PLUGINS = createInkadeLightRemarkPlugins({ includeInkadeSyntax: true });
const BASE_WITH_CITATIONS_REMARK_PLUGINS: PluggableList = [
  ...BASE_REMARK_PLUGINS,
  remarkInkadeCitations,
];
const URL_TRANSFORM = createInkadeMarkdownUrlTransform({ allowInkadeSchemes: true });

function RichBlockquote({
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"blockquote">): React.ReactElement {
  const ctx = useContext(RichTextContext);
  const props = rest as Record<string, unknown>;
  const calloutKind = props["data-callout"] as GfmCalloutKind | undefined;
  const customTitle = props["data-callout-title"] as string | undefined;

  if (calloutKind && CALLOUT_META[calloutKind] && ctx) {
    const meta = CALLOUT_META[calloutKind];
    const Icon = meta.icon;
    return (
      <div
        className="inkade-callout my-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs"
        data-callout={calloutKind}
      >
        <div className={cn("mb-1 flex items-center gap-1.5 font-semibold", meta.titleClass)}>
          <Icon className="size-3.5 shrink-0" />
          <span>{customTitle || ctx.calloutTitles[calloutKind]}</span>
        </div>
        <div className="[&>p:first-child]:mt-0 [&>p:last-child]:mb-0">{children}</div>
      </div>
    );
  }
  return (
    <blockquote
      className="my-2 border-l-2 border-border pl-3 text-muted-foreground italic"
      {...rest}
    >
      {children}
    </blockquote>
  );
}

function RichAnchor({
  href,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"a">): React.ReactElement {
  const ctx = useContext(RichTextContext);

  if (href?.startsWith("ade-thread:")) {
    const [idPart] = href.slice("ade-thread:".length).split("?");
    const bindingId = safeDecodeUriComponent(idPart ?? "");
    return (
      <button
        className="mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded-full border border-primary/25 bg-brand-subtle px-2 py-0.5 text-xs font-medium text-brand-subtle-foreground hover:bg-brand-subtle/80"
        onClick={(e) => {
          e.stopPropagation();
          ctx?.callbacksRef.current.onOpenAdeThread?.(bindingId, e);
        }}
        type="button"
      >
        <SparklesIcon className="size-3" />
        <span>{children}</span>
      </button>
    );
  }

  if (href?.startsWith("wikilink:")) {
    const fullTarget = safeDecodeUriComponent(href.slice("wikilink:".length));
    return (
      <button
        className="inline cursor-pointer rounded bg-brand-subtle/70 px-1 py-[1px] font-medium text-brand-subtle-foreground underline decoration-primary/40 underline-offset-2 [box-decoration-break:clone] hover:bg-brand-subtle hover:decoration-primary"
        data-wikilink={fullTarget}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          ctx?.callbacksRef.current.onOpenWikilink?.(fullTarget, e);
        }}
        type="button"
      >
        {children}
      </button>
    );
  }

  const internalDocMatch = href
    ? /^\/docs\/([^/?#]+)|^inkade:\/\/doc\/([^/?#]+)/i.exec(href)
    : null;
  const matchedDocId = internalDocMatch
    ? safeDecodeUriComponent(internalDocMatch[1] ?? internalDocMatch[2] ?? "")
    : null;
  const isInternalDocHref = Boolean(matchedDocId && matchedDocId !== "new");
  const isExternal = Boolean(href && /^https?:\/\//i.test(href));
  const isInternal = Boolean(href && (href.startsWith("/") || href.startsWith("inkade://")));
  return (
    <a
      className="text-primary underline decoration-primary/45 underline-offset-2 hover:decoration-primary"
      href={href}
      onClick={(e) => {
        if (!href) return;
        const cb = ctx?.callbacksRef.current;
        if (isInternalDocHref && matchedDocId && cb?.onOpenDocument) {
          e.preventDefault();
          e.stopPropagation();
          cb.onOpenDocument(asDocumentId(matchedDocId), e);
          return;
        }
        if (isInternal && cb?.onOpenLink) {
          e.preventDefault();
          e.stopPropagation();
          cb.onOpenLink(href, e);
        }
      }}
      rel={isExternal ? "noopener noreferrer" : undefined}
      target={isExternal ? "_blank" : undefined}
      {...rest}
    >
      {children}
    </a>
  );
}

function RichCitation({
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"span"> & {
  readonly "data-cite-index"?: string | undefined;
}): React.ReactElement {
  const ctx = useContext(RichTextContext);
  const rawIdx = rest["data-cite-index"];
  const index = rawIdx ? Number.parseInt(rawIdx, 10) : 0;
  const rendered =
    index > 0 ? ctx?.callbacksRef.current.renderCitation?.(index) : undefined;
  return rendered ? <Fragment>{rendered}</Fragment> : <Fragment>{children}</Fragment>;
}

function RichTagSpan({
  children,
  className,
  ...rest
}: React.ComponentPropsWithoutRef<"span"> & { readonly "data-tag"?: string | undefined }): React.ReactElement | null {
  const ctx = useContext(RichTextContext);
  const tag = rest["data-tag"];
  if (tag) {
    if (ctx?.hideTags) return null;
    return (
      <TagPill
        onClick={
          ctx?.callbacksRef.current.onClickTag
            ? () => ctx.callbacksRef.current.onClickTag?.(tag)
            : undefined
        }
        size="sm"
        tag={tag}
      />
    );
  }
  return (
    <span className={className} {...rest}>
      {children}
    </span>
  );
}

function RichTable({
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"table">): React.ReactElement {
  return (
    <div className="inkade-table-wrap my-2 overflow-x-auto rounded-md border border-border/70" tabIndex={0}>
      <table className="w-full border-collapse text-left text-xs" {...rest}>
        {children}
      </table>
    </div>
  );
}

function RichPre({
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"pre">): React.ReactElement {
  return (
    <pre
      className="my-2 overflow-x-auto rounded-md border border-border/70 bg-muted/60 p-2.5 font-mono text-[11.5px] leading-relaxed text-foreground"
      tabIndex={0}
      {...rest}
    >
      {children}
    </pre>
  );
}

function RichInput(props: React.ComponentPropsWithoutRef<"input">): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (props.type === "checkbox") {
    const label =
      props["aria-label"] ??
      (props.checked
        ? t("reader.taskCheckboxCheckedAria")
        : t("reader.taskCheckboxUncheckedAria"));
    return (
      <Checkbox
        aria-label={label}
        checked={Boolean(props.checked)}
        className="mr-1.5 inline-flex align-middle"
        disabled
      />
    );
  }
  return null;
}

const RICH_TEXT_COMPONENTS: Record<string, React.ComponentType<never>> = {
  a: RichAnchor as React.ComponentType<never>,
  blockquote: RichBlockquote as React.ComponentType<never>,
  input: RichInput as React.ComponentType<never>,
  pre: RichPre as React.ComponentType<never>,
  table: RichTable as React.ComponentType<never>,
  span: RichTagSpan as React.ComponentType<never>,
  "inkade-citation": RichCitation as React.ComponentType<never>,
};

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
    () => (streaming || markdown.includes("```") || markdown.includes("~~~") ? stabilizeStreamingMarkdown(markdown) : markdown),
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
      .catch(() => {});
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
  callbacksRef.current = {
    renderCitation,
    onOpenWikilink,
    onOpenDocument,
    onOpenAdeThread,
    onOpenLink,
    onClickTag,
  };

  const calloutTitles = useMemo<Readonly<Record<GfmCalloutKind, string>>>(
    () => ({
      note: t("reader.calloutNote"),
      tip: t("reader.calloutTip"),
      important: t("reader.calloutImportant"),
      warning: t("reader.calloutWarning"),
      caution: t("reader.calloutCaution"),
    }),
    [t],
  );

  const remarkPlugins = useMemo<PluggableList>(() => {
    const base = hasCitationRenderer
      ? BASE_WITH_CITATIONS_REMARK_PLUGINS
      : BASE_REMARK_PLUGINS;
    if (hasMathSyntax && mathPlugins) {
      return [mathPlugins.remarkMath, ...base];
    }
    return base;
  }, [hasCitationRenderer, hasMathSyntax, mathPlugins]);

  const rehypePlugins = useMemo<PluggableList>(() => {
    if (hasMathSyntax && mathPlugins) {
      return [mathPlugins.rehypeKatex];
    }
    return [];
  }, [hasMathSyntax, mathPlugins]);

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
