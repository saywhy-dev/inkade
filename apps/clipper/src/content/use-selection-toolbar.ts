import {
  extractSelectionHighlightAnchor,
  extractSelectionMarkdown,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/dom";
import type { HighlightColor } from "@inkade/core/clipper-lite";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isDisallowedSelectionNode } from "./overlay-geometry.ts";

export interface FloatingSelectionState {
  readonly anchor: ExtractedHighlightAnchor;
  readonly selectionMarkdown: string;
  readonly rectTop: number;
  readonly rectBottom: number;
  readonly rectCenterX: number;
}

function resolveAnchorLineRect(range: Range): DOMRect | null {
  const clientRects = Array.from(range.getClientRects?.() ?? []).filter(
    (r) => r.width > 0.5 && r.height > 0.5,
  );
  if (clientRects.length > 0) {
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const firstVisible = clientRects.find((r) => r.bottom > 0 && r.top < vh);
    return firstVisible ?? clientRects[0]!;
  }
  const bounding = range.getBoundingClientRect();
  return bounding.width === 0 && bounding.height === 0 ? null : bounding;
}

export function useSelectionToolbarState({
  enabled,
  defaultHighlightColor,
  readerArticleEl,
  shadowRoot,
  onSelectionChange,
}: {
  readonly enabled: boolean;
  readonly defaultHighlightColor: HighlightColor;
  readonly readerArticleEl?: HTMLElement | null | undefined;
  readonly shadowRoot?: ShadowRoot | null | undefined;
  readonly onSelectionChange?:
    | ((selection: ExtractedHighlightAnchor | null, selectionMarkdown: string) => void)
    | undefined;
}) {
  const [hiddenForSession, setHiddenForSession] = useState(false);
  const [state, setState] = useState<FloatingSelectionState | null>(null);
  const [activePopover, setActivePopover] = useState<"none" | "note" | "ade">("none");
  const [noteText, setNoteText] = useState("");
  const [adePrompt, setAdePrompt] = useState("");
  const [noteColor, setNoteColor] = useState<HighlightColor>(defaultHighlightColor);
  const lastQuoteRef = useRef<string>("");
  const activePopoverRef = useRef(activePopover);
  const stateRef = useRef(state);

  useLayoutEffect(() => {
    activePopoverRef.current = activePopover;
    stateRef.current = state;
  });

  useEffect(() => {
    if (activePopover === "none") {
      setNoteColor(defaultHighlightColor);
    }
  }, [defaultHighlightColor, activePopover]);

  useEffect(() => {
    setState(null);
    setActivePopover("none");
    setNoteText("");
    setAdePrompt("");
    lastQuoteRef.current = "";
    onSelectionChange?.(null, "");
  }, [readerArticleEl, onSelectionChange]);

  useEffect(() => {
    if (!enabled || hiddenForSession || typeof document === "undefined") {
      setState(null);
      setActivePopover("none");
      return;
    }

    const resolveSelection = (): Selection | null => {
      const shadowSel = (
        shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null
      )?.getSelection?.();
      if (shadowSel && !shadowSel.isCollapsed && shadowSel.rangeCount > 0) {
        return shadowSel;
      }
      return window.getSelection();
    };

    const inspectSelection = () => {
      const sel = resolveSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        if (activePopoverRef.current === "none") {
          setState(null);
          onSelectionChange?.(null, "");
        }
        return;
      }
      if (isDisallowedSelectionNode(sel.anchorNode, readerArticleEl)) return;
      const text = sel.toString().trim();
      if (text.length < 2) {
        if (activePopoverRef.current === "none") {
          setState(null);
          onSelectionChange?.(null, "");
        }
        return;
      }
      const rect = resolveAnchorLineRect(sel.getRangeAt(0));
      if (!rect) return;
      const vh = window.innerHeight;
      if (rect.bottom < 0 || rect.top > vh) {
        if (activePopoverRef.current === "none") {
          setState(null);
        }
        return;
      }

      const anchor = extractSelectionHighlightAnchor(document, {
        pageUrl: window.location.href,
        title: document.title,
        selection: sel,
        rootNode: readerArticleEl?.contains(sel.anchorNode) ? readerArticleEl : document.body,
      });
      if (!anchor) return;
      if (lastQuoteRef.current && lastQuoteRef.current !== anchor.quote) {
        setNoteText("");
        setAdePrompt("");
      }
      lastQuoteRef.current = anchor.quote;
      const selectionMarkdown = extractSelectionMarkdown(document, window.location.href, sel);
      onSelectionChange?.(anchor, selectionMarkdown);
      setState({
        anchor,
        selectionMarkdown,
        rectTop: rect.top,
        rectBottom: rect.bottom,
        rectCenterX: rect.left + rect.width / 2,
      });
    };

    let inspectTimer = 0;
    const scheduleInspect = (delayMs = 20) => {
      if (inspectTimer !== 0) window.clearTimeout(inspectTimer);
      inspectTimer = window.setTimeout(() => {
        inspectTimer = 0;
        inspectSelection();
      }, delayMs);
    };
    const onMouseUp = () => scheduleInspect(20);
    const onSelectionChangeEvent = () => {
      if (activePopoverRef.current === "none") {
        scheduleInspect(65);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" && stateRef.current) {
        e.preventDefault();
        e.stopPropagation();
        if (activePopoverRef.current !== "none") {
          setActivePopover("none");
        } else {
          setState(null);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.shiftKey) scheduleInspect(20);
    };
    const onMouseDown = (e: MouseEvent) => {
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      const insideToolbar = path.some(
        (node) =>
          node instanceof Element &&
          (node.classList?.contains("ink-toolbar-pill") ||
            node.classList?.contains("ink-toolbar-drawer")),
      );
      if (!insideToolbar) {
        // Preserve noteText / adePrompt drafts so accidental outside clicks never lose typed notes.
        setActivePopover("none");
      }
    };
    const onScroll = () => {
      if (activePopoverRef.current === "none") {
        inspectSelection();
      }
    };

    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("selectionchange", onSelectionChangeEvent);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    readerArticleEl?.addEventListener("mouseup", onMouseUp);
    readerArticleEl?.addEventListener("mousedown", onMouseDown);
    return () => {
      if (inspectTimer !== 0) window.clearTimeout(inspectTimer);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChangeEvent);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("scroll", onScroll, true);
      readerArticleEl?.removeEventListener("mouseup", onMouseUp);
      readerArticleEl?.removeEventListener("mousedown", onMouseDown);
    };
  }, [enabled, hiddenForSession, readerArticleEl, shadowRoot, onSelectionChange]);

  return {
    hiddenForSession,
    setHiddenForSession,
    state,
    setState,
    activePopover,
    setActivePopover,
    noteText,
    setNoteText,
    adePrompt,
    setAdePrompt,
    noteColor,
    setNoteColor,
  };
}
