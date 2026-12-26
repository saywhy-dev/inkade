"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

export const INKADE_UI_OVERLAY_ATTR = "data-inkade-ui-overlay";
export const INKADE_PAPER_ATTR = "data-paper";
/** Variable-only sepia scope class safe for unrounded portal wrappers (no opaque background paint). */
export const INKADE_PAPER_SEPIA_SCOPE_CLASS = "inkade-paper-sepia-scope";
/** Reading-canvas sepia class (variable scope + canvas background paint when outside portals/popups). */
export const INKADE_PAPER_SEPIA_SURFACE_CLASS = "inkade-paper-sepia";

export interface InkadeSkinScopeValue {
  readonly skinId: string;
  readonly iconPackId: string;
  readonly boundaryRef?: React.RefObject<HTMLElement | null> | undefined;
}

export const InkadeSkinScopeContext = createContext<InkadeSkinScopeValue | null>(null);
export const InkadeIconPackScopeContext = createContext<string | undefined>(undefined);
export const DEFAULT_COLLISION_PADDING = 12;

export const InkadePaperScopeContext = createContext<boolean>(false);
export const InkadeModalDepthContext = createContext<number>(0);

export interface InkadeOverlayAnchorContextValue {
  readonly anchor: HTMLElement | null;
  readonly setAnchor: (el: HTMLElement | null) => void;
}

export const InkadeOverlayAnchorContext = createContext<InkadeOverlayAnchorContextValue | null>(
  null,
);

export type InkadeElementRefOrTarget =
  | HTMLElement
  | null
  | React.RefObject<HTMLElement | null>
  | undefined;

export function resolveElementTarget(target: InkadeElementRefOrTarget): HTMLElement | null {
  if (!target) return null;
  if (typeof HTMLElement !== "undefined" && target instanceof HTMLElement) {
    return target;
  }
  if (typeof Element !== "undefined" && target instanceof Element) {
    return target;
  }
  if (typeof target === "object" && "current" in target) {
    return target.current;
  }
  return null;
}

