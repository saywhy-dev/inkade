"use client";
import type { EffectiveTheme } from "@inkade/core/pure";

import { asThreadBindingId, READER_PAPER_MODES } from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  DocumentRecord,
  EntityCommentId,
  EntityCommentRecord,
  ReaderFontFamilyPref,
  ReaderFontSizePref,
  ReaderMeasurePref,
  ReaderTypographyPrefs,
  Space,
  TocEntry,
  ViewQueryResponse,
} from "@inkade/core";
import { cn, useResolvedTheme } from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { readBindingQuote } from "../core/ade-status.ts";
import { DocumentCanvasFrame } from "../core/DocumentCanvasFrame.tsx";
import {
  partitionMarginaliaComments,
  readCommentMarkId,
  resolveClickedCommentMark,
  type MarginaliaDeliveryReceipt,
  type MarginaliaStatusFilter,
} from "../core/marginalia-helpers.ts";
import type {
  MarginaliaInlineAnchorTarget,
  MarginaliaOverlayProps,
  MarginaliaSharedUiProps,
} from "../core/MarginaliaOverlay.tsx";
import type { TagColorResolver } from "../core/editor-surface-context.tsx";
import { MemoizedMarkdownProse } from "./article-reader/MarkdownComponents.tsx";
import type {
  ArticleReaderAgentActions,
  ArticleReaderArtifactActions,
  ArticleReaderCommentActions,
  ArticleReaderNavigationActions,
  ArticleReaderTaskActions,
} from "./article-reader/reader-actions.ts";
import type { ReaderWorkspaceDoc } from "./article-reader/reader-dom-helpers.ts";
import { ARTICLE_READER_OVERLAY_OWNER_ID, closestHtmlElement } from "./article-reader/reader-utils.ts";
import { ReaderAgentUpdateBanner, ReaderHeader } from "./article-reader/ReaderHeader.tsx";
import {
  ReaderInlineMarginaliaLayer,
  ReaderMarginaliaSlot,
  ReaderTopMarginaliaDrawerTrigger,
  type ReaderMarginaliaSlotProps,
} from "./article-reader/ReaderMarginaliaSlot.tsx";
import { ReaderSelectionToolbar } from "./article-reader/ReaderSelectionToolbar.tsx";
import { ReaderTocRail } from "./article-reader/ReaderTocRail.tsx";
import { useArticleReaderController } from "./article-reader/useArticleReaderController.ts";

export type {
  ArticleReaderAgentActions,
  ArticleReaderArtifactActions,
  ArticleReaderCommentActions,
  ArticleReaderNavigationActions,
  ArticleReaderTaskActions,
};

const EMPTY_WORKSPACE_DOCS: readonly ReaderWorkspaceDoc[] = [];
const EMPTY_SPACES: readonly Pick<Space, "id" | "name" | "color" | "icon">[] = [];
const EMPTY_COMMENTS: readonly EntityCommentRecord[] = [];
const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];

