"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  CommentColor,
  SelectionAnchor,
  ThreadBindingId,
} from "@inkade/core";
import { autoUpdate } from "@floating-ui/dom";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatPlusIcon, CopyIcon, PencilIcon, QuoteIcon } from "@inkade/ui/icons";
import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button, ColorSwatchPicker } from "@inkade/ui";
import { BubbleHighlightPanel } from "../../core/BubbleHighlightPanel.tsx";
import { EditorPortal } from "../../core/EditorPortal.tsx";
import { computeFloatingPortalPosition } from "../../core/FloatingTriggerMenu.tsx";
import { COMMENT_COLOR_SPECS } from "../../core/marginalia-colors.ts";
import { SelectionActionBar } from "../../core/SelectionActionBar.tsx";
import {
  ARTICLE_READER_OVERLAY_OWNER_ID,
  formatReaderBlockquoteExcerpt,
  type SelectionOverlayState,
} from "./reader-utils.ts";

export interface ReaderSelectionToolbarProps {
  readonly docTitle: string;
  readonly overlayOwnerId?: string | undefined;
  readonly overlayState: NonNullable<SelectionOverlayState>;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly onToggleComposer: () => void;
  readonly onNoteInputChange: (value: string) => void;
  readonly onNoteColorChange: (color: CommentColor) => void;
  readonly onClose: () => void;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onExcerptToDaily?: ((anchor: SelectionAnchor, markdownQuote: string) => void) | undefined;
  readonly onCopyQuote: (anchor: SelectionAnchor) => void;
}

export function ReaderSelectionToolbar({
  docTitle,
  overlayOwnerId,
  overlayState,
  bindings = [],
  onlineBridgeSessions = [],
  onToggleComposer,
  onNoteInputChange,
  onNoteColorChange,
  onClose,
  onCreateComment,
  onAskAgent,
  onExcerptToDaily,
  onCopyQuote,
}: ReaderSelectionToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isComposerOpen = overlayState.mode === "composer";
  const noteColor: CommentColor = isComposerOpen ? overlayState.noteColor : "amber";
  const noteInput = isComposerOpen ? overlayState.noteInput : "";
  const effectiveOwnerId = overlayOwnerId ?? ARTICLE_READER_OVERLAY_OWNER_ID;
  const anchorOriginRef = useRef<HTMLSpanElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [portalAnchor, setPortalAnchor] = useState<HTMLElement | null>(null);
  const [coords, setCoords] = useState<{ readonly x: number; readonly y: number } | null>(null);

  useLayoutEffect(() => {
    const origin = anchorOriginRef.current;
    const container = origin?.parentElement ?? null;
    setPortalAnchor((prev) => (prev === container ? prev : container));
    const toolbar = toolbarRef.current;
    if (!origin || !toolbar) return;

    let cancelled = false;
    const virtualEl = {
      getBoundingClientRect: (): DOMRect => {
        const originRect = origin.getBoundingClientRect();
        return new DOMRect(
          originRect.left + overlayState.left,
          originRect.top + overlayState.top,
          1,
          1,
        );
      },
      contextElement: container ?? origin,
    };

    const update = (): void => {
      if (cancelled || !origin.isConnected || !toolbar.isConnected) return;
      computeFloatingPortalPosition({
        virtualEl,
        floatingEl: toolbar,
        placement: "bottom-start",
        padding: 12,
        crossAxis: true,
        onPosition: ({ x, y }) => {
          if (cancelled) return;
          setCoords({ x, y });
        },
      });
    };

    update();
    const cleanup = autoUpdate(virtualEl, toolbar, update);
    return () => {
      cancelled = true;
      cleanup();
    };
  }, [isComposerOpen, overlayState.left, overlayState.top]);

  return (
    <>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 size-0"
        ref={anchorOriginRef}
      />
      <EditorPortal anchor={portalAnchor} data-inkade-overlay-owner={effectiveOwnerId}>
        <div
          className="fixed z-[var(--z-popup)] max-w-[calc(100vw-1.5rem)]"
          data-inkade-overlay-owner={effectiveOwnerId}
          data-inkade-ui-overlay="true"
          ref={toolbarRef}
          style={
            coords
              ? { top: `${coords.y}px`, left: `${coords.x}px`, visibility: "visible" }
              : { top: "-9999px", left: "-9999px", visibility: "hidden" }
          }
        >
      <SelectionActionBar
        drawer={
          onCreateComment ? (
            <BubbleHighlightPanel
              bindings={bindings}
              color={noteColor}
              key={isComposerOpen ? "reader-note-open" : "reader-note-closed"}
              note={noteInput}
              onApply={(chosenColor, bodyMarkdown, mentionBindingId) => {
                onCreateComment({
                  quote: overlayState.anchor.quote,
                  prefixContext: overlayState.prefixContext,
                  suffixContext: overlayState.suffixContext,
                  color: chosenColor,
                  bodyMarkdown: bodyMarkdown.trim(),
                  ...(mentionBindingId ? { mentionBindingId } : {}),
                });
                onClose();
              }}
              onClose={onClose}
              onColorChange={onNoteColorChange}
              onCreateComment={onCreateComment}
              onNoteChange={onNoteInputChange}
              onlineBridgeSessions={onlineBridgeSessions}
              overlayOwnerId={effectiveOwnerId}
              submitOnColorClick={false}
            />
          ) : undefined
        }
        drawerOpen={Boolean(isComposerOpen && onCreateComment)}
        morphKey={isComposerOpen ? "note" : "bar"}
        pillClassName="px-1.5"
        shape="pill"
      >
        {onCreateComment && (
          <>
            <ColorSwatchPicker
              ariaLabel={t("reader.commentColorLabel")}
              className="mx-0.5"
              onChange={(chosenColor) => {
                onCreateComment({
                  quote: overlayState.anchor.quote,
                  prefixContext: overlayState.prefixContext,
                  suffixContext: overlayState.suffixContext,
                  color: chosenColor,
                });
                onClose();
              }}
              options={COMMENT_COLOR_SPECS.map((spec) => ({
                value: spec.color,
                label: t(spec.i18nKey),
                swatchClassName: spec.dotClass,
                dataColor: spec.color,
              }))}
              preventFocusOnPointerDown
              selectOnKeyboardNav={false}
              selectionMode="action"
              size="sm"
              value={null}
            />
            <Button
              className="rounded-full"
              onClick={onToggleComposer}
              size="xs"
              variant="ghost"
            >
              <PencilIcon />
              {t("reader.addNote")}
            </Button>
            <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          </>
        )}

        {onAskAgent && (
          <Button
            className="rounded-full"
            onClick={() => {
              onAskAgent(overlayState.anchor);
              onClose();
            }}
            size="xs"
            variant="default"
          >
            <ChatPlusIcon />
            {t("reader.askAgent")}
          </Button>
        )}
        {onExcerptToDaily && (
          <Button
            className="rounded-full"
            onClick={() => {
              onExcerptToDaily(
                overlayState.anchor,
                formatReaderBlockquoteExcerpt(docTitle, overlayState.anchor, "inline"),
              );
              onClose();
            }}
            size="xs"
            variant="ghost"
          >
            <QuoteIcon />
            {t("reader.excerptToDaily")}
          </Button>
        )}
        <Button
          className="rounded-full"
          onClick={() => onCopyQuote(overlayState.anchor)}
          size="xs"
          variant="ghost"
        >
          <CopyIcon />
          {t("reader.copyQuote")}
        </Button>
      </SelectionActionBar>
        </div>
      </EditorPortal>
    </>
  );
}
