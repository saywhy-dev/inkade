import type { CommentColor, SelectionAnchor, ThreadBindingId } from "@inkade/core";
import { useAppShortcut } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { type FloatingSelectionState, getReaderCursorBlocks } from "./reader-dom-helpers.ts";
import { buildCursorBlockAnchor, type SelectionOverlayState } from "./reader-utils.ts";
import { COMMENT_COLORS } from "@inkade/core/pure";

export interface UseReaderBlockCursorOptions {
  readonly proseRef: React.RefObject<HTMLDivElement | null>;
  readonly contentMarkdown: string;
  readonly renderedMarkdown: string;
  readonly enableKeyboardNav: boolean;
  readonly overlayOwnerId?: string | undefined;
  readonly overlayState: SelectionOverlayState;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly openComposerForAnchor: (base: FloatingSelectionState) => void;
  readonly openComposerOnCurrent: () => void;
  readonly closeOverlay: () => void;
}

export function useReaderBlockCursor({
  proseRef,
  contentMarkdown,
  renderedMarkdown,
  enableKeyboardNav,
  overlayOwnerId,
  overlayState,
  onCreateComment,
  onAskAgent,
  openComposerForAnchor,
  openComposerOnCurrent,
  closeOverlay,
}: UseReaderBlockCursorOptions): void {
  const [cursorIndex, setCursorIndex] = useState<number>(-1);

  useEffect(() => {
    const container = proseRef.current;
    if (!container) return;
    const blocks = getReaderCursorBlocks(container);
    for (const [idx, el] of blocks.entries()) {
      if (idx === cursorIndex) el.setAttribute("data-reader-cursor", "true");
      else el.removeAttribute("data-reader-cursor");
    }
  }, [cursorIndex, proseRef, renderedMarkdown]);

  const onEnableKeyboardNavKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      const container = proseRef.current;
      if (!container) return;
      const blocks = getReaderCursorBlocks(container);
      if (blocks.length === 0) return;

      const resolveActiveSel = (): FloatingSelectionState | null => {
        if (overlayState) return overlayState;
        const target = cursorIndex >= 0 ? blocks[cursorIndex] : undefined;
        return target ? buildCursorBlockAnchor(container, target, contentMarkdown) : null;
      };

      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        const nextIdx = Math.min(blocks.length - 1, cursorIndex < 0 ? 0 : cursorIndex + 1);
        setCursorIndex(nextIdx);
        blocks[nextIdx]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        const nextIdx = Math.max(0, cursorIndex < 0 ? 0 : cursorIndex - 1);
        setCursorIndex(nextIdx);
        blocks[nextIdx]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else if (event.key === "Escape" && cursorIndex >= 0) {
        setCursorIndex(-1);
        closeOverlay();
      } else if (event.key === "h" && onCreateComment) {
        const activeSel = resolveActiveSel();
        if (!activeSel) return;
        event.preventDefault();
        onCreateComment({
          quote: activeSel.anchor.quote,
          prefixContext: activeSel.prefixContext,
          suffixContext: activeSel.suffixContext,
          color: COMMENT_COLORS.byKey.Amber,
        });
        closeOverlay();
      } else if (event.key === "n" && onCreateComment) {
        if (overlayState) {
          event.preventDefault();
          openComposerOnCurrent();
          return;
        }
        const cursorAnchor = resolveActiveSel();
        if (!cursorAnchor) return;
        event.preventDefault();
        openComposerForAnchor(cursorAnchor);
      } else if (event.key === "g" && onAskAgent) {
        const activeSel = resolveActiveSel();
        if (!activeSel) return;
        event.preventDefault();
        onAskAgent(activeSel.anchor);
        closeOverlay();
      }
    },
    [
      closeOverlay,
      contentMarkdown,
      cursorIndex,
      onAskAgent,
      onCreateComment,
      openComposerForAnchor,
      openComposerOnCurrent,
      overlayState,
      proseRef,
    ],
  );

  useAppShortcut({
    enabled: enableKeyboardNav,
    ignoreTargets: "editable",
    ignoreWhenOverlayOpen: true,
    overlayOwnerId,
    shouldHandle: (event) => !event.metaKey && !event.ctrlKey && !event.altKey,
    onKeyDown: onEnableKeyboardNavKeyDown,
  });
}
