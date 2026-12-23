import type { CommentColor, SelectionAnchor } from "@inkade/core";
import type React from "react";
import { useCallback, useState } from "react";
import { useCopyToClipboard, useEventListener } from "usehooks-ts";
import type { FloatingSelectionState } from "./reader-dom-helpers.ts";
import {
  extractSelectionOverlayAnchor,
  formatReaderBlockquoteExcerpt,
  type SelectionOverlayState,
} from "./reader-utils.ts";
import { COMMENT_COLORS } from "@inkade/core/pure";

export interface UseReaderSelectionOverlayOptions {
  readonly docTitle: string;
  readonly contentMarkdown: string;
  readonly proseRef: React.RefObject<HTMLDivElement | null>;
  readonly onCopyQuoteLink?: ((anchor: SelectionAnchor) => void) | undefined;
}

export function useReaderSelectionOverlay({
  docTitle,
  contentMarkdown,
  proseRef,
  onCopyQuoteLink,
}: UseReaderSelectionOverlayOptions) {
  const [overlayState, setOverlayState] = useState<SelectionOverlayState>(null);
  const [, copyReaderQuoteToClipboard] = useCopyToClipboard();

  const closeOverlay = useCallback((): void => setOverlayState(null), []);

  const openComposerForAnchor = useCallback((base: FloatingSelectionState): void => {
    setOverlayState({ ...base, mode: "composer", noteInput: "", noteColor: COMMENT_COLORS.byKey.Amber });
  }, []);

  const openComposerOnCurrent = useCallback((): void => {
    setOverlayState((prev) =>
      prev && prev.mode !== "composer"
        ? { ...prev, mode: "composer", noteInput: "", noteColor: COMMENT_COLORS.byKey.Amber }
        : prev,
    );
  }, []);

  const toggleComposer = useCallback((): void => {
    setOverlayState((prev) => {
      if (!prev) return prev;
      if (prev.mode === "composer") {
        const { noteInput: _n, noteColor: _c, ...rest } = prev;
        return { ...rest, mode: "toolbar" };
      }
      return { ...prev, mode: "composer", noteInput: "", noteColor: COMMENT_COLORS.byKey.Amber };
    });
  }, []);

  const setNoteInput = useCallback((value: string): void => {
    setOverlayState((prev) => (prev?.mode === "composer" ? { ...prev, noteInput: value } : prev));
  }, []);

  const setNoteColor = useCallback((color: CommentColor): void => {
    setOverlayState((prev) => (prev?.mode === "composer" ? { ...prev, noteColor: color } : prev));
  }, []);

  const updateSelectionToolbar = useCallback((): void => {
    const container = proseRef.current;
    if (!container || typeof window === "undefined") {
      setOverlayState(null);
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setOverlayState((prev) => (prev?.mode === "composer" ? prev : null));
      return;
    }
    const rawQuote = selection.toString().trim();
    const range = rawQuote ? selection.getRangeAt(0) : null;
    const proseRoot = container.querySelector<HTMLElement>(".inkade-prose") ?? container;
    if (!rawQuote || !range || !proseRoot.contains(range.commonAncestorContainer)) {
      setOverlayState(null);
      return;
    }
    setOverlayState({
      ...extractSelectionOverlayAnchor(container, contentMarkdown, range, rawQuote),
      mode: "toolbar",
    });
  }, [contentMarkdown, proseRef]);

  useEventListener("keydown", (event: KeyboardEvent) => {
    if (overlayState && event.key === "Escape") setOverlayState(null);
  });

  useEventListener(
    "pointerdown",
    (event: PointerEvent) => {
      if (!overlayState) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest('[data-slot="selection-action-bar"]') ||
        target?.closest('[data-inkade-ui-overlay="true"]')
      ) {
        return;
      }
      setOverlayState(null);
    },
    undefined,
    { capture: true },
  );

  const handleCopyQuote = useCallback(
    (anchor: SelectionAnchor): void => {
      if (onCopyQuoteLink) {
        onCopyQuoteLink(anchor);
      } else {
        void copyReaderQuoteToClipboard(formatReaderBlockquoteExcerpt(docTitle, anchor, "footer"));
      }
      setOverlayState(null);
    },
    [copyReaderQuoteToClipboard, docTitle, onCopyQuoteLink],
  );

  return {
    overlayState,
    closeOverlay,
    openComposerForAnchor,
    openComposerOnCurrent,
    toggleComposer,
    setNoteInput,
    setNoteColor,
    updateSelectionToolbar,
    handleCopyQuote,
  };
}
