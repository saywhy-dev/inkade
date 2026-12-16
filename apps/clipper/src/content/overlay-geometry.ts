import {
  CLIPPER_ROOT_ELEMENT_ID,
  CLIPPER_UI_CHROME_ATTR,
} from "@inkade/clipper-core/dom";
import type { ViewportRect } from "./highlight-renderer.ts";

export const CHROME_ATTR_SELECTOR = `[${CLIPPER_UI_CHROME_ATTR}='true']`;

export const INKADE_UI_CHROME_PROPS: Readonly<Record<string, string>> = {
  [CLIPPER_UI_CHROME_ATTR]: "true",
};

export function translateRect(rect: ViewportRect, dx: number, dy: number): ViewportRect {
  return { left: rect.left + dx, top: rect.top + dy, width: rect.width, height: rect.height };
}

export function isRectInViewport(rect: ViewportRect, margin = 40): boolean {
  if (typeof window === "undefined") return true;
  const vh = window.innerHeight;
  const vw = window.innerWidth;
  return (
    rect.top + rect.height >= -margin &&
    rect.top <= vh + margin &&
    rect.left + rect.width >= -margin &&
    rect.left <= vw + margin
  );
}

export function isDisallowedSelectionNode(
  node: Node | null,
  readerArticleEl?: HTMLElement | null,
): boolean {
  const el = node instanceof Element ? node : node?.parentElement ?? null;
  if (!el) return false;
  if (
    el.closest(
      `${CHROME_ATTR_SELECTOR}, .ink-float-card, .ink-reader-bar, .ink-toast-stack, .ink-reader-rail, .ink-reader-rail-drawer`,
    )
  ) {
    return true;
  }
  const insideHostShadow = Boolean(el.closest(`#${CLIPPER_ROOT_ELEMENT_ID}`));
  if (insideHostShadow && (!readerArticleEl || !readerArticleEl.contains(el))) {
    return true;
  }
  if (el instanceof HTMLElement && el.isContentEditable) {
    return true;
  }
  return Boolean(
    el.closest(
      "input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox'], .cm-editor, .monaco-editor, .ProseMirror",
    ),
  );
}

export function clearDocumentAndShadowSelection(shadowRoot?: ShadowRoot | null): void {
  try {
    (
      shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null
    )?.getSelection?.()?.removeAllRanges();
  } catch {
    // Shadow selection API is optional across browsers.
  }
  try {
    window.getSelection()?.removeAllRanges();
  } catch {
    // Ignore selection clear failures on detached documents.
  }
}

export interface ToolbarLayoutPositions {
  readonly pillLeft: number;
  readonly pillTop: number;
  readonly drawerLeft: number;
  readonly drawerTop: number;
}

/**
 * Computes stable coordinates for the detached 36px selection pill and its optional 304px popover
 * drawer so opening a drawer never teleports the pill away from the cursor.
 */
export function computeToolbarPillAndDrawerPosition(params: {
  readonly rectCenterX: number;
  readonly rectTop: number;
  readonly rectBottom: number;
  readonly pillWidth?: number | undefined;
  readonly drawerHeight?: number | undefined;
}): ToolbarLayoutPositions {
  const pillWidth = params.pillWidth && params.pillWidth > 40 ? params.pillWidth : 264;
  const pillHeight = 36;
  const drawerWidth = 304;
  const drawerHeight = params.drawerHeight && params.drawerHeight > 40 ? params.drawerHeight : 196;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  const pillLeft = Math.min(
    Math.max(12, params.rectCenterX - pillWidth / 2),
    Math.max(12, vw - pillWidth - 12),
  );
  const canPlacePillAbove = params.rectTop > pillHeight + 16;
  const pillTop = canPlacePillAbove
    ? Math.max(12, params.rectTop - pillHeight - 10)
    : Math.min(Math.max(12, vh - pillHeight - 12), params.rectBottom + 10);

  const drawerLeft = Math.min(
    Math.max(12, params.rectCenterX - drawerWidth / 2),
    Math.max(12, vw - drawerWidth - 12),
  );
  const fitsBelowPill = pillTop + pillHeight + 8 + drawerHeight <= vh - 12;
  const drawerTop = fitsBelowPill
    ? pillTop + pillHeight + 6
    : Math.max(12, pillTop - drawerHeight - 6);

  return { pillLeft, pillTop, drawerLeft, drawerTop };
}

export function computeOverlayPopoverPosition(anchorRect: ViewportRect): {
  readonly left: number;
  readonly top: number;
} {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1000;
  const vh = typeof window !== "undefined" ? window.innerHeight : 700;
  const popoverHeight = 232;
  const popoverWidth = 304;
  const top =
    anchorRect.top + anchorRect.height + popoverHeight + 14 > vh && anchorRect.top > popoverHeight + 16
      ? Math.max(12, anchorRect.top - popoverHeight - 10)
      : Math.min(Math.max(12, anchorRect.top + anchorRect.height + 10), vh - popoverHeight - 12);
  const left = Math.min(Math.max(12, anchorRect.left), Math.max(12, vw - popoverWidth - 12));
  return { left, top };
}

export function computeOverlayPinPosition(anchorRect: ViewportRect): {
  readonly left: number;
  readonly top: number;
} {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1000;
  const vh = typeof window !== "undefined" ? window.innerHeight : 700;
  return {
    left: Math.max(8, Math.min(vw - 22, anchorRect.left + anchorRect.width)),
    top: Math.max(8, Math.min(vh - 22, anchorRect.top)),
  };
}
