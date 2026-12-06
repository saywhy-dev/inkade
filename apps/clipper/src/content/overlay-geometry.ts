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

export function isDisallowedSelectionNode(
  node: Node | null,
  readerArticleEl?: HTMLElement | null,
): boolean {
  const el = node instanceof Element ? node : node?.parentElement ?? null;
  if (!el) return false;
  if (el.closest(`${CHROME_ATTR_SELECTOR}, .ink-float-card, .ink-reader-bar, .ink-toast-stack`)) {
    return true;
  }
  const insideHostShadow = Boolean(el.closest(`#${CLIPPER_ROOT_ELEMENT_ID}`));
  if (insideHostShadow && (!readerArticleEl || !readerArticleEl.contains(el))) {
    return true;
  }
  return Boolean(
    el.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']"),
  );
}

export function computeToolbarPosition(params: {
  readonly rectCenterX: number;
  readonly rectTop: number;
  readonly rectBottom: number;
  readonly popoverOpen: boolean;
  readonly measuredWidth?: number | undefined;
  readonly measuredHeight?: number | undefined;
}): { readonly left: number; readonly top: number } {
  const fallbackWidth = params.popoverOpen ? 304 : 286;
  const fallbackHeight = params.popoverOpen ? 210 : 44;
  const estimatedWidth =
    params.measuredWidth && params.measuredWidth > 40 ? params.measuredWidth : fallbackWidth;
  const estimatedHeight =
    params.measuredHeight && params.measuredHeight > 24 ? params.measuredHeight : fallbackHeight;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  const left = Math.min(
    Math.max(12, params.rectCenterX - estimatedWidth / 2),
    Math.max(12, vw - estimatedWidth - 12),
  );
  const preferAbove = params.rectTop > estimatedHeight + 14;
  const fitsBelow = params.rectBottom + 10 + estimatedHeight < vh - 12;
  let top: number;
  if (params.popoverOpen && !fitsBelow && preferAbove) {
    top = Math.max(12, params.rectTop - estimatedHeight - 10);
  } else if (params.rectTop > 58 && (!params.popoverOpen || !fitsBelow)) {
    top = Math.max(12, params.rectTop - estimatedHeight - 10);
  } else {
    top = Math.min(Math.max(12, vh - estimatedHeight - 12), params.rectBottom + 10);
  }
  return { left, top };
}

export function computeOverlayPopoverPosition(anchorRect: ViewportRect): {
  readonly left: number;
  readonly top: number;
} {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1000;
  const vh = typeof window !== "undefined" ? window.innerHeight : 700;
  const top =
    anchorRect.top + anchorRect.height + 240 > vh && anchorRect.top > 250
      ? Math.max(12, anchorRect.top - 236)
      : Math.min(Math.max(12, anchorRect.top + anchorRect.height + 10), vh - 240);
  const left = Math.min(Math.max(12, anchorRect.left), Math.max(12, vw - 320));
  return { left, top };
}

export function computeOverlayPinPosition(anchorRect: ViewportRect): {
  readonly left: number;
  readonly top: number;
} {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1000;
  const vh = typeof window !== "undefined" ? window.innerHeight : 700;
  return {
    left: Math.max(8, Math.min(vw - 24, anchorRect.left + anchorRect.width)),
    top: Math.max(8, Math.min(vh - 24, anchorRect.top)),
  };
}
