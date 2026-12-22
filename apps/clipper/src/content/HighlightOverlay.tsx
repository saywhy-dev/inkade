import type { CommentColor, DocumentId, EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  ChatIcon,
  CloseIcon,
  CopyIcon,
  ExternalLinkIcon,
  RotateCcwIcon,
  SparklesIcon,
  TrashIcon,
} from "./page-ui-icons.tsx";
import React, { useCallback, useState } from "react";
import { getCommentQuote } from "../shared/comment-helpers.ts";
import { HighlightColorDots } from "./HighlightColorDots.tsx";
import {
  computeOverlayPinPosition,
  computeOverlayPopoverPosition,
  INKADE_UI_CHROME_PROPS,
  isRectInViewport,
} from "./overlay-geometry.ts";
import { useHighlightGeometries } from "./useHighlightGeometries.ts";
import { InkButton } from "./ui/InkButton.tsx";

export interface HighlightOverlayProps {
  readonly highlights: readonly EntityCommentRecord[];
  readonly documentId?: DocumentId | undefined;
  readonly pulseHighlightId?: EntityCommentId | null | undefined;
  readonly rootNode?: HTMLElement | null | undefined;
  readonly scrollContainer?: HTMLElement | null | undefined;
  readonly topClipPx?: number | undefined;
  readonly showAiAction?: boolean | undefined;
  readonly onUpdateHighlight: (
    commentId: EntityCommentId,
    patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
  ) => Promise<void>;
  readonly onDeleteHighlight: (highlight: EntityCommentRecord) => Promise<void>;
  readonly onLocateHighlight?: ((highlightId: EntityCommentId) => boolean) | undefined;
  readonly onCopied?: (() => void) | undefined;
  readonly onAskAde: (
    anchor: {
      readonly quote: string;
      readonly prefixContext?: string | undefined;
      readonly suffixContext?: string | undefined;
    },
    prompt?: string,
  ) => Promise<void>;
  readonly onOpenInInkade?: ((documentId: DocumentId) => void) | undefined;
}

