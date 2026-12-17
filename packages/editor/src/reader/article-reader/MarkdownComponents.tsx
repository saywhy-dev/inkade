"use client";

import {
  asDocumentId,
  formatRelativeTime,
  INKADE_ARTIFACT_FENCE_LANG,
  INKADE_PENDING_FENCE_LANG,
  INKADE_TASK_FENCE_LANG,
  parseInkadeArtifactPayload,
  parseInkadePendingPayload,
  parseInkadeTaskPayload,
  resolveDocumentDisplayTitle,
  safeDecodeUriComponent,
  type AdeThreadBinding,
  type ArtifactSandboxTicket,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentStatus,
  type ReaderPaperModePref,
  type Space,
  type SubmitArtifactCommentInput,
  type ViewQueryRequestInput,
  type ViewQueryResponse,
} from "@inkade/core";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  DocumentKindIcon,
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ExternalLinkIcon,
  InfoCircleIcon,
  LightbulbIcon,
  ShieldWarningIcon,
  SidebarRightIcon,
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
import { formatDocumentKindLabel } from "../../core/document-kind-labels.ts";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";
import { InkadeInlineMarkdown } from "../../render/InkadeInlineMarkdown.tsx";
import { InkadeArtifactBlock } from "../../core/blocks/InkadeArtifactBlock.tsx";
import { InkadePendingBlock } from "../../core/blocks/InkadePendingBlock.tsx";
import { InkadeViewBlock } from "../../core/blocks/InkadeViewBlock.tsx";
import type { DispatchEntityCommentResult } from "../../core/marginalia-helpers.ts";
import type { TaskEmbedSummary } from "../../core/task-embed-types.ts";
import { InkadeTaskBlock } from "../../task-embed/InkadeTaskBlock.tsx";
import { useLazyMathPlugins, withLazyMathRemarkPlugins } from "../../core/katex-lazy.ts";
import {
  createInkadeLightRemarkPlugins,
  createInkadeMarkdownUrlTransform,
  type GfmCalloutKind,
} from "../../markdown/syntax.ts";
import { MermaidBlock } from "./MermaidBlock.tsx";
import type { ReaderWorkspaceDoc } from "./reader-dom-helpers.ts";
import { lookupDocByKey, parseInternalDocHref } from "./reader-utils.ts";
import { ShikiCodeBlock } from "./ShikiCodeBlock.tsx";

