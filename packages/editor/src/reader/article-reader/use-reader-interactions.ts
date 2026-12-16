import type {
  AdeThreadBinding,
  CommentColor,
  EntityCommentId,
  EntityCommentRecord,
  ReaderTypographyPrefs,
  SelectionAnchor,
  ThreadBindingId,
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
  readonly comments: readonly EntityCommentRecord[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly hoveredCommentId?: EntityCommentId | null | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly prefs: ReaderTypographyPrefs;
  readonly enableKeyboardNav: boolean;
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly proseRef: React.RefObject<HTMLDivElement | null>;
  readonly progressBarRef: React.RefObject<HTMLDivElement | null>;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string;
    readonly mentionBindingId?: ThreadBindingId | undefined;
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
  comments,
  bindings,
  hoveredCommentId: controlledHoveredCommentId,
  overlayOwnerId,
  prefs,
  enableKeyboardNav,
  rootRef,
  proseRef,
  progressBarRef,
  onCreateComment,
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
    activeCommentId,
    setActiveCommentId,
    hoveredCommentId,
    setHoveredCommentId,
    handleJumpToComment,
  } = useHighlightDomSync({
    proseRef,
    comments,
    bindings,
    renderedMarkdown,
    prefs,
    hoveredCommentId: controlledHoveredCommentId,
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
    overlayOwnerId,
    overlayState: selectionOverlay.overlayState,
    onCreateComment,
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
    activeCommentId,
    setActiveCommentId,
    hoveredCommentId,
    setHoveredCommentId,
    updateSelectionToolbar: selectionOverlay.updateSelectionToolbar,
    handleCopyQuote: selectionOverlay.handleCopyQuote,
    handleJumpToComment,
    handleSelectTocSlug,
  };
}
