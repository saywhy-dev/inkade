"use client";

import { NodeSelection, type Selection, TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { useEffect, useMemo, useState } from "react";
import { findClosestScrollAreaViewport } from "@inkade/ui";
import { useEditorSkinScopeAttributes } from "../../core/EditorPortal.tsx";

export const BUBBLE_MENU_PLUGIN_KEYS = {
  selection: "inkadeSelectionBubble",
  link: "inkadeLinkBubble",
  table: "inkadeTableToolbar",
} as const;

export type BubbleMenuMetaAction = "hide" | "show" | "updatePosition";

/** Resolves a stable DOM anchor for an editor view without throwing on a destroyed view. */
export function resolveEditorDomAnchor(editor: Editor | null | undefined): HTMLElement | null {
  if (!editor || editor.isDestroyed) return null;
  try {
    return editor.view.dom;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

/**
 * Tracks the editor's live ProseMirror DOM element across initial `<EditorContent>` mount.
 */
export function useEditorDomAnchor(editor: Editor): HTMLElement | null {
  const [editorDom, setEditorDom] = useState<HTMLElement | null>(() => resolveEditorDomAnchor(editor));

  useEffect(() => {
    let rafId: number | undefined;
    const syncEditorDom = (): void => {
      rafId = undefined;
      const next = resolveEditorDomAnchor(editor);
      setEditorDom((prev) => (prev === next ? prev : next));
    };
    const scheduleSync = (): void => {
      if (typeof requestAnimationFrame !== "function") {
        syncEditorDom();
        return;
      }
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncEditorDom);
    };
    scheduleSync();
    editor.on("mount", scheduleSync);
    return () => {
      if (rafId !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      editor.off("mount", scheduleSync);
    };
  }, [editor]);

  return editorDom;
}

/**
 * Scoped portal attributes and `appendTo` resolver for TipTap `<BubbleMenu>` surfaces so each
 * editor instance mounts directly under `document.body` with its own skin/contrast/sepia scope
 * instead of sharing a global singleton portal root.
 */
export function useEditorBubblePortalScope(editor: Editor) {
  const editorDom = useEditorDomAnchor(editor);
  const scopeAttrs = useEditorSkinScopeAttributes(editorDom);
  const appendToBody = useMemo(() => () => document.body, []);
  return { scopeAttrs, appendToBody };
}

/**
 * Returns true when mousedown inside a floating menu targets a native or `[contenteditable]`
 * focusable input so `onMouseDown` does not prevent focusing `TEXTAREA`, `SELECT`, `INPUT`,
 * or embedded rich composers.
 */
export function shouldAllowFloatingMenuFocus(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) return false;
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  const editableAncestor = target.closest("[contenteditable]");
  if (!editableAncestor) return false;
  const attr = editableAncestor.getAttribute("contenteditable");
  return attr === "" || attr === "true" || attr === "plaintext-only";
}

export interface SelectionAnchorWithContext {
  readonly from: number;
  readonly to: number;
  readonly quote: string;
  readonly prefixContext: string;
  readonly suffixContext: string;
}

/**
 * Extracts the trimmed non-empty selection quote along with 40 chars of surrounding context
 * for contextual highlight anchor persistence.
 */
export function extractSelectionAnchorWithContext(
  editor: Editor,
  separator = " ",
): SelectionAnchorWithContext | null {
  const { from, to } = editor.state.selection;
  const quote = editor.state.doc.textBetween(from, to, separator).trim();
  if (!quote) return null;
  const prefixContext = editor.state.doc
    .textBetween(Math.max(0, from - 40), from, " ")
    .slice(-40);
  const suffixContext = editor.state.doc
    .textBetween(to, Math.min(editor.state.doc.content.size, to + 40), " ")
    .slice(0, 40);
  return { from, to, quote, prefixContext, suffixContext };
}

export function isEditorDragging(editor: Editor): boolean {
  if (editor.isDestroyed) return false;
  try {
    return Boolean(editor.view.dragging);
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

/**
 * Hides the block drag handle only during non-empty inline text selections so
 * single-block `NodeSelection` and multi-block `NodeRangeSelection` keep the grip usable.
 */
export function shouldHideDragHandleForSelection(selection: Selection): boolean {
  return selection instanceof TextSelection && !selection.empty;
}

/**
 * Single source of truth for displaying `EditorBubbleMenu`. Allows non-empty
 * `TextSelection` and marquee `NodeRangeSelection` with text while strictly excluding `NodeSelection`.
 */
export function shouldShowSelectionBubble(editor: Editor, disabled = false): boolean {
  if (disabled || editor.isDestroyed || !editor.isEditable) return false;
  if (isEditorDragging(editor)) return false;

  const { selection, doc } = editor.state;
  if (selection.empty || selection instanceof NodeSelection) return false;
  if (
    editor.isActive("codeBlock") ||
    editor.isActive("image") ||
    editor.isActive("inkadeMathBlock")
  ) {
    return false;
  }

  return doc.textBetween(selection.from, selection.to, " ").trim().length > 0;
}

export function dispatchBubbleMenuMeta(
  editor: Editor,
  pluginKey: string,
  action: BubbleMenuMetaAction,
): void {
  if (editor.isDestroyed) return;
  try {
    editor.view.dispatch(
      editor.state.tr.setMeta(pluginKey, action).setMeta("addToHistory", false),
    );
  } catch {
    // Ignore if view is unmounted
  }
}

export function hideAllEditorBubbleMenus(editor: Editor): void {
  if (editor.isDestroyed) return;
  try {
    const tr = editor.state.tr
      .setMeta(BUBBLE_MENU_PLUGIN_KEYS.selection, "hide")
      .setMeta(BUBBLE_MENU_PLUGIN_KEYS.link, "hide")
      .setMeta(BUBBLE_MENU_PLUGIN_KEYS.table, "hide")
      .setMeta("addToHistory", false);
    editor.view.dispatch(tr);
  } catch {
    // Ignore if view is unmounted
  }
}

function resolveEditorScrollTarget(editor: Editor): HTMLElement | Window | undefined {
  if (typeof window === "undefined") return undefined;
  if (editor.isDestroyed) return window;

  try {
    const dom = editor.view.dom;
    const scrollViewport = findClosestScrollAreaViewport(dom);
    if (scrollViewport) return scrollViewport;

    let parent = dom.parentElement;
    while (parent) {
      const overflowY = window.getComputedStyle(parent).overflowY;
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
        return parent;
      }
      parent = parent.parentElement;
    }
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return window;
  }

  return window;
}

/**
 * Resolves the scroll container hosting the editor (`ScrollArea` viewport first, `window` fallback)
 * and re-syncs once `<EditorContent>` attaches the ProseMirror DOM.
 */
export function useEditorScrollTarget(editor: Editor): HTMLElement | Window | undefined {
  const [scrollTarget, setScrollTarget] = useState<HTMLElement | Window | undefined>(() =>
    resolveEditorScrollTarget(editor),
  );

  useEffect(() => {
    let rafId: number | undefined;
    const sync = (): void => {
      rafId = undefined;
      const next = resolveEditorScrollTarget(editor);
      setScrollTarget((prev) => (prev === next ? prev : next));
    };
    const scheduleSync = (): void => {
      if (typeof requestAnimationFrame !== "function") {
        sync();
        return;
      }
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(sync);
    };

    // Defer syncing past BubbleMenu's initial pluginInitialized commit so React's
    // skipFirstUpdateRef does not drop the initial scrollTarget updateOptions dispatch.
    scheduleSync();
    editor.on("mount", scheduleSync);

    return () => {
      if (rafId !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      editor.off("mount", scheduleSync);
    };
  }, [editor]);

  return scrollTarget;
}

/**
 * TipTap's built-in `BubbleMenuView` binds `scrollTarget` scroll events to `resizeHandler`,
 * which applies a trailing debounce (`resizeDelay`, default 60ms) — freezing the floating menu
 * during continuous wheel/trackpad scrolling until scrolling stops.
 *
 * This hook attaches a passive per-frame `requestAnimationFrame` scroll listener that dispatches
 * `updatePosition` synchronously on each animation frame for lag-free 60/120Hz tracking.
 */
export function useInstantBubbleScrollSync(
  editor: Editor,
  pluginKey: string,
  scrollTarget: HTMLElement | Window | undefined,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled || !scrollTarget || editor.isDestroyed) return;

    let rafId = 0;
    const scheduleUpdate = (): void => {
      if (rafId !== 0) return;
      if (typeof requestAnimationFrame !== "function") {
        dispatchBubbleMenuMeta(editor, pluginKey, "updatePosition");
        return;
      }
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!editor.isDestroyed) {
          dispatchBubbleMenuMeta(editor, pluginKey, "updatePosition");
        }
      });
    };

    scrollTarget.addEventListener("scroll", scheduleUpdate, { passive: true });
    if (scrollTarget !== window && typeof window !== "undefined") {
      window.addEventListener("scroll", scheduleUpdate, { passive: true });
    }

    return () => {
      if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      scrollTarget.removeEventListener("scroll", scheduleUpdate);
      if (scrollTarget !== window && typeof window !== "undefined") {
        window.removeEventListener("scroll", scheduleUpdate);
      }
    };
  }, [editor, enabled, pluginKey, scrollTarget]);
}
