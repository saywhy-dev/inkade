import type React from "react";
import { useEffect, useLayoutEffect, useRef } from "react";

export const OVERLAY_OWNER_ATTR = "data-inkade-overlay-owner";

/** Passive popups never own Escape/dismissal semantics, matching `shortcuts.ts`. */
const PASSIVE_POPUP_KIND_EXCLUSION =
  ':not([data-popup-kind="toast"]):not([data-popup-kind="tooltip"]):not([data-popup-kind="hover-card"]):not([data-popup-kind="preview-card"])';

const NESTED_POPUP_SELECTOR = [
  `[data-control-family="popup"]${PASSIVE_POPUP_KIND_EXCLUSION}:not([data-slot="backdrop"]):not([data-popup-part="backdrop"])`,
  `[role="menu"]${PASSIVE_POPUP_KIND_EXCLUSION}`,
  `[role="dialog"]${PASSIVE_POPUP_KIND_EXCLUSION}`,
  `[role="listbox"]${PASSIVE_POPUP_KIND_EXCLUSION}`,
].join(", ");

const NESTED_ESCAPE_POPUP_SELECTOR = [
  `[data-control-family="popup"]${PASSIVE_POPUP_KIND_EXCLUSION}:not([data-slot="backdrop"]):not([data-popup-part="backdrop"]):not([data-slot="editor-context-menu-submenu"])`,
  `[role="menu"]${PASSIVE_POPUP_KIND_EXCLUSION}:not([data-slot="editor-context-menu-submenu"])`,
  `[role="dialog"]${PASSIVE_POPUP_KIND_EXCLUSION}`,
  `[role="listbox"]${PASSIVE_POPUP_KIND_EXCLUSION}`,
].join(", ");

function isPopupDismissed(el: Element): boolean {
  return Boolean(
    el.hasAttribute("hidden") ||
      el.hasAttribute("data-closed") ||
      el.hasAttribute("data-ending-style") ||
      el.closest("[hidden], [data-closed], [data-ending-style]"),
  );
}

function isNestedPopupElement(el: Element, surface: Element | null): boolean {
  if (el === surface || isPopupDismissed(el)) return false;
  if (surface && el.contains(surface)) return false;
  return true;
}

function isTargetInNestedPopup(target: Node, surface: Element | null): boolean {
  const el = target instanceof Element ? target : target.parentElement;
  if (!el) return false;
  const popup = el.closest(NESTED_POPUP_SELECTOR);
  return Boolean(popup && isNestedPopupElement(popup, surface));
}

function isSameContainerNestedPopup(popup: Element, surface: Element): boolean {
  return popup.hasAttribute("data-control-family") && Boolean(surface.parentElement?.contains(popup));
}

function hasHigherOrNestedOpenPopup(
  surface: Element | null,
  eventTarget: EventTarget | null,
  preExistingPopups: ReadonlySet<Element>,
): boolean {
  if (eventTarget instanceof Node) {
    const targetEl = eventTarget instanceof Element ? eventTarget : eventTarget.parentElement;
    const targetPopup = targetEl?.closest(NESTED_ESCAPE_POPUP_SELECTOR) ?? null;
    if (targetPopup && isNestedPopupElement(targetPopup, surface)) {
      return true;
    }
  }
  if (!surface || typeof document === "undefined") return false;
  const popups = document.querySelectorAll(NESTED_ESCAPE_POPUP_SELECTOR);
  for (const popup of popups) {
    if (!isNestedPopupElement(popup, surface)) continue;
    const relation = surface.compareDocumentPosition(popup);
    if (Boolean(relation & Node.DOCUMENT_POSITION_CONTAINED_BY)) return true;
    if (
      Boolean(relation & Node.DOCUMENT_POSITION_FOLLOWING) &&
      (!preExistingPopups.has(popup) || isSameContainerNestedPopup(popup, surface))
    ) {
      return true;
    }
  }
  return false;
}

export {
  INKADE_UI_OVERLAY_ATTR,
  InkadeOverlayAnchorProvider,
  InkadePaperScopeProvider,
  isInsideInkadeOverlay,
  type InkadeSkinScopeAttributes,
  type UseSkinScopeAttributesOptions,
} from "./overlay-scope-core.tsx";
export {
  InkadePortal,
  useSkinScopeAttributes,
  type InkadePortalProps,
} from "./overlay-scope.tsx";

export interface UseOverlayDismissOptions {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly surfaceRef: React.RefObject<HTMLElement | null>;
  readonly anchorEl?: HTMLElement | null | undefined;
}

/**
 * Shared dismissal contract for custom floating surfaces marked with `data-inkade-ui-overlay="true"`:
 * closes cleanly on Escape (ignoring IME composition) and on outside pointerdown.
 */
export function useOverlayDismiss({
  open,
  onClose,
  surfaceRef,
  anchorEl,
}: UseOverlayDismissOptions): void {
  const onCloseRef = useRef(onClose);
  const anchorElRef = useRef(anchorEl);

  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    anchorElRef.current = anchorEl;
  }, [anchorEl, onClose]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;

    const preExistingPopups = new Set(
      Array.from(document.querySelectorAll(NESTED_ESCAPE_POPUP_SELECTOR)).filter(
        (popup) => !isPopupDismissed(popup),
      ),
    );

    const handlePointerDown = (event: Event): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (surfaceRef.current?.contains(target)) return;
      if (anchorElRef.current?.contains(target)) return;
      if (isTargetInNestedPopup(target, surfaceRef.current)) return;
      onCloseRef.current();
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (hasHigherOrNestedOpenPopup(surfaceRef.current, event.target, preExistingPopups)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, surfaceRef]);
}
