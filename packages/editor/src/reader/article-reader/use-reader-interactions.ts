import type {
  AdeThreadBinding,
  DocumentHighlight,
  HighlightColor,
  ReaderTypographyPrefs,
  SelectionAnchor,
  TocEntry,
} from "@inkade/core";
import type React from "react";
import { useHighlightDomSync } from "./useHighlightDomSync.ts";
import { useReaderBlockCursor } from "./useReaderBlockCursor.ts";
import { useReaderSelectionOverlay } from "./useReaderSelectionOverlay.ts";
import { useReadingScrollProgress } from "./useReadingScrollProgress.ts";
import { useTocActiveHeading } from "./useTocActiveHeading.ts";

export interface UseReaderInteractionsOptions {
  readonly docId: string;
  readonly docTitle: string;
  readonly contentMarkdown: string;
  readonly renderedMarkdown: string;
  readonly toc: readonly TocEntry[];
  readonly showToc: boolean;
  readonly highlights: readonly DocumentHighlight[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly hoveredHighlightId?: import("@inkade/core").HighlightId | null | undefined;
  readonly prefs: ReaderTypographyPrefs;
  readonly enableKeyboardNav: boolean;
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly proseRef: React.RefObject<HTMLDivElement | null>;
  readonly progressBarRef: React.RefObject<HTMLDivElement | null>;
  readonly onCreateHighlight?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: HighlightColor;
    readonly noteMarkdown?: string;
  }) => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onCopyQuoteLink?: ((anchor: SelectionAnchor) => void) | undefined;
}

export function useReaderInteractions({
  docId,
  docTitle,
  contentMarkdown,
  renderedMarkdown,
  toc,
  showToc,
  highlights,
  bindings,
  hoveredHighlightId: controlledHoveredHighlightId,
  prefs,
  enableKeyboardNav,
  rootRef,
  proseRef,
  progressBarRef,
  onCreateHighlight,
  onAskAgent,
  onCopyQuoteLink,
}: UseReaderInteractionsOptions) {
  useReadingScrollProgress({
    docId,
    renderedMarkdown,
    rootRef,
    progressBarRef,
  });

  const { activeSlug, handleSelectTocSlug } = useTocActiveHeading({
    proseRef,
    showToc,
    toc,
    renderedMarkdown,
  });

  const {
    anchorPositions,
    activeHighlightId,
    setActiveHighlightId,
    hoveredHighlightId,
    setHoveredHighlightId,
    handleJumpToHighlight,
  } = useHighlightDomSync({
    proseRef,
    highlights,
    bindings,
    renderedMarkdown,
    prefs,
    hoveredHighlightId: controlledHoveredHighlightId,
  });

  const selectionOverlay = useReaderSelectionOverlay({
    docTitle,
    contentMarkdown,
    proseRef,
    onCopyQuoteLink,
  });

  useReaderBlockCursor({
    proseRef,
    contentMarkdown,
    renderedMarkdown,
    enableKeyboardNav,
    overlayState: selectionOverlay.overlayState,
    onCreateHighlight,
    onAskAgent,
    openComposerForAnchor: selectionOverlay.openComposerForAnchor,
    openComposerOnCurrent: selectionOverlay.openComposerOnCurrent,
    closeOverlay: selectionOverlay.closeOverlay,
  });

  return {
    activeSlug,
    overlayState: selectionOverlay.overlayState,
    closeOverlay: selectionOverlay.closeOverlay,
    toggleComposer: selectionOverlay.toggleComposer,
    setNoteInput: selectionOverlay.setNoteInput,
    setNoteColor: selectionOverlay.setNoteColor,
    anchorPositions,
    activeHighlightId,
    setActiveHighlightId,
    hoveredHighlightId,
    setHoveredHighlightId,
    updateSelectionToolbar: selectionOverlay.updateSelectionToolbar,
    handleCopyQuote: selectionOverlay.handleCopyQuote,
    handleJumpToHighlight,
    handleSelectTocSlug,
  };
}
