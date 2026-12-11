import type { CommentColor, DocumentId, EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { ChatIcon, CloseIcon, ExternalLinkIcon, SparklesIcon, TrashIcon } from "./page-ui-icons.tsx";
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

export interface HighlightOverlayProps {
  readonly highlights: readonly EntityCommentRecord[];
  readonly documentId?: DocumentId | undefined;
  readonly pulseHighlightId?: EntityCommentId | null | undefined;
  readonly rootNode?: HTMLElement | null | undefined;
  readonly scrollContainer?: HTMLElement | null | undefined;
  readonly topClipPx?: number | undefined;
  readonly onUpdateHighlight: (
    commentId: EntityCommentId,
    patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
  ) => Promise<void>;
  readonly onDeleteHighlight: (highlight: EntityCommentRecord) => Promise<void>;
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
  onUpdateHighlight,
  onDeleteHighlight,
  onAskAde,
  onOpenInInkade,
}: HighlightOverlayProps) {
  const { t } = useInkadeTranslation();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const handleHitHighlight = useCallback((highlight: EntityCommentRecord) => {
    setActiveId(highlight.id);
    setNoteDraft(highlight.bodyMarkdown);
  }, []);
  const handleClearActive = useCallback(() => setActiveId(null), []);

  const geometries = useHighlightGeometries({
    highlights,
    rootNode,
    scrollContainer,
    hasActivePopover: activeId !== null,
    onHitHighlight: handleHitHighlight,
    onClearActive: handleClearActive,
  });

  if (highlights.length === 0) return null;

  const activeGeom = geometries.find((g) => g.highlight.id === activeId) ?? null;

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
        className="ink-overlay-layer"
        data-inkade-highlights={geometries.length}
        style={{ zIndex: rootNode ? 2147483643 : 2147483640 }}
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
            <button
              aria-label={t("common.close")}
              className="ink-icon-btn"
              onClick={handleClearActive}
              title={t("common.close")}
              type="button"
            >
              <CloseIcon size={13} />
            </button>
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
              <button
                className="ink-btn-sm primary"
                disabled={busy || noteDraft === activeGeom.highlight.bodyMarkdown}
                onClick={() =>
                  void runOverlayMutation(() =>
                    onUpdateHighlight(activeGeom.highlight.id, { bodyMarkdown: noteDraft }),
                  )
                }
                type="button"
              >
                {t("clipper.toolbarSaveNoteBtn")}
              </button>
              <button
                className="ink-btn-sm"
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
                type="button"
              >
                <SparklesIcon size={12} />
                <span>{t("clipper.toolbarAskAde")}</span>
              </button>
            </div>
            <div className="ink-toolbar-row">
              {documentId && onOpenInInkade ? (
                <button
                  aria-label={t("clipper.openInInkade")}
                  className="ink-icon-btn"
                  onClick={() => onOpenInInkade(documentId)}
                  title={t("clipper.openInInkade")}
                  type="button"
                >
                  <ExternalLinkIcon size={12} />
                </button>
              ) : null}
              <button
                aria-label={t("clipper.sidePanelDeleteHighlight")}
                className="ink-btn-sm danger"
                disabled={busy}
                onClick={() =>
                  void runOverlayMutation(async () => {
                    await onDeleteHighlight(activeGeom.highlight);
                    handleClearActive();
                  })
                }
                title={t("clipper.sidePanelDeleteHighlight")}
                type="button"
              >
                <TrashIcon size={12} />
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
