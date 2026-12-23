"use client";
import type { EffectiveTheme } from "@inkade/core/pure";

import { asDocumentId, safeDecodeUriComponent } from "@inkade/core/pure";
import {
  INKADE_ARTIFACT_FENCE_LANG,
  INKADE_PENDING_FENCE_LANG,
  INKADE_TASK_FENCE_LANG,
  parseInkadeArtifactPayload,
  parseInkadePendingPayload,
  parseInkadeTaskPayload,
} from "@inkade/core/editor-lite";
import type {
  AdeThreadBinding,
  ArtifactSandboxTicket,
  DocumentArtifactId,
  DocumentId,
  ReaderPaperModePref,
  Space,
  SubmitArtifactCommentInput,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import {
  Checkbox,
  cn,
  PreviewCard,
  PreviewCardTrigger,
} from "@inkade/ui";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  InfoCircleIcon,
  LightbulbIcon,
  ShieldWarningIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import React, {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Markdown from "react-markdown";
import rehypeSlug from "rehype-slug";
import type { PluggableList } from "unified";
import type { TagColorResolver } from "../../core/editor-surface-context.tsx";
import { DocumentHoverPreviewPopup } from "../../render/DocumentHoverPreviewCard.tsx";
import { InkadeArtifactBlock } from "../../core/blocks/InkadeArtifactBlock.tsx";
import { InkadePendingBlock } from "../../core/blocks/InkadePendingBlock.tsx";
import { InkadeViewBlock } from "../../core/blocks/InkadeViewBlock.tsx";
import type { DispatchEntityCommentResult } from "../../core/marginalia-helpers.ts";
import type { TaskEmbedSummary } from "../../core/task-embed-types.ts";
import { InkadeTaskBlock } from "../../task-embed/InkadeTaskBlock.tsx";
import { useLazyMathPlugins, withLazyMathRemarkPlugins } from "../../core/katex-lazy.ts";
import {
  remarkInkadeRaggedTables,
  remarkInkadeTableBr,
} from "../../core/markdown-pipeline.ts";
import {
  createInkadeLightRemarkPlugins,
  createInkadeMarkdownUrlTransform,
  type GfmCalloutKind,
} from "../../markdown/syntax.ts";
import { MermaidBlock } from "./MermaidBlock.tsx";
import type { ReaderWorkspaceDoc } from "./reader-dom-helpers.ts";
import {
  findChecklistItemLineNumbers,
  lookupDocByKey,
  parseInternalDocHref,
} from "./reader-utils.ts";
import { ShikiCodeBlock } from "./ShikiCodeBlock.tsx";

export interface MemoizedProseProps {
  readonly renderedMarkdown: string;
  readonly theme: EffectiveTheme;
  readonly paperMode?: ReaderPaperModePref | undefined;
  readonly docsByKey: ReadonlyMap<string, ReaderWorkspaceDoc>;
  readonly spaceById: ReadonlyMap<string, Pick<Space, "id" | "name" | "color" | "icon">>;
  readonly workspaceDocs?: readonly ReaderWorkspaceDoc[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly embeddedTaskSnapshots?: Readonly<Record<string, TaskEmbedSummary>> | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onToggleChecklistItem?: ((itemIndex: number, nextChecked: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onOpenWikilink?: ((targetSlugOrTitle: string, event?: React.MouseEvent) => void) | undefined;
  readonly onSidePeekDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly onOpenBindingById?: ((bindingId: string) => void) | undefined;
}

const CALLOUT_META: Readonly<
  Record<GfmCalloutKind, { readonly icon: React.ComponentType<{ className?: string }>; readonly titleClass: string }>
> = {
  note: { icon: InfoCircleIcon, titleClass: "text-info-text" },
  tip: { icon: LightbulbIcon, titleClass: "text-success-text" },
  important: { icon: AlertCircleIcon, titleClass: "text-violet-600 dark:text-violet-400" },
  warning: { icon: AlertTriangleIcon, titleClass: "text-warning-text" },
  caution: { icon: ShieldWarningIcon, titleClass: "text-destructive-text" },
};

const BASE_REMARK_PLUGINS: PluggableList = [
  ...createInkadeLightRemarkPlugins({ includeInkadeSyntax: true }),
  remarkInkadeRaggedTables,
  remarkInkadeTableBr,
];
const BASE_REHYPE_PLUGINS: PluggableList = [rehypeSlug];
const markdownUrlTransform = createInkadeMarkdownUrlTransform();

interface MarkdownCallbacks {
  readonly onOpenWikilink?: ((targetSlugOrTitle: string, event?: React.MouseEvent) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onSidePeekDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenBindingById?: ((bindingId: string) => void) | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onToggleChecklistItem?: ((itemIndex: number, nextChecked: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
}

interface MarkdownRenderContextValue {
  readonly theme: EffectiveTheme;
  readonly paperMode: ReaderPaperModePref;
  readonly readOnly: boolean;
  readonly docsByKey: ReadonlyMap<string, ReaderWorkspaceDoc>;
  readonly spaceById: ReadonlyMap<string, Pick<Space, "id" | "name" | "color" | "icon">>;
  readonly bindingById: ReadonlyMap<string, AdeThreadBinding>;
  readonly bindings: readonly AdeThreadBinding[];
  readonly workspaceDocs: readonly ReaderWorkspaceDoc[];
  readonly spaces: readonly Pick<Space, "id" | "name" | "color" | "icon">[];
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly embeddedTaskSnapshots?: Readonly<Record<string, TaskEmbedSummary>> | undefined;
  readonly checklistLineIndexByLine: ReadonlyMap<number, number>;
  readonly calloutTitles: Readonly<Record<GfmCalloutKind, string>>;
  readonly callbacksRef: React.RefObject<MarkdownCallbacks>;
}

const MarkdownRenderContext = createContext<MarkdownRenderContextValue | null>(null);
const ChecklistItemIndexContext = createContext<number | undefined>(undefined);

function MarkdownPre({ children }: React.ComponentPropsWithoutRef<"pre">): React.ReactElement {
  return <>{children}</>;
}

interface MarkdownBlockquoteProps extends React.ComponentPropsWithoutRef<"blockquote"> {
  readonly "data-callout"?: GfmCalloutKind | undefined;
  readonly "data-callout-title"?: string | undefined;
}

function MarkdownBlockquote({
  children,
  "data-callout": calloutKind,
  "data-callout-title": customTitle,
  ...rest
}: MarkdownBlockquoteProps): React.ReactElement {
  const ctx = useContext(MarkdownRenderContext);
  if (calloutKind && CALLOUT_META[calloutKind] && ctx) {
    const meta = CALLOUT_META[calloutKind];
    const Icon = meta.icon;
    return (
      <div className="inkade-callout" data-callout={calloutKind}>
        <div className={cn("mb-1.5 flex items-center gap-1.5 text-xs font-semibold", meta.titleClass)}>
          <Icon className="size-3.5 shrink-0" />
          <span>{customTitle || ctx.calloutTitles[calloutKind]}</span>
        </div>
        <div className="[&>p:first-child]:mt-0 [&>p:last-child]:mb-0">{children}</div>
      </div>
    );
  }
  return <blockquote {...rest}>{children}</blockquote>;
}

function extractReactText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractReactText).join("");
  }
  return "";
}

function renderInkadeCodeFence(
  lang: string,
  rawText: string,
  theme: EffectiveTheme,
  ctx: MarkdownRenderContextValue | null,
): React.ReactElement | null {
  if (lang === "inkade-view") {
    const snapshot =
      ctx?.embeddedViewSnapshots?.[rawText] ??
      ctx?.embeddedViewSnapshots?.[rawText.trim()] ??
      undefined;
    const queryInkadeView = ctx?.callbacksRef.current.onQueryInkadeView;
    return (
      <InkadeViewBlock
        embeddedSnapshot={snapshot}
        onOpenDocument={(id, shareToken) => ctx?.callbacksRef.current.onOpenDocument?.(id, shareToken)}
        onOpenWikilink={(target, e) => ctx?.callbacksRef.current.onOpenWikilink?.(target, e)}
        onQueryInkadeView={queryInkadeView ? (spec) => queryInkadeView(spec) : undefined}
        rawYaml={rawText}
        spaces={ctx?.spaces}
        workspaceDocs={ctx?.workspaceDocs}
      />
    );
  }
  if (lang === INKADE_PENDING_FENCE_LANG) {
    const parsed = parseInkadePendingPayload(rawText);
    const matchedBinding = parsed.bindingId ? ctx?.bindingById.get(parsed.bindingId) : undefined;
    return (
      <InkadePendingBlock
        binding={matchedBinding}
        bindingId={parsed.bindingId}
        label={parsed.label}
        onOpenBinding={matchedBinding ? (binding) => ctx?.callbacksRef.current.onOpenBinding?.(binding) : undefined}
        pendingId={parsed.id}
        readOnly
        status={parsed.status}
      />
    );
  }
  if (lang === INKADE_TASK_FENCE_LANG) {
    const parsed = parseInkadeTaskPayload(rawText);
    const resolveTask = ctx?.callbacksRef.current.resolveTask;
    const toggleTask = ctx?.callbacksRef.current.onToggleTaskComplete;
    const openTask = ctx?.callbacksRef.current.onOpenTask;
    const openBinding = ctx?.callbacksRef.current.onOpenBinding;
    const task = parsed.id ? resolveTask?.(parsed.id) ?? ctx?.embeddedTaskSnapshots?.[parsed.id] ?? null : null;
    return (
      <InkadeTaskBlock
        bindings={ctx?.bindings}
        display={parsed.display}
        fallbackTitle={parsed.title}
        onOpenBinding={openBinding ? (binding) => openBinding(binding) : undefined}
        onOpenTask={openTask ? (taskId) => openTask(taskId) : undefined}
        onToggleComplete={toggleTask ? (taskId, nextCompleted) => toggleTask(taskId, nextCompleted) : undefined}
        readOnly={ctx?.readOnly ?? true}
        task={task}
        taskId={parsed.id}
      />
    );
  }
  if (lang === INKADE_ARTIFACT_FENCE_LANG) {
    const parsed = parseInkadeArtifactPayload(rawText);
    const issueTicket = ctx?.callbacksRef.current.onIssueArtifactTicket;
    const submitComment = ctx?.callbacksRef.current.onSubmitArtifactComment;
    const openSecurity = ctx?.callbacksRef.current.onOpenSecuritySettings;
    return (
      <InkadeArtifactBlock
        artifactId={parsed.id}
        heightPx={parsed.height}
        onIssueTicket={issueTicket ? (id: DocumentArtifactId) => issueTicket(id) : undefined}
        onOpenSecuritySettings={openSecurity ? () => openSecurity() : undefined}
        onSubmitComment={submitComment ? (id: DocumentArtifactId, input: SubmitArtifactCommentInput) => submitComment(id, input) : undefined}
        paperMode={ctx?.paperMode}
        readOnly
        theme={theme}
        title={parsed.title}
      />
    );
  }
  return null;
}

function MarkdownCode({
  className: codeClassName,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"code">): React.ReactElement {
  const ctx = useContext(MarkdownRenderContext);
  const match = /language-([^\s]+)/.exec(codeClassName ?? "");
  const rawText = extractReactText(children).replace(/\n$/, "");
  const isBlock = Boolean(match) || rawText.includes("\n");

  if (!isBlock) {
    return (
      <code className={codeClassName} {...rest}>
        {children}
      </code>
    );
  }

  const theme = ctx?.theme ?? "light";
  const lang = (match?.[1] ?? "text").toLowerCase();
  const inkadeFence = renderInkadeCodeFence(lang, rawText, theme, ctx);
  if (inkadeFence) return inkadeFence;
  if (lang === "mermaid") return <MermaidBlock chart={rawText} theme={theme} />;
  return <ShikiCodeBlock code={rawText} language={lang} theme={theme} />;
}

function MarkdownTable({
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"table">): React.ReactElement {
  return (
    <div className="inkade-table-wrap" tabIndex={0}>
      <table {...rest}>{children}</table>
    </div>
  );
}

interface HastPositionNode {
  readonly position?: { readonly start?: { readonly line?: number } } | undefined;
  readonly tagName?: string | undefined;
  readonly properties?: Readonly<Record<string, unknown>> | undefined;
  readonly children?: readonly HastPositionNode[] | undefined;
}

function readTaskCheckboxChecked(node: HastPositionNode | undefined): boolean {
  if (!node?.children) return false;
  for (const child of node.children) {
    if (child.tagName === "input" && child.properties?.type === "checkbox") {
      return Boolean(child.properties.checked);
    }
    if (child.tagName === "p" && readTaskCheckboxChecked(child)) {
      return true;
    }
  }
  return false;
}

function MarkdownInput(
  props: React.ComponentPropsWithoutRef<"input"> & { readonly node?: HastPositionNode | undefined },
): React.ReactElement | null {
  const ctx = useContext(MarkdownRenderContext);
  const itemIndex = useContext(ChecklistItemIndexContext);
  const { t } = useInkadeTranslation();
  const { node: _node, ...domProps } = props;
  if (domProps.type === "checkbox") {
    const checked = Boolean(domProps.checked);
    const toggleChecklist = ctx?.callbacksRef.current.onToggleChecklistItem;
    const resolvedItemIndex =
      ctx && !ctx.readOnly && toggleChecklist && itemIndex !== undefined ? itemIndex : undefined;
    const interactive = resolvedItemIndex !== undefined;
    const label =
      domProps["aria-label"] ??
      (checked
        ? t("reader.taskCheckboxCheckedAria")
        : t("reader.taskCheckboxUncheckedAria"));
    return (
      <Checkbox
        aria-label={label}
        checked={checked}
        className="-ml-[1.5rem] mr-2 mt-[0.22em] inline-flex align-top"
        disabled={!interactive}
        onCheckedChange={
          resolvedItemIndex !== undefined
            ? (nextChecked) => {
                void toggleChecklist?.(resolvedItemIndex, Boolean(nextChecked));
              }
            : undefined
        }
      />
    );
  }
  return null;
}

function MarkdownListItem({
  children,
  className,
  node,
  ...rest
}: React.ComponentPropsWithoutRef<"li"> & { readonly node?: HastPositionNode | undefined }): React.ReactElement {
  const ctx = useContext(MarkdownRenderContext);
  const isTaskItem = typeof className === "string" && className.split(/\s+/).includes("task-list-item");
  if (!isTaskItem) {
    return (
      <li className={className} {...rest}>
        {children}
      </li>
    );
  }
  const startLine = node?.position?.start?.line;
  const itemIndex =
    typeof startLine === "number" ? ctx?.checklistLineIndexByLine.get(startLine) : undefined;
  const checked = readTaskCheckboxChecked(node);
  if (!checked) {
    return (
      <ChecklistItemIndexContext.Provider value={itemIndex}>
        <li className={className} {...rest}>
          {children}
        </li>
      </ChecklistItemIndexContext.Provider>
    );
  }
  const parts = React.Children.toArray(children);
  const hasBlockParagraph = parts.some(
    (child) => React.isValidElement(child) && child.type === "p",
  );
  if (hasBlockParagraph) {
    return (
      <ChecklistItemIndexContext.Provider value={itemIndex}>
        <li
          className={cn(
            className,
            "[&>p]:text-muted-foreground [&>p]:line-through [&>p]:decoration-muted-foreground/50",
          )}
          data-checked="true"
          {...rest}
        >
          {children}
        </li>
      </ChecklistItemIndexContext.Provider>
    );
  }
  const head = parts[0];
  const inlineParts: React.ReactNode[] = [];
  const trailingLists: React.ReactNode[] = [];
  for (const child of parts.slice(1)) {
    if (React.isValidElement(child) && (child.type === "ul" || child.type === "ol")) {
      trailingLists.push(child);
    } else {
      inlineParts.push(child);
    }
  }
  return (
    <ChecklistItemIndexContext.Provider value={itemIndex}>
      <li className={className} data-checked="true" {...rest}>
        {head}
        <span className="text-muted-foreground line-through decoration-muted-foreground/50">
          {inlineParts}
        </span>
        {trailingLists}
      </li>
    </ChecklistItemIndexContext.Provider>
  );
}

function WikilinkPreviewAnchor({
  fullTarget,
  ctx,
  children,
}: {
  readonly fullTarget: string;
  readonly ctx: MarkdownRenderContextValue;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const targetTitle = (fullTarget.split("#")[0] ?? fullTarget).trim();
  const matchedDoc = lookupDocByKey(ctx.docsByKey, targetTitle);
  const matchedSpace = matchedDoc ? ctx.spaceById.get(matchedDoc.spaceId) : undefined;
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && typeof document !== "undefined" && document.documentElement?.dataset?.hoverPeek === "false") {
      return;
    }
    setOpen(nextOpen);
  };

  if (matchedDoc) {
    const callbacks = ctx.callbacksRef.current;
    const onOpenPreviewDoc = callbacks.onOpenWikilink
      ? (_docId: string, e?: React.MouseEvent) => callbacks.onOpenWikilink?.(fullTarget, e)
      : callbacks.onOpenDocument
        ? (id: string) => callbacks.onOpenDocument?.(asDocumentId(id))
        : undefined;
    const onSidePeek = callbacks.onSidePeekDocument
      ? (e?: React.MouseEvent) => { e?.stopPropagation(); setOpen(false); callbacks.onSidePeekDocument?.(matchedDoc.id); }
      : callbacks.onOpenWikilink
        ? (e?: React.MouseEvent) => { e?.stopPropagation(); setOpen(false); callbacks.onOpenWikilink?.(fullTarget, e); }
        : undefined;

    return (
      <PreviewCard onOpenChange={handleOpenChange} open={open}>
        <PreviewCardTrigger
          delay={250}
          render={
            <button
              className="inline cursor-pointer rounded-sm bg-transparent px-0.5 py-[1px] font-medium text-foreground underline decoration-primary/45 underline-offset-[3px] [box-decoration-break:clone] transition-colors hover:bg-brand-subtle/40 hover:decoration-primary"
              data-wikilink={fullTarget}
              data-wikilink-state="resolved"
              onClick={(e) => ctx.callbacksRef.current.onOpenWikilink?.(fullTarget, e)}
              type="button"
            />
          }
        >
          {children}
        </PreviewCardTrigger>
        <DocumentHoverPreviewPopup
          align="start"
          compact={false}
          doc={matchedDoc}
          onOpenDocument={onOpenPreviewDoc}
          onSidePeek={onSidePeek}
          resolveTagColor={callbacks.resolveTagColor}
          space={matchedSpace}
        />
      </PreviewCard>
    );
  }

  return (
    <PreviewCard onOpenChange={handleOpenChange} open={open}>
      <PreviewCardTrigger
        delay={250}
        render={
          <button
            className="inline cursor-pointer px-0.5 text-muted-foreground underline decoration-dashed decoration-muted-foreground/60 underline-offset-3 transition-colors hover:text-primary hover:decoration-primary"
            data-wikilink={fullTarget}
            data-wikilink-state="unresolved"
            onClick={(e) => {
              if (ctx.callbacksRef.current.onCreateMissingDoc) ctx.callbacksRef.current.onCreateMissingDoc(targetTitle);
              else ctx.callbacksRef.current.onOpenWikilink?.(fullTarget, e);
            }}
            type="button"
          />
        }
      >
        {children}
      </PreviewCardTrigger>
      <DocumentHoverPreviewPopup
        align="start"
        compact
        missingTargetTitle={targetTitle}
        onCreateMissingDoc={ctx.callbacksRef.current.onCreateMissingDoc}
      />
    </PreviewCard>
  );
}

function MarkdownAnchor({
  href,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"a">): React.ReactElement {
  const ctx = useContext(MarkdownRenderContext);

  if (href?.startsWith("ade-thread:")) {
    const [idPart] = href.slice("ade-thread:".length).split("?");
    const bindingId = safeDecodeUriComponent(idPart ?? "");
    return (
      <button
        className="mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded-full border border-primary/25 bg-brand-subtle px-2 py-0.5 text-xs font-medium text-brand-subtle-foreground hover:bg-brand-subtle/80"
        onClick={() => ctx?.callbacksRef.current.onOpenBindingById?.(bindingId)}
        type="button"
      >
        <SparklesIcon className="size-3" />
        <span>{children}</span>
      </button>
    );
  }

  if (href?.startsWith("wikilink:") && ctx) {
    return (
      <WikilinkPreviewAnchor ctx={ctx} fullTarget={safeDecodeUriComponent(href.slice("wikilink:".length))}>
        {children}
      </WikilinkPreviewAnchor>
    );
  }

  const internalDocId = parseInternalDocHref(href);
  if (internalDocId && ctx?.callbacksRef.current.onOpenDocument) {
    return (
      <a
        href={href}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          ctx.callbacksRef.current.onOpenDocument?.(asDocumentId(internalDocId));
        }}
        {...rest}
      >
        {children}
      </a>
    );
  }

  return (
    <a href={href} rel="noreferrer noopener" target="_blank" {...rest}>
      {children}
    </a>
  );
}

function MarkdownDetails({
  children,
  className,
  ...rest
}: React.ComponentPropsWithoutRef<"details"> & { readonly node?: unknown }): React.ReactElement {
  const { node: _node, ...domProps } = rest;
  return (
    <details
      className={cn(
        "my-3 rounded-md border border-border bg-muted/35 px-3.5 py-2.5 [&[open]>summary]:mb-2 [&>*:last-child]:mb-0",
        className,
      )}
      {...domProps}
    >
      {children}
    </details>
  );
}

function MarkdownSummary({
  children,
  className,
  ...rest
}: React.ComponentPropsWithoutRef<"summary"> & { readonly node?: unknown }): React.ReactElement {
  const { node: _node, ...domProps } = rest;
  return (
    <summary
      className={cn(
        "cursor-pointer select-none text-sm font-semibold text-foreground marker:text-muted-foreground",
        className,
      )}
      {...domProps}
    >
      {children}
    </summary>
  );
}

interface MarkdownDivProps extends React.ComponentPropsWithoutRef<"div"> {
  readonly node?: unknown;
  readonly "data-type"?: string | undefined;
}

function MarkdownDiv({
  children,
  className,
  "data-type": dataType,
  ...rest
}: MarkdownDivProps): React.ReactElement {
  const { node: _node, ...domProps } = rest;
  let tokens: string[] = [];
  if (typeof className === "string") {
    tokens = className.split(/\s+/);
  }
  if (dataType === "inkade-columns" || tokens.includes("inkade-columns")) {
    return (
      <div
        className={cn("my-3 grid grid-cols-1 gap-4 sm:grid-cols-2", className)}
        data-type={dataType}
        {...domProps}
      >
        {children}
      </div>
    );
  }
  if (dataType === "inkade-column" || tokens.includes("inkade-column")) {
    return (
      <div
        className={cn(
          "min-w-0 rounded-md border border-dashed border-border bg-muted/30 p-3 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
          className,
        )}
        data-type={dataType}
        {...domProps}
      >
        {children}
      </div>
    );
  }
  return (
    <div className={className} data-type={dataType} {...domProps}>
      {children}
    </div>
  );
}

function MarkdownImg(props: React.ComponentPropsWithoutRef<"img">): React.ReactElement {
  return <img decoding="async" loading="lazy" {...props} />;
}

const MARKDOWN_COMPONENTS = {
  pre: MarkdownPre,
  blockquote: MarkdownBlockquote,
  code: MarkdownCode,
  img: MarkdownImg,
  input: MarkdownInput,
  li: MarkdownListItem,
  table: MarkdownTable,
  a: MarkdownAnchor,
  details: MarkdownDetails,
  summary: MarkdownSummary,
  div: MarkdownDiv,
};

export const MemoizedMarkdownProse = React.memo(function MemoizedMarkdownProse({
  renderedMarkdown,
  theme,
  paperMode = "default",
  docsByKey,
  spaceById,
  workspaceDocs = [],
  spaces = [],
  bindings = [],
  onOpenBinding,
  onQueryInkadeView,
  embeddedViewSnapshots,
  resolveTask,
  embeddedTaskSnapshots,
  onToggleTaskComplete,
  onToggleChecklistItem,
  onOpenTask,
  readOnly = true,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
  onOpenDocument,
  onOpenWikilink,
  onSidePeekDocument,
  onCreateMissingDoc,
  resolveTagColor,
  onOpenBindingById,
}: MemoizedProseProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const mathPlugins = useLazyMathPlugins(renderedMarkdown);

  const remarkPlugins = useMemo<PluggableList>(
    () =>
      mathPlugins
        ? withLazyMathRemarkPlugins(BASE_REMARK_PLUGINS, mathPlugins.remarkMath)
        : BASE_REMARK_PLUGINS,
    [mathPlugins],
  );
  const rehypePlugins = useMemo<PluggableList>(
    () => (mathPlugins ? [...BASE_REHYPE_PLUGINS, mathPlugins.rehypeKatex] : BASE_REHYPE_PLUGINS),
    [mathPlugins],
  );

  const callbacksRef = useRef<MarkdownCallbacks>({
    onOpenWikilink,
    onOpenDocument,
    onSidePeekDocument,
    onCreateMissingDoc,
    resolveTagColor,
    onOpenBinding,
    onOpenBindingById,
    onQueryInkadeView,
    resolveTask,
    onToggleTaskComplete,
    onToggleChecklistItem,
    onOpenTask,
    onIssueArtifactTicket,
    onSubmitArtifactComment,
    onOpenSecuritySettings,
  });
  useLayoutEffect(() => {
    callbacksRef.current = {
      onOpenWikilink,
      onOpenDocument,
      onSidePeekDocument,
      onCreateMissingDoc,
      resolveTagColor,
      onOpenBinding,
      onOpenBindingById,
      onQueryInkadeView,
      resolveTask,
      onToggleTaskComplete,
      onToggleChecklistItem,
      onOpenTask,
      onIssueArtifactTicket,
      onSubmitArtifactComment,
      onOpenSecuritySettings,
    };
  });

  const bindingById = useMemo(
    () => new Map<string, AdeThreadBinding>(bindings.map((b) => [b.id, b])),
    [bindings],
  );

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

  const checklistLineIndexByLine = useMemo(() => {
    const lineNumbers = findChecklistItemLineNumbers(renderedMarkdown);
    const map = new Map<number, number>();
    lineNumbers.forEach((lineNumber, index) => {
      map.set(lineNumber, index);
    });
    return map;
  }, [renderedMarkdown]);

  const contextValue = useMemo<MarkdownRenderContextValue>(
    () => ({
      theme,
      paperMode,
      readOnly,
      docsByKey,
      spaceById,
      bindingById,
      bindings,
      workspaceDocs,
      spaces,
      embeddedViewSnapshots,
      embeddedTaskSnapshots,
      checklistLineIndexByLine,
      calloutTitles,
      callbacksRef,
    }),
    [theme, paperMode, readOnly, docsByKey, spaceById, bindingById, bindings, workspaceDocs, spaces, embeddedViewSnapshots, embeddedTaskSnapshots, checklistLineIndexByLine, calloutTitles],
  );

  return (
    <MarkdownRenderContext.Provider value={contextValue}>
      <Markdown
        components={MARKDOWN_COMPONENTS}
        rehypePlugins={rehypePlugins}
        remarkPlugins={remarkPlugins}
        urlTransform={markdownUrlTransform}
      >
        {renderedMarkdown}
      </Markdown>
    </MarkdownRenderContext.Provider>
  );
});