export function InkadeOverlayAnchorProvider({
  anchor: explicitAnchor,
  children,
}: {
  readonly anchor?: InkadeElementRefOrTarget;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const parentCtx = useContext(InkadeOverlayAnchorContext);
  const [triggerAnchor, setTriggerAnchor] = useState<HTMLElement | null>(null);
  const resolvedExplicitAnchor = resolveElementTarget(explicitAnchor);
  const anchor = resolvedExplicitAnchor ?? triggerAnchor ?? parentCtx?.anchor ?? null;
  const value = useMemo(() => ({ anchor, setAnchor: setTriggerAnchor }), [anchor]);
  return <InkadeOverlayAnchorContext value={value}>{children}</InkadeOverlayAnchorContext>;
}

/**
 * Attaches an element callback ref to register an overlay trigger/anchor with the enclosing
 * `InkadeOverlayAnchorProvider`, allowing portaled popups/dialogs to inherit ancestor DOM scope
 * (`inkade-paper-sepia-scope`, `data-paper="sepia"`, `data-skin`, modal depth) automatically even without an explicit `anchor`.
 */
export function useRegisterOverlayTriggerRef<T extends HTMLElement = HTMLElement>(
  forwardedRef?: React.Ref<T>,
): React.RefCallback<T> {
  const anchorCtx = useContext(InkadeOverlayAnchorContext);
  const setAnchor = anchorCtx?.setAnchor;
  return useCallback(
    (node: T | null) => {
      setAnchor?.(node);
      if (!forwardedRef) return;
      if (typeof forwardedRef === "function") {
        forwardedRef(node);
      } else {
        forwardedRef.current = node;
      }
    },
    [forwardedRef, setAnchor],
  );
}

export function InkadePaperScopeProvider({
  sepia = true,
  children,
}: {
  readonly sepia?: boolean | undefined;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const inherited = useContext(InkadePaperScopeContext);
  return (
    <InkadePaperScopeContext value={sepia || inherited}>{children}</InkadePaperScopeContext>
  );
}

export interface UseSkinScopeAttributesOptions {
  readonly anchor?: InkadeElementRefOrTarget;
  readonly paperSepia?: boolean | undefined;
  readonly overlay?: boolean | undefined;
}

export interface InkadeSkinScopeAttributes {
  readonly "data-skin"?: string | undefined;
  readonly "data-fixed-light"?: "true" | undefined;
  readonly "data-icon-pack"?: string | undefined;
  readonly "data-paper"?: "sepia" | undefined;
  readonly "data-inkade-ui-overlay"?: "true" | undefined;
  readonly className?: string | undefined;
}

export interface InkadeResolvedPortalScope {
  readonly skinId: string | undefined;
  readonly fixedLight: boolean;
  readonly iconPackId: string | undefined;
  readonly paperSepia: boolean;
  readonly modalDepth: number;
  readonly scopeAttrs: InkadeSkinScopeAttributes;
  readonly popupZStyle: React.CSSProperties | undefined;
}

export const MODAL_ANCESTOR_SELECTOR =
  '[data-surface="modal"], [role="dialog"]:not([data-surface="floating"]):not([data-popup-kind="popover"]), [role="alertdialog"]:not([data-surface="floating"]):not([data-popup-kind="popover"])';
const MODAL_Z_STRIDE = 10;

export function getStackedModalZIndices(
  modalDepth: number,
): { readonly backdropZIndex: number; readonly modalZIndex: number } | undefined {
  if (modalDepth <= 0) return undefined;
  return {
    backdropZIndex: 78 + modalDepth * MODAL_Z_STRIDE,
    modalZIndex: 80 + modalDepth * MODAL_Z_STRIDE,
  };
}

export function getStackedPopupZStyle(modalDepth: number): React.CSSProperties | undefined {
  if (modalDepth <= 0) return undefined;
  return {
    "--z-popup": `calc(var(--z-modal) + ${(modalDepth - 1) * MODAL_Z_STRIDE + 1})`,
  } as React.CSSProperties;
}

export function getStackedTooltipZStyle(modalDepth: number): React.CSSProperties | undefined {
  if (modalDepth <= 0) return undefined;
  return {
    "--z-tooltip": `max(var(--z-tooltip), ${95 + modalDepth * MODAL_Z_STRIDE})`,
  } as React.CSSProperties;
}

export interface InkadeSplitPortalScopeAttrs {
  readonly sepiaClassName: string | undefined;
  readonly dataAttrs: Omit<InkadeSkinScopeAttributes, "className">;
  readonly portalProps: Omit<InkadeSkinScopeAttributes, "data-inkade-ui-overlay">;
}

/**
 * Splits `useInkadePortalScope().scopeAttrs` into portal-root props (without `data-inkade-ui-overlay`,
 * since Base UI portals span backdrop + surface) and surface `dataAttrs` + variable-only `sepiaClassName`
 * (`inkade-paper-sepia-scope` + legacy `inkade-paper-sepia` marker excluded from painting on portals/popups).
 */
export function splitInkadePortalScopeAttrs(
  scopeAttrs: InkadeSkinScopeAttributes,
): InkadeSplitPortalScopeAttrs {
  const { className: sepiaClassName, ...dataAttrs } = scopeAttrs;
  const { "data-inkade-ui-overlay": _overlayAttr, ...portalDataAttrs } = dataAttrs;
  return {
    sepiaClassName,
    dataAttrs,
    portalProps: {
      ...portalDataAttrs,
      ...(sepiaClassName ? { className: sepiaClassName } : {}),
    },
  };
}

export function resolveStackedModalStyles(
  modalDepth: number,
  style: React.CSSProperties | undefined,
  backdropBaseStyle: React.CSSProperties | undefined,
): {
  readonly backdropStyle: React.CSSProperties | undefined;
  readonly popupStyle: React.CSSProperties | undefined;
} {
  const stackedZ = getStackedModalZIndices(modalDepth);
  return {
    backdropStyle: stackedZ
      ? { ...backdropBaseStyle, zIndex: stackedZ.backdropZIndex }
      : backdropBaseStyle,
    popupStyle: stackedZ ? { zIndex: stackedZ.modalZIndex, ...style } : style,
  };
}

const INKADE_OVERLAY_ANCESTOR_SELECTOR = [
  `[${INKADE_UI_OVERLAY_ATTR}="true"]`,
  '[data-inkade-portal="true"]',
  '[data-control-family="popup"]:not([data-slot="trigger"]):not([data-popup-part="backdrop"]):not([data-slot="backdrop"])',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(", ");

/**
 * Returns true when `node` (e.g. a blur `relatedTarget` or pointerdown target) resides inside an
 * active Inkade or Control UI overlay/portal surface so inline forms never treat clicking a portaled
 * Select/Menu/Suggestion list as an outside blur.
 */
export function isInsideInkadeOverlay(
  node: EventTarget | Node | null | undefined,
): boolean {
  if (!node || typeof Element === "undefined") return false;
  let element: Element | null = null;
  if (node instanceof Element) {
    element = node;
  } else if (typeof Node !== "undefined" && node instanceof Node) {
    element = node.parentElement;
  }
  if (!element) return false;
  const match = element.closest(INKADE_OVERLAY_ANCESTOR_SELECTOR);
  if (!match) return false;
  if (
    match.hasAttribute("hidden") ||
    match.hasAttribute("data-closed") ||
    match.hasAttribute("data-ending-style")
  ) {
    return false;
  }
  return true;
}
