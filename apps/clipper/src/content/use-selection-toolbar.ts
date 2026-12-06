import {
  extractSelectionHighlightAnchor,
  extractSelectionMarkdown,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/extractor";
import type { HighlightColor } from "@inkade/core";
import { useEffect, useState } from "react";
import { isDisallowedSelectionNode } from "./overlay-geometry.ts";

export interface FloatingSelectionState {
  readonly anchor: ExtractedHighlightAnchor;
  readonly selectionMarkdown: string;
  readonly rectTop: number;
  readonly rectBottom: number;
  readonly rectCenterX: number;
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
        if (activePopover === "none") {
          setState(null);
          onSelectionChange?.(null, "");
        }
        return;
      }
      if (isDisallowedSelectionNode(sel.anchorNode, readerArticleEl)) return;
      const text = sel.toString().trim();
      if (text.length < 2) {
        if (activePopover === "none") {
          setState(null);
          onSelectionChange?.(null, "");
        }
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const anchor = extractSelectionHighlightAnchor(document, {
        pageUrl: window.location.href,
        title: document.title,
        selection: sel,
        rootNode: readerArticleEl?.contains(sel.anchorNode) ? readerArticleEl : document.body,
      });
      if (!anchor) return;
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
    const scheduleInspect = () => {
      if (inspectTimer !== 0) window.clearTimeout(inspectTimer);
      inspectTimer = window.setTimeout(() => {
        inspectTimer = 0;
        inspectSelection();
      }, 20);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActivePopover("none");
        setState(null);
        return;
      }
      if (e.shiftKey) scheduleInspect();
    };
    const onMouseDown = (e: MouseEvent) => {
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      if (!path.some((node) => node instanceof Element && node.classList?.contains("ink-toolbar"))) {
        setActivePopover("none");
        setNoteText("");
        setAdePrompt("");
      }
    };
    const onScroll = () => {
      if (activePopover === "none") inspectSelection();
    };

    document.addEventListener("mouseup", scheduleInspect);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    readerArticleEl?.addEventListener("mouseup", scheduleInspect);
    readerArticleEl?.addEventListener("mousedown", onMouseDown);
    return () => {
      if (inspectTimer !== 0) window.clearTimeout(inspectTimer);
      document.removeEventListener("mouseup", scheduleInspect);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("scroll", onScroll, true);
      readerArticleEl?.removeEventListener("mouseup", scheduleInspect);
      readerArticleEl?.removeEventListener("mousedown", onMouseDown);
    };
  }, [enabled, hiddenForSession, activePopover, readerArticleEl, shadowRoot, onSelectionChange]);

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
