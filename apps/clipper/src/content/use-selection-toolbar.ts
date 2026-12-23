import {
  extractSelectionHighlightAnchor,
  extractSelectionMarkdown,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/dom";
import { ignoreExpectedError, type CommentColor } from "@inkade/core/clipper-lite";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isDisallowedSelection } from "./overlay-geometry.ts";

export type ToolbarPopoverKind = "none" | "note" | "ade" | "visibility";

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

function resolveActiveHtmlElement(shadowRoot?: ShadowRoot | null): HTMLElement | null {
  const HtmlEl = typeof window !== "undefined" ? window.HTMLElement : undefined;
  if (typeof HtmlEl !== "function") return null;
  if (shadowRoot?.activeElement instanceof HtmlEl) return shadowRoot.activeElement;
  if (document.activeElement instanceof HtmlEl) return document.activeElement;
  return null;
}

export function useSelectionToolbarState({
  enabled,
  defaultHighlightColor,
  showAiAction = false,
  readerArticleEl,
  shadowRoot,
  onSelectionChange,
}: {
  readonly enabled: boolean;
  readonly defaultHighlightColor: CommentColor;
  readonly showAiAction?: boolean | undefined;
  readonly readerArticleEl?: HTMLElement | null | undefined;
  readonly shadowRoot?: ShadowRoot | null | undefined;
  readonly onSelectionChange?:
    | ((selection: ExtractedHighlightAnchor | null, selectionMarkdown: string) => void)
    | undefined;
}) {
  const [hiddenForSession, setHiddenForSession] = useState(false);
  const [state, setState] = useState<FloatingSelectionState | null>(null);
  const [activePopover, setActivePopover] = useState<ToolbarPopoverKind>("none");
  const [noteText, setNoteText] = useState("");
  const [adePrompt, setAdePrompt] = useState("");
  const [noteColor, setNoteColor] = useState<CommentColor>(defaultHighlightColor);
  const lastQuoteRef = useRef<string>("");
  const lastSelectionEmptyRef = useRef(true);
  const activePopoverRef = useRef<ToolbarPopoverKind>(activePopover);
  const stateRef = useRef(state);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    activePopoverRef.current = activePopover;
    stateRef.current = state;
  });

  useEffect(() => {
    if (!showAiAction && activePopover === "ade") {
      setActivePopover("none");
    }
  }, [activePopover, showAiAction]);

  const setActivePopoverWithFocus = useCallback(
    (next: ToolbarPopoverKind | ((prev: ToolbarPopoverKind) => ToolbarPopoverKind)) => {
      const resolved = typeof next === "function" ? next(activePopoverRef.current) : next;
      if (activePopoverRef.current === "none" && resolved !== "none") {
        prevFocusRef.current = resolveActiveHtmlElement(shadowRoot);
      } else if (activePopoverRef.current !== "none" && resolved === "none") {
        const prev = prevFocusRef.current;
        prevFocusRef.current = null;
        if (prev && prev.isConnected && prev !== document.body) {
          try {
            prev.focus({ preventScroll: true });
          } catch (err) {
            ignoreExpectedError(err, "cleanup_best_effort");
          }
        }
      }
      setActivePopover(resolved);
    },
    [shadowRoot],
  );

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
    lastSelectionEmptyRef.current = true;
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

    const clearEmptySelection = () => {
      if (activePopoverRef.current !== "none") return;
      if (stateRef.current !== null) {
        setState(null);
      }
      if (!lastSelectionEmptyRef.current) {
        lastSelectionEmptyRef.current = true;
        onSelectionChange?.(null, "");
      }
    };

    const inspectSelection = () => {
      const sel = resolveSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        clearEmptySelection();
        return;
      }
      if (isDisallowedSelection(sel, readerArticleEl, shadowRoot)) {
        if (activePopoverRef.current === "none" && stateRef.current !== null) {
          setState(null);
        }
        return;
      }
      const text = sel.toString().trim();
      if (text.length < 2) {
        clearEmptySelection();
        return;
      }
      const rect = resolveAnchorLineRect(sel.getRangeAt(0));
      if (!rect) return;
      const vh = window.innerHeight;
      if (rect.bottom < 0 || rect.top > vh) {
        if (activePopoverRef.current === "none" && stateRef.current !== null) {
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
      lastSelectionEmptyRef.current = false;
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
    let scrollRafId = 0;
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
          setActivePopoverWithFocus("none");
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
      if (activePopoverRef.current !== "none" || scrollRafId !== 0) return;
      scrollRafId = window.requestAnimationFrame(() => {
        scrollRafId = 0;
        if (activePopoverRef.current === "none") {
          inspectSelection();
        }
      });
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
      if (scrollRafId !== 0) window.cancelAnimationFrame(scrollRafId);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChangeEvent);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("scroll", onScroll, true);
      readerArticleEl?.removeEventListener("mouseup", onMouseUp);
      readerArticleEl?.removeEventListener("mousedown", onMouseDown);
    };
  }, [enabled, hiddenForSession, readerArticleEl, setActivePopoverWithFocus, shadowRoot, onSelectionChange]);

  return {
    hiddenForSession,
    setHiddenForSession,
    state,
    setState,
    activePopover,
    setActivePopover: setActivePopoverWithFocus,
    noteText,
    setNoteText,
    adePrompt,
    setAdePrompt,
    noteColor,
    setNoteColor,
  };
}
