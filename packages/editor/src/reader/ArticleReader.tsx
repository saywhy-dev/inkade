"use client";

import {
  asHighlightId,
  asThreadBindingId,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type DocumentHighlight,
  type DocumentRecord,
  extractToc,
  type HighlightComment,
  type HighlightId,
  type ReaderFontFamilyPref,
  type ReaderFontSizePref,
  type ReaderMeasurePref,
  type ReaderTypographyPrefs,
  type Space,
  stripLeadingDuplicateTitle,
  stripMarkdownSpeakerNotes,
  type ThreadBindingId,
  type TocEntry,
  type ViewQueryResponse,
} from "@inkade/core";
import { cn, useResolvedTheme } from "@inkade/ui";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_TYPOGRAPHY_PREFS } from "../core/TypographyPopover.tsx";
import {
  MarginaliaOverlay,
  type MarginaliaDeliveryReceipt,
  type MarginaliaStatusFilter,
} from "../core/MarginaliaOverlay.tsx";
import { MemoizedMarkdownProse } from "./article-reader/MarkdownComponents.tsx";
import type {
  ArticleReaderAgentActions,
  ArticleReaderArtifactActions,
  ArticleReaderHighlightActions,
  ArticleReaderNavigationActions,
} from "./article-reader/reader-actions.ts";
import { computeReadingStats, type ReaderWorkspaceDoc } from "./article-reader/reader-dom-helpers.ts";
import { ReaderAgentUpdateBanner, ReaderHeader } from "./article-reader/ReaderHeader.tsx";
import { ReaderSelectionToolbar } from "./article-reader/ReaderSelectionToolbar.tsx";
import { ReaderTocRail } from "./article-reader/ReaderTocRail.tsx";
import { useReaderInteractions } from "./article-reader/use-reader-interactions.ts";

export type {
  ArticleReaderAgentActions,
  ArticleReaderArtifactActions,
  ArticleReaderHighlightActions,
  ArticleReaderNavigationActions,
};

const EMPTY_WORKSPACE_DOCS: readonly ReaderWorkspaceDoc[] = [];
const EMPTY_SPACES: readonly Pick<Space, "id" | "name" | "color" | "icon">[] = [];
const EMPTY_HIGHLIGHTS: readonly DocumentHighlight[] = [];
const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];

