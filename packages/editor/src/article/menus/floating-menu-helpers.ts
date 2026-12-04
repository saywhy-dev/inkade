"use client";

import { NodeSelection, type Selection, TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { useEffect, useState } from "react";
import { findClosestScrollAreaViewport } from "@inkade/ui";

export const BUBBLE_MENU_PLUGIN_KEYS = {
  selection: "inkadeSelectionBubble",
  link: "inkadeLinkBubble",
  table: "inkadeTableToolbar",
} as const;

export type BubbleMenuMetaAction = "hide" | "show" | "updatePosition";

export function getBubbleMenuPortalTarget(): HTMLElement {
  const skinEl = document.querySelector<HTMLElement>("[data-skin]:not([role='radio'])");
  const activeSkin = skinEl?.getAttribute("data-skin") ?? "inkade";
  let root = document.getElementById("inkade-bubble-portal-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "inkade-bubble-portal-root";
    root.className = "contents";
    document.body.appendChild(root);
  }
  if (root.getAttribute("data-skin") !== activeSkin) {
    root.setAttribute("data-skin", activeSkin);
  }
  return root;
}

export function isEditorDragging(editor: Editor): boolean {
  if (editor.isDestroyed) return false;
  try {
    return Boolean(editor.view.dragging);
  } catch {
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

export function resolveEditorScrollTarget(editor: Editor): HTMLElement | Window | undefined {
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
