"use client";

import { NodeRangeSelection } from "@tiptap/extension-node-range";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditorPortal } from "../core/EditorPortal.tsx";

export interface EditorMarqueeSelectionProps {
  readonly editor: Editor;
  readonly surfaceRef: React.RefObject<HTMLDivElement | null>;
  readonly onDraggingChange?: ((dragging: boolean) => void) | undefined;
}

interface MarqueeRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const DRAG_THRESHOLD_PX = 5;

const IGNORE_MARQUEE_SELECTOR = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "[role='menu']",
  "[role='menuitem']",
  "[role='toolbar']",
  "[role='dialog']",
  "[data-slot='editor-bubble-menu']",
  "[data-testid='editor-bubble-menu']",
  ".inkade-drag-handle",
  ".column-resize-handle",
  "[data-testid='outline-tick-scrubber']",
  "header",
  "footer",
  ".inkade-inline-title",
  "[data-slot='table-floating-toolbar']",
  "[data-slot='link-bubble-popover']",
].join(", ");

interface TopBlockEntry {
  readonly pos: number;
  readonly end: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function findMarqueeScrollContainer(el: HTMLElement): HTMLElement | null {
  let parent = el.parentElement;
  while (parent) {
    if (parent.getAttribute("data-slot") === "scroll-area-viewport") {
      return parent;
    }
    const style = window.getComputedStyle(parent);
    if (
      style.overflowY === "auto" ||
      style.overflowY === "scroll" ||
      style.overflowX === "auto" ||
      style.overflowX === "scroll"
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

function collectTopBlocks(editor: Editor): TopBlockEntry[] {
  const blocks: TopBlockEntry[] = [];
  editor.state.doc.forEach((child, offset) => {
    const dom = editor.view.nodeDOM(offset);
    if (dom instanceof Element) {
      const rect = dom.getBoundingClientRect();
      blocks.push({
        pos: offset,
        end: offset + child.nodeSize,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      });
    }
  });
  return blocks;
}

function rectsIntersect(
  a: TopBlockEntry,
  b: MarqueeRect,
  scrollDx: number,
  scrollDy: number,
): boolean {
  const left = a.left - scrollDx;
  const top = a.top - scrollDy;
  const right = a.right - scrollDx;
  const bottom = a.bottom - scrollDy;
  return (
    bottom >= b.top &&
    top <= b.top + b.height &&
    right >= b.left &&
    left <= b.left + b.width
  );
}

/**
 * Enables Notion/Feishu-style rubber-band marquee block selection when dragging
 * from blank margins around the prose column, committing a multi-block
 * `NodeRangeSelection` without interfering with normal in-text drag selection.
 */
export function EditorMarqueeSelection({
  editor,
  surfaceRef,
  onDraggingChange,
}: EditorMarqueeSelectionProps): React.ReactElement | null {
  const [marqueeRect, setMarqueeRect] = useState<MarqueeRect | null>(null);
  const onDraggingChangeRef = useRef(onDraggingChange);
  useLayoutEffect(() => {
    onDraggingChangeRef.current = onDraggingChange;
  });

  useEffect(() => {
    const surfaceEl = surfaceRef.current;
    if (!surfaceEl || editor.isDestroyed) return;

    const listenerRoot =
      surfaceEl.closest<HTMLElement>('[data-slot="document-canvas"]') ?? surfaceEl;

    let cleanupDragListeners: (() => void) | null = null;

    const handleMouseDown = (e: MouseEvent): void => {
      if (e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey) return;
      if (!editor.isEditable || editor.isDestroyed) return;

      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest(IGNORE_MARQUEE_SELECTOR)) return;

      const pmDom = editor.view.dom;
      // Never hijack presses inside prose content elements (paragraphs, tables, callouts, etc.).
      // Note that the desktop -3.5rem left gutter lives as padding on `pmDom` itself, where targetEl === pmDom.
      if (targetEl && pmDom.contains(targetEl) && targetEl !== pmDom) {
        return;
      }

      const pmRect = pmDom.getBoundingClientRect();
      const computed = window.getComputedStyle(pmDom);
      const padLeft = Number.parseFloat(computed.paddingLeft) || 0;
      const padRight = Number.parseFloat(computed.paddingRight) || 0;
      const contentLeft = pmRect.left + padLeft;
      const contentRight = pmRect.right - padRight;

      const firstChild = pmDom.firstElementChild;
      const lastChild = pmDom.lastElementChild;
      const contentTop = firstChild ? firstChild.getBoundingClientRect().top : pmRect.top;
      const contentBottom = lastChild ? lastChild.getBoundingClientRect().bottom : pmRect.bottom;
      const minActiveTop = Math.max(contentTop - 16, pmRect.top - 16);

      const inHorizontalMargin = e.clientX < contentLeft - 2 || e.clientX > contentRight + 2;
      const startedInMargin =
        e.clientY >= minActiveTop &&
        (inHorizontalMargin || e.clientY > contentBottom + 8);

      if (!startedInMargin) {
        // Plain click in blank outer margin beside the hero/header still collapses an active
        // ProseMirror selection so BubbleMenu dismisses deterministically instead of sticking open.
        if (
          inHorizontalMargin &&
          !editor.state.selection.empty &&
          !targetEl?.closest("[data-testid='document-hero'], [data-slot='marginalia-rail']")
        ) {
          const { doc, tr, selection } = editor.state;
          tr.setSelection(TextSelection.near(doc.resolve(Math.min(selection.from, doc.content.size))));
          editor.view.dispatch(tr);
        }
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();

      const startX = e.clientX;
      const startY = e.clientY;
      const scrollContainer = findMarqueeScrollContainer(pmDom);
      const initialScrollLeft = scrollContainer ? scrollContainer.scrollLeft : window.scrollX;
      const initialScrollTop = scrollContainer ? scrollContainer.scrollTop : window.scrollY;
      // Measure top-level block coordinates once on mousedown; mousemove never reads DOM geometry.
      let cachedBlocks: TopBlockEntry[] = collectTopBlocks(editor);

      let didExceedThreshold = false;
      let hasNodeSelection = false;
      let lastRangeKey = "";
      let isFinished = false;
      let rafId = 0;
      let latestClientX = startX;
      let latestClientY = startY;

      const cancelPendingFrame = (): void => {
        if (rafId !== 0) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      const finish = (cancelled: boolean): void => {
        if (isFinished) return;
        isFinished = true;
        cancelPendingFrame();
        cachedBlocks = [];
        cleanupDragListeners?.();
        cleanupDragListeners = null;
        setMarqueeRect(null);
        if (didExceedThreshold) {
          onDraggingChangeRef.current?.(false);
        }

        if (editor.isDestroyed) return;

        if (cancelled) {
          if (hasNodeSelection) {
            const { doc, tr, selection } = editor.state;
            tr.setSelection(TextSelection.near(doc.resolve(Math.min(selection.from, doc.content.size))));
            editor.view.dispatch(tr);
          }
          return;
        }

        if (didExceedThreshold) {
          if (hasNodeSelection) {
            editor.view.focus();
          }
          return;
        }

        // Plain click in blank margin without dragging
        if (startY > contentBottom + 8) {
          editor.commands.focus("end");
        } else if (!editor.state.selection.empty) {
          const { doc, tr, selection } = editor.state;
          tr.setSelection(TextSelection.near(doc.resolve(Math.min(selection.from, doc.content.size))));
          editor.view.dispatch(tr);
          editor.view.focus();
        }
      };

      const processMoveFrame = (): void => {
        rafId = 0;
        if (isFinished || editor.isDestroyed) return;

        const dx = latestClientX - startX;
        const dy = latestClientY - startY;
        if (!didExceedThreshold) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          didExceedThreshold = true;
          onDraggingChangeRef.current?.(true);
        }

        const nextRect: MarqueeRect = {
          left: Math.min(startX, latestClientX),
          top: Math.min(startY, latestClientY),
          width: Math.max(1, Math.abs(dx)),
          height: Math.max(1, Math.abs(dy)),
        };
        setMarqueeRect(nextRect);

        const currentScrollLeft = scrollContainer ? scrollContainer.scrollLeft : window.scrollX;
        const currentScrollTop = scrollContainer ? scrollContainer.scrollTop : window.scrollY;
        const scrollDx = currentScrollLeft - initialScrollLeft;
        const scrollDy = currentScrollTop - initialScrollTop;

        let firstMatch: TopBlockEntry | null = null;
        let lastMatch: TopBlockEntry | null = null;

        for (const block of cachedBlocks) {
          if (rectsIntersect(block, nextRect, scrollDx, scrollDy)) {
            if (!firstMatch) firstMatch = block;
            lastMatch = block;
          }
        }

        if (firstMatch && lastMatch) {
          const nextKey = `${firstMatch.pos}:${lastMatch.end}`;
          if (nextKey !== lastRangeKey) {
            const { doc, tr } = editor.state;
            const rangeSel = NodeRangeSelection.create(doc, firstMatch.pos, lastMatch.end, 0);
            editor.view.dispatch(tr.setSelection(rangeSel));
            lastRangeKey = nextKey;
            hasNodeSelection = true;
          }
        } else if (hasNodeSelection) {
          const { doc, tr, selection } = editor.state;
          tr.setSelection(TextSelection.near(doc.resolve(Math.min(selection.from, doc.content.size))));
          editor.view.dispatch(tr);
          lastRangeKey = "";
          hasNodeSelection = false;
        }
      };

      const handleMouseMove = (ev: MouseEvent): void => {
        if ((ev.buttons & 1) === 0 && didExceedThreshold) {
          finish(false);
          return;
        }
        latestClientX = ev.clientX;
        latestClientY = ev.clientY;
        if (rafId === 0) {
          rafId = window.requestAnimationFrame(processMoveFrame);
        }
      };

      const handleMouseUp = (): void => {
        finish(false);
      };

      const handleKeyDown = (ev: KeyboardEvent): void => {
        if (ev.key === "Escape") {
          finish(true);
        }
      };

      const handleWindowBlur = (): void => {
        finish(false);
      };

      cleanupDragListeners = () => {
        cancelPendingFrame();
        cachedBlocks = [];
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
        window.removeEventListener("keydown", handleKeyDown);
        window.removeEventListener("blur", handleWindowBlur);
      };

      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
      window.addEventListener("keydown", handleKeyDown);
      window.addEventListener("blur", handleWindowBlur);
    };

    listenerRoot.addEventListener("mousedown", handleMouseDown, { capture: true });
    return () => {
      listenerRoot.removeEventListener("mousedown", handleMouseDown, { capture: true });
      cleanupDragListeners?.();
    };
  }, [editor, surfaceRef]);

  if (!marqueeRect) {
    return null;
  }

  return (
    <EditorPortal anchor={surfaceRef}>
      <div
        aria-hidden="true"
        className="pointer-events-none fixed z-30 rounded-md border border-primary/55 bg-primary/10"
        data-testid="editor-marquee-box"
        style={{
          left: `${marqueeRect.left}px`,
          top: `${marqueeRect.top}px`,
          width: `${marqueeRect.width}px`,
          height: `${marqueeRect.height}px`,
        }}
      />
    </EditorPortal>
  );
}