export interface ArticleReaderProps {
  readonly document: DocumentRecord;
  readonly toc?: readonly TocEntry[] | undefined;
  readonly workspaceDocs?: readonly ReaderWorkspaceDoc[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly highlights?: readonly DocumentHighlight[] | undefined;
  readonly commentsByHighlightId?: Readonly<Record<string, readonly HighlightComment[]>> | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly bridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly activeHighlightId?: HighlightId | null | undefined;
  readonly statusFilter?: MarginaliaStatusFilter | undefined;
  readonly sendingHighlightId?: HighlightId | null | undefined;
  readonly replyingHighlightId?: HighlightId | null | undefined;
  readonly deliveryReceipts?: Readonly<Record<string, MarginaliaDeliveryReceipt>> | undefined;
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly readOnly?: boolean | undefined;
  readonly showMarginaliaRail?: boolean | undefined;
  readonly enableKeyboardNav?: boolean | undefined;
  readonly showToc?: boolean | undefined;
  readonly typographyPrefs?: ReaderTypographyPrefs | undefined;
  readonly onChangeTypographyPrefs?: ((next: ReaderTypographyPrefs) => void) | undefined;
  readonly readerFont?: ReaderFontFamilyPref | undefined;
  readonly readerFontSize?: ReaderFontSizePref | undefined;
  readonly readerMeasure?: ReaderMeasurePref | undefined;
  readonly hideTitleHeader?: boolean | undefined;
  readonly hideTypographyControl?: boolean | undefined;
  readonly suppressInnerSepiaBox?: boolean | undefined;
  readonly theme?: "light" | "dark" | undefined;
  readonly className?: string | undefined;
  readonly highlightActions?: ArticleReaderHighlightActions | undefined;
  readonly agentActions?: ArticleReaderAgentActions | undefined;
  readonly navigationActions?: ArticleReaderNavigationActions | undefined;
  readonly artifactActions?: ArticleReaderArtifactActions | undefined;
}

function ReaderMarginaliaSlot({
  mode,
  docTitle,
  docMarkdown,
  highlights,
  bindings,
  commentsByHighlightId,
  bridgeSessions,
  anchorPositions,
  activeHighlightId,
  hoveredHighlightId,
  onHoverHighlight,
  statusFilter,
  sendingHighlightId,
  replyingHighlightId,
  deliveryReceipts,
  readOnly,
  highlightActions,
  agentActions,
  onJumpToHighlight,
}: {
  readonly mode: "inline" | "rail";
  readonly docTitle: string;
  readonly docMarkdown: string;
  readonly highlights: readonly DocumentHighlight[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly commentsByHighlightId: Readonly<Record<string, readonly HighlightComment[]>> | undefined;
  readonly bridgeSessions: readonly BridgeSessionRecord[] | undefined;
  readonly anchorPositions: ReturnType<typeof useReaderInteractions>["anchorPositions"];
  readonly activeHighlightId: HighlightId | null;
  readonly hoveredHighlightId: HighlightId | null;
  readonly onHoverHighlight: (hlId: HighlightId | null) => void;
  readonly statusFilter: MarginaliaStatusFilter | undefined;
  readonly sendingHighlightId: HighlightId | null | undefined;
  readonly replyingHighlightId: HighlightId | null | undefined;
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>> | undefined;
  readonly readOnly: boolean;
  readonly highlightActions: ArticleReaderHighlightActions | undefined;
  readonly agentActions: ArticleReaderAgentActions | undefined;
  readonly onJumpToHighlight: (hlId: HighlightId) => void;
}): React.ReactElement {
  return (
    <MarginaliaOverlay
      activeHighlightId={activeHighlightId}
      anchorPositions={anchorPositions}
      batchSending={agentActions?.batchSendingHighlights}
      bindings={bindings}
      bridgeSessions={bridgeSessions}
      commentsByHighlightId={commentsByHighlightId}
      deliveryReceipts={deliveryReceipts}
      docMarkdown={docMarkdown}
      docTitle={docTitle}
      highlights={highlights}
      hoveredHighlightId={hoveredHighlightId}
      mode={mode}
      onAddComment={highlightActions?.onAddComment}
      onAskFromHighlight={agentActions?.onAskAgent ? (hl) => agentActions.onAskAgent?.({ quote: hl.quote }) : undefined}
      onBatchSendHighlights={agentActions?.onBatchSendHighlights}
      onHoverHighlight={onHoverHighlight}
      onDeleteHighlight={highlightActions?.onDelete}
      onOpenBinding={agentActions?.onOpenBinding}
      onReopenHighlight={highlightActions?.onReopen}
      onResolveHighlight={highlightActions?.onResolve}
      onSelectHighlight={(hlId) => {
        onJumpToHighlight(hlId);
        highlightActions?.onSelect?.(hlId);
      }}
      onSendToAgent={agentActions?.onSendToAgent}
      onStatusFilterChange={highlightActions?.onStatusFilterChange}
      onUpdateHighlight={highlightActions?.onUpdate}
      readOnly={readOnly}
      replyingHighlightId={replyingHighlightId}
      sendingHighlightId={sendingHighlightId}
      statusFilter={statusFilter}
    />
  );
}

function useArticleReaderController(props: ArticleReaderProps) {
  const {
    document: doc,
    toc: tocProp,
    workspaceDocs = EMPTY_WORKSPACE_DOCS,
    spaces = EMPTY_SPACES,
    highlights = EMPTY_HIGHLIGHTS,
    bindings = EMPTY_BINDINGS,
    activeHighlightId: controlledActiveHighlightId,
    enableKeyboardNav = true,
    showToc = true,
    typographyPrefs: typographyPrefsProp,
    onChangeTypographyPrefs,
    readerFont: readerFontProp,
    readerFontSize: readerFontSizeProp,
    readerMeasure: readerMeasureProp,
    highlightActions,
    agentActions,
    navigationActions,
  } = props;

  const rootRef = useRef<HTMLDivElement>(null);
  const proseRef = useRef<HTMLDivElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [uncontrolledPrefs, setUncontrolledPrefs] = useState<ReaderTypographyPrefs>(DEFAULT_TYPOGRAPHY_PREFS);
  const prefs = typographyPrefsProp ?? uncontrolledPrefs;
  const activeFontFamily = readerFontProp ?? prefs.fontFamily;
  const activeFontSize = readerFontSizeProp ?? prefs.fontSize;
  const activeMeasure = readerMeasureProp ?? prefs.measure;

  const renderedMarkdown = useMemo(
    () => stripLeadingDuplicateTitle(stripMarkdownSpeakerNotes(doc.contentMarkdown), doc.title),
    [doc.contentMarkdown, doc.title],
  );
  const readingStats = useMemo(() => computeReadingStats(doc.contentMarkdown), [doc.contentMarkdown]);
  const toc = useMemo(() => tocProp ?? extractToc(renderedMarkdown), [tocProp, renderedMarkdown]);
  const docsByKey = useMemo(() => {
    const map = new Map<string, ReaderWorkspaceDoc>();
    for (const item of workspaceDocs) {
      map.set(item.id.toLowerCase(), item);
      map.set(item.slug.toLowerCase(), item);
      map.set(item.title.toLowerCase(), item);
    }
    return map;
  }, [workspaceDocs]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const bindingById = useMemo(() => new Map<ThreadBindingId, AdeThreadBinding>(bindings.map((b) => [b.id, b])), [bindings]);

  const updatePrefs = (patch: Partial<ReaderTypographyPrefs>): void => {
    const next: ReaderTypographyPrefs = {
      fontFamily: patch.fontFamily ?? activeFontFamily,
      measure: patch.measure ?? activeMeasure,
      fontSize: patch.fontSize ?? prefs.fontSize,
      paper: patch.paper ?? prefs.paper,
    };
    if (!typographyPrefsProp) setUncontrolledPrefs(next);
    onChangeTypographyPrefs?.(next);
  };

  const interactions = useReaderInteractions({
    docId: doc.id,
    docTitle: doc.title,
    contentMarkdown: doc.contentMarkdown,
    renderedMarkdown,
    toc,
    showToc,
    highlights,
    bindings,
    prefs,
    enableKeyboardNav,
    rootRef,
    proseRef,
    progressBarRef,
    onCreateHighlight: highlightActions?.onCreate,
    onAskAgent: agentActions?.onAskAgent,
    onCopyQuoteLink: navigationActions?.onCopyQuoteLink,
  });

  const onSelectionQuoteChangeRef = useRef(highlightActions?.onSelectionQuoteChange);
  onSelectionQuoteChangeRef.current = highlightActions?.onSelectionQuoteChange;
  useEffect(() => {
    onSelectionQuoteChangeRef.current?.(interactions.selectionState?.anchor.quote ?? null);
  }, [interactions.selectionState?.anchor.quote]);

  useEffect(() => {
    if (controlledActiveHighlightId === undefined) return;
    interactions.setActiveHighlightId(controlledActiveHighlightId);
    if (controlledActiveHighlightId) interactions.handleJumpToHighlight(controlledActiveHighlightId);
  }, [controlledActiveHighlightId, interactions]);

  const bindingByIdRef = useRef(bindingById);
  bindingByIdRef.current = bindingById;
  const onOpenBindingRef = useRef(agentActions?.onOpenBinding);
  onOpenBindingRef.current = agentActions?.onOpenBinding;
  const handleOpenBindingById = useCallback((id: string) => {
    if (!id.trim()) return;
    const found = bindingByIdRef.current.get(asThreadBindingId(id));
    if (found) onOpenBindingRef.current?.(found);
  }, []);

  return {
    rootRef,
    proseRef,
    progressBarRef,
    prefs,
    activeFontFamily,
    activeFontSize,
    activeMeasure,
    renderedMarkdown,
    readingStats,
    toc,
    docsByKey,
    spaceById,
    bindingById,
    updatePrefs,
    interactions,
    handleOpenBindingById,
  };
}

export function ArticleReader(props: ArticleReaderProps): React.ReactElement {
  const {
    document: doc,
    workspaceDocs = EMPTY_WORKSPACE_DOCS,
    spaces = EMPTY_SPACES,
    highlights = EMPTY_HIGHLIGHTS,
    commentsByHighlightId,
    bindings = EMPTY_BINDINGS,
    bridgeSessions,
    statusFilter,
    sendingHighlightId,
    replyingHighlightId,
    deliveryReceipts,
    embeddedViewSnapshots,
    readOnly = false,
    showMarginaliaRail = false,
    showToc = true,
    hideTitleHeader = false,
    hideTypographyControl = false,
    suppressInnerSepiaBox = false,
    theme: explicitTheme,
    className,
    highlightActions,
    agentActions,
    navigationActions,
    artifactActions,
  } = props;
  const theme = useResolvedTheme(explicitTheme);
  const ctrl = useArticleReaderController(props);
  const { interactions } = ctrl;
  const paperMode = ctrl.prefs.paper;
  const hasMarginalia = highlights.length > 0 || bindings.some((b) => Boolean(b.selectionAnchor?.quote));
  const marginaliaProps = {
    docTitle: doc.title,
    docMarkdown: doc.contentMarkdown,
    highlights,
    bindings,
    commentsByHighlightId,
    bridgeSessions,
    anchorPositions: interactions.anchorPositions,
    activeHighlightId: interactions.activeHighlightId,
    hoveredHighlightId: interactions.hoveredHighlightId,
    onHoverHighlight: interactions.setHoveredHighlightId,
    statusFilter,
    sendingHighlightId,
    replyingHighlightId,
    deliveryReceipts,
    readOnly,
    highlightActions,
    agentActions,
    onJumpToHighlight: interactions.handleJumpToHighlight,
  };

  return (
    <div className={cn("relative flex w-full flex-col gap-5", className)} ref={ctrl.rootRef}>
      <div
        aria-hidden="true"
        className="pointer-events-none sticky top-0 z-20 -mb-5 h-[2px] w-full overflow-hidden bg-transparent"
      >
        <div
          className="h-full w-full origin-left bg-primary opacity-0 transition-opacity duration-[var(--duration-quick)] will-change-transform"
          ref={ctrl.progressBarRef}
          style={{ transform: "scaleX(0)", opacity: 0 }}
        />
      </div>
      {doc.unreadAgentUpdate && (
        <ReaderAgentUpdateBanner onMarkAgentUpdateRead={agentActions?.onMarkAgentUpdateRead} onViewDiff={agentActions?.onViewDiff} version={doc.version} />
      )}
      <div className="flex min-w-0 max-w-full items-start gap-8">
        <article className={cn("min-w-0 max-w-full flex-1 rounded-xl transition-colors", paperMode === "sepia" && !suppressInnerSepiaBox && "inkade-paper-sepia border px-6 py-5 sm:px-8")}>
          <ReaderHeader activeFontFamily={ctrl.activeFontFamily} activeMeasure={ctrl.activeMeasure} document={doc} hideTitleHeader={hideTitleHeader} hideTypographyControl={hideTypographyControl} onEdit={navigationActions?.onEdit} onUpdatePrefs={ctrl.updatePrefs} paperMode={paperMode} prefs={ctrl.prefs} readingStats={ctrl.readingStats} />
          <div
            className="relative min-w-0 max-w-full"
            onClick={(e) => {
              const targetEl = (e.target as HTMLElement | null)?.closest<HTMLElement>("mark[data-highlight-id], mark[data-binding-id]");
              if (!targetEl) return;
              const hlId = targetEl.getAttribute("data-highlight-id");
              if (hlId?.trim()) {
                const parsedId = asHighlightId(hlId);
                interactions.setActiveHighlightId(parsedId);
                highlightActions?.onSelect?.(parsedId);
                return;
              }
              const bId = targetEl.getAttribute("data-binding-id");
              if (bId?.trim()) {
                const binding = ctrl.bindingById.get(asThreadBindingId(bId));
                if (binding) agentActions?.onOpenBinding?.(binding);
              }
            }}
            onKeyUp={interactions.updateSelectionToolbar}
            onMouseLeave={() => interactions.setHoveredHighlightId(null)}
            onMouseOver={(e) => {
              const targetEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(
                "mark[data-highlight-id]",
              );
              const hlId = targetEl?.getAttribute("data-highlight-id")?.trim();
              const nextId = hlId ? asHighlightId(hlId) : null;
              interactions.setHoveredHighlightId((prev) => (prev === nextId ? prev : nextId));
            }}
            onMouseUp={interactions.updateSelectionToolbar}
            ref={ctrl.proseRef}
          >
            {interactions.selectionState &&
              (highlightActions?.onCreate || agentActions?.onAskAgent || navigationActions?.onExcerptToDaily || navigationActions?.onCopyQuoteLink) && (
                <ReaderSelectionToolbar docTitle={doc.title} noteColor={interactions.noteColor} noteComposerOpen={interactions.noteComposerOpen} noteInput={interactions.noteInput} onAskAgent={agentActions?.onAskAgent} onClose={() => { interactions.setNoteComposerOpen(false); interactions.setSelectionState(null); }} onCopyQuote={interactions.handleCopyQuote} onCreateHighlight={highlightActions?.onCreate} onExcerptToDaily={navigationActions?.onExcerptToDaily} onNoteColorChange={interactions.setNoteColor} onNoteComposerOpenChange={interactions.setNoteComposerOpen} onNoteInputChange={interactions.setNoteInput} selectionState={interactions.selectionState} />
              )}
            <div className="inkade-prose min-w-0 max-w-full" data-font={ctrl.activeFontFamily} data-measure={ctrl.activeMeasure} data-paper={paperMode === "sepia" ? "sepia" : undefined} data-size={ctrl.activeFontSize}>
              <MemoizedMarkdownProse bindings={bindings} docsByKey={ctrl.docsByKey} embeddedViewSnapshots={embeddedViewSnapshots} onCreateMissingDoc={navigationActions?.onCreateMissingDoc} onIssueArtifactTicket={artifactActions?.onIssueArtifactTicket} onOpenBinding={agentActions?.onOpenBinding} onOpenBindingById={ctrl.handleOpenBindingById} onOpenDocument={navigationActions?.onOpenDocument} onOpenSecuritySettings={navigationActions?.onOpenSecuritySettings} onOpenWikilink={navigationActions?.onOpenWikilink} onQueryInkadeView={artifactActions?.onQueryInkadeView} onSubmitArtifactComment={artifactActions?.onSubmitArtifactComment} paperMode={paperMode} renderedMarkdown={ctrl.renderedMarkdown} spaceById={ctrl.spaceById} spaces={spaces} theme={theme} workspaceDocs={workspaceDocs} />
            </div>
          </div>
          {hasMarginalia && (
            <div className={showMarginaliaRail ? "xl:hidden" : undefined}>
              <ReaderMarginaliaSlot mode="inline" {...marginaliaProps} />
            </div>
          )}
        </article>
        {showMarginaliaRail && hasMarginalia ? (
          <div className="hidden flex-col gap-6 xl:flex"><ReaderMarginaliaSlot mode="rail" {...marginaliaProps} /></div>
        ) : (
          showToc && ctrl.toc.length > 0 && <ReaderTocRail activeSlug={interactions.activeSlug} onSelectSlug={interactions.handleSelectTocSlug} toc={ctrl.toc} />
        )}
      </div>
    </div>
  );
}