export function HighlightOverlay({
  highlights,
  documentId,
  pulseHighlightId,
  rootNode,
  scrollContainer,
  topClipPx = 0,
  showAiAction = false,
  onUpdateHighlight,
  onDeleteHighlight,
  onLocateHighlight,
  onCopied,
  onAskAde,
  onOpenInInkade,
}: HighlightOverlayProps) {
  const { t } = useInkadeTranslation();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [driftedOpen, setDriftedOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const handleHitHighlight = useCallback((highlight: EntityCommentRecord) => {
    setDriftedOpen(false);
    setActiveId(highlight.id);
    setNoteDraft(highlight.bodyMarkdown);
  }, []);
  const handleClearActive = useCallback(() => {
    setActiveId(null);
    setDriftedOpen(false);
  }, []);

  const { geometries, driftedHighlights, remeasure } = useHighlightGeometries({
    highlights,
    rootNode,
    scrollContainer,
    hasActivePopover: activeId !== null || driftedOpen,
    onHitHighlight: handleHitHighlight,
    onClearActive: handleClearActive,
  });

  if (highlights.length === 0) return null;

  const activeGeom = geometries.find((g) => g.highlight.id === activeId) ?? null;

  const copyQuoteText = async (quote: string) => {
    try {
      await navigator.clipboard.writeText(quote);
      onCopied?.();
    } catch (err) {
      console.warn("[Inkade Clipper] Failed to copy drifted highlight quote:", err);
    }
  };

  const runOverlayMutation = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch {
      // Caller surfaces error feedback.
    } finally {
      setBusy(false);
    }
  };

  const popoverPos = activeGeom ? computeOverlayPopoverPosition(activeGeom.anchorRect) : null;

  return (
    <>
      <div
        className={`ink-overlay-layer ${rootNode ? "in-reader" : ""}`}
        data-inkade-highlights={geometries.length}
      >
        {geometries.map((item) => {
          const visibleRects = item.rects
            .filter((rect) => isRectInViewport(rect, 40))
            .flatMap((rect) => {
              if (topClipPx <= 0) return [rect];
              const bottom = rect.top + rect.height;
              if (bottom <= topClipPx) return [];
              if (rect.top < topClipPx) {
                const clippedHeight = bottom - topClipPx;
                if (clippedHeight < 2) return [];
                return [{ ...rect, top: topClipPx, height: clippedHeight }];
              }
              return [rect];
            });
          const hasNote = item.highlight.bodyMarkdown.trim().length > 0;
          const anchorVisible =
            isRectInViewport(item.anchorRect, 12) &&
            (topClipPx <= 0 || item.anchorRect.top >= topClipPx);
          const pinPos = hasNote && anchorVisible ? computeOverlayPinPosition(item.anchorRect) : null;
          const quote = getCommentQuote(item.highlight);

          return (
            <React.Fragment key={item.highlight.id}>
              {visibleRects.map((rect, rIdx) => (
                <div
                  className={`ink-hl-rect ${item.highlight.color} ${
                    pulseHighlightId === item.highlight.id ? "pulse" : ""
                  }`}
                  key={`${item.highlight.id}-${rIdx}`}
                  style={{
                    left: rect.left,
                    top: rect.top,
                    width: rect.width,
                    height: rect.height,
                  }}
                />
              ))}
              {pinPos ? (
                <button
                  aria-label={item.highlight.bodyMarkdown || quote}
                  className={`ink-hl-pin ${item.highlight.color}`}
                  {...INKADE_UI_CHROME_PROPS}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleHitHighlight(item.highlight);
                  }}
                  style={pinPos}
                  title={item.highlight.bodyMarkdown || quote}
                  type="button"
                >
                  <ChatIcon size={9} />
                </button>
              ) : null}
            </React.Fragment>
          );
        })}
      </div>

      {activeGeom && popoverPos ? (
        <div
          className="ink-float-card ink-popover"
          {...INKADE_UI_CHROME_PROPS}
          onClick={(e) => e.stopPropagation()}
          style={popoverPos}
        >
          <div className="ink-popover-actions">
            <div className="ink-toolbar-row">
              <HighlightColorDots
                activeColor={activeGeom.highlight.color}
                disabled={busy}
                markPressed
                onSelect={(color) =>
                  void runOverlayMutation(() => onUpdateHighlight(activeGeom.highlight.id, { color }))
                }
              />
            </div>
            <InkButton
              aria-label={t("common.close")}
              onClick={handleClearActive}
              title={t("common.close")}
              variant="icon"
            >
              <CloseIcon size={13} />
            </InkButton>
          </div>

          <div className="ink-popover-quote">{getCommentQuote(activeGeom.highlight)}</div>

          <textarea
            className="ink-popover-textarea"
            onChange={(e) => setNoteDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                handleClearActive();
                return;
              }
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                void runOverlayMutation(() =>
                  onUpdateHighlight(activeGeom.highlight.id, { bodyMarkdown: noteDraft }),
                );
              }
            }}
            placeholder={t("clipper.toolbarNotePlaceholder")}
            value={noteDraft}
          />

          <div className="ink-popover-actions">
            <div className="ink-toolbar-row">
              <InkButton
                disabled={busy || noteDraft === activeGeom.highlight.bodyMarkdown}
                onClick={() =>
                  void runOverlayMutation(() =>
                    onUpdateHighlight(activeGeom.highlight.id, { bodyMarkdown: noteDraft }),
                  )
                }
                variant="primary"
              >
                {t("clipper.toolbarSaveNoteBtn")}
              </InkButton>
              {onLocateHighlight ? (
                <InkButton
                  aria-label={t("clipper.sidePanelLocateHighlight")}
                  onClick={() => {
                    onLocateHighlight(activeGeom.highlight.id);
                    remeasure();
                  }}
                  title={t("clipper.sidePanelLocateHighlight")}
                  variant="icon"
                >
                  <ArrowUpRightIcon size={12} />
                </InkButton>
              ) : null}
              {showAiAction ? (
                <InkButton
                  disabled={busy}
                  onClick={() =>
                    void onAskAde(
                      {
                        quote: getCommentQuote(activeGeom.highlight),
                        prefixContext: activeGeom.highlight.anchor?.prefixContext,
                        suffixContext: activeGeom.highlight.anchor?.suffixContext,
                      },
                      noteDraft.trim() || undefined,
                    )
                  }
                  title={t("clipper.toolbarAskAde")}
                >
                  <SparklesIcon size={12} />
                  <span>{t("clipper.toolbarAskAde")}</span>
                </InkButton>
              ) : null}
            </div>
            <div className="ink-toolbar-row">
              {documentId && onOpenInInkade ? (
                <InkButton
                  aria-label={t("clipper.openInInkade")}
                  onClick={() => onOpenInInkade(documentId)}
                  title={t("clipper.openInInkade")}
                  variant="icon"
                >
                  <ExternalLinkIcon size={12} />
                </InkButton>
              ) : null}
              <InkButton
                aria-label={t("clipper.sidePanelDeleteHighlight")}
                disabled={busy}
                onClick={() =>
                  void runOverlayMutation(async () => {
                    await onDeleteHighlight(activeGeom.highlight);
                    handleClearActive();
                  })
                }
                title={t("clipper.sidePanelDeleteHighlight")}
                variant="danger"
              >
                <TrashIcon size={12} />
              </InkButton>
            </div>
          </div>
        </div>
      ) : null}
      {driftedHighlights.length > 0 ? (
        <>
          <button
            aria-expanded={driftedOpen}
            className="ink-float-card ink-drifted-pill"
            {...INKADE_UI_CHROME_PROPS}
            onClick={(e) => {
              e.stopPropagation();
              setActiveId(null);
              setDriftedOpen((prev) => !prev);
            }}
            type="button"
          >
            <AlertTriangleIcon size={13} />
            <span>{t("clipper.overlayDriftedBadge", { count: driftedHighlights.length })}</span>
          </button>

          {driftedOpen ? (
            <div
              aria-label={t("clipper.overlayDriftedTitle")}
              className="ink-float-card ink-drifted-popover"
              {...INKADE_UI_CHROME_PROPS}
              onClick={(e) => e.stopPropagation()}
              role="dialog"
            >
              <div className="ink-popover-actions">
                <span className="ink-popover-title">{t("clipper.overlayDriftedTitle")}</span>
                <InkButton
                  aria-label={t("common.close")}
                  onClick={() => setDriftedOpen(false)}
                  variant="icon"
                >
                  <CloseIcon size={13} />
                </InkButton>
              </div>
              <div className="ink-drifted-list">
                {driftedHighlights.map((hl) => {
                  const quote = getCommentQuote(hl);
                  return (
                    <div className="ink-drifted-item" key={hl.id}>
                      <div className={`ink-reader-hl-quote ${hl.color}`}>{quote}</div>
                      {hl.bodyMarkdown.trim() ? (
                        <div className="ink-popover-hint">{hl.bodyMarkdown}</div>
                      ) : null}
                      <div className="ink-popover-actions">
                        <div className="ink-toolbar-row">
                          <InkButton
                            onClick={() => {
                              remeasure();
                              onLocateHighlight?.(hl.id);
                            }}
                          >
                            <RotateCcwIcon size={11} />
                            <span>{t("clipper.overlayRelocateBtn")}</span>
                          </InkButton>
                          <InkButton
                            aria-label={t("clipper.sidePanelHighlightCopyQuoteBtn")}
                            onClick={() => void copyQuoteText(quote)}
                            title={t("clipper.sidePanelHighlightCopyQuoteBtn")}
                            variant="icon"
                          >
                            <CopyIcon size={12} />
                          </InkButton>
                        </div>
                        <div className="ink-toolbar-row">
                          {documentId && onOpenInInkade ? (
                            <InkButton
                              aria-label={t("clipper.openInInkade")}
                              onClick={() => onOpenInInkade(documentId)}
                              title={t("clipper.openInInkade")}
                              variant="icon"
                            >
                              <ExternalLinkIcon size={12} />
                            </InkButton>
                          ) : null}
                          <InkButton
                            aria-label={t("clipper.sidePanelDeleteHighlight")}
                            disabled={busy}
                            onClick={() =>
                              void runOverlayMutation(() => onDeleteHighlight(hl))
                            }
                            title={t("clipper.sidePanelDeleteHighlight")}
                            variant="danger"
                          >
                            <TrashIcon size={12} />
                          </InkButton>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}