export interface ArticleReaderProps {
  readonly document: DocumentRecord;
  readonly toc?: readonly TocEntry[] | undefined;
  readonly workspaceDocs?: readonly ReaderWorkspaceDoc[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly repliesByCommentId?: Readonly<Record<string, readonly EntityCommentRecord[]>> | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly bridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly activeCommentId?: EntityCommentId | null | undefined;
  readonly hoveredCommentId?: EntityCommentId | null | undefined;
  readonly onHoverComment?: ((commentId: EntityCommentId | null) => void) | undefined;
  readonly statusFilter?: MarginaliaStatusFilter | undefined;
  readonly marginaliaUi?: MarginaliaSharedUiProps | undefined;
  readonly sendingCommentId?: EntityCommentId | null | undefined;
  readonly replyingCommentId?: EntityCommentId | null | undefined;
  readonly deliveryReceipts?: Readonly<Record<string, MarginaliaDeliveryReceipt>> | undefined;
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly readOnly?: boolean | undefined;
  readonly showMarginaliaRail?: boolean | undefined;
  /** Suppresses all web marginalia chrome (rail, top drawer trigger, inline popover) when native host renders its own sheet. */
  readonly hideMarginaliaSurface?: boolean | undefined;
  /** When true, parent canvas owns outer `DocumentCanvasFrame` & col 3 rail (`DocumentDetailView`). */
  readonly embeddedInCanvas?: boolean | undefined;
  /** When `embeddedInCanvas`, reflects whether parent's outer col 3 marginalia rail is active. */
  readonly marginRailActive?: boolean | undefined;
  readonly linkedTasksByCommentId?: MarginaliaOverlayProps["linkedTasksByCommentId"] | undefined;
  readonly onConvertToTask?: MarginaliaOverlayProps["onConvertToTask"] | undefined;
  readonly onToggleLinkedTask?: MarginaliaOverlayProps["onToggleLinkedTask"] | undefined;
  readonly shouldSubmitReplyOnKeyDown?: MarginaliaOverlayProps["shouldSubmitOnKeyDown"] | undefined;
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
  readonly theme?: EffectiveTheme | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly className?: string | undefined;
  readonly commentActions?: ArticleReaderCommentActions | undefined;
  readonly agentActions?: ArticleReaderAgentActions | undefined;
  readonly navigationActions?: ArticleReaderNavigationActions | undefined;
  readonly artifactActions?: ArticleReaderArtifactActions | undefined;
  readonly taskActions?: ArticleReaderTaskActions | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
}

interface ArticleReaderBodySectionProps {
  readonly props: ArticleReaderProps;
  readonly ctrl: ReturnType<typeof useArticleReaderController>;
  readonly theme: EffectiveTheme;
  readonly paperMode: ReaderTypographyPrefs["paper"];
  readonly hasAnchoredComments: boolean;
  readonly marginaliaRailActive: boolean;
  readonly effectiveHoveredCommentId: EntityCommentId | null;
  readonly handleHoverComment: (next: EntityCommentId | null) => void;
  readonly inlinePopoverTarget: MarginaliaInlineAnchorTarget | null;
  readonly setInlinePopoverTarget: React.Dispatch<React.SetStateAction<MarginaliaInlineAnchorTarget | null>>;
  readonly marginaliaSlotBase: Omit<ReaderMarginaliaSlotProps, "mode">;
}

function handleReaderSurfaceClick(params: {
  readonly event: React.MouseEvent<HTMLDivElement>;
  readonly comments: readonly EntityCommentRecord[];
  readonly marginaliaRailActive: boolean;
  readonly interactions: ReturnType<typeof useArticleReaderController>["interactions"];
  readonly bindingById: ReturnType<typeof useArticleReaderController>["bindingById"];
  readonly commentActions: ArticleReaderCommentActions | undefined;
  readonly agentActions: ArticleReaderAgentActions | undefined;
  readonly setInlinePopoverTarget: React.Dispatch<React.SetStateAction<MarginaliaInlineAnchorTarget | null>>;
}): void {
  const { event, comments, marginaliaRailActive, interactions, bindingById, commentActions, agentActions, setInlinePopoverTarget } = params;
  const markEl = resolveClickedCommentMark(event.target);
  const parsedId = readCommentMarkId(markEl);
  if (markEl && parsedId) {
    interactions.setActiveCommentId(parsedId);
    commentActions?.onSelect?.(parsedId);
    if (!marginaliaRailActive && comments.some((c) => c.id === parsedId)) {
      setInlinePopoverTarget({
        commentId: parsedId,
        anchorRect: markEl.getBoundingClientRect(),
        anchorElement: markEl,
      });
    }
    return;
  }
  if ((event.target as Element | null)?.closest('[data-inkade-ui-overlay="true"]')) return;
  const bindingEl = closestHtmlElement(event.target, "mark[data-binding-id]");
  const bId = bindingEl?.getAttribute("data-binding-id")?.trim();
  if (bId) {
    const binding = bindingById.get(asThreadBindingId(bId));
    if (binding) agentActions?.onOpenBinding?.(binding);
  }
}

function ArticleReaderBodySection({
  props, ctrl, theme, paperMode, hasAnchoredComments,
  marginaliaRailActive, effectiveHoveredCommentId, handleHoverComment,
  inlinePopoverTarget, setInlinePopoverTarget, marginaliaSlotBase,
}: ArticleReaderBodySectionProps): React.ReactElement {
  const {
    document: doc, workspaceDocs = EMPTY_WORKSPACE_DOCS, spaces = EMPTY_SPACES,
    comments = EMPTY_COMMENTS, bindings = EMPTY_BINDINGS, embeddedViewSnapshots,
    readOnly = true, suppressInnerSepiaBox = false, commentActions, agentActions, navigationActions, artifactActions, taskActions,
  } = props;
  const { interactions } = ctrl;

  return (
    <article
      className={cn(
        "min-w-0 max-w-full rounded-xl transition-colors",
        paperMode === READER_PAPER_MODES.byKey.Sepia && !suppressInnerSepiaBox && "inkade-paper-sepia border px-6 py-5 sm:px-8",
      )}
    >
      <div
        className="relative min-w-0 max-w-full"
        onClick={(event) =>
          handleReaderSurfaceClick({
            event,
            comments,
            marginaliaRailActive,
            interactions,
            bindingById: ctrl.bindingById,
            commentActions,
            agentActions,
            setInlinePopoverTarget,
          })
        }
        onKeyUp={interactions.updateSelectionToolbar}
        onMouseLeave={() => handleHoverComment(null)}
        onMouseOver={(e) => {
          const targetEl = closestHtmlElement(e.target, "mark[data-comment-id], mark[data-highlight-id]");
          const nextId = readCommentMarkId(targetEl);
          if (nextId !== effectiveHoveredCommentId) handleHoverComment(nextId);
        }}
        onMouseUp={interactions.updateSelectionToolbar}
        ref={ctrl.proseRef}
      >
        {interactions.overlayState &&
          (commentActions?.onCreate ||
            agentActions?.onAskAgent ||
            navigationActions?.onExcerptToDaily ||
            navigationActions?.onCopyQuoteLink) && (
            <ReaderSelectionToolbar
              bindings={bindings}
              docTitle={doc.title}
              onAskAgent={agentActions?.onAskAgent}
              onlineBridgeSessions={props.bridgeSessions}
              overlayOwnerId={props.overlayOwnerId ?? ARTICLE_READER_OVERLAY_OWNER_ID}
              onClose={interactions.closeOverlay}
              onCopyQuote={interactions.handleCopyQuote}
              onCreateComment={commentActions?.onCreate}
              onExcerptToDaily={navigationActions?.onExcerptToDaily}
              onNoteColorChange={interactions.setNoteColor}
              onNoteInputChange={interactions.setNoteInput}
              onToggleComposer={interactions.toggleComposer}
              overlayState={interactions.overlayState}
            />
          )}
        <div
          className="inkade-prose min-w-0 max-w-full"
          data-font={ctrl.activeFontFamily}
          data-large-doc={ctrl.renderedMarkdown.length > 20_000 ? "true" : undefined}
          data-measure={ctrl.activeMeasure}
          data-paper={paperMode === READER_PAPER_MODES.byKey.Sepia ? "sepia" : undefined}
          data-size={ctrl.activeFontSize}
        >
          <MemoizedMarkdownProse
            bindings={bindings}
            docsByKey={ctrl.docsByKey}
            embeddedTaskSnapshots={taskActions?.embeddedTaskSnapshots}
            embeddedViewSnapshots={embeddedViewSnapshots}
            onCreateMissingDoc={navigationActions?.onCreateMissingDoc}
            onIssueArtifactTicket={artifactActions?.onIssueArtifactTicket}
            onOpenBinding={agentActions?.onOpenBinding}
            onOpenBindingById={ctrl.handleOpenBindingById}
            onOpenDocument={navigationActions?.onOpenDocument}
            onOpenSecuritySettings={navigationActions?.onOpenSecuritySettings}
            onOpenTask={taskActions?.onOpenTask}
            onOpenWikilink={navigationActions?.onOpenWikilink}
            onQueryInkadeView={artifactActions?.onQueryInkadeView}
            onSubmitArtifactComment={artifactActions?.onSubmitArtifactComment}
            onToggleChecklistItem={taskActions?.onToggleChecklistItem}
            onToggleTaskComplete={taskActions?.onToggleTaskComplete}
            paperMode={paperMode}
            readOnly={readOnly}
            renderedMarkdown={ctrl.renderedMarkdown}
            resolveTagColor={props.resolveTagColor}
            resolveTask={taskActions?.resolveTask}
            spaceById={ctrl.spaceById}
            spaces={spaces}
            theme={theme}
            workspaceDocs={workspaceDocs}
          />
        </div>
        <ReaderInlineMarginaliaLayer
          containerRef={ctrl.proseRef}
          enabled={!props.hideMarginaliaSurface && !marginaliaRailActive && hasAnchoredComments}
          measureKey={`${ctrl.renderedMarkdown}:${ctrl.activeFontFamily}:${ctrl.activeFontSize}:${ctrl.activeMeasure}:${paperMode}`}
          onTargetChange={setInlinePopoverTarget}
          slotProps={marginaliaSlotBase}
          target={inlinePopoverTarget}
        />
      </div>
    </article>
  );
}

interface ArticleReaderStandaloneProps {
  readonly props: ArticleReaderProps;
  readonly ctrl: ReturnType<typeof useArticleReaderController>;
  readonly progressBar: React.ReactElement;
  readonly readerHeader: React.ReactElement;
  readonly articleBody: React.ReactElement;
  readonly hasAnchoredMarginalia: boolean;
  readonly hasAnyMarginalia: boolean;
  readonly marginaliaRailActive: boolean;
  readonly marginaliaSlotBase: Omit<ReaderMarginaliaSlotProps, "mode">;
  readonly onMarginRailFitChange: (fits: boolean) => void;
}

function ArticleReaderStandaloneFrame({
  props,
  ctrl,
  progressBar,
  readerHeader,
  articleBody,
  hasAnchoredMarginalia,
  hasAnyMarginalia,
  marginaliaRailActive,
  marginaliaSlotBase,
  onMarginRailFitChange,
}: ArticleReaderStandaloneProps): React.ReactElement {
  const { document: doc, className, hideTitleHeader = false, hideTypographyControl = false, showMarginaliaRail = false, hideMarginaliaSurface = false, showToc = true, agentActions } = props;
  const { interactions } = ctrl;
  const standaloneMarginRail =
    !hideMarginaliaSurface && showMarginaliaRail && hasAnchoredMarginalia ? (
      <ReaderMarginaliaSlot {...marginaliaSlotBase} mode="rail" />
    ) : showToc && ctrl.toc.length > 0 ? (
      <ReaderTocRail activeSlug={interactions.activeSlug} onSelectSlug={interactions.handleSelectTocSlug} toc={ctrl.toc} />
    ) : null;
  const showStandaloneTopTrigger = !hideMarginaliaSurface && !marginaliaRailActive && hasAnyMarginalia;
  const standaloneHeader =
    doc.unreadAgentUpdate || !hideTitleHeader || !hideTypographyControl || showStandaloneTopTrigger ? (
      <>
        {doc.unreadAgentUpdate ? <ReaderAgentUpdateBanner onMarkAgentUpdateRead={agentActions?.onMarkAgentUpdateRead} onViewDiff={agentActions?.onViewDiff} version={doc.version} /> : null}
        {(!hideTitleHeader || !hideTypographyControl) && readerHeader}
        {showStandaloneTopTrigger ? <ReaderTopMarginaliaDrawerTrigger slotProps={{ ...marginaliaSlotBase, mode: "inline" }} /> : null}
      </>
    ) : null;

  return (
    <div className={cn("relative w-full min-w-0", className)} ref={ctrl.rootRef}>
      {progressBar}
      <DocumentCanvasFrame compactTop={hideTitleHeader} fontFamily={ctrl.activeFontFamily} hasMarginRail={Boolean(standaloneMarginRail)} header={standaloneHeader} marginRail={standaloneMarginRail} measure={ctrl.activeMeasure} onMarginRailFitChange={onMarginRailFitChange} paper={ctrl.prefs.paper}>
        {articleBody}
      </DocumentCanvasFrame>
    </div>
  );
}

export function ArticleReader(props: ArticleReaderProps): React.ReactElement {
  const {
    document: doc, comments = EMPTY_COMMENTS, bindings = EMPTY_BINDINGS,
    embeddedInCanvas = false, marginRailActive: marginRailActiveProp = false,
    showMarginaliaRail = false, hideTitleHeader = false, hideTypographyControl = false,
    theme: explicitTheme, className, agentActions, navigationActions,
  } = props;
  const theme = useResolvedTheme(explicitTheme);
  const ctrl = useArticleReaderController(props);
  const { interactions } = ctrl;
  const [standaloneRailFits, setStandaloneRailFits] = useState(true);
  const [inlinePopoverTarget, setInlinePopoverTarget] = useState<MarginaliaInlineAnchorTarget | null>(null);
  const paperMode = ctrl.prefs.paper;
  const { anchoredComments } = partitionMarginaliaComments(comments);
  const hasAnchoredComments = anchoredComments.length > 0;
  const hasAnchoredMarginalia = hasAnchoredComments || bindings.some((b) => Boolean(readBindingQuote(b)));
  const hasAnyMarginalia = comments.length > 0 || bindings.some((b) => Boolean(readBindingQuote(b)));
  const marginaliaRailActive = embeddedInCanvas
    ? Boolean(marginRailActiveProp)
    : Boolean(showMarginaliaRail && hasAnchoredMarginalia && standaloneRailFits);
  const effectiveHoveredCommentId =
    props.hoveredCommentId !== undefined ? props.hoveredCommentId : interactions.hoveredCommentId;
  const handleHoverComment = (next: EntityCommentId | null): void => {
    interactions.setHoveredCommentId(next);
    props.onHoverComment?.(next);
  };
  const marginaliaSlotBase: Omit<ReaderMarginaliaSlotProps, "mode"> = {
    docTitle: doc.title, docMarkdown: doc.contentMarkdown, comments, bindings,
    repliesByCommentId: props.repliesByCommentId, bridgeSessions: props.bridgeSessions,
    anchorPositions: interactions.anchorPositions, activeCommentId: interactions.activeCommentId,
    hoveredCommentId: effectiveHoveredCommentId, onHoverComment: handleHoverComment,
    statusFilter: props.statusFilter, marginaliaUi: props.marginaliaUi,
    sendingCommentId: props.sendingCommentId,
    replyingCommentId: props.replyingCommentId, deliveryReceipts: props.deliveryReceipts,
    readOnly: props.readOnly ?? false, linkedTasksByCommentId: props.linkedTasksByCommentId,
    onConvertToTask: props.onConvertToTask, onToggleLinkedTask: props.onToggleLinkedTask,
    shouldSubmitOnKeyDown: props.shouldSubmitReplyOnKeyDown, commentActions: props.commentActions,
    agentActions, onJumpToComment: interactions.handleJumpToComment,
  };
  const progressBar = (
    <div aria-hidden="true" className="pointer-events-none sticky top-0 z-20 -mb-3 h-[2px] w-full overflow-hidden bg-transparent">
      <div className="h-full w-full origin-left bg-primary opacity-0 transition-opacity duration-[var(--duration-quick)] will-change-transform" ref={ctrl.progressBarRef} style={{ transform: "scaleX(0)", opacity: 0 }} />
    </div>
  );
  const readerHeader = (
    <ReaderHeader activeFontFamily={ctrl.activeFontFamily} activeMeasure={ctrl.activeMeasure} document={doc} hideTitleHeader={hideTitleHeader} hideTypographyControl={hideTypographyControl} onEdit={navigationActions?.onEdit} onUpdatePrefs={ctrl.updatePrefs} paperMode={paperMode} prefs={ctrl.prefs} readingStats={ctrl.readingStats} />
  );
  const articleBody = (
    <ArticleReaderBodySection ctrl={ctrl} effectiveHoveredCommentId={effectiveHoveredCommentId} handleHoverComment={handleHoverComment} hasAnchoredComments={hasAnchoredComments} inlinePopoverTarget={inlinePopoverTarget} marginaliaRailActive={marginaliaRailActive} marginaliaSlotBase={marginaliaSlotBase} paperMode={paperMode} props={props} setInlinePopoverTarget={setInlinePopoverTarget} theme={theme} />
  );

  if (embeddedInCanvas) {
    return (
      <div className={cn("relative flex w-full flex-col gap-3", className)} ref={ctrl.rootRef}>
        {progressBar}
        {doc.unreadAgentUpdate ? <ReaderAgentUpdateBanner onMarkAgentUpdateRead={agentActions?.onMarkAgentUpdateRead} onViewDiff={agentActions?.onViewDiff} version={doc.version} /> : null}
        {(!hideTitleHeader || !hideTypographyControl) && readerHeader}
        {articleBody}
      </div>
    );
  }
  return (
    <ArticleReaderStandaloneFrame articleBody={articleBody} ctrl={ctrl} hasAnchoredMarginalia={hasAnchoredMarginalia} hasAnyMarginalia={hasAnyMarginalia} marginaliaRailActive={marginaliaRailActive} marginaliaSlotBase={marginaliaSlotBase} onMarginRailFitChange={setStandaloneRailFits} progressBar={progressBar} props={props} readerHeader={readerHeader} />
  );
}