export interface MemoizedProseProps {
  readonly renderedMarkdown: string;
  readonly theme: "light" | "dark";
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
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onOpenWikilink?: ((targetSlugOrTitle: string, event?: React.MouseEvent) => void) | undefined;
  readonly onSidePeekDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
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

const BASE_REMARK_PLUGINS = createInkadeLightRemarkPlugins({ includeInkadeSyntax: true });
const BASE_REHYPE_PLUGINS: PluggableList = [rehypeSlug];
const markdownUrlTransform = createInkadeMarkdownUrlTransform();

interface MarkdownCallbacks {
  readonly onOpenWikilink?: ((targetSlugOrTitle: string, event?: React.MouseEvent) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onSidePeekDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenBindingById?: ((bindingId: string) => void) | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
}

interface MarkdownRenderContextValue {
  readonly theme: "light" | "dark";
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
  readonly calloutTitles: Readonly<Record<GfmCalloutKind, string>>;
  readonly callbacksRef: React.RefObject<MarkdownCallbacks>;
}

const MarkdownRenderContext = createContext<MarkdownRenderContextValue | null>(null);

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
          <Icon className="size-4 shrink-0" />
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
  theme: "light" | "dark",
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

function MarkdownInput(
  props: React.ComponentPropsWithoutRef<"input"> & { readonly node?: unknown },
): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { node: _node, ...domProps } = props;
  if (domProps.type === "checkbox") {
    const label =
      domProps["aria-label"] ??
      (domProps.checked
        ? t("reader.taskCheckboxCheckedAria")
        : t("reader.taskCheckboxUncheckedAria"));
    return (
      <Checkbox
        aria-label={label}
        checked={Boolean(domProps.checked)}
        className="mr-1.5 inline-flex align-middle"
        disabled
      />
    );
  }
  return null;
}

const READER_STATUS_BADGE_MAP: Readonly<
  Record<
    DocumentStatus,
    {
      readonly key: "document.statusDraft" | "document.statusActive" | "document.statusEvergreen" | "document.statusArchived";
      readonly variant: "outline" | "info" | "success" | "secondary";
    }
  >
> = {
  draft: { key: "document.statusDraft", variant: "outline" },
  active: { key: "document.statusActive", variant: "info" },
  evergreen: { key: "document.statusEvergreen", variant: "success" },
  archived: { key: "document.statusArchived", variant: "secondary" },
} as const;

function readReaderDocMeta(doc: object): {
  readonly icon: string | null;
  readonly docStatus: DocumentStatus | null;
  readonly updatedAt: string | null;
} {
  const rec: Readonly<Record<string, unknown>> = { ...doc };
  const icon = typeof rec.icon === "string" && rec.icon.trim() ? rec.icon.trim() : null;
  const raw = rec.docStatus;
  const docStatus =
    raw === "draft" || raw === "active" || raw === "evergreen" || raw === "archived" ? raw : null;
  const updatedAt = typeof rec.updatedAt === "string" ? rec.updatedAt : null;
  return { icon, docStatus, updatedAt };
}

function ResolvedWikilinkPreviewContent({
  matchedDoc,
  matchedSpace,
  onOpenPreviewDoc,
  onSidePeek,
}: {
  readonly matchedDoc: ReaderWorkspaceDoc;
  readonly matchedSpace?: Pick<Space, "id" | "name" | "color" | "icon"> | undefined;
  readonly onOpenPreviewDoc?: ((docId: string, event?: React.MouseEvent) => void) | undefined;
  readonly onSidePeek?: ((event?: React.MouseEvent) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { icon, docStatus, updatedAt } = readReaderDocMeta(matchedDoc);
  const statusMeta = docStatus ? READER_STATUS_BADGE_MAP[docStatus] : null;
  const displayTitle = resolveDocumentDisplayTitle(matchedDoc, t("common.untitled"));
  const updatedLabel = updatedAt ? formatRelativeTime(updatedAt, { locale, maxRelativeDays: 30 }) : "";
  const rawExcerpt = matchedDoc.excerpt?.trim() ?? "";
  const normalizedTitle = displayTitle.trim().replace(/\s+/g, " ").toLowerCase();
  const normalizedExcerpt = rawExcerpt.replace(/^#+\s+/, "").trim().replace(/\s+/g, " ").toLowerCase();
  const distinctExcerpt = rawExcerpt.length > 0 && normalizedExcerpt !== normalizedTitle ? rawExcerpt : "";

  return (
    <div className="flex w-full min-w-0 flex-col gap-2" data-slot="doc-hover-preview">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge className="shrink-0" size="sm" variant="secondary">
            <DocumentKindIcon kind={matchedDoc.kind} size="xs" />
            <span>{formatDocumentKindLabel(matchedDoc.kind, t)}</span>
          </Badge>
          {statusMeta && <Badge className="shrink-0" size="sm" variant={statusMeta.variant}>{t(statusMeta.key)}</Badge>}
          {matchedSpace && (
            <span className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              <SpaceIcon color={matchedSpace.color} icon={matchedSpace.icon} size="xs" />
              <span className="truncate">{matchedSpace.name}</span>
            </span>
          )}
        </div>
        {updatedLabel && <span className="shrink-0 text-[10.5px] text-muted-foreground tabular-nums">{updatedLabel}</span>}
      </div>
      <p className="flex items-center gap-1.5 text-sm leading-snug font-semibold text-foreground [overflow-wrap:anywhere]">
        {icon && <span aria-hidden="true" className="shrink-0">{icon}</span>}
        <span>{displayTitle}</span>
      </p>
      {distinctExcerpt ? (
        <div className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
          <InkadeInlineMarkdown compact hideTags text={distinctExcerpt} />
        </div>
      ) : !rawExcerpt ? (
        <p className="text-xs italic text-muted-foreground">{t("outline.noExcerpt")}</p>
      ) : null}
      {matchedDoc.tags && matchedDoc.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {matchedDoc.tags.slice(0, 3).map((tag) => <TagPill key={tag} size="sm" tag={tag} />)}
        </div>
      )}
      {(onSidePeek || onOpenPreviewDoc) && (
        <div className="flex items-center justify-end gap-1 border-t border-border/45 pt-1.5">
          {onSidePeek && (
            <Button data-side-peek="true" onClick={onSidePeek} size="xs" type="button" variant="ghost">
              <SidebarRightIcon className="size-3.5" />{t("document.openInSidePeek")}
            </Button>
          )}
          {onOpenPreviewDoc && (
            <Button onClick={(e) => { e.stopPropagation(); onOpenPreviewDoc(matchedDoc.id, e); }} size="xs" type="button" variant="ghost">
              <ExternalLinkIcon className="size-3.5" />{t("reader.openDocumentAction")}
            </Button>
          )}
        </div>
      )}
    </div>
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
        <PreviewCardPopup align="start" className="w-80 flex-col gap-2.5 p-3.5">
          <ResolvedWikilinkPreviewContent
            matchedDoc={matchedDoc}
            matchedSpace={matchedSpace}
            onOpenPreviewDoc={onOpenPreviewDoc}
            onSidePeek={onSidePeek}
          />
        </PreviewCardPopup>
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
      <PreviewCardPopup align="start" className="w-72 flex-col gap-2 p-3">
        <DocumentHoverPreviewCard compact missingTargetTitle={targetTitle} onCreateMissingDoc={ctx.callbacksRef.current.onCreateMissingDoc} />
      </PreviewCardPopup>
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
  const tokens = typeof className === "string" ? className.split(/\s+/) : [];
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

const MARKDOWN_COMPONENTS = {
  pre: MarkdownPre,
  blockquote: MarkdownBlockquote,
  code: MarkdownCode,
  input: MarkdownInput,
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
  onOpenTask,
  readOnly = true,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
  onOpenDocument,
  onOpenWikilink,
  onSidePeekDocument,
  onCreateMissingDoc,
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
    onOpenBinding,
    onOpenBindingById,
    onQueryInkadeView,
    resolveTask,
    onToggleTaskComplete,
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
      onOpenBinding,
      onOpenBindingById,
      onQueryInkadeView,
      resolveTask,
      onToggleTaskComplete,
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
      calloutTitles,
      callbacksRef,
    }),
    [theme, paperMode, readOnly, docsByKey, spaceById, bindingById, bindings, workspaceDocs, spaces, embeddedViewSnapshots, embeddedTaskSnapshots, calloutTitles],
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
